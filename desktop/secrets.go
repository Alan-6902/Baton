package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

type SecretKind string

const (
	SecretKindSnapshotKey SecretKind = "snapshot-key"
	SecretKindDeviceAuth  SecretKind = "device-auth"

	SecretBackendIsolatedStub   = "isolated-stub"
	SecretBackendSystemDisabled = "system-keychain-disabled"

	defaultKeyStoreNamespace = "baton.local.sync"
	maxSecretBytes           = 4096
	maxInspectDepth          = 16
)

var (
	ErrSystemKeychainUnverified = errors.New("system-keychain-unverified")
	ErrSecretNotPortable        = errors.New("secret-not-portable")
	ErrInvalidKeyRef            = errors.New("invalid-key-ref")
	ErrInvalidSecretKind        = errors.New("invalid-secret-kind")
	ErrInvalidKeyID             = errors.New("invalid-key-id")
	ErrInvalidSecretValue       = errors.New("invalid-secret-value")
	ErrKeyNotFound              = errors.New("key-not-found")
	ErrKeyKindMismatch          = errors.New("key-kind-mismatch")
	ErrUnsafeBackend            = errors.New("unsafe-secret-backend")

	secretKeyIDPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	secretHandleIDPattern = regexp.MustCompile(`^local-key-[0-9a-f]{32}$`)
	secretFingerprintPat  = regexp.MustCompile(`^fp:[0-9a-f]{32}$`)
)

// KeyRef 是仅存在本机的不透明密钥句柄，绝不携带密钥或设备授权原文，也禁止随同步包移动。
type KeyRef struct {
	HandleID    string     `json:"handleId"`
	Kind        SecretKind `json:"kind"`
	Namespace   string     `json:"namespace"`
	KeyID       string     `json:"keyId"`
	Fingerprint string     `json:"fingerprint"`
	LocalOnly   bool       `json:"localOnly"`
	Exportable  bool       `json:"exportable"`
	BackendMode string     `json:"backendMode"`
	CreatedAt   int64      `json:"createdAt"`
}

// KeyStoreDiagnostics 仅暴露无敏感原文的状态汇总。
type KeyStoreDiagnostics struct {
	BackendMode          string `json:"backendMode"`
	RealKeychainVerified bool   `json:"realKeychainVerified"`
	EntryCount           int    `json:"entryCount"`
	SnapshotKeyCount     int    `json:"snapshotKeyCount"`
	DeviceAuthCount      int    `json:"deviceAuthCount"`
}

type storedSecretRecord struct {
	instanceID string
	meta       KeyRef
	secret     []byte
}

func (r storedSecretRecord) String() string {
	return "[REDACTED]"
}

func (r storedSecretRecord) GoString() string {
	return "[REDACTED]"
}

func (r storedSecretRecord) MarshalJSON() ([]byte, error) {
	return nil, ErrSecretNotPortable
}

// SecretBackend 抽象本机隔离密钥存储后端，隔离开发阶段仅使用受控内存替身，不访问系统钥匙串。
type SecretBackend interface {
	BackendMode() string
	Put(handleID string, record storedSecretRecord) error
	Get(handleID string) (storedSecretRecord, bool)
	Delete(handleID string) bool
	ListMeta() []KeyRef
}

// MemorySecretBackend 是线程安全的隔离内存替身后端，删除或关闭时清零秘密缓冲区。
type MemorySecretBackend struct {
	mu      sync.RWMutex
	records map[string]storedSecretRecord
}

func NewMemorySecretBackend() *MemorySecretBackend {
	return &MemorySecretBackend{
		records: make(map[string]storedSecretRecord),
	}
}

func (m *MemorySecretBackend) BackendMode() string {
	return SecretBackendIsolatedStub
}

func (m *MemorySecretBackend) Put(handleID string, record storedSecretRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	copied := make([]byte, len(record.secret))
	copy(copied, record.secret)
	record.secret = copied
	m.records[handleID] = record
	return nil
}

func (m *MemorySecretBackend) Get(handleID string) (storedSecretRecord, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	rec, ok := m.records[handleID]
	if !ok {
		return storedSecretRecord{}, false
	}
	copied := make([]byte, len(rec.secret))
	copy(copied, rec.secret)
	rec.secret = copied
	return rec, true
}

