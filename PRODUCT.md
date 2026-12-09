# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary user: the owner on a personal Dell Latitude 5420 running Ubuntu 26.04.1 LTS (GNOME Shell 50.1, Wayland, 1920x1080) as a daily-driver desktop and smart-home command center.

## Product Purpose

Turn the Ubuntu GNOME desktop into a calm, glanceable, interactive command center layered directly over the desktop wallpaper (`forest-mint@shalina.local`), combining system controls, personal productivity, media playback, FreeLLM voice/text assistant with the Moss companion, Docker monitoring, and local smart-home device control without cluttering ordinary application windows.

## Positioning

A native GNOME Shell 50 desktop layer and left-rail workspace hub backed by a local Python helper (`scripts/forest_data.py`), rather than a browser startpage or separate floating Electron/GTK windows that cover active IDE or browser windows on Wayland.

## Operating Context

- Desktop session: Ubuntu 26.04.1 LTS, GNOME Shell 50.1, Wayland, 1920x1080 (`Text Scale: 1.0`).
- Widgets and Moss live on `Main.layoutManager._backgroundGroup` (`_desktopLayer`) beneath normal application windows; rail popovers live on `Main.uiGroup` and close on Escape.
- Local backend services on the same machine: Home Assistant (`http://127.0.0.1:8123`), Matter Hub (`http://127.0.0.1:8482`), Matter Server, Docker daemon, PipeWire/Bluetooth (`AAVANTE BAR 1190`), and FreeLLM API.
- User configuration and state live in `~/.config/forest-mint/` (`config.json`, `todos.json`, `agenda.ics`, `moss.json`) and are preserved across `./install.sh` re-runs.

## Capabilities and Constraints

- **Left vertical rail**: Workspace switcher, Show Desktop, App Drawer, Docker containers panel (scrollable across all containers), Smart Home Hub panel (Jio AirFiber `192.168.31.1`, Bluetooth Aavante Bar 1190, Family Room TV D-Pad/media/power, Alexa Matter Bridge), AI chat toggle, Notifications, Quick Settings, Volume, Brightness, Wi-Fi, Bluetooth, Settings, and Power menu.
- **Desktop widgets**: Upper-center clock/date, upper-left weather (Pune) & persistent to-dos, lower-left MPRIS player, lower-right GitHub contributions (`chetanupare`) & RSS feed, and bottom-center FreeLLM chat with Moss companion (`St.DrawingArea` + Cairo).
- **Technical constraints**: GNOME Shell 50 ESM GJS (`extension.js`) + St CSS (`stylesheet.css`); no `motion-notify-event` on `St.DrawingArea` (use universal Clutter `'event'`); no emojis as UI icons (use symbolic icons); graceful offline/unavailable fallbacks for all network/API calls; repeatable `install.sh` and `uninstall.sh` with `gsettings` backup/restore.

## Brand Commitments

- Preserve the forest wallpaper's central sunbeam clearing, dark translucent frosted rail, and mint highlight palette.
- Preserve FreeLLM voice/text chat and the Moss desktop companion (`~/Downloads/Moss.py` reference, `~/.local/bin/moss.py` installed copy, `forest-mint-moss` independent toggle).
- Preserve Smart Home Hub integrations (Home Assistant, Matter Hub, Family Room TV, Aavante Bar 1190, Jio AirFiber `192.168.31.1`).

## Evidence on Hand

- Extension source: `extension/forest-mint@shalina.local/extension.js` and `extension/forest-mint@shalina.local/stylesheet.css`
- Data & control backend: `scripts/forest_data.py`, `scripts/moss.py`, `scripts/forest-mint-moss`
- Installer & config: `install.sh`, `uninstall.sh`, `config.json`, `assets/forest-wallpaper.png`, `assets/scrim-overlay.png`

## Product Principles

- Keep the desktop calm at rest: leave the central forest clearing open and keep secondary panels (Docker, Smart Home, popovers) rail-triggered.
- Never cover ordinary app windows: keep ambient widgets and Moss on the desktop layer, never stealing focus while typing.
- Fail gracefully offline: every network or hardware integration (weather, GitHub, RSS, FreeLLM, Home Assistant, Matter Hub, Bluetooth) must degrade cleanly without blocking the Shell.
- Prefer real, actionable controls over generic toggles: give each device and widget domain-appropriate actions.
