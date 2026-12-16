#!/usr/bin/env bash
set -euo pipefail

EXT_UUID="forest-mint@shalina.local"
EXT_DST="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
BACKUP_FILE="$HOME/.local/share/forest-mint-backup/gsettings.env"

gnome-extensions disable "$EXT_UUID" 2>/dev/null || true
rm -rf "$EXT_DST" "$HOME/.local/bin/forest_data.py" "$HOME/.local/bin/forest_mint" "$HOME/.local/bin/moss.py" "$HOME/.local/bin/forest-mint-moss" "$HOME/.local/share/forest-mint" "$HOME/.cache/forest-mint"
rm -f "$HOME/.config/autostart/forest-mint-enable.desktop"

if [[ -f "$BACKUP_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$BACKUP_FILE"
  gsettings set org.gnome.desktop.interface color-scheme "$COLOR_SCHEME"
  gsettings set org.gnome.desktop.interface gtk-theme "$GTK_THEME"
  gsettings set org.gnome.desktop.interface icon-theme "$ICON_THEME"
  gsettings set org.gnome.desktop.background picture-uri "$PICTURE_URI"
  gsettings set org.gnome.desktop.background picture-uri-dark "$PICTURE_URI_DARK"
  gsettings set org.gnome.desktop.background picture-options "$PICTURE_OPTIONS"
  if [[ "${DOCK_ENABLED:-}" == "ACTIVE" || "${DOCK_ENABLED:-}" == "ENABLED" ]]; then
    gnome-extensions enable ubuntu-dock@ubuntu.com 2>/dev/null || true
  fi
  if [[ "${DING_ENABLED:-}" == "ACTIVE" || "${DING_ENABLED:-}" == "ENABLED" ]]; then
    gnome-extensions enable ding@rastersoft.com 2>/dev/null || true
  fi
  echo "Restored original GNOME settings from $BACKUP_FILE"
else
  gsettings reset org.gnome.desktop.interface color-scheme
  gsettings reset org.gnome.desktop.background picture-uri
  gsettings reset org.gnome.desktop.background picture-uri-dark
  gnome-extensions enable ubuntu-dock@ubuntu.com 2>/dev/null || true
  echo "Reset GNOME settings to defaults."
fi

echo "Forest Mint Desktop uninstalled."