func (m *MemorySecretBackend) Delete(handleID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.records[handleID]
	if !ok {
		return false
	}
	zeroSecretBytes(rec.secret)
	delete(m.records, handleID)
	return true
}

func (m *MemorySecretBackend) ListMeta() []KeyRef {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]KeyRef, 0, len(m.records))
	for _, rec := range m.records {
		out = append(out, rec.meta)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].HandleID < out[j].HandleID
	})
	return out
}

// KeyStore 管理仅存于本机的快照密钥与设备授权句柄，禁止导出与敏感回显。
type KeyStore struct {
	mu         sync.RWMutex
	instanceID string
	namespace  string
	backend    SecretBackend
}

// RealKeychainVerified 在未获真实钥匙串授权与实机验收前恒为 false。
func RealKeychainVerified() bool {
	return false
}

// NewSystemKeyStore 明确禁用未验证的系统钥匙串访问，绝不打开真实 macOS Keychain。
func NewSystemKeyStore() (*KeyStore, error) {
	return nil, ErrSystemKeychainUnverified
}

// NewIsolatedKeyStore 构造仅使用隔离存储替身的本机 KeyStore。
func NewIsolatedKeyStore(backend SecretBackend) (*KeyStore, error) {
	if backend == nil {
		backend = NewMemorySecretBackend()
	}
	if backend.BackendMode() != SecretBackendIsolatedStub {
		return nil, ErrUnsafeBackend
	}
	instanceID, err := randomHexID(16)
	if err != nil {
		return nil, ErrUnsafeBackend
	}
	return &KeyStore{
		instanceID: instanceID,
		namespace:  defaultKeyStoreNamespace,
		backend:    backend,
	}, nil
}

func (ks *KeyStore) Put(kind SecretKind, keyID string, secret []byte) (KeyRef, error) {
	if !isValidSecretKind(kind) {
		return KeyRef{}, ErrInvalidSecretKind
	}
	if !isValidSecretKeyID(keyID) {
		return KeyRef{}, ErrInvalidKeyID
	}
	if len(secret) == 0 || len(secret) > maxSecretBytes {
		return KeyRef{}, ErrInvalidSecretValue
	}

	rawHandle, err := randomHexID(16)
	if err != nil {
		return KeyRef{}, ErrUnsafeBackend
	}
	handleID := "local-key-" + rawHandle

	// 域分离且混入随机 handleID 的不可逆摘要，避免暴露原始密钥或低熵口令特征
	h := sha256.New()
	_, _ = h.Write([]byte("baton-key-ref-fp-v1:"))
	_, _ = h.Write([]byte(handleID))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write(secret)
	sum := h.Sum(nil)
	fp := "fp:" + hex.EncodeToString(sum[:16])

	ref := KeyRef{
		HandleID:    handleID,
		Kind:        kind,
		Namespace:   ks.namespace,
		KeyID:       keyID,
		Fingerprint: fp,
		LocalOnly:   true,
		Exportable:  false,
		BackendMode: ks.backend.BackendMode(),
		CreatedAt:   time.Now().UTC().UnixMilli(),
	}

	copied := make([]byte, len(secret))
	copy(copied, secret)
	defer zeroSecretBytes(copied)

	ks.mu.Lock()
	defer ks.mu.Unlock()
	if err := ks.backend.Put(handleID, storedSecretRecord{
		instanceID: ks.instanceID,
		meta:       ref,
		secret:     copied,
	}); err != nil {
		return KeyRef{}, ErrUnsafeBackend
	}
	return ref, nil
}

func (ks *KeyStore) UseLocalSecret(ref KeyRef, expectedKind SecretKind, fn func(secret []byte) error) error {
	if fn == nil {
		return ErrInvalidKeyRef
	}
	if !isValidSecretKind(expectedKind) {
		return ErrInvalidSecretKind
	}
	if err := ks.validateKeyRef(ref); err != nil {
		return err
	}

	ks.mu.RLock()
	rec, ok := ks.backend.Get(ref.HandleID)
	ks.mu.RUnlock()
	if !ok {
		return ErrKeyNotFound
	}
	defer zeroSecretBytes(rec.secret)

	if rec.instanceID != ks.instanceID ||
		rec.meta.KeyID != ref.KeyID ||
		rec.meta.Fingerprint != ref.Fingerprint ||
		rec.meta.Namespace != ref.Namespace {
		return ErrKeyNotFound
	}
	if ref.Kind != expectedKind || rec.meta.Kind != expectedKind {
		return ErrKeyKindMismatch
	}

	return fn(rec.secret)
}

