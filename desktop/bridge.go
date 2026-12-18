package main

import (
	"bufio"
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// 与 src/workbench/ipc.ts、service.ts 的线协议一致；版本锁 protocol 段记录同一组值，测试逐项核对。
const (
	ipcVersion            = 1
	socketName            = "workbench.sock"
	keyName               = "workbench.key"
	managerLockName       = "window.lock"
	keyBytes              = 32
	bootstrapFD           = 3 // 首次启动时服务经这个专用管道交回凭据
	bootstrapFlag         = "--bootstrap-fd3"
	maxRequestBytes            = 4096
	maxReplyBytes              = 512 * 1024
	maxSocketBytes             = 103 // macOS sockaddr_un.sun_path 留出结尾 NUL
	boundNameBytes             = 18  // 服务先绑定的同目录临时名：分隔符、点号与 16 位十六进制
	unselectedProjectID        = "proj-unselected"
	unselectedRootBindingID    = "root-unselected"
	actionHealth               = "health"
	actionWorkbenchState       = "workbench.state"
	actionProjectCheck         = "project.check"
	actionPrepareGraph         = "project.prepare-graph"
	actionTeamPreview          = "team.preview"
	actionTeamApply            = "team.apply"
	actionResourceApply        = "resource.apply"
	actionReviewStart          = "review.start"
	actionBoardFocus           = "board.focus"
	actionSerenaPreview        = "serena.preview"
	actionSerenaConfirm        = "serena.confirm"
	actionTakeoverPreview      = "serena.takeover.preview"
	actionTakeoverConfirm      = "serena.takeover.confirm"
	actionSyncState            = "sync.state"
	actionKnowledgePrev        = "knowledge.preview"
	actionKnowledgeConf        = "knowledge.confirm"
	actionSyncConnect          = "sync.connect"
	actionSyncAction           = "sync.action"
	actionDevicesAction        = "devices.action"
	actionAppIconState         = "app.icon.state"
	actionAppIconSelect        = "app.icon.select"
	actionAppIconUpload        = "app.icon.upload"
	actionAppIconReset         = "app.icon.reset"
	actionWorkspaceAdd         = "workspace.add"
	actionWorkspaceRemove      = "workspace.remove"
	actionWorkspaceOrcaPreview = "workspace.orca.preview"
	actionWorkspaceOrcaImport  = "workspace.orca.import"
	privateDirMode             = 0o700
	privateFileMode            = 0o600
	ioTimeout                  = 5 * time.Second
	orcaPreviewIOTimeout       = 20 * time.Second
	startTimeout               = 15 * time.Second
)

// 交给窗口的错误只用固定代码，不带路径、凭据或服务原文。
var (
	errBridgeRejected     = errors.New("bridge-rejected")
	errServiceRejected    = errors.New("service-rejected")
	errServiceUnavailable = errors.New("service-unavailable")
	errServiceStart       = errors.New("service-start-failed")
	errRuntimeMissing     = errors.New("runtime-missing")
	errUnsafeHome         = errors.New("unsafe-home")
	errManagerRunning     = errors.New("window-manager-running")
	errNoService          = errors.New("no-service") // 仅内部使用：私有目录里还没有服务地址
)

var (
	requestIDPattern   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	challengePattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	idPattern          = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	fingerprintPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
	serenaNamePattern  = regexp.MustCompile(`(?i)(^|[-_])serena([-_]|$)`)
	sourceKeyPattern   = regexp.MustCompile(`^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	safeRepoKeyPattern = regexp.MustCompile(`^(?:unconfigured|[A-Za-z0-9][A-Za-z0-9._-]{0,63}/[A-Za-z0-9][A-Za-z0-9._-]{0,63})$`)
	conflictKeyPattern = regexp.MustCompile(`^(?:personal-memory|project-memory|obsidian|magpie-memory|portable-config):[A-Za-z0-9][A-Za-z0-9._-]{0,127}:[A-Za-z0-9._/-]{1,256}$`)
	oid40Pattern       = regexp.MustCompile(`^[0-9a-f]{40}$`)
	secretKeyPattern   = regexp.MustCompile(`(?i)(password|passphrase|secret|token|credential|apikey|privatekey|cookie|authorization)`)

	allowedActions = []string{
		actionHealth,
		actionWorkbenchState,
		actionProjectCheck,
		actionPrepareGraph,
		actionTeamPreview,
		actionTeamApply,
		actionResourceApply,
		actionReviewStart,
		actionBoardFocus,
		actionSerenaPreview,
		actionSerenaConfirm,
		actionTakeoverPreview,
		actionTakeoverConfirm,
		actionSyncState,
		actionKnowledgePrev,
		actionKnowledgeConf,
		actionSyncConnect,
		actionSyncAction,
		actionDevicesAction,
		actionAppIconState,
		actionAppIconSelect,
		actionAppIconUpload,
		actionAppIconReset,
		actionWorkspaceAdd,
		actionWorkspaceRemove,
		actionWorkspaceOrcaPreview,
		actionWorkspaceOrcaImport,
	}

	allowedWorkspaceSources     = map[string]bool{"manual": true, "orca": true}
	allowedWorkspaceAddOut      = map[string]bool{"added": true, "existing": true, "cancelled": true}
	allowedWorkspaceRemoveOut   = map[string]bool{"removed": true, "not-found": true}
	allowedOrcaStates           = map[string]bool{"ready": true, "not-installed": true, "not-running": true, "failed": true}
	allowedOrcaCandidateStatus  = map[string]bool{"new": true, "existing": true, "missing": true}
	allowedWorkspaceOrcaImports = map[string]bool{"imported": true, "noop": true}

	allowedModes         = map[string]bool{"real": true, "demo": true}
	allowedSourceKinds   = map[string]bool{"package": true, "local": true}
	allowedResourceKinds = map[string]bool{"mcp": true, "skill": true}
	allowedAgents        = map[string]bool{"claude": true, "codex": true, "pi": true, "agy": true}
	allowedResourceOps   = map[string]bool{"distribute": true, "restore": true}
	allowedBackends      = map[string]bool{"local": true, "orca": true}
	allowedGraphStatuses = map[string]bool{
		"not-installed": true, "command-unavailable": true, "unverified": true,
		"missing": true, "stale": true, "unqueryable": true,
		"queryable": true, "unsafe-index": true, "failed": true,
	}
	allowedResourceResultStates = map[string]bool{"registered": true, "applied": true, "verified": true}
	allowedFocusStates          = map[string]bool{"focused-isolated": true, "manual-entry-required": true}
	allowedSerenaDecisions      = map[string]bool{"approve": true, "cancel": true}
	allowedSerenaOutcomes       = map[string]bool{"drill-validated": true, "cancelled": true, "rejected": true}
	allowedTakeoverOutcomes     = map[string]bool{"drill-validated": true, "paused-for-rollback": true, "cancelled": true, "rejected": true}
	allowedSerenaHostManages    = map[string]bool{"project-file": true, "external-hook": true}
	allowedSerenaHostActions    = map[string]bool{"set-http": true, "remove-serena": true, "no-change": true, "external-hook-managed": true, "blocked": true}
	allowedSerenaHosts          = map[string]bool{"claude": true, "cursor": true, "codex": true, "kiro": true, "pi": true, "agy": true}
	allowedKnowledgeSources     = map[string]bool{"personal-memory": true, "project-memory": true, "obsidian": true, "magpie-memory": true, "portable-config": true}
	allowedKnowledgeOps         = map[string]bool{"scope-preview": true, "bind-preview": true}
	allowedKnowledgeBindStatus  = map[string]bool{"bound": true, "unbound": true, "ambiguous": true, "identity-changed": true, "sync-overlap": true, "unsafe-destination": true}
	allowedSyncConnectOps       = map[string]bool{"connect-receive-only": true, "unlock-with-handle": true, "disconnect": true}
	allowedSyncRuntimeOps       = map[string]bool{"restore": true, "retry-source": true, "resolve-conflict": true, "pause": true, "resume": true}
	allowedSyncResolutions      = map[string]bool{"keep-local": true, "accept-remote-copy": true, "confirm-remote-delete": true}
	allowedDeviceHandoffOps     = map[string]bool{"preview-transfer": true, "confirm-transfer": true, "revoke-lost-device": true, "suspend-publishing": true}
	allowedSyncVisibilities     = map[string]bool{"private": true, "public": true, "unconfigured": true}
	allowedSyncModes            = map[string]bool{"receive-only": true, "isolated-publish-drill": true}
	allowedSyncOverallStates    = map[string]bool{"idle": true, "disconnected": true, "staged-locked": true, "staged-awaiting-binding": true, "restored": true, "conflict": true, "interrupted": true, "decryption-failed": true}
	allowedSyncSourceStates     = map[string]bool{"applied": true, "applied-with-conflicts": true, "staged-awaiting-binding": true, "blocked-identity-changed": true, "interrupted": true, "failed": true}
	allowedSyncConflictReasons  = map[string]bool{"both-modified": true, "remote-deleted": true, "local-deleted-remote-modified": true, "path-collision": true}
	allowedOwnerStates          = map[string]bool{"uninitialized": true, "active": true, "transferring": true, "suspended": true, "unknown": true}
	allowedDeviceRoles          = map[string]bool{"receiver-only": true, "verified-publisher": true, "revoked-stale": true}
	allowedKnowledgeConfirmOut  = map[string]bool{"applied": true, "cancelled": true, "rejected": true}
	allowedSyncActionOut        = map[string]bool{"applied": true, "staged": true, "conflict": true, "blocked": true, "paused": true, "resumed": true, "rejected": true}
	allowedDevicesActionOut     = map[string]bool{"previewed": true, "applied": true, "cancelled": true, "blocked": true, "rejected": true}
	allowedErrorCodes           = map[string]bool{
		"bridge-rejected":          true,
		"service-unavailable":      true,
		"service-rejected":         true,
		"action-unavailable":       true,
		"workflow-not-connected":   true,
		"project-mismatch":         true,
		"dependency-missing":       true,
		"permission-denied":        true,
		"source-unavailable":       true,
		"session-not-found":        true,
		"stale-preview":            true,
		"invalid-config":           true,
		"duplicate-request":        true,
		"request-conflict":         true,
		"invalid-response":         true,
		"over-limit":               true,
		"not-stopped":              true,
		"concurrent-write":         true,
		"real-management-disabled": true,
		"cancelled":                true,
		"invalid-root":             true,
		"secret-input-forbidden":   true,
		"decryption-required":      true,
		"preview-required":         true,
		"transfer-in-progress":     true,
		"remote-proof-required":    true,
		"recheck-required":         true,
		errCodeIconInvalidFormat:     true,
		errCodeIconTooLarge:          true,
		errCodeIconInvalidDimensions: true,
		errCodeIconDecodeFailed:      true,
		errCodeIconApplyFailed:       true,
	}
)

// serviceRuntime 是一次启动用到的私有目录、包内 Node 与服务入口，均为绝对路径。
type serviceRuntime struct {
	home  string
	node  string
	entry string
}

// bundleRuntime 只认 App 包内的固定位置，不在 PATH 里找 node。
func bundleRuntime(executable, home string) serviceRuntime {
	contents := filepath.Dir(filepath.Dir(executable))
	return serviceRuntime{
		home:  home,
		node:  filepath.Join(contents, "Helpers", "node"),
		entry: filepath.Join(contents, "Resources", "service", "service.js"),
	}
}

// check 只接受普通文件形式的包内运行时。
func (rt serviceRuntime) check() error {
	for _, path := range []string{rt.node, rt.entry} {
		info, err := os.Lstat(path)
		if !filepath.IsAbs(path) || err != nil || !info.Mode().IsRegular() {
			return errRuntimeMissing
		}
	}
	return nil
}

func ownedByUser(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Getuid())
}

func privateFile(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && info.Mode().IsRegular() && stat.Nlink == 1 && ownedByUser(info) && info.Mode().Perm() == privateFileMode
}

// ensurePrivateHome 建立或核对私有目录：当前用户所有、权限恰为 0700 的真实目录，并给服务的临时绑定名留出地址长度。
func ensurePrivateHome(home string) error {
	if !filepath.IsAbs(home) || len(home)+boundNameBytes > maxSocketBytes {
		return errUnsafeHome
	}
	if err := os.MkdirAll(home, privateDirMode); err != nil {
		return errUnsafeHome
	}
	info, err := os.Lstat(home)
	if err != nil || !info.IsDir() || info.Mode().Perm() != privateDirMode || !ownedByUser(info) {
		return errUnsafeHome
	}
	return nil
}

// claimWindowManager 让同一私有目录只有一个窗口管理者；锁随进程退出自动释放。
func claimWindowManager(home string) (*os.File, error) {
	if err := ensurePrivateHome(home); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(home, managerLockName), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, privateFileMode)
	if err != nil {
		return nil, errUnsafeHome
	}
	if info, err := lock.Stat(); err != nil || !privateFile(info) {
		_ = lock.Close()
		return nil, errUnsafeHome
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = lock.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errManagerRunning
		}
		return nil, errUnsafeHome
	}
	return lock, nil
}

// shell 是一次 App 启动持有的窗口管理权与 Bridge；调用方须在运行期内保持对它的引用，锁才不会被提前关闭。
type shell struct {
	lock   *os.File
	bridge *Bridge
}

func openShell(rt serviceRuntime) (*shell, error) {
	lock, err := claimWindowManager(rt.home)
	if err != nil {
		return nil, err
	}
	return &shell{lock: lock, bridge: &Bridge{runtime: rt}}, nil
}

// Bridge 是窗口唯一能调用的入口：只放行固定动作，再经逐连接鉴别的 socket 转给独立运行的服务。
type workspaceDirPicker func() (path string, cancelled bool, err error)

type Bridge struct {
	runtime         serviceRuntime
	mu              sync.Mutex
	session         *session
	serenaConfirm   *ConfirmGate
	iconManager     *appIconManager
	workspacePicker workspaceDirPicker
}

func (b *Bridge) setWorkspacePicker(picker workspaceDirPicker) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.workspacePicker = picker
}

func (b *Bridge) getWorkspacePicker() workspaceDirPicker {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.workspacePicker
}

func isWorkspaceAction(action string) bool {
	switch action {
	case actionWorkspaceAdd, actionWorkspaceRemove, actionWorkspaceOrcaPreview, actionWorkspaceOrcaImport:
		return true
	default:
		return false
	}
}

func (b *Bridge) confirmGate() *ConfirmGate {
	if b.serenaConfirm == nil {
		b.serenaConfirm = NewConfirmGate()
	}
	return b.serenaConfirm
}

type session struct {
	conn   net.Conn
	reader *bufio.Reader
}

type serviceRequest struct {
	Version   int    `json:"version"`
	RequestID string `json:"requestId"`
	Action    string `json:"action"`
	Params    any    `json:"params"`
}

type parsedWindowRequest struct {
	line              []byte
	id                string
	action            string
	projectID         string
	rootBindingID     string
	mode              string
	sourceKind        string
	templateID        string
	backend           string
	runID             string
	taskID            string
	attemptID         string
	ownerEpoch        int
	jumpRef           string
	serenaPreviewID   string
	serenaOperation   string
	serenaFingerprint string
	serenaDecision    string
	serenaAckChecks   []string
	syncSourceKey     string
	syncOperation     string
	syncFingerprint   string
	iconID            string
}

type healthReply struct {
	Version   int    `json:"version"`
	RequestID string `json:"requestId"`
	OK        bool   `json:"ok"`
}

type actionDataReply struct {
	Version   int             `json:"version"`
	RequestID string          `json:"requestId"`
	OK        bool            `json:"ok"`
	Data      json.RawMessage `json:"data"`
}

type actionErrorReply struct {
	Version   int    `json:"version"`
	RequestID string `json:"requestId"`
	OK        bool   `json:"ok"`
	Code      string `json:"code"`
}

// Call 校验窗口请求后转发给服务，只把核对过的应答交回窗口。
func (b *Bridge) Call(request []byte) ([]byte, error) {
	parsed, err := parseWindowRequest(request)
	if err != nil {
		return nil, errBridgeRejected
	}
	if isAppIconAction(parsed.action) && b.iconManager != nil {
		return b.handleLocalAppIcon(parsed)
	}
	if parsed.action == actionWorkspaceAdd {
		picker := b.getWorkspacePicker()
		if picker == nil {
			return json.Marshal(actionErrorReply{
				Version:   ipcVersion,
				RequestID: parsed.id,
				OK:        false,
				Code:      "action-unavailable",
			})
		}
		chosenPath, cancelled, pickErr := picker()
		if pickErr != nil {
			return json.Marshal(actionErrorReply{
				Version:   ipcVersion,
				RequestID: parsed.id,
				OK:        false,
				Code:      "service-unavailable",
			})
		}
		chosenPath = strings.TrimSpace(chosenPath)
		if cancelled || chosenPath == "" {
			cancelledData, marshalErr := json.Marshal(struct {
				Outcome string `json:"outcome"`
				Notice  string `json:"notice"`
			}{
				Outcome: "cancelled",
				Notice:  "已取消选择工作区目录。",
			})
			if marshalErr != nil {
				return nil, errServiceUnavailable
			}
			return json.Marshal(actionDataReply{
				Version:   ipcVersion,
				RequestID: parsed.id,
				OK:        true,
				Data:      cancelledData,
			})
		}
		if !filepath.IsAbs(chosenPath) || strings.ContainsRune(chosenPath, '\x00') {
			return json.Marshal(actionErrorReply{
				Version:   ipcVersion,
				RequestID: parsed.id,
				OK:        false,
				Code:      "invalid-root",
			})
		}
		line, marshalErr := json.Marshal(serviceRequest{
			Version:   ipcVersion,
			RequestID: parsed.id,
			Action:    actionWorkspaceAdd,
			Params: struct {
				Mode string `json:"mode"`
				Path string `json:"path"`
			}{Mode: "real", Path: chosenPath},
		})
		if marshalErr != nil || len(line) > maxRequestBytes {
			return json.Marshal(actionErrorReply{
				Version:   ipcVersion,
				RequestID: parsed.id,
				OK:        false,
				Code:      "invalid-root",
			})
		}
		parsed.line = line
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if parsed.action == actionSerenaConfirm || parsed.action == actionTakeoverConfirm {
		if err := b.confirmGate().VerifyAndConsumeBridgeConfirm(
			parsed.serenaPreviewID,
			parsed.projectID,
			parsed.rootBindingID,
			parsed.serenaOperation,
			parsed.serenaFingerprint,
			parsed.serenaDecision,
			parsed.serenaAckChecks,
		); err != nil {
			return nil, errBridgeRejected
		}
	}
	if b.session == nil {
		if b.session, err = b.attach(); err != nil {
			return nil, err
		}
	}
	reply, err := b.session.exchange(parsed)
	if err != nil {
		b.drop()
		return nil, err
	}
	if parsed.action == actionSerenaPreview || parsed.action == actionTakeoverPreview {
		// 无论新预览成功、被阻断还是失败，先淘汰同作用域旧未消费预览，防止旧批准被复活。
		b.confirmGate().EvictBridgePreviews(parsed.projectID, parsed.rootBindingID, parsed.serenaOperation)
		var envelope struct {
			OK   bool `json:"ok"`
			Data struct {
				PreviewID          string `json:"previewId"`
				Confirmable        bool   `json:"confirmable"`
				PreviewFingerprint string `json:"previewFingerprint"`
				RequiredChecks     []struct {
					ID string `json:"id"`
				} `json:"requiredChecks"`
			} `json:"data"`
		}
		if json.Unmarshal(reply, &envelope) == nil && envelope.OK && envelope.Data.Confirmable {
			checkIDs := make([]string, 0, len(envelope.Data.RequiredChecks))
			for _, c := range envelope.Data.RequiredChecks {
				checkIDs = append(checkIDs, c.ID)
			}
			if regErr := b.confirmGate().RegisterBridgePreview(BridgePreviewRecord{
				PreviewID:      envelope.Data.PreviewID,
				ProjectID:      parsed.projectID,
				RootBindingID:  parsed.rootBindingID,
				Operation:      parsed.serenaOperation,
				Fingerprint:    envelope.Data.PreviewFingerprint,
				RequiredChecks: checkIDs,
			}); regErr != nil {
				return nil, errServiceUnavailable
			}
		}
	}
	return reply, nil
}

// ServiceShutdown 在 App 退出时只断开本窗口的连接，独立服务继续运行。
func (b *Bridge) ServiceShutdown() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.drop()
	return nil
}

func (b *Bridge) drop() {
	if b.session != nil {
		_ = b.session.conn.Close()
		b.session = nil
	}
	if b.serenaConfirm != nil {
		b.serenaConfirm.ResetBridgePreviews()
	}
}

// attach 优先连接已在运行的服务；私有目录里没有服务地址时才启动独立服务，不因断线或残留地址再起第二个。
func (b *Bridge) attach() (*session, error) {
	rt := b.runtime
	if err := ensurePrivateHome(rt.home); err != nil {
		return nil, err
	}
	s, err := connectExisting(rt.home)
	if !errors.Is(err, errNoService) {
		return s, err
	}
	if err := rt.check(); err != nil {
		return nil, err
	}
	s, err = spawnService(rt)
	if errors.Is(err, errServiceStart) {
		// 并发启动时另一方可能已发布地址：只重查一次已有服务。
		if existing, again := connectExisting(rt.home); again == nil {
			return existing, nil
		}
	}
	return s, err
}

// connectExisting 只连当前用户所有、权限 0600 的服务地址并用受限凭据握手；地址残留时报告不可用，不删除。
func connectExisting(home string) (*session, error) {
	socket := filepath.Join(home, socketName)
	info, err := os.Lstat(socket)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNoService
	}
	if err != nil || info.Mode().Type() != os.ModeSocket || info.Mode().Perm() != privateFileMode || !ownedByUser(info) {
		return nil, errServiceUnavailable
	}
	key, err := readPrivateKey(home)
	if err != nil {
		return nil, errServiceUnavailable
	}
	return dial(socket, key)
}

// readPrivateKey 不跟随软链，只读当前用户所有、单链接、权限 0600、恰好 32 字节的凭据文件。
func readPrivateKey(home string) ([]byte, error) {
	file, err := os.OpenFile(filepath.Join(home, keyName), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || !privateFile(info) || info.Size() != keyBytes {
		return nil, errUnsafeHome
	}
	key := make([]byte, keyBytes)
	if _, err := io.ReadFull(file, key); err != nil {
		return nil, err
	}
	return key, nil
}

// spawnService 用包内 Node 的绝对路径启动独立服务：新会话脱离窗口进程，空环境不继承 NODE_OPTIONS 或 PATH，凭据只经专用管道交回。
func spawnService(rt serviceRuntime) (*session, error) {
	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, errServiceStart
	}
	defer reader.Close()
	cmd := exec.Command(rt.node, rt.entry, rt.home, bootstrapFlag)
	cmd.Env = []string{}
	cmd.Dir = rt.home
	cmd.ExtraFiles = []*os.File{writer} // 子进程中的 bootstrapFD
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	err = cmd.Start()
	_ = writer.Close()
	if err != nil {
		return nil, errServiceStart
	}
	go func() { _ = cmd.Wait() }() // 回收子进程；窗口进程退出后服务改由系统接管
	key, err := readBootstrapKey(reader)
	if err != nil {
		return nil, errServiceStart
	}
	return dial(filepath.Join(rt.home, socketName), key)
}

func readBootstrapKey(pipe *os.File) ([]byte, error) {
	if err := pipe.SetReadDeadline(time.Now().Add(startTimeout)); err != nil {
		return nil, err
	}
	key := make([]byte, keyBytes)
	if _, err := io.ReadFull(pipe, key); err != nil {
		return nil, err
	}
	if n, err := pipe.Read(make([]byte, 1)); n != 0 || !errors.Is(err, io.EOF) {
		return nil, errServiceStart
	}
	return key, nil
}

// dial 连接服务并完成本连接的挑战应答，证明不复用其他连接。
func dial(socket string, key []byte) (*session, error) {
	conn, err := net.DialTimeout("unix", socket, ioTimeout)
	if err != nil {
		return nil, errServiceUnavailable
	}
	s := &session{conn: conn, reader: bufio.NewReaderSize(conn, maxReplyBytes+1)}
	if err := s.handshake(key); err != nil {
		_ = conn.Close()
		return nil, errServiceUnavailable
	}
	return s, nil
}

// handshake 以凭据对 "baton:<版本>:<挑战>" 计算 HMAC-SHA256 作答，只接受协议规定的挑战与确认。
func (s *session) handshake(key []byte) error {
	challenge, err := s.readMessage()
	if err != nil || !hasKeys(challenge, "version", "challenge") || !challengePattern.MatchString(jsonString(challenge["challenge"])) {
		return errServiceUnavailable
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("baton:" + strconv.Itoa(ipcVersion) + ":" + jsonString(challenge["challenge"])))
	hello, err := json.Marshal(struct {
		Version int    `json:"version"`
		Action  string `json:"action"`
		Proof   string `json:"proof"`
	}{ipcVersion, "hello", hex.EncodeToString(mac.Sum(nil))})
	if err != nil {
		return err
	}
	if err := s.writeLine(hello); err != nil {
		return err
	}
	ack, err := s.readMessage()
	if err != nil || !hasKeys(ack, "version", "ok") || string(ack["ok"]) != "true" {
		return errServiceUnavailable
	}
	return nil
}

// exchange 发出规范化请求，只接受同一请求号的成功应答；服务拒绝时会关闭连接。
func (s *session) exchange(req parsedWindowRequest) ([]byte, error) {
	if err := s.writeLine(req.line); err != nil {
		return nil, errServiceUnavailable
	}
	timeout := ioTimeout
	if req.action == actionWorkspaceOrcaPreview {
		timeout = orcaPreviewIOTimeout
	}
	reply, err := s.readMessageWithTimeout(timeout)
	if err != nil {
		return nil, err
	}
	if req.action == actionHealth {
		switch {
		case hasKeys(reply, "version", "requestId", "ok") && string(reply["ok"]) == "true" && jsonString(reply["requestId"]) == req.id:
			return json.Marshal(healthReply{Version: ipcVersion, RequestID: req.id, OK: true})
		case hasKeys(reply, "version", "ok", "error") && string(reply["ok"]) == "false":
			return nil, errServiceRejected
		}
		return nil, errServiceUnavailable
	}
	switch {
	case hasKeys(reply, "version", "requestId", "ok", "data") && string(reply["ok"]) == "true" && jsonString(reply["requestId"]) == req.id:
		projected, ok := verifyAndProjectResponse(req, reply["data"])
		if !ok {
			return nil, errServiceUnavailable
		}
		return json.Marshal(actionDataReply{Version: ipcVersion, RequestID: req.id, OK: true, Data: projected})
	case hasKeys(reply, "version", "requestId", "ok", "code") && string(reply["ok"]) == "false" && jsonString(reply["requestId"]) == req.id:
		code := jsonString(reply["code"])
		if !allowedErrorCodes[code] {
			return nil, errServiceUnavailable
		}
		return json.Marshal(actionErrorReply{Version: ipcVersion, RequestID: req.id, OK: false, Code: code})
	case hasKeys(reply, "version", "ok", "error") && string(reply["ok"]) == "false":
		return nil, errServiceRejected
	}
	return nil, errServiceUnavailable
}

func (s *session) writeLine(message []byte) error {
	if err := s.conn.SetWriteDeadline(time.Now().Add(ioTimeout)); err != nil {
		return err
	}
	_, err := s.conn.Write(append(message, '\n'))
	return err
}

// readMessage 读一行不超过上限的服务消息，版本必须一致。
func (s *session) readMessage() (map[string]json.RawMessage, error) {
	return s.readMessageWithTimeout(ioTimeout)
}

func (s *session) readMessageWithTimeout(timeout time.Duration) (map[string]json.RawMessage, error) {
	if err := s.conn.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		return nil, errServiceUnavailable
	}
	line, err := s.reader.ReadSlice('\n')
	if err != nil {
		return nil, errServiceUnavailable
	}
	var message map[string]json.RawMessage
	if json.Unmarshal(line, &message) != nil || string(message["version"]) != strconv.Itoa(ipcVersion) {
		return nil, errServiceUnavailable
	}
	return message, nil
}

func hasKeys(fields map[string]json.RawMessage, keys ...string) bool {
	if fields == nil || len(fields) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return false
		}
	}
	return true
}

func jsonString(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	return value
}

// parseWindowRequest 严格校验窗口请求：键名逐字匹配、只允许健康检查、参数为空对象；转发重新编码的规范请求，不转发窗口原文。
func jsonInt(raw json.RawMessage) (int, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] == '"' {
		return 0, false
	}
	v, err := strconv.Atoi(string(trimmed))
	if err != nil {
		return 0, false
	}
	return v, true
}

func hasOnlyAllowedKeys(fields map[string]json.RawMessage, required []string, optional []string) bool {
	if fields == nil {
		return false
	}
	allow := make(map[string]bool, len(required)+len(optional))
	for _, k := range required {
		if _, ok := fields[k]; !ok {
			return false
		}
		allow[k] = true
	}
	for _, k := range optional {
		allow[k] = true
	}
	for k := range fields {
		if !allow[k] {
			return false
		}
	}
	return true
}

func verifyBoardRows(raw json.RawMessage, projectID string) bool {
	var rows []map[string]json.RawMessage
	if json.Unmarshal(raw, &rows) != nil {
		return false
	}
	for _, row := range rows {
		if !hasOnlyAllowedKeys(row,
			[]string{"ref", "source", "roleId", "phase", "ownerEpoch", "state", "observedAt"},
			[]string{"instance", "jumpRef", "reasonCode"}) {
			return false
		}
		var refFields map[string]json.RawMessage
		if json.Unmarshal(row["ref"], &refFields) != nil || !hasKeys(refFields, "projectId", "runId", "taskId", "attemptId") {
			return false
		}
		if jsonString(refFields["projectId"]) != projectID {
			return false
		}
		if instRaw, ok := row["instance"]; ok && string(bytes.TrimSpace(instRaw)) != "null" {
			var inst map[string]json.RawMessage
			if json.Unmarshal(instRaw, &inst) != nil || !hasKeys(inst, "instanceId", "processEpoch") {
				return false
			}
		}
	}
	return true
}

func verifyRunObject(raw json.RawMessage, req parsedWindowRequest, strictMatch bool) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || !hasKeys(fields, "runId", "projectId", "rootBindingId", "teamId", "teamVersion", "backend", "isolated", "tasks") {
		return false
	}
	if jsonString(fields["projectId"]) != req.projectID || jsonString(fields["rootBindingId"]) != req.rootBindingID || string(bytes.TrimSpace(fields["isolated"])) != "true" {
		return false
	}
	if strictMatch {
		if jsonString(fields["teamId"]) != req.templateID || jsonString(fields["backend"]) != req.backend {
			return false
		}
	}
	var tasks []map[string]json.RawMessage
	if json.Unmarshal(fields["tasks"], &tasks) != nil {
		return false
	}
	for _, task := range tasks {
		if !hasKeys(task, "taskId", "roleId", "phase", "state", "attemptId") {
			return false
		}
	}
	return true
}

func verifyReadinessObject(raw json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || !hasOnlyAllowedKeys(fields,
		[]string{"state", "graph", "workflow", "tools", "blockers"},
		[]string{"files", "installGuides", "graphPreviewFingerprint"}) {
		return false
	}
	if jsonString(fields["workflow"]) != "unverified" || !allowedGraphStatuses[jsonString(fields["graph"])] {
		return false
	}
	var tools []map[string]json.RawMessage
	if json.Unmarshal(fields["tools"], &tools) != nil {
		return false
	}
	for _, tool := range tools {
		if !hasKeys(tool, "id", "state", "required") {
			return false
		}
	}
	var blockers []string
	if json.Unmarshal(fields["blockers"], &blockers) != nil {
		return false
	}
	if guidesRaw, ok := fields["installGuides"]; ok && string(bytes.TrimSpace(guidesRaw)) != "null" {
		var guides []map[string]json.RawMessage
		if json.Unmarshal(guidesRaw, &guides) != nil {
			return false
		}
		for _, g := range guides {
			if !hasKeys(g, "id", "guidance", "requiresApproval", "state") {
				return false
			}
		}
	}
	return true
}

func verifyWorkspaceSummaryMap(item map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(
		item,
		[]string{"projectId", "rootBindingId", "label"},
		[]string{"location", "source", "repoName", "branch", "repoKey"},
	) {
		return false
	}
	if hasForbiddenSecretOrPath(item) {
		return false
	}
	if !idPattern.MatchString(jsonString(item["projectId"])) ||
		!idPattern.MatchString(jsonString(item["rootBindingId"])) ||
		!isSafeDisplayString(item["label"]) {
		return false
	}
	if rawLoc, ok := item["location"]; ok && !isSafeDisplayString(rawLoc) {
		return false
	}
	if rawSrc, ok := item["source"]; ok && !allowedWorkspaceSources[jsonString(rawSrc)] {
		return false
	}
	if key, ok := item["repoKey"]; ok && !idPattern.MatchString(jsonString(key)) {
		return false
	}
	if rawRepo, ok := item["repoName"]; ok && !isSafeDisplayString(rawRepo) {
		return false
	}
	if rawBranch, ok := item["branch"]; ok && !isSafeDisplayString(rawBranch) {
		return false
	}
	return true
}

func verifyWorkspaceSummaryObject(raw json.RawMessage) bool {
	var item map[string]json.RawMessage
	if json.Unmarshal(raw, &item) != nil || item == nil {
		return false
	}
	return verifyWorkspaceSummaryMap(item)
}

func verifyProjectsList(raw json.RawMessage) bool {
	var items []map[string]json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return false
	}
	for _, item := range items {
		if !verifyWorkspaceSummaryMap(item) {
			return false
		}
	}
	return true
}

func projectsListContains(raw json.RawMessage, projectID, rootBindingID string) bool {
	var items []map[string]json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return false
	}
	for _, item := range items {
		if jsonString(item["projectId"]) == projectID && jsonString(item["rootBindingId"]) == rootBindingID {
			return true
		}
	}
	return false
}

func isAllowedActionName(name string) bool {
	for _, act := range allowedActions {
		if act == name {
			return true
		}
	}
	return false
}

func verifyCapabilitiesList(raw json.RawMessage) bool {
	var items []string
	if json.Unmarshal(raw, &items) != nil {
		return false
	}
	for _, item := range items {
		if !isAllowedActionName(item) {
			return false
		}
	}
	return true
}

func verifyOrcaCandidatesList(raw json.RawMessage) (int, bool) {
	var items []map[string]json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return 0, false
	}
	for _, item := range items {
		if !hasOnlyAllowedKeys(
			item,
			[]string{"candidateId", "label", "location", "status"},
			[]string{"repoName", "branch"},
		) {
			return 0, false
		}
		if hasForbiddenSecretOrPath(item) {
			return 0, false
		}
		if !idPattern.MatchString(jsonString(item["candidateId"])) ||
			!isSafeDisplayString(item["label"]) ||
			!isSafeDisplayString(item["location"]) ||
			!allowedOrcaCandidateStatus[jsonString(item["status"])] {
			return 0, false
		}
		if rawRepo, ok := item["repoName"]; ok && !isSafeDisplayString(rawRepo) {
			return 0, false
		}
		if rawBranch, ok := item["branch"]; ok && !isSafeDisplayString(rawBranch) {
			return 0, false
		}
	}
	return len(items), true
}

func verifyProjectRefRaw(raw json.RawMessage) (string, string, bool) {
	var projFields map[string]json.RawMessage
	if json.Unmarshal(raw, &projFields) != nil || !hasKeys(projFields, "projectId", "rootBindingId") {
		return "", "", false
	}
	pid := jsonString(projFields["projectId"])
	rb := jsonString(projFields["rootBindingId"])
	if !idPattern.MatchString(pid) || !idPattern.MatchString(rb) {
		return "", "", false
	}
	return pid, rb, true
}

func verifyRoleList(raw json.RawMessage) bool {
	var roles []map[string]json.RawMessage
	if json.Unmarshal(raw, &roles) != nil {
		return false
	}
	for _, role := range roles {
		if !hasKeys(role, "roleId", "cli", "modelGroup", "count", "rootSafe") {
			return false
		}
	}
	return true
}

func verifyTeamObject(raw json.RawMessage, requireActualModel bool, expectedTemplateID string) bool {
	var team map[string]json.RawMessage
	if json.Unmarshal(raw, &team) != nil {
		return false
	}
	if requireActualModel {
		if !hasKeys(team, "id", "version", "actualModel", "roles") || jsonString(team["actualModel"]) != "unconfirmed" {
			return false
		}
	} else {
		if !hasKeys(team, "id", "version", "roles") {
			return false
		}
	}
	if expectedTemplateID != "" && jsonString(team["id"]) != expectedTemplateID {
		return false
	}
	return verifyRoleList(team["roles"])
}

func verifyTemplatesList(raw json.RawMessage) bool {
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return false
	}
	for _, item := range items {
		if !verifyTeamObject(item, false, "") {
			return false
		}
	}
	return true
}

func verifyChangesList(raw json.RawMessage) bool {
	var changes []map[string]json.RawMessage
	if json.Unmarshal(raw, &changes) != nil {
		return false
	}
	for _, c := range changes {
		if !hasKeys(c, "owner", "item", "state") {
			return false
		}
	}
	return true
}

func verifyInventoryObject(raw json.RawMessage) bool {
	var inv map[string]json.RawMessage
	if json.Unmarshal(raw, &inv) != nil {
		return false
	}
	switch jsonString(inv["state"]) {
	case "disconnected", "unsupported":
		return hasKeys(inv, "state", "guidance")
	case "connected":
		if !hasKeys(inv, "state", "revision", "resources") {
			return false
		}
		var resources []map[string]json.RawMessage
		if json.Unmarshal(inv["resources"], &resources) != nil {
			return false
		}
		for _, entry := range resources {
			if !hasKeys(entry, "ref", "state") {
				return false
			}
			var ref map[string]json.RawMessage
			if json.Unmarshal(entry["ref"], &ref) != nil || !hasKeys(ref, "kind", "id", "agent", "route", "localOnly", "perCallApproval") {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func verifySerenaObject(raw json.RawMessage) bool {
	var s map[string]json.RawMessage
	if json.Unmarshal(raw, &s) != nil || !hasKeys(s, "managedBy", "state") {
		return false
	}
	return jsonString(s["managedBy"]) == "independent"
}

// verifyAndProjectResponse 按动作逐项校验响应白名单键、项目绑定、引用匹配及非伪流程边界，并重新编码白名单字段，防止多余私密字段穿透。
func verifyAndProjectResponse(req parsedWindowRequest, raw json.RawMessage) (json.RawMessage, bool) {
	var data map[string]json.RawMessage
	if json.Unmarshal(raw, &data) != nil || data == nil {
		return nil, false
	}
	if !isAppIconAction(req.action) && !isWorkspaceAction(req.action) && req.action != actionWorkbenchState {
		projRaw, hasProj := data["project"]
		if !hasProj {
			return nil, false
		}
		pid, rb, okProj := verifyProjectRefRaw(projRaw)
		if !okProj || pid != req.projectID || rb != req.rootBindingID {
			return nil, false
		}
	}

	switch req.action {
	case actionWorkbenchState:
		if !hasOnlyAllowedKeys(data,
			[]string{"mode", "project", "projects", "configured", "workflow", "readiness", "templates", "inventory", "serena", "board"},
			[]string{"capabilities", "activeTeam", "run"}) {
			return nil, false
		}
		if hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		if jsonString(data["mode"]) != "real" || jsonString(data["mode"]) != req.mode {
			return nil, false
		}
		respProjID, respBindingID, okProj := verifyProjectRefRaw(data["project"])
		if !okProj {
			return nil, false
		}
		if !verifyProjectsList(data["projects"]) {
			return nil, false
		}
		configured, okCfg := jsonBoolExact(data["configured"])
		if !okCfg {
			return nil, false
		}
		if capRaw, ok := data["capabilities"]; ok {
			if !verifyCapabilitiesList(capRaw) {
				return nil, false
			}
		}
		exactProj := respProjID == req.projectID && respBindingID == req.rootBindingID
		fellBackUnselected := respProjID == unselectedProjectID && respBindingID == unselectedRootBindingID && !configured
		autoSelectedFromUnselected := req.projectID == unselectedProjectID && req.rootBindingID == unselectedRootBindingID &&
			projectsListContains(data["projects"], respProjID, respBindingID)
		if !exactProj && !fellBackUnselected && !autoSelectedFromUnselected {
			return nil, false
		}
		var wf map[string]json.RawMessage
		if json.Unmarshal(data["workflow"], &wf) != nil || !hasKeys(wf, "state", "actionable", "reasonCode") ||
			jsonString(wf["state"]) != "not-integrated" || string(bytes.TrimSpace(wf["actionable"])) != "false" ||
			jsonString(wf["reasonCode"]) != "workflow-not-connected" {
			return nil, false
		}
		if !verifyReadinessObject(data["readiness"]) ||
			!verifyTemplatesList(data["templates"]) || !verifyInventoryObject(data["inventory"]) ||
			!verifySerenaObject(data["serena"]) || !verifyBoardRows(data["board"], respProjID) {
			return nil, false
		}
		if respProjID == unselectedProjectID && string(bytes.TrimSpace(data["board"])) != "[]" {
			return nil, false
		}
		if activeTeamRaw, ok := data["activeTeam"]; ok && string(bytes.TrimSpace(activeTeamRaw)) != "null" {
			if !verifyTeamObject(activeTeamRaw, true, "") {
				return nil, false
			}
		}
		if runRaw, ok := data["run"]; ok && string(bytes.TrimSpace(runRaw)) != "null" {
			if respProjID == unselectedProjectID {
				return nil, false
			}
			runReq := req
			runReq.projectID = respProjID
			runReq.rootBindingID = respBindingID
			if !verifyRunObject(runRaw, runReq, false) {
				return nil, false
			}
		}
	case actionProjectCheck:
		if !hasKeys(data, "project", "readiness") || !verifyReadinessObject(data["readiness"]) {
			return nil, false
		}
	case actionPrepareGraph:
		if !hasKeys(data, "project", "graph") || !allowedGraphStatuses[jsonString(data["graph"])] {
			return nil, false
		}
	case actionTeamPreview:
		if !hasKeys(data, "project", "previewFingerprint", "source", "team", "changes", "actualModel", "blocked") {
			return nil, false
		}
		if !fingerprintPattern.MatchString(jsonString(data["previewFingerprint"])) ||
			jsonString(data["source"]) != req.sourceKind || jsonString(data["actualModel"]) != "unconfirmed" ||
			!verifyTeamObject(data["team"], false, req.templateID) || !verifyChangesList(data["changes"]) {
			return nil, false
		}
	case actionTeamApply:
		if !hasKeys(data, "project", "team") || !verifyTeamObject(data["team"], true, req.templateID) {
			return nil, false
		}
	case actionResourceApply:
		if !hasKeys(data, "project", "resultState", "inventory") || !allowedResourceResultStates[jsonString(data["resultState"])] || !verifyInventoryObject(data["inventory"]) {
			return nil, false
		}
	case actionReviewStart:
		if !hasKeys(data, "project", "run", "board") || !verifyRunObject(data["run"], req, true) || !verifyBoardRows(data["board"], req.projectID) {
			return nil, false
		}
	case actionBoardFocus:
		if !hasKeys(data, "project", "ref", "ownerEpoch", "jumpRef", "focusState") {
			return nil, false
		}
		var refFields map[string]json.RawMessage
		if json.Unmarshal(data["ref"], &refFields) != nil || !hasKeys(refFields, "projectId", "runId", "taskId", "attemptId") {
			return nil, false
		}
		epochVal, epochOK := jsonInt(data["ownerEpoch"])
		focusState := jsonString(data["focusState"])
		if jsonString(refFields["projectId"]) != req.projectID || jsonString(refFields["runId"]) != req.runID ||
			jsonString(refFields["taskId"]) != req.taskID || jsonString(refFields["attemptId"]) != req.attemptID ||
			!epochOK || epochVal != req.ownerEpoch || jsonString(data["jumpRef"]) != req.jumpRef || !allowedFocusStates[focusState] {
			return nil, false
		}
		encoded, err := json.Marshal(struct {
			Project struct {
				ProjectID     string `json:"projectId"`
				RootBindingID string `json:"rootBindingId"`
			} `json:"project"`
			Ref struct {
				ProjectID string `json:"projectId"`
				RunID     string `json:"runId"`
				TaskID    string `json:"taskId"`
				AttemptID string `json:"attemptId"`
			} `json:"ref"`
			OwnerEpoch int    `json:"ownerEpoch"`
			JumpRef    string `json:"jumpRef"`
			FocusState string `json:"focusState"`
		}{
			Project: struct {
				ProjectID     string `json:"projectId"`
				RootBindingID string `json:"rootBindingId"`
			}{req.projectID, req.rootBindingID},
			Ref: struct {
				ProjectID string `json:"projectId"`
				RunID     string `json:"runId"`
				TaskID    string `json:"taskId"`
				AttemptID string `json:"attemptId"`
			}{req.projectID, req.runID, req.taskID, req.attemptID},
			OwnerEpoch: req.ownerEpoch,
			JumpRef:    req.jumpRef,
			FocusState: focusState,
		})
		if err != nil {
			return nil, false
		}
		return encoded, true
	case actionSerenaPreview:
		if !hasOnlyAllowedKeys(data,
			[]string{
				"previewId", "project", "operation", "previewFingerprint", "confirmable", "isolatedDrill",
				"realExecutionEnabled", "mutations", "maxFiles", "languages", "hasJava",
				"admissionState", "desiredState", "processState", "loopbackTrustNotice",
				"missingSources", "requiredChecks", "hostBindings", "whitelistUiOnly", "reasonCode",
			},
			[]string{"fileCount", "javaCostNotice"}) {
			return nil, false
		}
		if !idPattern.MatchString(jsonString(data["previewId"])) ||
			jsonString(data["operation"]) != req.serenaOperation ||
			!fingerprintPattern.MatchString(jsonString(data["previewFingerprint"])) ||
			string(bytes.TrimSpace(data["isolatedDrill"])) != "true" ||
			string(bytes.TrimSpace(data["realExecutionEnabled"])) != "false" ||
			string(bytes.TrimSpace(data["whitelistUiOnly"])) != "true" ||
			jsonString(data["loopbackTrustNotice"]) == "" {
			return nil, false
		}
		muts, mutsOK := jsonInt(data["mutations"])
		maxF, maxFOK := jsonInt(data["maxFiles"])
		if !mutsOK || muts != 0 || !maxFOK || maxF != maxSerenaProjectFiles {
			return nil, false
		}
		confirmRaw := string(bytes.TrimSpace(data["confirmable"]))
		if confirmRaw != "true" && confirmRaw != "false" {
			return nil, false
		}
		confirmable := confirmRaw == "true"
		hasJavaRaw := string(bytes.TrimSpace(data["hasJava"]))
		if hasJavaRaw != "true" && hasJavaRaw != "false" {
			return nil, false
		}
		hasJava := hasJavaRaw == "true"

		if fcRaw, hasFC := data["fileCount"]; hasFC && string(bytes.TrimSpace(fcRaw)) != "null" {
			fc, fcOK := jsonInt(fcRaw)
			if !fcOK || fc < 0 || (confirmable && fc > maxSerenaProjectFiles) {
				return nil, false
			}
		} else if confirmable {
			return nil, false
		}

		var langs []string
		if json.Unmarshal(data["languages"], &langs) != nil {
			return nil, false
		}
		for _, lang := range langs {
			if !serenaLangPattern.MatchString(lang) {
				return nil, false
			}
		}

		admissionState := jsonString(data["admissionState"])
		desiredState := jsonString(data["desiredState"])
		processState := jsonString(data["processState"])
		_, isConflictAdm := conflictAdmissionStates[admissionState]
		if (!validAdmissionStates[admissionState] && !isConflictAdm) ||
			!allowedDesiredState[desiredState] || !allowedProcessState[processState] {
			return nil, false
		}

		if bytes.Contains(data["loopbackTrustNotice"], []byte("/Users/")) {
			return nil, false
		}
		if jcRaw, hasJC := data["javaCostNotice"]; hasJC && bytes.Contains(jcRaw, []byte("/Users/")) {
			return nil, false
		}
		var missing []string
		if json.Unmarshal(data["missingSources"], &missing) != nil || len(missing) == 0 {
			return nil, false
		}
		var checks []map[string]json.RawMessage
		if json.Unmarshal(data["requiredChecks"], &checks) != nil {
			return nil, false
		}
		checkIDs := make([]string, 0, len(checks))
		for _, c := range checks {
			cid := jsonString(c["id"])
			if !hasKeys(c, "id", "label") || !idPattern.MatchString(cid) || jsonString(c["label"]) == "" || bytes.Contains(c["label"], []byte("/Users/")) {
				return nil, false
			}
			checkIDs = append(checkIDs, cid)
		}
		var hosts []map[string]json.RawMessage
		if json.Unmarshal(data["hostBindings"], &hosts) != nil {
			return nil, false
		}
		seenHosts := make(map[string]bool, len(hosts))
		for _, h := range hosts {
			if !hasKeys(h, "host", "management", "action", "preservedMcpCount") {
				return nil, false
			}
			hostName := jsonString(h["host"])
			mgmt := jsonString(h["management"])
			act := jsonString(h["action"])
			preserved, okPres := jsonInt(h["preservedMcpCount"])
			if !allowedSerenaHosts[hostName] || !allowedSerenaHostManages[mgmt] ||
				!allowedSerenaHostActions[act] || !okPres || preserved < 0 {
				return nil, false
			}
			if confirmable {
				if seenHosts[hostName] || act == "blocked" {
					return nil, false
				}
				if hostName == "agy" && (mgmt != "external-hook" || act != "external-hook-managed") {
					return nil, false
				}
				if serenaProjectHosts[hostName] && mgmt != "project-file" {
					return nil, false
				}
			}
			seenHosts[hostName] = true
		}

		if confirmable {
			if len(langs) == 0 || hasJava != hasJavaLanguage(langs) {
				return nil, false
			}
			if hasJava && jsonString(data["javaCostNotice"]) == "" {
				return nil, false
			}
			if validateOperationStateMatrix(req.serenaOperation, admissionState, desiredState, processState) != "" {
				return nil, false
			}
			if !exactChecksMatch(requiredConfirmChecksFor(req.serenaOperation, hasJava), checkIDs) {
				return nil, false
			}
			if len(seenHosts) != 6 {
				return nil, false
			}
		}
	case actionSerenaConfirm:
		if !hasKeys(data,
			"previewId", "project", "operation", "previewFingerprint", "outcome", "isolatedDrill",
			"realExecutionEnabled", "realEffectApplied", "mutations", "desiredStatePreserved",
			"reasonCode", "notice") {
			return nil, false
		}
		outcome := jsonString(data["outcome"])
		reason := jsonString(data["reasonCode"])
		preservedRaw := string(bytes.TrimSpace(data["desiredStatePreserved"]))
		if preservedRaw != "true" && preservedRaw != "false" {
			return nil, false
		}
		preserved := preservedRaw == "true"
		muts, mutsOK := jsonInt(data["mutations"])
		if jsonString(data["previewId"]) != req.serenaPreviewID ||
			jsonString(data["operation"]) != req.serenaOperation ||
			jsonString(data["previewFingerprint"]) != req.serenaFingerprint ||
			!allowedSerenaOutcomes[outcome] ||
			string(bytes.TrimSpace(data["isolatedDrill"])) != "true" ||
			string(bytes.TrimSpace(data["realExecutionEnabled"])) != "false" ||
			string(bytes.TrimSpace(data["realEffectApplied"])) != "false" ||
			!mutsOK || muts != 0 || jsonString(data["notice"]) == "" || bytes.Contains(data["notice"], []byte("/Users/")) {
			return nil, false
		}
		if req.serenaDecision == "cancel" {
			if outcome != "cancelled" || reason != "cancelled" || !preserved {
				return nil, false
			}
		} else if outcome == "drill-validated" {
			if !preserved || reason != "isolated-drill-only" {
				return nil, false
			}
		}
	case actionTakeoverPreview:
		if !hasKeys(data,
			"previewId", "project", "operation", "previewFingerprint", "confirmable", "previewOnly",
			"isolatedDrill", "realExecutionEnabled", "mutations", "stopWriteVerified",
			"singleOwnerVerified", "dualResumeDetected", "prestateSnapshotVerified",
			"reasonCode", "blockReasons", "steps", "rollbackOrder", "requiredChecks", "missingSources") {
			return nil, false
		}
		if !idPattern.MatchString(jsonString(data["previewId"])) ||
			jsonString(data["operation"]) != req.serenaOperation ||
			!fingerprintPattern.MatchString(jsonString(data["previewFingerprint"])) ||
			string(bytes.TrimSpace(data["isolatedDrill"])) != "true" ||
			string(bytes.TrimSpace(data["realExecutionEnabled"])) != "false" {
			return nil, false
		}
		muts, mutsOK := jsonInt(data["mutations"])
		if !mutsOK || muts != 0 {
			return nil, false
		}
		parseBool := func(raw json.RawMessage) (bool, bool) {
			s := string(bytes.TrimSpace(raw))
			if s == "true" {
				return true, true
			}
			if s == "false" {
				return false, true
			}
			return false, false
		}
		confirmable, ok1 := parseBool(data["confirmable"])
		previewOnly, ok2 := parseBool(data["previewOnly"])
		stopWriteOK, ok3 := parseBool(data["stopWriteVerified"])
		singleOwnerOK, ok4 := parseBool(data["singleOwnerVerified"])
		dualResume, ok5 := parseBool(data["dualResumeDetected"])
		snapOK, ok6 := parseBool(data["prestateSnapshotVerified"])
		if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || !ok6 {
			return nil, false
		}
		var blockReasons, steps, rollbackOrder, missing []string
		if json.Unmarshal(data["blockReasons"], &blockReasons) != nil ||
			json.Unmarshal(data["steps"], &steps) != nil ||
			json.Unmarshal(data["rollbackOrder"], &rollbackOrder) != nil ||
			json.Unmarshal(data["missingSources"], &missing) != nil || len(missing) == 0 {
			return nil, false
		}
		var checks []map[string]json.RawMessage
		if json.Unmarshal(data["requiredChecks"], &checks) != nil {
			return nil, false
		}
		sameOrder := func(actual, expected []string) bool {
			if len(actual) != len(expected) {
				return false
			}
			for i := range actual {
				if actual[i] != expected[i] {
					return false
				}
			}
			return true
		}
		takeoverApplySteps := []string{
			"verify-previous-stop-write", "snapshot-prestate", "handover-cli",
			"handover-login-resume", "enable-baton-owner",
		}
		takeoverRollbackSteps := []string{
			"revoke-baton-owner", "restore-previous-login-resume",
			"restore-previous-cli", "verify-single-owner-restored",
		}
		takeoverResumeSteps := []string{
			"verify-unique-login-resume", "reconcile-owner-desired-states", "classify-resume-candidates",
		}
		if !sameOrder(rollbackOrder, takeoverRollbackSteps) {
			return nil, false
		}
		expectedSteps := takeoverApplySteps
		if req.serenaOperation == "rollback-takeover" {
			expectedSteps = takeoverRollbackSteps
		} else if req.serenaOperation == "resume-desired" {
			expectedSteps = takeoverResumeSteps
		}
		if !sameOrder(steps, expectedSteps) {
			return nil, false
		}
		seenCheck := map[string]bool{}
		checkIDs := make([]string, 0, len(checks))
		for _, c := range checks {
			cid := jsonString(c["id"])
			if !hasKeys(c, "id", "label") || !idPattern.MatchString(cid) || seenCheck[cid] ||
				jsonString(c["label"]) == "" || bytes.Contains(c["label"], []byte("/Users/")) {
				return nil, false
			}
			seenCheck[cid] = true
			checkIDs = append(checkIDs, cid)
		}
		isPlanOnly := req.serenaOperation == "plan-takeover" || req.serenaOperation == "resume-desired"
		if isPlanOnly {
			if confirmable || !previewOnly || len(checkIDs) != 0 {
				return nil, false
			}
		} else if !confirmable {
			if !previewOnly || len(checkIDs) != 0 {
				return nil, false
			}
		} else {
			if previewOnly || !stopWriteOK || !singleOwnerOK || dualResume || !snapOK || len(blockReasons) > 0 {
				return nil, false
			}
			switch req.serenaOperation {
			case "apply-takeover":
				baseChecks := []string{
					"previous-stop-write-verified", "single-owner-exclusive",
					"reverse-rollback-ready", "isolated-drill-only",
				}
				withResumeChecks := append(append([]string(nil), baseChecks...), "unique-login-resume-item")
				if !exactChecksMatch(baseChecks, checkIDs) && !exactChecksMatch(withResumeChecks, checkIDs) {
					return nil, false
				}
			case "rollback-takeover":
				rbChecks := []string{
					"revoke-new-owner-first", "preserve-post-handoff-changes", "isolated-drill-only",
				}
				if !exactChecksMatch(rbChecks, checkIDs) {
					return nil, false
				}
			default:
				return nil, false
			}
		}
	case actionTakeoverConfirm:
		if !hasKeys(data,
			"previewId", "project", "operation", "previewFingerprint", "outcome", "isolatedDrill",
			"realExecutionEnabled", "realEffectApplied", "mutations", "desiredStatePreserved",
			"singleOwnerInvariantHeld", "dualResumeDetected", "reasonCode", "notice") {
			return nil, false
		}
		outcome := jsonString(data["outcome"])
		reason := jsonString(data["reasonCode"])
		preservedRaw := string(bytes.TrimSpace(data["desiredStatePreserved"]))
		singleRaw := string(bytes.TrimSpace(data["singleOwnerInvariantHeld"]))
		dualRaw := string(bytes.TrimSpace(data["dualResumeDetected"]))
		if (preservedRaw != "true" && preservedRaw != "false") ||
			(singleRaw != "true" && singleRaw != "false") ||
			(dualRaw != "true" && dualRaw != "false") {
			return nil, false
		}
		preserved := preservedRaw == "true"
		singleHeld := singleRaw == "true"
		dualRes := dualRaw == "true"
		muts, mutsOK := jsonInt(data["mutations"])
		if jsonString(data["previewId"]) != req.serenaPreviewID ||
			jsonString(data["operation"]) != req.serenaOperation ||
			jsonString(data["previewFingerprint"]) != req.serenaFingerprint ||
			!allowedTakeoverOutcomes[outcome] ||
			string(bytes.TrimSpace(data["isolatedDrill"])) != "true" ||
			string(bytes.TrimSpace(data["realExecutionEnabled"])) != "false" ||
			string(bytes.TrimSpace(data["realEffectApplied"])) != "false" ||
			!mutsOK || muts != 0 || jsonString(data["notice"]) == "" || bytes.Contains(data["notice"], []byte("/Users/")) {
			return nil, false
		}
		if req.serenaDecision == "cancel" {
			if outcome != "cancelled" || reason != "cancelled" || !preserved || !singleHeld || dualRes {
				return nil, false
			}
		} else if outcome == "drill-validated" {
			if !preserved || !singleHeld || dualRes || reason != "isolated-drill-only" {
				return nil, false
			}
		}
	case actionSyncState:
		if !hasOnlyAllowedKeys(data, []string{"project", "isolatedDrill", "connected", "repo", "keyHandle", "knowledge", "sync", "devices"}, nil) {
			return nil, false
		}
		if hasForbiddenSecretOrPath(data) || string(bytes.TrimSpace(data["isolatedDrill"])) != "true" {
			return nil, false
		}
		if _, ok := jsonBoolExact(data["connected"]); !ok {
			return nil, false
		}
		var repoObj, keyObj, knowObj, syncObj, devObj map[string]json.RawMessage
		if json.Unmarshal(data["repo"], &repoObj) != nil ||
			json.Unmarshal(data["keyHandle"], &keyObj) != nil ||
			json.Unmarshal(data["knowledge"], &knowObj) != nil ||
			json.Unmarshal(data["sync"], &syncObj) != nil ||
			json.Unmarshal(data["devices"], &devObj) != nil {
			return nil, false
		}
		if !verifySyncRepoProjection(repoObj) ||
			!verifyKeyHandleProjection(keyObj) ||
			!verifyKnowledgeStateProjection(knowObj) ||
			!verifySyncRuntimeProjection(syncObj) ||
			!verifyDevicesProjection(devObj) {
			return nil, false
		}
	case actionKnowledgePrev:
		if !hasOnlyAllowedKeys(data, []string{"project", "sourceKey", "source", "logicalId", "operation", "previewFingerprint", "confirmable", "entryCount", "bindingStatus", "candidateLabels", "warningNotice"}, []string{"blockedReason"}) {
			return nil, false
		}
		if hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		conf, okC := jsonBoolExact(data["confirmable"])
		cnt, okN := jsonInt(data["entryCount"])
		var cands []string
		if !okC || !okN || cnt < 0 || json.Unmarshal(data["candidateLabels"], &cands) != nil || len(cands) > 16 ||
			jsonString(data["sourceKey"]) != req.syncSourceKey ||
			!allowedKnowledgeSources[jsonString(data["source"])] ||
			!idPattern.MatchString(jsonString(data["logicalId"])) ||
			jsonString(data["operation"]) != req.syncOperation ||
			!fingerprintPattern.MatchString(jsonString(data["previewFingerprint"])) ||
			!allowedKnowledgeBindStatus[jsonString(data["bindingStatus"])] ||
			!isSafeDisplayString(data["warningNotice"]) {
			return nil, false
		}
		if rawBlocked, has := data["blockedReason"]; has {
			if jsonString(rawBlocked) == "" || conf {
				return nil, false
			}
		}
	case actionKnowledgeConf:
		if !hasOnlyAllowedKeys(data, []string{"project", "sourceKey", "operation", "previewFingerprint", "outcome", "reasonCode", "notice"}, nil) {
			return nil, false
		}
		if hasForbiddenSecretOrPath(data) ||
			jsonString(data["sourceKey"]) != req.syncSourceKey ||
			jsonString(data["operation"]) != req.syncOperation ||
			jsonString(data["previewFingerprint"]) != req.syncFingerprint ||
			!allowedKnowledgeConfirmOut[jsonString(data["outcome"])] ||
			jsonString(data["reasonCode"]) == "" ||
			!isSafeDisplayString(data["notice"]) {
			return nil, false
		}
	case actionSyncConnect:
		if !hasOnlyAllowedKeys(data, []string{"project", "operation", "mode", "connected", "decrypted", "applied", "realPublishVerified", "reasonCode", "notice"}, nil) {
			return nil, false
		}
		_, okConn := jsonBoolExact(data["connected"])
		_, okDec := jsonBoolExact(data["decrypted"])
		if hasForbiddenSecretOrPath(data) || !okConn || !okDec ||
			jsonString(data["operation"]) != req.syncOperation ||
			jsonString(data["mode"]) != "receive-only" ||
			string(bytes.TrimSpace(data["applied"])) != "false" ||
			string(bytes.TrimSpace(data["realPublishVerified"])) != "false" ||
			jsonString(data["reasonCode"]) == "" ||
			!isSafeDisplayString(data["notice"]) {
			return nil, false
		}
	case actionSyncAction:
		if !hasOnlyAllowedKeys(data, []string{"project", "operation", "outcome", "decrypted", "applied", "postRestoreRecheckRequired", "agentConfiguredBySync", "serenaAdmissionMigrated", "reasonCode", "notice"}, []string{"sourceKey"}) {
			return nil, false
		}
		dec, okDec := jsonBoolExact(data["decrypted"])
		app, okApp := jsonBoolExact(data["applied"])
		_, okRecheck := jsonBoolExact(data["postRestoreRecheckRequired"])
		if hasForbiddenSecretOrPath(data) || !okDec || !okApp || !okRecheck ||
			(!dec && app) ||
			jsonString(data["operation"]) != req.syncOperation ||
			!allowedSyncActionOut[jsonString(data["outcome"])] ||
			string(bytes.TrimSpace(data["agentConfiguredBySync"])) != "false" ||
			string(bytes.TrimSpace(data["serenaAdmissionMigrated"])) != "false" ||
			jsonString(data["reasonCode"]) == "" ||
			!isSafeDisplayString(data["notice"]) {
			return nil, false
		}
		if rawSK, has := data["sourceKey"]; has && !sourceKeyPattern.MatchString(jsonString(rawSK)) {
			return nil, false
		}
	case actionDevicesAction:
		if !hasOnlyAllowedKeys(data, []string{"project", "operation", "ownerState", "remoteProofVerified", "realPublishVerified", "transferInProgress", "lostOldDeviceHandled", "localDiffCount", "willAutoPublishLocalDiffs", "serenaAdmissionMigrated", "localAuthMigrated", "outcome", "reasonCode", "notice"}, []string{"previewFingerprint"}) {
			return nil, false
		}
		_, okProof := jsonBoolExact(data["remoteProofVerified"])
		_, okTrans := jsonBoolExact(data["transferInProgress"])
		_, okLost := jsonBoolExact(data["lostOldDeviceHandled"])
		diffCnt, okDiff := jsonInt(data["localDiffCount"])
		if hasForbiddenSecretOrPath(data) || !okProof || !okTrans || !okLost || !okDiff || diffCnt < 0 ||
			jsonString(data["operation"]) != req.syncOperation ||
			!allowedOwnerStates[jsonString(data["ownerState"])] ||
			string(bytes.TrimSpace(data["realPublishVerified"])) != "false" ||
			string(bytes.TrimSpace(data["willAutoPublishLocalDiffs"])) != "false" ||
			string(bytes.TrimSpace(data["serenaAdmissionMigrated"])) != "false" ||
			string(bytes.TrimSpace(data["localAuthMigrated"])) != "false" ||
			!allowedDevicesActionOut[jsonString(data["outcome"])] ||
			jsonString(data["reasonCode"]) == "" ||
			!isSafeDisplayString(data["notice"]) {
			return nil, false
		}
		if rawFP, has := data["previewFingerprint"]; has && !fingerprintPattern.MatchString(jsonString(rawFP)) {
			return nil, false
		}
	case actionAppIconState:
		if !verifyAppIconStateMap(data) {
			return nil, false
		}
	case actionAppIconSelect, actionAppIconUpload, actionAppIconReset:
		if !verifyAppIconActionMap(data) {
			return nil, false
		}
	case actionWorkspaceAdd:
		if !hasOnlyAllowedKeys(data, []string{"outcome", "notice"}, []string{"workspace", "project", "projects"}) || hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		outcome := jsonString(data["outcome"])
		if !allowedWorkspaceAddOut[outcome] || !isSafeDisplayString(data["notice"]) {
			return nil, false
		}
		if outcome == "cancelled" {
			if _, has := data["workspace"]; has {
				return nil, false
			}
			if _, has := data["project"]; has {
				return nil, false
			}
			if _, has := data["projects"]; has {
				return nil, false
			}
		} else {
			wsRaw, hasWS := data["workspace"]
			projRaw, hasProj := data["project"]
			listRaw, hasList := data["projects"]
			if !hasWS || !hasProj || !hasList || !verifyWorkspaceSummaryObject(wsRaw) || !verifyProjectsList(listRaw) {
				return nil, false
			}
			pid, rb, okProj := verifyProjectRefRaw(projRaw)
			if !okProj || ((pid != unselectedProjectID || rb != unselectedRootBindingID) && !projectsListContains(listRaw, pid, rb)) {
				return nil, false
			}
		}
	case actionWorkspaceRemove:
		if !hasKeys(data, "outcome", "project", "projects", "notice") || hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		if !allowedWorkspaceRemoveOut[jsonString(data["outcome"])] || !isSafeDisplayString(data["notice"]) || !verifyProjectsList(data["projects"]) {
			return nil, false
		}
		pid, rb, okProj := verifyProjectRefRaw(data["project"])
		if !okProj || ((pid != unselectedProjectID || rb != unselectedRootBindingID) && !projectsListContains(data["projects"], pid, rb)) {
			return nil, false
		}
	case actionWorkspaceOrcaPreview:
		if !hasOnlyAllowedKeys(data, []string{"orcaState", "truncated", "candidates", "notice"}, []string{"previewId"}) || hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		orcaState := jsonString(data["orcaState"])
		_, okTrunc := jsonBoolExact(data["truncated"])
		candCount, okCands := verifyOrcaCandidatesList(data["candidates"])
		if !allowedOrcaStates[orcaState] || !okTrunc || !okCands || !isSafeDisplayString(data["notice"]) {
			return nil, false
		}
		if orcaState == "ready" {
			if rawPID, has := data["previewId"]; !has || !idPattern.MatchString(jsonString(rawPID)) {
				return nil, false
			}
		} else {
			if _, has := data["previewId"]; has || candCount != 0 {
				return nil, false
			}
		}
	case actionWorkspaceOrcaImport:
		if !hasKeys(data, "outcome", "addedCount", "removedCount", "project", "projects", "notice") || hasForbiddenSecretOrPath(data) {
			return nil, false
		}
		added, okAdd := jsonInt(data["addedCount"])
		removed, okRem := jsonInt(data["removedCount"])
		if !allowedWorkspaceOrcaImports[jsonString(data["outcome"])] || !okAdd || added < 0 || !okRem || removed < 0 ||
			!isSafeDisplayString(data["notice"]) || !verifyProjectsList(data["projects"]) {
			return nil, false
		}
		pid, rb, okProj := verifyProjectRefRaw(data["project"])
		if !okProj || ((pid != unselectedProjectID || rb != unselectedRootBindingID) && !projectsListContains(data["projects"], pid, rb)) {
			return nil, false
		}
	default:
		return nil, false
	}

	projected, err := json.Marshal(data)
	if err != nil {
		return nil, false
	}
	return projected, true
}

// parseWindowRequest 严格校验窗口请求：键名逐字匹配、只允许白名单受控动作和受限标识参数；转发重新编码的规范请求，不转发窗口原文。
func parseWindowRequest(raw []byte) (parsedWindowRequest, error) {
	if len(raw) > maxRequestBytes {
		return parsedWindowRequest{}, errBridgeRejected
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	var fields map[string]json.RawMessage
	if err := decoder.Decode(&fields); err != nil || !hasKeys(fields, "version", "requestId", "action", "params") {
		return parsedWindowRequest{}, errBridgeRejected
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return parsedWindowRequest{}, errBridgeRejected
	}
	id := jsonString(fields["requestId"])
	action := jsonString(fields["action"])
	var params map[string]json.RawMessage
	if string(fields["version"]) != strconv.Itoa(ipcVersion) || !requestIDPattern.MatchString(id) ||
		json.Unmarshal(fields["params"], &params) != nil || params == nil {
		return parsedWindowRequest{}, errBridgeRejected
	}

	var (
		canonicalParams   any
		projectID         string
		rootBindingID     string
		reqMode           string
		reqSourceKind     string
		reqTemplateID     string
		reqBackend        string
		reqRunID          string
		reqTaskID         string
		reqAttemptID      string
		reqOwnerEpoch     int
		reqJumpRef        string
		reqSerenaPID      string
		reqSerenaOp       string
		reqSerenaFP       string
		reqSerenaDecision string
		reqSerenaChecks   []string
		reqSyncSourceKey  string
		reqSyncOperation  string
		reqSyncFP         string
		reqIconID         string
	)

	requireProject := func() bool {
		projectID = jsonString(params["projectId"])
		rootBindingID = jsonString(params["rootBindingId"])
		return idPattern.MatchString(projectID) && idPattern.MatchString(rootBindingID)
	}

	switch action {
	case actionHealth:
		if len(params) != 0 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct{}{}
	case actionWorkbenchState:
		if !hasKeys(params, "projectId", "rootBindingId", "mode") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqMode = jsonString(params["mode"])
		if !allowedModes[reqMode] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Mode          string `json:"mode"`
		}{projectID, rootBindingID, reqMode}
	case actionProjectCheck:
		if !hasKeys(params, "projectId", "rootBindingId") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
		}{projectID, rootBindingID}
	case actionPrepareGraph:
		if !hasKeys(params, "projectId", "rootBindingId", "previewFingerprint") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		fp := jsonString(params["previewFingerprint"])
		if !fingerprintPattern.MatchString(fp) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID          string `json:"projectId"`
			RootBindingID      string `json:"rootBindingId"`
			PreviewFingerprint string `json:"previewFingerprint"`
		}{projectID, rootBindingID, fp}
	case actionTeamPreview:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "sourceKind"}, []string{"templateId"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSourceKind = jsonString(params["sourceKind"])
		if !allowedSourceKinds[reqSourceKind] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		if rawTpl, ok := params["templateId"]; ok {
			reqTemplateID = jsonString(rawTpl)
			if !idPattern.MatchString(reqTemplateID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			SourceKind    string `json:"sourceKind"`
			TemplateID    string `json:"templateId,omitempty"`
		}{projectID, rootBindingID, reqSourceKind, reqTemplateID}
	case actionTeamApply:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "sourceKind", "previewFingerprint"}, []string{"templateId"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSourceKind = jsonString(params["sourceKind"])
		fp := jsonString(params["previewFingerprint"])
		if !allowedSourceKinds[reqSourceKind] || !fingerprintPattern.MatchString(fp) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		if rawTpl, ok := params["templateId"]; ok {
			reqTemplateID = jsonString(rawTpl)
			if !idPattern.MatchString(reqTemplateID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID          string `json:"projectId"`
			RootBindingID      string `json:"rootBindingId"`
			SourceKind         string `json:"sourceKind"`
			TemplateID         string `json:"templateId,omitempty"`
			PreviewFingerprint string `json:"previewFingerprint"`
		}{projectID, rootBindingID, reqSourceKind, reqTemplateID, fp}
	case actionResourceApply:
		if !hasKeys(params, "projectId", "rootBindingId", "resourceKind", "resourceId", "agent", "operation", "revision") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		resKind := jsonString(params["resourceKind"])
		resID := jsonString(params["resourceId"])
		agent := jsonString(params["agent"])
		op := jsonString(params["operation"])
		rev, revOK := jsonInt(params["revision"])
		if !allowedResourceKinds[resKind] || !idPattern.MatchString(resID) || serenaNamePattern.MatchString(resID) ||
			!allowedAgents[agent] || !allowedResourceOps[op] || !revOK || rev < 0 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			ResourceKind  string `json:"resourceKind"`
			ResourceID    string `json:"resourceId"`
			Agent         string `json:"agent"`
			Operation     string `json:"operation"`
			Revision      int    `json:"revision"`
		}{projectID, rootBindingID, resKind, resID, agent, op, rev}
	case actionReviewStart:
		if !hasKeys(params, "projectId", "rootBindingId", "templateId", "backend") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqTemplateID = jsonString(params["templateId"])
		reqBackend = jsonString(params["backend"])
		if !idPattern.MatchString(reqTemplateID) || !allowedBackends[reqBackend] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			TemplateID    string `json:"templateId"`
			Backend       string `json:"backend"`
		}{projectID, rootBindingID, reqTemplateID, reqBackend}
	case actionBoardFocus:
		if !hasKeys(params, "projectId", "rootBindingId", "runId", "taskId", "attemptId", "ownerEpoch", "jumpRef") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqRunID = jsonString(params["runId"])
		reqTaskID = jsonString(params["taskId"])
		reqAttemptID = jsonString(params["attemptId"])
		var epochOK bool
		reqOwnerEpoch, epochOK = jsonInt(params["ownerEpoch"])
		reqJumpRef = jsonString(params["jumpRef"])
		if !idPattern.MatchString(reqRunID) || !idPattern.MatchString(reqTaskID) || !idPattern.MatchString(reqAttemptID) ||
			!epochOK || reqOwnerEpoch <= 0 || !idPattern.MatchString(reqJumpRef) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			RunID         string `json:"runId"`
			TaskID        string `json:"taskId"`
			AttemptID     string `json:"attemptId"`
			OwnerEpoch    int    `json:"ownerEpoch"`
			JumpRef       string `json:"jumpRef"`
		}{projectID, rootBindingID, reqRunID, reqTaskID, reqAttemptID, reqOwnerEpoch, reqJumpRef}
	case actionSerenaPreview:
		if !hasKeys(params, "projectId", "rootBindingId", "operation") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSerenaOp = jsonString(params["operation"])
		if !allowedSerenaOperations[reqSerenaOp] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Operation     string `json:"operation"`
		}{projectID, rootBindingID, reqSerenaOp}
	case actionSerenaConfirm:
		if !hasKeys(params, "projectId", "rootBindingId", "previewId", "operation", "previewFingerprint", "decision", "acknowledgedChecks") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSerenaPID = jsonString(params["previewId"])
		reqSerenaOp = jsonString(params["operation"])
		reqSerenaFP = jsonString(params["previewFingerprint"])
		reqSerenaDecision = jsonString(params["decision"])
		var checks []string
		if !idPattern.MatchString(reqSerenaPID) || !allowedSerenaOperations[reqSerenaOp] || !fingerprintPattern.MatchString(reqSerenaFP) ||
			!allowedSerenaDecisions[reqSerenaDecision] || json.Unmarshal(params["acknowledgedChecks"], &checks) != nil || len(checks) > 16 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		for _, c := range checks {
			if !idPattern.MatchString(c) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if checks == nil {
			checks = []string{}
		}
		reqSerenaChecks = checks
		canonicalParams = struct {
			ProjectID          string   `json:"projectId"`
			RootBindingID      string   `json:"rootBindingId"`
			PreviewID          string   `json:"previewId"`
			Operation          string   `json:"operation"`
			PreviewFingerprint string   `json:"previewFingerprint"`
			Decision           string   `json:"decision"`
			AcknowledgedChecks []string `json:"acknowledgedChecks"`
		}{projectID, rootBindingID, reqSerenaPID, reqSerenaOp, reqSerenaFP, reqSerenaDecision, checks}
	case actionTakeoverPreview:
		if !hasKeys(params, "projectId", "rootBindingId", "operation") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSerenaOp = jsonString(params["operation"])
		if !allowedTakeoverOperations[reqSerenaOp] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Operation     string `json:"operation"`
		}{projectID, rootBindingID, reqSerenaOp}
	case actionTakeoverConfirm:
		if !hasKeys(params, "projectId", "rootBindingId", "previewId", "operation", "previewFingerprint", "decision", "acknowledgedChecks") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSerenaPID = jsonString(params["previewId"])
		reqSerenaOp = jsonString(params["operation"])
		reqSerenaFP = jsonString(params["previewFingerprint"])
		reqSerenaDecision = jsonString(params["decision"])
		var checks []string
		if !idPattern.MatchString(reqSerenaPID) || !allowedTakeoverOperations[reqSerenaOp] || !fingerprintPattern.MatchString(reqSerenaFP) ||
			!allowedSerenaDecisions[reqSerenaDecision] || json.Unmarshal(params["acknowledgedChecks"], &checks) != nil || len(checks) > 16 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		for _, c := range checks {
			if !idPattern.MatchString(c) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if checks == nil {
			checks = []string{}
		}
		reqSerenaChecks = checks
		canonicalParams = struct {
			ProjectID          string   `json:"projectId"`
			RootBindingID      string   `json:"rootBindingId"`
			PreviewID          string   `json:"previewId"`
			Operation          string   `json:"operation"`
			PreviewFingerprint string   `json:"previewFingerprint"`
			Decision           string   `json:"decision"`
			AcknowledgedChecks []string `json:"acknowledgedChecks"`
		}{projectID, rootBindingID, reqSerenaPID, reqSerenaOp, reqSerenaFP, reqSerenaDecision, checks}
	case actionSyncState:
		if !hasKeys(params, "projectId", "rootBindingId") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
		}{projectID, rootBindingID}
	case actionKnowledgePrev:
		if !hasKeys(params, "projectId", "rootBindingId", "sourceKey", "operation") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSyncSourceKey = jsonString(params["sourceKey"])
		reqSyncOperation = jsonString(params["operation"])
		if !sourceKeyPattern.MatchString(reqSyncSourceKey) || !allowedKnowledgeOps[reqSyncOperation] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			SourceKey     string `json:"sourceKey"`
			Operation     string `json:"operation"`
		}{projectID, rootBindingID, reqSyncSourceKey, reqSyncOperation}
	case actionKnowledgeConf:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "sourceKey", "operation", "previewFingerprint", "decision"}, []string{"selectedCandidateId"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSyncSourceKey = jsonString(params["sourceKey"])
		reqSyncOperation = jsonString(params["operation"])
		reqSyncFP = jsonString(params["previewFingerprint"])
		dec := jsonString(params["decision"])
		if !sourceKeyPattern.MatchString(reqSyncSourceKey) || !allowedKnowledgeOps[reqSyncOperation] ||
			!fingerprintPattern.MatchString(reqSyncFP) || !allowedSerenaDecisions[dec] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		var candID string
		if rawCand, has := params["selectedCandidateId"]; has {
			candID = jsonString(rawCand)
			if !idPattern.MatchString(candID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID           string `json:"projectId"`
			RootBindingID       string `json:"rootBindingId"`
			SourceKey           string `json:"sourceKey"`
			Operation           string `json:"operation"`
			PreviewFingerprint  string `json:"previewFingerprint"`
			Decision            string `json:"decision"`
			SelectedCandidateID string `json:"selectedCandidateId,omitempty"`
		}{projectID, rootBindingID, reqSyncSourceKey, reqSyncOperation, reqSyncFP, dec, candID}
	case actionSyncConnect:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "operation"}, []string{"repoKey", "keyHandleId"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSyncOperation = jsonString(params["operation"])
		if !allowedSyncConnectOps[reqSyncOperation] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		var repoKey, handleID string
		if rawRepo, has := params["repoKey"]; has {
			repoKey = jsonString(rawRepo)
			if !safeRepoKeyPattern.MatchString(repoKey) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if rawHandle, has := params["keyHandleId"]; has {
			handleID = jsonString(rawHandle)
			if !idPattern.MatchString(handleID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Operation     string `json:"operation"`
			RepoKey       string `json:"repoKey,omitempty"`
			KeyHandleID   string `json:"keyHandleId,omitempty"`
		}{projectID, rootBindingID, reqSyncOperation, repoKey, handleID}
	case actionSyncAction:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "operation"}, []string{"sourceKey", "conflictKey", "resolution"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSyncOperation = jsonString(params["operation"])
		if !allowedSyncRuntimeOps[reqSyncOperation] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		var conflictKey, resolution string
		if rawSK, has := params["sourceKey"]; has {
			reqSyncSourceKey = jsonString(rawSK)
			if !sourceKeyPattern.MatchString(reqSyncSourceKey) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if rawCK, has := params["conflictKey"]; has {
			conflictKey = jsonString(rawCK)
			if !conflictKeyPattern.MatchString(conflictKey) || strings.Contains(conflictKey, "..") || strings.Contains(conflictKey, "\\") {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if rawRes, has := params["resolution"]; has {
			resolution = jsonString(rawRes)
			if !allowedSyncResolutions[resolution] {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Operation     string `json:"operation"`
			SourceKey     string `json:"sourceKey,omitempty"`
			ConflictKey   string `json:"conflictKey,omitempty"`
			Resolution    string `json:"resolution,omitempty"`
		}{projectID, rootBindingID, reqSyncOperation, reqSyncSourceKey, conflictKey, resolution}
	case actionDevicesAction:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "operation"}, []string{"targetDeviceId", "previewFingerprint", "decision"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqSyncOperation = jsonString(params["operation"])
		if !allowedDeviceHandoffOps[reqSyncOperation] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		var targetDev, dec string
		if rawDev, has := params["targetDeviceId"]; has {
			targetDev = jsonString(rawDev)
			if !idPattern.MatchString(targetDev) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if rawFP, has := params["previewFingerprint"]; has {
			reqSyncFP = jsonString(rawFP)
			if !fingerprintPattern.MatchString(reqSyncFP) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		if rawDec, has := params["decision"]; has {
			dec = jsonString(rawDec)
			if !allowedSerenaDecisions[dec] {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID          string `json:"projectId"`
			RootBindingID      string `json:"rootBindingId"`
			Operation          string `json:"operation"`
			TargetDeviceID     string `json:"targetDeviceId,omitempty"`
			PreviewFingerprint string `json:"previewFingerprint,omitempty"`
			Decision           string `json:"decision,omitempty"`
		}{projectID, rootBindingID, reqSyncOperation, targetDev, reqSyncFP, dec}
	case actionAppIconState, actionAppIconUpload, actionAppIconReset:
		if len(params) != 0 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct{}{}
	case actionAppIconSelect:
		if !hasKeys(params, "iconId") {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqIconID = jsonString(params["iconId"])
		if !isValidAppIconSelectID(reqIconID) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			IconID string `json:"iconId"`
		}{reqIconID}
	case actionWorkspaceAdd:
		if !hasKeys(params, "mode") {
			return parsedWindowRequest{}, errBridgeRejected
		}
		reqMode = jsonString(params["mode"])
		if reqMode != "real" {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			Mode string `json:"mode"`
		}{Mode: "real"}
	case actionWorkspaceRemove:
		if !hasKeys(params, "projectId", "rootBindingId") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
		}{projectID, rootBindingID}
	case actionWorkspaceOrcaPreview:
		if len(params) != 0 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct{}{}
	case actionWorkspaceOrcaImport:
		if !hasOnlyAllowedKeys(params, []string{"previewId", "candidateIds"}, []string{"removeCandidateIds"}) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		previewID := jsonString(params["previewId"])
		if !idPattern.MatchString(previewID) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		var candIDs []string
		if json.Unmarshal(params["candidateIds"], &candIDs) != nil || candIDs == nil || len(candIDs) > 500 {
			return parsedWindowRequest{}, errBridgeRejected
		}
		for _, cid := range candIDs {
			if !idPattern.MatchString(cid) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		var removeIDs []string
		if rawRem, has := params["removeCandidateIds"]; has {
			if json.Unmarshal(rawRem, &removeIDs) != nil || removeIDs == nil || len(removeIDs) > 500 {
				return parsedWindowRequest{}, errBridgeRejected
			}
			for _, rid := range removeIDs {
				if !idPattern.MatchString(rid) {
					return parsedWindowRequest{}, errBridgeRejected
				}
			}
		}
		canonicalParams = struct {
			PreviewID          string   `json:"previewId"`
			CandidateIDs       []string `json:"candidateIds"`
			RemoveCandidateIDs []string `json:"removeCandidateIds,omitempty"`
		}{previewID, candIDs, removeIDs}
	default:
		return parsedWindowRequest{}, errBridgeRejected
	}

	line, err := json.Marshal(serviceRequest{Version: ipcVersion, RequestID: id, Action: action, Params: canonicalParams})
	if err != nil {
		return parsedWindowRequest{}, errBridgeRejected
	}
	return parsedWindowRequest{
		line:              line,
		id:                id,
		action:            action,
		projectID:         projectID,
		rootBindingID:     rootBindingID,
		mode:              reqMode,
		sourceKind:        reqSourceKind,
		templateID:        reqTemplateID,
		backend:           reqBackend,
		runID:             reqRunID,
		taskID:            reqTaskID,
		attemptID:         reqAttemptID,
		ownerEpoch:        reqOwnerEpoch,
		jumpRef:           reqJumpRef,
		serenaPreviewID:   reqSerenaPID,
		serenaOperation:   reqSerenaOp,
		serenaFingerprint: reqSerenaFP,
		serenaDecision:    reqSerenaDecision,
		serenaAckChecks:   reqSerenaChecks,
		syncSourceKey:     reqSyncSourceKey,
		syncOperation:     reqSyncOperation,
		syncFingerprint:   reqSyncFP,
		iconID:            reqIconID,
	}, nil
}

func jsonBoolExact(raw json.RawMessage) (bool, bool) {
	s := string(bytes.TrimSpace(raw))
	if s == "true" {
		return true, true
	}
	if s == "false" {
		return false, true
	}
	return false, false
}

func isSafeDisplayString(raw json.RawMessage) bool {
	s := jsonString(raw)
	if s == "" || len(s) > 160 || strings.Contains(s, "/Users/") || strings.ContainsAny(s, "\r\n\x00") {
		return false
	}
	return true
}

func hasForbiddenSecretOrPath(node any) bool {
	switch v := node.(type) {
	case map[string]json.RawMessage:
		for k, val := range v {
			if secretKeyPattern.MatchString(k) {
				return true
			}
			var decoded any
			if json.Unmarshal(val, &decoded) == nil && hasForbiddenSecretOrPath(decoded) {
				return true
			}
		}
	case map[string]any:
		for k, val := range v {
			if secretKeyPattern.MatchString(k) {
				return true
			}
			if hasForbiddenSecretOrPath(val) {
				return true
			}
		}
	case []any:
		for _, item := range v {
			if hasForbiddenSecretOrPath(item) {
				return true
			}
		}
	case string:
		if strings.Contains(v, "/Users/") {
			return true
		}
	}
	return false
}

func verifySyncRepoProjection(repo map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(repo, []string{"repoKey", "visibility", "mode", "initialized", "remoteHeadOid", "lastValidSnapshotId"}, nil) {
		return false
	}
	if !safeRepoKeyPattern.MatchString(jsonString(repo["repoKey"])) ||
		!allowedSyncVisibilities[jsonString(repo["visibility"])] ||
		!allowedSyncModes[jsonString(repo["mode"])] {
		return false
	}
	if _, ok := jsonBoolExact(repo["initialized"]); !ok {
		return false
	}
	oidRaw := string(bytes.TrimSpace(repo["remoteHeadOid"]))
	if oidRaw != "null" && !oid40Pattern.MatchString(jsonString(repo["remoteHeadOid"])) {
		return false
	}
	snapRaw := string(bytes.TrimSpace(repo["lastValidSnapshotId"]))
	if snapRaw != "null" && !idPattern.MatchString(jsonString(repo["lastValidSnapshotId"])) {
		return false
	}
	return true
}

func verifyKeyHandleProjection(kh map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(kh, []string{"present", "handleId", "unlocked", "storage"}, nil) {
		return false
	}
	if _, ok := jsonBoolExact(kh["present"]); !ok {
		return false
	}
	if _, ok := jsonBoolExact(kh["unlocked"]); !ok {
		return false
	}
	if jsonString(kh["storage"]) != "local-handle-only" {
		return false
	}
	hidRaw := string(bytes.TrimSpace(kh["handleId"]))
	if hidRaw != "null" && !idPattern.MatchString(jsonString(kh["handleId"])) {
		return false
	}
	return true
}

func verifyKnowledgeStateProjection(know map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(know, []string{"sources"}, nil) {
		return false
	}
	var sources []map[string]json.RawMessage
	if json.Unmarshal(know["sources"], &sources) != nil || len(sources) > 32 {
		return false
	}
	for _, s := range sources {
		if !hasOnlyAllowedKeys(s, []string{"sourceKey", "source", "logicalId", "status", "bindingStatus", "bindingLabel", "entryCount"}, []string{"blockedReason", "previewFingerprint"}) {
			return false
		}
		cnt, okN := jsonInt(s["entryCount"])
		status := jsonString(s["status"])
		if !okN || cnt < 0 || !sourceKeyPattern.MatchString(jsonString(s["sourceKey"])) ||
			!allowedKnowledgeSources[jsonString(s["source"])] ||
			!idPattern.MatchString(jsonString(s["logicalId"])) ||
			(status != "ready" && status != "blocked" && status != "unconfigured") ||
			!allowedKnowledgeBindStatus[jsonString(s["bindingStatus"])] {
			return false
		}
		lblRaw := string(bytes.TrimSpace(s["bindingLabel"]))
		if lblRaw != "null" && !isSafeDisplayString(s["bindingLabel"]) {
			return false
		}
		if rawFP, has := s["previewFingerprint"]; has && !fingerprintPattern.MatchString(jsonString(rawFP)) {
			return false
		}
	}
	return true
}

func verifySyncRuntimeProjection(syncObj map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(syncObj, []string{"status", "decrypted", "applied", "paused", "postRestoreRecheckRequired", "agentConfiguredBySync", "serenaAdmissionMigrated", "lastValidSnapshotId", "interruptedSourceKeys", "sources"}, nil) {
		return false
	}
	dec, okDec := jsonBoolExact(syncObj["decrypted"])
	app, okApp := jsonBoolExact(syncObj["applied"])
	_, okPaused := jsonBoolExact(syncObj["paused"])
	_, okRecheck := jsonBoolExact(syncObj["postRestoreRecheckRequired"])
	if !okDec || !okApp || !okPaused || !okRecheck || (!dec && app) ||
		!allowedSyncOverallStates[jsonString(syncObj["status"])] ||
		string(bytes.TrimSpace(syncObj["agentConfiguredBySync"])) != "false" ||
		string(bytes.TrimSpace(syncObj["serenaAdmissionMigrated"])) != "false" {
		return false
	}
	snapRaw := string(bytes.TrimSpace(syncObj["lastValidSnapshotId"]))
	if snapRaw != "null" && !idPattern.MatchString(jsonString(syncObj["lastValidSnapshotId"])) {
		return false
	}
	var interrupted []string
	if json.Unmarshal(syncObj["interruptedSourceKeys"], &interrupted) != nil || len(interrupted) > 32 {
		return false
	}
	for _, k := range interrupted {
		if !sourceKeyPattern.MatchString(k) {
			return false
		}
	}
	var sources []map[string]json.RawMessage
	if json.Unmarshal(syncObj["sources"], &sources) != nil || len(sources) > 32 {
		return false
	}
	for _, src := range sources {
		if !hasOnlyAllowedKeys(src, []string{"sourceKey", "source", "logicalId", "status", "appliedCount", "keptLocalCount", "conflictCount", "baselineAdvanced", "retryable", "conflicts"}, []string{"errorCode"}) {
			return false
		}
		aCnt, ok1 := jsonInt(src["appliedCount"])
		kCnt, ok2 := jsonInt(src["keptLocalCount"])
		cCnt, ok3 := jsonInt(src["conflictCount"])
		_, ok4 := jsonBoolExact(src["baselineAdvanced"])
		_, ok5 := jsonBoolExact(src["retryable"])
		if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || aCnt < 0 || kCnt < 0 || cCnt < 0 ||
			!sourceKeyPattern.MatchString(jsonString(src["sourceKey"])) ||
			!allowedKnowledgeSources[jsonString(src["source"])] ||
			!idPattern.MatchString(jsonString(src["logicalId"])) ||
			!allowedSyncSourceStates[jsonString(src["status"])] {
			return false
		}
		var conflicts []map[string]json.RawMessage
		if json.Unmarshal(src["conflicts"], &conflicts) != nil || len(conflicts) > 64 {
			return false
		}
		for _, c := range conflicts {
			if !hasOnlyAllowedKeys(c, []string{"entryKey", "relativePath", "reason", "artifactLabel", "localPreserved", "resolved"}, nil) {
				return false
			}
			_, okRes := jsonBoolExact(c["resolved"])
			rel := jsonString(c["relativePath"])
			if !okRes || !conflictKeyPattern.MatchString(jsonString(c["entryKey"])) ||
				rel == "" || strings.HasPrefix(rel, "/") || strings.Contains(rel, "..") || strings.Contains(rel, "\\") ||
				!allowedSyncConflictReasons[jsonString(c["reason"])] ||
				!isSafeDisplayString(c["artifactLabel"]) ||
				string(bytes.TrimSpace(c["localPreserved"])) != "true" {
				return false
			}
		}
	}
	return true
}

func verifyDevicesProjection(dev map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(dev, []string{"ownerState", "remoteProofVerified", "clientToggleIgnored", "currentOwnerDeviceId", "currentOwnerEpoch", "thisDeviceId", "thisDeviceRole", "lostOldDeviceDetected", "transferInProgress", "activeWriterCount", "realPublishVerified", "serenaAdmissionMigrated", "localAuthMigrated"}, nil) {
		return false
	}
	proof, ok1 := jsonBoolExact(dev["remoteProofVerified"])
	_, ok2 := jsonBoolExact(dev["lostOldDeviceDetected"])
	_, ok3 := jsonBoolExact(dev["transferInProgress"])
	ep, ok4 := jsonInt(dev["currentOwnerEpoch"])
	writers, ok5 := jsonInt(dev["activeWriterCount"])
	role := jsonString(dev["thisDeviceRole"])
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || ep < 0 || writers < 0 ||
		!allowedOwnerStates[jsonString(dev["ownerState"])] ||
		string(bytes.TrimSpace(dev["clientToggleIgnored"])) != "true" ||
		!idPattern.MatchString(jsonString(dev["thisDeviceId"])) ||
		!allowedDeviceRoles[role] ||
		(!proof && role == "verified-publisher") ||
		string(bytes.TrimSpace(dev["realPublishVerified"])) != "false" ||
		string(bytes.TrimSpace(dev["serenaAdmissionMigrated"])) != "false" ||
		string(bytes.TrimSpace(dev["localAuthMigrated"])) != "false" {
		return false
	}
	ownerRaw := string(bytes.TrimSpace(dev["currentOwnerDeviceId"]))
	if ownerRaw != "null" && !idPattern.MatchString(jsonString(dev["currentOwnerDeviceId"])) {
		return false
	}
	return true
}
