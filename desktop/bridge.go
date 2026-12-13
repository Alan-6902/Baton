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
	"sync"
	"syscall"
	"time"
)

// 与 src/workbench/ipc.ts、service.ts 的线协议一致；版本锁 protocol 段记录同一组值，测试逐项核对。
const (
	ipcVersion           = 1
	socketName           = "workbench.sock"
	keyName              = "workbench.key"
	managerLockName      = "window.lock"
	keyBytes             = 32
	bootstrapFD          = 3 // 首次启动时服务经这个专用管道交回凭据
	bootstrapFlag        = "--bootstrap-fd3"
	maxRequestBytes      = 4096
	maxReplyBytes        = 65536
	maxSocketBytes       = 103 // macOS sockaddr_un.sun_path 留出结尾 NUL
	boundNameBytes       = 18  // 服务先绑定的同目录临时名：分隔符、点号与 16 位十六进制
	actionHealth         = "health"
	actionWorkbenchState = "workbench.state"
	actionProjectCheck   = "project.check"
	actionPrepareGraph   = "project.prepare-graph"
	actionTeamPreview    = "team.preview"
	actionTeamApply      = "team.apply"
	actionResourceApply  = "resource.apply"
	actionReviewStart    = "review.start"
	actionBoardFocus     = "board.focus"
	privateDirMode       = 0o700
	privateFileMode      = 0o600
	ioTimeout            = 5 * time.Second
	startTimeout         = 15 * time.Second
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
	}

	allowedModes         = map[string]bool{"real": true, "demo": true}
	allowedSourceKinds   = map[string]bool{"package": true, "local": true}
	allowedResourceKinds = map[string]bool{"mcp": true, "skill": true}
	allowedAgents        = map[string]bool{"claude": true, "codex": true, "pi": true, "agy": true}
	allowedResourceOps   = map[string]bool{"distribute": true, "restore": true}
	allowedBackends      = map[string]bool{"local": true, "orca": true}
	allowedErrorCodes    = map[string]bool{
		"bridge-rejected":        true,
		"service-unavailable":    true,
		"service-rejected":       true,
		"action-unavailable":     true,
		"workflow-not-connected": true,
		"project-mismatch":       true,
		"dependency-missing":     true,
		"permission-denied":      true,
		"source-unavailable":     true,
		"session-not-found":      true,
		"stale-preview":          true,
		"invalid-config":         true,
		"duplicate-request":      true,
		"request-conflict":       true,
		"invalid-response":       true,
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
type Bridge struct {
	runtime serviceRuntime
	mu      sync.Mutex
	session *session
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
	line          []byte
	id            string
	action        string
	projectID     string
	rootBindingID string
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
	b.mu.Lock()
	defer b.mu.Unlock()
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
	reply, err := s.readMessage()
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
		if !verifyResponseScope(reply["data"], req.projectID, req.rootBindingID) {
			return nil, errServiceUnavailable
		}
		return json.Marshal(actionDataReply{Version: ipcVersion, RequestID: req.id, OK: true, Data: reply["data"]})
	case hasKeys(reply, "version", "requestId", "ok") && string(reply["ok"]) == "true" && jsonString(reply["requestId"]) == req.id:
		return json.Marshal(healthReply{Version: ipcVersion, RequestID: req.id, OK: true})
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
	if err := s.conn.SetReadDeadline(time.Now().Add(ioTimeout)); err != nil {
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

func verifyResponseScope(raw json.RawMessage, projectID, rootBindingID string) bool {
	var data map[string]json.RawMessage
	if json.Unmarshal(raw, &data) != nil || data == nil {
		return false
	}
	if projectID == "" {
		return true
	}
	if projRaw, ok := data["project"]; ok {
		var proj struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
		}
		if json.Unmarshal(projRaw, &proj) != nil || proj.ProjectID != projectID || proj.RootBindingID != rootBindingID {
			return false
		}
	}
	if refRaw, ok := data["ref"]; ok {
		var ref struct {
			ProjectID string `json:"projectId"`
		}
		if json.Unmarshal(refRaw, &ref) != nil || ref.ProjectID != projectID {
			return false
		}
	}
	if runRaw, ok := data["run"]; ok && string(bytes.TrimSpace(runRaw)) != "null" {
		var run struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
		}
		if json.Unmarshal(runRaw, &run) != nil || run.ProjectID != projectID || run.RootBindingID != rootBindingID {
			return false
		}
	}
	if boardRaw, ok := data["board"]; ok {
		var rows []struct {
			Ref struct {
				ProjectID string `json:"projectId"`
			} `json:"ref"`
		}
		if json.Unmarshal(boardRaw, &rows) != nil {
			return false
		}
		for _, row := range rows {
			if row.Ref.ProjectID != projectID {
				return false
			}
		}
	}
	return true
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
		canonicalParams any
		projectID       string
		rootBindingID   string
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
		mode := jsonString(params["mode"])
		if !allowedModes[mode] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			Mode          string `json:"mode"`
		}{projectID, rootBindingID, mode}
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
		sourceKind := jsonString(params["sourceKind"])
		if !allowedSourceKinds[sourceKind] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		tplID := ""
		if rawTpl, ok := params["templateId"]; ok {
			tplID = jsonString(rawTpl)
			if !idPattern.MatchString(tplID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			SourceKind    string `json:"sourceKind"`
			TemplateID    string `json:"templateId,omitempty"`
		}{projectID, rootBindingID, sourceKind, tplID}
	case actionTeamApply:
		if !hasOnlyAllowedKeys(params, []string{"projectId", "rootBindingId", "sourceKind", "previewFingerprint"}, []string{"templateId"}) || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		sourceKind := jsonString(params["sourceKind"])
		fp := jsonString(params["previewFingerprint"])
		if !allowedSourceKinds[sourceKind] || !fingerprintPattern.MatchString(fp) {
			return parsedWindowRequest{}, errBridgeRejected
		}
		tplID := ""
		if rawTpl, ok := params["templateId"]; ok {
			tplID = jsonString(rawTpl)
			if !idPattern.MatchString(tplID) {
				return parsedWindowRequest{}, errBridgeRejected
			}
		}
		canonicalParams = struct {
			ProjectID          string `json:"projectId"`
			RootBindingID      string `json:"rootBindingId"`
			SourceKind         string `json:"sourceKind"`
			TemplateID         string `json:"templateId,omitempty"`
			PreviewFingerprint string `json:"previewFingerprint"`
		}{projectID, rootBindingID, sourceKind, tplID, fp}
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
		tplID := jsonString(params["templateId"])
		backend := jsonString(params["backend"])
		if !idPattern.MatchString(tplID) || !allowedBackends[backend] {
			return parsedWindowRequest{}, errBridgeRejected
		}
		canonicalParams = struct {
			ProjectID     string `json:"projectId"`
			RootBindingID string `json:"rootBindingId"`
			TemplateID    string `json:"templateId"`
			Backend       string `json:"backend"`
		}{projectID, rootBindingID, tplID, backend}
	case actionBoardFocus:
		if !hasKeys(params, "projectId", "rootBindingId", "runId", "taskId", "attemptId", "ownerEpoch", "jumpRef") || !requireProject() {
			return parsedWindowRequest{}, errBridgeRejected
		}
		runID := jsonString(params["runId"])
		taskID := jsonString(params["taskId"])
		attemptID := jsonString(params["attemptId"])
		ownerEpoch, epochOK := jsonInt(params["ownerEpoch"])
		jumpRef := jsonString(params["jumpRef"])
		if !idPattern.MatchString(runID) || !idPattern.MatchString(taskID) || !idPattern.MatchString(attemptID) ||
			!epochOK || ownerEpoch <= 0 || !idPattern.MatchString(jumpRef) {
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
		}{projectID, rootBindingID, runID, taskID, attemptID, ownerEpoch, jumpRef}
	default:
		return parsedWindowRequest{}, errBridgeRejected
	}

	line, err := json.Marshal(serviceRequest{Version: ipcVersion, RequestID: id, Action: action, Params: canonicalParams})
	if err != nil {
		return parsedWindowRequest{}, errBridgeRejected
	}
	return parsedWindowRequest{
		line:          line,
		id:            id,
		action:        action,
		projectID:     projectID,
		rootBindingID: rootBindingID,
	}, nil
}
