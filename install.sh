#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_UUID="forest-mint@shalina.local"
EXT_DST="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
CFG_DST="$HOME/.config/forest-mint"
CFG_FILE="$CFG_DST/config.json"
BIN_DST="$HOME/.local/bin"
BACKUP_DIR="$HOME/.local/share/forest-mint-backup"
BACKUP_FILE="$BACKUP_DIR/gsettings.env"
WALLPAPER_DST="$HOME/.local/share/forest-mint/forest-wallpaper.png"

# Colors (disabled if NO_COLOR or non-TTY)
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_RESET=$'\033[0m'; C_BOLD=$'\033[1m'; C_DIM=$'\033[2m'
  C_MINT=$'\033[38;5;114m'; C_CYAN=$'\033[38;5;116m'
  C_WARN=$'\033[38;5;221m'; C_ERR=$'\033[38;5;203m'
else
  C_RESET=""; C_BOLD=""; C_DIM=""; C_MINT=""; C_CYAN=""; C_WARN=""; C_ERR=""
fi

ok()   { echo "  ${C_MINT}✓${C_RESET} $*"; }
info() { echo "  ${C_CYAN}•${C_RESET} $*"; }
warn() { echo "  ${C_WARN}!${C_RESET} $*"; }
step() { echo ""; echo "${C_BOLD}${C_MINT}[$1]${C_RESET} ${C_BOLD}$2${C_RESET}"; }

usage() {
  cat << 'EOF'
Forest Mint Desktop — CLI Installer

Usage:
  ./install.sh [OPTIONS]

Options:
  -y, --quick              Non-interactive install (keep existing config or defaults)
      --update             Fast update: sync extension, schemas, and helpers without touching config or backups
      --install-deps       Install any missing system packages without prompting
      --skip-deps          Skip installing missing system packages
      --city <name>        Weather city (e.g. "Pune")
      --github <user>      GitHub username for contributions widget
      --clock <12|24>      Clock format: 12 or 24 (default: 24)
      --moss <on|off>      Enable/disable Moss desktop companion (default: on)
      --moss-lock <on|off> Keep Moss running on lock screen (default: off)
      --disable-widgets <list> Comma-separated widget keys to disable
      --freellm-url <url>  FreeLLM API base URL (default: http://127.0.0.1:3001)
      --freellm-key <key>  FreeLLM API key
      --ha-url <url>       Home Assistant URL (default: http://127.0.0.1:8123)
      --ha-token <token>   Home Assistant long-lived token
      --rss-url <url>      RSS feed URL
      --rail-label <text>  Left-rail vertical label
  -h, --help               Show this help message

Examples:
  ./install.sh                          # Guided interactive setup
  ./install.sh -y                       # Fast reinstall keeping current settings
  ./install.sh -y --city London --github octocat --moss on
EOF
}

QUICK=0
UPDATE_ONLY=0
INSTALL_DEPS=0
SKIP_DEPS=0
OPT_CITY="" OPT_GITHUB="" OPT_CLOCK="" OPT_MOSS="" OPT_MOSS_LOCK="" OPT_DISABLE_WIDGETS=""
OPT_FREELLM_URL="" OPT_FREELLM_KEY=""
OPT_HA_URL="" OPT_HA_TOKEN=""
OPT_RSS_URL="" OPT_RAIL_LABEL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y|--quick|--yes) QUICK=1; shift ;;
    --update)         UPDATE_ONLY=1; shift ;;
    --install-deps)   INSTALL_DEPS=1; shift ;;
    --skip-deps)      SKIP_DEPS=1; shift ;;
    --city)         OPT_CITY="${2:?Missing value for --city}"; shift 2 ;;
    --github)       OPT_GITHUB="${2:?Missing value for --github}"; shift 2 ;;
    --clock)        OPT_CLOCK="${2:?Missing value for --clock}"; shift 2 ;;
    --moss)         OPT_MOSS="${2:?Missing value for --moss}"; shift 2 ;;
    --moss-lock)    OPT_MOSS_LOCK="${2:?Missing value for --moss-lock}"; shift 2 ;;
    --disable-widgets) OPT_DISABLE_WIDGETS="${2:?Missing value for --disable-widgets}"; shift 2 ;;
    --freellm-url)  OPT_FREELLM_URL="${2:?Missing value for --freellm-url}"; shift 2 ;;
    --freellm-key)  OPT_FREELLM_KEY="${2:?Missing value for --freellm-key}"; shift 2 ;;
    --ha-url)       OPT_HA_URL="${2:?Missing value for --ha-url}"; shift 2 ;;
    --ha-token)     OPT_HA_TOKEN="${2:?Missing value for --ha-token}"; shift 2 ;;
    --rss-url)      OPT_RSS_URL="${2:?Missing value for --rss-url}"; shift 2 ;;
    --rail-label)   OPT_RAIL_LABEL="${2:?Missing value for --rail-label}"; shift 2 ;;
    -h|--help)      usage; exit 0 ;;
    *) echo "${C_ERR}Unknown option: $1${C_RESET}" >&2; usage; exit 1 ;;
  esac
