# Forest Mint Desktop Theme (Ubuntu 26.04.1 LTS / GNOME 50)

A native GNOME Shell 50 desktop composition and command center layered directly over your wallpaper (`Main.layoutManager._backgroundGroup`), keeping ordinary application windows unobstructed while putting live widgets, AI voice/text chat, an animated desktop companion (**Moss**), Docker management, and local Smart Home controls one click away.

![Forest Mint Desktop](docs/desktop.jpg)

<details>
<summary>Smart Home Hub Panel Preview (Jio AirFiber, Bluetooth Speaker, Android TV Remote, Alexa Matter)</summary>

![Smart Home Hub](docs/smarthome.jpg)

</details>

## Features

- **Left Frosted Vertical Rail**:
  - Workspace switcher, Show Desktop, App Drawer, Notifications, Quick Settings, Settings, and Power menu (Suspend, Restart, Power Off, Logout).
  - Quick popovers for **Volume** (`wpctl`), **Brightness** (`org.freedesktop.login1`), **Wi-Fi** (`nmcli` scan/connect/toggle), **Bluetooth** (`bluetoothctl`), **Color Scheme** (5 live presets), and **Widgets** (one-click toggle for all 16 widgets).
  - **Docker Containers Panel**: Scrollable list of all containers with live status and start/stop/restart controls.
  - **Smart Home Hub Panel**:
    - **Router** (`Jio AirFiber` / default gateway): Live ping latency, copy IP, open admin UI.
    - **Bluetooth Speaker** (`Aavante Bar 1190`): Connect/disconnect, set as default PipeWire audio output, volume/mute.
    - **Android / Google TV** (`Family Room TV`): Play/Pause, Volume +/-, expandable D-Pad remote (`← ↑ OK ↓ → Back Home Mute`), separate Power control.
    - **Alexa Matter Bridge** (`home-assistant-matter-hub`): Live commissioning & fabric status.
    - **Alexa TTS**: Optional Echo Dot announcement bar when `alexa_media` is configured.
- **Desktop Widgets (Wallpaper Layer)**:
  - **Upper Center**: Oversized mint 24-hour clock (`tabular-nums`) and date.
  - **Upper Left**: Live weather (Open-Meteo, default `Pune`) + persistent interactive To-Do checklist.
  - **Lower Left**: MPRIS Now Playing widget with track metadata, playback controls, volume, synced lyrics, and a **Focus Timer** (25:00 Focus / 5:00 Break).
  - **Upper Right**: Live desktop notifications + ICS Agenda (`agenda.ics`) + real-time CPU, Memory, Disk, and Network meters.
  - **Lower Right**: Persistent **Quick Notes**, live GitHub contributions heatmap, annual count, streak & repo stats (`chetanupare`), plus Hacker News / RSS feed.
  - **Bottom Center**: **FreeLLM AI Assistant** with voice mic auto-capture, TTS voice replay, conversation history, request cancellation, and desktop control actions (including config changes: "change city to Delhi", "use fahrenheit", "turn off Moss", "use 12-hour clock"). Tools Moss can run on your behalf: open apps, open a URL in the browser, open a terminal, web search (DuckDuckGo), quick notes ("remember X"), math, desktop timers/reminders (they survive a logout), volume/brightness, Wi-Fi, Docker, smart-home and media control.
- **Moss Desktop Companion**:
  - Pixel companion rendered directly inside the Wayland desktop layer via `St.DrawingArea` + Cairo (with a standalone GTK3+Cairo copy at `~/.local/bin/moss.py`).
  - Configurable via `moss` in `config.json` and the **Moss** tab in `gnome-extensions prefs forest-mint@shalina.local`: **5 skins** (`terracotta`, `forest-moss`, `ocean-slime`, `sakura-puff`, `midnight-ink`), **size/scale** (`0.8x`–`1.4x`), **autonomous roaming**, **sleep timeout**, **thought bubbles**, **fireflies**, and **run on lock screen** (`moss_keep_running_on_lock`).
  - Perches above the FreeLLM chat panel (or beside the rail launcher when collapsed), tracks gaze while typing, reacts to FreeLLM events (`wake`, `approach`, `thinking`, `cheer`, `fail`, `sleep`), supports petting, dragging with persistent free placement, and a right-click treats menu (**Give Moss a berry**, **Play peekaboo**, **Take a nap**, **Run on lock screen**, **Disable Moss**).
