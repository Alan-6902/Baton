package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
)

const (
	appIconStateVersion    = 1
	defaultAppIconID       = "pixel-01"
	appIconModeBuiltin     = "builtin"
	appIconModeCustom      = "custom"
	appIconCustomID        = "custom"
	appIconDirName         = "app-icon"
	appIconStateFileName   = "selection.json"
	appIconCustomFileName  = "custom.png"
	appIconCurrentEndpoint = "/app-icon/current.png"
	appIconCustomEndpoint  = "/app-icon/custom.png"

	maxCustomIconFileBytes = 10 << 20 // 10 MiB
	minCustomIconDimension = 32
	maxCustomIconDimension = 8192
	maxCustomIconPixels    = 67_108_864 // 8192 * 8192
	normalizedIconSize     = 512

	errCodeIconInvalidFormat     = "icon-invalid-format"
	errCodeIconTooLarge          = "icon-too-large"
	errCodeIconInvalidDimensions = "icon-invalid-dimensions"
	errCodeIconDecodeFailed      = "icon-decode-failed"
	errCodeIconApplyFailed       = "icon-apply-failed"

	finderIconApplied     = "applied"
	finderIconDefault     = "default"
	finderIconFailed      = "failed"
	finderIconUnsupported = "unsupported"
)

var (
	iconRevisionPattern = regexp.MustCompile(`^[0-9a-f]{16}$`)

	builtinAppIcons = []builtinAppIconMeta{
		{ID: "pixel-01", Group: "pixel", Label: "像素指挥官 01", Default: true},
		{ID: "pixel-02", Group: "pixel", Label: "像素旗手 02"},
		{ID: "pixel-03", Group: "pixel", Label: "像素背影 03"},
		{ID: "pixel-04", Group: "pixel", Label: "像素金翼 04"},
		{ID: "pixel-05", Group: "pixel", Label: "像素晴空 05"},
		{ID: "pixel-06", Group: "pixel", Label: "像素极光 06"},
		{ID: "pixel-07", Group: "pixel", Label: "像素彗星 07"},
		{ID: "pixel-08", Group: "pixel", Label: "像素飞船 08"},
		{ID: "pixel-09", Group: "pixel", Label: "像素天梯 09"},
		{ID: "pixel-11", Group: "pixel", Label: "像素星涡 11"},
		{ID: "pixel-12", Group: "pixel", Label: "像素机甲 12"},
		{ID: "tech-01", Group: "tech", Label: "科技升格 01"},
		{ID: "tech-02", Group: "tech", Label: "科技核心 02"},
		{ID: "tech-03", Group: "tech", Label: "科技脉冲 03"},
		{ID: "tech-04", Group: "tech", Label: "科技光翼 04"},
		{ID: "tech-05", Group: "tech", Label: "科技跃迁 05"},
		{ID: "tech-09", Group: "tech", Label: "科技领航 09"},
		{ID: "tech-10", Group: "tech", Label: "科技引力 10"},
		{ID: "tech-11", Group: "tech", Label: "科技王座 11"},
		{ID: "tech-12", Group: "tech", Label: "科技信标 12"},
	}

	builtinAppIconIndex = buildBuiltinIconIndex()
)

type builtinAppIconMeta struct {
	ID      string
	Group   string
	Label   string
	Default bool
}

func buildBuiltinIconIndex() map[string]builtinAppIconMeta {
	idx := make(map[string]builtinAppIconMeta, len(builtinAppIcons))
	for _, item := range builtinAppIcons {
		idx[item.ID] = item
	}
	return idx
}

func isValidBuiltinIconID(id string) bool {
	_, ok := builtinAppIconIndex[id]
	return ok
}

func isValidAppIconSelectID(id string) bool {
	return id == appIconCustomID || isValidBuiltinIconID(id)
}

func builtinIconAssetPath(id string) string {
	return "/icons/" + id + ".png"
}

func builtinIconEmbedPath(id string) string {
	return "ui/icons/" + id + ".png"
}

type storedAppIconSelection struct {
	Version        int    `json:"version"`
	Mode           string `json:"mode"`
	IconID         string `json:"iconId"`
	CustomRevision string `json:"customRevision,omitempty"`
}

type appIconCapabilities struct {
	Platform                string
	SupportsRuntimeDockIcon bool
	BundleIconReadOnly      bool
	PlatformNotice          string
}

type appIconStatePayload struct {
	Mode                    string `json:"mode"`
	IconID                  string `json:"iconId"`
	DefaultIconID           string `json:"defaultIconId"`
	IsDefault               bool   `json:"isDefault"`
	HasCustom               bool   `json:"hasCustom"`
	Revision                string `json:"revision"`
	CustomRevision          string `json:"customRevision,omitempty"`
	PreviewPath             string `json:"previewPath"`
	CustomPreviewPath       string `json:"customPreviewPath,omitempty"`
	Platform                string `json:"platform"`
	SupportsRuntimeDockIcon bool   `json:"supportsRuntimeDockIcon"`
	BundleIconReadOnly      bool   `json:"bundleIconReadOnly"`
	FinderIcon              string `json:"finderIcon"`
	PlatformNotice          string `json:"platformNotice"`
}

type appIconActionPayload struct {
	Outcome string              `json:"outcome"`
	Notice  string              `json:"notice"`
	State   appIconStatePayload `json:"state"`
}

type appIconError struct {
	code string
}

func (e *appIconError) Error() string {
	return e.code
}