done

echo "${C_BOLD}${C_MINT}"
echo "  ╔══════════════════════════════════════════════════╗"
echo "  ║         Forest Mint Desktop — Installer          ║"
echo "  ╚══════════════════════════════════════════════════╝"
echo "${C_RESET}"

if [[ "$UPDATE_ONLY" -eq 1 ]]; then
  step "1/1" "Updating Extension & Helpers"
  mkdir -p "$EXT_DST/schemas" "$BIN_DST/forest_mint"
  cp -r "$ROOT_DIR/extension/$EXT_UUID/"* "$EXT_DST/"
  if command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas "$EXT_DST/schemas"
  fi
  cp "$ROOT_DIR/scripts/forest_data.py" "$BIN_DST/forest_data.py"
  cp "$ROOT_DIR/scripts/forest_studio.py" "$BIN_DST/forest_studio.py"
  cp "$ROOT_DIR/scripts/forest-mint-studio" "$BIN_DST/forest-mint-studio"
  cp -r "$ROOT_DIR/scripts/forest_mint/"* "$BIN_DST/forest_mint/"
  mkdir -p "$HOME/.local/share/forest-mint/studio"
  cp -r "$ROOT_DIR/studio/"* "$HOME/.local/share/forest-mint/studio/"
  cp "$ROOT_DIR/scripts/moss.py" "$BIN_DST/moss.py"
  cp "$ROOT_DIR/scripts/forest-mint-moss" "$BIN_DST/forest-mint-moss"
  chmod +x "$BIN_DST/forest_data.py" "$BIN_DST/forest_studio.py" "$BIN_DST/forest-mint-studio" "$BIN_DST/moss.py" "$BIN_DST/forest-mint-moss"
  ok "Updated $EXT_DST and $BIN_DST (config & backups untouched)"
  exit 0
fi

# ── 1. System Detection & Packages ─────────────────────────────────────────
step "1/5" "System Detection & Dependencies"
OS_NAME="$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-Linux}" || echo 'Linux')"
GNOME_VER="$(gnome-shell --version 2>/dev/null || echo 'Unknown')"
SESSION_TYPE="${XDG_SESSION_TYPE:-unknown}"
RES="$(xrandr --query 2>/dev/null | awk '/ primary / {print $4}' | cut -d+ -f1 || echo '1920x1080')"
SCALE="$(gsettings get org.gnome.desktop.interface text-scaling-factor 2>/dev/null || echo '1.0')"

info "OS:          $OS_NAME"
info "GNOME Shell: $GNOME_VER"
info "Session:     $SESSION_TYPE"
info "Resolution:  ${RES:-1920x1080}"
info "Text Scale:  $SCALE"

