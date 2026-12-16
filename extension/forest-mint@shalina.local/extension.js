import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { MossMixin } from './moss.js';
import { PanelsMixin } from './panels.js';
import { RailMixin } from './rail.js';
import { buildThemeCss } from './themes.js';
import { WidgetsMixin } from './widgets.js';

function applyMixin(targetProto, MixinClass) {
    const descs = Object.getOwnPropertyDescriptors(MixinClass.prototype);
    delete descs.constructor;
    Object.defineProperties(targetProto, descs);
}

export default class ForestMintExtension extends Extension {
    enable() {
        this._disabled = false;
        this._timers = [];
        this._signals = [];
        this._notifs = [];
        this._widgetActors = [];
        this._draggablePanels = [];
        this._sectionBoxes = [];
        this._cleanupThemeCssCache();
        this._isPlaying = false;
        this._lastTrackQuery = '';
        this._helperPath = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'forest_data.py']);
        this._configPath = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'forest-mint', 'config.json']);
        this._cfg = this._loadConfig();
        this._applyTheme();

        if (Main.panel) {
            this._origPanelHeight = Main.panel.height;
            Main.panel.set_height(0);
            Main.panel.opacity = 0;
            Main.panel.reactive = false;
        }

        const monitor = this._getTargetMonitor();
        this._activeMonitorPref = this._cfg.preferred_monitor ?? 'primary';
        const scale = Math.min(monitor.width / 1920, monitor.height / 1080);
        const railW = Math.round(54 * scale);

        // 1. Desktop background layer (below all application windows)
        this._desktopLayer = new St.Widget({
            style_class: 'fm-desktop-layer',
            reactive: false,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });

        // Feathered forest-green contrast scrim behind widget edges (center clearing stays open)
        const scrimPath = GLib.build_filenamev([this.path, 'assets', 'scrim-overlay.png']);
        if (GLib.file_test(scrimPath, GLib.FileTest.EXISTS)) {
            const scrim = new St.Widget({
                reactive: false,
                x: 0,
                y: 0,
                width: monitor.width,
                height: monitor.height,
                style: `background-image: url("file://${scrimPath}"); background-size: cover;`,
            });
            this._desktopLayer.add_child(scrim);
        }

        Main.layoutManager._backgroundGroup.add_child(this._desktopLayer);

        // 2. Vertical Rail (blurred frosted glass, chrome with struts)
        const railPos = (this._cfg.rail_position || 'left') === 'right' ? 'right' : 'left';
        this._activeRailPos = railPos;
        this._safeCall('buildLeftRail', () => this._buildLeftRail(monitor, railW));

        // 3. Build Quieter Reference Desktop Composition
        const marginL = railPos === 'left' ? (railW + Math.round(40 * scale)) : Math.round(36 * scale);
        const marginR = railPos === 'right' ? (railW + Math.round(40 * scale)) : Math.round(36 * scale);
        const rightColW = Math.round(360 * scale);
        const rightColX = monitor.width - rightColW - marginR;

        this._safeCall('buildCenterClock', () => this._buildCenterClock(monitor, railW, scale));
        this._safeCall('buildUpperLeft', () => this._buildUpperLeft(marginL, Math.round(44 * scale), Math.round(320 * scale)));
        this._safeCall('buildLowerLeft', () => this._buildLowerLeft(marginL, monitor.height, scale));
        this._safeCall('buildAiChatWidget', () => this._buildAiChatWidget(monitor, railW, scale));
        this._safeCall('buildMossCompanion', () => this._buildMossCompanion(monitor, railW, scale));
        this._safeCall('buildUpperRight', () => this._buildUpperRight(rightColX, Math.round(44 * scale), rightColW));
        this._safeCall('buildLowerRight', () => this._buildLowerRight(rightColX, monitor.height, rightColW, scale));

        // 4. Real-time notification listener
        if (Main.messageTray) {
            this._signals.push([
                Main.messageTray,
                Main.messageTray.connect('source-added', (_tray, source) => {
                    const sid = source.connect('notification-added', (_src, notif) => {
                        this._onRealtimeNotification(source, notif);
                    });
                    this._signals.push([source, sid]);
                }),
            ]);
        }

        // 4b. Live config reload: clock format, rail label and weather unit
        // apply within seconds of saving config.json, no logout needed
        const cfgFile = Gio.File.new_for_path(this._configPath);
        if (cfgFile.query_exists(null)) {
            this._cfgMonitor = cfgFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._signals.push([this._cfgMonitor, this._cfgMonitor.connect('changed', () => this._onConfigChanged())]);
        }

        if (Main.sessionMode) {
            this._signals.push([Main.sessionMode, Main.sessionMode.connect('updated', () => this._onSessionModeChanged())]);
        }
        if (Main.layoutManager) {
            this._signals.push([Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => {
                if (this._monReloadTimer) return;
                this._monReloadTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                    this._monReloadTimer = null;
                    this._safeCall('monitorsChangedReload', () => {
                        this.disable();
                        this.enable();
                    });
                    return GLib.SOURCE_REMOVE;
                });
            })]);
        }
        this._safeCall('onSessionModeChanged', () => this._onSessionModeChanged());
        this._safeCall('registerKeybindings', () => this._registerKeybindings());

        // 4c. Click-outside-to-dismiss open rail/panel popovers (coordinate-based on release so St.Button clicked always fires)
        this._signals.push([global.stage, global.stage.connect('button-release-event', (_st, ev) => {
            const menus = [this._hubMenu, this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu, this._themeMenu];
            const anyOpen = menus.some(m => m && m.visible);
            if (!anyOpen) return Clutter.EVENT_PROPAGATE;
            const [px, py] = ev.get_coords();
            const inBox = (actor) => {
                if (!actor || !actor.visible) return false;
                const [ax, ay] = actor.get_transformed_position();
                const [aw, ah] = actor.get_size();
                return px >= ax && px <= (ax + aw) && py >= ay && py <= (ay + ah);
            };
            if (menus.some(inBox) || inBox(this._leftRail))
                return Clutter.EVENT_PROPAGATE;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this._disabled) this._hideAllMenus();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        })]);

        try {
            this._bgSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
            const onBgChange = () => {
                if ((this._cfg?.theme || '') === 'auto') {
                    this._autoThemeColors = null;
                    this._applyTheme();
                }
            };
            this._signals.push([this._bgSettings, this._bgSettings.connect('changed::picture-uri', onBgChange)]);
            this._signals.push([this._bgSettings, this._bgSettings.connect('changed::picture-uri-dark', onBgChange)]);
        } catch (_e) { }

        // 5. Start periodic updates (intervals from config.refresh_intervals)
        const ri = this._cfg.refresh_intervals || {};
        const clockSec = Math.max(1, ri.clock_sec || 1);
        const liveSec = Math.max(1, ri.system_sec || ri.mpris_sec || 2);
        const dockerSec = Math.max(10, ri.docker_sec || 15);
        const agendaSec = Math.max(10, ri.agenda_sec || 60);
        const weatherSec = Math.max(60, ri.weather_sec || 900);
        const feedSec = Math.max(60, ri.github_sec || ri.rss_sec || 1800);

        this._safeCall('updateClock', () => this._updateClock());
        this._safeCall('refreshAll', () => this._refreshAll());
        this._safeCall('restorePendingTimers', () => this._restorePendingTimers());

        this._addTimer(clockSec, () => {
            if (!this._isLocked())
                this._updateClock();
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(liveSec, () => {
            if (this._isLocked() || (!this._isWidgetEnabled('system') && !this._isWidgetEnabled('music')))
                return GLib.SOURCE_CONTINUE;
            // One helper spawn per tick serves both the system meters and the player
            this._runHelper('live', data => {
                if (data) {
                    if (this._isWidgetEnabled('system')) this._renderSystem(data.system);
                    if (this._isWidgetEnabled('music')) this._renderMpris(data.mpris);
                }
            });
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(dockerSec, () => {
            if (!this._isLocked() && this._isWidgetEnabled('docker') && this._dockerMenu?.visible)
                this._runHelper('docker', data => this._renderDocker(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(agendaSec, () => {
            if (!this._isLocked() && this._isWidgetEnabled('agenda'))
                this._runHelper('agenda', data => this._renderAgenda(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(weatherSec, () => {
            if (!this._isLocked() && this._isWidgetEnabled('weather'))
                this._runHelper('weather', data => this._renderWeather(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(feedSec, () => {
            if (this._isLocked())
                return GLib.SOURCE_CONTINUE;
            if (this._isWidgetEnabled('github'))
                this._runHelper('github', data => this._renderGithub(data));
            if (this._isWidgetEnabled('rss'))
                this._runHelper('rss', data => this._renderRss(data));
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        this._disabled = true;
        this._unregisterKeybindings();
        this._bgSettings = null;
        this._autoThemeColors = null;
        for (const id of this._timers)
            GLib.Source.remove(id);
        this._timers = [];
        this._stopMossTimer();
        if (this._batAnimTimer) {
            GLib.Source.remove(this._batAnimTimer);
            this._batAnimTimer = null;
        }
        if (this._mossDragStageSig) {
            try { global.stage.disconnect(this._mossDragStageSig); } catch (_e) { }
            this._mossDragStageSig = null;
        }
        if (this._aiCancellable) {
            try { this._aiCancellable.cancel(); } catch (_e) { }
            this._aiCancellable = null;
        }
        if (this._cfgReloadTimer) {
            GLib.Source.remove(this._cfgReloadTimer);
            this._cfgReloadTimer = null;
        }
        if (this._monReloadTimer) {
            GLib.Source.remove(this._monReloadTimer);
            this._monReloadTimer = null;
        }
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = null;
        }
        if (this._focusTimer) {
            GLib.Source.remove(this._focusTimer);
            this._focusTimer = null;
        }
        if (this._toast) {
            try { Main.layoutManager.removeChrome(this._toast); } catch (_e) { }
            this._toast.destroy();
            this._toast = null;
        }

        for (const [obj, sigId] of this._signals) {
            try {
                obj.disconnect(sigId);
            } catch (_e) {
                // already destroyed
            }
        }
        this._signals = [];

        for (const p of [this._hubMenu, this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu, this._themeMenu]) {
            if (p) {
                try { Main.layoutManager.removeChrome(p); } catch (_e) { }
                try { if (p.get_parent()) p.get_parent().remove_child(p); } catch (_e) { }
                p.destroy();
            }
        }
        this._hubMenu = null;
        this._powerMenu = null;
        this._volMenu = null;
        this._brightMenu = null;
        this._wifiMenu = null;
        this._dockerMenu = null;
        this._shMenu = null;
        this._mossMenu = null;
        this._widgetsMenu = null;
        this._themeMenu = null;
        this._widgetActors = [];
        this._draggablePanels = [];
        this._sectionBoxes = [];
        if (this._layoutEditPill) {
            try { Main.layoutManager.removeChrome(this._layoutEditPill); } catch (_e) { }
            this._layoutEditPill.destroy();
            this._layoutEditPill = null;
        }
        this._unloadTheme();
        this._cleanupThemeCssCache();
        if (this._mossArea) {
            try {
                const p = this._mossArea.get_parent();
                if (p && p !== this._desktopLayer)
                    p.remove_child(this._mossArea);
            } catch (_e) { }
            if (this._mossArea.get_parent() !== this._desktopLayer) {
                try { this._mossArea.destroy(); } catch (_e) { }
            }
        }
        this._mossMenu = null;
        this._mossArea = null;

        if (this._leftRail) {
            Main.layoutManager.removeChrome(this._leftRail);
            this._leftRail.destroy();
            this._leftRail = null;
        }
        this._runningAppsBox = null;
        this._wsBox = null;
        this._railDateLbl = null;
        this._railTimeLbl = null;
        this._railBatIcon = null;
        this._railBatLbl = null;
        this._railBatBtn = null;
        this._railLabel = null;
        if (this._desktopLayer) {
            this._desktopLayer.destroy();
            this._desktopLayer = null;
        }
        if (Main.panel) {
            Main.panel.set_height(this._origPanelHeight || 32);
            Main.panel.opacity = 255;
            Main.panel.reactive = true;
            Main.panel.show();
        }
    }

    _onConfigChanged() {
        if (Date.now() - (this._lastConfigWriteMs || 0) < 1200)
            return;
        // Debounce: editors fire several events per save
        if (this._cfgReloadTimer)
            return;
        this._cfgReloadTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._cfgReloadTimer = null;
            this._cfg = this._loadConfig();
            const newMonPref = this._cfg.preferred_monitor ?? 'primary';
            const newRailPos = (this._cfg.rail_position || 'left') === 'right' ? 'right' : 'left';
            if ((this._activeMonitorPref !== undefined && newMonPref !== this._activeMonitorPref) ||
                (this._activeRailPos !== undefined && newRailPos !== this._activeRailPos)) {
                this._safeCall('monitorPrefReload', () => {
                    this.disable();
                    this.enable();
                });
                return GLib.SOURCE_REMOVE;
            }
            this._mossKeepRunningOnLock = this._cfg.moss_keep_running_on_lock === true;
            if ((this._cfg?.theme || '') === 'auto' && !this._autoThemeColors)
                this._autoThemeColors = null;
            this._applyTheme();
            this._applyWidgetVisibility();
            this._syncDraggablePanels();
            this._onSessionModeChanged();
            if (!this._focusRunning && this._resetFocusTimer)
                this._resetFocusTimer();
            if (this._railLabel)
                this._railLabel.text = this._cfg.rail_label || 'UBUNTU 26.04 LTS PERSONAL';
            // Clock format applies on the next tick; weather unit on the next fetch
            this._runHelper('weather', d => this._renderWeather(d));
            return GLib.SOURCE_REMOVE;
        });
    }

    _setDesktopTimer(secs, msg) {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, secs * 1000, () => {
            this._timerId = null;
            this._showToast(`⏱ ${msg}`);
            return GLib.SOURCE_REMOVE;
        });
        this._savePendingTimer(secs * 1000, msg);
    }

    _savePendingTimer(ms, msg) {
        try {
            const f = GLib.build_filenamev([
                GLib.get_home_dir(), '.cache', 'forest-mint', 'pending_timers.json',
            ]);
            let list = [];
            const c = Gio.File.new_for_path(f);
            if (c.query_exists(null)) {
                const [, txt] = c.load_contents(null);
                list = JSON.parse(txt ? txt.toString() : '[]');
            }
            list.push({ due: Date.now() + ms, msg });
            const data = JSON.stringify(list, null, 1);
            GLib.mkdir_with_parents(GLib.path_get_dirname(f), 0o755);
            Gio.File.new_for_path(f).replace_contents(new GLib.Bytes(data), null, false, null, null);
        } catch (_e) { }
    }

    _restorePendingTimers() {
        try {
            const f = GLib.build_filenamev([
                GLib.get_home_dir(), '.cache', 'forest-mint', 'pending_timers.json',
            ]);
            const c = Gio.File.new_for_path(f);
            if (!c.query_exists(null))
                return;
            const [, txt] = c.load_contents(null);
            if (!txt)
                return;
            const items = JSON.parse(txt.toString());
            const now = Date.now();
            const live = items.filter(x => x.due > now && x.msg);
            Gio.File.new_for_path(f).delete(null);
            for (const t of live) {
                const ms = Math.max(1000, t.due - now);
                this._addTimer(1, () => {
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                        this._showToast(`⏱ ${t.msg}`);
                        return GLib.SOURCE_REMOVE;
                    });
                    return GLib.SOURCE_REMOVE;
                });
            }
        } catch (_e) { }
    }

    _showToast(text) {
        if (this._toast) {
            this._toast.destroy();
            this._toast = null;
        }
        const m = global.display.get_monitor(0);
        const lbl = new St.Label({ text, style_class: 'fm-toast' });
        this._toast = new St.BoxLayout({
            x: m.x + m.width / 2 - 120,
            y: m.y + m.height - 60,
            width: 240,
        });
        this._toast.add_child(lbl);
        Main.layoutManager.addChrome(this._toast, {});
        this._toast.show();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            if (this._toast) {
                Main.layoutManager.removeChrome(this._toast);
                this._toast.destroy();
                this._toast = null;
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _addTimer(sec, fn) {
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, sec, fn);
        this._timers.push(id);
    }

    _applyTheme() {
        try {
            if ((this._cfg?.theme || '') === 'auto' && !this._autoThemeColors) {
                this._runHelper('wallpaper-colors', cols => {
                    if (cols?.accent) {
                        this._autoThemeColors = cols;
                        this._applyTheme();
                    }
                });
            }
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            const prevFile = this._themeCssFile;
            this._unloadTheme();
            if (prevFile) {
                try { prevFile.delete(null); } catch (_e) { }
            }
            this._themeSeq = (this._themeSeq || 0) + 1;
            const cssPath = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'forest-mint', `theme-override-${this._themeSeq}.css`]);
            GLib.mkdir_with_parents(GLib.path_get_dirname(cssPath), 0o755);
            GLib.file_set_contents(cssPath, buildThemeCss({ ...this._cfg, _auto_theme_colors: this._autoThemeColors }));
            const file = Gio.File.new_for_path(cssPath);
            if (theme && theme.load_stylesheet(file)) {
                this._themeCssFile = file;
            }
            for (const root of [this._desktopLayer, this._leftRail, this._hubMenu, this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu, this._themeMenu]) {
                if (root) {
                    try {
                        root.add_style_class_name('fm-theme-refresh');
                        root.remove_style_class_name('fm-theme-refresh');
                        root.queue_relayout();
                    } catch (_e) { }
                }
            }
        } catch (_e) { }
    }

    _registerKeybindings() {
        try {
            this._kbSettings = this.getSettings('org.gnome.shell.extensions.forest-mint');
            const flags = Meta.KeyBindingFlags.NONE;
            const mode = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
            Main.wm.addKeybinding('toggle-ai', this._kbSettings, flags, mode, () => {
                if (this._isLocked() || !this._aiBox) return;
                this._aiBox.visible = !this._aiBox.visible;
                if (this._aiBox.visible && this._aiEntry)
                    this._aiEntry.grab_key_focus();
            });
            Main.wm.addKeybinding('toggle-focus', this._kbSettings, flags, mode, () => {
                if (this._isLocked()) return;
                if (this._toggleFocusTimer) this._toggleFocusTimer();
            });
            Main.wm.addKeybinding('toggle-widgets', this._kbSettings, flags, mode, () => {
                if (this._isLocked() || !this._desktopLayer) return;
                this._desktopLayer.visible = !this._desktopLayer.visible;
            });
            Main.wm.addKeybinding('toggle-moss', this._kbSettings, flags, mode, () => {
                if (this._isLocked()) return;
                const next = !this._isWidgetEnabled('moss');
                this._cfg.moss_enabled = next;
                this._cfg.widgets = this._cfg.widgets || {};
                this._cfg.widgets.moss = next;
                this._saveConfig(this._cfg);
                this._applyWidgetVisibility();
            });
        } catch (_e) { }
    }

    _unregisterKeybindings() {
        try {
            for (const name of ['toggle-ai', 'toggle-focus', 'toggle-widgets', 'toggle-moss'])
                Main.wm.removeKeybinding(name);
        } catch (_e) { }
        this._kbSettings = null;
    }

    _cleanupThemeCssCache() {
        try {
            const dirPath = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'forest-mint']);
            const dir = Gio.File.new_for_path(dirPath);
            if (!dir.query_exists(null)) return;
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            const keepName = this._themeCssFile ? this._themeCssFile.get_basename() : '';
            while ((info = en.next_file(null)) !== null) {
                const name = info.get_name();
                if (/^theme-override.*\.css$/.test(name) && name !== keepName) {
                    try { dir.get_child(name).delete(null); } catch (_e) { }
                }
            }
        } catch (_e) { }
    }

    _unloadTheme() {
        try {
            if (this._themeCssFile) {
                const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
                if (theme) theme.unload_stylesheet(this._themeCssFile);
                this._themeCssFile = null;
            }
        } catch (_e) { }
    }

    _loadConfig() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._configPath);
            if (ok)
                return JSON.parse(new TextDecoder().decode(bytes));
        } catch (_e) {
            // fallback
        }
        return { city: 'Pune', rail_label: 'UBUNTU 26.04 LTS PERSONAL' };
    }

    _saveConfig(cfg) {
        try {
            this._lastConfigWriteMs = Date.now();
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._configPath), 0o755);
            GLib.file_set_contents(this._configPath, JSON.stringify(cfg, null, 2));
            this._cfg = cfg;
        } catch (_e) { }
    }

    _getTargetMonitor() {
        const monitors = Main.layoutManager.monitors;
        const pref = this._cfg.preferred_monitor;
        if (typeof pref === 'number' && monitors[pref])
            return monitors[pref];
        return Main.layoutManager.primaryMonitor || monitors[0];
    }

    _runHelper(cmd, callback, extraArgs = [], cancellable = null) {
        try {
            const argv = ['python3', this._helperPath, cmd, ...extraArgs];
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, cancellable, (p, res) => {
                if (this._disabled) return;
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    if (stdout && stdout.trim())
                        callback(JSON.parse(stdout.trim()));
                    else
                        callback(null);
                } catch (_e) {
                    callback(null);
                }
            });
            return proc;
        } catch (_e) {
            callback(null);
            return null;
        }
    }

    _safeCall(label, fn) {
        try {
            return fn();
        } catch (e) {
            console.error(`[forest-mint] ${label}:`, e);
            return undefined;
        }
    }

    _isLocked() {
        return Main.sessionMode?.currentMode === 'unlock-dialog';
    }

    _refreshAll() {
        if (this._isLocked())
            return;
        if (this._isWidgetEnabled('weather'))
            this._runHelper('weather', d => this._renderWeather(d));
        if (this._isWidgetEnabled('todos'))
            this._runHelper('todos', d => this._renderTodos(d));
        if (this._isWidgetEnabled('notes'))
            this._runHelper('notes', d => this._renderNotes(d));
        if (this._isWidgetEnabled('system') || this._isWidgetEnabled('music')) {
            this._runHelper('live', d => {
                if (d) {
                    if (this._isWidgetEnabled('system')) this._renderSystem(d.system);
                    if (this._isWidgetEnabled('music')) this._renderMpris(d.mpris);
                }
            });
        }
        if (this._isWidgetEnabled('agenda'))
            this._runHelper('agenda', d => this._renderAgenda(d));
        if (this._isWidgetEnabled('github'))
            this._runHelper('github', d => this._renderGithub(d));
        if (this._isWidgetEnabled('rss'))
            this._runHelper('rss', d => this._renderRss(d));
        if (this._isWidgetEnabled('ai'))
            this._runHelper('ai', d => this._renderAiHistory(d?.history || []), ['--action', 'history']);
        this._runHelper('control', d => this._renderControls(d), ['--action', 'status']);
    }

    _makeSection(title, width, actionIconName = null, onAction = null) {
        const box = new St.BoxLayout({ vertical: true, width, reactive: false });
        const hdrRow = new St.BoxLayout({ style_class: 'fm-sec-row', reactive: true });
        hdrRow.add_child(new St.Label({ text: title, style_class: 'fm-sec-header', x_expand: true }));
        if (actionIconName && onAction) {
            const btn = new St.Button({
                style_class: 'fm-sec-action',
                child: new St.Icon({ icon_name: actionIconName, icon_size: 13 }),
            });
            btn.connect('clicked', onAction);
            hdrRow.add_child(btn);
        }
        const savedCollapsed = Array.isArray(this._cfg?.collapsed_sections) && this._cfg.collapsed_sections.includes(title);
        let collapsed = savedCollapsed;
        const minIcon = new St.Icon({ icon_name: collapsed ? 'pan-end-symbolic' : 'pan-down-symbolic', icon_size: 13 });
        const minBtn = new St.Button({ style_class: 'fm-sec-action', child: minIcon });
        const applyCollapse = (val, persist = false) => {
            collapsed = val;
            minIcon.icon_name = collapsed ? 'pan-end-symbolic' : 'pan-down-symbolic';
            const children = box.get_children();
            for (let i = 2; i < children.length; i++)
                children[i].visible = !collapsed;
            if (persist) {
                const cfg = this._loadConfig();
                const list = Array.isArray(cfg.collapsed_sections) ? cfg.collapsed_sections : [];
                const next = collapsed ? [...new Set([...list, title])] : list.filter(t => t !== title);
                cfg.collapsed_sections = next;
                this._saveConfig(cfg);
            }
        };
        minBtn.connect('clicked', () => applyCollapse(!collapsed, true));
        hdrRow.add_child(minBtn);
        box.add_child(hdrRow);
        box.add_child(new St.Widget({ style_class: 'fm-divider' }));
        if (collapsed) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                applyCollapse(true, false);
                return GLib.SOURCE_REMOVE;
            });
        }
        if (this._sectionBoxes)
            this._sectionBoxes.push({ title, applyCollapse, isCollapsed: () => collapsed });
        return box;
    }

    _setAllSectionsCollapsed(collapse) {
        const list = [];
        for (const s of (this._sectionBoxes || [])) {
            s.applyCollapse(collapse, false);
            if (collapse) list.push(s.title);
        }
        const cfg = this._loadConfig();
        cfg.collapsed_sections = list;
        this._saveConfig(cfg);
    }

    _registerDraggablePanel(key, actor, defaultReactive = false) {
        if (!actor) return actor;
        const pos = this._cfg?.widget_positions?.[key];
        if (Array.isArray(pos) && pos.length === 2 && Number.isFinite(pos[0]) && Number.isFinite(pos[1])) {
            actor.x = pos[0];
            actor.y = pos[1];
        }
        let dragging = false;
        let startX = 0, startY = 0, origX = 0, origY = 0;
        actor.connect('button-press-event', (_a, ev) => {
            if (this._cfg?.layout_edit_mode !== true || ev.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            dragging = true;
            const [px, py] = ev.get_coords();
            startX = px;
            startY = py;
            origX = actor.x;
            origY = actor.y;
            return Clutter.EVENT_STOP;
        });
        actor.connect('motion-event', (_a, ev) => {
            if (!dragging) return Clutter.EVENT_PROPAGATE;
            const [px, py] = ev.get_coords();
            const mon = this._getTargetMonitor() || { x: 0, y: 0, width: 1920, height: 1080 };
            const rawX = origX + (px - startX);
            const rawY = origY + (py - startY);
            const snapX = Math.round(rawX / 16) * 16;
            const snapY = Math.round(rawY / 16) * 16;
            actor.x = Math.max(0, Math.min(mon.width - 80, snapX));
            actor.y = Math.max(0, Math.min(mon.height - 60, snapY));
            return Clutter.EVENT_STOP;
        });
        actor.connect('button-release-event', () => {
            if (!dragging) return Clutter.EVENT_PROPAGATE;
            dragging = false;
            const cfg = this._loadConfig();
            cfg.widget_positions = cfg.widget_positions || {};
            cfg.widget_positions[key] = [Math.round(actor.x), Math.round(actor.y)];
            this._saveConfig(cfg);
            return Clutter.EVENT_STOP;
        });
        this._draggablePanels.push({ key, actor, defaultReactive, defX: actor.x, defY: actor.y });
        this._syncDraggablePanels();
        return actor;
    }

    _syncDraggablePanels() {
        const editOn = this._cfg?.layout_edit_mode === true;
        for (const p of (this._draggablePanels || [])) {
            try {
                p.actor.reactive = editOn ? true : p.defaultReactive;
                p.actor.style = editOn
                    ? 'border: 1px dashed rgba(156, 246, 200, 0.55); border-radius: 10px; padding: 4px;'
                    : '';
                const saved = this._cfg?.widget_positions?.[p.key];
                if (!saved && (!this._cfg?.widget_positions || Object.keys(this._cfg.widget_positions).length === 0)) {
                    p.actor.x = p.defX;
                    p.actor.y = p.defY;
                }
            } catch (_e) { }
        }
        if (editOn && !this._layoutEditPill) {
            const mon = this._getTargetMonitor() || { x: 0, y: 0, width: 1920, height: 1080 };
            const pill = new St.BoxLayout({
                style_class: 'fm-power-menu fm-row-gap-sm',
                reactive: true,
                x: mon.x + Math.round((mon.width - 300) / 2),
                y: mon.y + 14,
            });
            pill.add_child(new St.Label({ text: 'Drag Widgets to Move', style_class: 'fm-track-title', y_align: Clutter.ActorAlign.CENTER }));
            const rstBtn = new St.Button({ label: 'Reset', style_class: 'fm-media-btn', reactive: true });
            rstBtn.connect('clicked', () => {
                const cfg = this._loadConfig();
                cfg.widget_positions = {};
                this._saveConfig(cfg);
                this._syncDraggablePanels();
            });
            const doneBtn = new St.Button({ label: 'Done', style_class: 'fm-media-btn', reactive: true });
            doneBtn.connect('clicked', () => {
                const cfg = this._loadConfig();
                cfg.layout_edit_mode = false;
                this._saveConfig(cfg);
                this._syncDraggablePanels();
            });
            pill.add_child(rstBtn);
            pill.add_child(doneBtn);
            Main.layoutManager.addChrome(pill, {});
            this._layoutEditPill = pill;
        } else if (!editOn && this._layoutEditPill) {
            try { Main.layoutManager.removeChrome(this._layoutEditPill); } catch (_e) { }
            this._layoutEditPill.destroy();
            this._layoutEditPill = null;
        }
    }

    // Per-widget on/off toggles (config.widgets); widgets stay on unless set false
    _isWidgetEnabled(key) {
        if (key === 'moss') {
            if (this._cfg.widgets && typeof this._cfg.widgets.moss === 'boolean')
                return this._cfg.widgets.moss;
            return this._cfg.moss_enabled !== false;
        }
        return ((this._cfg.widgets || {})[key]) !== false;
    }

    _widgetOn(key, actor) {
        if (actor) {
            if (this._widgetActors)
                this._widgetActors.push([key, actor]);
            actor.visible = this._isWidgetEnabled(key);
        }
        return actor;
    }

    _applyWidgetVisibility() {
        for (const [key, actor] of (this._widgetActors || [])) {
            try {
                actor.visible = this._isWidgetEnabled(key);
            } catch (_e) { }
        }
        if (!this._isWidgetEnabled('ai') && this._aiBox)
            this._aiBox.visible = false;
        if (!this._isWidgetEnabled('docker') && this._dockerMenu)
            this._dockerMenu.visible = false;
        if (!this._isWidgetEnabled('smarthome') && this._shMenu)
            this._shMenu.visible = false;

        const wantMoss = this._isWidgetEnabled('moss');
        this._mossEnabled = wantMoss;
        if (!wantMoss) {
            if (this._mossArea) this._mossArea.visible = false;
            this._stopMossTimer();
        } else {
            if (!this._mossArea && this._mossMonitor) {
                this._buildMossCompanion(this._mossMonitor, this._mossRailW, 1);
            } else if (this._mossArea) {
                this._mossArea.visible = true;
            }
            this._onSessionModeChanged();
        }
        this._updateMossDock();
    }

}

applyMixin(ForestMintExtension.prototype, RailMixin);
applyMixin(ForestMintExtension.prototype, PanelsMixin);
applyMixin(ForestMintExtension.prototype, MossMixin);
applyMixin(ForestMintExtension.prototype, WidgetsMixin);