type appIconApplier func(pngBytes []byte) error
type appIconFinderApplier func(pngBytes []byte) (ok bool, supported bool)
type appIconFilePicker func() (path string, cancelled bool, err error)

type appIconManager struct {
	mu            sync.Mutex
	home          string
	assets        fs.FS
	applier       appIconApplier
	finderApplier appIconFinderApplier
	picker        appIconFilePicker
	caps          appIconCapabilities
	lastPNG       []byte
	lastRev       string
	finderIcon    string
	selected      storedAppIconSelection
}

func newAppIconManager(home string, assets fs.FS, applier appIconApplier, picker appIconFilePicker) *appIconManager {
	if applier == nil {
		applier = applyPlatformAppIcon
	}
	return &appIconManager{
		home:          home,
		assets:        assets,
		applier:       applier,
		finderApplier: applyPlatformFinderIcon,
		picker:        picker,
		caps:          platformIconCapabilities(),
		selected: storedAppIconSelection{
			Version: appIconStateVersion,
			Mode:    appIconModeBuiltin,
			IconID:  defaultAppIconID,
		},
	}
}

func (m *appIconManager) setPicker(picker appIconFilePicker) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.picker = picker
}

func (m *appIconManager) setApplier(applier appIconApplier) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if applier != nil {
		m.applier = applier
	}
}

func (m *appIconManager) setFinderApplier(applier appIconFinderApplier) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if applier != nil {
		m.finderApplier = applier
	}
}

func isValidFinderIconStatus(status string) bool {
	switch status {
	case finderIconApplied, finderIconDefault, finderIconFailed, finderIconUnsupported:
		return true
	default:
		return false
	}
}

func isDefaultAppIconSelection(sel storedAppIconSelection) bool {
	return sel.Mode == appIconModeBuiltin && sel.IconID == defaultAppIconID
}

func syncFinderIcon(applier appIconFinderApplier, isDefault bool, pngBytes []byte) string {
	if applier == nil {
		return finderIconUnsupported
	}
	var target []byte
	if !isDefault {
		target = append([]byte(nil), pngBytes...)
	}
	ok, supported := applier(target)
	if !supported {
		return finderIconUnsupported
	}
	if !ok {
		return finderIconFailed
	}
	if isDefault {
		return finderIconDefault
	}
	return finderIconApplied
}

func (m *appIconManager) iconDir() string {
	return filepath.Join(m.home, appIconDirName)
}

func (m *appIconManager) stateFilePath() string {
	return filepath.Join(m.iconDir(), appIconStateFileName)
}

func (m *appIconManager) customFilePath() string {
	return filepath.Join(m.iconDir(), appIconCustomFileName)
}

func revisionOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:8])
}

func (m *appIconManager) readBuiltinPNG(id string) ([]byte, error) {
	if !isValidBuiltinIconID(id) {
		return nil, &appIconError{code: errCodeIconDecodeFailed}
	}
	raw, err := fs.ReadFile(m.assets, builtinIconEmbedPath(id))
	if err != nil || len(raw) == 0 {
		return nil, &appIconError{code: errCodeIconDecodeFailed}
	}
	return raw, nil
}

func ensurePrivateDirOnly(dir string) error {
	if !filepath.IsAbs(dir) {
		return errUnsafeHome
	}
	if err := os.MkdirAll(dir, privateDirMode); err != nil {
		return errUnsafeHome
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != privateDirMode || !ownedByUser(info) {
		return errUnsafeHome
	}
	return nil
}

func ensurePrivateSubdir(home, dir string) error {
	if err := ensurePrivateDirOnly(home); err != nil {
		return err
	}
	return ensurePrivateDirOnly(dir)
}

func readSafePrivateFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !privateFile(info) {
		return nil, errUnsafeHome
	}
	if info.Size() <= 0 || info.Size() > maxBytes {
		return nil, errors.New("invalid-file-size")
	}
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || int64(len(data)) > maxBytes {
		return nil, errors.New("read-limit-exceeded")
	}
	return data, nil
}

