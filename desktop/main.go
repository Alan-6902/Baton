package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const (
	appName           = "Baton"
	bundleID          = "local.baton.workbench"
	mainWindowName    = "main"
	windowWidth       = 1080
	windowHeight      = 720
	windowMinWidth    = 760
	windowMinHeight   = 520
	bridgeMethod      = "main.Bridge.Call" // Wails 绑定全名：包路径.类型.方法
	runtimePath       = "/wails/runtime"
	runtimeCallObject = 0 // Wails 运行时对象编号：Call
	callBindingMethod = 0 // Call 对象下的绑定调用
	maxRuntimeBody    = 8 << 10
	chunkHeader       = "x-wails-chunk-id"
	updaterEnvPrefix  = "WAILS_UPDATER_HELPER"
	devServerEnv      = "FRONTEND_DEVSERVER_URL"
)

//go:embed ui/index.html ui/app.js ui/app.css ui/onboarding.js ui/team.js ui/flow.js ui/board.js ui/resources.js ui/serena.js ui/takeover.js ui/knowledge.js ui/sync.js ui/devices.js ui/appearance.js ui/commands.js ui/workspace-sidebar.js ui/icons/*.png
var windowFiles embed.FS

// windowAssets 是窗口能取的固定清单：内嵌页面资源与 Wails 运行时脚本，其余路径一律不存在。
var windowAssets = map[string]bool{
	"/workspace-sidebar.js": true,

	"/":                   true,
	"/index.html":         true,
	"/app.js":             true,
	"/app.css":            true,
	"/onboarding.js":      true,
	"/team.js":            true,
	"/flow.js":            true,
	"/board.js":           true,
	"/resources.js":       true,
	"/serena.js":          true,
	"/takeover.js":        true,
	"/knowledge.js":       true,
	"/sync.js":            true,
	"/devices.js":         true,
	"/appearance.js":      true,
	"/commands.js":        true,
	"/icons/pixel-01.png": true,
	"/icons/pixel-02.png": true,
	"/icons/pixel-03.png": true,
	"/icons/pixel-04.png": true,
	"/icons/pixel-05.png": true,
	"/icons/pixel-06.png": true,
	"/icons/pixel-07.png": true,
	"/icons/pixel-08.png": true,
	"/icons/pixel-09.png": true,
	"/icons/pixel-11.png": true,
	"/icons/pixel-12.png": true,
	"/icons/tech-01.png":  true,
	"/icons/tech-02.png":  true,
	"/icons/tech-03.png":  true,
	"/icons/tech-04.png":  true,
	"/icons/tech-05.png":  true,
	"/icons/tech-09.png":  true,
	"/icons/tech-10.png":  true,
	"/icons/tech-11.png":  true,
	"/icons/tech-12.png":  true,
	"/wails/runtime.js":   true,
}

// scrubLaunchEnvironment 关闭 Wails 内置更新器辅助模式与开发服务器入口：Baton 没有更新源，页面只来自包内资源。
func scrubLaunchEnvironment() {
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(name, updaterEnvPrefix) || name == devServerEnv {
			_ = os.Unsetenv(name)
		}
	}
}

// restrictWindow 只放行固定清单里的资源和对 Bridge.Call 的绑定调用；打开网址、剪贴板、对话框等其他运行时能力一律拒绝。
func restrictWindow(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == runtimePath {
			body, ok := bridgeCallBody(r)
			if !ok {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			r.ContentLength = int64(len(body))
			next.ServeHTTP(w, r)
			return
		}
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && windowAssets[r.URL.Path] {
			next.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
	})
}

// bridgeCallBody 只认按名称调用 Bridge.Call 的单块 POST 请求，不接受查询参数形式或分块上传。
func bridgeCallBody(r *http.Request) ([]byte, bool) {
	if r.Method != http.MethodPost || r.URL.RawQuery != "" || r.Header.Get(chunkHeader) != "" {
		return nil, false
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRuntimeBody+1))
	if err != nil || len(body) > maxRuntimeBody {
		return nil, false
	}
	var call struct {
		Object *int `json:"object"`
		Method *int `json:"method"`
		Args   *struct {
			MethodName string `json:"methodName"`
			MethodID   uint32 `json:"methodID"`
		} `json:"args"`
	}
	if json.Unmarshal(body, &call) != nil || call.Object == nil || *call.Object != runtimeCallObject ||
		call.Method == nil || *call.Method != callBindingMethod || call.Args == nil ||
		call.Args.MethodName != bridgeMethod || call.Args.MethodID != 0 {
		return nil, false
	}
	return body, true
}

// launchRuntime 由主程序位置推出包内运行时；私有目录固定在当前用户的 Application Support/<Bundle ID>。
func launchRuntime() (serviceRuntime, error) {
	executable, err := os.Executable()
	if err != nil {
		return serviceRuntime{}, errRuntimeMissing
	}
	if resolved, err := filepath.EvalSymlinks(executable); err == nil {
		executable = resolved
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return serviceRuntime{}, errUnsafeHome
	}
	return bundleRuntime(executable, filepath.Join(config, bundleID)), nil
}