- **Dynamic Color Schemes**:
  - 5 built-in presets (`forest-mint`, `midnight-cyan`, `amber-moss`, `sakura-dusk`, `monochrome-slate`) plus custom `theme_colors` overrides (`accent`, `accent_soft`, `accent_fg`, `muted`, `text`, `surface_rgb`), hot-reloaded live via `St.ThemeContext`.

## Requirements

- **OS**: Ubuntu 26.04.1 LTS (or Ubuntu 24.04+ with GNOME Shell 46–50)
- **Session**: Wayland or X11
- **Packages**: `python3`, `python3-gi`, `python3-cairo`, `gir1.2-gtk-3.0`, `playerctl`, `curl`
- **Optional**: `docker` (for Docker panel & Smart Home Hub stack), `wpctl` / `pactl` / `nmcli` / `bluetoothctl`

## Installation

```bash
git clone https://github.com/chetanupare/ubuntu-forest-mint-theme.git
cd ubuntu-forest-mint-theme
chmod +x install.sh uninstall.sh
./install.sh
```

What `install.sh` does:
1. Detects OS, GNOME Shell version, session type (`wayland`/`x11`), resolution, and scaling.
2. Backs up your original GNOME `gsettings` once to `~/.local/share/forest-mint-backup/gsettings.env` (preserved across reinstalls).
3. Installs `forest_data.py`, `moss.py`, and `forest-mint-moss` to `~/.local/bin/`.
4. Copies default `config.json`, `todos.json`, and `agenda.ics` to `~/.config/forest-mint/` **only if they do not already exist** (preserving your edits on reinstall).
5. Installs the wallpaper to `~/.local/share/forest-mint/` and enables `forest-mint@shalina.local`.

