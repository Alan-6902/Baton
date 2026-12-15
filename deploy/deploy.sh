#!/usr/bin/env bash
# Baton 本地离线打包与安装脚本（macOS arm64）
#
# 功能说明：
#   1. 可从任意目录执行，按脚本自身真实路径自动定位所属 Baton 仓库。
#   2. 始终使用当前本地最新源码（含未提交改动，不拉取远端、不联网、不自动装依赖）
#      调用现有打包器 scripts/workbench/package.mjs 在独占隔离目录重新构建 Baton.app。
#   3. 先对新包执行完整离线只读校验，确认结构、版本、依赖锁、许可与路径隔离无误后再安装。
#   4. 默认安装到 /Applications/Baton.app，也支持通过 --target-dir 指定受控安装目录。
#   5. 安全护栏：拒绝软链、错身份旧包与不安全路径；并发目录加锁防互踩；新包就绪后请求目标应用和后台服务退出；
#      无目录写权限仅提示用户、不自动提权；替换失败自动保留或回退旧版，替换成功将旧版移入废纸篓。
#   6. 无论成功、失败或被信号中断，仅将本次生成的中间产物移入废纸篓（不使用 rm），不改动已有 build/、dist/ 与缓存，
#      并明确报告所有移入废纸篓的去向。
#   7. 绝不启动 App、不签名、不公证、不发布、不绕过系统安全策略。

set -euo pipefail
umask 022

readonly APP_NAME="Baton.app"
readonly EXECUTABLE_NAME="Baton"
readonly MANIFEST_NAME="Baton.app.manifest.json"
readonly DEFAULT_TARGET_DIR="/Applications"
readonly MIN_NODE_MAJOR=26

readonly TOOL_PLUTIL="/usr/bin/plutil"
readonly TOOL_LIPO="/usr/bin/lipo"
readonly TOOL_CODESIGN="/usr/bin/codesign"
readonly TOOL_TRASH="/usr/bin/trash"
readonly TOOL_PERL="/usr/bin/perl"
readonly TOOL_MKTEMP="/usr/bin/mktemp"
readonly TOOL_PS="/bin/ps"
readonly TOOL_LSOF="/usr/sbin/lsof"
readonly TOOL_ENV="/usr/bin/env"
readonly TOOL_STAT="/usr/bin/stat"
readonly TOOL_CP="/bin/cp"
readonly TOOL_MV="/bin/mv"
readonly TOOL_CHMOD="/bin/chmod"
readonly TOOL_MKDIR="/bin/mkdir"

# 运行态变量（供清理与信号中断安全回退使用）
CALLER_PWD="$(pwd -P)"
REPO_ROOT=""
NODE_BIN=""
NODE_VERSION_ACTUAL=""
GO_BIN=""
HOST_GOMODCACHE=""
LOCK_BUNDLE_ID=""
LOCK_ARCH=""
LOCK_MIN_OS=""
LOCK_NODE_SOURCE=""
LOCK_NODE_VERSION=""
LOCK_GO_VERSION=""

TARGET_DIR=""
TARGET_DIR_REAL=""
TARGET_APP=""
TARGET_APP_REAL=""
HAS_EXISTING_APP=0
EXISTING_APP_VERSION=""
NEW_APP_VERSION=""

WORK_DIR=""
BUILD_OUT_DIR=""
BUILD_GOCACHE=""
BUILD_GOPATH=""
BUILD_TMPDIR=""
BUILT_APP=""
INSTALL_STAGING=""
BACKUP_APP=""
LOCK_HELD=0
ACTIVE_CHILD_PID=""
CLEANUP_DONE=0
TRASH_SEQ=0
RUN_TOKEN=""
TRASH_RECORDS=()

usage() {
  cat <<'EOF'
用法：
  deploy/deploy.sh [--target-dir <安装目录>]
  deploy/deploy.sh --help

说明：
  - 不传参数时默认安装到 /Applications/Baton.app。
  - 使用 --target-dir <目录> 可安装到指定的已存在目录（目标为 <目录>/Baton.app），便于离线验证。
  - 每次都会在独占临时目录中按当前本地最新源码重新打包，不复用旧包，不动仓库已有 build/ 与 dist/。
  - 新包校验并暂存后，自动请求当前用户在目标位置运行的 Baton 主程序和后台服务依次退出。
  - 身份无法确认或退出超时则中止更新，保留旧包；不强退、不自动启动 App、不签名、不提权。
  - 结束或中断时仅将本次生成的中间产物（以及被成功替换的旧版）移入废纸篓，并输出去向。
EOF
}

log_info() {
  printf '[Baton 部署] %s\n' "$*"
}

log_warn() {
  printf '[Baton 部署][警告] %s\n' "$*" >&2
}

log_error() {
  printf '[Baton 部署][错误] %s\n' "$*" >&2
}

die() {
  log_error "$*"
  exit 1
}

die_usage() {
  log_error "$*"
  printf '\n' >&2
  usage >&2
  exit 2
}

init_run_token() {
  local rand_part
  rand_part="$(printf '%04x%04x' "$RANDOM" "$RANDOM")"
  RUN_TOKEN="$(date +%Y%m%d-%H%M%S).$$.${rand_part}"
}