MISSING_APT=() MISSING_DNF=() MISSING_PAC=()
check_dep() {
  local cmd="$1" apt_p="$2" dnf_p="$3" pac_p="$4"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    MISSING_APT+=("$apt_p")
    MISSING_DNF+=("$dnf_p")
    MISSING_PAC+=("$pac_p")
  fi
}

check_dep gnome-extensions gnome-shell gnome-shell gnome-shell
check_dep playerctl playerctl playerctl playerctl
check_dep wpctl wireplumber wireplumber wireplumber
check_dep pactl pulseaudio-utils pulseaudio-utils libpulse
check_dep arecord alsa-utils alsa-utils alsa-utils
check_dep nmcli network-manager NetworkManager networkmanager
check_dep bluetoothctl bluez bluez bluez-utils
if ! command -v ffmpeg >/dev/null 2>&1 && [[ ! -x "$HOME/.local/bin/ffmpeg" ]]; then
  MISSING_APT+=(ffmpeg); MISSING_DNF+=(ffmpeg); MISSING_PAC+=(ffmpeg)
fi

if /usr/bin/python3 -c "import gi; gi.require_version('Gtk','3.0'); from gi.repository import Gtk, Gdk, GLib; import cairo" 2>/dev/null; then
  ok "Python GTK3 + Cairo available"
else
  MISSING_APT+=(python3-gi python3-cairo gir1.2-gtk-3.0)
  MISSING_DNF+=(python3-gobject python3-cairo gtk3)
  MISSING_PAC+=(python-gobject python-cairo gtk3)
fi

