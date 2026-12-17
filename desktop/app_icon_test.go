package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func makeTestPNG(t *testing.T, w, h int, fill func(x, y int) color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, fill(x, y))
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 32, G: 120, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

// 构造仅含合法 PNG 头部与超高分辨率 IHDR 的伪炸弹字节（测试先于全像素分配拦截）。
func makeOversizedHeaderPNG(w, h uint32) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], 13)
	buf.Write(lenBuf[:])
	buf.WriteString("IHDR")
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], w)
	binary.BigEndian.PutUint32(ihdr[4:8], h)
	ihdr[8] = 8 // bit depth
	ihdr[9] = 6 // RGBA
	buf.Write(ihdr[:])
	crc := crc32.ChecksumIEEE(append([]byte("IHDR"), ihdr[:]...))
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc)
	buf.Write(crcBuf[:])
	return buf.Bytes()
}

func callIconBridge(t *testing.T, b *Bridge, action string, params map[string]any) map[string]any {
	t.Helper()
	if params == nil {
		params = map[string]any{}
	}
	reqBytes, err := json.Marshal(map[string]any{
		"version":   ipcVersion,
		"requestId": newRequestID(),
		"action":    action,
		"params":    params,
	})
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	replyBytes, err := b.Call(reqBytes)
	if err != nil {
		t.Fatalf("Bridge.Call(%s) unexpected error: %v", action, err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(replyBytes, &decoded); err != nil {
		t.Fatalf("unmarshal reply: %v", err)
	}
	return decoded
}

func TestAppIconBundledCatalog(t *testing.T) {
	if len(builtinAppIcons) != 20 {
		t.Fatalf("内置图标总数应为 20，实际 %d", len(builtinAppIcons))
	}
	pixelCount, techCount := 0, 0
	for _, meta := range builtinAppIcons {
		switch meta.Group {
		case "pixel":
			pixelCount++
		case "tech":
			techCount++
		default:
			t.Fatalf("未知分组: %s", meta.Group)
		}
		raw, err := windowFiles.ReadFile(builtinIconEmbedPath(meta.ID))
		if err != nil {
			t.Fatalf("缺少内嵌图标 %s: %v", meta.ID, err)
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("内嵌图标 %s 无法解码 PNG: %v", meta.ID, err)
		}
		if cfg.Width != normalizedIconSize || cfg.Height != normalizedIconSize {
			t.Fatalf("内嵌图标 %s 尺寸应为 %dx%d，实际 %dx%d", meta.ID, normalizedIconSize, normalizedIconSize, cfg.Width, cfg.Height)
		}
		if !windowAssets[builtinIconAssetPath(meta.ID)] {
			t.Fatalf("内嵌图标 %s 未登记进 windowAssets", meta.ID)
		}
	}
	if pixelCount != 11 || techCount != 9 {
		t.Fatalf("分组数量应为 pixel=11, tech=9，实际 pixel=%d, tech=%d", pixelCount, techCount)
	}
}

func TestAppIconSelectPersistResetAndTransparency(t *testing.T) {
	home := filepath.Join(t.TempDir(), "baton-home")
	var applied [][]byte
	applier := func(pngBytes []byte) error {
		applied = append(applied, append([]byte(nil), pngBytes...))
		return nil
	}

	var nextPickPath string
	var nextPickCancelled bool
	picker := func() (string, bool, error) {
		return nextPickPath, nextPickCancelled, nil
	}

	mgr := newAppIconManager(home, windowFiles, applier, picker)
	bridge := &Bridge{runtime: serviceRuntime{home: home}, iconManager: mgr}

	// 1. 初始状态应为默认原图 pixel-01
	stateReply := callIconBridge(t, bridge, actionAppIconState, nil)
	if stateReply["ok"] != true {
		t.Fatalf("初始 state 应成功: %+v", stateReply)
	}
	stateData := stateReply["data"].(map[string]any)
	if stateData["mode"] != appIconModeBuiltin || stateData["iconId"] != defaultAppIconID || stateData["isDefault"] != true || stateData["hasCustom"] != false {
		t.Fatalf("初始状态不符合预期: %+v", stateData)
	}

	// 2. 切换内置图标 tech-04 并验证落盘与模拟重启保留
	selectReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "tech-04"})
	if selectReply["ok"] != true {
		t.Fatalf("切换内置图标失败: %+v", selectReply)
	}
	if len(applied) != 1 {
		t.Fatalf("切换内置图标应触发 1 次平台应用，实际 %d", len(applied))
	}
	if info, err := os.Lstat(mgr.stateFilePath()); err != nil || info.Mode().Perm() != privateFileMode {
		t.Fatalf("selection.json 权限应为 0600: err=%v mode=%v", err, info)
	}

	restarted := newAppIconManager(home, windowFiles, applier, picker)
	restartedState, err := restarted.State()
	if err != nil {
		t.Fatalf("重启后读取状态失败: %v", err)
	}
	if restartedState.Mode != appIconModeBuiltin || restartedState.IconID != "tech-04" || restartedState.IsDefault {
		t.Fatalf("重启后未保留 tech-04: %+v", restartedState)
	}
	tech04Bytes, _ := windowFiles.ReadFile(builtinIconEmbedPath("tech-04"))
	if !bytes.Equal(restarted.InitialIconBytes(), tech04Bytes) {
		t.Fatal("重启初始图标字节应与 tech-04 一致")
	}

	// 3. 上传带透明通道的非正方形 PNG（200x100），验证透明度保留且删除原文件后重启仍可用
	srcDir := t.TempDir()
	transparentSrc := filepath.Join(srcDir, "transparent-banner.png")
	srcPNG := makeTestPNG(t, 200, 100, func(x, y int) color.NRGBA {
		if x < 20 && y < 20 {
			return color.NRGBA{R: 0, G: 0, B: 0, A: 0} // 左上完全透明
		}
		if x >= 80 && x < 120 && y >= 30 && y < 70 {
			return color.NRGBA{R: 240, G: 80, B: 40, A: 128} // 中心半透明
		}
		return color.NRGBA{R: 20, G: 160, B: 230, A: 255}
	})
	if err := os.WriteFile(transparentSrc, srcPNG, 0o644); err != nil {
		t.Fatalf("write source png: %v", err)
	}
	nextPickPath = transparentSrc
	nextPickCancelled = false

	uploadReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if uploadReply["ok"] != true {
		t.Fatalf("上传透明 PNG 应成功: %+v", uploadReply)
	}
	rawUploadJSON, _ := json.Marshal(uploadReply)
	if strings.Contains(string(rawUploadJSON), srcDir) || strings.Contains(string(rawUploadJSON), "transparent-banner.png") {
		t.Fatalf("上传响应不得泄露原文件路径: %s", string(rawUploadJSON))
	}
	uploadData := uploadReply["data"].(map[string]any)
	uploadState := uploadData["state"].(map[string]any)
	if uploadData["outcome"] != "applied" || uploadState["mode"] != appIconModeCustom || uploadState["iconId"] != appIconCustomID || uploadState["hasCustom"] != true {
		t.Fatalf("上传后状态异常: %+v", uploadData)
	}

	// 验证落盘的 custom.png 为 512x512 且透明通道（上下补边透明 + 图内透明与半透明）完好保留
	savedCustom, err := os.ReadFile(mgr.customFilePath())
	if err != nil {
		t.Fatalf("read saved custom.png: %v", err)
	}
	decodedCustom, err := png.Decode(bytes.NewReader(savedCustom))
	if err != nil {
		t.Fatalf("decode saved custom.png: %v", err)
	}
	if decodedCustom.Bounds().Dx() != normalizedIconSize || decodedCustom.Bounds().Dy() != normalizedIconSize {
		t.Fatalf("归一化尺寸应为 512x512，实际 %v", decodedCustom.Bounds())
	}
	// 上下留白区域（200x100 缩放为 512x256，居中 y in [128, 384)）必须完全透明
	_, _, _, topAlpha := decodedCustom.At(256, 10).RGBA()
	_, _, _, bottomAlpha := decodedCustom.At(256, 500).RGBA()
	if topAlpha != 0 || bottomAlpha != 0 {
		t.Fatalf("非正方形居中留白必须保持完全透明: topAlpha=%d bottomAlpha=%d", topAlpha, bottomAlpha)
	}
	// 图内左上透明角 (10, 140) 必须保持完全透明
	_, _, _, cornerAlpha := decodedCustom.At(10, 140).RGBA()
	if cornerAlpha != 0 {
		t.Fatalf("原图透明角必须保持完全透明，实际 alpha=%d", cornerAlpha)
	}
	// 图内中心半透明块 (256, 256) 必须保留半透明度
	centerNRGBA := color.NRGBAModel.Convert(decodedCustom.At(256, 256)).(color.NRGBA)
	if centerNRGBA.A < 110 || centerNRGBA.A > 145 {
		t.Fatalf("中心半透明像素应保持约 128 alpha，实际 %+v", centerNRGBA)
	}

	// 删除原文件，模拟重启，仍可正常加载自定义图标
	if err := os.Remove(transparentSrc); err != nil {
		t.Fatalf("remove source png: %v", err)
	}
	afterDeleteRestart := newAppIconManager(home, windowFiles, applier, picker)
	afterDeleteState, err := afterDeleteRestart.State()
	if err != nil || afterDeleteState.Mode != appIconModeCustom || !afterDeleteState.HasCustom {
		t.Fatalf("删除原文件重启后应继续保留自定义图标: state=%+v err=%v", afterDeleteState, err)
	}
	if !bytes.Equal(afterDeleteRestart.InitialIconBytes(), savedCustom) {
		t.Fatal("删除原文件后重启初始图标应与私有副本一致")
	}

	// 4. 恢复默认原图 pixel-01，同时保留自定义图可再切换
	resetReply := callIconBridge(t, bridge, actionAppIconReset, nil)
	if resetReply["ok"] != true {
		t.Fatalf("恢复原图失败: %+v", resetReply)
	}
	resetData := resetReply["data"].(map[string]any)
	resetState := resetData["state"].(map[string]any)
	if resetData["outcome"] != "reset" || resetState["mode"] != appIconModeBuiltin || resetState["iconId"] != defaultAppIconID || resetState["isDefault"] != true || resetState["hasCustom"] != true {
		t.Fatalf("恢复原图后状态异常: %+v", resetData)
	}

	// 再切回自定义图标
	reselectCustom := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": appIconCustomID})
	if reselectCustom["ok"] != true {
		t.Fatalf("切回自定义图标失败: %+v", reselectCustom)
	}
	if reselectCustom["data"].(map[string]any)["state"].(map[string]any)["mode"] != appIconModeCustom {
		t.Fatalf("切回自定义图标后 mode 应为 custom: %+v", reselectCustom)
	}
}