resolve_script_dir() {
  local src="$1"
  local dir target
  while [ -L "$src" ]; do
    dir="$(cd -P "$(dirname "$src")" && pwd -P)"
    target="$(readlink "$src")"
    case "$target" in
      /*) src="$target" ;;
      *) src="${dir}/${target}" ;;
    esac
  done
  cd -P "$(dirname "$src")" && pwd -P
}

strip_trailing_slashes() {
  local path="$1"
  while [ "${#path}" -gt 1 ] && [ "${path%/}" != "$path" ]; do
    path="${path%/}"
  done
  printf '%s' "$path"
}

canonical_existing_dir() {
  (cd -P "$1" && pwd -P)
}

get_device_id() {
  "$TOOL_STAT" -f '%d' "$1" 2>/dev/null
}

# 将指定路径安全移入废纸篓（不使用 rm）：
# 同卷优先 mv -n 到 ~/.Trash 唯一命名，跨卷或 mv 失败时调用 /usr/bin/trash。
move_to_trash() {
  local src="$1"
  local label="$2"
  local custom_prefix="${3:-}"
  if [ -z "$src" ]; then
    return 0
  fi
  if [ ! -e "$src" ] && [ ! -L "$src" ]; then
    return 0
  fi

  local parent base safe_base trash_dir src_dev trash_dev ts dest attempt
  parent="$(dirname "$src")"
  if [ -n "$custom_prefix" ]; then
    safe_base="$custom_prefix"
  else
    base="$(basename "$src")"
    safe_base="${base#.}"
  fi
  if [ -z "$safe_base" ]; then
    safe_base="baton-artifact"
  fi
  trash_dir="${HOME}/.Trash"
  ts="$(date +%Y%m%d-%H%M%S)"
  TRASH_SEQ=$((TRASH_SEQ + 1))

  if [ -d "$trash_dir" ] && [ ! -L "$trash_dir" ] && [ -w "$trash_dir" ]; then
    src_dev="$(get_device_id "$parent" || true)"
    trash_dev="$(get_device_id "$trash_dir" || true)"
    if [ -n "$src_dev" ] && [ -n "$trash_dev" ] && [ "$src_dev" = "$trash_dev" ]; then
      attempt=0
      while :; do
        if [ "$attempt" -eq 0 ]; then
          dest="${trash_dir}/${safe_base}.${ts}.$$.${TRASH_SEQ}"
        else
          dest="${trash_dir}/${safe_base}.${ts}.$$.${TRASH_SEQ}.${attempt}"
        fi
        if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then
          break
        fi
        attempt=$((attempt + 1))
      done
      if "$TOOL_MV" -n "$src" "$dest" 2>/dev/null && [ ! -e "$src" ] && [ ! -L "$src" ]; then
        TRASH_RECORDS+=("${label} -> ${dest}")
        return 0
      fi
    fi
  fi

  if [ -x "$TOOL_TRASH" ] && "$TOOL_TRASH" "$src" 2>/dev/null && [ ! -e "$src" ] && [ ! -L "$src" ]; then
    TRASH_RECORDS+=("${label} -> 系统废纸篓（经 ${TOOL_TRASH}）")
    return 0
  fi

  log_warn "无法将${label}移入废纸篓，请手动处理：${src}"
  return 1
}

report_trash_records() {
  if [ "${#TRASH_RECORDS[@]}" -eq 0 ]; then
    return 0
  fi
  log_info "废纸篓清理去向："
  local item
  for item in "${TRASH_RECORDS[@]}"; do
    printf '  - %s\n' "$item"
  done
}

terminate_active_build_child() {
  if [ -z "$ACTIVE_CHILD_PID" ]; then
    return 0
  fi
  if kill -0 "$ACTIVE_CHILD_PID" 2>/dev/null; then
    kill -TERM "$ACTIVE_CHILD_PID" 2>/dev/null || true
    local waited=0
    while kill -0 "$ACTIVE_CHILD_PID" 2>/dev/null && [ "$waited" -lt 30 ]; do
      sleep 0.1
      waited=$((waited + 1))
    done
    if kill -0 "$ACTIVE_CHILD_PID" 2>/dev/null; then
      kill -KILL "$ACTIVE_CHILD_PID" 2>/dev/null || true
    fi
    wait "$ACTIVE_CHILD_PID" 2>/dev/null || true
  fi
  ACTIVE_CHILD_PID=""
}

on_signal() {
  local sig_name="$1"
  local sig_code="$2"
  log_warn "收到中断信号 ${sig_name}，正在中止本次构建并清理本次中间产物……"
  terminate_active_build_child
  exit "$sig_code"
}

# 使用剥离宿主 NODE_OPTIONS / 凭据的干净环境执行 Node 辅助逻辑（关闭锁 fd 9 防止子进程继承）
run_clean_node() {
  "$TOOL_ENV" -i \
    "PATH=/usr/bin:/bin:/usr/sbin:/sbin" \
    "HOME=${HOME}" \
    "LANG=${LANG:-en_US.UTF-8}" \
    "$NODE_BIN" "$@" 9<&-
}

cleanup() {
  local exit_code=$?
  if [ "$CLEANUP_DONE" -eq 1 ]; then
    return "$exit_code"
  fi
  CLEANUP_DONE=1
  set +e

  terminate_active_build_child

  # 若在替换间隙中断或失败，优先自动回退保留原有旧版
  if [ -n "$BACKUP_APP" ] && [ -e "$BACKUP_APP" ]; then
    if [ -n "$TARGET_APP" ] && [ ! -e "$TARGET_APP" ] && [ ! -L "$TARGET_APP" ]; then
      if "$TOOL_MV" "$BACKUP_APP" "$TARGET_APP" 2>/dev/null; then
        log_warn "已自动回退并恢复原有 ${APP_NAME}：${TARGET_APP}"
        BACKUP_APP=""
      else
        log_error "自动回退旧版失败，请手动将备份恢复到 ${TARGET_APP}：${BACKUP_APP}"
      fi
    elif [ "$exit_code" -ne 0 ]; then
      log_warn "检测到未清理的旧版备份（未删除）：${BACKUP_APP}"
    fi
  fi

  if [ -n "$INSTALL_STAGING" ] && { [ -e "$INSTALL_STAGING" ] || [ -L "$INSTALL_STAGING" ]; }; then
    move_to_trash "$INSTALL_STAGING" "本次安装暂存目录" "Baton.app.staging"
    INSTALL_STAGING=""
  fi

  if [ -n "$WORK_DIR" ] && { [ -e "$WORK_DIR" ] || [ -L "$WORK_DIR" ]; }; then
    move_to_trash "$WORK_DIR" "本次构建中间产物目录" "baton-deploy-work"
    WORK_DIR=""
  fi

  if [ "$LOCK_HELD" -eq 1 ]; then
    exec 9<&-
    LOCK_HELD=0
  fi

  report_trash_records
  return "$exit_code"
}

locate_repo_root() {
  local script_dir
  script_dir="$(resolve_script_dir "${BASH_SOURCE[0]}")"
  if [ "$(basename "$script_dir")" != "deploy" ]; then
    die "脚本必须位于仓库 deploy/ 目录内，当前真实目录：${script_dir}"
  fi
  REPO_ROOT="$(cd -P "${script_dir}/.." && pwd -P)"

  local required_files=(
    "package.json"
    "desktop/runtime.lock.json"
    "desktop/Info.plist"
    "desktop/NOTICE.md"
    "desktop/go.mod"
    "desktop/go.sum"
    "scripts/workbench/package.mjs"
    "scripts/workbench/release-check.mjs"
    "src/workbench/service.ts"
  )
  local rel
  for rel in "${required_files[@]}"; do
    if [ ! -f "${REPO_ROOT}/${rel}" ]; then
      die "无法定位完整 Baton 仓库（缺少 ${rel}），定位到的路径：${REPO_ROOT}"
    fi
  done
}

# 校验目录路径链路中是否存在非系统标准软链（放行 macOS 根级 /tmp、/var、/etc），无 glob 展开风险
reject_unsafe_symlinks_in_path() {
  local abs_path="$1"
  if [ -L "$abs_path" ]; then
    die "目标安装目录本身是符号链接，出于安全考虑拒绝安装：${abs_path}"
  fi

  local remainder="${abs_path#/}"
  local current="" segment link_target
  while [ -n "$remainder" ]; do
    segment="${remainder%%/*}"
    if [ "$segment" = "$remainder" ]; then
      remainder=""
    else
      remainder="${remainder#*/}"
    fi
    if [ -z "$segment" ] || [ "$segment" = "." ] || [ "$segment" = ".." ]; then
      continue
    fi
    current="${current}/${segment}"
    if [ -L "$current" ]; then
      link_target="$(readlink "$current")"
      case "${current}:${link_target}" in
        /tmp:private/tmp|/tmp:/private/tmp|/var:private/var|/var:/private/var|/etc:private/etc|/etc:/private/etc)
          ;;
        *)
          die "目标安装路径包含符号链接目录（${current} -> ${link_target}），出于安全考虑拒绝安装：${abs_path}"
          ;;
      esac
    fi
  done
}

