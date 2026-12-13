package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

const (
	maxSerenaProjectFiles     = 30000
	maxPendingConfirmPreviews = 128
	maxConsumedConfirmRing    = 256
)

var (
	errConfirmRejected  = errors.New("confirm-rejected")
	serenaLangPattern   = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]{0,31}$`)
	serenaProjectHosts  = map[string]bool{"claude": true, "cursor": true, "codex": true, "kiro": true, "pi": true}
	allowedDesiredState = map[string]bool{"running": true, "stopped": true, "unknown": true}
	allowedProcessState = map[string]bool{"running": true, "stopped": true, "unknown": true, "unverified": true}

	allowedSerenaOperations = map[string]bool{
		"register":        true,
		"start":           true,
		"stop":            true,
		"restart":         true,
		"unregister":      true,
		"reconcile-hosts": true,
		"exempt-add":      true,
		"exempt-remove":   true,
	}

	allowedTakeoverOperations = map[string]bool{
		"plan-takeover":     true,
		"apply-takeover":    true,
		"rollback-takeover": true,
		"resume-desired":    true,
	}

	allowedSerenaOrigins = map[string]bool{
		"ui":  true,
		"cli": true,
	}

	validAdmissionStates = map[string]bool{
		"registered":   true,
		"unregistered": true,
		"exempted":     true,
	}

	conflictAdmissionStates = map[string]string{
		"invalid-registry":   "invalid-registry",
		"duplicate-port":     "duplicate-port",
		"duplicate-root":     "duplicate-root",
		"invalid-exemptions": "invalid-exemptions",
		"partial":            "partial-registration",
		"permission-denied":  "permission-denied",
		"unverified":         "unverified-facts",
	}
)

// SerenaPreviewSpec 表示一次 Serena 管理预览的不可变事实快照（仅隔离演练，绝不启用真实执行）。
type SerenaPreviewSpec struct {
	PreviewID            string
	CanonicalRoot        string
	RootIdentity         string
	SymlinkDetected      bool
	ProjectID            string
	RootBindingID        string
	Action               string
	Origin               string
	FileCount            int
	Languages            []string
	HasJava              bool
	AdmissionState       string
	DesiredState         string
	ProcessState         string
	HostPlanDigest       string
	LoopbackTrustNotice  string
	MissingSources       []string
	IsolatedDrill        bool
	RealExecutionEnabled bool
	Fingerprint          string
}

// ConfirmDecision 表示用户针对指定预览的一次显式逐项确认或取消决定。
type ConfirmDecision struct {
	PreviewID          string
	Approved           bool
	Cancelled          bool
	AcknowledgedChecks []string
	TargetRoot         string
	ProjectID          string
	RootBindingID      string
	Action             string
	Origin             string
	Fingerprint        string
}

// ConfirmOutcome 表示原生确认门禁的结果（永远无真实副作用）。
type ConfirmOutcome struct {
	PreviewID             string
	Approved              bool
	Cancelled             bool
	IsolatedDrill         bool
	RealExecutionEnabled  bool
	RealEffectApplied     bool
	DesiredStatePreserved bool
	ReasonCode            string
	Notice                string
	Fingerprint           string
}

// BridgePreviewRecord 保存经 Bridge 核验通过的一次性受信预览绑定与精确必填核对集合。
type BridgePreviewRecord struct {
	PreviewID      string
	ProjectID      string
	RootBindingID  string
	Operation      string
	Fingerprint    string
	RequiredChecks []string
}

type registeredPreview struct {
	previewID string
	scopeKey  string
	spec      SerenaPreviewSpec
}

type bridgePreviewEntry struct {
	rec      BridgePreviewRecord
	scopeKey string
}

// ConfirmGate 持有按独立 previewID 索引的有界待确认表、有界已消费环与同根并发互斥锁；
// 区分稳定事实指纹与每次签发身份，确保取消、拒绝、重复预览和重连绝不复活旧批准，且不无限堆积记录。
type ConfirmGate struct {
	mu                 sync.Mutex
	previews           map[string]*registeredPreview
	previewOrder       []string
	consumedSet        map[string]bool
	consumedRing       []string
	activeRoots        map[string]bool
	bridgePreviews     map[string]*bridgePreviewEntry
	bridgeOrder        []string
	bridgeConsumedSet  map[string]bool
	bridgeConsumedRing []string
}

// NewConfirmGate 创建受控原生确认门禁实例。
func NewConfirmGate() *ConfirmGate {
	return &ConfirmGate{
		previews:          make(map[string]*registeredPreview),
		consumedSet:       make(map[string]bool),
		activeRoots:       make(map[string]bool),
		bridgePreviews:    make(map[string]*bridgePreviewEntry),
		bridgeConsumedSet: make(map[string]bool),
	}
}

func newPreviewID() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		sum := sha256.Sum256([]byte("baton-preview-fallback"))
		return "prv-" + hex.EncodeToString(sum[:16])
	}
	return "prv-" + hex.EncodeToString(raw[:])
}

func (g *ConfirmGate) initLocked() {
	if g.previews == nil {
		g.previews = make(map[string]*registeredPreview)
	}
	if g.consumedSet == nil {
		g.consumedSet = make(map[string]bool)
	}
	if g.activeRoots == nil {
		g.activeRoots = make(map[string]bool)
	}
	if g.bridgePreviews == nil {
		g.bridgePreviews = make(map[string]*bridgePreviewEntry)
	}
	if g.bridgeConsumedSet == nil {
		g.bridgeConsumedSet = make(map[string]bool)
	}
}

func appendBoundedConsumed(set map[string]bool, ring *[]string, id string) {
	if id == "" || set[id] {
		return
	}
	set[id] = true
	*ring = append(*ring, id)
	for len(*ring) > maxConsumedConfirmRing {
		oldest := (*ring)[0]
		*ring = (*ring)[1:]
		delete(set, oldest)
	}
}

func removeOrderID(order *[]string, id string) {
	items := *order
	for i, v := range items {
		if v == id {
			*order = append(items[:i], items[i+1:]...)
			return
		}
	}
}

func hasJavaLanguage(languages []string) bool {
	for _, lang := range languages {
		if strings.EqualFold(lang, "java") {
			return true
		}
	}
	return false
}

func validateOperationStateMatrix(action, admission, desired, process string) string {
	if !allowedSerenaOperations[action] {
		return "invalid-action"
	}
	if !allowedDesiredState[desired] || !allowedProcessState[process] {
		return "unverified-facts"
	}
	if desired == "stopped" && process == "running" {
		return "desired-state-conflict"
	}
	if code, blocked := conflictAdmissionStates[admission]; blocked {
		return code
	}
	if !validAdmissionStates[admission] {
		return "invalid-admission-state"
	}

	switch action {
	case "register":
		if admission == "registered" {
			return "already-registered"
		}
		if admission == "exempted" {
			return "already-exempted"
		}
		if admission != "unregistered" {
			return "unverified-facts"
		}
	case "start", "stop", "restart":
		if admission != "registered" {
			return "not-registered"
		}
		if process != "running" && process != "stopped" {
			return "unverified-facts"
		}
	case "reconcile-hosts":
		if admission != "registered" {
			return "not-registered"
		}
	case "unregister":
		if admission != "registered" {
			return "not-registered"
		}
		if process != "stopped" || desired != "stopped" {
			return "not-stopped"
		}
	case "exempt-add":
		if admission == "registered" {
			return "already-registered"
		}
		if admission == "exempted" {
			return "already-exempted"
		}
		if admission != "unregistered" {
			return "unverified-facts"
		}
	case "exempt-remove":
		if admission != "exempted" {
			return "not-exempted"
		}
	}
	return ""
}

func requiredConfirmChecksFor(action string, hasJava bool) []string {
	checks := []string{"loopback-trust", "isolated-drill", "host-boundary"}
	if hasJava {
		checks = append(checks, "java-memory-cost")
	}
	if action == "exempt-add" || action == "exempt-remove" {
		checks = append(checks, "whitelist-ui-boundary")
	}
	if action == "unregister" {
		checks = append(checks, "stopped-before-unregister")
	}
	return checks
}

// exactChecksMatch 校验已勾选确认集合与精确必填集合完全一致（无缺失、无重复、无未知 ID、零空数组放行）。
func exactChecksMatch(required []string, acknowledged []string) bool {
	if len(required) == 0 || len(acknowledged) != len(required) {
		return false
	}
	reqSet := make(map[string]bool, len(required))
	for _, r := range required {
		if reqSet[r] {
			return false
		}
		reqSet[r] = true
	}
	seen := make(map[string]bool, len(acknowledged))
	for _, a := range acknowledged {
		if !reqSet[a] || seen[a] {
			return false
		}
		seen[a] = true
	}
	return len(seen) == len(reqSet)
}

// ComputePreviewFingerprint 按规范事实字段集合计算确定性 SHA-256 预览指纹（与每次签发 PreviewID 解耦）。
func ComputePreviewFingerprint(spec SerenaPreviewSpec) string {
	langs := append([]string(nil), spec.Languages...)
	sources := append([]string(nil), spec.MissingSources...)
	sort.Strings(sources)
	canonical := struct {
		V                    int      `json:"v"`
		CanonicalRoot        string   `json:"canonicalRoot"`
		RootIdentity         string   `json:"rootIdentity"`
		SymlinkDetected      bool     `json:"symlinkDetected"`
		ProjectID            string   `json:"projectId"`
		RootBindingID        string   `json:"rootBindingId"`
		Action               string   `json:"action"`
		Origin               string   `json:"origin"`
		FileCount            int      `json:"fileCount"`
		Languages            []string `json:"languages"`
		HasJava              bool     `json:"hasJava"`
		AdmissionState       string   `json:"admissionState"`
		DesiredState         string   `json:"desiredState"`
		ProcessState         string   `json:"processState"`
		HostPlanDigest       string   `json:"hostPlanDigest"`
		LoopbackTrustNotice  string   `json:"loopbackTrustNotice"`
		MissingSources       []string `json:"missingSources"`
		IsolatedDrill        bool     `json:"isolatedDrill"`
		RealExecutionEnabled bool     `json:"realExecutionEnabled"`
	}{
		V:                    1,
		CanonicalRoot:        spec.CanonicalRoot,
		RootIdentity:         spec.RootIdentity,
		SymlinkDetected:      spec.SymlinkDetected,
		ProjectID:            spec.ProjectID,
		RootBindingID:        spec.RootBindingID,
		Action:               spec.Action,
		Origin:               spec.Origin,
		FileCount:            spec.FileCount,
		Languages:            langs,
		HasJava:              spec.HasJava,
		AdmissionState:       spec.AdmissionState,
		DesiredState:         spec.DesiredState,
		ProcessState:         spec.ProcessState,
		HostPlanDigest:       spec.HostPlanDigest,
		LoopbackTrustNotice:  spec.LoopbackTrustNotice,
		MissingSources:       sources,
		IsolatedDrill:        spec.IsolatedDrill,
		RealExecutionEnabled: spec.RealExecutionEnabled,
	}
	raw, _ := json.Marshal(canonical)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func validateSerenaPreviewSpec(spec SerenaPreviewSpec) string {
	if !spec.IsolatedDrill || spec.RealExecutionEnabled {
		return "real-management-disabled"
	}
	if !allowedSerenaOperations[spec.Action] {
		return "invalid-action"
	}
	if !allowedSerenaOrigins[spec.Origin] {
		return "invalid-origin"
	}
	if (spec.Action == "exempt-add" || spec.Action == "exempt-remove") && spec.Origin != "ui" {
		return "ui-approval-required"
	}
	if spec.SymlinkDetected {
		return "symlink-root-rejected"
	}
	if spec.CanonicalRoot == "" || !filepath.IsAbs(spec.CanonicalRoot) || filepath.Clean(spec.CanonicalRoot) != spec.CanonicalRoot || spec.RootIdentity == "" {
		return "invalid-root"
	}
	if !idPattern.MatchString(spec.ProjectID) || !idPattern.MatchString(spec.RootBindingID) {
		return "invalid-project-ref"
	}
	if spec.FileCount < 0 {
		return "invalid-file-count"
	}
	if spec.FileCount > maxSerenaProjectFiles {
		return "over-limit"
	}
	if len(spec.Languages) == 0 {
		return "invalid-project-meta"
	}
	for _, lang := range spec.Languages {
		if !serenaLangPattern.MatchString(lang) {
			return "invalid-project-meta"
		}
	}
	if spec.HasJava != hasJavaLanguage(spec.Languages) {
		return "invalid-project-meta"
	}
	if strings.TrimSpace(spec.LoopbackTrustNotice) == "" || len(spec.MissingSources) == 0 {
		return "missing-trust-or-source-notice"
	}
	return validateOperationStateMatrix(spec.Action, spec.AdmissionState, spec.DesiredState, spec.ProcessState)
}

func requiredConfirmChecks(spec SerenaPreviewSpec) []string {
	return requiredConfirmChecksFor(spec.Action, spec.HasJava)
}

// RegisterPreview 校验并签发一份独立一次性预览身份（previewID）与稳定事实指纹（fp）；
// 相同事实重复预览只产生全新 previewID 并淘汰同作用域旧活跃记录，绝不复活已消费旧确认。
func (g *ConfirmGate) RegisterPreview(spec SerenaPreviewSpec) (string, string, error) {
	if g == nil {
		return "", "", errConfirmRejected
	}
	if reason := validateSerenaPreviewSpec(spec); reason != "" {
		return "", "", errConfirmRejected
	}
	fp := ComputePreviewFingerprint(spec)
	if spec.Fingerprint != "" && spec.Fingerprint != fp {
		return "", "", errConfirmRejected
	}
	spec.Fingerprint = fp

	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()

	pid := spec.PreviewID
	if pid == "" {
		pid = newPreviewID()
	} else if !idPattern.MatchString(pid) {
		return "", "", errConfirmRejected
	}
	if _, exists := g.previews[pid]; exists || g.consumedSet[pid] {
		return "", "", errConfirmRejected
	}
	spec.PreviewID = pid

	scopeKey := spec.CanonicalRoot + "::" + spec.Action
	for oldID, oldEntry := range g.previews {
		if oldEntry.scopeKey == scopeKey {
			delete(g.previews, oldID)
			removeOrderID(&g.previewOrder, oldID)
			appendBoundedConsumed(g.consumedSet, &g.consumedRing, oldID)
		}
	}

	g.previews[pid] = &registeredPreview{previewID: pid, scopeKey: scopeKey, spec: spec}
	g.previewOrder = append(g.previewOrder, pid)
	for len(g.previewOrder) > maxPendingConfirmPreviews {
		oldest := g.previewOrder[0]
		g.previewOrder = g.previewOrder[1:]
		delete(g.previews, oldest)
		appendBoundedConsumed(g.consumedSet, &g.consumedRing, oldest)
	}
	return pid, fp, nil
}

// AcquireRootLock 占用同规范根的并发互斥锁；已被占用时返回 false。
func (g *ConfirmGate) AcquireRootLock(root string) (func(), bool) {
	if g == nil || root == "" {
		return func() {}, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()
	if g.activeRoots[root] {
		return func() {}, false
	}
	g.activeRoots[root] = true
	released := false
	return func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		if !released {
			delete(g.activeRoots, root)
			released = true
		}
	}, true
}

// RegisterBridgePreview 在 Bridge 层登记经核验的受信预览（含独立 previewID 与精确必填核对集合）；
// 同项目同动作重复预览淘汰旧未消费记录并写入有界已消费环，绝不复活旧批准。
func (g *ConfirmGate) RegisterBridgePreview(rec BridgePreviewRecord) error {
	if g == nil || !idPattern.MatchString(rec.PreviewID) || !idPattern.MatchString(rec.ProjectID) ||
		!idPattern.MatchString(rec.RootBindingID) || (!allowedSerenaOperations[rec.Operation] && !allowedTakeoverOperations[rec.Operation]) ||
		!fingerprintPattern.MatchString(rec.Fingerprint) || len(rec.RequiredChecks) == 0 {
		return errBridgeRejected
	}
	seenCheck := make(map[string]bool, len(rec.RequiredChecks))
	for _, cid := range rec.RequiredChecks {
		if !idPattern.MatchString(cid) || seenCheck[cid] {
			return errBridgeRejected
		}
		seenCheck[cid] = true
	}
	checksCopy := append([]string(nil), rec.RequiredChecks...)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()

	if _, exists := g.bridgePreviews[rec.PreviewID]; exists || g.bridgeConsumedSet[rec.PreviewID] {
		return errBridgeRejected
	}
	scopeKey := rec.ProjectID + "::" + rec.RootBindingID + "::" + rec.Operation
	for oldID, oldEntry := range g.bridgePreviews {
		if oldEntry.scopeKey == scopeKey {
			delete(g.bridgePreviews, oldID)
			removeOrderID(&g.bridgeOrder, oldID)
			appendBoundedConsumed(g.bridgeConsumedSet, &g.bridgeConsumedRing, oldID)
		}
	}
	rec.RequiredChecks = checksCopy
	g.bridgePreviews[rec.PreviewID] = &bridgePreviewEntry{rec: rec, scopeKey: scopeKey}
	g.bridgeOrder = append(g.bridgeOrder, rec.PreviewID)
	for len(g.bridgeOrder) > maxPendingConfirmPreviews {
		oldest := g.bridgeOrder[0]
		g.bridgeOrder = g.bridgeOrder[1:]
		delete(g.bridgePreviews, oldest)
		appendBoundedConsumed(g.bridgeConsumedSet, &g.bridgeConsumedRing, oldest)
	}
	return nil
}

// EvictBridgePreviews 淘汰同作用域下尚未消费的旧 Bridge 预览并写入有界已消费环，
// 确保失败或被阻断的新预览也不会让旧批准继续存活。
func (g *ConfirmGate) EvictBridgePreviews(projectID, rootBindingID, operation string) {
	if g == nil || projectID == "" || rootBindingID == "" || operation == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()
	scopeKey := projectID + "::" + rootBindingID + "::" + operation
	applyScope := projectID + "::" + rootBindingID + "::apply-takeover"
	for oldID, oldEntry := range g.bridgePreviews {
		if oldEntry.scopeKey == scopeKey || (operation == "plan-takeover" && oldEntry.scopeKey == applyScope) {
			delete(g.bridgePreviews, oldID)
			removeOrderID(&g.bridgeOrder, oldID)
			appendBoundedConsumed(g.bridgeConsumedSet, &g.bridgeConsumedRing, oldID)
		}
	}
}

// VerifyAndConsumeBridgeConfirm 在 Bridge 转发 serena.confirm 前依据受信预览核验决策、四字段绑定与精确必勾集合，
// 并一次性消费该 previewID；任何未预览、重放、跨项目、换动作、指纹错配、空数组或漏勾项均直接拦截，不触达服务端。
func (g *ConfirmGate) VerifyAndConsumeBridgeConfirm(
	previewID, projectID, rootBindingID, operation, fingerprint, decision string,
	acknowledgedChecks []string,
) error {
	if g == nil || !idPattern.MatchString(previewID) || !fingerprintPattern.MatchString(fingerprint) {
		return errBridgeRejected
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()

	if g.bridgeConsumedSet[previewID] {
		return errBridgeRejected
	}
	entry, ok := g.bridgePreviews[previewID]
	if !ok {
		return errBridgeRejected
	}
	// 核验前立即一次性消费，取消、拒绝、错配或失败均不复活旧批准。
	delete(g.bridgePreviews, previewID)
	removeOrderID(&g.bridgeOrder, previewID)
	appendBoundedConsumed(g.bridgeConsumedSet, &g.bridgeConsumedRing, previewID)

	rec := entry.rec
	if rec.ProjectID != projectID || rec.RootBindingID != rootBindingID ||
		rec.Operation != operation || rec.Fingerprint != fingerprint {
		return errBridgeRejected
	}
	if decision == "cancel" {
		if len(acknowledgedChecks) != 0 {
			return errBridgeRejected
		}
		return nil
	}
	if decision != "approve" {
		return errBridgeRejected
	}
	if !exactChecksMatch(rec.RequiredChecks, acknowledgedChecks) {
		return errBridgeRejected
	}
	return nil
}

// ResetBridgePreviews 在 Bridge 断开重连时清空所有未消费的活跃预览并记入有界已消费环，重连不复活旧确认。
func (g *ConfirmGate) ResetBridgePreviews() {
	if g == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.initLocked()
	for _, id := range g.bridgeOrder {
		delete(g.bridgePreviews, id)
		appendBoundedConsumed(g.bridgeConsumedSet, &g.bridgeConsumedRing, id)
	}
	g.bridgeOrder = nil
}

func rejectConfirm(previewID, reason, notice, fp string) (ConfirmOutcome, error) {
	return ConfirmOutcome{
		PreviewID:             previewID,
		Approved:              false,
		Cancelled:             false,
		IsolatedDrill:         true,
		RealExecutionEnabled:  false,
		RealEffectApplied:     false,
		DesiredStatePreserved: true,
		ReasonCode:            reason,
		Notice:                notice,
		Fingerprint:           fp,
	}, errConfirmRejected
}

// ConfirmAction 执行原生确认门禁：按独立 previewID + 稳定事实指纹双绑定规范根、项目身份、动作与实时事实，
// 拒绝未登记伪造、取消/拒绝、漏勾核对项、重放、陈旧、换根、软链、跨根、换动作、并发写与未停注销；
// 永远无真实管理执行能力，绝不产生真实副作用。
func ConfirmAction(gate *ConfirmGate, preview SerenaPreviewSpec, current SerenaPreviewSpec, decision ConfirmDecision) (ConfirmOutcome, error) {
	if gate == nil {
		return rejectConfirm(preview.PreviewID, "no-trusted-gate", "缺少受控确认门禁实例，默认拒绝。", preview.Fingerprint)
	}
	if reason := validateSerenaPreviewSpec(preview); reason != "" {
		return rejectConfirm(preview.PreviewID, reason, "预览快照未通过安全门禁，已拒绝确认。", preview.Fingerprint)
	}
	if current.SymlinkDetected {
		return rejectConfirm(preview.PreviewID, "symlink-root-rejected", "目标目录已变为软链，已安全拒绝。", preview.Fingerprint)
	}
	if reason := validateSerenaPreviewSpec(current); reason != "" {
		return rejectConfirm(preview.PreviewID, reason, "当前实时状态未通过安全门禁，已拒绝确认。", preview.Fingerprint)
	}

	expectedFP := ComputePreviewFingerprint(preview)
	if preview.Fingerprint != expectedFP {
		return rejectConfirm(preview.PreviewID, "forged-approval", "预览指纹与快照内容不一致，疑似伪造，已拒绝。", preview.Fingerprint)
	}
	if !idPattern.MatchString(preview.PreviewID) {
		return rejectConfirm(preview.PreviewID, "forged-approval", "缺少受控签发预览标识，已拒绝伪造确认。", expectedFP)
	}

	gate.mu.Lock()
	defer gate.mu.Unlock()
	gate.initLocked()

	if gate.consumedSet[preview.PreviewID] {
		return rejectConfirm(preview.PreviewID, "approval-replayed", "一次性确认已消费，禁止重放。", expectedFP)
	}
	reg, exists := gate.previews[preview.PreviewID]
	if !exists || reg.spec.Fingerprint != expectedFP {
		return rejectConfirm(preview.PreviewID, "forged-approval", "未找到对应登记预览，已拒绝伪造确认。", expectedFP)
	}

	// 立即一次性移出活跃表并写入有界已消费环；无论取消、拒绝还是成功均永不复活。
	delete(gate.previews, preview.PreviewID)
	removeOrderID(&gate.previewOrder, preview.PreviewID)
	appendBoundedConsumed(gate.consumedSet, &gate.consumedRing, preview.PreviewID)

	// 用户显式取消：安全失效原预览且不报错
	if decision.Cancelled {
		return ConfirmOutcome{
			PreviewID:             preview.PreviewID,
			Approved:              false,
			Cancelled:             true,
			IsolatedDrill:         true,
			RealExecutionEnabled:  false,
			RealEffectApplied:     false,
			DesiredStatePreserved: true,
			ReasonCode:            "cancelled",
			Notice:                "用户已取消确认，未发生任何变更。",
			Fingerprint:           expectedFP,
		}, nil
	}

	// 用户拒绝
	if !decision.Approved {
		return rejectConfirm(preview.PreviewID, "permission-denied", "未获得本人明确批准，操作已拒绝。", expectedFP)
	}

	// 核验决策绑定（签发 ID、动作、规范根、项目身份、渠道、指纹）
	if decision.PreviewID != preview.PreviewID {
		return rejectConfirm(preview.PreviewID, "forged-approval", "确认签发标识与原预览不一致，已拒绝。", expectedFP)
	}
	if decision.Action != preview.Action || current.Action != preview.Action {
		return rejectConfirm(preview.PreviewID, "action-mismatch", "确认动作与原预览不一致，禁止换动作复用。", expectedFP)
	}
	if decision.TargetRoot != preview.CanonicalRoot || current.CanonicalRoot != preview.CanonicalRoot {
		return rejectConfirm(preview.PreviewID, "cross-root-approval", "目标规范根与原预览不一致，禁止跨根复用。", expectedFP)
	}
	if decision.ProjectID != preview.ProjectID || decision.RootBindingID != preview.RootBindingID ||
		current.ProjectID != preview.ProjectID || current.RootBindingID != preview.RootBindingID {
		return rejectConfirm(preview.PreviewID, "project-mismatch", "项目身份与原预览绑定不一致，已拒绝。", expectedFP)
	}
	if decision.Origin != preview.Origin {
		if preview.Action == "exempt-add" || preview.Action == "exempt-remove" {
			return rejectConfirm(preview.PreviewID, "ui-approval-required", "白名单操作仅允许受权 UI 渠道。", expectedFP)
		}
		return rejectConfirm(preview.PreviewID, "permission-denied", "授权渠道与原预览不一致，已拒绝。", expectedFP)
	}
	if decision.Fingerprint != expectedFP {
		return rejectConfirm(preview.PreviewID, "forged-approval", "确认指纹与原预览不匹配，已拒绝。", expectedFP)
	}

	// 核验物理根身份与当前实时事实指纹
	if current.RootIdentity != preview.RootIdentity {
		return rejectConfirm(preview.PreviewID, "root-changed", "预览后目标目录物理身份已变化（换根），已拒绝。", expectedFP)
	}
	if ComputePreviewFingerprint(current) != expectedFP {
		return rejectConfirm(preview.PreviewID, "stale-preview", "预览确认后项目文件数或事实已漂移，请重新预览。", expectedFP)
	}

	// 核验精确逐项勾选集合（无缺失、无重复、无未知 ID）
	if !exactChecksMatch(requiredConfirmChecks(preview), decision.AcknowledgedChecks) {
		return rejectConfirm(preview.PreviewID, "permission-denied", "缺少必填逐项确认项或包含非法确认项，已拒绝。", expectedFP)
	}

	// 核验同规范根并发写互斥
	if gate.activeRoots[preview.CanonicalRoot] {
		return rejectConfirm(preview.PreviewID, "concurrent-write", "同一规范根存在并发操作，已按互斥锁拒绝。", expectedFP)
	}

	return ConfirmOutcome{
		PreviewID:             preview.PreviewID,
		Approved:              true,
		Cancelled:             false,
		IsolatedDrill:         true,
		RealExecutionEnabled:  false,
		RealEffectApplied:     false,
		DesiredStatePreserved: true,
		ReasonCode:            "isolated-drill-only",
		Notice:                "原生逐项确认校验通过（仅隔离演练）；真实管理未启用，零写入且保留停用意图。",
		Fingerprint:           expectedFP,
	}, nil
}