func TestAppIconValidationCancelAndRollbackPreserveSelection(t *testing.T) {
	home := filepath.Join(t.TempDir(), "baton-home")
	failApply := false
	applier := func(_ []byte) error {
		if failApply {
			return errors.New("mock-apply-error")
		}
		return nil
	}
	var nextPickPath string
	var nextPickCancelled bool
	picker := func() (string, bool, error) {
		return nextPickPath, nextPickCancelled, nil
	}

	mgr := newAppIconManager(home, windowFiles, applier, picker)
	bridge := &Bridge{runtime: serviceRuntime{home: home}, iconManager: mgr}

	// 先选中 pixel-06 作为基准状态
	_ = callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "pixel-06"})
	assertStillPixel06 := func(label string) {
		t.Helper()
		st, err := mgr.State()
		if err != nil || st.Mode != appIconModeBuiltin || st.IconID != "pixel-06" {
			t.Fatalf("%s 后应保留原选择 pixel-06，实际 %+v err=%v", label, st, err)
		}
	}

	// 1. 取消选择保留原状态
	nextPickPath = ""
	nextPickCancelled = true
	cancelReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if cancelReply["ok"] != true || cancelReply["data"].(map[string]any)["outcome"] != "cancelled" {
		t.Fatalf("取消上传应返回 outcome=cancelled: %+v", cancelReply)
	}
	assertStillPixel06("取消选择")

	// 2. 格式非法（SVG 伪装成 .png）
	badDir := t.TempDir()
	svgFile := filepath.Join(badDir, "evil.png")
	_ = os.WriteFile(svgFile, []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), 0o644)
	nextPickPath = svgFile
	nextPickCancelled = false
	svgReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if svgReply["ok"] != false || svgReply["code"] != errCodeIconInvalidFormat {
		t.Fatalf("伪造 SVG 应返回 %s，实际 %+v", errCodeIconInvalidFormat, svgReply)
	}
	assertStillPixel06("SVG 伪造格式")

	// 3. 体积超限 (> 10 MiB)
	hugeFile := filepath.Join(badDir, "huge.png")
	hugeData := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, maxCustomIconFileBytes+16)...)
	_ = os.WriteFile(hugeFile, hugeData, 0o644)
	nextPickPath = hugeFile
	hugeReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if hugeReply["ok"] != false || hugeReply["code"] != errCodeIconTooLarge {
		t.Fatalf("超大文件应返回 %s，实际 %+v", errCodeIconTooLarge, hugeReply)
	}
	assertStillPixel06("超大体积")

	// 4. 分辨率过小 (16x16 < 32x32)
	tinyFile := filepath.Join(badDir, "tiny.png")
	_ = os.WriteFile(tinyFile, makeTestPNG(t, 16, 16, func(_, _ int) color.NRGBA { return color.NRGBA{R: 255, A: 255} }), 0o644)
	nextPickPath = tinyFile
	tinyReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if tinyReply["ok"] != false || tinyReply["code"] != errCodeIconInvalidDimensions {
		t.Fatalf("过小分辨率应返回 %s，实际 %+v", errCodeIconInvalidDimensions, tinyReply)
	}
	assertStillPixel06("过小分辨率")

	// 5. 超大分辨率头（解压炸弹 16384x16384）
	bombFile := filepath.Join(badDir, "bomb.png")
	_ = os.WriteFile(bombFile, makeOversizedHeaderPNG(16384, 16384), 0o644)
	nextPickPath = bombFile
	bombReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if bombReply["ok"] != false || bombReply["code"] != errCodeIconInvalidDimensions {
		t.Fatalf("超大分辨率应返回 %s，实际 %+v", errCodeIconInvalidDimensions, bombReply)
	}
	assertStillPixel06("超大分辨率头")

	// 6. 损坏 PNG 数据
	corruptFile := filepath.Join(badDir, "corrupt.png")
	_ = os.WriteFile(corruptFile, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 1, 'B', 'A', 'D'}, 0o644)
	nextPickPath = corruptFile
	corruptReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if corruptReply["ok"] != false || corruptReply["code"] != errCodeIconDecodeFailed {
		t.Fatalf("损坏 PNG 应返回 %s，实际 %+v", errCodeIconDecodeFailed, corruptReply)
	}
	assertStillPixel06("损坏 PNG")

	// 7. 平台应用失败时保留原选择，不落盘新选择
	failApply = true
	failSel := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "tech-01"})
	if failSel["ok"] != false || failSel["code"] != errCodeIconApplyFailed {
		t.Fatalf("平台应用失败应返回 %s，实际 %+v", errCodeIconApplyFailed, failSel)
	}
	failApply = false
	assertStillPixel06("平台应用失败回滚")

	// 8. 合法 JPEG 导入成功
	jpgFile := filepath.Join(badDir, "valid.jpg")
	_ = os.WriteFile(jpgFile, makeTestJPEG(t, 128, 128), 0o644)
	nextPickPath = jpgFile
	jpgReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if jpgReply["ok"] != true {
		t.Fatalf("合法 JPEG 应成功导入: %+v", jpgReply)
	}

	// 9. 合法 ICNS 经平台原生 ImageIO 解码导入成功（macOS）
	icnsSrc := filepath.Join(".", "AppIcon.icns")
	if _, statErr := os.Stat(icnsSrc); statErr == nil && currentRuntimePlatform() == "darwin" {
		nextPickPath = icnsSrc
		icnsReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
		if icnsReply["ok"] != true {
			t.Fatalf("合法 ICNS 应经 macOS ImageIO 成功导入: %+v", icnsReply)
		}
	}
}