func writePrivateFileAtomic(home, dir, targetPath string, content []byte) error {
	if err := ensurePrivateSubdir(home, dir); err != nil {
		return err
	}
	if info, err := os.Lstat(targetPath); err == nil {
		if !privateFile(info) {
			return errUnsafeHome
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errUnsafeHome
	}
	tmp, err := os.CreateTemp(dir, ".tmp-icon-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(privateFileMode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func isValidPNGBytes(data []byte) bool {
	if len(data) < 24 || !bytes.HasPrefix(data, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return false
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return false
	}
	return cfg.Width >= minCustomIconDimension && cfg.Width <= maxCustomIconDimension &&
		cfg.Height >= minCustomIconDimension && cfg.Height <= maxCustomIconDimension
}

func (m *appIconManager) loadPersistedLocked() (storedAppIconSelection, []byte, string) {
	fallback := storedAppIconSelection{
		Version: appIconStateVersion,
		Mode:    appIconModeBuiltin,
		IconID:  defaultAppIconID,
	}

	var customBytes []byte
	var customRev string
	if rawCustom, err := readSafePrivateFile(m.customFilePath(), maxCustomIconFileBytes); err == nil && isValidPNGBytes(rawCustom) {
		customBytes = rawCustom
		customRev = revisionOf(rawCustom)
		fallback.CustomRevision = customRev
	}

	rawState, err := readSafePrivateFile(m.stateFilePath(), 4096)
	if err != nil {
		return fallback, customBytes, customRev
	}
	var parsed storedAppIconSelection
	if json.Unmarshal(rawState, &parsed) != nil || parsed.Version != appIconStateVersion {
		return fallback, customBytes, customRev
	}
	parsed.CustomRevision = customRev

	switch parsed.Mode {
	case appIconModeCustom:
		if len(customBytes) > 0 && parsed.IconID == appIconCustomID {
			return parsed, customBytes, customRev
		}
		return fallback, customBytes, customRev
	case appIconModeBuiltin:
		if isValidBuiltinIconID(parsed.IconID) {
			return parsed, customBytes, customRev
		}
		return fallback, customBytes, customRev
	default:
		return fallback, customBytes, customRev
	}
}

func (m *appIconManager) activePNGForSelectionLocked(sel storedAppIconSelection, customBytes []byte) ([]byte, storedAppIconSelection, error) {
	if sel.Mode == appIconModeCustom && len(customBytes) > 0 {
		return customBytes, sel, nil
	}
	id := sel.IconID
	if !isValidBuiltinIconID(id) {
		id = defaultAppIconID
	}
	raw, err := m.readBuiltinPNG(id)
	if err != nil {
		return nil, sel, err
	}
	sel.Mode = appIconModeBuiltin
	sel.IconID = id
	return raw, sel, nil
}

func (m *appIconManager) buildStatePayloadLocked(sel storedAppIconSelection, activePNG []byte, customRev string) appIconStatePayload {
	rev := revisionOf(activePNG)
	hasCustom := customRev != ""
	previewPath := builtinIconAssetPath(sel.IconID)
	if sel.Mode == appIconModeCustom {
		previewPath = appIconCustomEndpoint + "?v=" + customRev
	}
	finderIcon := m.finderIcon
	if !isValidFinderIconStatus(finderIcon) {
		if m.caps.BundleIconReadOnly {
			finderIcon = finderIconUnsupported
		} else {
			finderIcon = finderIconDefault
		}
	}
	payload := appIconStatePayload{
		Mode:                    sel.Mode,
		IconID:                  sel.IconID,
		DefaultIconID:           defaultAppIconID,
		IsDefault:               isDefaultAppIconSelection(sel),
		HasCustom:               hasCustom,
		Revision:                rev,
		PreviewPath:             previewPath,
		Platform:                m.caps.Platform,
		SupportsRuntimeDockIcon: m.caps.SupportsRuntimeDockIcon,
		BundleIconReadOnly:      m.caps.BundleIconReadOnly,
		FinderIcon:              finderIcon,
		PlatformNotice:          m.caps.PlatformNotice,
	}
	if hasCustom {
		payload.CustomRevision = customRev
		payload.CustomPreviewPath = appIconCustomEndpoint + "?v=" + customRev
	}
	return payload
}

// InitialIconBytes 在应用启动时读取并同步持久化图标（损坏时安全回退到默认原图），供启动选项和 Dock 同步使用。
func (m *appIconManager) InitialIconBytes() []byte {
	m.mu.Lock()
	defer m.mu.Unlock()
	sel, customBytes, _ := m.loadPersistedLocked()
	pngBytes, normalizedSel, err := m.activePNGForSelectionLocked(sel, customBytes)
	if err != nil {
		return nil
	}
	m.selected = normalizedSel
	m.lastPNG = pngBytes
	m.lastRev = revisionOf(pngBytes)
	return append([]byte(nil), pngBytes...)
}

// ApplyCurrentIcon 将当前生效图标应用到运行期系统图标（如 macOS Dock / 切换器）并同步应用包访达图标。
func (m *appIconManager) ApplyCurrentIcon() error {
	m.mu.Lock()
	sel, customBytes, _ := m.loadPersistedLocked()
	pngBytes, normalizedSel, err := m.activePNGForSelectionLocked(sel, customBytes)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	rev := revisionOf(pngBytes)
	m.selected = normalizedSel
	m.lastPNG = pngBytes
	m.lastRev = rev
	applier := m.applier
	finderApplier := m.finderApplier
	isDefault := isDefaultAppIconSelection(normalizedSel)
	copyBytes := append([]byte(nil), pngBytes...)
	m.mu.Unlock()

	if applier != nil {
		if dockErr := applier(copyBytes); dockErr != nil {
			return dockErr
		}
	}
	finderStatus := syncFinderIcon(finderApplier, isDefault, copyBytes)
	m.mu.Lock()
	if m.selected == normalizedSel && m.lastRev == rev {
		m.finderIcon = finderStatus
	}
	m.mu.Unlock()
	return nil
}

// State 返回当前持久化的应用图标状态投影（无敏感路径）。
func (m *appIconManager) State() (appIconStatePayload, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sel, customBytes, customRev := m.loadPersistedLocked()
	pngBytes, normalizedSel, err := m.activePNGForSelectionLocked(sel, customBytes)
	if err != nil {
		return appIconStatePayload{}, err
	}
	m.selected = normalizedSel
	m.lastPNG = pngBytes
	m.lastRev = revisionOf(pngBytes)
	return m.buildStatePayloadLocked(normalizedSel, pngBytes, customRev), nil
}

// ReadCurrentPNG 返回当前生效图标的 PNG 字节与版本号，供同源只读路由使用。
func (m *appIconManager) ReadCurrentPNG() ([]byte, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sel, customBytes, _ := m.loadPersistedLocked()
	pngBytes, normalizedSel, err := m.activePNGForSelectionLocked(sel, customBytes)
	if err != nil {
		return nil, "", err
	}
	m.selected = normalizedSel
	m.lastPNG = pngBytes
	m.lastRev = revisionOf(pngBytes)
	return append([]byte(nil), pngBytes...), m.lastRev, nil
}

// ReadCustomPNG 返回已保存的本机自定义图标 PNG（未上传时返回 os.ErrNotExist）。
func (m *appIconManager) ReadCustomPNG() ([]byte, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	raw, err := readSafePrivateFile(m.customFilePath(), maxCustomIconFileBytes)
	if err != nil {
		return nil, "", err
	}
	if !isValidPNGBytes(raw) {
		return nil, "", &appIconError{code: errCodeIconDecodeFailed}
	}
	return raw, revisionOf(raw), nil
}

func (m *appIconManager) saveSelectionLocked(sel storedAppIconSelection) error {
	encoded, err := json.MarshalIndent(sel, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	return writePrivateFileAtomic(m.home, m.iconDir(), m.stateFilePath(), encoded)
}

func (m *appIconManager) finishFinderSync(
	applier appIconFinderApplier,
	nextSel storedAppIconSelection,
	targetPNG []byte,
	rev string,
	customRev string,
	outcome string,
	notice string,
	failedNotice string,
) appIconActionPayload {
	finderStatus := syncFinderIcon(applier, isDefaultAppIconSelection(nextSel), targetPNG)
	m.mu.Lock()
	if m.selected == nextSel && m.lastRev == rev {
		m.finderIcon = finderStatus
	}
	state := m.buildStatePayloadLocked(nextSel, targetPNG, customRev)
	m.mu.Unlock()
	state.FinderIcon = finderStatus
	if finderStatus == finderIconFailed {
		notice = failedNotice
	}
	return appIconActionPayload{
		Outcome: outcome,
		Notice:  notice,
		State:   state,
	}
}

// Select 切换到指定内置图标或已保存的自定义图标。
func (m *appIconManager) Select(iconID string) (appIconActionPayload, error) {
	var (
		nextSel            storedAppIconSelection
		targetPNG          []byte
		rev                string
		customRev          string
		notice             string
		failedFinderNotice string
		finderApplier      appIconFinderApplier
	)
	if err := func() error {
		m.mu.Lock()
		defer m.mu.Unlock()

		_, customBytes, curCustomRev := m.loadPersistedLocked()
		customRev = curCustomRev

		if iconID == appIconCustomID {
			if len(customBytes) == 0 {
				return &appIconError{code: errCodeIconDecodeFailed}
			}
			nextSel = storedAppIconSelection{
				Version:        appIconStateVersion,
				Mode:           appIconModeCustom,
				IconID:         appIconCustomID,
				CustomRevision: customRev,
			}
			targetPNG = customBytes
			notice = "已切换为本机自定义应用图标，重启后仍会保留。"
			failedFinderNotice = "已切换为本机自定义应用图标，但访达图标写入失败，重启后会自动重试。"
		} else {
			meta, ok := builtinAppIconIndex[iconID]
			if !ok {
				return errBridgeRejected
			}
			raw, err := m.readBuiltinPNG(iconID)
			if err != nil {
				return err
			}
			nextSel = storedAppIconSelection{
				Version:        appIconStateVersion,
				Mode:           appIconModeBuiltin,
				IconID:         iconID,
				CustomRevision: customRev,
			}
			targetPNG = raw
			notice = "已切换为内置图标「" + meta.Label + "」，重启后仍会保留。"
			failedFinderNotice = "已切换为内置图标「" + meta.Label + "」，但访达图标写入失败，重启后会自动重试。"
		}

		// 先在平台应用，再原子落盘；若落盘失败则回滚平台图标，确保任何失败都保留原选择。
		prevSel, prevCustomBytes, _ := m.loadPersistedLocked()
		prevPNG, _, _ := m.activePNGForSelectionLocked(prevSel, prevCustomBytes)
		if m.applier != nil {
			if err := m.applier(append([]byte(nil), targetPNG...)); err != nil {
				return &appIconError{code: errCodeIconApplyFailed}
			}
		}
		if err := m.saveSelectionLocked(nextSel); err != nil {
			if m.applier != nil && len(prevPNG) > 0 {
				_ = m.applier(append([]byte(nil), prevPNG...))
			}
			return &appIconError{code: errCodeIconApplyFailed}
		}
		rev = revisionOf(targetPNG)
		m.selected = nextSel
		m.lastPNG = targetPNG
		m.lastRev = rev
		finderApplier = m.finderApplier
		return nil
	}(); err != nil {
		return appIconActionPayload{}, err
	}
	return m.finishFinderSync(finderApplier, nextSel, targetPNG, rev, customRev, "applied", notice, failedFinderNotice), nil
}

// Reset 恢复默认内置原图（pixel-01），同时保留已上传的自定义图以便需要时切回。
func (m *appIconManager) Reset() (appIconActionPayload, error) {
	var (
		nextSel       storedAppIconSelection
		raw           []byte
		rev           string
		customRev     string
		finderApplier appIconFinderApplier
	)
	if err := func() error {
		m.mu.Lock()
		defer m.mu.Unlock()

		prevSel, prevCustomBytes, curCustomRev := m.loadPersistedLocked()
		customRev = curCustomRev
		prevPNG, _, _ := m.activePNGForSelectionLocked(prevSel, prevCustomBytes)
		loadedRaw, err := m.readBuiltinPNG(defaultAppIconID)
		if err != nil {
			return err
		}
		raw = loadedRaw
		nextSel = storedAppIconSelection{
			Version:        appIconStateVersion,
			Mode:           appIconModeBuiltin,
			IconID:         defaultAppIconID,
			CustomRevision: customRev,
		}
		if m.applier != nil {
			if err := m.applier(append([]byte(nil), raw...)); err != nil {
				return &appIconError{code: errCodeIconApplyFailed}
			}
		}
		if err := m.saveSelectionLocked(nextSel); err != nil {
			if m.applier != nil && len(prevPNG) > 0 {
				_ = m.applier(append([]byte(nil), prevPNG...))
			}
			return &appIconError{code: errCodeIconApplyFailed}
		}
		rev = revisionOf(raw)
		m.selected = nextSel
		m.lastPNG = raw
		m.lastRev = rev
		finderApplier = m.finderApplier
		return nil
	}(); err != nil {
		return appIconActionPayload{}, err
	}
	return m.finishFinderSync(
		finderApplier,
		nextSel,
		raw,
		rev,
		customRev,
		"reset",
		"已恢复默认原图（像素指挥官 01），重启后仍会保留。",
		"已恢复默认原图（像素指挥官 01），但访达图标写入失败，重启后会自动重试。",
	), nil
}

// Upload 调用系统文件选择器选择本地图片，只读导入、校验并保存为私有副本；取消或失败保留原选择。
func (m *appIconManager) Upload() (appIconActionPayload, error) {
	m.mu.Lock()
	picker := m.picker
	m.mu.Unlock()
	if picker == nil {
		return appIconActionPayload{}, &appIconError{code: errCodeIconApplyFailed}
	}
	chosenPath, cancelled, err := picker()
	if err != nil {
		return appIconActionPayload{}, &appIconError{code: errCodeIconApplyFailed}
	}
	if cancelled || chosenPath == "" {
		state, stateErr := m.State()
		if stateErr != nil {
			return appIconActionPayload{}, stateErr
		}
		return appIconActionPayload{
			Outcome: "cancelled",
			Notice:  "已取消选择图片，保留当前应用图标。",
			State:   state,
		}, nil
	}
	return m.ImportCustomFile(chosenPath)
}

// ImportCustomFile 只读读取本地图片文件，校验格式、体积与解码尺寸，保留透明度并落盘到私有目录。
func (m *appIconManager) ImportCustomFile(srcPath string) (appIconActionPayload, error) {
	raw, errCode := readUploadSourceBytes(srcPath)
	if errCode != "" {
		return appIconActionPayload{}, &appIconError{code: errCode}
	}
	normalizedPNG, errCode := normalizeCustomIconPNG(raw)
	if errCode != "" {
		return appIconActionPayload{}, &appIconError{code: errCode}
	}

	var (
		nextSel       storedAppIconSelection
		customRev     string
		finderApplier appIconFinderApplier
	)
	if err := func() error {
		m.mu.Lock()
		defer m.mu.Unlock()

		prevSel, prevCustomBytes, _ := m.loadPersistedLocked()
		prevPNG, _, _ := m.activePNGForSelectionLocked(prevSel, prevCustomBytes)

		if m.applier != nil {
			if err := m.applier(append([]byte(nil), normalizedPNG...)); err != nil {
				return &appIconError{code: errCodeIconApplyFailed}
			}
		}
		if err := writePrivateFileAtomic(m.home, m.iconDir(), m.customFilePath(), normalizedPNG); err != nil {
			if m.applier != nil && len(prevPNG) > 0 {
				_ = m.applier(append([]byte(nil), prevPNG...))
			}
			return &appIconError{code: errCodeIconApplyFailed}
		}
		customRev = revisionOf(normalizedPNG)
		nextSel = storedAppIconSelection{
			Version:        appIconStateVersion,
			Mode:           appIconModeCustom,
			IconID:         appIconCustomID,
			CustomRevision: customRev,
		}
		if err := m.saveSelectionLocked(nextSel); err != nil {
			// 回滚 custom.png 或移除新写入的 custom.png，并恢复平台图标。
			if len(prevCustomBytes) > 0 {
				_ = writePrivateFileAtomic(m.home, m.iconDir(), m.customFilePath(), prevCustomBytes)
			} else {
				_ = os.Remove(m.customFilePath())
			}
			if m.applier != nil && len(prevPNG) > 0 {
				_ = m.applier(append([]byte(nil), prevPNG...))
			}
			return &appIconError{code: errCodeIconApplyFailed}
		}
		m.selected = nextSel
		m.lastPNG = normalizedPNG
		m.lastRev = customRev
		finderApplier = m.finderApplier
		return nil
	}(); err != nil {
		return appIconActionPayload{}, err
	}
	return m.finishFinderSync(
		finderApplier,
		nextSel,
		normalizedPNG,
		customRev,
		customRev,
		"applied",
		"已保存并应用自定义图标（本机私有副本，不依赖原文件，重启保留）。",
		"已保存并应用自定义图标，但访达图标写入失败，重启后会自动重试。",
	), nil
}

func readUploadSourceBytes(srcPath string) ([]byte, string) {
	f, err := os.Open(srcPath)
	if err != nil {
		return nil, errCodeIconDecodeFailed
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errCodeIconInvalidFormat
	}
	if info.Size() <= 0 {
		return nil, errCodeIconInvalidFormat
	}
	if info.Size() > maxCustomIconFileBytes {
		return nil, errCodeIconTooLarge
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxCustomIconFileBytes+1))
	if err != nil {
		return nil, errCodeIconDecodeFailed
	}
	if len(raw) == 0 {
		return nil, errCodeIconInvalidFormat
	}
	if len(raw) > maxCustomIconFileBytes {
		return nil, errCodeIconTooLarge
	}
	return raw, ""
}

// detectAllowedImageFormat 基于真实文件头魔数识别图片格式，拒绝脚本、SVG、PDF、伪造扩展名等非法输入。
func detectAllowedImageFormat(raw []byte) string {
	if len(raw) < 12 {
		return ""
	}
	if bytes.HasPrefix(raw, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "png"
	}
	if raw[0] == 0xff && raw[1] == 0xd8 && raw[2] == 0xff {
		return "jpeg"
	}
	if bytes.HasPrefix(raw, []byte("GIF87a")) || bytes.HasPrefix(raw, []byte("GIF89a")) {
		return "gif"
	}
	if bytes.HasPrefix(raw, []byte("RIFF")) && bytes.Equal(raw[8:12], []byte("WEBP")) {
		return "webp"
	}
	if bytes.HasPrefix(raw, []byte{'I', 'I', 0x2a, 0x00}) || bytes.HasPrefix(raw, []byte{'M', 'M', 0x00, 0x2a}) {
		return "tiff"
	}
	if bytes.HasPrefix(raw, []byte("icns")) {
		return "icns"
	}
	if raw[0] == 'B' && raw[1] == 'M' {
		return "bmp"
	}
	return ""
}

func validateIconDimensions(w, h int) string {
	if w < minCustomIconDimension || h < minCustomIconDimension ||
		w > maxCustomIconDimension || h > maxCustomIconDimension ||
		int64(w)*int64(h) > maxCustomIconPixels {
		return errCodeIconInvalidDimensions
	}
	return ""
}

func normalizeCustomIconPNG(raw []byte) ([]byte, string) {
	if len(raw) == 0 {
		return nil, errCodeIconInvalidFormat
	}
	if len(raw) > maxCustomIconFileBytes {
		return nil, errCodeIconTooLarge
	}
	format := detectAllowedImageFormat(raw)
	if format == "" {
		return nil, errCodeIconInvalidFormat
	}

	var decoded *image.NRGBA
	var errCode string

	// 优先用 Go 标准库安全解码 PNG/JPEG/GIF（先 DecodeConfig 防炸弹），其他格式（如 WebP/TIFF/ICNS/BMP）交由平台原生解码器。
	if format == "png" || format == "jpeg" || format == "gif" {
		decoded, errCode = decodeImageStdlib(raw)
	} else {
		decoded, errCode = decodeImagePlatform(raw)
	}
	if errCode != "" {
		return nil, errCode
	}

	canvas := renderNormalizedIconCanvas(decoded, normalizedIconSize)
	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	if err := enc.Encode(&out, canvas); err != nil {
		return nil, errCodeIconDecodeFailed
	}
	return out.Bytes(), ""
}

func decodeImageStdlib(raw []byte) (*image.NRGBA, string) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, errCodeIconDecodeFailed
	}
	if dimErr := validateIconDimensions(cfg.Width, cfg.Height); dimErr != "" {
		return nil, dimErr
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, errCodeIconDecodeFailed
	}
	return imageToNRGBA(img), ""
}

