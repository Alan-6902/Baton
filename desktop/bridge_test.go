package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// 子进程角色与运行时位置都经环境变量传入；测试二进制的副本模拟一次 App 启动。
const (
	helperModeEnv     = "BATON_SHELL_HELPER"
	helperHomeEnv     = "BATON_SHELL_HOME"
	helperNodeEnv     = "BATON_SHELL_NODE"
	helperEntryEnv    = "BATON_SHELL_ENTRY"
	testExecutableEnv = "BATON_TEST_EXECUTABLE" // Vitest 指定的被测 App 主程序路径
	noNodePath        = "/usr/bin:/bin"
	holdMode          = "hold"
	onceMode          = "once"
	reportTimeout     = 15 * time.Second
	solLocal          = 0   // <sys/un.h> SOL_LOCAL
	localPeerPID      = 0x2 // <sys/un.h> LOCAL_PEERPID
)

func TestMain(m *testing.M) {
	if mode := os.Getenv(helperModeEnv); mode != "" {
		os.Exit(runLaunch(mode))
	}
	os.Exit(m.Run())
}

type launchReport struct {
	Manager    bool   `json:"manager"`
	NodeOnPath bool   `json:"nodeOnPath"`
	RequestID  string `json:"requestId"`
	Reply      string `json:"reply"`
	Error      string `json:"error"`
	ServicePID int    `json:"servicePid"`
}

// runLaunch 模拟一次 App 启动：先争窗口管理者，成功后经 Bridge 健康检查，再报告连到的服务进程。
func runLaunch(mode string) int {
	var report launchReport
	_, lookErr := exec.LookPath("node")
	report.NodeOnPath = lookErr == nil
	rt := serviceRuntime{home: os.Getenv(helperHomeEnv), node: os.Getenv(helperNodeEnv), entry: os.Getenv(helperEntryEnv)}
	shell, err := openShell(rt)
	if err == nil {
		report.Manager = true
		report.RequestID = newRequestID()
		reply, callErr := shell.bridge.Call(healthRequest(report.RequestID))
		report.Reply = string(reply)
		if callErr != nil {
			report.Error = callErr.Error()
		}
		if shell.bridge.session != nil {
			report.ServicePID = peerPID(shell.bridge.session.conn)
		}
	} else {
		report.Error = err.Error()
	}
	line, _ := json.Marshal(report)
	fmt.Println(string(line))
	if report.Manager && mode == holdMode {
		_, _ = io.Copy(io.Discard, os.Stdin) // 父进程关闭 stdin 即模拟关闭窗口、退出 App
	}
	runtime.KeepAlive(shell) // 与 main 一样让窗口管理锁存活到“App”退出
	return 0
}

type launch struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	reports chan launchReport
	done    chan error
	exited  bool
}

func startLaunch(t *testing.T, rt serviceRuntime, mode string) *launch {
	t.Helper()
	cmd := exec.Command(os.Args[0])
	cmd.Env = []string{
		helperModeEnv + "=" + mode,
		helperHomeEnv + "=" + rt.home,
		helperNodeEnv + "=" + rt.node,
		helperEntryEnv + "=" + rt.entry,
		"PATH=" + noNodePath,
	}
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	l := &launch{cmd: cmd, stdin: stdin, reports: make(chan launchReport, 1), done: make(chan error, 1)}
	go func() {
		scanner := bufio.NewScanner(stdout)
		if scanner.Scan() {
			var report launchReport
			if json.Unmarshal(scanner.Bytes(), &report) == nil {
				l.reports <- report
			}
		}
		close(l.reports)
		_, _ = io.Copy(io.Discard, stdout)
		l.done <- cmd.Wait()
	}()
	t.Cleanup(func() { l.exit(t) })
	return l
}

func (l *launch) report(t *testing.T) launchReport {
	t.Helper()
	select {
	case report, ok := <-l.reports:
		if !ok {
			t.Fatal("模拟启动没有输出报告")
		}
		return report
	case <-time.After(reportTimeout):
		t.Fatal("等待模拟启动报告超时")
	}
	return launchReport{}
}

// exit 关闭 stdin 让模拟的 App 退出，并等待进程结束。
func (l *launch) exit(t *testing.T) {
	t.Helper()
	if l.exited {
		return
	}
	l.exited = true
	_ = l.stdin.Close()
	select {
	case err := <-l.done:
		if err != nil {
			t.Errorf("模拟启动的进程异常退出：%v", err)
		}
	case <-time.After(reportTimeout):
		_ = l.cmd.Process.Kill()
		t.Errorf("模拟启动的进程没有按时退出")
	}
}

func newRequestID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func healthRequest(id string) []byte {
	return []byte(`{"version":1,"requestId":"` + id + `","action":"health","params":{}}`)
}

func assertHealthReply(t *testing.T, id string, reply []byte) {
	t.Helper()
	var fields map[string]any
	if err := json.Unmarshal(reply, &fields); err != nil {
		t.Fatalf("服务应答不是 JSON：%q", reply)
	}
	want := map[string]any{"version": float64(1), "requestId": id, "ok": true}
	if !reflect.DeepEqual(fields, want) {
		t.Fatalf("服务应答不符合协议：%s", reply)
	}
}

func assertHealthy(t *testing.T, report launchReport) {
	t.Helper()
	if report.Error != "" {
		t.Fatalf("握手或健康检查失败：%s", report.Error)
	}
	assertHealthReply(t, report.RequestID, []byte(report.Reply))
	if report.ServicePID <= 0 {
		t.Fatalf("没有取到服务进程号：%+v", report)
	}
}

// peerPID 读取 Unix socket 对端进程号，证明窗口连到的是哪个服务进程。
func peerPID(conn net.Conn) int {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return 0
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return 0
	}
	pid := 0
	_ = raw.Control(func(fd uintptr) {
		pid, _ = syscall.GetsockoptInt(int(fd), solLocal, localPeerPID)
	})
	return pid
}

// servicesFor 只列出命令行属于本测试私有目录的服务进程（进程号 → 父进程号），核对与清理都不碰其他进程。
func servicesFor(t *testing.T, rt serviceRuntime) map[int]int {
	t.Helper()
	out, err := exec.Command("/bin/ps", "-axww", "-o", "pid=,ppid=,command=").Output()
	if err != nil {
		t.Fatalf("读取进程列表失败：%v", err)
	}
	marker := " " + rt.entry + " " + rt.home + " "
	found := map[int]int{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 || !strings.Contains(line, marker) {
			continue
		}
		pid, pidErr := strconv.Atoi(fields[0])
		ppid, ppidErr := strconv.Atoi(fields[1])
		if pidErr == nil && ppidErr == nil {
			found[pid] = ppid
		}
	}
	return found
}

func stopServices(t *testing.T, rt serviceRuntime) {
	t.Helper()
	for pid := range servicesFor(t, rt) {
		_ = syscall.Kill(pid, syscall.SIGTERM)
	}
	deadline := time.Now().Add(reportTimeout)
	for len(servicesFor(t, rt)) > 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	for pid := range servicesFor(t, rt) {
		_ = syscall.Kill(pid, syscall.SIGKILL)
		t.Errorf("服务 %d 没有响应 SIGTERM", pid)
	}
}

