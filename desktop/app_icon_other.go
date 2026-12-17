//go:build !darwin

package main

import "image"

func platformIconCapabilities() appIconCapabilities {
	return appIconCapabilities{
		Platform:                currentRuntimePlatform(),
		SupportsRuntimeDockIcon: false,
		BundleIconReadOnly:      true,
		PlatformNotice:          "当前平台支持应用内顶栏与页面图标切换并重启保留；系统程序坞图标需在 macOS 应用。",
	}
}

func applyPlatformAppIcon(_ []byte) error {
	return nil
}

func applyPlatformFinderIcon(_ []byte) (bool, bool) {
	return false, false
}

func showStandardAboutPanel() {}

func decodeImagePlatform(_ []byte) (*image.NRGBA, string) {
	return nil, errCodeIconInvalidFormat
}