func TestAppIconCorruptPersistenceFallbackAndHTTPEndpoints(t *testing.T) {
	home := filepath.Join(t.TempDir(), "baton-home")
	mgr := newAppIconManager(home, windowFiles, func([]byte) error { return nil }, nil)

	// 写入损坏的 selection.json，应安全回退到默认 pixel-01
	if err := writePrivateFileAtomic(home, mgr.iconDir(), mgr.stateFilePath(), []byte("{broken json")); err != nil {
		t.Fatalf("write corrupt selection: %v", err)
	}
	st, err := mgr.State()
	if err != nil || st.Mode != appIconModeBuiltin || st.IconID != defaultAppIconID {
		t.Fatalf("损坏 selection.json 应回退默认原图: st=%+v err=%v", st, err)
	}

	// 测试同源只读路由安全边界
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := wrapWindowHandler(next, mgr)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, appIconCurrentEndpoint+"?v=0123456789abcdef", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/png" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("current.png 应返回 200 PNG: code=%d ct=%s", rec.Code, rec.Header().Get("Content-Type"))
	}

	// 未上传自定义图时 custom.png 返回 404
	recCustom404 := httptest.NewRecorder()
	handler.ServeHTTP(recCustom404, httptest.NewRequest(http.MethodGet, appIconCustomEndpoint, nil))
	if recCustom404.Code != http.StatusNotFound {
		t.Fatalf("无自定义图时 custom.png 应返回 404，实际 %d", recCustom404.Code)
	}

	// 非法方法、非法 query、路径穿越均被拦截
	for _, tc := range []struct {
		method string
		target string
	}{
		{http.MethodPost, appIconCurrentEndpoint},
		{http.MethodGet, appIconCurrentEndpoint + "?v=../../etc/passwd"},
		{http.MethodGet, appIconCurrentEndpoint + "?foo=bar"},
		{http.MethodGet, "/app-icon/../selection.json"},
		{http.MethodGet, "/icons/../app.js"},
	} {
		r := httptest.NewRecorder()
		handler.ServeHTTP(r, httptest.NewRequest(tc.method, tc.target, nil))
		if r.Code != http.StatusForbidden && r.Code != http.StatusNotFound {
			t.Fatalf("%s %s 应被拦截，实际 %d", tc.method, tc.target, r.Code)
		}
	}

	// 拒绝非法 iconId 参数
	bridge := &Bridge{runtime: serviceRuntime{home: home}, iconManager: mgr}
	badReq, _ := json.Marshal(map[string]any{
		"version":   ipcVersion,
		"requestId": newRequestID(),
		"action":    actionAppIconSelect,
		"params":    map[string]any{"iconId": "../pixel-01"},
	})
	if _, err := bridge.Call(badReq); !errors.Is(err, errBridgeRejected) {
		t.Fatalf("非法 iconId 应返回 errBridgeRejected，实际 %v", err)
	}
}