// privateTestHome 建 0700 的短路径测试私有目录（兼顾 macOS Unix socket 103 字节上限）；
// 优先落在系统 TMPDIR 内，结束时仅自行清理测试新建目录，绝不写入用户真实 ~/.Trash。
func privateTestHome(t *testing.T) string {
	t.Helper()
	base := os.TempDir()
	if len(filepath.Join(base, "bt-d-000000", "workbench.sock")) > 95 {
		base = "/tmp"
	}
	dir, err := os.MkdirTemp(base, "bt-d-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(dir); err != nil {
			t.Errorf("清理测试临时目录失败：%v", err)
		}
	})
	return dir
}

type runtimeLock struct {
	BundleID string `json:"bundleId"`
	Protocol struct {
		IPCVersion   int      `json:"ipcVersion"`
		Socket       string   `json:"socket"`
		Credential   string   `json:"credential"`
		BootstrapFD  int      `json:"bootstrapFd"`
		Actions      []string `json:"actions"`
		BridgeMethod string   `json:"bridgeMethod"`
	} `json:"protocol"`
	Node struct {
		Source     string `json:"source"`
		SHA256     string `json:"sha256"`
		BundlePath string `json:"bundlePath"`
	} `json:"node"`
	Service struct {
		BundlePath string `json:"bundlePath"`
	} `json:"service"`
}

func readRuntimeLock(t *testing.T) runtimeLock {
	t.Helper()
	data, err := os.ReadFile("runtime.lock.json")
	if err != nil {
		t.Fatalf("读取版本锁失败：%v", err)
	}
	var lock runtimeLock
	if err := json.Unmarshal(data, &lock); err != nil {
		t.Fatalf("版本锁格式错误：%v", err)
	}
	return lock
}

