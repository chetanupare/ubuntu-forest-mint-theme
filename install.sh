#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_UUID="forest-mint@shalina.local"
EXT_DST="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
CFG_DST="$HOME/.config/forest-mint"
BIN_DST="$HOME/.local/bin"
BACKUP_DIR="$HOME/.local/share/forest-mint-backup"
BACKUP_FILE="$BACKUP_DIR/gsettings.env"
WALLPAPER_DST="$HOME/.local/share/forest-mint/forest-wallpaper.png"

echo "=== Forest Mint Desktop — System Detection ==="
OS_NAME="$(. /etc/os-release && echo "$PRETTY_NAME")"
GNOME_VER="$(gnome-shell --version 2>/dev/null || echo 'Unknown')"
SESSION_TYPE="${XDG_SESSION_TYPE:-unknown}"
RES="$(xrandr --query 2>/dev/null | awk '/ primary / {print $4}' | cut -d+ -f1 || echo '1920x1080')"
SCALE="$(gsettings get org.gnome.desktop.interface text-scaling-factor 2>/dev/null || echo '1.0')"

echo "  OS:          $OS_NAME"
echo "  GNOME Shell: $GNOME_VER"
echo "  Session:     $SESSION_TYPE"
echo "  Resolution:  ${RES:-1920x1080}"
echo "  Text Scale:  $SCALE"
echo ""

# 1. Backup original GNOME settings ONCE (preserve across reinstalls)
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
  echo "Saved initial GNOME backup to $BACKUP_FILE"
else
  echo "Existing backup preserved at $BACKUP_FILE"
fi

# 2. Install helper, Moss companion & user config (preserve user edits on reinstall)
mkdir -p "$BIN_DST" "$CFG_DST" "$HOME/.local/share/forest-mint" "$EXT_DST/assets"
cp "$ROOT_DIR/scripts/forest_data.py" "$BIN_DST/forest_data.py"
cp "$ROOT_DIR/scripts/moss.py" "$BIN_DST/moss.py"
cp "$ROOT_DIR/scripts/forest-mint-moss" "$BIN_DST/forest-mint-moss"
chmod +x "$BIN_DST/forest_data.py" "$BIN_DST/moss.py" "$BIN_DST/forest-mint-moss"

if /usr/bin/python3 -c "import gi; gi.require_version('Gtk','3.0'); from gi.repository import Gtk, Gdk, GLib; import cairo" 2>/dev/null; then
  echo "  Moss deps:   OK (/usr/bin/python3 GTK3 + Cairo)"
else
  echo "  Moss deps:   python3-gi / python3-cairo missing (Wayland dashboard Moss still works via St.DrawingArea)"
fi

[[ -f "$CFG_DST/config.json" ]] || cp "$ROOT_DIR/config.json" "$CFG_DST/config.json"
[[ -f "$CFG_DST/todos.json" ]]  || cp "$ROOT_DIR/data/todos.json" "$CFG_DST/todos.json"
[[ -f "$CFG_DST/agenda.ics" ]]  || cp "$ROOT_DIR/data/agenda.ics" "$CFG_DST/agenda.ics"

# 3. Install wallpaper & extension
cp "$ROOT_DIR/assets/forest-wallpaper.png" "$WALLPAPER_DST"
cp "$ROOT_DIR/extension/$EXT_UUID/metadata.json" "$EXT_DST/"
cp "$ROOT_DIR/extension/$EXT_UUID/extension.js" "$EXT_DST/"
cp "$ROOT_DIR/extension/$EXT_UUID/stylesheet.css" "$EXT_DST/"
cp "$ROOT_DIR/assets/"*.svg "$EXT_DST/assets/"
cp "$ROOT_DIR/assets/"*.png "$EXT_DST/assets/" 2>/dev/null || true

# 4. Apply GNOME wallpaper, dark theme, and enable extension
gsettings set org.gnome.desktop.interface color-scheme 'prefer-dark'
gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER_DST"
gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER_DST"
gsettings set org.gnome.desktop.background picture-options 'zoom'

if gnome-extensions enable "$EXT_UUID" 2>/dev/null; then
  gnome-extensions disable ubuntu-dock@ubuntu.com 2>/dev/null || true
  gnome-extensions disable ding@rastersoft.com 2>/dev/null || true
  echo "Enabled extension $EXT_UUID."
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
  echo "Extension installed to $EXT_DST. Log out and back in once on Wayland — it will auto-enable on login."
fi