func TestAppIconFinderSyncBehavior(t *testing.T) {
	home := filepath.Join(t.TempDir(), "baton-home")

	type finderCall struct {
		cleared bool
		bytes   []byte
	}
	var dockCalls [][]byte
	var finderCalls []finderCall
	failDock := false
	finderOK := true
	finderSupported := true

	applier := func(pngBytes []byte) error {
		if failDock {
			return errors.New("mock-dock-error")
		}
		dockCalls = append(dockCalls, append([]byte(nil), pngBytes...))
		return nil
	}
	finderApplier := func(pngBytes []byte) (bool, bool) {
		if pngBytes == nil {
			finderCalls = append(finderCalls, finderCall{cleared: true})
		} else {
			finderCalls = append(finderCalls, finderCall{cleared: false, bytes: append([]byte(nil), pngBytes...)})
		}
		return finderOK, finderSupported
	}

	var nextPickPath string
	picker := func() (string, bool, error) {
		return nextPickPath, false, nil
	}

	mgr := newAppIconManager(home, windowFiles, applier, picker)
	mgr.setFinderApplier(finderApplier)
	bridge := &Bridge{runtime: serviceRuntime{home: home}, iconManager: mgr}

	// 1. 启动时默认图标 pixel-01：程序坞收到默认 PNG，访达收到 nil（清除）并标记为 default
	if err := mgr.ApplyCurrentIcon(); err != nil {
		t.Fatalf("默认图标 ApplyCurrentIcon 失败: %v", err)
	}
	if len(dockCalls) != 1 || len(finderCalls) != 1 || !finderCalls[0].cleared {
		t.Fatalf("默认图标启动同步应清除访达图标: dock=%d finder=%+v", len(dockCalls), finderCalls)
	}
	st, err := mgr.State()
	if err != nil || st.FinderIcon != finderIconDefault {
		t.Fatalf("默认图标启动同步后 finderIcon 应为 default: st=%+v err=%v", st, err)
	}

	// 2. 切换其它内置图标 tech-04：访达收到对应 PNG 字节，状态为 applied
	selReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "tech-04"})
	if selReply["ok"] != true {
		t.Fatalf("切换 tech-04 失败: %+v", selReply)
	}
	selData := selReply["data"].(map[string]any)
	selState := selData["state"].(map[string]any)
	tech04PNG, _ := windowFiles.ReadFile(builtinIconEmbedPath("tech-04"))
	lastFinder := finderCalls[len(finderCalls)-1]
	if lastFinder.cleared || !bytes.Equal(lastFinder.bytes, tech04PNG) {
		t.Fatalf("切换 tech-04 应向访达写入对应 PNG: cleared=%v len=%d", lastFinder.cleared, len(lastFinder.bytes))
	}
	if selState["finderIcon"] != finderIconApplied {
		t.Fatalf("切换 tech-04 后 finderIcon 应为 applied: %+v", selState)
	}

	// 3. 选择默认图标 pixel-01（经 Select）：访达清除自定义图标，状态为 default
	selDefaultReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": defaultAppIconID})
	if selDefaultReply["ok"] != true {
		t.Fatalf("Select 默认图标失败: %+v", selDefaultReply)
	}
	lastFinder = finderCalls[len(finderCalls)-1]
	if !lastFinder.cleared {
		t.Fatalf("Select 默认图标应清除访达图标，实际收到 %d 字节", len(lastFinder.bytes))
	}
	if selDefaultReply["data"].(map[string]any)["state"].(map[string]any)["finderIcon"] != finderIconDefault {
		t.Fatalf("Select 默认图标后 finderIcon 应为 default: %+v", selDefaultReply)
	}

	// 4. 上传自定义图标：访达写入归一化 PNG，模拟重装首次启动 ApplyCurrentIcon 自动补写
	srcPNGPath := filepath.Join(t.TempDir(), "custom.png")
	if err := os.WriteFile(srcPNGPath, makeTestPNG(t, 128, 128, func(_, _ int) color.NRGBA {
		return color.NRGBA{R: 50, G: 180, B: 240, A: 255}
	}), 0o644); err != nil {
		t.Fatalf("write custom png: %v", err)
	}
	nextPickPath = srcPNGPath
	uploadReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if uploadReply["ok"] != true {
		t.Fatalf("上传自定义图标失败: %+v", uploadReply)
	}
	savedCustom, err := os.ReadFile(mgr.customFilePath())
	if err != nil {
		t.Fatalf("read saved custom.png: %v", err)
	}
	lastFinder = finderCalls[len(finderCalls)-1]
	if lastFinder.cleared || !bytes.Equal(lastFinder.bytes, savedCustom) {
		t.Fatalf("上传自定义图标应写入访达自定义 PNG: cleared=%v", lastFinder.cleared)
	}
	if uploadReply["data"].(map[string]any)["state"].(map[string]any)["finderIcon"] != finderIconApplied {
		t.Fatalf("上传自定义图标后 finderIcon 应为 applied: %+v", uploadReply)
	}

	// 模拟重新安装后的首次启动 ApplyCurrentIcon 自动补写自定义图标
	restarted := newAppIconManager(home, windowFiles, applier, picker)
	restarted.setFinderApplier(finderApplier)
	if err := restarted.ApplyCurrentIcon(); err != nil {
		t.Fatalf("重启后 ApplyCurrentIcon 失败: %v", err)
	}
	lastFinder = finderCalls[len(finderCalls)-1]
	if lastFinder.cleared || !bytes.Equal(lastFinder.bytes, savedCustom) {
		t.Fatalf("重启后 ApplyCurrentIcon 应自动补写自定义图标到访达: cleared=%v", lastFinder.cleared)
	}
	if restartedState, stateErr := restarted.State(); stateErr != nil || restartedState.FinderIcon != finderIconApplied {
		t.Fatalf("重启补写后 finderIcon 应为 applied: st=%+v err=%v", restartedState, stateErr)
	}

	// 5. Reset 恢复默认原图：访达清除自定义图标，状态为 default
	resetReply := callIconBridge(t, bridge, actionAppIconReset, nil)
	if resetReply["ok"] != true {
		t.Fatalf("Reset 失败: %+v", resetReply)
	}
	lastFinder = finderCalls[len(finderCalls)-1]
	if !lastFinder.cleared {
		t.Fatalf("Reset 应清除访达图标，实际收到 %d 字节", len(lastFinder.bytes))
	}
	if resetReply["data"].(map[string]any)["state"].(map[string]any)["finderIcon"] != finderIconDefault {
		t.Fatalf("Reset 后 finderIcon 应为 default: %+v", resetReply)
	}

	// 6. 程序坞应用失败时不调用访达同步
	finderCountBeforeFail := len(finderCalls)
	failDock = true
	dockFailReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "pixel-02"})
	failDock = false
	if dockFailReply["ok"] != false || dockFailReply["code"] != errCodeIconApplyFailed {
		t.Fatalf("程序坞失败应返回 %s: %+v", errCodeIconApplyFailed, dockFailReply)
	}
	if len(finderCalls) != finderCountBeforeFail {
		t.Fatalf("程序坞失败后不应调用访达同步: before=%d after=%d", finderCountBeforeFail, len(finderCalls))
	}

	// 7. 访达写入失败不影响程序坞、选择保存与返回成功，状态为 failed 且文案说明访达图标写入失败
	finderOK = false
	finderSupported = true

	dockCountBefore := len(dockCalls)
	failSelReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "pixel-03"})
	if failSelReply["ok"] != true {
		t.Fatalf("访达失败时 Select 仍应成功: %+v", failSelReply)
	}
	if len(dockCalls) != dockCountBefore+1 {
		t.Fatalf("访达失败时程序坞图标仍应应用: before=%d after=%d", dockCountBefore, len(dockCalls))
	}
	failSelData := failSelReply["data"].(map[string]any)
	failSelState := failSelData["state"].(map[string]any)
	if failSelData["outcome"] != "applied" || failSelState["iconId"] != "pixel-03" || failSelState["finderIcon"] != finderIconFailed {
		t.Fatalf("访达失败时 Select 状态异常: %+v", failSelData)
	}
	if !strings.Contains(failSelData["notice"].(string), "访达图标写入失败") {
		t.Fatalf("访达失败时 Select 提示应说明访达图标写入失败，实际: %q", failSelData["notice"])
	}
	// 验证选择已持久化落盘
	persistedAfterFail := newAppIconManager(home, windowFiles, applier, picker)
	if ps, pErr := persistedAfterFail.State(); pErr != nil || ps.IconID != "pixel-03" {
		t.Fatalf("访达失败时选择仍应持久化保存: st=%+v err=%v", ps, pErr)
	}

	// 访达失败时 Upload 同样成功且保存自定义图
	failUploadReply := callIconBridge(t, bridge, actionAppIconUpload, nil)
	if failUploadReply["ok"] != true {
		t.Fatalf("访达失败时 Upload 仍应成功: %+v", failUploadReply)
	}
	failUploadData := failUploadReply["data"].(map[string]any)
	if failUploadData["state"].(map[string]any)["finderIcon"] != finderIconFailed || !strings.Contains(failUploadData["notice"].(string), "访达图标写入失败") {
		t.Fatalf("访达失败时 Upload 应标记 failed 并提示失败: %+v", failUploadData)
	}

	// 访达失败时 Reset 同样成功恢复默认并提示失败
	failResetReply := callIconBridge(t, bridge, actionAppIconReset, nil)
	if failResetReply["ok"] != true {
		t.Fatalf("访达失败时 Reset 仍应成功: %+v", failResetReply)
	}
	failResetData := failResetReply["data"].(map[string]any)
	if failResetData["outcome"] != "reset" || failResetData["state"].(map[string]any)["isDefault"] != true ||
		failResetData["state"].(map[string]any)["finderIcon"] != finderIconFailed ||
		!strings.Contains(failResetData["notice"].(string), "访达图标写入失败") {
		t.Fatalf("访达失败时 Reset 状态或文案异常: %+v", failResetData)
	}

	// 访达失败时 ApplyCurrentIcon 不报错且状态记录 failed
	if err := mgr.ApplyCurrentIcon(); err != nil {
		t.Fatalf("访达失败时 ApplyCurrentIcon 不应返回错误: %v", err)
	}
	if stAfterApply, err := mgr.State(); err != nil || stAfterApply.FinderIcon != finderIconFailed {
		t.Fatalf("访达失败时 ApplyCurrentIcon 应记录 failed: st=%+v err=%v", stAfterApply, err)
	}

	// 8. 非 .app / 平台不支持时跳过并记录 unsupported，不误报写入失败
	finderOK = false
	finderSupported = false
	unsupReply := callIconBridge(t, bridge, actionAppIconSelect, map[string]any{"iconId": "pixel-05"})
	if unsupReply["ok"] != true {
		t.Fatalf("unsupported 场景 Select 应成功: %+v", unsupReply)
	}
	unsupData := unsupReply["data"].(map[string]any)
	if unsupData["state"].(map[string]any)["finderIcon"] != finderIconUnsupported {
		t.Fatalf("unsupported 场景 finderIcon 应为 unsupported: %+v", unsupData)
	}
	if strings.Contains(unsupData["notice"].(string), "访达图标写入失败") {
		t.Fatalf("unsupported 场景不应误报写入失败: %q", unsupData["notice"])
	}
}

