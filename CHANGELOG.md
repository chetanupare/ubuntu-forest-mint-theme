# Changelog

All notable changes to **Ubuntu Forest Mint Theme** are documented here.

## v1.9.0
- Added **Forest Mint Studio** (`forest-mint-studio` / `scripts/forest_studio.py` + `studio/`), an interactive web configuration panel with:
  - Live desktop HUD preview (rail edge, glass opacity, clock, widgets, Moss badge)
  - Visual theme preset cards, custom color pickers, and Wallpaper Auto-Sample
  - Interactive HTML5 Canvas Moss designer (click/pat/berry reactions, live skin & scale preview)
  - Full widget toggles, multi-RSS feed editor, Focus Timer & AI/Smart Home settings, JSON export, and native `<dialog>` reset

## v1.8.0
- Focus Timer daily completed session counter (`×N` badge)
- Left-rail quick Play/Pause button synced with Now Playing MPRIS state
- Moss natural periodic eye blink when calm and awake
- Updated `README.md` for `--update` and 4-tab Preferences

## v1.7.0
- 5-bar animated mini equalizer in Now Playing while music is playing
- Checklist `pin` (star to top) and `clear_done` (clear completed) actions
- Docker popover header running count (`DOCKER • X/Y RUNNING`)
- Moss hover sprout-wiggle and soft cheek blush

## v1.6.0
- One-click **Copy last reply** (`St.Clipboard`) on the AI Assistant box
- Multi-day Agenda lookahead (`agenda_days`: 1–7 days) with day-prefix labels
- CPU package temperature & uptime (`Temp 48°C • Up 3h 12m`) sub-line under System Meters
- Warm sunset/night golden-amber firefly tint for Moss (`hr >= 19 || hr < 6`)

## v1.5.0
- Right-side rail popover anchoring (`_railMenuX`) across all rail and panel menus
- 3-day weather min/max forecast (`temperature_2m_min` / `max°/min°`)
- Moss affection stats header (`♥` loves & `🫐` berries) in right-click menu
- Fast `./install.sh --update` flag to refresh extension, schemas, and helpers without touching config or backups

## v1.4.0
- Configurable vertical rail edge (`rail_position`: `left` | `right`) with automatic HUD margin mirroring
- Configurable `surface_opacity` (`0.45`–`0.95`) for frosted-glass rail, popovers, and AI chat box
- Click-to-seek on the Now Playing progress bar (`SeekTo` via `playerctl position`)
- Dedicated **Integrations** tab in Preferences for FreeLLM, Home Assistant, Matter Hub, Bluetooth speaker, and Router IP (with masked `Adw.PasswordEntryRow` inputs)
- Moss **Hop to random spot** right-click menu action

## v1.3.0
- Album art preview in Now Playing (`mpris:artUrl` cached thumbnails)
- Optional GPU utilization meter (AMD/Intel `sysfs` & NVIDIA `nvidia-smi`)
- Persistent notification history (last 5) and Do Not Disturb (`show-banners`) toggle
- Weather-aware Moss leaf umbrella during rain and Pomodoro focus study book prop
- Config export JSON and UI defaults reset in Preferences

## v1.2.0
- Live `monitors-changed` repositioning and `preferred_monitor` hot-reload
- Interactive shortcut capture & reset in Preferences, plus `Super + Shift + M` (`toggle-moss`)
- Multi-feed `rss_feeds` support, Focus Timer `focus_auto_break` & `focus_sound`, and Open-Meteo wind speed
- Moss time-of-day unlock greeting (`greeting_on_unlock`)
- GitHub Actions CI workflow

## v1.1.0
- Global GSettings keyboard shortcuts (`Super + Shift + A/F/W`)
- Wallpaper-synced `"auto"` color scheme with live `gsettings` wallpaper watcher
- IP-based auto-city weather fallback, relative Agenda countdown badges, configurable `focus_min` / `break_min`
- Lock-screen Moss (`moss.show_on_lock_screen`) and **Summarize my day** menu action