func imageToNRGBA(src image.Image) *image.NRGBA {
	if nrgba, ok := src.(*image.NRGBA); ok {
		b := nrgba.Bounds()
		if b.Min.X == 0 && b.Min.Y == 0 {
			return nrgba
		}
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			dst.SetNRGBA(x, y, color.NRGBAModel.Convert(src.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA))
		}
	}
	return dst
}

// renderNormalizedIconCanvas 保留完整 Alpha 通道，将任意尺寸图像等比居中绘制到正方形透明画布（contain）。
func renderNormalizedIconCanvas(src *image.NRGBA, size int) *image.NRGBA {
	sw, sh := src.Bounds().Dx(), src.Bounds().Dy()
	if sw == size && sh == size {
		return src
	}
	scale := float64(size) / float64(max(sw, sh))
	dw := max(1, int(math.Round(float64(sw)*scale)))
	dh := max(1, int(math.Round(float64(sh)*scale)))
	if dw > size {
		dw = size
	}
	if dh > size {
		dh = size
	}
	scaled := resampleNRGBAPremultiplied(src, dw, dh)
	if dw == size && dh == size {
		return scaled
	}
	canvas := image.NewNRGBA(image.Rect(0, 0, size, size))
	ox := (size - dw) / 2
	oy := (size - dh) / 2
	for y := 0; y < dh; y++ {
		srcRow := scaled.Pix[y*scaled.Stride : y*scaled.Stride+dw*4]
		dstOff := (oy+y)*canvas.Stride + ox*4
		copy(canvas.Pix[dstOff:dstOff+dw*4], srcRow)
	}
	return canvas
}