func (ks *KeyStore) Delete(ref KeyRef) error {
	if err := ks.validateKeyRef(ref); err != nil {
		return err
	}
	ks.mu.Lock()
	defer ks.mu.Unlock()
	rec, ok := ks.backend.Get(ref.HandleID)
	if !ok {
		return ErrKeyNotFound
	}
	zeroSecretBytes(rec.secret)
	if rec.instanceID != ks.instanceID ||
		rec.meta.KeyID != ref.KeyID ||
		rec.meta.Fingerprint != ref.Fingerprint ||
		rec.meta.Kind != ref.Kind {
		return ErrKeyNotFound
	}
	if !ks.backend.Delete(ref.HandleID) {
		return ErrKeyNotFound
	}
	return nil
}

func (ks *KeyStore) ListRefs() []KeyRef {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	return ks.backend.ListMeta()
}

func (ks *KeyStore) Diagnose() KeyStoreDiagnostics {
	refs := ks.ListRefs()
	diag := KeyStoreDiagnostics{
		BackendMode:          ks.backend.BackendMode(),
		RealKeychainVerified: RealKeychainVerified(),
		EntryCount:           len(refs),
	}
	for _, ref := range refs {
		switch ref.Kind {
		case SecretKindSnapshotKey:
			diag.SnapshotKeyCount++
		case SecretKindDeviceAuth:
			diag.DeviceAuthCount++
		}
	}
	return diag
}

func (ks *KeyStore) String() string {
	diag := ks.Diagnose()
	return fmt.Sprintf(
		"KeyStore{backendMode=%s,realKeychainVerified=%t,entries=%d}",
		diag.BackendMode,
		diag.RealKeychainVerified,
		diag.EntryCount,
	)
}

func (ks *KeyStore) GoString() string {
	return ks.String()
}

func (ks *KeyStore) ExportForSync() ([]byte, error) {
	return nil, ErrSecretNotPortable
}

func (ks *KeyStore) MarshalJSON() ([]byte, error) {
	return nil, ErrSecretNotPortable
}

func (ks *KeyStore) validateKeyRef(ref KeyRef) error {
	if !ref.LocalOnly || ref.Exportable {
		return ErrInvalidKeyRef
	}
	if !isValidSecretKind(ref.Kind) {
		return ErrInvalidKeyRef
	}
	if !secretHandleIDPattern.MatchString(ref.HandleID) {
		return ErrInvalidKeyRef
	}
	if !isValidSecretKeyID(ref.KeyID) {
		return ErrInvalidKeyRef
	}
	if ref.Namespace != ks.namespace || ref.BackendMode != ks.backend.BackendMode() {
		return ErrInvalidKeyRef
	}
	if ref.Fingerprint != "" && !secretFingerprintPat.MatchString(ref.Fingerprint) {
		return ErrInvalidKeyRef
	}
	return nil
}

// AssertNotPortable 拒绝任何 KeyStore、KeyRef 或嵌套本机密钥/设备授权结构进入可携带载荷。
func AssertNotPortable(v any) error {
	return checkPortableValue(reflect.ValueOf(v), 0)
}