if [[ ${#MISSING_APT[@]} -eq 0 ]]; then
  ok "All required runtime packages are installed"
else
  warn "Missing packages: ${MISSING_APT[*]}"
  if [[ $SKIP_DEPS -eq 0 ]]; then
    DO_INSTALL=$INSTALL_DEPS
    if [[ $DO_INSTALL -eq 0 && $QUICK -eq 0 && -t 0 ]]; then
      read -r -p "  Install missing packages now? [Y/n]: " ans || true
      [[ -z "$ans" || "$ans" =~ ^[Yy]$ ]] && DO_INSTALL=1
    fi
    if [[ $DO_INSTALL -eq 1 ]]; then
      if [[ ! -t 0 ]] && ! sudo -n true 2>/dev/null; then
        warn "Non-interactive shell without passwordless sudo; run: sudo apt install -y ${MISSING_APT[*]}"
      elif command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update && sudo apt-get install -y "${MISSING_APT[@]}"
        ok "Installed missing dependencies"
      elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y "${MISSING_DNF[@]}"
        ok "Installed missing dependencies"
      elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -Sy --noconfirm "${MISSING_PAC[@]}"
        ok "Installed missing dependencies"
      else
        warn "Unsupported package manager; install manually: ${MISSING_APT[*]}"
      fi
    else
      warn "Skipped package install (re-run with --install-deps to install automatically)"
    fi
  fi
fi

# ── 2. Configuration Wizard / Merge ────────────────────────────────────────
step "2/5" "Configuration"
mkdir -p "$CFG_DST"

# Load defaults from existing config.json or repo config.json
read_cfg() {
  /usr/bin/python3 - "$CFG_FILE" "$ROOT_DIR/config.json" "$1" "$2" << 'PY'
import json, sys
from pathlib import Path
user_p, repo_p, key, fallback = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4]
data = {}
for p in (repo_p, user_p):
    if p.exists():
        try:
            data.update(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            pass
val = data.get(key, fallback)
if isinstance(val, bool):
    print("true" if val else "false")
else:
    print("" if val is None else str(val))
PY
}

CUR_CITY="$(read_cfg city Pune)"
CUR_GITHUB="$(read_cfg github_username chetanupare)"
CUR_CLOCK_24H="$(read_cfg clock_24h true)"
CUR_MOSS="$(read_cfg moss_enabled true)"
CUR_FREELLM_URL="$(read_cfg freellm_url http://127.0.0.1:3001)"
CUR_FREELLM_KEY="$(read_cfg freellm_api_key "")"
CUR_HA_URL="$(read_cfg ha_url http://127.0.0.1:8123)"
CUR_HA_TOKEN="$(read_cfg ha_token "")"
CUR_RSS_URL="$(read_cfg rss_url https://hnrss.org/frontpage)"
CUR_RAIL_LABEL="$(read_cfg rail_label "UBUNTU 26.04 LTS PERSONAL")"

CUR_CLOCK="24"; [[ "$CUR_CLOCK_24H" == "false" ]] && CUR_CLOCK="12"
CUR_MOSS_YN="on"; [[ "$CUR_MOSS" == "false" ]] && CUR_MOSS_YN="off"

if [[ $QUICK -eq 0 && -t 0 ]]; then
  echo "  ${C_DIM}Press Enter to keep the value in [brackets].${C_RESET}"
  if [[ -z "$OPT_CITY" ]]; then
    read -r -p "  Weather city [$CUR_CITY]: " ans || true
    OPT_CITY="${ans:-$CUR_CITY}"
  fi
  if [[ -z "$OPT_GITHUB" ]]; then
    read -r -p "  GitHub username [$CUR_GITHUB]: " ans || true
    OPT_GITHUB="${ans:-$CUR_GITHUB}"
  fi
  if [[ -z "$OPT_CLOCK" ]]; then
    read -r -p "  Clock format 12/24 [$CUR_CLOCK]: " ans || true
    OPT_CLOCK="${ans:-$CUR_CLOCK}"
  fi
  if [[ -z "$OPT_MOSS" ]]; then
    read -r -p "  Moss desktop companion (on/off) [$CUR_MOSS_YN]: " ans || true
    OPT_MOSS="${ans:-$CUR_MOSS_YN}"
  fi
  if [[ -z "$OPT_FREELLM_URL" ]]; then
    read -r -p "  FreeLLM URL [$CUR_FREELLM_URL]: " ans || true
    OPT_FREELLM_URL="${ans:-$CUR_FREELLM_URL}"
  fi
  if [[ -z "$OPT_FREELLM_KEY" ]]; then
    key_hint="empty"
    [[ -n "$CUR_FREELLM_KEY" ]] && key_hint="configured, Enter to keep"
    read -r -s -p "  FreeLLM API key [$key_hint]: " ans || true
    echo ""
    OPT_FREELLM_KEY="${ans:-$CUR_FREELLM_KEY}"
  fi
  if [[ -z "$OPT_HA_URL" ]]; then
    read -r -p "  Home Assistant URL [$CUR_HA_URL]: " ans || true
    OPT_HA_URL="${ans:-$CUR_HA_URL}"
  fi
  if [[ -z "$OPT_HA_TOKEN" ]]; then
    ha_hint="empty, optional"
    [[ -n "$CUR_HA_TOKEN" ]] && ha_hint="configured, Enter to keep"
    read -r -s -p "  Home Assistant token [$ha_hint]: " ans || true
    echo ""
    OPT_HA_TOKEN="${ans:-$CUR_HA_TOKEN}"
  fi
fi

FINAL_CITY="${OPT_CITY:-$CUR_CITY}"
FINAL_GITHUB="${OPT_GITHUB:-$CUR_GITHUB}"
FINAL_CLOCK="${OPT_CLOCK:-$CUR_CLOCK}"
FINAL_MOSS="${OPT_MOSS:-$CUR_MOSS_YN}"
FINAL_FREELLM_URL="${OPT_FREELLM_URL:-$CUR_FREELLM_URL}"
FINAL_FREELLM_KEY="${OPT_FREELLM_KEY:-$CUR_FREELLM_KEY}"
FINAL_HA_URL="${OPT_HA_URL:-$CUR_HA_URL}"
FINAL_HA_TOKEN="${OPT_HA_TOKEN:-$CUR_HA_TOKEN}"
FINAL_RSS_URL="${OPT_RSS_URL:-$CUR_RSS_URL}"
FINAL_RAIL_LABEL="${OPT_RAIL_LABEL:-$CUR_RAIL_LABEL}"

/usr/bin/python3 - "$CFG_FILE" "$ROOT_DIR/config.json" \
  "$FINAL_CITY" "$FINAL_GITHUB" "$FINAL_CLOCK" "$FINAL_MOSS" \
  "$FINAL_FREELLM_URL" "$FINAL_FREELLM_KEY" \
  "$FINAL_HA_URL" "$FINAL_HA_TOKEN" \
  "$FINAL_RSS_URL" "$FINAL_RAIL_LABEL" \
  "$OPT_MOSS_LOCK" "$OPT_DISABLE_WIDGETS" << 'PY'
import json, sys
from pathlib import Path

user_p = Path(sys.argv[1])
repo_p = Path(sys.argv[2])
city, github, clock_fmt, moss_yn, fl_url, fl_key, ha_url, ha_tok, rss_url, rail_lbl, moss_lock, dis_widgets = sys.argv[3:15]

cfg = {}
for p in (repo_p, user_p):
    if p.exists():
        try:
            cfg.update(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            pass

cfg["city"] = city
cfg["github_username"] = github
cfg["clock_24h"] = (clock_fmt.strip() != "12")
moss_on = (moss_yn.strip().lower() not in ("off", "false", "0", "no", "n"))
cfg["moss_enabled"] = moss_on
cfg.setdefault("widgets", {})
cfg["widgets"]["moss"] = moss_on
if moss_lock.strip():
    cfg["moss_keep_running_on_lock"] = (moss_lock.strip().lower() in ("on", "true", "1", "yes", "y"))
for wkey in [w.strip() for w in dis_widgets.split(",") if w.strip()]:
    cfg["widgets"][wkey] = False
    if wkey == "moss":
        cfg["moss_enabled"] = False
cfg["freellm_url"] = fl_url
cfg["freellm_api_key"] = fl_key
cfg["ha_url"] = ha_url
cfg["ha_token"] = ha_tok
cfg["rss_url"] = rss_url
cfg["rail_label"] = rail_lbl

user_p.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
PY

[[ -f "$CFG_DST/todos.json" ]] || cp "$ROOT_DIR/data/todos.json" "$CFG_DST/todos.json"
[[ -f "$CFG_DST/agenda.ics" ]] || cp "$ROOT_DIR/data/agenda.ics" "$CFG_DST/agenda.ics"
ok "Saved config to $CFG_FILE (city=$FINAL_CITY, github=$FINAL_GITHUB, clock=${FINAL_CLOCK}h, moss=$FINAL_MOSS)"

# ── 3. Backup Original GNOME Settings ──────────────────────────────────────
step "3/5" "Backup GNOME Settings"
mkdir -p "$BACKUP_DIR"
if [[ ! -f "$BACKUP_FILE" ]]; then
  {
    echo "COLOR_SCHEME=$(gsettings get org.gnome.desktop.interface color-scheme)"
    echo "GTK_THEME=$(gsettings get org.gnome.desktop.interface gtk-theme)"
    echo "ICON_THEME=$(gsettings get org.gnome.desktop.interface icon-theme)"
    echo "PICTURE_URI=$(gsettings get org.gnome.desktop.background picture-uri)"
    echo "PICTURE_URI_DARK=$(gsettings get org.gnome.desktop.background picture-uri-dark)"
    echo "PICTURE_OPTIONS=$(gsettings get org.gnome.desktop.background picture-options)"
    echo "DOCK_ENABLED=$(gnome-extensions info ubuntu-dock@ubuntu.com 2>/dev/null | awk '/State:/ {print $2}' || echo 'UNKNOWN')"
    echo "DING_ENABLED=$(gnome-extensions info ding@rastersoft.com 2>/dev/null | awk '/State:/ {print $2}' || echo 'UNKNOWN')"
  } > "$BACKUP_FILE"
  ok "Saved initial backup to $BACKUP_FILE"
else
  ok "Preserved existing backup at $BACKUP_FILE"
fi

# ── 4. Install Scripts, Wallpaper & Extension ──────────────────────────────
step "4/5" "Install Extension & Helpers"
mkdir -p "$BIN_DST" "$HOME/.local/share/forest-mint" "$EXT_DST/assets"

cp "$ROOT_DIR/scripts/forest_data.py" "$BIN_DST/forest_data.py"
rm -rf "$BIN_DST/forest_mint"
cp -r "$ROOT_DIR/scripts/forest_mint" "$BIN_DST/"
cp "$ROOT_DIR/scripts/moss.py" "$BIN_DST/moss.py"
cp "$ROOT_DIR/scripts/forest-mint-moss" "$BIN_DST/forest-mint-moss"
chmod +x "$BIN_DST/forest_data.py" "$BIN_DST/moss.py" "$BIN_DST/forest-mint-moss"
ok "Installed CLI helpers to $BIN_DST"

cp "$ROOT_DIR/assets/forest-wallpaper.png" "$WALLPAPER_DST"
cp "$ROOT_DIR/extension/$EXT_UUID/metadata.json" "$EXT_DST/"
cp "$ROOT_DIR/extension/$EXT_UUID/"*.js "$EXT_DST/"
cp "$ROOT_DIR/extension/$EXT_UUID/stylesheet.css" "$EXT_DST/"
if [[ -d "$ROOT_DIR/extension/$EXT_UUID/schemas" ]]; then
  mkdir -p "$EXT_DST/schemas"
  cp "$ROOT_DIR/extension/$EXT_UUID/schemas/"*.xml "$EXT_DST/schemas/"
  command -v glib-compile-schemas >/dev/null 2>&1 && glib-compile-schemas "$EXT_DST/schemas"
fi
cp "$ROOT_DIR/assets/"*.svg "$EXT_DST/assets/"
cp "$ROOT_DIR/assets/"*.png "$EXT_DST/assets/" 2>/dev/null || true
ok "Installed GNOME Shell extension to $EXT_DST"

# ── 5. Apply Theme & Activate Extension ────────────────────────────────────
step "5/5" "Apply Theme & Activate"
gsettings set org.gnome.desktop.interface color-scheme 'prefer-dark'
gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER_DST"
gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER_DST"
gsettings set org.gnome.desktop.background picture-options 'zoom'
ok "Applied dark color-scheme & forest wallpaper"

gnome-extensions disable "$EXT_UUID" 2>/dev/null || true
sleep 0.5
if gnome-extensions enable "$EXT_UUID" 2>/dev/null; then
  gnome-extensions disable ubuntu-dock@ubuntu.com 2>/dev/null || true
  gnome-extensions disable ding@rastersoft.com 2>/dev/null || true
  sleep 0.5
  EXT_STATE="$(gnome-extensions info "$EXT_UUID" 2>/dev/null | awk '/State:/ {print $2}' || echo 'ENABLED')"
  ok "Extension $EXT_UUID is ${C_BOLD}$EXT_STATE${C_RESET}"
else
  mkdir -p "$HOME/.config/autostart"
  cat << 'EOF' > "$HOME/.config/autostart/forest-mint-enable.desktop"
[Desktop Entry]
Type=Application
Name=Forest Mint Desktop Enabler
Exec=sh -c 'sleep 2 && gnome-extensions enable forest-mint@shalina.local && gnome-extensions disable ubuntu-dock@ubuntu.com'
X-GNOME-Autostart-enabled=true
NoDisplay=true
EOF
  warn "Log out and back in once on Wayland — extension will auto-enable on login."
fi

echo ""
echo "${C_BOLD}${C_MINT}  Done! Forest Mint Desktop is ready.${C_RESET}"
echo "  ${C_DIM}• Config: $CFG_FILE${C_RESET}"
echo "  ${C_DIM}• Toggle Moss: forest-mint-moss [on|off|status]${C_RESET}"
echo "  ${C_DIM}• Uninstall: ./uninstall.sh${C_RESET}"
echo ""
