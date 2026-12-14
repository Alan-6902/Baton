package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestLocalOnly(t *testing.T) {
	t.Run("默认拒绝未验证真实系统钥匙串且RealKeychainVerified为false", func(t *testing.T) {
		if RealKeychainVerified() {
			t.Fatalf("隔离开发阶段真实系统钥匙串不得报告已验证")
		}
		store, err := NewSystemKeyStore()
		if !errors.Is(err, ErrSystemKeychainUnverified) {
			t.Fatalf("期望返回 ErrSystemKeychainUnverified，实际得到: %v", err)
		}
		if store != nil {
			t.Fatalf("系统钥匙串未验证时不得返回非空 KeyStore")
		}

		isolated, err := NewIsolatedKeyStore(nil)
		if err != nil {
			t.Fatalf("创建默认隔离替身 KeyStore 失败: %v", err)
		}
		diag := isolated.Diagnose()
		if diag.RealKeychainVerified {
			t.Fatalf("隔离替身诊断不得宣称真实钥匙串已验证")
		}
		if diag.BackendMode != SecretBackendIsolatedStub {
			t.Fatalf("期望 BackendMode=%q，实际=%q", SecretBackendIsolatedStub, diag.BackendMode)
		}
		if diag.EntryCount != 0 {
			t.Fatalf("初始条目数期望 0，实际=%d", diag.EntryCount)
		}
	})

	t.Run("存取快照密钥与设备授权仅返回本地不可导出句柄且零秘密泄露", func(t *testing.T) {
		const secretMarker = "RF3-GO-SECRET-KEY-91e4a7c2"
		const deviceMarker = "RF3-GO-DEVICE-AUTH-84f0b1d9"

		store, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建隔离 KeyStore 失败: %v", err)
		}

		rawSnap := []byte(secretMarker)
		snapRef, err := store.Put(SecretKindSnapshotKey, "sync-primary", rawSnap)
		if err != nil {
			t.Fatalf("写入快照密钥失败: %v", err)
		}
		// 篡改调用方原始切片，确认内部已独立拷贝
		for i := range rawSnap {
			rawSnap[i] = 'X'
		}

		rawDev := []byte(deviceMarker)
		devRef, err := store.Put(SecretKindDeviceAuth, "device-write-token", rawDev)
		if err != nil {
			t.Fatalf("写入设备授权失败: %v", err)
		}

		for _, tc := range []struct {
			name string
			ref  KeyRef
			kind SecretKind
		}{
			{"snapshot-key", snapRef, SecretKindSnapshotKey},
			{"device-auth", devRef, SecretKindDeviceAuth},
		} {
			if !tc.ref.LocalOnly || tc.ref.Exportable {
				t.Fatalf("%s 句柄必须为 LocalOnly=true 且 Exportable=false: %+v", tc.name, tc.ref)
			}
			if tc.ref.Kind != tc.kind {
				t.Fatalf("%s 句柄种类不匹配: got=%q want=%q", tc.name, tc.ref.Kind, tc.kind)
			}
			if tc.ref.HandleID == "" || tc.ref.Namespace == "" {
				t.Fatalf("%s 句柄缺少必填本机标识: %+v", tc.name, tc.ref)
			}
			if tc.ref.BackendMode != SecretBackendIsolatedStub {
				t.Fatalf("%s 句柄后端模式异常: %q", tc.name, tc.ref.BackendMode)
			}
		}

		// 检查所有可读元数据与诊断输出绝对不含秘密原文
		refJSON, err := json.Marshal([]KeyRef{snapRef, devRef})
		if err != nil {
			t.Fatalf("句柄元数据序列化失败: %v", err)
		}
		listedJSON, err := json.Marshal(store.ListRefs())
		if err != nil {
			t.Fatalf("ListRefs 序列化失败: %v", err)
		}
		diagJSON, err := json.Marshal(store.Diagnose())
		if err != nil {
			t.Fatalf("Diagnose 序列化失败: %v", err)
		}
		combined := strings.Join([]string{
			string(refJSON),
			string(listedJSON),
			string(diagJSON),
			fmt.Sprintf("%+v", snapRef),
			fmt.Sprintf("%+v", devRef),
			store.String(),
		}, "\n")
		for _, forbidden := range []string{secretMarker, deviceMarker} {
			if strings.Contains(combined, forbidden) {
				t.Fatalf("句柄或诊断输出泄露了敏感原文标记")
			}
		}

		// 受控本机使用回调应收到准确原字节，且退出后自动清零
		var leakedSlice []byte
		if err := store.UseLocalSecret(snapRef, SecretKindSnapshotKey, func(secret []byte) error {
			if !bytes.Equal(secret, []byte(secretMarker)) {
				t.Fatalf("回调读取的快照密钥与写入值不一致")
			}
			leakedSlice = secret
			return nil
		}); err != nil {
			t.Fatalf("UseLocalSecret 失败: %v", err)
		}
		for i, b := range leakedSlice {
			if b != 0 {
				t.Fatalf("回调退出后第 %d 字节未清零: %d", i, b)
			}
		}
	})

	t.Run("严禁随同步包导出或序列化密钥存储与内部秘密", func(t *testing.T) {
		const secretMarker = "RF3-GO-NON-PORTABLE-77aa22"
		store, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建隔离 KeyStore 失败: %v", err)
		}
		ref, err := store.Put(SecretKindDeviceAuth, "dev-auth-1", []byte(secretMarker))
		if err != nil {
			t.Fatalf("写入设备授权失败: %v", err)
		}

		if exported, err := store.ExportForSync(); !errors.Is(err, ErrSecretNotPortable) || exported != nil {
			t.Fatalf("ExportForSync 必须返回 ErrSecretNotPortable 且空数据，实际: len=%d err=%v", len(exported), err)
		}
		if raw, err := json.Marshal(store); err == nil || !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("json.Marshal(KeyStore) 必须被拒绝且含 ErrSecretNotPortable，实际: raw=%q err=%v", string(raw), err)
		}
		if err := AssertNotPortable(ref); !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("AssertNotPortable(KeyRef) 必须返回 ErrSecretNotPortable，实际: %v", err)
		}
		if err := AssertNotPortable(store); !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("AssertNotPortable(*KeyStore) 必须返回 ErrSecretNotPortable，实际: %v", err)
		}
		nested := map[string]any{
			"outer": map[string]any{
				"items": []any{"ok", ref},
			},
		}
		if err := AssertNotPortable(nested); !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("嵌套 KeyRef 必须被 AssertNotPortable 拒绝，实际: %v", err)
		}
		nestedMapRef := map[string]any{
			"sync": map[string]any{
				"deviceAuth": map[string]any{"localOnly": true, "kind": "device-auth"},
			},
		}
		if err := AssertNotPortable(nestedMapRef); !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("嵌套 device-auth/localOnly 结构必须被 AssertNotPortable 拒绝，实际: %v", err)
		}
		// 结构体未导出字段嵌套 KeyRef 同样被 AssertNotPortable 拒绝
		type hiddenHolder struct {
			PublicName string
			secretRef  KeyRef
		}
		if err := AssertNotPortable(hiddenHolder{PublicName: "safe", secretRef: ref}); !errors.Is(err, ErrSecretNotPortable) {
			t.Fatalf("未导出字段嵌 KeyRef 必须被 AssertNotPortable 拒绝，实际: %v", err)
		}

		clean := map[string]any{
			"schemaVersion": 1,
			"team":          map[string]any{"id": "team-clean"},
		}
		if err := AssertNotPortable(clean); err != nil {
			t.Fatalf("纯净可携带对象不应被 AssertNotPortable 拒绝: %v", err)
		}
	})

	t.Run("错句柄错种类伪造句柄跨实例句柄与撤销后均拒绝", func(t *testing.T) {
		storeA, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建 storeA 失败: %v", err)
		}
		storeB, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建 storeB 失败: %v", err)
		}

		devRef, err := storeA.Put(SecretKindDeviceAuth, "dev-1", []byte("dev-secret-value-1"))
		if err != nil {
			t.Fatalf("写入 devRef 失败: %v", err)
		}
		snapRefA, err := storeA.Put(SecretKindSnapshotKey, "snap-1", []byte("snap-secret-value-1"))
		if err != nil {
			t.Fatalf("写入 snapRefA 失败: %v", err)
		}

		// 错种类：把 device-auth 当作 snapshot-key 使用
		err = storeA.UseLocalSecret(devRef, SecretKindSnapshotKey, func(_ []byte) error {
			t.Fatalf("错种类不得进入回调")
			return nil
		})
		if !errors.Is(err, ErrKeyKindMismatch) {
			t.Fatalf("期望 ErrKeyKindMismatch，实际: %v", err)
		}

		// 篡改 LocalOnly / Exportable
		tampered := snapRefA
		tampered.LocalOnly = false
		if err := storeA.UseLocalSecret(tampered, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrInvalidKeyRef) {
			t.Fatalf("LocalOnly=false 期望 ErrInvalidKeyRef，实际: %v", err)
		}
		tampered2 := snapRefA
		tampered2.Exportable = true
		if err := storeA.UseLocalSecret(tampered2, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrInvalidKeyRef) {
			t.Fatalf("Exportable=true 期望 ErrInvalidKeyRef，实际: %v", err)
		}

		// 跨实例句柄拒绝
		if err := storeB.UseLocalSecret(snapRefA, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrKeyNotFound) {
			t.Fatalf("跨实例句柄期望 ErrKeyNotFound，实际: %v", err)
		}

		// 非法格式伪造句柄拒绝
		badFormatForged := KeyRef{
			HandleID:    "local-key-forged",
			Kind:        SecretKindSnapshotKey,
			Namespace:   snapRefA.Namespace,
			KeyID:       "snap-1",
			LocalOnly:   true,
			Exportable:  false,
			BackendMode: SecretBackendIsolatedStub,
		}
		if err := storeA.UseLocalSecret(badFormatForged, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrInvalidKeyRef) {
			t.Fatalf("非法格式伪造句柄期望 ErrInvalidKeyRef，实际: %v", err)
		}

		// 合法格式但未在本实例注册的伪造句柄拒绝
		forged := KeyRef{
			HandleID:    "local-key-0123456789abcdef0123456789abcdef",
			Kind:        SecretKindSnapshotKey,
			Namespace:   snapRefA.Namespace,
			KeyID:       "snap-1",
			Fingerprint: snapRefA.Fingerprint,
			LocalOnly:   true,
			Exportable:  false,
			BackendMode: SecretBackendIsolatedStub,
		}
		if err := storeA.UseLocalSecret(forged, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrKeyNotFound) {
			t.Fatalf("未注册伪造句柄期望 ErrKeyNotFound，实际: %v", err)
		}

		// 撤销后不可再读取且不可重复撤销
		if err := storeA.Delete(snapRefA); err != nil {
			t.Fatalf("撤销 snapRefA 失败: %v", err)
		}
		if err := storeA.UseLocalSecret(snapRefA, SecretKindSnapshotKey, func(_ []byte) error { return nil }); !errors.Is(err, ErrKeyNotFound) {
			t.Fatalf("撤销后使用期望 ErrKeyNotFound，实际: %v", err)
		}
		if err := storeA.Delete(snapRefA); !errors.Is(err, ErrKeyNotFound) {
			t.Fatalf("重复撤销期望 ErrKeyNotFound，实际: %v", err)
		}
	})

	t.Run("非法输入拒绝且诊断与错误零回显RF3敏感标记", func(t *testing.T) {
		const marker = "RF3-GO-ERR-MARKER-33cd99"
		store, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建隔离 KeyStore 失败: %v", err)
		}

		errs := []error{}
		_, e1 := store.Put(SecretKindSnapshotKey, "/Users/alice/"+marker, []byte("val"))
		errs = append(errs, e1)
		_, e2 := store.Put(SecretKindSnapshotKey, "../"+marker, []byte("val"))
		errs = append(errs, e2)
		_, e3 := store.Put(SecretKind("bad-"+marker), "good-id", []byte("val"))
		errs = append(errs, e3)
		_, e4 := store.Put(SecretKindSnapshotKey, "good-id", nil)
		errs = append(errs, e4)
		oversized := bytes.Repeat([]byte(marker), 300)
		_, e5 := store.Put(SecretKindSnapshotKey, "good-id", oversized)
		errs = append(errs, e5)
		_, e6 := store.Put(SecretKindSnapshotKey, "sk-"+marker, []byte("val"))
		errs = append(errs, e6)
		_, e7 := store.Put(SecretKindSnapshotKey, "ghp_"+marker, []byte("val"))
		errs = append(errs, e7)
		if err := store.UseLocalSecret(KeyRef{HandleID: marker, Kind: SecretKindSnapshotKey, LocalOnly: true}, SecretKindSnapshotKey, func(_ []byte) error { return nil }); err != nil {
			errs = append(errs, err)
		} else {
			t.Fatalf("非法句柄必须返回错误")
		}

		for idx, e := range errs {
			if e == nil {
				t.Fatalf("第 %d 项非法输入未返回错误", idx)
			}
			if strings.Contains(e.Error(), marker) {
				t.Fatalf("第 %d 项错误消息回显了敏感标记: %q", idx, e.Error())
			}
		}
		if strings.Contains(store.String(), marker) {
			t.Fatalf("store.String() 回显了敏感标记")
		}
	})

	t.Run("并发读写撤销无竞争且状态一致", func(t *testing.T) {
		store, err := NewIsolatedKeyStore(NewMemorySecretBackend())
		if err != nil {
			t.Fatalf("创建隔离 KeyStore 失败: %v", err)
		}

		const workers = 16
		var wg sync.WaitGroup
		errCh := make(chan error, workers*4)

		for i := 0; i < workers; i++ {
			i := i
			wg.Add(1)
			go func() {
				defer wg.Done()
				keyID := fmt.Sprintf("worker-key-%d", i)
				secret := []byte(fmt.Sprintf("isolated-test-secret-payload-%02d", i))
				ref, err := store.Put(SecretKindSnapshotKey, keyID, secret)
				if err != nil {
					errCh <- err
					return
				}
				if err := store.UseLocalSecret(ref, SecretKindSnapshotKey, func(got []byte) error {
					if !bytes.Equal(got, secret) {
						return fmt.Errorf("secret mismatch for worker %d", i)
					}
					return nil
				}); err != nil {
					errCh <- err
					return
				}
				_ = store.ListRefs()
				_ = store.Diagnose()
				if err := store.Delete(ref); err != nil {
					errCh <- err
					return
				}
			}()
		}

		wg.Wait()
		close(errCh)
		for err := range errCh {
			t.Fatalf("并发操作出现错误: %v", err)
		}
		if got := store.Diagnose().EntryCount; got != 0 {
			t.Fatalf("并发全部撤销后条目数期望 0，实际=%d", got)
		}
	})
}