func checkPortableValue(val reflect.Value, depth int) error {
	if depth > maxInspectDepth {
		return ErrSecretNotPortable
	}
	if !val.IsValid() {
		return nil
	}
	if val.Kind() == reflect.Interface || val.Kind() == reflect.Pointer {
		if val.IsNil() {
			return nil
		}
		if val.CanInterface() {
			switch val.Interface().(type) {
			case *KeyStore, *KeyRef, *storedSecretRecord, SecretBackend:
				return ErrSecretNotPortable
			}
		}
		return checkPortableValue(val.Elem(), depth+1)
	}
	if val.CanInterface() {
		switch val.Interface().(type) {
		case KeyStore, KeyRef, storedSecretRecord, SecretBackend:
			return ErrSecretNotPortable
		}
	}

	switch val.Kind() {
	case reflect.Map:
		iter := val.MapRange()
		for iter.Next() {
			k := iter.Key()
			v := iter.Value()
			if k.Kind() == reflect.String {
				norm := normalizeSecretKeyName(k.String())
				if isForbiddenPortableSecretKey(norm) {
					return ErrSecretNotPortable
				}
				if norm == "localonly" {
					if b, ok := unwrapBool(v); ok && b {
						return ErrSecretNotPortable
					}
				}
				if norm == "kind" {
					if s, ok := unwrapString(v); ok && (s == string(SecretKindDeviceAuth) || s == string(SecretKindSnapshotKey)) {
						return ErrSecretNotPortable
					}
				}
			}
			if err := checkPortableValue(v, depth+1); err != nil {
				return err
			}
		}
	case reflect.Slice, reflect.Array:
		for i := 0; i < val.Len(); i++ {
			if err := checkPortableValue(val.Index(i), depth+1); err != nil {
				return err
			}
		}
	case reflect.Struct:
		t := val.Type()
		for i := 0; i < val.NumField(); i++ {
			f := t.Field(i)
			if isForbiddenSecretReflectType(f.Type) {
				return ErrSecretNotPortable
			}
			if !f.IsExported() {
				continue
			}
			if isForbiddenPortableSecretKey(normalizeSecretKeyName(f.Name)) {
				return ErrSecretNotPortable
			}
			if err := checkPortableValue(val.Field(i), depth+1); err != nil {
				return err
			}
		}
	}
	return nil
}

func isForbiddenSecretReflectType(t reflect.Type) bool {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == reflect.TypeOf(KeyRef{}) || t == reflect.TypeOf(KeyStore{}) || t == reflect.TypeOf(storedSecretRecord{}) {
		return true
	}
	backendIface := reflect.TypeOf((*SecretBackend)(nil)).Elem()
	return t.Implements(backendIface) || reflect.PointerTo(t).Implements(backendIface)
}

func unwrapBool(v reflect.Value) (bool, bool) {
	for v.IsValid() && (v.Kind() == reflect.Interface || v.Kind() == reflect.Pointer) {
		if v.IsNil() {
			return false, false
		}
		v = v.Elem()
	}
	if v.IsValid() && v.Kind() == reflect.Bool {
		return v.Bool(), true
	}
	return false, false
}

func unwrapString(v reflect.Value) (string, bool) {
	for v.IsValid() && (v.Kind() == reflect.Interface || v.Kind() == reflect.Pointer) {
		if v.IsNil() {
			return "", false
		}
		v = v.Elem()
	}
	if v.IsValid() && v.Kind() == reflect.String {
		return v.String(), true
	}
	return "", false
}

func normalizeSecretKeyName(name string) string {
	var b strings.Builder
	b.Grow(len(name))
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isForbiddenPortableSecretKey(norm string) bool {
	switch norm {
	case "deviceauth", "deviceid", "devicetoken", "publishpermit", "writepermit",
		"ownerproof", "keyref", "handleid", "keychain", "keychainref",
		"passphrase", "secret", "privatekey", "masterkey", "apikey", "token":
		return true
	default:
		return false
	}
}

func isValidSecretKind(kind SecretKind) bool {
	return kind == SecretKindSnapshotKey || kind == SecretKindDeviceAuth
}

func isValidSecretKeyID(keyID string) bool {
	if len(keyID) == 0 || len(keyID) > 64 {
		return false
	}
	if strings.Contains(keyID, "..") {
		return false
	}
	lower := strings.ToLower(keyID)
	for _, prefix := range []string{"sk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "akia", "asia", "aiza"} {
		if strings.HasPrefix(lower, prefix) {
			return false
		}
	}
	return secretKeyIDPattern.MatchString(keyID)
}

func randomHexID(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func zeroSecretBytes(buf []byte) {
	for i := range buf {
		buf[i] = 0
	}
}

var _ json.Marshaler = (*KeyStore)(nil)