// wrapWindowHandler 在保持 restrictWindow 既有白名单边界的前提下，额外放行只读同源应用图标预览端点。
func wrapWindowHandler(next http.Handler, icons *appIconManager) http.Handler {
	restricted := restrictWindow(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if serveAppIconAsset(icons, w, r) {
			return
		}
		restricted.ServeHTTP(w, r)
	})
}

// appMenu 只保留应用、文件、编辑和窗口菜单；不带默认菜单里的重载、开发者工具和指向外部网站的帮助项。
func appMenu(app *application.App) *application.Menu {
	menu := app.NewMenu()
	if runtime.GOOS == "darwin" {
		sub := menu.AddSubmenu(appName)
		sub.Add("关于 " + appName).OnClick(func(*application.Context) { showStandardAboutPanel() })
		sub.AddSeparator()
		sub.AddRole(application.Hide)
		sub.AddRole(application.HideOthers)
		sub.AddRole(application.UnHide)
		sub.AddSeparator()
		sub.AddRole(application.Quit)
	} else {
		menu.AddRole(application.AppMenu)
	}
	menu.AddRole(application.FileMenu)
	menu.AddRole(application.EditMenu)
	menu.AddRole(application.WindowMenu)
	return menu
}

// showWindow 复用已有主窗口；窗口关闭后再打开时新建，Bridge 与服务连接保持不变。
func showWindow(app *application.App) {
	if window, ok := app.Window.GetByName(mainWindowName); ok {
		window.Show()
		window.Focus()
		return
	}
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:                       mainWindowName,
		Title:                      appName,
		Width:                      windowWidth,
		Height:                     windowHeight,
		MinWidth:                   windowMinWidth,
		MinHeight:                  windowMinHeight,
		URL:                        "/",
		DefaultContextMenuDisabled: true,
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBarHiddenInset,
		},
	})
}

func main() {
	scrubLaunchEnvironment()
	rt, err := launchRuntime()
	if err != nil {
		log.Fatalf("baton: %v", err)
	}
	assets, err := fs.Sub(windowFiles, "ui")
	if err != nil {
		log.Fatalf("baton: %v", err)
	}
	iconMgr := newAppIconManager(rt.home, windowFiles, applyPlatformAppIcon, nil)
	initialIcon := iconMgr.InitialIconBytes()
	var app *application.App
	app = application.New(application.Options{
		Name:        appName,
		Description: "Baton 本地测试包（未签名，非正式发行）",
		Icon:        initialIcon,
		Assets: application.AssetOptions{
			Handler: application.BundledAssetFileServer(assets),
			Middleware: func(next http.Handler) http.Handler {
				return wrapWindowHandler(next, iconMgr)
			},
			DisableLogging: true,
		},
		// 第二次启动把激活交给已运行的实例后退出；标识只用 Baton 自己的 Bundle ID。
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               bundleID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { showWindow(app) },
		},
	})
	iconMgr.setPicker(func() (string, bool, error) {
		dialog := app.Dialog.OpenFile().
			SetTitle("选择自定义应用图标").
			SetMessage("支持 PNG、JPEG、WebP、GIF、TIFF、ICNS、BMP，大小不超过 10 MB，保留透明通道").
			SetButtonText("使用此图标").
			CanChooseFiles(true).
			CanChooseDirectories(false).
			AddFilter("图片文件", "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.tif;*.tiff;*.icns;*.bmp")
		if win, ok := app.Window.GetByName(mainWindowName); ok {
			dialog.AttachToWindow(win)
		}
		path, pickErr := dialog.PromptForSingleSelection()
		if pickErr != nil {
			return "", false, pickErr
		}
		if strings.TrimSpace(path) == "" {
			return "", true, nil
		}
		return path, false, nil
	})
	shell, err := openShell(rt)
	if err != nil {
		log.Fatalf("baton: %v", err)
	}
	shell.bridge.iconManager = iconMgr
	shell.bridge.setWorkspacePicker(func() (string, bool, error) {
		dialog := app.Dialog.OpenFile().
			SetTitle("选择 Git 工作区目录").
			SetMessage("请选择包含 .git 的本机项目目录（支持普通仓库与 Git worktree）").
			SetButtonText("添加工作区").
			CanChooseFiles(false).
			CanChooseDirectories(true)
		if win, ok := app.Window.GetByName(mainWindowName); ok {
			dialog.AttachToWindow(win)
		}
		path, pickErr := dialog.PromptForSingleSelection()
		if pickErr != nil {
			return "", false, pickErr
		}
		if strings.TrimSpace(path) == "" {
			return "", true, nil
		}
		return path, false, nil
	})
	app.RegisterService(application.NewService(shell.bridge))
	app.Menu.Set(appMenu(app))
	app.Event.OnApplicationEvent(events.Mac.ApplicationDidFinishLaunching, func(*application.ApplicationEvent) {
		_ = iconMgr.ApplyCurrentIcon()
	})
	app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) { showWindow(app) })
	showWindow(app)
	err = app.Run()
	runtime.KeepAlive(shell) // 窗口管理锁随 shell 存活到 App 退出
	if err != nil {
		log.Fatalf("baton: %v", err)
	}
}