*(On Wayland, if GNOME Shell hasn't scanned the new extension yet, log out and log back in once.)*

## Configuration

All personal settings live in `~/.config/forest-mint/config.json`:

```json
{
  "city": "Pune",
  "weather_unit": "celsius",
  "clock_24h": true,
  "preferred_monitor": "primary",
  "calendar_ics": "~/.config/forest-mint/agenda.ics",
  "todos_file": "~/.config/forest-mint/todos.json",
  "github_username": "chetanupare",
  "freellm_url": "http://127.0.0.1:3001",
  "freellm_api_key": "",
  "freellm_model": "auto",
  "freellm_voice": "alloy",
  "ha_url": "http://127.0.0.1:8123",
  "ha_token": "",
  "matter_hub_url": "http://127.0.0.1:8482",
  "bt_speaker_mac": "D5:1A:86:26:88:23",
  "bt_speaker_name": "Aavante Bar 1190",
  "rss_url": "https://hnrss.org/frontpage",
  "rss_source_label": "Hacker News",
  "rail_label": "UBUNTU 26.04 LTS PERSONAL",
  "theme": "forest-mint",
  "theme_colors": {},
  "focus_min": 25,
  "break_min": 5,
  "refresh_intervals": {
    "clock_sec": 1,
    "system_sec": 2,
    "mpris_sec": 2,
    "docker_sec": 15,
    "agenda_sec": 60,
    "weather_sec": 900,
    "github_sec": 1800,
    "rss_sec": 1800
  },
  "moss_enabled": true,
  "moss_keep_running_on_lock": false,
  "moss": {
    "name": "Moss",
    "skin": "terracotta",
    "scale": 1.0,
    "roam_enabled": true,
    "sleep_timeout_sec": 25,
    "show_thought_bubbles": true,
    "show_fireflies": true,
    "show_on_lock_screen": false
  },
  "widgets": {
    "clock": true,
    "weather": true,
    "todos": true,
    "music": true,
    "lyrics": true,
    "focus": true,
    "notifications": true,
    "agenda": true,
    "system": true,
    "notes": true,
    "github": true,
    "rss": true,
    "docker": true,
    "smarthome": true,
    "ai": true,
    "moss": true
  }
}
```

> **Security note**: Keep your `freellm_api_key` and `ha_token` only in `~/.config/forest-mint/config.json` — never commit secrets to the repository `config.json`.

### Changing Settings After Install

Every option above can be changed from one command, no manual JSON editing:

```bash
# See all options with their current values and what they do
~/.local/bin/forest_data.py config

# Read one option
~/.local/bin/forest_data.py config --action get --arg city

# Change an option (types are inferred: true/false, numbers, JSON, or plain text)
~/.local/bin/forest_data.py config --action set --arg "city=London"
~/.local/bin/forest_data.py config --action set --arg "weather_unit=fahrenheit"
~/.local/bin/forest_data.py config --action set --arg "clock_24h=false"
~/.local/bin/forest_data.py config --action set --arg "moss_enabled=false"
~/.local/bin/forest_data.py config --action set --arg 'refresh_intervals={"system_sec": 4}'

# Remove an option (falls back to the default)
~/.local/bin/forest_data.py config --action unset --arg rail_label

# Open config.json in your default editor
~/.local/bin/forest_data.py config --action open
```

All widget toggles (`widgets.*`), `moss_enabled`, `moss_keep_running_on_lock`, weather, city, units, clock format, and rail label apply live within seconds of saving `config.json`—or directly via the left-rail **Widgets** menu (`view-grid-symbolic`) and the 4-tab `gnome-extensions prefs forest-mint@shalina.local` window (**General**, **Moss**, **Widgets**, **Integrations**). Monitor or rail-position changes reload the HUD automatically. Secrets are masked when you list or get them.

To update extension files and helpers after pulling changes without touching your config or backups:

```bash
./install.sh --update
```

### Toggle Moss Independently

```bash
~/.local/bin/forest-mint-moss status
~/.local/bin/forest-mint-moss off
~/.local/bin/forest-mint-moss on
```

### Keyboard Shortcuts & Themes

- **Global Shortcuts** (via `org.gnome.shell.extensions.forest-mint` GSettings):
  - `Super + Shift + A` — Toggle AI Assistant
  - `Super + Shift + F` — Start / Pause Focus Timer
  - `Super + Shift + W` — Show / Hide Desktop HUD Widgets
  - `Super + Shift + M` — Show / Hide Moss Companion
- **Customizable Shortcuts**: Click any shortcut row in `gnome-extensions prefs forest-mint@shalina.local` to rebind or reset it.
- **Wallpaper-Synced Theme**: Set `"theme": "auto"` (or select **Auto (Wallpaper)** in Preferences / the rail palette menu) to extract accent & surface colors directly from your GNOME wallpaper.

### Reload Extension

```bash
gnome-extensions disable forest-mint@shalina.local && sleep 1 && gnome-extensions enable forest-mint@shalina.local
```

## Verification

```bash
python3 ~/.local/bin/forest_data.py all
python3 ~/.local/bin/forest_data.py doctor
python3 ~/.local/bin/forest_data.py smarthome
python3 ~/.local/bin/forest_data.py docker
python3 -m unittest discover -s tests -v
```

## Uninstall & Restore Original GNOME Settings

```bash
./uninstall.sh
```

Restores your backed-up `gsettings`, disables `forest-mint@shalina.local`, and re-enables the default Ubuntu dock and desktop icons.

## Credits

- Design and desktop HUD approach inspired by [caelestia-desktop-hud](https://github.com/atheon006/caelestia-desktop-hud).

## License

MIT — see [LICENSE](LICENSE).
