# Changelog

All notable changes to **Ubuntu Forest Mint Theme** are documented here.

## v2.0.3
- Fixed menu item clicks being swallowed on `button-press-event` by switching click-outside dismissal to coordinate-checked `button-release-event`
- Added dedicated **Theme Configuration** launcher icon (`preferences-desktop-theme-symbolic`) on the vertical rail calling `openPreferences()`
- Widened Volume (`256px`) and Brightness (`236px`) popovers so the `+` button no longer clips past the edge

## v2.0.2
- Removed all theme/widget/layout configuration items from the rail Control Panel (kept only **Brightness**, **Play / Pause Media**, **Docker Containers**, **Smart Home Hub**, **System Settings**)
- Fixed Wayland popover clicks by registering all rail/panel menus via `Main.layoutManager.addChrome(..., { trackFullscreen: true })` and expanding button hit targets (`x_expand: true`)

## v2.0.1
- Removed theme configuration items (**Color Themes**, **Theme Preferences**) from the rail Control Panel menu
- Fixed disposed-actor errors in `journalctl` during extension `disable()` / session shutdown (`rail.js`, `widgets.js`, `extension.js`)

## v2.0.0
- **Layout & Window Ergonomics 2.0**:
  - 16px snap-to-grid dragging for desktop widget panels (`layout_edit_mode`)
  - Floating top-center **"Drag Widgets to Move • Reset | Done"** pill while editing layout
  - Persistent `collapsed_sections` in `config.json` across reloads
  - **Collapse / Expand All** & **Reset Widget Positions** in the Control Panel
- **Companion 2.0**:
  - **Match Name & Skin** button in Preferences for `Moss`, `Pebble`, `Bramble`, `Lumi`, and `Pip`
  - Custom `moss.greeting_text` on unlock & **Do a Flip!** trick in companion menu
- **Widget Intelligence & Diagnostics**:
  - Multi-city `weather_cities` switcher (click Weather city label to cycle)
  - Checklist `(done/total)` progress counter in `TO DO` header
  - Click-outside-to-dismiss for all rail/panel popovers + stale `theme-override-*.css` cache cleanup
  - **Import Config JSON** in Preferences & `forest_data.py doctor` CLI diagnostics

## v1.9.4
- Configurable drag-and-drop widget repositioning (`layout_edit_mode` + `widget_positions` persistence) with **Toggle Drag Layout** in Control Panel and **Reset Widget Positions** in Preferences
- Minimize/collapse chevron on every desktop widget section (`_makeSection`)
- **Minimize Theme Configuration** (`window-minimize-symbolic`) button on the Preferences window header

## v1.9.3
- Added **Desktop Wallpaper** picker (`Choose Image...` + restore default) in Preferences (`org.gnome.desktop.background` `picture-uri` / `picture-uri-dark`) and **Change Wallpaper** shortcut in the Control Panel menu

## v1.9.2
- Decluttered the vertical rail: kept essentials (**AI Mic**, **Sound**, **Wi-Fi**, **Bluetooth**, **Battery**, **Power**) on the rail and consolidated secondary tools (**Brightness**, **Media**, **Themes**, **Widgets**, **Docker**, **Smart Home**, **Notifications**, **Quick Settings**, **Theme Preferences**, **System Settings**) into a single **Control Panel** hub button (`open-menu-symbolic`)

## v1.9.1
- Added 4 new desktop companion types alongside **Moss (Sproutling)**:
  - **Pebble** (Forest Frog with lilypad cap)
  - **Bramble** (Pine Buddy with spiky crown tufts)
  - **Lumi** (Forest Wisp with glowing halo & lantern belly)
  - **Pip** (Fox Spirit with pointed ears & wagging tail)
- Added **Companion Type** selector and live Cairo preview rendering for all 5 companions in Preferences

## v1.9.0
- Upgraded native GTK4/Libadwaita Preferences (`gnome-extensions prefs forest-mint@shalina.local`) with:
  - Visual color-swatch theme cards on the **General** tab
  - Interactive Cairo `Gtk.DrawingArea` Moss live preview (click to pat / give berry, live skin & scale redraw)
  - Direct **Preferences** button (`preferences-desktop-theme-symbolic`) on the vertical rail calling `openPreferences()`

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