func TestVerifyAppIconStateMapContract(t *testing.T) {
	basePayload := func(readOnly bool, finderStatus string) map[string]json.RawMessage {
		t.Helper()
		raw, err := json.Marshal(appIconStatePayload{
			Mode:                    appIconModeBuiltin,
			IconID:                  defaultAppIconID,
			DefaultIconID:           defaultAppIconID,
			IsDefault:               true,
			HasCustom:               false,
			Revision:                "0123456789abcdef",
			PreviewPath:             builtinIconAssetPath(defaultAppIconID),
			Platform:                "darwin",
			SupportsRuntimeDockIcon: true,
			BundleIconReadOnly:      readOnly,
			FinderIcon:              finderStatus,
			PlatformNotice:          "已应用到程序坞、切换器、关于窗口和访达，重启后保留；重新安装后首次启动会自动恢复。",
		})
		if err != nil {
			t.Fatalf("marshal payload: %v", err)
		}
		var m map[string]json.RawMessage
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("unmarshal payload: %v", err)
		}
		return m
	}

	for _, ro := range []bool{false, true} {
		for _, status := range []string{finderIconApplied, finderIconDefault, finderIconFailed, finderIconUnsupported} {
			if !verifyAppIconStateMap(basePayload(ro, status)) {
				t.Fatalf("合法载荷应通过校验: bundleIconReadOnly=%v finderIcon=%s", ro, status)
			}
		}
	}

	if verifyAppIconStateMap(basePayload(false, "unknown")) {
		t.Fatal("非法 finderIcon 枚举值应被拒绝")
	}
	missingFinder := basePayload(false, finderIconDefault)
	delete(missingFinder, "finderIcon")
	if verifyAppIconStateMap(missingFinder) {
		t.Fatal("缺失 finderIcon 字段应被拒绝")
	}
	badRO := basePayload(false, finderIconDefault)
	badRO["bundleIconReadOnly"] = json.RawMessage(`"false"`)
	if verifyAppIconStateMap(badRO) {
		t.Fatal("非布尔 bundleIconReadOnly 应被拒绝")
	}
}

