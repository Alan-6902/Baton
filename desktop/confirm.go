package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

const maxSerenaProjectFiles = 30000

var (
	errConfirmRejected = errors.New("confirm-rejected")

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

	allowedSerenaOrigins = map[string]bool{
		"ui":  true,
		"cli": true,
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

type registeredPreview struct {
	spec SerenaPreviewSpec
	used bool
}

type bridgePreviewEntry struct {
	projectID     string
	rootBindingID string
	operation     string
	used          bool
}

// ConfirmGate 持有一次性的预览登记表、Bridge 预览绑定表与同根并发互斥锁。
type ConfirmGate struct {
	mu             sync.Mutex
	previews       map[string]*registeredPreview
	activeRoots    map[string]bool
	bridgePreviews map[string]*bridgePreviewEntry
}

// NewConfirmGate 创建受控原生确认门禁实例。
func NewConfirmGate() *ConfirmGate {
	return &ConfirmGate{
		previews:       make(map[string]*registeredPreview),
		activeRoots:    make(map[string]bool),
		bridgePreviews: make(map[string]*bridgePreviewEntry),
	}
}

// ComputePreviewFingerprint 按规范字段集合计算确定性 SHA-256 预览指纹。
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
	if strings.TrimSpace(spec.LoopbackTrustNotice) == "" || len(spec.MissingSources) == 0 {
		return "missing-trust-or-source-notice"
	}
	if code, blocked := conflictAdmissionStates[spec.AdmissionState]; blocked {
		return code
	}
	if spec.Action == "unregister" {
		if spec.ProcessState != "stopped" || spec.DesiredState != "stopped" {
			return "not-stopped"
		}
	}
	return ""
}

func requiredConfirmChecks(spec SerenaPreviewSpec) []string {
	checks := []string{"loopback-trust", "isolated-drill", "host-boundary"}
	if spec.HasJava {
		checks = append(checks, "java-memory-cost")
	}
	if spec.Action == "exempt-add" || spec.Action == "exempt-remove" {
		checks = append(checks, "whitelist-ui-boundary")
	}
	if spec.Action == "unregister" {
		checks = append(checks, "stopped-before-unregister")
	}
	return checks
}

// RegisterPreview 校验并登记一份受控隔离预览，供后续一次性确认核验。
func (g *ConfirmGate) RegisterPreview(spec SerenaPreviewSpec) (string, error) {
	if g == nil {
		return "", errConfirmRejected
	}
	if reason := validateSerenaPreviewSpec(spec); reason != "" {
		return "", errConfirmRejected
	}
	fp := ComputePreviewFingerprint(spec)
	if spec.Fingerprint != "" && spec.Fingerprint != fp {
		return "", errConfirmRejected
	}
	spec.Fingerprint = fp
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.previews == nil {
		g.previews = make(map[string]*registeredPreview)
	}
	g.previews[fp] = &registeredPreview{spec: spec, used: false}
	return fp, nil
}

// AcquireRootLock 占用同规范根的并发互斥锁；已被占用时返回 false。
func (g *ConfirmGate) AcquireRootLock(root string) (func(), bool) {
	if g == nil || root == "" {
		return func() {}, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.activeRoots == nil {
		g.activeRoots = make(map[string]bool)
	}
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

// RegisterBridgePreview 在 Bridge 层记录来自服务端核验通过的 serena.preview 绑定，防止未预览伪造或跨项目重放。
func (g *ConfirmGate) RegisterBridgePreview(projectID, rootBindingID, operation, fingerprint string) {
	if g == nil || !fingerprintPattern.MatchString(fingerprint) {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.bridgePreviews == nil {
		g.bridgePreviews = make(map[string]*bridgePreviewEntry)
	}
	g.bridgePreviews[fingerprint] = &bridgePreviewEntry{
		projectID:     projectID,
		rootBindingID: rootBindingID,
		operation:     operation,
		used:          false,
	}
}

// ConsumeBridgePreview 在 Bridge 转发 serena.confirm 前一次性核验并消费预览绑定。
func (g *ConfirmGate) ConsumeBridgePreview(projectID, rootBindingID, operation, fingerprint string) error {
	if g == nil || !fingerprintPattern.MatchString(fingerprint) {
		return errBridgeRejected
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	entry, ok := g.bridgePreviews[fingerprint]
	if !ok || entry.used {
		return errBridgeRejected
	}
	if entry.projectID != projectID || entry.rootBindingID != rootBindingID || entry.operation != operation {
		return errBridgeRejected
	}
	entry.used = true
	return nil
}

func rejectConfirm(reason, notice, fp string) (ConfirmOutcome, error) {
	return ConfirmOutcome{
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

// ConfirmAction 执行原生确认门禁：绑定规范根、项目身份、动作、预览指纹与实时事实，
// 拒绝未登记伪造、取消/拒绝、漏勾核对项、重放、陈旧、换根、软链、跨根、换动作、并发写与未停注销；
// 永远无真实管理执行能力，绝不产生真实副作用。
func ConfirmAction(gate *ConfirmGate, preview SerenaPreviewSpec, current SerenaPreviewSpec, decision ConfirmDecision) (ConfirmOutcome, error) {
	if gate == nil {
		return rejectConfirm("no-trusted-gate", "缺少受控确认门禁实例，默认拒绝。", preview.Fingerprint)
	}
	if reason := validateSerenaPreviewSpec(preview); reason != "" {
		return rejectConfirm(reason, "预览快照未通过安全门禁，已拒绝确认。", preview.Fingerprint)
	}
	if current.SymlinkDetected {
		return rejectConfirm("symlink-root-rejected", "目标目录已变为软链，已安全拒绝。", preview.Fingerprint)
	}
	if reason := validateSerenaPreviewSpec(current); reason != "" {
		return rejectConfirm(reason, "当前实时状态未通过安全门禁，已拒绝确认。", preview.Fingerprint)
	}

	expectedFP := ComputePreviewFingerprint(preview)
	if preview.Fingerprint != expectedFP {
		return rejectConfirm("forged-approval", "预览指纹与快照内容不一致，疑似伪造，已拒绝。", preview.Fingerprint)
	}

	gate.mu.Lock()
	defer gate.mu.Unlock()

	reg, exists := gate.previews[expectedFP]
	if !exists {
		return rejectConfirm("forged-approval", "未找到对应登记预览，已拒绝伪造确认。", expectedFP)
	}
	if reg.used {
		return rejectConfirm("approval-replayed", "一次性确认已消费，禁止重放。", expectedFP)
	}

	// 用户显式取消：安全失效原预览且不报错
	if decision.Cancelled {
		reg.used = true
		return ConfirmOutcome{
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
		reg.used = true
		return rejectConfirm("permission-denied", "未获得本人明确批准，操作已拒绝。", expectedFP)
	}

	// 核验决策绑定（动作、规范根、项目身份、渠道、指纹）
	if decision.Action != preview.Action || current.Action != preview.Action {
		reg.used = true
		return rejectConfirm("action-mismatch", "确认动作与原预览不一致，禁止换动作复用。", expectedFP)
	}
	if decision.TargetRoot != preview.CanonicalRoot || current.CanonicalRoot != preview.CanonicalRoot {
		reg.used = true
		return rejectConfirm("cross-root-approval", "目标规范根与原预览不一致，禁止跨根复用。", expectedFP)
	}
	if decision.ProjectID != preview.ProjectID || decision.RootBindingID != preview.RootBindingID ||
		current.ProjectID != preview.ProjectID || current.RootBindingID != preview.RootBindingID {
		reg.used = true
		return rejectConfirm("project-mismatch", "项目身份与原预览绑定不一致，已拒绝。", expectedFP)
	}
	if decision.Origin != preview.Origin {
		reg.used = true
		if preview.Action == "exempt-add" || preview.Action == "exempt-remove" {
			return rejectConfirm("ui-approval-required", "白名单操作仅允许受权 UI 渠道。", expectedFP)
		}
		return rejectConfirm("permission-denied", "授权渠道与原预览不一致，已拒绝。", expectedFP)
	}
	if decision.Fingerprint != expectedFP {
		reg.used = true
		return rejectConfirm("forged-approval", "确认指纹与原预览不匹配，已拒绝。", expectedFP)
	}

	// 核验物理根身份与当前实时事实指纹
	if current.RootIdentity != preview.RootIdentity {
		reg.used = true
		return rejectConfirm("root-changed", "预览后目标目录物理身份已变化（换根），已拒绝。", expectedFP)
	}
	if ComputePreviewFingerprint(current) != expectedFP {
		reg.used = true
		return rejectConfirm("stale-preview", "预览确认后项目文件数或事实已漂移，请重新预览。", expectedFP)
	}

	// 核验逐项勾选全部必填确认项
	acked := make(map[string]bool, len(decision.AcknowledgedChecks))
	for _, id := range decision.AcknowledgedChecks {
		acked[id] = true
	}
	for _, reqID := range requiredConfirmChecks(preview) {
		if !acked[reqID] {
			reg.used = true
			return rejectConfirm("permission-denied", "缺少必填逐项确认项，已拒绝。", expectedFP)
		}
	}

	// 核验同规范根并发写互斥
	if gate.activeRoots[preview.CanonicalRoot] {
		reg.used = true
		return rejectConfirm("concurrent-write", "同一规范根存在并发操作，已按互斥锁拒绝。", expectedFP)
	}

	// 消费一次性确认并返回无副作用隔离演练通过结果
	reg.used = true
	return ConfirmOutcome{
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
