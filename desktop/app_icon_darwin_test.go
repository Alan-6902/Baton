//go:build darwin

package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDarwinPlatformCapabilitiesAndBundleGuard(t *testing.T) {
	caps := platformIconCapabilities()
	if caps.Platform != "darwin" || !caps.SupportsRuntimeDockIcon || caps.BundleIconReadOnly {
		t.Fatalf("darwin 能力声明异常: %+v", caps)
	}
	if !strings.Contains(caps.PlatformNotice, "访达") ||
		strings.Contains(caps.PlatformNotice, "不改动应用包") ||
		strings.Contains(caps.PlatformNotice, "访达显示默认原图") {
		t.Fatalf("darwin PlatformNotice 文案不符合预期: %q", caps.PlatformNotice)
	}
	if len(caps.PlatformNotice) > 160 {
		t.Fatalf("PlatformNotice UTF-8 字节长度超出 160 上限: %d", len(caps.PlatformNotice))
	}

	// 1. 真实 go test 裸二进制环境下直接调用 applyPlatformFinderIcon 必须跳过并返回 unsupported
	samplePNG, err := windowFiles.ReadFile(builtinIconEmbedPath("pixel-02"))
	if err != nil {
		t.Fatalf("read builtin png: %v", err)
	}
	if ok, supported := applyPlatformFinderIcon(samplePNG); ok || supported {
		t.Fatalf("go test 非 .app 进程下应跳过访达写入: ok=%v supported=%v", ok, supported)
	}
	if ok, supported := applyPlatformFinderIcon(nil); ok || supported {
		t.Fatalf("go test 非 .app 进程下应跳过访达清除: ok=%v supported=%v", ok, supported)
	}

	// 2. 通过可注入钩子验证非 .app 路径与非目录 .app 均跳过，绝不调用原生 setter
	origProvider := darwinBundlePathProvider
	origSetter := darwinFinderIconSetter
	defer func() {
		darwinBundlePathProvider = origProvider
		darwinFinderIconSetter = origSetter
	}()

	setterCalls := 0
	var lastArg []byte
	var lastCleared bool
	nextSetterOK := true
	darwinFinderIconSetter = func(pngBytes []byte) (bool, bool) {
		setterCalls++
		if pngBytes == nil {
			lastCleared = true
			lastArg = nil
		} else {
			lastCleared = false
			lastArg = append([]byte(nil), pngBytes...)
		}
		return nextSetterOK, true
	}

	tmpDir := t.TempDir()
	fakeAppFile := filepath.Join(tmpDir, "Fake.app")
	if err := os.WriteFile(fakeAppFile, []byte("not-a-dir"), 0o644); err != nil {
		t.Fatalf("write fake file: %v", err)
	}
	nonAppPaths := []string{
		"",
		"Baton.app",
		"/.app",
		tmpDir,
		filepath.Join(tmpDir, "Missing.app"),
		fakeAppFile,
	}
	for _, p := range nonAppPaths {
		darwinBundlePathProvider = func() string { return p }
		if ok, supported := applyPlatformFinderIcon(samplePNG); ok || supported {
			t.Fatalf("路径 %q 应视为非 .app 并跳过: ok=%v supported=%v", p, ok, supported)
		}
	}
	if setterCalls != 0 {
		t.Fatalf("非 .app 路径不得调用底层 setter，实际调用 %d 次", setterCalls)
	}

	// 3. 模拟合法 .app 目录时透传写入、清除与失败返回给可注入 setter（不触碰真实 NSWorkspace）
	mockAppDir := filepath.Join(tmpDir, "MockBaton.app")
	if err := os.Mkdir(mockAppDir, 0o755); err != nil {
		t.Fatalf("mkdir mock app: %v", err)
	}
	darwinBundlePathProvider = func() string { return mockAppDir }

	if ok, supported := applyPlatformFinderIcon(samplePNG); !ok || !supported || lastCleared || !bytes.Equal(lastArg, samplePNG) {
		t.Fatalf("合法 .app 写入透传异常: ok=%v supported=%v cleared=%v", ok, supported, lastCleared)
	}
	if ok, supported := applyPlatformFinderIcon(nil); !ok || !supported || !lastCleared {
		t.Fatalf("合法 .app 清除透传异常: ok=%v supported=%v cleared=%v", ok, supported, lastCleared)
	}
	nextSetterOK = false
	if ok, supported := applyPlatformFinderIcon(samplePNG); ok || !supported {
		t.Fatalf("底层 setter 返回失败时应透传 (false, true): ok=%v supported=%v", ok, supported)
	}
	if setterCalls != 3 {
		t.Fatalf("合法 .app 应调用 3 次替身 setter，实际 %d 次", setterCalls)
	}
}