func TestAppIconFinderSyncNoDeadlockWhenReenteringManager(t *testing.T) {
	home := filepath.Join(t.TempDir(), "baton-home")
	mgr := newAppIconManager(home, windowFiles, func([]byte) error { return nil }, nil)

	reenterCount := 0
	mgr.setFinderApplier(func(_ []byte) (bool, bool) {
		reenterCount++
		if _, err := mgr.State(); err != nil {
			t.Errorf("finderApplier 内调用 State 失败: %v", err)
		}
		if _, _, err := mgr.ReadCurrentPNG(); err != nil {
			t.Errorf("finderApplier 内调用 ReadCurrentPNG 失败: %v", err)
		}
		return true, true
	})

	customSrc := filepath.Join(t.TempDir(), "reenter.png")
	if err := os.WriteFile(customSrc, makeTestPNG(t, 64, 64, func(_, _ int) color.NRGBA {
		return color.NRGBA{R: 100, G: 200, B: 80, A: 255}
	}), 0o644); err != nil {
		t.Fatalf("write png: %v", err)
	}

	runBounded := func(label string, fn func() error) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			done <- fn()
		}()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("%s 失败: %v", label, err)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("%s 在 finderApplier 重入 manager 锁时发生死锁超时", label)
		}
	}

	runBounded("Select", func() error {
		res, err := mgr.Select("tech-04")
		if err != nil {
			return err
		}
		if res.State.FinderIcon != finderIconApplied {
			t.Errorf("Select 返回 finderIcon 应为 applied，实际 %q", res.State.FinderIcon)
		}
		return nil
	})
	runBounded("ImportCustomFile", func() error {
		res, err := mgr.ImportCustomFile(customSrc)
		if err != nil {
			return err
		}
		if res.State.FinderIcon != finderIconApplied {
			t.Errorf("ImportCustomFile 返回 finderIcon 应为 applied，实际 %q", res.State.FinderIcon)
		}
		return nil
	})
	runBounded("Reset", func() error {
		res, err := mgr.Reset()
		if err != nil {
			return err
		}
		if res.State.FinderIcon != finderIconDefault {
			t.Errorf("Reset 返回 finderIcon 应为 default，实际 %q", res.State.FinderIcon)
		}
		return nil
	})
	runBounded("ApplyCurrentIcon", func() error {
		return mgr.ApplyCurrentIcon()
	})
	if reenterCount != 4 {
		t.Fatalf("4 条路径均应触发无锁重入校验，实际 %d 次", reenterCount)
	}

	// 验证解锁窗口期间若有并发新选择，旧同步不会覆盖新选择的 finderIcon，同时旧调用自身仍返回旧同步结果。
	enteredFirst := make(chan struct{})
	releaseFirst := make(chan struct{})
	mgr.setFinderApplier(func(pngBytes []byte) (bool, bool) {
		select {
		case <-enteredFirst:
			return true, true
		default:
			close(enteredFirst)
			<-releaseFirst
			return false, true
		}
	})

	type selectOut struct {
		res appIconActionPayload
		err error
	}
	firstCh := make(chan selectOut, 1)
	go func() {
		res, err := mgr.Select("pixel-02")
		firstCh <- selectOut{res: res, err: err}
	}()
	select {
	case <-enteredFirst:
	case <-time.After(2 * time.Second):
		t.Fatal("等待首次 Select 进入 finderApplier 超时")
	}

	secondRes, err := mgr.Select("pixel-03")
	if err != nil || secondRes.State.FinderIcon != finderIconApplied {
		t.Fatalf("并发第二次 Select 应成功且 finderIcon=applied: res=%+v err=%v", secondRes, err)
	}
	close(releaseFirst)

	var first selectOut
	select {
	case first = <-firstCh:
	case <-time.After(2 * time.Second):
		t.Fatal("等待首次 Select 返回超时")
	}
	if first.err != nil || first.res.State.FinderIcon != finderIconFailed {
		t.Fatalf("首次 Select 返回载荷应反映本次同步结果 failed: res=%+v err=%v", first.res, first.err)
	}
	finalState, err := mgr.State()
	if err != nil || finalState.IconID != "pixel-03" || finalState.FinderIcon != finderIconApplied {
		t.Fatalf("旧同步不得覆盖新选择的 finderIcon: finalState=%+v err=%v", finalState, err)
	}
}