// resampleNRGBAPremultiplied 在预乘 Alpha 空间缩放图像（缩小时区域加权平均，放大时双线性插值），避免透明边缘黑边。
func resampleNRGBAPremultiplied(src *image.NRGBA, dw, dh int) *image.NRGBA {
	sw, sh := src.Bounds().Dx(), src.Bounds().Dy()
	dst := image.NewNRGBA(image.Rect(0, 0, dw, dh))
	sxScale := float64(sw) / float64(dw)
	syScale := float64(sh) / float64(dh)

	if dw < sw || dh < sh {
		for y := 0; y < dh; y++ {
			y0 := float64(y) * syScale
			y1 := float64(y+1) * syScale
			iy0 := max(0, int(math.Floor(y0)))
			iy1 := min(sh-1, int(math.Ceil(y1))-1)
			if iy1 < iy0 {
				iy1 = iy0
			}
			for x := 0; x < dw; x++ {
				x0 := float64(x) * sxScale
				x1 := float64(x+1) * sxScale
				ix0 := max(0, int(math.Floor(x0)))
				ix1 := min(sw-1, int(math.Ceil(x1))-1)
				if ix1 < ix0 {
					ix1 = ix0
				}
				var sumR, sumG, sumB, sumA, sumW float64
				for sy := iy0; sy <= iy1; sy++ {
					wy := math.Min(float64(sy+1), y1) - math.Max(float64(sy), y0)
					if wy <= 0 {
						wy = 1
					}
					rowOff := sy * src.Stride
					for sx := ix0; sx <= ix1; sx++ {
						wx := math.Min(float64(sx+1), x1) - math.Max(float64(sx), x0)
						if wx <= 0 {
							wx = 1
						}
						w := wx * wy
						off := rowOff + sx*4
						a := float64(src.Pix[off+3]) / 255.0
						sumR += float64(src.Pix[off]) * a * w
						sumG += float64(src.Pix[off+1]) * a * w
						sumB += float64(src.Pix[off+2]) * a * w
						sumA += a * w
						sumW += w
					}
				}
				dOff := y*dst.Stride + x*4
				if sumW <= 0 || sumA <= 1e-6 {
					continue
				}
				outA := sumA / sumW
				dst.Pix[dOff] = clampByte(math.Round(sumR / sumA))
				dst.Pix[dOff+1] = clampByte(math.Round(sumG / sumA))
				dst.Pix[dOff+2] = clampByte(math.Round(sumB / sumA))
				dst.Pix[dOff+3] = clampByte(math.Round(outA * 255.0))
			}
		}
		return dst
	}

	// 双线性插值（放大或等尺寸）
	for y := 0; y < dh; y++ {
		fy := (float64(y)+0.5)*syScale - 0.5
		if fy < 0 {
			fy = 0
		}
		if fy > float64(sh-1) {
			fy = float64(sh - 1)
		}
		y0 := int(math.Floor(fy))
		y1 := min(sh-1, y0+1)
		ty := fy - float64(y0)
		for x := 0; x < dw; x++ {
			fx := (float64(x)+0.5)*sxScale - 0.5
			if fx < 0 {
				fx = 0
			}
			if fx > float64(sw-1) {
				fx = float64(sw - 1)
			}
			x0 := int(math.Floor(fx))
			x1 := min(sw-1, x0+1)
			tx := fx - float64(x0)

			weights := [4]float64{
				(1 - tx) * (1 - ty),
				tx * (1 - ty),
				(1 - tx) * ty,
				tx * ty,
			}
			coords := [4][2]int{{x0, y0}, {x1, y0}, {x0, y1}, {x1, y1}}
			var sumR, sumG, sumB, sumA float64
			for i := 0; i < 4; i++ {
				off := coords[i][1]*src.Stride + coords[i][0]*4
				w := weights[i]
				a := float64(src.Pix[off+3]) / 255.0
				sumR += float64(src.Pix[off]) * a * w
				sumG += float64(src.Pix[off+1]) * a * w
				sumB += float64(src.Pix[off+2]) * a * w
				sumA += a * w
			}
			dOff := y*dst.Stride + x*4
			if sumA <= 1e-6 {
				continue
			}
			dst.Pix[dOff] = clampByte(math.Round(sumR / sumA))
			dst.Pix[dOff+1] = clampByte(math.Round(sumG / sumA))
			dst.Pix[dOff+2] = clampByte(math.Round(sumB / sumA))
			dst.Pix[dOff+3] = clampByte(math.Round(sumA * 255.0))
		}
	}
	return dst
}

