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
	ipcVersion      = 1
	socketName      = "workbench.sock"
	keyName         = "workbench.key"
	managerLockName = "window.lock"
	keyBytes        = 32
	bootstrapFD     = 3 // 首次启动时服务经这个专用管道交回凭据
	bootstrapFlag   = "--bootstrap-fd3"
	maxRequestBytes = 4096
	maxReplyBytes   = 4096
	maxSocketBytes  = 103 // macOS sockaddr_un.sun_path 留出结尾 NUL
	boundNameBytes  = 18  // 服务先绑定的同目录临时名：分隔符、点号与 16 位十六进制
	actionHealth    = "health"
	privateDirMode  = 0o700
	privateFileMode = 0o600
	ioTimeout       = 5 * time.Second
	startTimeout    = 15 * time.Second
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
	requestIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	challengePattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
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
	Version   int      `json:"version"`
	RequestID string   `json:"requestId"`
	Action    string   `json:"action"`
	Params    struct{} `json:"params"`
}

type healthReply struct {
	Version   int    `json:"version"`
	RequestID string `json:"requestId"`
	OK        bool   `json:"ok"`
}

// Call 校验窗口请求后转发给服务，只把核对过的应答交回窗口。
func (b *Bridge) Call(request []byte) ([]byte, error) {
	line, id, err := parseWindowRequest(request)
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
	reply, err := b.session.exchange(line, id)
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
func (s *session) exchange(line []byte, id string) ([]byte, error) {
	if err := s.writeLine(line); err != nil {
		return nil, errServiceUnavailable
	}
	reply, err := s.readMessage()
	if err != nil {
		return nil, err
	}
	switch {
	case hasKeys(reply, "version", "requestId", "ok") && string(reply["ok"]) == "true" && jsonString(reply["requestId"]) == id:
		return json.Marshal(healthReply{Version: ipcVersion, RequestID: id, OK: true})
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
func parseWindowRequest(raw []byte) ([]byte, string, error) {
	if len(raw) > maxRequestBytes {
		return nil, "", errBridgeRejected
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	var fields map[string]json.RawMessage
	if err := decoder.Decode(&fields); err != nil || !hasKeys(fields, "version", "requestId", "action", "params") {
		return nil, "", errBridgeRejected
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, "", errBridgeRejected
	}
	id := jsonString(fields["requestId"])
	var params map[string]json.RawMessage
	if string(fields["version"]) != strconv.Itoa(ipcVersion) || !requestIDPattern.MatchString(id) ||
		jsonString(fields["action"]) != actionHealth || json.Unmarshal(fields["params"], &params) != nil || params == nil || len(params) != 0 {
		return nil, "", errBridgeRejected
	}
	line, err := json.Marshal(serviceRequest{Version: ipcVersion, RequestID: id, Action: actionHealth})
	if err != nil {
		return nil, "", errBridgeRejected
	}
	return line, id, nil
}