# 词法规范化绝对路径中的 . 与 ..（不解引用符号链接），同时在折叠前检查经过的符号链接
normalize_lexical_abs_path() {
  local raw_abs="$1"
  local remainder="${raw_abs#/}"
  local segment link_target check_path=""
  local stack=()

  while [ -n "$remainder" ]; do
    segment="${remainder%%/*}"
    if [ "$segment" = "$remainder" ]; then
      remainder=""
    else
      remainder="${remainder#*/}"
    fi
    if [ -z "$segment" ] || [ "$segment" = "." ]; then
      continue
    fi
    if [ "$segment" = ".." ]; then
      if [ "${#stack[@]}" -gt 0 ]; then
        local last_idx=$(( ${#stack[@]} - 1 ))
        unset "stack[$last_idx]"
        if [ "${#stack[@]}" -gt 0 ]; then
          stack=("${stack[@]}")
        else
          stack=()
        fi
      fi
      continue
    fi
    stack+=("$segment")
    check_path=""
    local part
    for part in "${stack[@]}"; do
      check_path="${check_path}/${part}"
    done
    if [ -L "$check_path" ]; then
      link_target="$(readlink "$check_path")"
      case "${check_path}:${link_target}" in
        /tmp:private/tmp|/tmp:/private/tmp|/var:private/var|/var:/private/var|/etc:private/etc|/etc:/private/etc)
          ;;
        *)
          die "目标安装路径包含符号链接目录（${check_path} -> ${link_target}），出于安全考虑拒绝安装：${raw_abs}"
          ;;
      esac
    fi
  done

  if [ "${#stack[@]}" -eq 0 ]; then
    printf '/'
    return 0
  fi
  local result=""
  local item
  for item in "${stack[@]}"; do
    result="${result}/${item}"
  done
  printf '%s' "$result"
}

is_same_or_inside() {
  local path="$1"
  local base="$2"
  [ "$path" = "$base" ] || [ "${path#${base}/}" != "$path" ]
}

validate_target_dir() {
  local raw_dir="$1"
  if [ -z "$raw_dir" ]; then
    die_usage "--target-dir 不能为空。"
  fi
  case "$raw_dir" in
    *$'\n'*|*$'\r'*)
      die "目标安装目录包含非法控制字符，拒绝安装。"
      ;;
  esac

  local normalized abs_dir
  normalized="$(strip_trailing_slashes "$raw_dir")"
  case "$normalized" in
    /*) abs_dir="$normalized" ;;
    *) abs_dir="${CALLER_PWD}/${normalized}" ;;
  esac
  abs_dir="$(normalize_lexical_abs_path "$abs_dir")"
  abs_dir="$(strip_trailing_slashes "$abs_dir")"

  if [ -L "$abs_dir" ]; then
    die "目标安装目录是符号链接，出于安全考虑拒绝安装：${abs_dir}"
  fi
  if [ ! -e "$abs_dir" ]; then
    die "目标安装目录不存在，请先确认路径：${abs_dir}"
  fi
  if [ ! -d "$abs_dir" ]; then
    die "目标安装路径不是目录，拒绝安装：${abs_dir}"
  fi

  reject_unsafe_symlinks_in_path "$abs_dir"

  TARGET_DIR="$abs_dir"
  TARGET_DIR_REAL="$(canonical_existing_dir "$TARGET_DIR")"

  # 拒绝系统敏感目录
  local forbidden_dirs=(
    "/"
    "/System"
    "/usr"
    "/bin"
    "/sbin"
    "/etc"
    "/private/etc"
    "/dev"
    "/Library"
  )
  local forbidden
  for forbidden in "${forbidden_dirs[@]}"; do
    if [ "$forbidden" = "/" ]; then
      if [ "$TARGET_DIR_REAL" = "/" ] || [ "$TARGET_DIR" = "/" ]; then
        die "拒绝安装到根目录 /。"
      fi
    elif is_same_or_inside "$TARGET_DIR_REAL" "$forbidden" || is_same_or_inside "$TARGET_DIR" "$forbidden"; then
      die "目标安装目录位于受保护系统路径内，拒绝安装：${TARGET_DIR}"
    fi
  done

  if [ "$TARGET_DIR_REAL" = "/Volumes" ] || [ "$TARGET_DIR" = "/Volumes" ]; then
    die "拒绝直接安装到 /Volumes 根目录。"
  fi

  # 拒绝嵌套安装到任意 .app 包内部
  case "$TARGET_DIR_REAL" in
    *.app|*.app/*)
      die "拒绝将 ${APP_NAME} 安装到其他 .app 包内部：${TARGET_DIR}"
      ;;
  esac

  # 拒绝安装到废纸篓内
  if [ -d "${HOME}/.Trash" ]; then
    local trash_real
    trash_real="$(canonical_existing_dir "${HOME}/.Trash")"
    if is_same_or_inside "$TARGET_DIR_REAL" "$trash_real"; then
      die "拒绝安装到废纸篓目录：${TARGET_DIR}"
    fi
  fi

  # 拒绝安装到仓库根目录本身或已有代码/产物/配置目录（允许在仓库内使用独立的临时验证目录）
  if [ "$TARGET_DIR_REAL" = "$REPO_ROOT" ]; then
    die "拒绝直接将 ${APP_NAME} 安装到仓库根目录：${REPO_ROOT}"
  fi
  local protected_repo_subdirs=(
    ".git"
    "build"
    "dist"
    "src"
    "desktop"
    "scripts"
    "deploy"
    "tests"
    "docs"
    "examples"
    "resources"
    "node_modules"
    "graphify-out"
  )
  local sub
  for sub in "${protected_repo_subdirs[@]}"; do
    if is_same_or_inside "$TARGET_DIR_REAL" "${REPO_ROOT}/${sub}"; then
      die "目标目录位于仓库受保护目录内（${sub}），拒绝安装以免破坏源码或已有构建产物：${TARGET_DIR}"
    fi
  done

  if [ -n "$WORK_DIR" ] && is_same_or_inside "$TARGET_DIR_REAL" "$WORK_DIR"; then
    die "目标目录不能位于本次临时构建目录内：${TARGET_DIR}"
  fi

  if [ ! -w "$TARGET_DIR_REAL" ] || [ ! -x "$TARGET_DIR_REAL" ]; then
    die "当前用户对目标目录缺少写权限：${TARGET_DIR}。请自行调整目录权限或改用 --target-dir 指定有权限的目录；本脚本不会自动提权。"
  fi

  TARGET_APP="${TARGET_DIR}/${APP_NAME}"
  TARGET_APP_REAL="${TARGET_DIR_REAL}/${APP_NAME}"
}

read_lock_value() {
  local key="$1"
  local value
  value="$("$TOOL_PLUTIL" -extract "$key" raw -o - "${REPO_ROOT}/desktop/runtime.lock.json" 2>/dev/null || true)"
  if [ -z "$value" ]; then
    die "无法从 desktop/runtime.lock.json 读取必填字段：${key}"
  fi
  printf '%s' "$value"
}

check_prerequisites() {
  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ]; then
    die "环境变量 HOME 未设置或目录不存在，无法继续部署。"
  fi
  local os_name arch_name
  os_name="$(uname -s)"
  arch_name="$(uname -m)"
  if [ "$os_name" != "Darwin" ] || [ "$arch_name" != "arm64" ]; then
    die "仅支持在 macOS arm64 环境打包和安装 Baton.app（当前：${os_name} ${arch_name}）。"
  fi

  local sys_tools=(
    "$TOOL_PLUTIL"
    "$TOOL_LIPO"
    "$TOOL_CODESIGN"
    "$TOOL_TRASH"
    "$TOOL_PERL"
    "$TOOL_MKTEMP"
    "$TOOL_PS"
    "$TOOL_LSOF"
    "$TOOL_ENV"
    "$TOOL_STAT"
    "$TOOL_CP"
    "$TOOL_MV"
    "$TOOL_CHMOD"
    "$TOOL_MKDIR"
  )
  local tool
  for tool in "${sys_tools[@]}"; do
    if [ ! -x "$tool" ]; then
      die "缺少必需的系统工具：${tool}"
    fi
  done

  LOCK_BUNDLE_ID="$(read_lock_value "bundleId")"
  LOCK_ARCH="$(read_lock_value "architecture")"
  LOCK_MIN_OS="$(read_lock_value "minimumSystemVersion")"
  LOCK_NODE_SOURCE="$(read_lock_value "node.source")"
  LOCK_NODE_VERSION="$(read_lock_value "node.version")"
  LOCK_GO_VERSION="$(read_lock_value "go.version")"

  # Node 选择与校验：优先使用版本锁指定的 Node（通常为 /usr/local/bin/node v26.5.0），
  # 避免系统 PATH 中默认的 Node 22 导致打包或引擎版本不满足。
  local default_node_hint=""
  local path_node path_node_ver
  path_node="$(command -v node || true)"
  if [ -n "$path_node" ] && [ -x "$path_node" ]; then
    path_node_ver="$("$TOOL_ENV" -i "PATH=/usr/bin:/bin" "HOME=${HOME}" "$path_node" -v 2>/dev/null || printf '未知版本')"
    default_node_hint="（当前 PATH 默认 node 为 ${path_node} ${path_node_ver}）"
  fi

  if [ ! -f "$LOCK_NODE_SOURCE" ] || [ ! -x "$LOCK_NODE_SOURCE" ]; then
    die "未找到版本锁要求的 Node 可执行文件：${LOCK_NODE_SOURCE}（期望 v${LOCK_NODE_VERSION}）${default_node_hint}。请先手动安装官方 macOS arm64 Node ${LOCK_NODE_VERSION}，本脚本不会联网下载。"
  fi

  NODE_BIN="$LOCK_NODE_SOURCE"
  NODE_VERSION_ACTUAL="$(run_clean_node -p 'process.versions.node' 2>/dev/null || true)"
  if [ -z "$NODE_VERSION_ACTUAL" ]; then
    die "无法读取 Node 版本：${NODE_BIN}"
  fi
  local node_major="${NODE_VERSION_ACTUAL%%.*}"
  case "$node_major" in
    ''|*[!0-9]*)
      die "无法解析 Node 主版本号：${NODE_VERSION_ACTUAL}（${NODE_BIN}）"
      ;;
  esac
  if [ "$node_major" -lt "$MIN_NODE_MAJOR" ]; then
    die "Node 版本不满足要求：${NODE_BIN} 为 v${NODE_VERSION_ACTUAL}，要求 >= ${MIN_NODE_MAJOR} 且匹配版本锁 v${LOCK_NODE_VERSION}。"
  fi
  if [ "$NODE_VERSION_ACTUAL" != "$LOCK_NODE_VERSION" ]; then
    die "Node 版本与 desktop/runtime.lock.json 不一致：${NODE_BIN} 为 v${NODE_VERSION_ACTUAL}，期望 v${LOCK_NODE_VERSION}。"
  fi

  # Go 工具链离线前置校验（屏蔽宿主 GOFLAGS/GOPROXY，保留本机 GOPATH/GOMODCACHE 定位离线模块缓存）
  GO_BIN="$(command -v go || true)"
  if [ -z "$GO_BIN" ] || [ ! -x "$GO_BIN" ]; then
    die "未找到 go 命令，请先安装 ${LOCK_GO_VERSION}（macOS arm64）；本脚本不会联网安装依赖。"
  fi
  local go_probe_env=(
    "PATH=$(dirname "$GO_BIN"):/usr/bin:/bin"
    "HOME=${HOME}"
    "GOTOOLCHAIN=local"
    "GOPROXY=off"
    "GOWORK=off"
  )
  if [ -n "${GOPATH:-}" ]; then
    go_probe_env+=("GOPATH=${GOPATH}")
  fi
  if [ -n "${GOMODCACHE:-}" ]; then
    go_probe_env+=("GOMODCACHE=${GOMODCACHE}")
  fi
  local actual_go_ver
  actual_go_ver="$("$TOOL_ENV" -i "${go_probe_env[@]}" "$GO_BIN" env GOVERSION 2>/dev/null || true)"
  if [ "$actual_go_ver" != "$LOCK_GO_VERSION" ]; then
    die "Go 版本与 desktop/runtime.lock.json 不一致：当前为 ${actual_go_ver:-未知}（${GO_BIN}），期望 ${LOCK_GO_VERSION}。请切换到 ${LOCK_GO_VERSION}，本脚本不会联网拉取工具链。"
  fi
  HOST_GOMODCACHE="$("$TOOL_ENV" -i "${go_probe_env[@]}" "$GO_BIN" env GOMODCACHE 2>/dev/null || true)"
  if [ -z "$HOST_GOMODCACHE" ] || [ ! -d "$HOST_GOMODCACHE" ]; then
    die "未找到本机离线 Go 模块缓存（GOMODCACHE=${HOST_GOMODCACHE:-空}），无法离线编译 desktop。"
  fi

  # 校验本地 node_modules 必备依赖（不联网、不自动 pnpm install）
  local dep_err
  if ! dep_err="$(run_clean_node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.argv[1];
    const lock = JSON.parse(fs.readFileSync(path.join(root, "desktop", "runtime.lock.json"), "utf8"));
    const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
    if (!fs.existsSync(tsc)) {
      console.error("缺少本地 TypeScript 编译器：" + tsc + "。请在仓库根目录自行执行 pnpm install 后重试。");
      process.exit(1);
    }
    for (const pkg of lock.npmPackages || []) {
      const pkgDir = path.join(root, "node_modules", pkg.name);
      if (!fs.existsSync(pkgDir)) {
        console.error("缺少本地依赖包 node_modules/" + pkg.name + "（要求版本 " + pkg.version + "）。请在仓库根目录自行执行 pnpm install 后重试。");
        process.exit(1);
      }
      const realDir = fs.realpathSync(pkgDir);
      const pkgJson = JSON.parse(fs.readFileSync(path.join(realDir, "package.json"), "utf8"));
      if (pkgJson.version !== pkg.version) {
        console.error("本地依赖 " + pkg.name + " 版本不匹配：当前 " + pkgJson.version + "，期望 " + pkg.version + "。");
        process.exit(1);
      }
      if (!fs.existsSync(path.join(realDir, "LICENSE"))) {
        console.error("本地依赖 " + pkg.name + " 缺少 LICENSE 文件。");
        process.exit(1);
      }
    }
  ' "$REPO_ROOT" 2>&1)"; then
    die "${dep_err}"
  fi

  log_info "前置检查通过：Node ${NODE_VERSION_ACTUAL}（${NODE_BIN}），Go ${actual_go_ver}（${GO_BIN}）"
}

# 对目标目录本身加内核级非阻塞独占锁（无需锁文件，进程退出或中断时内核自动释放）
acquire_target_lock() {
  exec 9<"$TARGET_DIR_REAL" || die "无法打开目标目录以加部署锁：${TARGET_DIR}"
  local lock_rc=0
  "$TOOL_ENV" -i "$TOOL_PERL" -MFcntl=:flock -e '
    open(my $fh, "<&=", 9) or exit 2;
    flock($fh, LOCK_EX | LOCK_NB) or exit 3;
    exit 0;
  ' || lock_rc=$?
  if [ "$lock_rc" -eq 3 ]; then
    exec 9<&-
    die "已有另一个 Baton 部署进程正在操作目录 ${TARGET_DIR}，为防止并发互踩已中止，请等待其完成后再试。"
  elif [ "$lock_rc" -ne 0 ]; then
    exec 9<&-
    die "无法对目标目录加独占部署锁（错误码 ${lock_rc}）：${TARGET_DIR}"
  fi
  LOCK_HELD=1
}

# 校验单个 .app 目录的身份（拒绝软链、非目录、损坏 plist 或非 Baton Bundle ID）
inspect_bundle_identity() {
  local bundle_path="$1"
  local expected_bundle_id="$2"

  if [ -L "$bundle_path" ]; then
    printf 'SYMLINK'
    return 1
  fi
  if [ ! -e "$bundle_path" ]; then
    printf 'MISSING'
    return 1
  fi
  if [ ! -d "$bundle_path" ]; then
    printf 'NOT_DIR'
    return 1
  fi
  if [ -L "${bundle_path}/Contents" ] || [ ! -d "${bundle_path}/Contents" ]; then
    printf 'INVALID_CONTENTS'
    return 1
  fi
  local plist_path="${bundle_path}/Contents/Info.plist"
  if [ -L "$plist_path" ] || [ ! -f "$plist_path" ]; then
    printf 'MISSING_PLIST'
    return 1
  fi
  if ! "$TOOL_PLUTIL" -lint -s "$plist_path" >/dev/null 2>&1; then
    printf 'INVALID_PLIST'
    return 1
  fi

  local actual_id actual_exec actual_type actual_ver
  actual_id="$("$TOOL_PLUTIL" -extract CFBundleIdentifier raw -o - "$plist_path" 2>/dev/null || true)"
  actual_exec="$("$TOOL_PLUTIL" -extract CFBundleExecutable raw -o - "$plist_path" 2>/dev/null || true)"
  actual_type="$("$TOOL_PLUTIL" -extract CFBundlePackageType raw -o - "$plist_path" 2>/dev/null || true)"
  actual_ver="$("$TOOL_PLUTIL" -extract CFBundleShortVersionString raw -o - "$plist_path" 2>/dev/null || true)"

  if [ "$actual_id" != "$expected_bundle_id" ] || [ "$actual_exec" != "$EXECUTABLE_NAME" ] || { [ -n "$actual_type" ] && [ "$actual_type" != "APPL" ]; }; then
    printf 'IDENTITY_MISMATCH:%s:%s:%s' "${actual_id:-空}" "${actual_exec:-空}" "${actual_type:-空}"
    return 1
  fi

  printf '%s' "${actual_ver:-未知}"
  return 0
}

verify_existing_target() {
  HAS_EXISTING_APP=0
  EXISTING_APP_VERSION=""

  if [ -L "$TARGET_APP" ]; then
    die "目标路径是符号链接，出于安全考虑拒绝覆盖：${TARGET_APP}"
  fi
  if [ ! -e "$TARGET_APP" ]; then
    return 0
  fi

  local inspect_out=""
  if ! inspect_out="$(inspect_bundle_identity "$TARGET_APP" "$LOCK_BUNDLE_ID")"; then
    case "$inspect_out" in
      SYMLINK)
        die "目标路径是符号链接，拒绝覆盖：${TARGET_APP}"
        ;;
      NOT_DIR)
        die "目标路径已存在且不是 .app 目录，拒绝覆盖：${TARGET_APP}"
        ;;
      INVALID_CONTENTS|MISSING_PLIST|INVALID_PLIST)
        die "目标位置已存在无法识别或损坏的 ${APP_NAME}（${inspect_out}），出于安全考虑拒绝覆盖：${TARGET_APP}"
        ;;
      IDENTITY_MISMATCH:*)
        die "目标位置已被其他身份的应用占用（${inspect_out#IDENTITY_MISMATCH:}），期望 Bundle ID=${LOCK_BUNDLE_ID}、可执行文件=${EXECUTABLE_NAME}，拒绝覆盖：${TARGET_APP}"
        ;;
      *)
        die "目标位置旧包校验失败（${inspect_out}），拒绝覆盖：${TARGET_APP}"
        ;;
    esac
  fi

  HAS_EXISTING_APP=1
  EXISTING_APP_VERSION="$inspect_out"
}

# 构建前只检查；新包就绪后才请求退出。窗口退出不等于独立的 Node 服务已退出。
check_app_processes() {
  local phase="$1"
  if [ "$HAS_EXISTING_APP" -ne 1 ]; then
    return 0
  fi

  run_clean_node -e '
    const { spawnSync } = require("node:child_process");
    const { realpathSync } = require("node:fs");
    const { setTimeout: delay } = require("node:timers/promises");
    const [ps, lsof, app, realApp, name, phase] = process.argv.slice(1);
    const timeoutMs = 5000;
    const pollMs = 150;
    const roots = new Set([app, realApp, realApp.replace(/^\/System\/Volumes\/Data\//, "/")]);
    const paths = suffix => Array.from(roots, root => `${root}/Contents/${suffix}`);
    const mains = paths(`MacOS/${name}`);
    const helpers = paths("Helpers/node");
    const entries = paths("Resources/service/service.js");
    const startsWithPath = (cmd, list) => list.some(path => cmd === path || cmd.startsWith(path + " "));

    // macOS 会截短非末列的 comm；单独取完整可执行路径，不用参数中出现的路径决定停谁。
    function table(column) {
      const res = spawnSync(ps, ["-axww", "-o", `pid=,uid=,stat=,${column}=`], {
        encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 3000,
      });
      if (res.status !== 0 || !res.stdout) throw new Error("无法检测进程状态");
      const rows = new Map();
      for (const line of res.stdout.split("\n")) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
        if (m && !m[3].startsWith("Z")) rows.set(Number(m[1]), { uid: Number(m[2]), value: m[4] });
      }
      // 连检查器本身都未读到时，不把异常输出当成目标已经退出。
      if (!rows.has(process.pid)) throw new Error("无法确认进程表完整性，已中止更新。");
      return rows;
    }

    function running() {
      const args = table("command");
      const hits = [];
      for (const [pid, { uid, value: exe }] of table("comm")) {
        const cmd = args.get(pid)?.value || "";
        const main = mains.includes(exe);
        const helper = helpers.includes(exe);
        if (!main && !helper) {
          // 用外部解释器直接执行旧包入口时，保留原来的拒绝覆盖保护，不给解释器发信号。
          const script = cmd.match(/^(?:\S*\/)?(?:sh|bash|zsh|node) (.+)$/)?.[1];
          const viaInterpreter = script && (startsWithPath(script, mains) || startsWithPath(script, entries));
          if (!viaInterpreter && !startsWithPath(cmd, mains) && !startsWithPath(cmd, helpers)) continue;
        }
        const service = helper && helpers.some(bin =>
          cmd.startsWith(bin + " ") && startsWithPath(cmd.slice(bin.length + 1), entries));
        if (pid <= 1 || uid !== process.getuid() || args.get(pid)?.uid !== uid || !(main || service)) {
          throw new Error(`目标位置有进程正在运行，但无法确认身份或归属（PID ${pid}），不会强制结束进程。`);
        }
        hits.push({ pid, exe, main });
      }
      return hits;
    }

    async function quit() {
      let active = running();
      if (phase !== "quit" || !active.length) return;
      for (const main of [true, false]) {
        const label = main ? "主程序" : "后台服务";
        const group = active.filter(p => p.main === main);
        if (!group.length) continue;
        for (const { pid, exe } of group) {
          // 核对实际映射的二进制，拒绝软链越界，并在发信号前复查，避免误停同名或已换身份的进程。
          const mapped = spawnSync(lsof, ["-nP", "-a", "-p", String(pid), "-d", "txt", "-Fp", exe], {
            encoding: "utf8", timeout: 3000,
          });
          if (!running().some(p => p.pid === pid && p.exe === exe)) continue;
          const matchesFile = mapped.status === 0 && mapped.stdout.split("\n").includes(`p${pid}`);
          const inBundle = (main ? mains : helpers).includes(realpathSync(exe)) &&
            (main || entries.includes(realpathSync(entries[0])));
          if (!matchesFile || !inBundle) {
            throw new Error(`无法核实 Baton ${label}的可执行文件（PID ${pid}），已中止更新。`);
          }
          console.log(`[Baton 部署] 请求退出 Baton ${label}（PID ${pid}）……`);
          try { process.kill(pid, "SIGTERM"); }
          catch (err) { if (err.code !== "ESRCH") throw err; }
        }
        const deadline = performance.now() + timeoutMs;
        do {
          active = running();
          if (!active.some(p => p.main === main)) break;
          if (performance.now() >= deadline) throw new Error(`Baton ${label}退出超时，保留旧版，不强制结束进程。`);
          await delay(pollMs);
        } while (true);
      }
      if (active.length) throw new Error("等待期间 Baton 已重新启动，已中止更新。");
      console.log("[Baton 部署] 已确认目标程序和后台服务均已退出。");
    }
    quit().catch(err => { console.error(`[Baton 部署][错误] ${err.message}`); process.exitCode = 1; });
  ' "$TOOL_PS" "$TOOL_LSOF" "$TARGET_APP" "$TARGET_APP_REAL" "$EXECUTABLE_NAME" "$phase" || exit 1
}

build_isolated_bundle() {
  local base_tmp="${TMPDIR:-/tmp}"
  base_tmp="$(strip_trailing_slashes "$base_tmp")"
  if [ ! -d "$base_tmp" ] || [ ! -w "$base_tmp" ]; then
    base_tmp="/tmp"
  fi

  WORK_DIR="$("$TOOL_MKTEMP" -d "${base_tmp}/baton-deploy.XXXXXX")"
  "$TOOL_CHMOD" 700 "$WORK_DIR"
  BUILD_OUT_DIR="${WORK_DIR}/out"
  BUILD_GOCACHE="${WORK_DIR}/gocache"
  BUILD_GOPATH="${WORK_DIR}/gopath"
  BUILD_TMPDIR="${WORK_DIR}/tmp"
  "$TOOL_MKDIR" -p "$BUILD_OUT_DIR" "$BUILD_GOCACHE" "$BUILD_GOPATH" "$BUILD_TMPDIR"

  local build_path
  build_path="$(dirname "$NODE_BIN"):$(dirname "$GO_BIN"):/usr/bin:/bin:/usr/sbin:/sbin"
  local user_name
  user_name="${USER:-$(id -un)}"

  local env_args=(
    "PATH=${build_path}"
    "HOME=${HOME}"
    "USER=${user_name}"
    "LOGNAME=${LOGNAME:-${user_name}}"
    "LANG=${LANG:-en_US.UTF-8}"
    "TMPDIR=${BUILD_TMPDIR}"
    "GOCACHE=${BUILD_GOCACHE}"
    "GOMODCACHE=${HOST_GOMODCACHE}"
    "GOPATH=${BUILD_GOPATH}"
    "GOTOOLCHAIN=local"
    "GOPROXY=off"
    "GOWORK=off"
    "GOFLAGS=-mod=readonly"
  )
  if [ -n "${SDKROOT:-}" ]; then
    env_args+=("SDKROOT=${SDKROOT}")
  fi
  if [ -n "${DEVELOPER_DIR:-}" ]; then
    env_args+=("DEVELOPER_DIR=${DEVELOPER_DIR}")
  fi

  log_info "正在独占隔离目录中基于当前本地最新源码重新打包 ${APP_NAME}……"
  local pkg_stdout="${WORK_DIR}/package-result.json"
  local pkg_stderr="${WORK_DIR}/package-stderr.log"

  local pkg_rc=0
  "$TOOL_ENV" -i "${env_args[@]}" \
    "$NODE_BIN" "${REPO_ROOT}/scripts/workbench/package.mjs" --out-dir "$BUILD_OUT_DIR" \
    9<&- >"$pkg_stdout" 2>"$pkg_stderr" &
  ACTIVE_CHILD_PID=$!
  wait "$ACTIVE_CHILD_PID" || pkg_rc=$?
  ACTIVE_CHILD_PID=""

  if [ "$pkg_rc" -ne 0 ]; then
    local err_detail=""
    if [ -s "$pkg_stderr" ]; then
      err_detail="$(cat "$pkg_stderr")"
    fi
    die "打包失败（退出码 ${pkg_rc}），已保留目标位置原有内容不变。详情：${err_detail:-无详细输出}"
  fi

  BUILT_APP="${BUILD_OUT_DIR}/${APP_NAME}"
  if [ -L "$BUILT_APP" ] || [ ! -d "$BUILT_APP" ]; then
    die "打包器未在隔离目录产出合法的 ${APP_NAME}：${BUILT_APP}"
  fi
  if [ -L "${BUILD_OUT_DIR}/${MANIFEST_NAME}" ] || [ ! -f "${BUILD_OUT_DIR}/${MANIFEST_NAME}" ]; then
    die "打包器未在隔离目录产出指纹清单：${BUILD_OUT_DIR}/${MANIFEST_NAME}"
  fi
}

verify_built_bundle() {
  log_info "正在离线只读验证新构建的 ${APP_NAME}……"

  local verify_path
  verify_path="$(dirname "$NODE_BIN"):$(dirname "$GO_BIN"):/usr/bin:/bin:/usr/sbin:/sbin"
  local check_stdout="${WORK_DIR}/release-check.json"
  local check_stderr="${WORK_DIR}/release-check.stderr.log"
  local check_rc=0

  "$TOOL_ENV" -i \
    "PATH=${verify_path}" \
    "HOME=${HOME}" \
    "TMPDIR=${BUILD_TMPDIR}" \
    "GOTOOLCHAIN=local" \
    "GOPROXY=off" \
    "GOWORK=off" \
    "$NODE_BIN" "${REPO_ROOT}/scripts/workbench/release-check.mjs" --app "$BUILT_APP" \
    9<&- >"$check_stdout" 2>"$check_stderr" &
  ACTIVE_CHILD_PID=$!
  wait "$ACTIVE_CHILD_PID" || check_rc=$?
  ACTIVE_CHILD_PID=""

  # release-check.mjs 对本地未签名包正常返回退出码 2（distributable=false），仅当退出码非 0/2 时为运行失败
  if [ "$check_rc" -ne 0 ] && [ "$check_rc" -ne 2 ]; then
    local err_detail=""
    if [ -s "$check_stderr" ]; then
      err_detail="$(cat "$check_stderr")"
    fi
    die "新包离线校验脚本执行异常（退出码 ${check_rc}）：${err_detail:-无详细输出}"
  fi

  local verify_summary
  if ! verify_summary="$(run_clean_node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const verdictPath = process.argv[1];
    const appDir = process.argv[2];
    const expectedBundleId = process.argv[3];
    const execName = process.argv[4];

    const verdict = JSON.parse(fs.readFileSync(verdictPath, "utf8"));
    const requiredLocalChecks = [
      "bundleStructure",
      "version",
      "licenses",
      "debugFlags",
      "authorPaths",
      "architecture",
      "goBuildMetadata",
      "serviceLock",
      "manifestFingerprints",
      "nestedComponents",
    ];
    const failedChecks = requiredLocalChecks.filter(key => verdict?.checks?.[key]?.passed !== true);
    const localBlockers = (verdict?.blockers || []).filter(item => item.category === "local");
    if (verdict?.localRunnable !== true || failedChecks.length > 0 || localBlockers.length > 0) {
      const reasons = localBlockers.map(item => `${item.code}: ${item.detail}`);
      console.error("新包未通过本地只读验收：" + (reasons.join("；") || ("失败检查项=" + failedChecks.join(","))));
      process.exit(1);
    }

    // 额外隔离检查：包内不得包含符号链接、开发工具配置或敏感文件名，且关键可执行文件具备执行权限
    const forbiddenNames = new Set([
      ".env", ".mcp.json", ".cursor", ".codex", ".kiro", ".pi", ".agents",
      ".superpowers", "graphify-out", ".git", ".DS_Store", "id_rsa", "id_ed25519",
    ]);
    function walk(dir) {
      for (const name of fs.readdirSync(dir)) {
        if (forbiddenNames.has(name) || name.startsWith(".env.")) {
          console.error("新包内检出禁止打包的配置或敏感文件：" + path.join(dir, name));
          process.exit(1);
        }
        const full = path.join(dir, name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) {
          console.error("新包内检出禁止的符号链接：" + full);
          process.exit(1);
        }
        if (st.isDirectory()) walk(full);
      }
    }
    walk(appDir);

    const execPath = path.join(appDir, "Contents", "MacOS", execName);
    const nodePath = path.join(appDir, "Contents", "Helpers", "node");
    for (const binPath of [execPath, nodePath]) {
      const st = fs.lstatSync(binPath);
      if (!st.isFile() || (st.mode & 0o111) === 0) {
        console.error("新包关键二进制不可执行：" + binPath);
        process.exit(1);
      }
    }

    const versionDetail = verdict?.checks?.version?.detail || "";
    if (!versionDetail.includes("bundleId=" + expectedBundleId)) {
      console.error("新包 Bundle ID 校验不匹配：" + versionDetail);
      process.exit(1);
    }
    const verMatch = versionDetail.match(/version=([^\s]+)/);
    console.log(verMatch ? verMatch[1] : "未知");
  ' "$check_stdout" "$BUILT_APP" "$LOCK_BUNDLE_ID" "$EXECUTABLE_NAME" 2>&1)"; then
    die "新包验证失败，已中止安装：${verify_summary}"
  fi

  NEW_APP_VERSION="$verify_summary"
  log_info "新包验证通过：version=${NEW_APP_VERSION}，bundleId=${LOCK_BUNDLE_ID}（本地测试包，未签名、未公证）"
}

verify_installed_target() {
  local installed_app="$1"
  local expected_bundle_id="$2"
  local inspected=""
  if ! inspected="$(inspect_bundle_identity "$installed_app" "$expected_bundle_id")"; then
    return 1
  fi
  if [ -L "${installed_app}/Contents/MacOS/${EXECUTABLE_NAME}" ] || [ ! -x "${installed_app}/Contents/MacOS/${EXECUTABLE_NAME}" ]; then
    return 1
  fi
  if [ -L "${installed_app}/Contents/Helpers/node" ] || [ ! -x "${installed_app}/Contents/Helpers/node" ]; then
    return 1
  fi
  return 0
}

# 将已处于目标同目录的暂存新包原子替换到目标路径；
# 若旧版存在且替换或落盘复核失败，立即原子回退旧版。
atomic_install_bundle() {
  local staged_app="$1"
  local target_app="$2"
  local backup_app="$3"
  local has_existing="$4"
  local expected_bundle_id="$5"

  if [ "$has_existing" -eq 1 ]; then
    if ! "$TOOL_MV" "$target_app" "$backup_app"; then
      log_error "移动旧版 ${APP_NAME} 到同目录临时备份失败，原版本保持不变：${target_app}"
      return 1
    fi

    if ! "$TOOL_MV" "$staged_app" "$target_app"; then
      log_error "原子替换新版 ${APP_NAME} 失败，正在自动回退旧版……"
      if "$TOOL_MV" "$backup_app" "$target_app"; then
        log_warn "已成功回退并保留原有 ${APP_NAME}：${target_app}"
      else
        log_error "回退旧版失败！请手动将 ${backup_app} 移回 ${target_app}"
      fi
      return 1
    fi

    if ! verify_installed_target "$target_app" "$expected_bundle_id"; then
      log_error "新包落盘复核未通过，正在回退旧版……"
      "$TOOL_MV" "$target_app" "$staged_app" 2>/dev/null || true
      if [ ! -e "$target_app" ] && "$TOOL_MV" "$backup_app" "$target_app"; then
        log_warn "已成功回退并保留原有 ${APP_NAME}：${target_app}"
      else
        log_error "回退旧版失败！请检查 ${backup_app} 与 ${target_app}"
      fi
      return 1
    fi

    return 0
  fi

  if ! "$TOOL_MV" "$staged_app" "$target_app"; then
    log_error "将新版 ${APP_NAME} 移入目标位置失败：${target_app}"
    return 1
  fi

  if ! verify_installed_target "$target_app" "$expected_bundle_id"; then
    log_error "新包落盘复核未通过，正在移出异常安装目录……"
    "$TOOL_MV" "$target_app" "$staged_app" 2>/dev/null || true
    return 1
  fi

  return 0
}

stage_and_install_bundle() {
  INSTALL_STAGING="${TARGET_DIR}/.${APP_NAME}.deploy-new.${RUN_TOKEN}"
  BACKUP_APP="${TARGET_DIR}/.${APP_NAME}.deploy-old.${RUN_TOKEN}"

  if [ -e "$INSTALL_STAGING" ] || [ -L "$INSTALL_STAGING" ] || [ -e "$BACKUP_APP" ] || [ -L "$BACKUP_APP" ]; then
    die "目标目录存在意外同名暂存路径，已中止安装。"
  fi

  local built_dev target_dev
  built_dev="$(get_device_id "$(dirname "$BUILT_APP")" || true)"
  target_dev="$(get_device_id "$TARGET_DIR_REAL" || true)"

  log_info "正在准备安装到 ${TARGET_APP}……"
  if [ -n "$built_dev" ] && [ -n "$target_dev" ] && [ "$built_dev" = "$target_dev" ]; then
    if ! "$TOOL_MV" "$BUILT_APP" "$INSTALL_STAGING"; then
      die "无法向目标目录写入暂存新包（请检查 ${TARGET_DIR} 权限，本脚本不会自动提权）。"
    fi
  else
    if ! "$TOOL_CP" -Rp "$BUILT_APP" "$INSTALL_STAGING"; then
      die "跨卷拷贝新包到目标目录失败（请检查 ${TARGET_DIR} 权限与磁盘空间，本脚本不会自动提权）。"
    fi
    if ! verify_installed_target "$INSTALL_STAGING" "$LOCK_BUNDLE_ID"; then
      die "跨卷拷贝后的暂存新包复核未通过，已中止安装。"
    fi
  fi

  # 只在新包已准备好替换时退出旧版，构建、校验或暂存失败均不打扰在用的应用。
  verify_existing_target
  check_app_processes quit
  verify_existing_target
  if ! atomic_install_bundle "$INSTALL_STAGING" "$TARGET_APP" "$BACKUP_APP" "$HAS_EXISTING_APP" "$LOCK_BUNDLE_ID"; then
    # atomic_install_bundle 内部已处理旧版回退；残留的 INSTALL_STAGING 交由 cleanup 移入废纸篓
    if [ -e "$TARGET_APP" ] && [ ! -e "$BACKUP_APP" ]; then
      BACKUP_APP=""
    fi
    exit 1
  fi

  # 新包已成功到位
  INSTALL_STAGING=""
  if [ "$HAS_EXISTING_APP" -eq 1 ]; then
    move_to_trash "$BACKUP_APP" "旧版 ${APP_NAME}（v${EXISTING_APP_VERSION}）" "Baton.app.old"
    BACKUP_APP=""
  else
    BACKUP_APP=""
  fi
}

parse_cli_args() {
  TARGET_DIR="$DEFAULT_TARGET_DIR"
  local seen_target_dir=0

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help|-h)
        usage
        exit 0
        ;;
      --target-dir)
        if [ "$#" -lt 2 ] || [ -z "$2" ]; then
          die_usage "--target-dir 需要提供一个目录路径。"
        fi
        if [ "$seen_target_dir" -eq 1 ]; then
          die_usage "请勿重复传入 --target-dir。"
        fi
        TARGET_DIR="$2"
        seen_target_dir=1
        shift 2
        ;;
      --target-dir=*)
        local val="${1#--target-dir=}"
        if [ -z "$val" ]; then
          die_usage "--target-dir 不能为空。"
        fi
        if [ "$seen_target_dir" -eq 1 ]; then
          die_usage "请勿重复传入 --target-dir。"
        fi
        TARGET_DIR="$val"
        seen_target_dir=1
        shift
        ;;
      *)
        die_usage "不支持的参数：$1"
        ;;
    esac
  done
}

main() {
  parse_cli_args "$@"
  init_run_token
  trap 'on_signal INT 130' INT
  trap 'on_signal TERM 143' TERM
  trap 'on_signal HUP 129' HUP
  trap cleanup EXIT

  locate_repo_root
  validate_target_dir "$TARGET_DIR"
  check_prerequisites
  acquire_target_lock
  verify_existing_target
  check_app_processes inspect

  build_isolated_bundle
  verify_built_bundle
  stage_and_install_bundle

  if [ "$HAS_EXISTING_APP" -eq 1 ]; then
    log_info "更新完成：${TARGET_APP}（v${EXISTING_APP_VERSION} -> v${NEW_APP_VERSION}，旧版已移入废纸篓）。"
  else
    log_info "安装完成：${TARGET_APP}（v${NEW_APP_VERSION}）。"
  fi
  log_info "说明：本脚本未自动启动应用，也未执行代码签名或公证；如需使用请手动打开 ${TARGET_APP}。"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