func clampByte(v float64) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

func currentRuntimePlatform() string {
	return runtime.GOOS
}

func isAppIconAction(action string) bool {
	switch action {
	case actionAppIconState, actionAppIconSelect, actionAppIconUpload, actionAppIconReset:
		return true
	default:
		return false
	}
}

func (b *Bridge) handleLocalAppIcon(req parsedWindowRequest) ([]byte, error) {
	var (
		data any
		err  error
	)
	switch req.action {
	case actionAppIconState:
		data, err = b.iconManager.State()
	case actionAppIconSelect:
		data, err = b.iconManager.Select(req.iconID)
	case actionAppIconUpload:
		data, err = b.iconManager.Upload()
	case actionAppIconReset:
		data, err = b.iconManager.Reset()
	default:
		return nil, errBridgeRejected
	}
	if err != nil {
		var iconErr *appIconError
		if errors.As(err, &iconErr) && allowedErrorCodes[iconErr.code] {
			return json.Marshal(actionErrorReply{
				Version:   ipcVersion,
				RequestID: req.id,
				OK:        false,
				Code:      iconErr.code,
			})
		}
		if errors.Is(err, errBridgeRejected) {
			return nil, errBridgeRejected
		}
		return json.Marshal(actionErrorReply{
			Version:   ipcVersion,
			RequestID: req.id,
			OK:        false,
			Code:      errCodeIconApplyFailed,
		})
	}
	raw, marshalErr := json.Marshal(data)
	if marshalErr != nil {
		return nil, errServiceUnavailable
	}
	projected, ok := verifyAndProjectResponse(req, raw)
	if !ok {
		return nil, errServiceUnavailable
	}
	return json.Marshal(actionDataReply{
		Version:   ipcVersion,
		RequestID: req.id,
		OK:        true,
		Data:      projected,
	})
}

