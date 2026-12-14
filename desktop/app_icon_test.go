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
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