// TestAppIconProductionWindowAssetChainAll20 走真实生产 Go 嵌入资源与窗口处理链，
// 核验前端 appearance.js 声明的全部 20 张内置图标均为非空可解码 512x512 有效 PNG，并校验并发拉取与安全边界。
func TestAppIconProductionWindowAssetChainAll20(t *testing.T) {
	appearanceBytes, err := windowFiles.ReadFile("ui/appearance.js")
	if err != nil {
		t.Fatalf("读取内嵌 ui/appearance.js 失败: %v", err)
	}
	reAsset := regexp.MustCompile(`assetPath:\s*'(/icons/[a-z0-9-]+\.png)'`)
	matches := reAsset.FindAllStringSubmatch(string(appearanceBytes), -1)
	if len(matches) != 20 {
		t.Fatalf("前端 appearance.js 声明的内置图标数应为 20，实际 %d", len(matches))
	}

	frontendPaths := make([]string, 0, len(matches))
	seen := make(map[string]bool, len(matches))
	pixelCount, techCount := 0, 0
	for _, m := range matches {
		p := m[1]
		if seen[p] {
			t.Fatalf("前端声明了重复图标路径: %s", p)
		}
		seen[p] = true
		frontendPaths = append(frontendPaths, p)
		if strings.HasPrefix(p, "/icons/pixel-") {
			pixelCount++
		} else if strings.HasPrefix(p, "/icons/tech-") {
			techCount++
		}
	}
	if pixelCount != 11 || techCount != 9 {
		t.Fatalf("前端分组数量不符: pixel=%d tech=%d", pixelCount, techCount)
	}

	for _, meta := range builtinAppIcons {
		want := builtinIconAssetPath(meta.ID)
		if !seen[want] {
			t.Fatalf("Go 内置清单图标 %s 未在前端 appearance.js 中声明", want)
		}
	}

	assets, err := fs.Sub(windowFiles, "ui")
	if err != nil {
		t.Fatalf("fs.Sub(windowFiles, ui) 失败: %v", err)
	}
	home := filepath.Join(t.TempDir(), "baton-home")
	mgr := newAppIconManager(home, windowFiles, func([]byte) error { return nil }, nil)
	// 与 desktop/main.go 生产链一致：wrapWindowHandler(application.BundledAssetFileServer(assets), mgr)
	handler := wrapWindowHandler(application.BundledAssetFileServer(assets), mgr)

	verifyPNG := func(t *testing.T, assetPath string, raw []byte) {
		t.Helper()
		if len(raw) == 0 {
			t.Fatalf("%s 响应体为空", assetPath)
		}
		embedRaw, err := windowFiles.ReadFile("ui" + assetPath)
		if err != nil {
			t.Fatalf("读取内嵌 %s 失败: %v", assetPath, err)
		}
		if !bytes.Equal(raw, embedRaw) {
			t.Fatalf("%s HTTP 响应字节(%d)与内嵌文件(%d)不一致", assetPath, len(raw), len(embedRaw))
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("%s png.DecodeConfig 失败: %v", assetPath, err)
		}
		if cfg.Width != 512 || cfg.Height != 512 {
			t.Fatalf("%s 尺寸应为 512x512，实际 %dx%d", assetPath, cfg.Width, cfg.Height)
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("%s png.Decode 失败: %v", assetPath, err)
		}
		b := img.Bounds()
		nonTransparent := 0
		for y := b.Min.Y; y < b.Max.Y; y += 8 {
			for x := b.Min.X; x < b.Max.X; x += 8 {
				_, _, _, a := img.At(x, y).RGBA()
				if a > 0 {
					nonTransparent++
				}
			}
		}
		if nonTransparent == 0 {
			t.Fatalf("%s 解码后为全透明空图", assetPath)
		}
	}

	// 1. 顺序 GET 与 HEAD 校验全部 20 张
	for _, assetPath := range frontendPaths {
		getRec := httptest.NewRecorder()
		handler.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, assetPath, nil))
		if getRec.Code != http.StatusOK {
			t.Fatalf("GET %s 状态码应为 200，实际 %d", assetPath, getRec.Code)
		}
		if ct := getRec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/png") {
			t.Fatalf("GET %s Content-Type 应为 image/png，实际 %q", assetPath, ct)
		}
		verifyPNG(t, assetPath, getRec.Body.Bytes())

		headRec := httptest.NewRecorder()
		handler.ServeHTTP(headRec, httptest.NewRequest(http.MethodHead, assetPath, nil))
		if headRec.Code != http.StatusOK {
			t.Fatalf("HEAD %s 状态码应为 200，实际 %d", assetPath, headRec.Code)
		}
	}

	// 2. 并发拉取全部 20 张（模拟 WebKit 打开图标页同时请求）
	var wg sync.WaitGroup
	errCh := make(chan string, len(frontendPaths))
	for _, assetPath := range frontendPaths {
		p := assetPath
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
			if rec.Code != http.StatusOK {
				errCh <- p + ": bad status"
				return
			}
			if _, err := png.Decode(bytes.NewReader(rec.Body.Bytes())); err != nil {
				errCh <- p + ": decode err: " + err.Error()
				return
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for msg := range errCh {
		t.Fatalf("并发请求生产图标链失败: %s", msg)
	}

	// 3. 验证当前图标端点与安全白名单边界未放宽
	curRec := httptest.NewRecorder()
	handler.ServeHTTP(curRec, httptest.NewRequest(http.MethodGet, appIconCurrentEndpoint, nil))
	if curRec.Code != http.StatusOK || curRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("current.png 应返回 200 且保留 Cache-Control: no-store，实际 code=%d cc=%q", curRec.Code, curRec.Header().Get("Cache-Control"))
	}
	if cfg, err := png.DecodeConfig(bytes.NewReader(curRec.Body.Bytes())); err != nil || cfg.Width != 512 || cfg.Height != 512 {
		t.Fatalf("current.png 应可解码为 512x512 PNG: cfg=%+v err=%v", cfg, err)
	}

	for _, tc := range []struct {
		method string
		target string
	}{
		{http.MethodGet, "/icons/not-in-catalog.png"},
		{http.MethodPost, "/icons/pixel-01.png"},
		{http.MethodGet, "/icons/../app.js"},
	} {
		r := httptest.NewRecorder()
		handler.ServeHTTP(r, httptest.NewRequest(tc.method, tc.target, nil))
		if r.Code != http.StatusNotFound && r.Code != http.StatusForbidden {
			t.Fatalf("非法请求 %s %s 应被拦截，实际 %d", tc.method, tc.target, r.Code)
		}
	}
}