func isValidIconPreviewPath(p string) bool {
	if strings.HasPrefix(p, "/icons/") && strings.HasSuffix(p, ".png") {
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/icons/"), ".png")
		return isValidBuiltinIconID(id)
	}
	if strings.HasPrefix(p, appIconCustomEndpoint+"?v=") {
		rev := strings.TrimPrefix(p, appIconCustomEndpoint+"?v=")
		return iconRevisionPattern.MatchString(rev)
	}
	return false
}

func verifyAppIconStateMap(data map[string]json.RawMessage) bool {
	if !hasOnlyAllowedKeys(
		data,
		[]string{
			"mode", "iconId", "defaultIconId", "isDefault", "hasCustom",
			"revision", "previewPath", "platform",
			"supportsRuntimeDockIcon", "bundleIconReadOnly", "finderIcon", "platformNotice",
		},
		[]string{"customRevision", "customPreviewPath"},
	) {
		return false
	}
	if hasForbiddenSecretOrPath(data) {
		return false
	}
	mode := jsonString(data["mode"])
	iconID := jsonString(data["iconId"])
	defaultID := jsonString(data["defaultIconId"])
	isDefault, okDef := jsonBoolExact(data["isDefault"])
	hasCustom, okHas := jsonBoolExact(data["hasCustom"])
	_, okDock := jsonBoolExact(data["supportsRuntimeDockIcon"])
	_, okRO := jsonBoolExact(data["bundleIconReadOnly"])
	finderIcon := jsonString(data["finderIcon"])
	rev := jsonString(data["revision"])
	preview := jsonString(data["previewPath"])
	platform := jsonString(data["platform"])
	if !okDef || !okHas || !okDock || !okRO {
		return false
	}
	if !isValidFinderIconStatus(finderIcon) {
		return false
	}
	if defaultID != defaultAppIconID || !iconRevisionPattern.MatchString(rev) || !isValidIconPreviewPath(preview) {
		return false
	}
	if platform != "darwin" && platform != "linux" && platform != "windows" {
		return false
	}
	if !isSafeDisplayString(data["platformNotice"]) {
		return false
	}
	switch mode {
	case appIconModeBuiltin:
		if !isValidBuiltinIconID(iconID) || isDefault != (iconID == defaultAppIconID) || preview != builtinIconAssetPath(iconID) {
			return false
		}
	case appIconModeCustom:
		if iconID != appIconCustomID || isDefault || !hasCustom || !strings.HasPrefix(preview, appIconCustomEndpoint+"?v=") {
			return false
		}
	default:
		return false
	}
	if rawCustRev, has := data["customRevision"]; has {
		if !hasCustom || !iconRevisionPattern.MatchString(jsonString(rawCustRev)) {
			return false
		}
	} else if hasCustom {
		return false
	}
	if rawCustPrev, has := data["customPreviewPath"]; has {
		cp := jsonString(rawCustPrev)
		if !hasCustom || !strings.HasPrefix(cp, appIconCustomEndpoint+"?v=") || !isValidIconPreviewPath(cp) {
			return false
		}
	} else if hasCustom {
		return false
	}
	return true
}