func fileSHA256(t *testing.T, path string) string {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// detachedRuntime 取被测运行时：Vitest 给出 App 主程序时按包内固定布局推导，否则用版本锁中的 Node 与 pnpm build 产出的服务入口。
func detachedRuntime(t *testing.T) serviceRuntime {
	t.Helper()
	lock := readRuntimeLock(t)
	var rt serviceRuntime
	if executable := os.Getenv(testExecutableEnv); executable != "" {
		rt = bundleRuntime(executable, "")
	} else {
		entry, err := filepath.Abs(filepath.Join("..", "dist", "workbench", "service.js"))
		if err != nil {
			t.Fatal(err)
		}
		rt = serviceRuntime{node: lock.Node.Source, entry: entry}
	}
	for _, path := range []string{rt.node, rt.entry} {
		if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() {
			t.Fatalf("缺少被测运行时文件 %s（开发布局需先运行 pnpm build）：%v", path, err)
		}
	}
	if got := fileSHA256(t, rt.node); got != lock.Node.SHA256 {
		t.Fatalf("Node 散列 %s 与版本锁 %s 不一致", got, lock.Node.SHA256)
	}
	return rt
}

func TestDetached(t *testing.T) {
	rt := detachedRuntime(t)
	rt.home = privateTestHome(t)
	t.Cleanup(func() { stopServices(t, rt) }) // 晚注册先执行：先停本测试的服务，再移走目录
	var reports []launchReport
	service := 0

	t.Run("两次启动只有一个窗口管理者", func(t *testing.T) {
		first, second := startLaunch(t, rt, holdMode), startLaunch(t, rt, holdMode)
		launched := []launchReport{first.report(t), second.report(t)}
		reports = append(reports, launched...)
		var winner, loser launchReport
		managers := 0
		for _, report := range launched {
			if report.Manager {
				managers++
				winner = report
			} else {
				loser = report
			}
		}
		if managers != 1 {
			t.Fatalf("同一私有目录应只有一个窗口管理者，实际 %d：%+v", managers, launched)
		}
		if loser.Error != errManagerRunning.Error() || loser.ServicePID != 0 {
			t.Fatalf("第二次启动应让出窗口管理且不连服务：%+v", loser)
		}
		assertHealthy(t, winner)
		service = winner.ServicePID
		if got := servicesFor(t, rt); len(got) != 1 || got[service] == 0 {
			t.Fatalf("应只有窗口管理者启动的服务 %d，实际 %v", service, got)
		}
		first.exit(t)
		second.exit(t)
	})

	t.Run("窗口关闭后服务存续且重开复用同一服务", func(t *testing.T) {
		if service == 0 {
			t.Fatal("前一步没有建立服务")
		}
		if got := servicesFor(t, rt); len(got) != 1 || got[service] != 1 {
			t.Fatalf("窗口退出后服务 %d 应由系统接管继续运行，实际 %v", service, got)
		}
		reopened := startLaunch(t, rt, onceMode)
		report := reopened.report(t)
		reopened.exit(t)
		reports = append(reports, report)
		if !report.Manager {
			t.Fatalf("前一个窗口退出后重开应成为窗口管理者：%+v", report)
		}
		assertHealthy(t, report)
		if report.ServicePID != service {
			t.Fatalf("重开窗口应复用服务 %d，实际连到 %d", service, report.ServicePID)
		}
		if got := servicesFor(t, rt); len(got) != 1 || got[service] == 0 {
			t.Fatalf("重开后不应再启动服务：%v", got)
		}
	})

	t.Run("系统PATH中没有Node仍能握手", func(t *testing.T) {
		if len(reports) != 3 {
			t.Fatalf("前两步应留下三次启动报告，实际 %d", len(reports))
		}
		for _, report := range reports {
			if report.NodeOnPath {
				t.Fatalf("模拟启动的 PATH 不应含 node：%+v", report)
			}
		}
		t.Setenv("PATH", noNodePath)
		if _, err := exec.LookPath("node"); err == nil {
			t.Fatal("测试进程的 PATH 仍能找到 node")
		}
		bridge := &Bridge{runtime: rt}
		for round := 0; round < 2; round++ {
			id := newRequestID()
			reply, err := bridge.Call(healthRequest(id))
			if err != nil {
				t.Fatalf("第 %d 次握手失败：%v", round+1, err)
			}
			assertHealthReply(t, id, reply)
			if got := peerPID(bridge.session.conn); got != service {
				t.Fatalf("第 %d 次应连到服务 %d，实际 %d", round+1, service, got)
			}
			if err := bridge.ServiceShutdown(); err != nil || bridge.session != nil {
				t.Fatalf("关闭窗口只应断开本连接：%v", err)
			}
		}
		if got := servicesFor(t, rt); len(got) != 1 || got[service] == 0 {
			t.Fatalf("断开窗口连接后服务应继续运行：%v", got)
		}
	})

	t.Run("残留地址不删除也不另起服务", func(t *testing.T) {
		stale := rt
		stale.home = privateTestHome(t)
		socket := filepath.Join(stale.home, socketName)
		listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
		if err != nil {
			t.Fatal(err)
		}
		listener.SetUnlinkOnClose(false)
		_ = listener.Close()
		key := make([]byte, keyBytes)
		_, _ = rand.Read(key)
		if err := os.Chmod(socket, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(stale.home, keyName), key, 0o600); err != nil {
			t.Fatal(err)
		}
		bridge := &Bridge{runtime: stale}
		if _, err := bridge.Call(healthRequest(newRequestID())); !errors.Is(err, errServiceUnavailable) {
			t.Fatalf("残留地址应报告服务不可用，实际 %v", err)
		}
		if info, err := os.Lstat(socket); err != nil || info.Mode()&fs.ModeSocket == 0 {
			t.Fatalf("不应删除或替换无归属证据的残留地址：%v", err)
		}
		if got := servicesFor(t, stale); len(got) != 0 {
			t.Fatalf("残留地址存在时不应另起服务：%v", got)
		}
	})
}

func TestWindowBoundary(t *testing.T) {
	t.Run("Bridge只接受固定的健康请求", func(t *testing.T) {
		home := filepath.Join("/tmp", "bt-never-"+newRequestID()[:8])
		bridge := &Bridge{runtime: serviceRuntime{home: home, node: "/nonexistent/node", entry: "/nonexistent/service.js"}}
		id := newRequestID()
		envelope := `"version":1,"requestId":"` + id + `"`
		rejected := []string{
			``,
			`null`,
			`[]`,
			`"health"`,
			`{}`,
			`{` + envelope + `,"action":"subscribe","params":{}}`,
			`{` + envelope + `,"action":"exec","params":{"command":"rm -rf ~"}}`,
			`{"version":2,"requestId":"` + id + `","action":"health","params":{}}`,
			`{"version":"1","requestId":"` + id + `","action":"health","params":{}}`,
			`{"version":1,"requestId":"not-a-uuid","action":"health","params":{}}`,
			`{` + envelope + `,"action":"health","params":{"path":"/etc/passwd"}}`,
			`{` + envelope + `,"action":"health","params":{},"peer":"admin"}`,
			`{"Version":1,"requestId":"` + id + `","action":"health","params":{}}`,
			`{` + envelope + `,"action":"health"}`,
			`{` + envelope + `,"action":"health","params":null}`,
			`{` + envelope + `,"action":"health","params":{}} {"action":"exec"}`,
			`{` + envelope + `,"action":"health","params":{},"pad":"` + strings.Repeat("a", 5000) + `"}`,
		}
		for _, raw := range rejected {
			reply, err := bridge.Call([]byte(raw))
			if !errors.Is(err, errBridgeRejected) || reply != nil {
				t.Errorf("应拒绝 %.80q，实际 reply=%q err=%v", raw, reply, err)
			}
		}
		if bridge.session != nil {
			t.Fatal("被拒请求不应连接服务")
		}
		if _, err := os.Stat(home); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("被拒请求不应创建私有目录：%v", err)
		}
	})

	t.Run("窗口只取固定清单资源且只能调用BridgeCall", func(t *testing.T) {
		var reached []string
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			reached = append(reached, r.Method+" "+r.URL.RequestURI()+" "+string(body))
			w.WriteHeader(http.StatusNoContent)
		})
		handler := restrictWindow(next)
		serve := func(method, target, body string, header map[string]string) int {
			req := httptest.NewRequest(method, target, strings.NewReader(body))
			for name, value := range header {
				req.Header.Set(name, value)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			return rec.Code
		}
		call := `{"object":0,"method":0,"args":{"call-id":"c1","methodName":"main.Bridge.Call","args":["e30="]}}`
		var allowed []string
		for _, path := range []string{"/", "/index.html", "/app.js", "/app.css", "/wails/runtime.js"} {
			if code := serve(http.MethodGet, path, "", nil); code != http.StatusNoContent {
				t.Errorf("固定清单资源 %s 应放行，实际 %d", path, code)
			}
			allowed = append(allowed, "GET "+path+" ")
		}
		if code := serve(http.MethodHead, "/app.js", "", nil); code != http.StatusNoContent {
			t.Errorf("固定清单资源的 HEAD 应放行，实际 %d", code)
		}
		allowed = append(allowed, "HEAD /app.js ")
		if code := serve(http.MethodPost, "/wails/runtime", call, nil); code != http.StatusNoContent {
			t.Errorf("Bridge.Call 应放行，实际 %d", code)
		}
		allowed = append(allowed, "POST /wails/runtime "+call)
		blocked := []struct {
			method, target, body string
			header               map[string]string
		}{
			{http.MethodGet, "/wails/custom.js", "", nil},
			{http.MethodGet, "/wails/transport.js", "", nil},
			{http.MethodGet, "/wails/stream/poll", "", nil},
			{http.MethodGet, "/wails/event-payload/1", "", nil},
			{http.MethodGet, "/Info.plist", "", nil},
			{http.MethodGet, "/../Resources/NOTICE.md", "", nil},
			{http.MethodPost, "/app.js", "", nil},
			{http.MethodGet, "/wails/runtime", "", nil},
			{http.MethodPost, "/wails/runtime", `{"object":9,"method":0,"args":{"url":"https://example.com"}}`, nil},
			{http.MethodPost, "/wails/runtime", `{"object":1,"method":1,"args":{"text":"x"}}`, nil},
			{http.MethodPost, "/wails/runtime", `{"object":5,"method":0,"args":{}}`, nil},
			{http.MethodPost, "/wails/runtime", `{"object":10,"method":0,"args":{"call-id":"c1"}}`, nil},
			{http.MethodPost, "/wails/runtime", `{"object":0,"method":0,"args":{"call-id":"c2","methodID":123}}`, nil},
			{http.MethodPost, "/wails/runtime", `{"object":0,"method":0,"args":{"call-id":"c3","methodName":"main.Bridge.ServiceShutdown"}}`, nil},
			{http.MethodPost, "/wails/runtime?object=9&method=0", "", nil},
			{http.MethodPost, "/wails/runtime?object=0&method=0", call, nil},
			{http.MethodPost, "/wails/runtime", call, map[string]string{"x-wails-chunk-id": "c1"}},
			{http.MethodPost, "/wails/runtime", `{"object":0,"method":0,"args":{"call-id":"c4","methodName":"main.Bridge.Call","args":["` + strings.Repeat("A", 9000) + `"]}}`, nil},
		}
		for _, item := range blocked {
			code := serve(item.method, item.target, item.body, item.header)
			if code != http.StatusNotFound && code != http.StatusForbidden {
				t.Errorf("%s %.60s 应拦截，实际 %d", item.method, item.target, code)
			}
		}
		if !reflect.DeepEqual(reached, allowed) {
			t.Fatalf("放行到 Wails 的请求应只有固定清单与 Bridge.Call：\n实际 %q\n期望 %q", reached, allowed)
		}
	})

	t.Run("窗口资源内嵌且与固定清单一致", func(t *testing.T) {
		var files []string
		err := fs.WalkDir(windowFiles, "ui", func(path string, entry fs.DirEntry, err error) error {
			if err == nil && !entry.IsDir() {
				files = append(files, "/"+strings.TrimPrefix(path, "ui/"))
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		var listed []string
		for path := range windowAssets {
			if path != "/" && !strings.HasPrefix(path, "/wails/") {
				listed = append(listed, path)
			}
		}
		sort.Strings(files)
		sort.Strings(listed)
		if !reflect.DeepEqual(files, listed) || len(files) == 0 {
			t.Fatalf("内嵌资源 %v 应与固定清单 %v 一致", files, listed)
		}
	})

	t.Run("启动前关闭Wails更新器辅助模式与开发服务器入口", func(t *testing.T) {
		names := []string{
			"WAILS_UPDATER_HELPER", "WAILS_UPDATER_HELPER_TARGET", "WAILS_UPDATER_HELPER_NEW",
			"WAILS_UPDATER_HELPER_PID", "WAILS_UPDATER_HELPER_LOG", "WAILS_UPDATER_HELPER_READY",
			"FRONTEND_DEVSERVER_URL",
		}
		for _, name := range names {
			t.Setenv(name, "1")
		}
		t.Setenv("BATON_UNRELATED", "kept")
		scrubLaunchEnvironment()
		for _, name := range names {
			if _, ok := os.LookupEnv(name); ok {
				t.Errorf("启动前应清除 %s", name)
			}
		}
		if os.Getenv("BATON_UNRELATED") != "kept" {
			t.Fatal("不应清除无关环境变量")
		}
	})

	t.Run("协议常量与包内布局符合版本锁", func(t *testing.T) {
		lock := readRuntimeLock(t)
		got := []any{lock.BundleID, lock.Protocol.IPCVersion, lock.Protocol.Socket, lock.Protocol.Credential,
			lock.Protocol.BootstrapFD, lock.Protocol.Actions, lock.Protocol.BridgeMethod}
		want := []any{bundleID, ipcVersion, socketName, keyName, bootstrapFD, allowedActions, bridgeMethod}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("版本锁 %v 与代码常量 %v 不一致", got, want)
		}
		rt := bundleRuntime("/Applications/Baton.app/Contents/MacOS/Baton", "/h")
		contents := "/Applications/Baton.app/Contents/"
		if rt.node != contents+lock.Node.BundlePath || rt.entry != contents+lock.Service.BundlePath || rt.home != "/h" {
			t.Fatalf("包内运行时位置 %+v 与版本锁不一致", rt)
		}
	})
}

func startMockActionServer(t *testing.T, handler func(req map[string]any) map[string]any) serviceRuntime {
	t.Helper()
	home := privateTestHome(t)
	key := make([]byte, keyBytes)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, keyName), key, privateFileMode); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(home, socketName)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(socket, privateFileMode); err != nil {
		_ = listener.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				challenge := strings.Repeat("a", 64)
				_, _ = c.Write([]byte(`{"version":1,"challenge":"` + challenge + `"}` + "\n"))
				reader := bufio.NewReader(c)
				if _, err := reader.ReadSlice('\n'); err != nil {
					return
				}
				_, _ = c.Write([]byte(`{"version":1,"ok":true}` + "\n"))
				for {
					line, err := reader.ReadSlice('\n')
					if err != nil {
						return
					}
					var req map[string]any
					if json.Unmarshal(line, &req) != nil {
						return
					}
					resp := handler(req)
					encoded, err := json.Marshal(resp)
					if err != nil {
						return
					}
					_, _ = c.Write(append(encoded, '\n'))
				}
			}(conn)
		}
	}()
	return serviceRuntime{home: home, node: "/nonexistent/node", entry: "/nonexistent/service.js"}
}

func TestActionScope(t *testing.T) {
	t.Run("只放行白名单受控桌面动作并拒绝流程执行自由命令与跨项目越权字段", func(t *testing.T) {
		var seen []map[string]any
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			seen = append(seen, req)
			params, _ := req["params"].(map[string]any)
			action, _ := req["action"].(string)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			var data map[string]any
			switch action {
			case actionWorkbenchState:
				data = map[string]any{
					"mode": params["mode"], "project": proj, "projects": []any{}, "configured": false,
					"workflow":  map[string]any{"state": "not-integrated", "actionable": false, "reasonCode": "workflow-not-connected"},
					"readiness": map[string]any{"state": "unverified", "graph": "unverified", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
					"templates": []any{}, "inventory": map[string]any{"state": "disconnected", "guidance": "install-or-open-magpie"},
					"serena": map[string]any{"managedBy": "independent", "state": "unverified"}, "board": []any{},
				}
			case actionProjectCheck:
				data = map[string]any{
					"project":   proj,
					"readiness": map[string]any{"state": "checked", "graph": "queryable", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
				}
			case actionPrepareGraph:
				data = map[string]any{"project": proj, "graph": "queryable"}
			case actionTeamPreview:
				data = map[string]any{
					"project": proj, "previewFingerprint": strings.Repeat("c", 64), "source": params["sourceKind"],
					"team":    map[string]any{"id": params["templateId"], "version": "1.0.0", "roles": []any{}},
					"changes": []any{}, "actualModel": "unconfirmed", "blocked": false,
				}
			case actionTeamApply:
				data = map[string]any{
					"project": proj,
					"team":    map[string]any{"id": params["templateId"], "version": "1.0.0", "actualModel": "unconfirmed", "roles": []any{}},
				}
			case actionResourceApply:
				data = map[string]any{
					"project": proj, "resultState": "verified",
					"inventory": map[string]any{"state": "connected", "revision": 3, "resources": []any{}},
				}
			case actionReviewStart:
				data = map[string]any{
					"project": proj,
					"run": map[string]any{
						"runId": "run-1", "projectId": params["projectId"], "rootBindingId": params["rootBindingId"],
						"teamId": params["templateId"], "teamVersion": "1.0.0", "backend": params["backend"],
						"isolated": true, "tasks": []any{},
					},
					"board": []any{},
				}
			case actionBoardFocus:
				data = map[string]any{
					"project":    proj,
					"ref":        map[string]any{"projectId": params["projectId"], "runId": params["runId"], "taskId": params["taskId"], "attemptId": params["attemptId"]},
					"ownerEpoch": params["ownerEpoch"],
					"jumpRef":    params["jumpRef"],
					"focusState": "focused-isolated",
				}
			}
			return map[string]any{"version": 1, "requestId": req["requestId"], "ok": true, "data": data}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		fp := strings.Repeat("b", 64)
		allowedReqs := []string{
			`{"version":1,"requestId":"` + newRequestID() + `","action":"workbench.state","params":{"projectId":"proj-1","rootBindingId":"root-1","mode":"real"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"project.check","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"project.prepare-graph","params":{"projectId":"proj-1","rootBindingId":"root-1","previewFingerprint":"` + fp + `"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"team.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","sourceKind":"package","templateId":"tpl-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"team.apply","params":{"projectId":"proj-1","rootBindingId":"root-1","sourceKind":"local","templateId":"tpl-1","previewFingerprint":"` + fp + `"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"resource.apply","params":{"projectId":"proj-1","rootBindingId":"root-1","resourceKind":"mcp","resourceId":"github","agent":"claude","operation":"distribute","revision":2}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"review.start","params":{"projectId":"proj-1","rootBindingId":"root-1","templateId":"tpl-1","backend":"local"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"board.focus","params":{"projectId":"proj-1","rootBindingId":"root-1","runId":"run-1","taskId":"task-1","attemptId":"att-1","ownerEpoch":1,"jumpRef":"jump-1"}}`,
		}
		for _, raw := range allowedReqs {
			reply, err := bridge.Call([]byte(raw))
			if err != nil {
				t.Fatalf("合法受控动作被误拒 %s: %v", raw, err)
			}
			var decoded map[string]any
			if err := json.Unmarshal(reply, &decoded); err != nil || decoded["ok"] != true {
				t.Fatalf("合法动作应答格式错误：%s (%v)", reply, err)
			}
		}
		if len(seen) != len(allowedReqs) {
			t.Fatalf("期望服务端收到 %d 次白名单请求，实际 %d", len(allowedReqs), len(seen))
		}

		rejected := []string{
			// 流程执行入口未接入，Bridge 层必须直接拒绝
			`{"version":1,"requestId":"` + newRequestID() + `","action":"flow.start","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"stage.run","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`,
			// 自由命令、路径、正文、凭据或多余字段
			`{"version":1,"requestId":"` + newRequestID() + `","action":"project.check","params":{"projectId":"proj-1","rootBindingId":"root-1","path":"/Users/secret"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"review.start","params":{"projectId":"proj-1","rootBindingId":"root-1","templateId":"tpl-1","backend":"local","prompt":"secret"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"team.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","sourceKind":"shell"}}`,
			// 缺失当前项目绑定或路径穿越字符
			`{"version":1,"requestId":"` + newRequestID() + `","action":"project.check","params":{"projectId":"../other","rootBindingId":"root-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"project.check","params":{"projectId":"proj-1"}}`,
			// 非法指纹、Serena 混入公共资源、无效 ownerEpoch、非法执行方
			`{"version":1,"requestId":"` + newRequestID() + `","action":"team.apply","params":{"projectId":"proj-1","rootBindingId":"root-1","sourceKind":"package","templateId":"tpl-1","previewFingerprint":"not-hex"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"resource.apply","params":{"projectId":"proj-1","rootBindingId":"root-1","resourceKind":"mcp","resourceId":"serena","agent":"claude","operation":"distribute","revision":1}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"board.focus","params":{"projectId":"proj-1","rootBindingId":"root-1","runId":"run-1","taskId":"task-1","attemptId":"att-1","ownerEpoch":0,"jumpRef":"jump-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"review.start","params":{"projectId":"proj-1","rootBindingId":"root-1","templateId":"tpl-1","backend":"shell"}}`,
		}
		before := len(seen)
		for _, raw := range rejected {
			reply, err := bridge.Call([]byte(raw))
			if !errors.Is(err, errBridgeRejected) || reply != nil {
				t.Errorf("越权或非法动作应被 Bridge 拒绝 %.100q，实际 reply=%q err=%v", raw, reply, err)
			}
		}
		if len(seen) != before {
			t.Fatalf("被拒请求不应到达服务端，多收到 %d 条", len(seen)-before)
		}
	})

	t.Run("拦截跨项目响应错配请求号及非白名单错误原因码", func(t *testing.T) {
		mode := "cross-project"
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			switch mode {
			case "cross-project":
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": true,
					"data": map[string]any{"project": map[string]any{"projectId": "proj-other", "rootBindingId": "root-other"}},
				}
			case "mismatch-id":
				return map[string]any{
					"version": 1, "requestId": newRequestID(), "ok": true,
					"data": map[string]any{"project": map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"}},
				}
			case "unsafe-code":
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": false,
					"code": "ENOENT /Users/secret/private.key",
				}
			default:
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": false,
					"code": "session-not-found",
				}
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		req := func() []byte {
			return []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"project.check","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`)
		}
		for _, badMode := range []string{"cross-project", "mismatch-id", "unsafe-code"} {
			mode = badMode
			if reply, err := bridge.Call(req()); !errors.Is(err, errServiceUnavailable) || reply != nil {
				t.Fatalf("模式 %s 应被拦截为服务不可用，实际 reply=%q err=%v", badMode, reply, err)
			}
		}
		mode = "safe-code"
		id := newRequestID()
		reply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + id + `","action":"project.check","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`))
		if err != nil {
			t.Fatalf("受控安全原因码应正常转发，实际 err=%v", err)
		}
		var decoded map[string]any
		if err := json.Unmarshal(reply, &decoded); err != nil || decoded["ok"] != false || decoded["code"] != "session-not-found" || decoded["requestId"] != id {
			t.Fatalf("受控业务拒绝应答不符：%s", reply)
		}
	})

	t.Run("新增静态模块须显式白名单放行且禁止通配越界", func(t *testing.T) {
		handler := restrictWindow(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		}))
		for _, path := range []string{"/onboarding.js", "/team.js", "/flow.js", "/board.js", "/resources.js", "/commands.js"} {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			if rec.Code != http.StatusNoContent {
				t.Errorf("显式静态模块 %s 应放行，实际 %d", path, rec.Code)
			}
		}
		for _, bad := range []string{"/unknown.js", "/ui/app.js", "/*.js", "/desktop/bridge.go", "/../bridge.go"} {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, bad, nil))
			if rec.Code != http.StatusNotFound {
				t.Errorf("非清单路径 %s 应返回 404，实际 %d", bad, rec.Code)
			}
		}
	})

	t.Run("GoBridge直连真实独立Node服务验证默认受控状态与安全拒绝", func(t *testing.T) {
		rt := detachedRuntime(t)
		rt.home = privateTestHome(t)
		t.Cleanup(func() { stopServices(t, rt) })
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		stateID := newRequestID()
		stateReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + stateID + `","action":"workbench.state","params":{"projectId":"proj-live","rootBindingId":"root-live","mode":"real"}}`))
		if err != nil {
			t.Fatalf("直连真实服务查询默认状态失败：%v", err)
		}
		var stateDecoded struct {
			Version   int    `json:"version"`
			RequestID string `json:"requestId"`
			OK        bool   `json:"ok"`
			Data      struct {
				Configured bool `json:"configured"`
				Workflow   struct {
					State      string `json:"state"`
					Actionable bool   `json:"actionable"`
					ReasonCode string `json:"reasonCode"`
				} `json:"workflow"`
			} `json:"data"`
		}
		if err := json.Unmarshal(stateReply, &stateDecoded); err != nil || !stateDecoded.OK || stateDecoded.RequestID != stateID {
			t.Fatalf("真实服务默认状态应答格式不符：%s (%v)", stateReply, err)
		}
		if stateDecoded.Data.Configured || stateDecoded.Data.Workflow.State != "not-integrated" || stateDecoded.Data.Workflow.Actionable {
			t.Fatalf("真实服务连接后未配置时应为未就绪且流程不可执行：%+v", stateDecoded.Data)
		}

		checkID := newRequestID()
		checkReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + checkID + `","action":"project.check","params":{"projectId":"proj-live","rootBindingId":"root-live"}}`))
		if err != nil {
			t.Fatalf("真实服务未注入项目适配器时应返回受控原因码而非断连：%v", err)
		}
		var errDecoded map[string]any
		if err := json.Unmarshal(checkReply, &errDecoded); err != nil || errDecoded["ok"] != false || errDecoded["code"] != "action-unavailable" || errDecoded["requestId"] != checkID {
			t.Fatalf("未注入适配器应返回 action-unavailable：%s", checkReply)
		}
	})

	t.Run("工作区增删与Orca同步遵循窗口零路径边界、回落与响应校验", func(t *testing.T) {
		var lastReq map[string]any
		var leakPathInResp bool
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			lastReq = req
			id := req["requestId"]
			action, _ := req["action"].(string)
			loc := "~/work/demo-repo"
			if leakPathInResp {
				loc = "/Users/secret/work/demo-repo"
			}
			ws := map[string]any{
				"projectId":     "proj-0123456789abcdef",
				"rootBindingId": "ws-0123456789abcdef",
				"label":         "demo-repo",
				"location":      loc,
				"source":        "manual",
			}
			switch action {
			case actionWorkspaceAdd:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"outcome":   "added",
						"workspace": ws,
						"project":   map[string]any{"projectId": ws["projectId"], "rootBindingId": ws["rootBindingId"]},
						"projects":  []any{ws},
						"notice":    "已添加工作区并设为当前项目。",
					},
				}
			case actionWorkspaceRemove:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"outcome":  "removed",
						"project":  map[string]any{"projectId": unselectedProjectID, "rootBindingId": unselectedRootBindingID},
						"projects": []any{},
						"notice":   "已从 Baton 移除该工作区（未改动磁盘目录）。",
					},
				}
			case actionWorkspaceOrcaPreview:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"orcaState": "ready",
						"previewId": "orca-0123456789abcdef",
						"truncated": false,
						"candidates": []any{
							map[string]any{
								"candidateId": "c-abcdef012345",
								"label":       "Baton · feature/v1.0",
								"location":    loc,
								"status":      "new",
								"repoName":    "Baton",
								"branch":      "feature/v1.0",
							},
						},
						"notice": "已读取 Orca 本地工作区：可新增 1 项，已失效 0 项。",
					},
				}
			case actionWorkspaceOrcaImport:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"outcome":      "imported",
						"addedCount":   1,
						"removedCount": 0,
						"project":      map[string]any{"projectId": ws["projectId"], "rootBindingId": ws["rootBindingId"]},
						"projects":     []any{ws},
						"notice":       "已从 Orca 同步工作区：新增 1 项，移除 0 项。",
					},
				}
			case actionWorkbenchState:
				params, _ := req["params"].(map[string]any)
				respProj := map[string]any{"projectId": unselectedProjectID, "rootBindingId": unselectedRootBindingID}
				if params["projectId"] == unselectedProjectID {
					respProj = map[string]any{"projectId": ws["projectId"], "rootBindingId": ws["rootBindingId"]}
				}
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"mode":         "real",
						"project":      respProj,
						"projects":     []any{ws},
						"capabilities": []any{"health", "workbench.state", "workspace.add", "workspace.remove", "workspace.orca.preview", "workspace.orca.import"},
						"configured":   false,
						"workflow":     map[string]any{"state": "not-integrated", "actionable": false, "reasonCode": "workflow-not-connected"},
						"readiness":    map[string]any{"state": "unverified", "graph": "unverified", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
						"templates":    []any{},
						"inventory":    map[string]any{"state": "disconnected", "guidance": "install-or-open-magpie"},
						"serena":       map[string]any{"managedBy": "independent", "state": "unverified"},
						"board":        []any{},
					},
				}
			default:
				return map[string]any{"version": 1, "requestId": id, "ok": false, "code": "action-unavailable"}
			}
		})

		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		// 1. 窗口直接传 path 给 workspace.add 必须被 Bridge 拒绝
		badAdd := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.add","params":{"mode":"real","path":"/tmp/demo"}}`)
		if _, err := bridge.Call(badAdd); !errors.Is(err, errBridgeRejected) {
			t.Fatalf("窗口提交 path 应被拒绝为 errBridgeRejected，实际 %v", err)
		}

		// 2. 未注入 picker 时返回 action-unavailable
		noPickerReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.add","params":{"mode":"real"}}`))
		if err != nil {
			t.Fatalf("无 picker 应返回受控错误而非断连: %v", err)
		}
		var noPickerDecoded map[string]any
		if json.Unmarshal(noPickerReply, &noPickerDecoded) != nil || noPickerDecoded["code"] != "action-unavailable" {
			t.Fatalf("无 picker 应返回 action-unavailable: %s", noPickerReply)
		}

		// 3. 取消目录选择返回 outcome=cancelled 且不访问服务
		bridge.setWorkspacePicker(func() (string, bool, error) { return "", true, nil })
		cancelReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.add","params":{"mode":"real"}}`))
		if err != nil {
			t.Fatalf("取消选择失败: %v", err)
		}
		if !strings.Contains(string(cancelReply), `"outcome":"cancelled"`) || lastReq != nil {
			t.Fatalf("取消选择应直接返回 cancelled 且不发给服务: reply=%s lastReq=%+v", cancelReply, lastReq)
		}

		// 4. 选中目录由 Go 桥组装 path 发给服务，窗口拿到的响应无路径泄露
		pickedDir := filepath.Join(t.TempDir(), "demo-repo")
		bridge.setWorkspacePicker(func() (string, bool, error) { return pickedDir, false, nil })
		addReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.add","params":{"mode":"real"}}`))
		if err != nil || !strings.Contains(string(addReply), `"outcome":"added"`) {
			t.Fatalf("workspace.add 应成功: reply=%s err=%v", addReply, err)
		}
		if lastReq["params"].(map[string]any)["path"] != pickedDir {
			t.Fatalf("Go 桥应将选中的目录组装到发给服务的 path 字段: %+v", lastReq)
		}
		if strings.Contains(string(addReply), "/Users/") {
			t.Fatalf("响应不得泄露 /Users/ 路径: %s", addReply)
		}

		// 5. workbench.state 支持未选自动选中与缺失项目回落未选
		autoReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workbench.state","params":{"projectId":"proj-unselected","rootBindingId":"root-unselected","mode":"real"}}`))
		if err != nil || !strings.Contains(string(autoReply), `"proj-0123456789abcdef"`) || !strings.Contains(string(autoReply), `"capabilities"`) {
			t.Fatalf("未选请求应自动选中列表首项并带 capabilities: reply=%s err=%v", autoReply, err)
		}
		fallbackReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workbench.state","params":{"projectId":"proj-missing","rootBindingId":"ws-missing","mode":"real"}}`))
		if err != nil || !strings.Contains(string(fallbackReply), `"proj-unselected"`) {
			t.Fatalf("不在列表中的项目应回落未选状态: reply=%s err=%v", fallbackReply, err)
		}

		// 6. workspace.orca.preview / import / remove 均通过严格校验
		prevReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.orca.preview","params":{}}`))
		if err != nil || !strings.Contains(string(prevReply), `"orcaState":"ready"`) {
			t.Fatalf("workspace.orca.preview 失败: reply=%s err=%v", prevReply, err)
		}
		impReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.orca.import","params":{"previewId":"orca-0123456789abcdef","candidateIds":["c-abcdef012345"]}}`))
		if err != nil || !strings.Contains(string(impReply), `"outcome":"imported"`) {
			t.Fatalf("workspace.orca.import 失败: reply=%s err=%v", impReply, err)
		}
		remReply, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.remove","params":{"projectId":"proj-0123456789abcdef","rootBindingId":"ws-0123456789abcdef"}}`))
		if err != nil || !strings.Contains(string(remReply), `"outcome":"removed"`) {
			t.Fatalf("workspace.remove 失败: reply=%s err=%v", remReply, err)
		}

		// 7. 响应里若夹带 /Users/ 路径必须被 Go 桥拦截
		leakPathInResp = true
		if _, err := bridge.Call([]byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workspace.orca.preview","params":{}}`)); !errors.Is(err, errServiceUnavailable) {
			t.Fatalf("含 /Users/ 路径泄露的预览响应应被拦截，实际 %v", err)
		}
	})

	t.Run("拒绝缺少data或project的伪成功及动作引用错配与多余私密字段", func(t *testing.T) {
		scenario := "missing-data"
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			id := req["requestId"]
			switch scenario {
			case "missing-data":
				return map[string]any{"version": 1, "requestId": id, "ok": true}
			case "missing-project":
				return map[string]any{"version": 1, "requestId": id, "ok": true, "data": map[string]any{"graph": "queryable"}}
			case "focus-attempt-mismatch":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"ref":        map[string]any{"projectId": "proj-1", "runId": "run-1", "taskId": "task-1", "attemptId": "att-other"},
						"ownerEpoch": 1,
						"jumpRef":    "jump-1",
						"focusState": "focused-isolated",
					},
				}
			case "focus-epoch-mismatch":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"ref":        map[string]any{"projectId": "proj-1", "runId": "run-1", "taskId": "task-1", "attemptId": "att-1"},
						"ownerEpoch": 9,
						"jumpRef":    "jump-1",
						"focusState": "focused-isolated",
					},
				}
			case "focus-extra-secret":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"ref":        map[string]any{"projectId": "proj-1", "runId": "run-1", "taskId": "task-1", "attemptId": "att-1"},
						"ownerEpoch": 1,
						"jumpRef":    "jump-1",
						"focusState": "focused-isolated",
						"transcript": "SECRET_PROMPT_LEAK",
					},
				}
			case "focus-jumpref-mismatch":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"ref":        map[string]any{"projectId": "proj-1", "runId": "run-1", "taskId": "task-1", "attemptId": "att-1"},
						"ownerEpoch": 1,
						"jumpRef":    "jump-other",
						"focusState": "focused-isolated",
					},
				}
			case "nested-secret-in-project":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"mode":       "real",
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"projects":   []any{map[string]any{"projectId": "proj-1", "rootBindingId": "root-1", "label": "P1", "rootPath": "/Users/secret"}},
						"configured": false,
						"workflow":   map[string]any{"state": "not-integrated", "actionable": false, "reasonCode": "workflow-not-connected"},
						"readiness":  map[string]any{"state": "unverified", "graph": "unverified", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
						"templates":  []any{},
						"inventory":  map[string]any{"state": "disconnected", "guidance": "install-or-open-magpie"},
						"serena":     map[string]any{"managedBy": "independent", "state": "unverified"},
						"board":      []any{},
					},
				}
			case "state-demo-mode-leak":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"mode":       "demo",
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"projects":   []any{},
						"configured": false,
						"workflow":   map[string]any{"state": "not-integrated", "actionable": false, "reasonCode": "workflow-not-connected"},
						"readiness":  map[string]any{"state": "unverified", "graph": "unverified", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
						"templates":  []any{},
						"inventory":  map[string]any{"state": "disconnected", "guidance": "install-or-open-magpie"},
						"serena":     map[string]any{"managedBy": "independent", "state": "unverified"},
						"board":      []any{},
					},
				}
			case "workflow-spoof":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"mode":       "real",
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"projects":   []any{},
						"configured": true,
						"workflow":   map[string]any{"state": "ready", "actionable": true, "reasonCode": "ok"},
						"readiness":  map[string]any{"state": "checked", "graph": "queryable", "workflow": "unverified", "tools": []any{}, "blockers": []any{}},
						"templates":  []any{},
						"inventory":  map[string]any{"state": "disconnected", "guidance": "install-or-open-magpie"},
						"serena":     map[string]any{"managedBy": "independent", "state": "unverified"},
						"board":      []any{},
					},
				}
			default:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":    map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"},
						"ref":        map[string]any{"projectId": "proj-1", "runId": "run-1", "taskId": "task-1", "attemptId": "att-1"},
						"ownerEpoch": 1,
						"jumpRef":    "jump-1",
						"focusState": "manual-entry-required",
					},
				}
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		focusReq := func() []byte {
			return []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"board.focus","params":{"projectId":"proj-1","rootBindingId":"root-1","runId":"run-1","taskId":"task-1","attemptId":"att-1","ownerEpoch":1,"jumpRef":"jump-1"}}`)
		}
		graphReq := func() []byte {
			return []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"project.prepare-graph","params":{"projectId":"proj-1","rootBindingId":"root-1","previewFingerprint":"` + strings.Repeat("b", 64) + `"}}`)
		}
		stateReq := func() []byte {
			return []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"workbench.state","params":{"projectId":"proj-1","rootBindingId":"root-1","mode":"real"}}`)
		}

		badCases := []struct {
			name string
			req  func() []byte
		}{
			{"missing-data", focusReq},
			{"missing-project", graphReq},
			{"focus-attempt-mismatch", focusReq},
			{"focus-epoch-mismatch", focusReq},
			{"focus-jumpref-mismatch", focusReq},
			{"focus-extra-secret", focusReq},
			{"nested-secret-in-project", stateReq},
			{"state-demo-mode-leak", stateReq},
			{"workflow-spoof", stateReq},
		}
		for _, tc := range badCases {
			scenario = tc.name
			if reply, err := bridge.Call(tc.req()); !errors.Is(err, errServiceUnavailable) || reply != nil {
				t.Errorf("异常回包 %s 应被拦截，实际 reply=%q err=%v", tc.name, reply, err)
			}
		}

		scenario = "valid-manual"
		reply, err := bridge.Call(focusReq())
		if err != nil {
			t.Fatalf("合法 manual-entry-required 回包应放行，实际 err=%v", err)
		}
		if !strings.Contains(string(reply), `"manual-entry-required"`) {
			t.Fatalf("合法回包应保留 focusState：%s", reply)
		}
	})
}

func TestPrivateSetupBridgeScope(t *testing.T) {
	t.Run("窗口请求拒绝未登记动作与携带密码口令字段", func(t *testing.T) {
		home := filepath.Join("/tmp", "bt-priv-rej-"+newRequestID()[:8])
		bridge := &Bridge{runtime: serviceRuntime{home: home, node: "/nonexistent/node", entry: "/nonexistent/service.js"}}
		fp := strings.Repeat("a", 64)
		rejected := []string{
			`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.push","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"knowledge.delete","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.connect","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"unlock-with-handle","keyHandleId":"h1","password":"secret-password"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.connect","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"unlock-with-handle","passphrase":"secret-passphrase"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.connect","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"connect-receive-only","repoKey":"https://user:pass@github.com/o/r"}}`,
			`{"version":1,"requestId":"` + newRequestID() + `","action":"devices.action","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"confirm-transfer","previewFingerprint":"` + fp + `","decision":"approve","token":"ghp_secret"}}`,
		}
		for _, raw := range rejected {
			reply, err := bridge.Call([]byte(raw))
			if !errors.Is(err, errBridgeRejected) || reply != nil {
				t.Errorf("非法窗口请求应被拦截 %.80q，实际 reply=%q err=%v", raw, reply, err)
			}
		}
	})

	t.Run("六类新动作白名单放行合法最小投影并拦截密码路径与伪权限泄露", func(t *testing.T) {
		scenario := "valid-state"
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			id, _ := req["requestId"].(string)
			proj := map[string]any{"projectId": "proj-1", "rootBindingId": "root-1"}
			switch scenario {
			case "valid-state":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":       proj,
						"isolatedDrill": true,
						"connected":     true,
						"repo": map[string]any{
							"repoKey":             "isolated/repo",
							"visibility":          "private",
							"mode":                "receive-only",
							"initialized":         true,
							"remoteHeadOid":       strings.Repeat("b", 40),
							"lastValidSnapshotId": "snap-1",
						},
						"keyHandle": map[string]any{
							"present":  true,
							"handleId": "handle-1",
							"unlocked": false,
							"storage":  "local-handle-only",
						},
						"knowledge": map[string]any{"sources": []any{}},
						"sync": map[string]any{
							"status":                     "staged-locked",
							"decrypted":                  false,
							"applied":                    false,
							"paused":                     false,
							"postRestoreRecheckRequired": false,
							"agentConfiguredBySync":      false,
							"serenaAdmissionMigrated":    false,
							"lastValidSnapshotId":        "snap-1",
							"interruptedSourceKeys":      []any{},
							"sources":                    []any{},
						},
						"devices": map[string]any{
							"ownerState":              "active",
							"remoteProofVerified":     false,
							"clientToggleIgnored":     true,
							"currentOwnerDeviceId":    "old-mac",
							"currentOwnerEpoch":       1,
							"thisDeviceId":            "new-mac",
							"thisDeviceRole":          "receiver-only",
							"lostOldDeviceDetected":   false,
							"transferInProgress":      false,
							"activeWriterCount":       1,
							"realPublishVerified":     false,
							"serenaAdmissionMigrated": false,
							"localAuthMigrated":       false,
						},
					},
				}
			case "leak-password-in-connect":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":             proj,
						"operation":           "unlock-with-handle",
						"mode":                "receive-only",
						"connected":           true,
						"decrypted":           true,
						"applied":             false,
						"realPublishVerified": false,
						"reasonCode":          "ok",
						"notice":              "ok",
						"password":            "LEAKED_PW",
					},
				}
			case "spoof-applied-while-locked":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":                    proj,
						"operation":                  "restore",
						"outcome":                    "applied",
						"decrypted":                  false,
						"applied":                    true,
						"postRestoreRecheckRequired": false,
						"agentConfiguredBySync":      false,
						"serenaAdmissionMigrated":    false,
						"reasonCode":                 "ok",
						"notice":                     "ok",
					},
				}
			case "spoof-real-publish-enabled":
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":                   proj,
						"operation":                 "preview-transfer",
						"ownerState":                "active",
						"remoteProofVerified":       true,
						"realPublishVerified":       true,
						"transferInProgress":        false,
						"lostOldDeviceHandled":      false,
						"localDiffCount":            0,
						"willAutoPublishLocalDiffs": false,
						"serenaAdmissionMigrated":   false,
						"localAuthMigrated":         false,
						"outcome":                   "previewed",
						"reasonCode":                "ok",
						"notice":                    "ok",
					},
				}
			default:
				return map[string]any{
					"version": 1, "requestId": id, "ok": true,
					"data": map[string]any{
						"project":             proj,
						"operation":           "connect-receive-only",
						"mode":                "receive-only",
						"connected":           true,
						"decrypted":           false,
						"applied":             false,
						"realPublishVerified": false,
						"reasonCode":          "connected-receive-only",
						"notice":              "已仅接收连接",
					},
				}
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		// 合法 sync.state 放行
		stateReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.state","params":{"projectId":"proj-1","rootBindingId":"root-1"}}`)
		reply, err := bridge.Call(stateReq)
		if err != nil || !strings.Contains(string(reply), `"local-handle-only"`) {
			t.Fatalf("合法 sync.state 应放行，实际 reply=%q err=%v", reply, err)
		}

		// 合法 sync.connect 放行
		scenario = "valid-connect"
		connectReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.connect","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"connect-receive-only","repoKey":"isolated/repo"}}`)
		if reply, err := bridge.Call(connectReq); err != nil || !strings.Contains(string(reply), `"receive-only"`) {
			t.Fatalf("合法 sync.connect 应放行，实际 reply=%q err=%v", reply, err)
		}

		// 服务端夹带密码字段拦截
		scenario = "leak-password-in-connect"
		unlockReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.connect","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"unlock-with-handle","keyHandleId":"handle-1"}}`)
		if reply, err := bridge.Call(unlockReq); !errors.Is(err, errServiceUnavailable) || reply != nil {
			t.Fatalf("含 password 泄露回包应拦截，实际 reply=%q err=%v", reply, err)
		}

		// 服务端未解密宣称已应用拦截
		scenario = "spoof-applied-while-locked"
		restoreReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"sync.action","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"restore"}}`)
		if reply, err := bridge.Call(restoreReq); !errors.Is(err, errServiceUnavailable) || reply != nil {
			t.Fatalf("未解密宣称已应用回包应拦截，实际 reply=%q err=%v", reply, err)
		}

		// 服务端伪造真实发布已验证拦截
		scenario = "spoof-real-publish-enabled"
		devReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"devices.action","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"preview-transfer","targetDeviceId":"new-mac"}}`)
		if reply, err := bridge.Call(devReq); !errors.Is(err, errServiceUnavailable) || reply != nil {
			t.Fatalf("伪造 realPublishVerified=true 回包应拦截，实际 reply=%q err=%v", reply, err)
		}
	})
}