func verifyAppIconActionMap(data map[string]json.RawMessage) bool {
	if !hasKeys(data, "outcome", "notice", "state") || hasForbiddenSecretOrPath(data) {
		return false
	}
	outcome := jsonString(data["outcome"])
	if outcome != "applied" && outcome != "reset" && outcome != "cancelled" {
		return false
	}
	if !isSafeDisplayString(data["notice"]) {
		return false
	}
	var st map[string]json.RawMessage
	if json.Unmarshal(data["state"], &st) != nil || st == nil {
		return false
	}
	return verifyAppIconStateMap(st)
}

func isValidIconQuery(rawQuery string) bool {
	if rawQuery == "" {
		return true
	}
	if !strings.HasPrefix(rawQuery, "v=") {
		return false
	}
	return iconRevisionPattern.MatchString(strings.TrimPrefix(rawQuery, "v="))
}

// serveAppIconAsset 为窗口提供同源只读的当前生效图标与自定义图标预览，保持 CSP img-src 'self' 且零路径穿越风险。
func serveAppIconAsset(icons *appIconManager, w http.ResponseWriter, r *http.Request) bool {
	if icons == nil {
		return false
	}
	if r.URL.Path != appIconCurrentEndpoint && r.URL.Path != appIconCustomEndpoint {
		return false
	}
	if (r.Method != http.MethodGet && r.Method != http.MethodHead) || !isValidIconQuery(r.URL.RawQuery) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return true
	}
	var (
		pngBytes []byte
		err      error
	)
	if r.URL.Path == appIconCurrentEndpoint {
		pngBytes, _, err = icons.ReadCurrentPNG()
	} else {
		pngBytes, _, err = icons.ReadCustomPNG()
	}
	if err != nil || len(pngBytes) == 0 {
		http.NotFound(w, r)
		return true
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodGet {
		_, _ = w.Write(pngBytes)
	}
	return true
}

