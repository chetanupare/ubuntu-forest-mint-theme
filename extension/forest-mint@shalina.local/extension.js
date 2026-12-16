import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

const MONTHS_EN = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_SHORT_EN = [
    'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
    'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];
const DAYS_EN = [
    'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

export default class ForestMintExtension extends Extension {
    enable() {
        this._timers = [];
        this._signals = [];
        this._notifs = [];
        this._widgetActors = [];
        this._isPlaying = false;
        this._lastTrackQuery = '';
        this._helperPath = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'forest_data.py']);
        this._configPath = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'forest-mint', 'config.json']);
        this._cfg = this._loadConfig();

        if (Main.panel) {
            this._origPanelHeight = Main.panel.height;
            Main.panel.set_height(0);
            Main.panel.opacity = 0;
            Main.panel.reactive = false;
        }

        const monitor = this._getTargetMonitor();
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

        // 2. Left Vertical Rail (blurred frosted glass, chrome with struts)
        this._buildLeftRail(monitor, railW);

        // 3. Build Quieter Reference Desktop Composition
        const marginL = railW + Math.round(40 * scale);
        const marginR = Math.round(36 * scale);
        const rightColW = Math.round(360 * scale);
        const rightColX = monitor.width - rightColW - marginR;

        this._buildCenterClock(monitor, railW, scale);
        this._buildUpperLeft(marginL, Math.round(44 * scale), Math.round(320 * scale));
        this._buildLowerLeft(marginL, monitor.height, scale);
        this._buildAiChatWidget(monitor, railW, scale);
        this._buildMossCompanion(monitor, railW, scale);
        this._buildUpperRight(rightColX, Math.round(44 * scale), rightColW);
        this._buildLowerRight(rightColX, monitor.height, rightColW, scale);

        // 4. Real-time notification listener
        if (Main.messageTray) {            this._signals.push([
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
        this._onSessionModeChanged();

        // 5. Start periodic updates (intervals from config.refresh_intervals)
        const ri = this._cfg.refresh_intervals || {};
        const clockSec = Math.max(1, ri.clock_sec || 1);
        const liveSec = Math.max(1, ri.system_sec || ri.mpris_sec || 2);
        const dockerSec = Math.max(10, ri.docker_sec || 15);
        const agendaSec = Math.max(10, ri.agenda_sec || 60);
        const weatherSec = Math.max(60, ri.weather_sec || 900);
        const feedSec = Math.max(60, ri.github_sec || ri.rss_sec || 1800);

        this._updateClock();
        this._refreshAll();
        this._restorePendingTimers();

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
        for (const id of this._timers)
            GLib.Source.remove(id);
        this._timers = [];
        this._stopMossTimer();
        if (this._batAnimTimer) {
            GLib.Source.remove(this._batAnimTimer);
            this._batAnimTimer = null;
        }
        if (this._mossDragStageSig) {
            try { global.stage.disconnect(this._mossDragStageSig); } catch (_e) {}
            this._mossDragStageSig = null;
        }
        if (this._aiCancellable) {
            try { this._aiCancellable.cancel(); } catch (_e) {}
            this._aiCancellable = null;
        }
        if (this._cfgReloadTimer) {
            GLib.Source.remove(this._cfgReloadTimer);
            this._cfgReloadTimer = null;
        }
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = null;
        }
        if (this._toast) {
            try { Main.layoutManager.removeChrome(this._toast); } catch (_e) {}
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

        for (const p of [this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu]) {
            if (p) {
                Main.uiGroup.remove_child(p);
                p.destroy();
            }
        }
        this._powerMenu = null;
        this._volMenu = null;
        this._brightMenu = null;
        this._wifiMenu = null;
        this._dockerMenu = null;
        this._shMenu = null;
        this._mossMenu = null;
        this._widgetsMenu = null;
        this._widgetActors = [];
        this._mossMenu = null;
        this._mossArea = null;

        if (this._leftRail) {
            Main.layoutManager.removeChrome(this._leftRail);
            this._leftRail.destroy();
            this._leftRail = null;
        }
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
        // Debounce: editors fire several events per save
        if (this._cfgReloadTimer)
            return;
        this._cfgReloadTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._cfgReloadTimer = null;
            this._cfg = this._loadConfig();
            this._mossKeepRunningOnLock = this._cfg.moss_keep_running_on_lock === true;
            this._applyWidgetVisibility();
            this._onSessionModeChanged();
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
            list.push({due: Date.now() + ms, msg});
            const data = JSON.stringify(list, null, 1);
            GLib.mkdir_with_parents(GLib.path_get_dirname(f), 0o755);
            Gio.File.new_for_path(f).replace_contents(new GLib.Bytes(data), null, false, null, null);
        } catch (_e) {}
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
        } catch (_e) {}
    }

    _showToast(text) {
        if (this._toast) {
            this._toast.destroy();
            this._toast = null;
        }
        const m = global.display.get_monitor(0);
        const lbl = new St.Label({text, style_class: 'fm-toast'});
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

    _loadConfig() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._configPath);
            if (ok)
                return JSON.parse(new TextDecoder().decode(bytes));
        } catch (_e) {
            // fallback
        }
        return {city: 'Pune', rail_label: 'UBUNTU 26.04 LTS PERSONAL'};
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
        const box = new St.BoxLayout({vertical: true, width, reactive: false});
        const hdrRow = new St.BoxLayout({style_class: 'fm-sec-row', reactive: true});
        hdrRow.add_child(new St.Label({text: title, style_class: 'fm-sec-header', x_expand: true}));
        if (actionIconName && onAction) {
            const btn = new St.Button({
                style_class: 'fm-sec-action',
                child: new St.Icon({icon_name: actionIconName, icon_size: 13}),
            });
            btn.connect('clicked', onAction);
            hdrRow.add_child(btn);
        }
        box.add_child(hdrRow);
        box.add_child(new St.Widget({style_class: 'fm-divider'}));
        return box;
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
            } catch (_e) {}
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

    _makeIconBtn(iconName, styleClass, onClick) {
        const btn = new St.Button({
            style_class: styleClass,
            x_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: iconName, icon_size: 17}),
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _buildLeftRail(monitor, railW) {
        this._leftRail = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-rail',
            reactive: true,
            x: monitor.x,
            y: monitor.y,
            width: railW,
            height: monitor.height,
        });
        this._leftRail.add_effect(new Shell.BlurEffect({
            brightness: 0.72,
            radius: 24,
            mode: Shell.BlurMode.BACKGROUND,
        }));
        Main.layoutManager.addChrome(this._leftRail, {
            affectsStruts: true,
            trackFullscreen: true,
        });

        // Overview & Show Desktop
        this._leftRail.add_child(
            this._makeIconBtn('focus-windows-symbolic', 'fm-rail-launcher', () => Main.overview.toggle())
        );
        this._leftRail.add_child(
            this._makeIconBtn('user-desktop-symbolic', 'fm-rail-btn', () => this._toggleShowDesktop())
        );

        // Workspaces
        this._wsBox = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-ws-box',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._leftRail.add_child(this._wsBox);
        this._renderWorkspaces();

        const wsMgr = global.workspace_manager;
        this._signals.push([wsMgr, wsMgr.connect('active-workspace-changed', () => this._renderWorkspaces())]);
        this._signals.push([wsMgr, wsMgr.connect('notify::n-workspaces', () => this._renderWorkspaces())]);

        // Quick Apps: live opened windows switcher
        this._runningAppsBox = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-running-box',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._leftRail.add_child(this._runningAppsBox);
        this._renderRunningApps();

        this._signals.push([global.display, global.display.connect('notify::focus-window', () => this._renderRunningApps())]);
        this._signals.push([global.display, global.display.connect('window-created', (_d, win) => {
            this._renderRunningApps();
            if (win) {
                // Self-cleaning: disconnect when the window goes away so the
                // signal list does not grow over a weeks-long session
                const uid = win.connect('unmanaged', () => {
                    try { win.disconnect(uid); } catch (_e) {}
                    this._renderRunningApps();
                });
            }
        })]);
        this._signals.push([wsMgr, wsMgr.connect('active-workspace-changed', () => this._renderRunningApps())]);

        this._leftRail.add_child(new St.Widget({y_expand: true}));

        // Vertical OS label
        const vWrap = new St.Widget({width: railW, height: 220, clip_to_allocation: false});
        const vLabel = new St.Label({
            text: this._cfg.rail_label || 'UBUNTU 26.04 LTS PERSONAL',
            style_class: 'fm-rail-vertical',
            width: 220,
            x: Math.round((railW - 220) / 2),
            y: 102,
        });
        vLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        vLabel.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        vLabel.set_pivot_point(0.5, 0.5);
        vLabel.rotation_angle_z = -90;
        this._railLabel = vLabel;
        vWrap.add_child(vLabel);
        this._leftRail.add_child(vWrap);

        this._leftRail.add_child(new St.Widget({y_expand: true}));

        // Compact date + time
        this._railDateLbl = new St.Label({text: '--\n---', style_class: 'fm-rail-date', x_align: Clutter.ActorAlign.CENTER});
        this._railTimeLbl = new St.Label({text: '--\n--', style_class: 'fm-rail-time', x_align: Clutter.ActorAlign.CENTER});
        this._leftRail.add_child(this._railDateLbl);
        this._leftRail.add_child(this._railTimeLbl);

        // Docker, Smart Home & AI Assistant rail buttons
        this._railDockerBtn = this._makeIconBtn('applications-engineering-symbolic', 'fm-rail-btn', () =>
            this._toggleDockerMenu(monitor, railW)
        );
        this._widgetOn('docker', this._railDockerBtn);
        this._leftRail.add_child(this._railDockerBtn);

        this._railSmartHomeBtn = this._makeIconBtn('go-home-symbolic', 'fm-rail-btn', () =>
            this._toggleSmartHomeMenu(monitor, railW)
        );
        this._widgetOn('smarthome', this._railSmartHomeBtn);
        this._leftRail.add_child(this._railSmartHomeBtn);

        this._railAiBtn = this._makeIconBtn('audio-input-microphone-symbolic', 'fm-rail-ai', () => {
            if (this._aiBox) {
                const opening = !this._aiBox.visible;
                this._aiBox.visible = opening;
                if (opening) {
                    this._aiEntry?.grab_key_focus();
                    this._mossFeel('wake', true);
                }
                this._updateMossDock();
            }
        });
        this._widgetOn('ai', this._railAiBtn);
        this._leftRail.add_child(this._railAiBtn);

        // Notifications & Quick Settings
        this._leftRail.add_child(
            this._makeIconBtn('notifications-symbolic', 'fm-rail-btn', () =>
                Main.panel.statusArea.dateMenu?.menu.toggle()
            )
        );
        this._leftRail.add_child(
            this._makeIconBtn('preferences-other-symbolic', 'fm-rail-btn', () =>
                Main.panel.statusArea.quickSettings?.menu.toggle()
            )
        );

        // Volume popover + scroll
        this._railVolIcon = new St.Icon({icon_name: 'audio-volume-high-symbolic', icon_size: 17});
        this._railVolBtn = new St.Button({
            style_class: 'fm-rail-btn',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._railVolIcon,
        });
        this._railVolBtn.connect('clicked', () => this._toggleVolMenu(monitor, railW));
        this._railVolBtn.connect('scroll-event', (_a, ev) => {
            const dir = ev.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP)
                this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-up']);
            else if (dir === Clutter.ScrollDirection.DOWN)
                this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-down']);
            return Clutter.EVENT_STOP;
        });
        this._leftRail.add_child(this._railVolBtn);

        // Brightness popover + scroll
        const brightBtn = this._makeIconBtn('display-brightness-symbolic', 'fm-rail-btn', () =>
            this._toggleBrightMenu(monitor, railW)
        );
        brightBtn.connect('scroll-event', (_a, ev) => {
            const dir = ev.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP)
                this._runHelper('control', d => this._renderControls(d), ['--action', 'bright-up']);
            else if (dir === Clutter.ScrollDirection.DOWN)
                this._runHelper('control', d => this._renderControls(d), ['--action', 'bright-down']);
            return Clutter.EVENT_STOP;
        });
        this._leftRail.add_child(brightBtn);

        // Wi-Fi popover
        this._railWifiIcon = new St.Icon({icon_name: 'network-wireless-signal-excellent-symbolic', icon_size: 17});
        this._railWifiBtn = new St.Button({
            style_class: 'fm-rail-btn',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._railWifiIcon,
        });
        this._railWifiBtn.connect('clicked', () => this._toggleWifiMenu(monitor, railW));
        this._leftRail.add_child(this._railWifiBtn);

        // Bluetooth toggle
        this._railBtIcon = new St.Icon({icon_name: 'bluetooth-active-symbolic', icon_size: 17});
        this._railBtBtn = new St.Button({
            style_class: 'fm-rail-btn',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._railBtIcon,
        });
        this._railBtBtn.connect('clicked', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'bt-toggle'])
        );
        this._leftRail.add_child(this._railBtBtn);

        // Battery indicator
        this._railBatIcon = new St.Icon({icon_name: 'battery-level-100-symbolic', icon_size: 16});
        this._railBatLbl = new St.Label({text: '--%', style_class: 'fm-rail-bat-lbl'});
        const batBox = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        batBox.add_child(this._railBatIcon);
        batBox.add_child(this._railBatLbl);
        this._railBatBtn = new St.Button({
            style_class: 'fm-rail-btn',
            x_align: Clutter.ActorAlign.CENTER,
            child: batBox,
        });
        this._railBatBtn.connect('clicked', () =>
            GLib.spawn_command_line_async('gnome-control-center power')
        );
        this._leftRail.add_child(this._railBatBtn);

        // Settings, Widgets toggle, Config editor & Power
        this._leftRail.add_child(
            this._makeIconBtn('view-grid-symbolic', 'fm-rail-btn', () =>
                this._toggleWidgetsMenu(monitor, railW)
            )
        );
        this._leftRail.add_child(
            this._makeIconBtn('preferences-system-symbolic', 'fm-rail-btn', () =>
                GLib.spawn_command_line_async('gnome-control-center')
            )
        );
        this._leftRail.add_child(
            this._makeIconBtn('text-editor-symbolic', 'fm-rail-btn', () => {
                const cfgFile = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'forest-mint', 'config.json']);
                GLib.spawn_command_line_async(`xdg-open ${cfgFile}`);
            })
        );
        this._leftRail.add_child(
            this._makeIconBtn('system-shutdown-symbolic', 'fm-rail-btn fm-rail-power', () =>
                this._togglePowerMenu(monitor, railW)
            )
        );

        // App Drawer button
        this._leftRail.add_child(
            this._makeIconBtn('view-app-grid-symbolic', 'fm-rail-apps', () => Main.overview.showApps())
        );
    }

    _toggleShowDesktop() {
        if (Main.overview.visible)
            Main.overview.hide();
        const ws = global.workspace_manager.get_active_workspace();
        const wins = ws.list_windows().filter(w => !w.is_skip_taskbar());
        const anyVisible = wins.some(w => !w.minimized);
        for (const w of wins) {
            if (anyVisible && !w.minimized)
                w.minimize();
            else if (!anyVisible && w.minimized)
                w.unminimize();
        }
    }

    _hideAllMenus(except = null) {
        for (const m of [this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu]) {
            if (m && m !== except)
                m.visible = false;
        }
    }

    _toggleWidgetsMenu(monitor, railW) {
        if (this._widgetsMenu) {
            const show = !this._widgetsMenu.visible;
            this._hideAllMenus(this._widgetsMenu);
            this._widgetsMenu.visible = show;
            if (show) this._renderWidgetsMenu();
            return;
        }
        const menuW = 220;
        const menuH = 472;
        this._widgetsMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: menuW,
            x: monitor.x + railW + 10,
            y: Math.max(monitor.y + 12, monitor.y + monitor.height - menuH - 16),
        });
        this._renderWidgetsMenu();
        this._attachEscapeClose(this._widgetsMenu);
        this._hideAllMenus(this._widgetsMenu);
        Main.uiGroup.add_child(this._widgetsMenu);
    }

    _renderWidgetsMenu() {
        if (!this._widgetsMenu) return;
        this._widgetsMenu.destroy_all_children();
        this._widgetsMenu.add_child(new St.Label({text: 'WIDGETS', style_class: 'fm-sec-title'}));

        const defs = [
            ['clock', 'Clock'],
            ['weather', 'Weather'],
            ['todos', 'Checklist / Todos'],
            ['music', 'Media Player'],
            ['lyrics', 'Lyrics'],
            ['notifications', 'Notifications'],
            ['agenda', 'Agenda'],
            ['system', 'System Meters'],
            ['github', 'GitHub Grid'],
            ['rss', 'RSS Feed'],
            ['docker', 'Docker'],
            ['smarthome', 'Smart Home'],
            ['ai', 'AI Assistant'],
            ['moss', 'Moss Companion'],
        ];
        for (const [key, label] of defs) {
            const on = this._isWidgetEnabled(key);
            const btn = new St.Button({
                label: `${on ? '✓' : '  '} ${label}`,
                style_class: 'fm-power-item',
                reactive: true,
                x_align: Clutter.ActorAlign.START,
            });
            btn.connect('clicked', () => {
                const next = !this._isWidgetEnabled(key);
                try {
                    const cfg = this._loadConfig();
                    cfg.widgets = cfg.widgets || {};
                    cfg.widgets[key] = next;
                    if (key === 'moss') cfg.moss_enabled = next;
                    GLib.file_set_contents(this._configPath, JSON.stringify(cfg, null, 2));
                    this._cfg = cfg;
                } catch (_e) {}
                this._applyWidgetVisibility();
                this._renderWidgetsMenu();
            });
            this._widgetsMenu.add_child(btn);
        }

        const enableAllBtn = new St.Button({
            label: 'Enable all',
            style_class: 'fm-power-item',
            reactive: true,
            x_align: Clutter.ActorAlign.START,
        });
        enableAllBtn.connect('clicked', () => {
            try {
                const cfg = this._loadConfig();
                cfg.widgets = cfg.widgets || {};
                for (const [key] of defs) cfg.widgets[key] = true;
                cfg.moss_enabled = true;
                GLib.file_set_contents(this._configPath, JSON.stringify(cfg, null, 2));
                this._cfg = cfg;
            } catch (_e) {}
            this._applyWidgetVisibility();
            this._renderWidgetsMenu();
        });
        this._widgetsMenu.add_child(enableAllBtn);
    }

    _toggleSmartHomeMenu(monitor, railW) {
        if (this._shMenu) {
            const show = !this._shMenu.visible;
            this._hideAllMenus(this._shMenu);
            this._shMenu.visible = show;
            if (show) this._runHelper('smarthome', d => this._renderSmartHome(d));
            return;
        }
        this._shMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 360,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 460,
        });
        const hdr = new St.BoxLayout({style_class: 'fm-sec-row', reactive: true});
        hdr.add_child(new St.Label({text: 'SMART HOME HUB', style_class: 'fm-sec-header', x_expand: true}));
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () =>
            this._runHelper('smarthome', d => this._renderSmartHome(d))
        ));
        hdr.add_child(this._makeIconBtn('emblem-symbolic-link-symbolic', 'fm-sec-action', () =>
            GLib.spawn_command_line_async('xdg-open http://localhost:8123')
        ));
        this._shMenu.add_child(hdr);

        this._shStatus = new St.Label({text: 'Checking Smart Home...', style_class: 'fm-weather-sub'});
        this._shList = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        this._shTvRemoteOpen = false;
        this._shAlexaEntry = new St.Entry({
            hint_text: 'Announce on Echo Dot (Enter)...',
            style_class: 'fm-todo-entry',
            visible: false,
            reactive: true,
            can_focus: true,
        });
        this._shAlexaEntry.clutter_text.connect('activate', () => {
            const msg = this._shAlexaEntry.get_text().trim();
            if (msg) {
                this._shAlexaEntry.set_text('');
                this._runHelper('smarthome', () => {}, ['--action', 'alexa_tts', '--arg', msg]);
            }
        });
        this._shMenu.add_child(this._shStatus);
        this._shMenu.add_child(this._shList);
        this._shMenu.add_child(this._shAlexaEntry);
        this._attachEscapeClose(this._shMenu);
        this._hideAllMenus(this._shMenu);
        Main.uiGroup.add_child(this._shMenu);
        this._runHelper('smarthome', d => this._renderSmartHome(d));
    }

    _makeShCard(title, sub, isOn, buttons) {
        const card = new St.BoxLayout({vertical: true, style_class: 'fm-todo-row', reactive: true});
        const top = new St.BoxLayout({reactive: true, y_align: Clutter.ActorAlign.CENTER});
        top.add_child(new St.Widget({style_class: isOn ? 'fm-docker-dot-on' : 'fm-docker-dot-off'}));
        const info = new St.BoxLayout({vertical: true, x_expand: true});
        info.add_child(new St.Label({text: title, style_class: 'fm-docker-name'}));
        info.add_child(new St.Label({text: sub, style_class: 'fm-docker-status'}));
        top.add_child(info);
        for (const b of buttons)
            top.add_child(b);
        card.add_child(top);
        return card;
    }

    _renderSmartHome(d) {
        if (!this._shList) return;
        this._shList.destroy_all_children();
        if (!d) {
            this._shStatus.set_text('Smart Home unavailable');
            return;
        }

        // 1. Router Controls (Jio AirFiber)
        if (d.router) {
            const lat = d.router.latency_ms !== null && d.router.latency_ms !== undefined ? ` • ${d.router.latency_ms} ms` : '';
            const rSub = `${d.router.ip} • ${d.router.online ? 'Online' : 'Offline'}${lat}`;
            const rCard = this._makeShCard(d.router.name || 'Router', rSub, !!d.router.online, [
                this._makeIconBtn('view-refresh-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd))
                ),
                this._makeIconBtn('edit-copy-symbolic', 'fm-vol-btn', () => {
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, d.router.ip || '192.168.31.1');
                    this._shStatus.set_text(`Copied ${d.router.ip || '192.168.31.1'}`);
                }),
                this._makeIconBtn('emblem-symbolic-link-symbolic', 'fm-vol-btn', () =>
                    GLib.spawn_command_line_async('xdg-open ' + (d.router.url || 'https://192.168.31.1/'))
                ),
            ]);
            this._shList.add_child(rCard);
        }

        // 2. Bluetooth Speaker Controls (Aavante Bar 1190)
        if (d.bluetooth) {
            const bt = d.bluetooth;
            const volStr = bt.volume !== null && bt.volume !== undefined ? ` • ${bt.muted ? 'Muted' : bt.volume + '%'}` : '';
            const btSub = bt.connected
                ? `Connected${bt.is_default_sink ? ' • Default Output' : ' • Not Default'}${volStr}`
                : 'Disconnected';
            const btBtns = [
                this._makeIconBtn(bt.connected ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'bt_cmd', '--arg', 'toggle'])
                ),
            ];
            if (bt.connected) {
                if (!bt.is_default_sink) {
                    btBtns.push(this._makeIconBtn('audio-speakers-symbolic', 'fm-vol-btn', () =>
                        this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'bt_cmd', '--arg', 'set_output'])
                    ));
                }
                btBtns.push(
                    this._makeIconBtn('list-remove-symbolic', 'fm-vol-btn', () =>
                        this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'bt_cmd', '--arg', 'vol_down'])
                    ),
                    this._makeIconBtn('list-add-symbolic', 'fm-vol-btn', () =>
                        this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'bt_cmd', '--arg', 'vol_up'])
                    ),
                    this._makeIconBtn(bt.muted ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic', 'fm-vol-btn', () =>
                        this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'bt_cmd', '--arg', 'mute'])
                    )
                );
            }
            this._shList.add_child(this._makeShCard(bt.name, btSub, !!bt.connected, btBtns));
        }

        // 3. TV Controls (Family Room TV)
        if (d.tv) {
            const tv = d.tv;
            const tvOn = ['on', 'playing', 'idle', 'paused'].includes((tv.state || '').toLowerCase());
            const tvParts = [tv.state || 'unknown'];
            if (tv.app) tvParts.push(tv.app);
            if (tv.volume !== null && tv.volume !== undefined) tvParts.push(tv.muted ? 'Muted' : `Vol ${tv.volume}%`);
            const tvCard = this._makeShCard(tv.name, tvParts.join(' • '), tvOn, [
                this._makeIconBtn(tv.state === 'playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'tv_cmd', '--arg', 'play_pause'])
                ),
                this._makeIconBtn('list-remove-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'tv_cmd', '--arg', 'vol_down'])
                ),
                this._makeIconBtn('list-add-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'tv_cmd', '--arg', 'vol_up'])
                ),
                this._makeIconBtn(this._shTvRemoteOpen ? 'pan-up-symbolic' : 'pan-down-symbolic', 'fm-vol-btn', () => {
                    this._shTvRemoteOpen = !this._shTvRemoteOpen;
                    this._renderSmartHome(d);
                }),
                this._makeIconBtn('system-shutdown-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'tv_cmd', '--arg', 'power'])
                ),
            ]);
            if (this._shTvRemoteOpen) {
                const dpad = new St.BoxLayout({style_class: 'fm-row-gap-sm', reactive: true, x_align: Clutter.ActorAlign.CENTER});
                const keys = [
                    ['go-previous-symbolic', 'left'],
                    ['go-up-symbolic', 'up'],
                    ['emblem-ok-symbolic', 'ok'],
                    ['go-down-symbolic', 'down'],
                    ['go-next-symbolic', 'right'],
                    ['edit-undo-symbolic', 'back'],
                    ['go-home-symbolic', 'home'],
                    ['audio-volume-muted-symbolic', 'mute'],
                ];
                for (const [icon, cmd] of keys) {
                    dpad.add_child(this._makeIconBtn(icon, 'fm-vol-btn', () =>
                        this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'tv_cmd', '--arg', cmd])
                    ));
                }
                tvCard.add_child(dpad);
            }
            this._shList.add_child(tvCard);
        }

        // 4. Alexa Matter Bridge (matter-hub)
        if (d.matter) {
            const mt = d.matter;
            const fab = (mt.fabrics && mt.fabrics.length) ? mt.fabrics.join(', ') : (mt.commissioned ? 'Alexa' : 'Not paired');
            const mtSub = mt.reachable
                ? `${fab} • ${mt.devices} devices • ${mt.status}`
                : 'Matter Hub offline';
            const mtCard = this._makeShCard(`Alexa Matter (${mt.name})`, mtSub, !!(mt.reachable && mt.commissioned), [
                this._makeIconBtn('view-refresh-symbolic', 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd))
                ),
                this._makeIconBtn('emblem-symbolic-link-symbolic', 'fm-vol-btn', () =>
                    GLib.spawn_command_line_async('xdg-open ' + (mt.url || 'http://localhost:8482'))
                ),
            ]);
            this._shList.add_child(mtCard);
        }

        if (!d.reachable) {
            this._shAlexaEntry.visible = false;
            this._shStatus.set_text(d.reason || 'Home Assistant offline');
            return;
        }
        if (!d.auth) {
            this._shAlexaEntry.visible = false;
            this._shStatus.set_text(d.reason || 'Add ha_token in config.json');
            const openBtn = new St.Button({
                label: 'Open Home Assistant (localhost:8123)',
                style_class: 'fm-power-item',
                reactive: true,
            });
            openBtn.connect('clicked', () => GLib.spawn_command_line_async('xdg-open http://localhost:8123'));
            this._shList.add_child(openBtn);
            return;
        }

        this._shAlexaEntry.visible = !!d.has_alexa;
        const count = (d.router ? 1 : 0) + (d.bluetooth ? 1 : 0) + (d.tv ? 1 : 0) + (d.entities?.length || 0);
        this._shStatus.set_text(`Home Assistant • ${count} devices`);

        for (const ent of (d.entities || [])) {
            const isOn = ['on', 'playing', 'home', 'idle'].includes((ent.state || '').toLowerCase());
            const icon = ent.domain === 'media_player' ? 'media-playback-start-symbolic' : 'system-shutdown-symbolic';
            const card = this._makeShCard(ent.name, `${ent.domain} • ${ent.state}`, isOn, [
                this._makeIconBtn(icon, 'fm-vol-btn', () =>
                    this._runHelper('smarthome', nd => this._renderSmartHome(nd), ['--action', 'toggle', '--arg', ent.id])
                ),
            ]);
            this._shList.add_child(card);
        }
    }

    _attachEscapeClose(menu) {
        menu.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                menu.visible = false;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _toggleDockerMenu(monitor, railW) {
        if (this._dockerMenu) {
            const show = !this._dockerMenu.visible;
            this._hideAllMenus(this._dockerMenu);
            this._dockerMenu.visible = show;
            if (show) this._runHelper('docker', d => this._renderDocker(d));
            return;
        }
        this._dockerMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 340,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 390,
        });
        const hdr = new St.BoxLayout({style_class: 'fm-sec-row', reactive: true});
        hdr.add_child(new St.Label({text: 'DOCKER • CONTAINERS', style_class: 'fm-sec-header', x_expand: true}));
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () =>
            this._runHelper('docker', d => this._renderDocker(d))
        ));
        this._dockerMenu.add_child(hdr);
        this._dockerSummary = new St.Label({text: 'Checking Docker...', style_class: 'fm-weather-sub'});
        this._dockerScroll = new St.ScrollView({
            style: 'max-height: 290px;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            reactive: true,
        });
        this._dockerList = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        this._dockerScroll.set_child(this._dockerList);
        this._dockerMenu.add_child(this._dockerSummary);
        this._dockerMenu.add_child(this._dockerScroll);
        this._attachEscapeClose(this._dockerMenu);
        this._hideAllMenus(this._dockerMenu);
        Main.uiGroup.add_child(this._dockerMenu);
        this._runHelper('docker', d => this._renderDocker(d));
    }

    _renderDocker(d) {
        if (!this._dockerList) return;
        this._dockerList.destroy_all_children();
        if (!d || !d.available) {
            this._dockerSummary.set_text(d?.reason || 'Docker unavailable');
            return;
        }
        this._dockerSummary.set_text(`${d.running} running / ${d.total} total`);
        for (const c of d.containers || []) {
            const row = new St.BoxLayout({style_class: 'fm-todo-row', reactive: true, y_align: Clutter.ActorAlign.CENTER});
            const isUp = c.state === 'running';
            row.add_child(new St.Widget({style_class: isUp ? 'fm-docker-dot-on' : 'fm-docker-dot-off'}));
            const info = new St.BoxLayout({vertical: true, x_expand: true});
            info.add_child(new St.Label({text: c.name, style_class: 'fm-docker-name'}));
            info.add_child(new St.Label({text: c.status, style_class: 'fm-docker-status'}));
            row.add_child(info);

            const toggleBtn = this._makeIconBtn(
                isUp ? 'media-playback-stop-symbolic' : 'media-playback-start-symbolic',
                'fm-vol-btn',
                () => this._runHelper('docker', nd => this._renderDocker(nd), ['--action', isUp ? 'stop' : 'start', '--arg', c.name])
            );
            const restartBtn = this._makeIconBtn('view-refresh-symbolic', 'fm-vol-btn', () =>
                this._runHelper('docker', nd => this._renderDocker(nd), ['--action', 'restart', '--arg', c.name])
            );
            row.add_child(toggleBtn);
            row.add_child(restartBtn);
            this._dockerList.add_child(row);
        }
    }

    _buildAiChatWidget(monitor, railW, scale) {
        const w = Math.round(480 * scale);
        this._aiSpeak = true;
        this._aiRecording = false;
        this._aiReqId = 0;
        this._aiActiveReq = null;
        this._aiCancellable = null;
        this._aiBox = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-ai-box',
            reactive: true,
            width: w,
            x: railW + Math.round((monitor.width - railW - w) / 2),
            y: monitor.height - Math.round(230 * scale),
        });
        const hdr = new St.BoxLayout({style_class: 'fm-sec-row', reactive: true});
        hdr.add_child(new St.Label({text: 'AI ASSISTANT • FREELLM', style_class: 'fm-sec-header', x_expand: true}));
        this._aiSpeakIcon = new St.Icon({icon_name: 'audio-volume-high-symbolic', icon_size: 13});
        const speakBtn = new St.Button({style_class: 'fm-sec-action', child: this._aiSpeakIcon});
        speakBtn.connect('clicked', () => {
            this._aiSpeak = !this._aiSpeak;
            this._aiSpeakIcon.icon_name = this._aiSpeak ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic';
        });
        const replayBtn = this._makeIconBtn('media-playback-start-symbolic', 'fm-sec-action', () => {
            this._aiStatusLbl.set_text('Replaying voice...');
            this._runHelper('ai', d => {
                this._aiStatusLbl.set_text(d?.ok ? '' : (d?.error || 'Replay failed'));
            }, ['--action', 'replay']);
        });
        const clearBtn = this._makeIconBtn('edit-clear-all-symbolic', 'fm-sec-action', () => {
            this._runHelper('ai', () => this._renderAiHistory([]), ['--action', 'clear']);
        });
        const collapseBtn = this._makeIconBtn('window-minimize-symbolic', 'fm-sec-action', () => {
            this._aiBox.visible = false;
            this._updateMossDock();
        });
        hdr.add_child(speakBtn);
        hdr.add_child(replayBtn);
        hdr.add_child(clearBtn);
        hdr.add_child(collapseBtn);
        this._aiBox.add_child(hdr);

        this._aiScroll = new St.ScrollView({
            style_class: 'fm-ai-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            reactive: true,
        });
        this._aiMsgBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        this._aiScroll.set_child(this._aiMsgBox);
        this._aiBox.add_child(this._aiScroll);

        this._aiStatusLbl = new St.Label({text: '', style_class: 'fm-ai-reply'});
        this._aiBox.add_child(this._aiStatusLbl);

        const cancelAi = () => {
            if (this._aiActiveReq === null) return;
            this._aiReqId++;
            this._aiActiveReq = null;
            this._aiRecording = false;
            this._aiMicBtn.style_class = 'fm-media-btn';
            this._aiCancelBtn.visible = false;
            if (this._aiCancellable) {
                try { this._aiCancellable.cancel(); } catch (_e) {}
                this._aiCancellable = null;
            }
            this._aiStatusLbl.set_text('Cancelled.');
            this._mossFeel('calm', true);
        };

        const startAiRequest = (args, statusText) => {
            if (this._aiCancellable) {
                try { this._aiCancellable.cancel(); } catch (_e) {}
            }
            const reqId = ++this._aiReqId;
            this._aiActiveReq = reqId;
            this._aiCancellable = new Gio.Cancellable();
            this._aiCancelBtn.visible = true;
            this._aiStatusLbl.set_text(statusText);
            this._mossFeel('thinking', true);
            this._runHelper('ai', d => {
                if (reqId !== this._aiReqId) return;
                this._aiActiveReq = null;
                this._aiCancellable = null;
                this._aiRecording = false;
                this._aiMicBtn.style_class = 'fm-media-btn';
                this._aiCancelBtn.visible = false;
                this._renderAiResult(d);
            }, args, this._aiCancellable);
        };

        const inputRow = new St.BoxLayout({style_class: 'fm-row-gap-sm', reactive: true, y_align: Clutter.ActorAlign.CENTER});
        this._aiMicBtn = this._makeIconBtn('audio-input-microphone-symbolic', 'fm-media-btn', () => {
            if (this._aiRecording) return;
            this._aiRecording = true;
            this._aiMicBtn.style_class = 'fm-ai-mic-active';
            const args = ['--action', 'mic-auto'];
            if (!this._aiSpeak) args.push('--no-speak');
            startAiRequest(args, 'Listening... speak now (auto-sends on pause)');
        });
        this._aiEntry = new St.Entry({
            hint_text: 'Ask FreeLLM...',
            style_class: 'fm-ai-entry',
            x_expand: true,
            reactive: true,
            can_focus: true,
        });
        this._aiEntry.clutter_text.connect('text-changed', () => {
            const txt = this._aiEntry.get_text();
            if (txt.length > 0 && this._aiActiveReq === null && this._moss) {
                this._moss.pointer = [-12, 30];
                if (this._moss.mood === 'sleep' || this._moss.mood === 'calm')
                    this._mossFeel('approach', true);
                else
                    this._moss.last = GLib.get_monotonic_time() / 1000000.0;
            }
        });
        this._aiEntry.clutter_text.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape && this._aiActiveReq !== null) {
                cancelAi();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        const sendPrompt = () => {
            const txt = this._aiEntry.get_text().trim();
            if (!txt) return;
            this._aiEntry.set_text('');
            this._appendAiBubble('user', txt);
            const args = ['--action', 'chat', '--arg', txt];
            if (!this._aiSpeak) args.push('--no-speak');
            startAiRequest(args, 'Thinking...');
        };
        this._aiEntry.clutter_text.connect('activate', sendPrompt);
        this._aiCancelBtn = this._makeIconBtn('process-stop-symbolic', 'fm-media-btn', cancelAi);
        this._aiCancelBtn.visible = false;
        const sendBtn = this._makeIconBtn('go-next-symbolic', 'fm-media-btn', sendPrompt);
        inputRow.add_child(this._aiMicBtn);
        inputRow.add_child(this._aiEntry);
        inputRow.add_child(this._aiCancelBtn);
        inputRow.add_child(sendBtn);
        this._aiBox.add_child(inputRow);

        for (const prop of ['notify::x', 'notify::y', 'notify::width', 'notify::height', 'notify::visible']) {
            this._aiBox.connect(prop, () => this._updateMossDock());
        }

        this._desktopLayer.add_child(this._aiBox);
    }

    _appendAiBubble(role, text) {
        if (!this._aiMsgBox) return;
        const prefix = role === 'user' ? 'You: ' : 'AI: ';
        const lbl = new St.Label({
            text: `${prefix}${text}`,
            style_class: role === 'user' ? 'fm-ai-msg-user' : 'fm-ai-msg-bot',
        });
        lbl.clutter_text.line_wrap = true;
        lbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._aiMsgBox.add_child(lbl);
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const adj = this._aiScroll?.vadjustment;
            if (adj) adj.value = adj.upper;
            return GLib.SOURCE_REMOVE;
        });
    }

    _renderAiHistory(history) {
        if (!this._aiMsgBox) return;
        this._aiMsgBox.destroy_all_children();
        if (!history || !history.length) {
            this._aiStatusLbl?.set_text('Ask FreeLLM anything or tap the mic...');
            return;
        }
        this._aiStatusLbl?.set_text('');
        for (const msg of history)
            this._appendAiBubble(msg.role, msg.content);
    }

    _buildMossCompanion(monitor, railW, _scale) {
        this._mossMonitor = monitor;
        this._mossRailW = railW;
        this._mossPath = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'forest-mint', 'moss.json']);
        this._mossEnabled = this._isWidgetEnabled('moss');
        this._mossKeepRunningOnLock = this._cfg.moss_keep_running_on_lock === true;
        this._mossState = this._loadMossState();
        this._mossMood = 'curious';
        this._mossLast = GLib.get_monotonic_time() / 1000000.0;
        this._mossGaze = [0, 0];
        this._mossPress = null;
        this._mossDragging = false;
        this._mossReduced = this._reducedAnimations();
        this._moss = this._mossNewState();
        this._mossPointer = [0, 0];
        this._mossApproachUntil = 0;
        this._mossRub = {lx: 0, ly: 0, dist: 0, at: 0};
        this._mossAiLastAt = 0;
        this._mossAiBusy = false;
        this._mossWasPlaying = false;

        if (!this._mossEnabled)
            return;

        this._mossArea = new St.DrawingArea({
            width: 156,
            height: 154,
            reactive: true,
            can_focus: false,
        });
        this._mossArea.connect('repaint', area => this._paintMoss(area));

        this._mossArea.connect('event', (_a, ev) => {
            const t = ev.type();
            const now = GLib.get_monotonic_time() / 1000000.0;
            const m = this._moss;
            if (t === Clutter.EventType.BUTTON_PRESS) {
                const btn = ev.get_button();
                const [sx, sy] = ev.get_coords();
                const [ax, ay] = this._mossArea.get_transformed_position();
                const lx = sx - ax;
                const ly = sy - ay;
                if (btn === 1 && m.thought_text && now < m.thought_until && ly >= 72 && ly <= 112 && lx >= 4 && lx <= 152) {
                    if (this._aiBox) {
                        this._aiBox.visible = true;
                        this._aiEntry?.grab_key_focus();
                    }
                    return Clutter.EVENT_STOP;
                }
                if (!this._mossHit(lx, ly))
                    return Clutter.EVENT_PROPAGATE;
                if (btn === 3) {
                    this._openMossMenu(sx, sy);
                    return Clutter.EVENT_STOP;
                }
                if (btn === 1) {
                    m.pointer = [lx, ly];
                    m.last = now;
                    if (now - (this._mossLastClick || 0) < 0.36) {
                        this._mossLastClick = 0;
                        this._mossPress = null;
                        this._mossRemember('berries');
                        m.hop_until = now + 0.5;
                        this._mossFeel('berry', true);
                        return Clutter.EVENT_STOP;
                    }
                    this._mossLastClick = now;
                    this._mossPress = {sx, sy, ax: this._mossArea.x, ay: this._mossArea.y, lsx: sx, lsy: sy, lat: now, vx: 0, vy: 0};
                    this._mossDragging = false;
                    m.airborne = false;
                    if (m.sleeping) this._mossFeel('wake', true);
                    else m.eye_state = 'open';
                    return Clutter.EVENT_STOP;
                }
            } else if (t === Clutter.EventType.MOTION) {
                const [sx, sy] = ev.get_coords();
                const [ax, ay] = this._mossArea.get_transformed_position();
                const lx = sx - ax;
                const ly = sy - ay;
                m.pointer = [lx, ly];
                m.last = now;
                if (this._mossPress) {
                    const dtM = Math.max(0.01, now - this._mossPress.lat);
                    this._mossPress.vx = (sx - this._mossPress.lsx) / dtM;
                    this._mossPress.vy = (sy - this._mossPress.lsy) / dtM;
                    this._mossPress.lsx = sx;
                    this._mossPress.lsy = sy;
                    this._mossPress.lat = now;
                    const dx = sx - this._mossPress.sx;
                    const dy = sy - this._mossPress.sy;
                    if (!this._mossDragging && Math.hypot(dx, dy) > 5) {
                        this._mossDragging = true;
                        m.dragging = true;
                        m.drag_vx = dx * 0.5;
                        m.thought_text = '';
                        this._mossState.docked = false;
                        this._mossRemember('carries');
                        this._mossApplyMood('carry', now, m);
                        this._saveMossState();
                        this._attachStageDrag();
                    }
                    if (this._mossDragging)
                        this._moveMossClamped(this._mossPress.ax + dx, this._mossPress.ay + dy);
                    return Clutter.EVENT_STOP;
                }
                if (this._mossHit(lx, ly) && !m.sleeping) {
                    const r = this._mossRub;
                    const step = (now - r.at < 0.45) ? Math.hypot(lx - r.lx, ly - r.ly) : 0;
                    r.lx = lx;
                    r.ly = ly;
                    r.at = now;
                    r.dist = (step > 0 ? r.dist + step : 0);
                    if (r.dist > 22) {
                        r.dist = 14;
                        const wasLoving = m.mood === 'love' || m.mood === 'pet';
                        this._mossFeel('love', true);
                        m.rub_heat = Math.min(1, (m.rub_heat || 0) + 0.25);
                        if (!wasLoving) {
                            this._mossRemember('loves');
                            this._mossAskFreeLLM('being rubbed affectionately');
                        }
                    }
                }
            } else if (t === Clutter.EventType.BUTTON_RELEASE) {
                if (ev.get_button() === 1 && this._mossPress) {
                    const was_drag = this._mossDragging;
                    const vx = this._mossPress.vx || 0;
                    const vy = this._mossPress.vy || 0;
                    this._mossPress = null;
                    this._mossDragging = false;
                    m.dragging = false;
                    if (was_drag) {
                        if (Math.hypot(vx, vy) > 150 && !this._mossReduced) {
                            m.airborne = true;
                            m.vx = Math.max(-520, Math.min(520, vx));
                            m.vy = Math.max(-520, Math.min(300, vy));
                            m.floor_y = Math.max(this._mossMonitor.height - 172, this._mossArea.y);
                        } else {
                            this._mossApplyMood('land', now, m);
                        }
                        this._saveMossState();
                    } else if (!m.sleeping) {
                        this._mossRemember('loves');
                        this._mossFeel('pet', true);
                    }
                    this._detachStageDrag();
                    return Clutter.EVENT_STOP;
                }
            } else if (t === Clutter.EventType.LEAVE) {
                if (!this._mossDragging) {
                    m.pointer = [0, 0];
                    m.eye_target = [0, 0];
                    m.eye_shift = [0, 0];
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._desktopLayer.add_child(this._mossArea);
        this._updateMossDock();
        this._startMossTimer();
    }

    _mossTickIntervalMs(m, now) {
        if (!m) return 160;
        const active = (
            m.dragging ||
            m.airborne ||
            m.cursor_mode !== 'none' ||
            m.roam_target !== null ||
            now < m.hop_until ||
            now < m.cheer_until ||
            now < m.land_until ||
            now < m.glance_until ||
            now < m.confetti_until ||
            now < m.firefly_until ||
            m.rub_heat > 0.05
        );
        if (active) return 50;
        if (m.sleeping) return 500;
        return 160;
    }

    _startMossTimer() {
        if (this._mossTimer || !this._mossArea || !this._mossEnabled)
            return;
        this._mossLastTick = GLib.get_monotonic_time() / 1000000.0;
        this._scheduleMossTick(50);
    }

    _scheduleMossTick(delayMs) {
        this._mossTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._mossTimer = null;
            if (!this._mossArea || !this._mossEnabled)
                return GLib.SOURCE_REMOVE;
            if (!this._mossArea.visible) {
                this._scheduleMossTick(500);
                return GLib.SOURCE_REMOVE;
            }
            const now = GLib.get_monotonic_time() / 1000000.0;
            const dt = Math.min(0.12, Math.max(0.01, now - (this._mossLastTick || now)));
            this._mossLastTick = now;
            const m = this._moss;
            if (this._aiActiveReq !== null || this._aiRecording) {
                m.last = now;  // ongoing chat activity keeps Moss awake
            }
            this._mossTick(dt, now, m);
            this._mossMood = m.mood;
            this._mossArea.queue_repaint();
            this._scheduleMossTick(this._mossTickIntervalMs(m, now));
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopMossTimer() {
        if (this._mossTimer) {
            GLib.Source.remove(this._mossTimer);
            this._mossTimer = null;
        }
    }

    _onSessionModeChanged() {
        const locked = this._isLocked();
        if (this._leftRail)
            this._leftRail.visible = !locked;
        if (locked) {
            this._hideAllMenus();
            if (this._aiBox)
                this._aiBox.visible = false;
            if (this._mossKeepRunningOnLock && this._mossEnabled) {
                this._startMossTimer();
            } else {
                this._stopMossTimer();
            }
        } else {
            if (this._mossEnabled)
                this._startMossTimer();
            this._updateClock();
        }
    }

    _mossHit(lx, ly) {
        const m = this._moss || {sway_x: 0, hop_y: 0};
        const nx = (lx - (78 + (m.sway_x || 0))) / 34;
        const ny = (ly - (132 + (m.hop_y || 0))) / 26;
        return (nx * nx + ny * ny) <= 1.15;
    }

    _attachStageDrag() {
        if (this._mossDragStageSig) return;
        this._mossDragStageSig = global.stage.connect('captured-event', (_st, ev) => {
            if (!this._mossDragging || !this._mossPress)
                return Clutter.EVENT_PROPAGATE;
            const t = ev.type();
            if (t === Clutter.EventType.MOTION) {
                const now = GLib.get_monotonic_time() / 1000000.0;
                const [sx, sy] = ev.get_coords();
                const dtM = Math.max(0.01, now - this._mossPress.lat);
                this._mossPress.vx = (sx - this._mossPress.lsx) / dtM;
                this._mossPress.vy = (sy - this._mossPress.lsy) / dtM;
                this._mossPress.lsx = sx;
                this._mossPress.lsy = sy;
                this._mossPress.lat = now;
                const dx = sx - this._mossPress.sx;
                const dy = sy - this._mossPress.sy;
                this._moveMossClamped(this._mossPress.ax + dx, this._mossPress.ay + dy);
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE && ev.get_button() === 1) {
                const now = GLib.get_monotonic_time() / 1000000.0;
                const m = this._moss;
                const vx = this._mossPress.vx || 0;
                const vy = this._mossPress.vy || 0;
                m.dragging = false;
                if (Math.hypot(vx, vy) > 150 && !this._mossReduced) {
                    m.airborne = true;
                    m.vx = Math.max(-520, Math.min(520, vx));
                    m.vy = Math.max(-520, Math.min(300, vy));
                    m.floor_y = Math.max(this._mossMonitor.height - 172, this._mossArea.y);
                } else {
                    this._mossApplyMood('land', now, m);
                    this._mossAskFreeLLM('was picked up high then placed down safely');
                }
                this._saveMossState();
                this._mossPress = null;
                this._mossDragging = false;
                this._detachStageDrag();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _detachStageDrag() {
        if (this._mossDragStageSig) {
            try { global.stage.disconnect(this._mossDragStageSig); } catch (_e) {}
            this._mossDragStageSig = null;
        }
    }

    _moveMossClamped(x, y) {
        if (!this._mossArea || !this._mossMonitor) return;
        const maxX = Math.max(0, this._mossMonitor.width - 156);
        const maxY = Math.max(0, this._mossMonitor.height - 154);
        const cx = Math.max(0, Math.min(maxX, Math.round(x)));
        const cy = Math.max(0, Math.min(maxY, Math.round(y)));
        this._mossArea.set_position(cx, cy);
        this._mossState.x = cx;
        this._mossState.y = cy;
    }

    _updateMossDock() {
        if (!this._mossArea) return;
        if (!this._mossState.docked && typeof this._mossState.x === 'number' && typeof this._mossState.y === 'number') {
            this._moveMossClamped(this._mossState.x, this._mossState.y);
            return;
        }
        if (this._aiBox && this._aiBox.visible) {
            const tx = this._aiBox.x + this._aiBox.width - 156 - 6;
            const ty = this._aiBox.y - 144;
            this._moveMossClamped(tx, ty);
        } else if (this._railAiBtn) {
            const [, by] = this._railAiBtn.get_transformed_position();
            const [, bh] = this._railAiBtn.get_transformed_size();
            const tx = (this._mossRailW || 56) + 6;
            const ty = Math.round((by - this._mossMonitor.y) + (bh - 154) / 2);
            this._moveMossClamped(tx, ty);
        }
    }

    _mossFeel(mood, wake = true) {
        if (!this._mossEnabled) return;
        const now = GLib.get_monotonic_time() / 1000000.0;
        const map = {
            calm: 'calm', curious: 'approach', thinking: 'thinking',
            love: 'love', pet: 'love', happy: 'cheer', concerned: 'worried',
            worried: 'worried', cry: 'cry', sad: 'cry', shy: 'shy', yawn: 'yawn',
            surprise: 'cheer', cheer: 'cheer', berry: 'berry', sleep: 'sleep', wake: 'wake',
            roam: 'roam', run: 'run', dance: 'dance', fail: 'fail',
        };
        const pm = map[mood] || 'calm';
        this._mossMood = pm;
        this._mossApplyMood(pm, now, this._moss);
        if (pm === 'sleep' && !wake) {
            this._moss.force_sleep = true;
            this._moss.last = now - 30;
        } else {
            this._moss.force_sleep = false;
            this._moss.last = wake ? now : now - 30;
        }
        this._mossArea?.queue_repaint();
    }

    _mossRemember(key) {
        if (!this._mossState.memory)
            this._mossState.memory = {berries: 0, loves: 0, carries: 0};
        this._mossState.memory[key] = (this._mossState.memory[key] || 0) + 1;
        this._saveMossState();
    }

    _mossAskFreeLLM(eventName, force = false) {
        if (!this._mossEnabled || !this._moss || this._mossAiBusy) return;
        const now = GLib.get_monotonic_time() / 1000000.0;
        if (!force && now - (this._mossAiLastAt || 0) < 22) return;
        this._mossAiBusy = true;
        this._mossAiLastAt = now;
        const mem = this._mossState.memory || {};
        const hr = new Date().getHours();
        const partOfDay = hr < 12 ? 'morning' : (hr < 17 ? 'afternoon' : (hr < 21 ? 'evening' : 'night'));
        const arg = `${eventName} (${partOfDay}, berries:${mem.berries || 0}, pets:${mem.loves || 0})`;
        this._runHelper('ai', d => {
            this._mossAiBusy = false;
            if (!d || !d.ok || !this._moss) return;
            const tNow = GLib.get_monotonic_time() / 1000000.0;
            if (d.thought) {
                this._moss.thought_text = d.thought;
                this._moss.thought_until = tNow + 6.0;
            }
            if (d.mood && !this._moss.dragging && !this._moss.force_sleep && !this._isPlaying) {
                if (d.mood !== 'sleep')
                    this._mossFeel(d.mood, true);
            }
            this._mossArea?.queue_repaint();
        }, ['--action', 'moss-sense', '--arg', arg]);
    }

    _loadMossState() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._mossPath);
            if (ok) {
                const st = JSON.parse(new TextDecoder().decode(bytes));
                if (!st.memory) st.memory = {berries: 0, loves: 0, carries: 0};
                return st;
            }
        } catch (_e) {}
        return {docked: true, x: null, y: null, memory: {berries: 0, loves: 0, carries: 0}};
    }

    _saveMossState() {
        try {
            const dir = GLib.path_get_dirname(this._mossPath);
            GLib.mkdir_with_parents(dir, 0o755);
            GLib.file_set_contents(this._mossPath, JSON.stringify(this._mossState, null, 2));
        } catch (_e) {}
    }

    _openMossMenu(sx, sy) {
        if (this._mossMenu) {
            Main.uiGroup.remove_child(this._mossMenu);
            this._mossMenu.destroy();
            this._mossMenu = null;
        }
        const m = this._mossMonitor;
        const menuW = 210;
        const menuH = 366;
        const mx = Math.max(m.x + 8, Math.min(m.x + m.width - menuW - 8, Math.round(sx)));
        const my = Math.max(m.y + 8, Math.min(m.y + m.height - menuH - 8, Math.round(sy - menuH)));
        this._mossMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: menuW,
            x: mx,
            y: my,
        });
        const isDocked = this._mossState.docked !== false;
        const items = [
            ['Ask Moss how he feels', () => {
                this._mossFeel('thinking', true);
                this._mossAskFreeLLM('user asked how you feel right now', true);
            }],
            ['Walk around', () => {
                this._moss.roam_target = null;
                this._mossFeel('roam', true);
            }],
            ['Run around', () => {
                this._moss.roam_target = null;
                this._mossFeel('run', true);
            }],
            ['Dance!', () => this._mossFeel('dance', true)],
            ['Give Moss a berry', () => {
                this._mossRemember('berries');
                this._mossFeel('berry', true);
            }],
            ['Play peekaboo', () => this._mossFeel('surprise', true)],
            ['Take a nap', () => this._mossFeel('sleep', false)],
            [isDocked ? 'Free roam desktop' : 'Return to chat', () => {
                this._mossState.docked = !isDocked;
                if (this._mossState.docked) {
                    this._moss.roam_target = null;
                    this._saveMossState();
                    this._updateMossDock();
                    this._mossFeel('curious', true);
                } else {
                    this._saveMossState();
                    this._mossFeel('roam', true);
                }
            }],
            [this._mossKeepRunningOnLock ? '✓ Run on lock screen' : 'Run on lock screen', () => {
                this._mossKeepRunningOnLock = !this._mossKeepRunningOnLock;
                try {
                    const cfg = this._loadConfig();
                    cfg.moss_keep_running_on_lock = this._mossKeepRunningOnLock;
                    GLib.file_set_contents(this._configPath, JSON.stringify(cfg, null, 2));
                } catch (_e) {}
                this._onSessionModeChanged();
                this._showToast(this._mossKeepRunningOnLock ? 'Moss will keep running on lock screen' : 'Moss will pause on lock screen');
            }],
            ['Disable Moss', () => {
                this._mossEnabled = false;
                if (this._mossArea) this._mossArea.visible = false;
                this._stopMossTimer();
                try {
                    const cfg = this._loadConfig();
                    cfg.moss_enabled = false;
                    cfg.widgets = cfg.widgets || {};
                    cfg.widgets.moss = false;
                    GLib.file_set_contents(this._configPath, JSON.stringify(cfg, null, 2));
                } catch (_e) {}
            }],
        ];
        for (const [label, fn] of items) {
            const btn = new St.Button({label, style_class: 'fm-power-item', reactive: true, x_align: Clutter.ActorAlign.START});
            btn.connect('clicked', () => {
                if (this._mossMenu) this._mossMenu.visible = false;
                fn();
            });
            this._mossMenu.add_child(btn);
        }
        this._attachEscapeClose(this._mossMenu);
        this._hideAllMenus(this._mossMenu);
        Main.uiGroup.add_child(this._mossMenu);
    }

    _paintMoss(area) {
        const cr = area.get_context();
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);

        const now = GLib.get_monotonic_time() / 1000000.0;
        const m = this._moss;
        const [aw, ah] = this._mossArea ? this._mossArea.get_transformed_size() : [156, 154];
        const ox = Math.round(aw / 2 - 32);
        const oy = Math.round(ah - 44);
        this._mossDraw(cr, ox, oy, m, now);

        cr.$dispose();
    }

    _mossNewState() {
        const now = GLib.get_monotonic_time() / 1000000.0;
        return {
            mood: 'calm', mood_until: 0,
            body_h: 10, body_y: 0, hop_y: 0, bob_y: 0, sway_x: 0, lean_x: 0, sprout_tilt: 0,
            arm_l_y: 0, arm_r_y: 0, arm_l_x: 0, arm_r_x: 0,
            foot_lift_l: 0, foot_lift_r: 0, foot_dx_l: 0, foot_dx_r: 0,
            eye_shift: [0, 0], eye_target: [0, 0], eye_state: 'open',
            facing: 1,
            blink_until: 0,
            cheer_until: 0, land_until: 0, hop_until: 0,
            glance_until: 0, woke_at: 0, foot_next: 0, lift_foot: null,
            roam_target: null, roam_until: 0, next_roam: now + 3.0,
            last: now, dragging: false, drag_vx: 0, sleeping: false, force_sleep: false,
            pointer: [0, 0], gaze_until: 0,
            cursor_mode: 'none', cursor_until: 0, cursor_cooldown: 0, prev_ptr: [0, 0],
            rub_heat: 0, thought_text: '', thought_until: 0,
            next_ai_sense: now + 14.0, yawned_for_sleep: false,
            firefly_until: now + 8.0,
            airborne: false, vx: 0, vy: 0, floor_y: 0, confetti_until: 0,
        };
    }

    _mossInk(cr, hex, alpha = 1.0) {
        const h = hex.replace('#', '');
        cr.setSourceRGBA(
            parseInt(h.slice(0, 2), 16) / 255,
            parseInt(h.slice(2, 4), 16) / 255,
            parseInt(h.slice(4, 6), 16) / 255,
            alpha
        );
    }

    _mossCell(cr, ox, oy, gx, gy, gw, gh, color, alpha = 1.0) {
        const x = ox + gx * 2, y = oy + gy * 2;
        const w = gw * 2, h = gh * 2;
        cr.rectangle(x, y, w, h);
        this._mossInk(cr, color, alpha);
        cr.fill();
    }

    _mossLine(cr, ox, oy, x1, y1, x2, y2, color, width, alpha = 1.0) {
        this._mossInk(cr, color, alpha);
        cr.setLineWidth(width * 2);
        cr.moveTo(ox + x1 * 2, oy + y1 * 2);
        cr.lineTo(ox + x2 * 2, oy + y2 * 2);
        cr.stroke();
    }

    _mossEase(cur, target, rate) {
        if (Math.abs(cur - target) < 0.005) return target;
        return cur + (target - cur) * rate;
    }

    _mossPickRoamTarget() {
        if (!this._mossArea || !this._mossMonitor) return null;
        const mon = this._mossMonitor;
        const railW = this._mossRailW || 56;
        if (this._mossState.docked !== false && this._aiBox && this._aiBox.visible && this._aiBox.width >= 220) {
            const minX = this._aiBox.x + 8;
            const maxX = Math.max(minX, this._aiBox.x + this._aiBox.width - 156 - 6);
            const ty = this._aiBox.y - 144;
            const curX = this._mossArea.x;
            let tx = minX + Math.random() * Math.max(20, maxX - minX);
            if (Math.abs(tx - curX) < 36) {
                tx = curX < (minX + maxX) / 2 ? maxX : minX;
            }
            return {x: Math.round(tx), y: Math.round(ty)};
        }
        if (this._desktopLayer && Math.random() < 0.42) {
            const cards = this._desktopLayer.get_children().filter(c =>
                c !== this._mossArea && c.visible && c.width >= 180 && c.y >= 150 && c.y <= mon.height - 80
            );
            if (cards.length > 0) {
                const card = cards[Math.floor(Math.random() * cards.length)];
                const cMinX = Math.max(railW + 8, card.x + 8);
                const cMaxX = Math.max(cMinX, card.x + card.width - 156 - 6);
                return {
                    x: Math.round(cMinX + Math.random() * (cMaxX - cMinX)),
                    y: Math.round(card.y - 144),
                };
            }
        }
        const minX = railW + 20;
        const maxX = Math.max(minX + 40, mon.width - 180);
        const minY = Math.round(mon.height * 0.42);
        const maxY = Math.max(minY + 40, mon.height - 172);
        return {
            x: Math.round(minX + Math.random() * (maxX - minX)),
            y: Math.round(minY + Math.random() * (maxY - minY)),
        };
    }

    _mossTick(dt, now, m) {
        const fast = this._mossReduced ? 1 : 0.24;
        const isPlaying = Boolean(this._isPlaying);
        const timedMoods = ['love', 'pet', 'land', 'cheer', 'fail', 'thinking', 'wake', 'berry', 'worried', 'cry', 'shy', 'yawn'];

        // Toss & bounce physics when flung
        if (m.airborne && this._mossArea && this._mossMonitor) {
            m.vy += 980 * dt;
            let nx = this._mossArea.x + m.vx * dt;
            let ny = this._mossArea.y + m.vy * dt;
            const maxX = Math.max(0, this._mossMonitor.width - 156);
            if (nx <= 0) { nx = 0; m.vx = Math.abs(m.vx) * 0.55; }
            else if (nx >= maxX) { nx = maxX; m.vx = -Math.abs(m.vx) * 0.55; }
            const floorY = Math.min(this._mossMonitor.height - 154, m.floor_y || (this._mossMonitor.height - 172));
            if (ny >= floorY) {
                ny = floorY;
                if (m.vy > 180) {
                    m.vy = -m.vy * 0.42;
                    m.vx *= 0.65;
                } else {
                    m.airborne = false;
                    m.vx = 0;
                    m.vy = 0;
                    this._mossApplyMood('land', now, m);
                    this._saveMossState();
                    this._mossAskFreeLLM('bounced safely after being tossed');
                }
            }
            this._moveMossClamped(nx, ny);
            m.mood = 'carry';
        }

        // Detect music start for FreeLLM reaction
        if (isPlaying && !this._mossWasPlaying) {
            this._mossWasPlaying = true;
            this._mossAskFreeLLM('music just started playing');
        } else if (!isPlaying) {
            this._mossWasPlaying = false;
        }

        // Global pointer proximity: randomly follow cursor playfully OR ignore
        let ptrDx = 0, ptrDy = 0, ptrDist = 9999;
        if (this._mossArea && !this._mossReduced) {
            const [gx, gy] = global.get_pointer();
            const moved = Math.abs(gx - m.prev_ptr[0]) + Math.abs(gy - m.prev_ptr[1]) > 2;
            m.prev_ptr = [gx, gy];
            const mx = this._mossArea.x + 78;
            const my = this._mossArea.y + 130;
            ptrDx = gx - mx;
            ptrDy = gy - my;
            ptrDist = Math.hypot(ptrDx, ptrDy);

            if (now >= m.cursor_until)
                m.cursor_mode = 'none';

            if (ptrDist < 260 && moved && !m.dragging && !m.sleeping && !m.force_sleep && !isPlaying) {
                m.last = now;
                if (m.cursor_mode === 'none' && now >= m.cursor_cooldown) {
                    const follow = Math.random() < 0.55;
                    m.cursor_mode = follow ? 'follow' : 'ignore';
                    m.cursor_until = now + (follow ? (4.5 + Math.random() * 2.5) : (5.0 + Math.random() * 3.0));
                    m.cursor_cooldown = m.cursor_until + 4.0;
                    if (follow && Math.random() < 0.35)
                        this._mossAskFreeLLM('playfully chasing the mouse cursor');
                }
            }
            if (m.cursor_mode === 'follow' && now < m.cursor_until) {
                m.pointer = [78 + ptrDx, 130 + ptrDy];
            }
        }

        // Decay rub heat & clear expired thought bubble
        m.rub_heat = Math.max(0, (m.rub_heat || 0) - dt * 0.35);
        if (m.thought_text && now >= m.thought_until)
            m.thought_text = '';

        let active = m.mood;
        if (m.dragging || m.airborne) {
            active = 'carry';
        } else if (m.force_sleep) {
            active = 'sleep';
        } else if (now < m.mood_until && timedMoods.includes(m.mood)) {
            active = m.mood;
        } else if (isPlaying && !this._mossReduced) {
            active = 'dance';
        } else if (m.mood === 'dance' && now < m.mood_until) {
            active = 'dance';
        } else if (m.cursor_mode === 'follow' && now < m.cursor_until && !this._mossReduced && !this._mossPress) {
            if (this._mossState.docked === false && ptrDist > 52) {
                active = ptrDist > 180 ? 'run' : 'roam';
                const [gx, gy] = m.prev_ptr;
                m.roam_target = {x: gx - 78, y: gy - 126};
                m.roam_until = now + 0.5;
            } else {
                active = 'approach';
            }
        } else {
            const age = now - m.last;
            if ((timedMoods.includes(m.mood) || m.mood === 'dance' || m.mood === 'approach') && now >= m.mood_until) {
                if (m.mood === 'yawn') active = 'sleep';
                else active = 'calm';
            } else if (age > 21 && age <= 25 && !m.yawned_for_sleep && !this._mossReduced && m.mood === 'calm') {
                m.yawned_for_sleep = true;
                active = 'yawn';
            } else if (age > 25 && m.mood !== 'roam' && m.mood !== 'run') {
                active = 'sleep';
            } else if (m.mood === 'roam' || m.mood === 'run') {
                active = m.mood;
            } else if (age > 3 && m.mood !== 'sleep') {
                active = 'calm';
            }
        }

        if (active !== 'sleep' && active !== 'yawn' && (now - m.last) < 10)
            m.yawned_for_sleep = false;

        // Autonomous roaming (walk or sprint) when calm and not hovered/pressed
        if (active === 'calm' && !this._mossReduced && !this._mossPress && !m.dragging && now >= m.next_roam) {
            const near = ptrDist < 70;
            if (!near) {
                const target = this._mossPickRoamTarget();
                const dist = target && this._mossArea ? Math.hypot(target.x - this._mossArea.x, target.y - this._mossArea.y) : 0;
                active = dist > 180 ? 'run' : 'roam';
                m.roam_target = target;
                m.roam_until = now + 7.5;
            } else {
                m.next_roam = now + 3.0;
            }
        }

        // Periodic AI sense via FreeLLM
        if (!this._mossReduced && !m.dragging && !m.sleeping && active !== 'sleep' && now >= m.next_ai_sense) {
            m.next_ai_sense = now + 50 + Math.random() * 35;
            this._mossAskFreeLLM(isPlaying ? 'dancing happily to music' : 'hanging out on the desktop');
        }

        if (active !== m.mood) {
            m.mood = active;
            this._mossApplyMood(active, now, m);
        }

        // Body squash / height
        let target_h = 10, target_by = 0;
        if (active === 'love' || active === 'pet') {
            target_h = 8.6 + Math.sin(now * 10.0) * 0.35;
            target_by = 1.4 - Math.sin(now * 10.0) * 0.25;
        } else if (active === 'land' && now < m.land_until) {
            target_h = 8.4; target_by = 1.6;
        } else if (active === 'yawn') {
            target_h = 11.2; target_by = -1.2;
        } else if (active === 'dance') {
            const beat = Math.abs(Math.sin(now * 6.5));
            target_h = beat > 0.65 ? 8.8 : 10.2;
            target_by = beat > 0.65 ? 1.2 : -0.2;
        } else if (active === 'run') {
            target_h = 9.4; target_by = 0.6;
        } else if (active === 'carry') {
            target_h = 10.4; target_by = -0.5;
        }
        m.body_h = this._mossEase(m.body_h, target_h, fast);
        m.body_y = this._mossEase(m.body_y, target_by, fast);

        // Hop (pet / cheer)
        if (now < m.hop_until) {
            const w = 1 - (m.hop_until - now) / 0.5;
            m.hop_y = -15 * Math.sin(w * Math.PI);
        } else {
            m.hop_y = this._mossEase(m.hop_y, 0, fast);
        }

        if (active === 'land' && now < m.land_until) {
            const w = 1 - (m.land_until - now) / 0.7;
            m.body_y = 1.6 + 1.0 * (1 - w);
        }

        // Gait, arms, sway, bob, lean, sprout physics
        let targetBob = 0, targetSway = 0, targetLean = 0, targetSprout = 0;
        let tArmLY = 0, tArmRY = 0, tArmLX = 0, tArmRX = 0;
        let tFootL = 0, tFootR = 0, tFootDXL = 0, tFootDXR = 0;

        if ((active === 'roam' || active === 'run') && this._mossArea) {
            if (!m.roam_target) m.roam_target = this._mossPickRoamTarget();
            if (m.roam_target && now < m.roam_until) {
                const dx = m.roam_target.x - this._mossArea.x;
                const dy = m.roam_target.y - this._mossArea.y;
                const dist = Math.hypot(dx, dy);
                if (dist > 3) {
                    const isRun = active === 'run';
                    const speed = (isRun ? 96 : 52) * dt;
                    const step = Math.min(dist, speed);
                    this._moveMossClamped(
                        this._mossArea.x + (dx / dist) * step,
                        this._mossArea.y + (dy / dist) * step
                    );
                    if (Math.abs(dx) > 1) m.facing = dx >= 0 ? 1 : -1;
                    const s = Math.sin(now * (isRun ? 14.5 : 9.0));
                    tFootL = (isRun ? 2.8 : 2.2) * Math.max(0, s);
                    tFootR = (isRun ? 2.8 : 2.2) * Math.max(0, -s);
                    tFootDXL = (isRun ? 2.4 : 1.6) * s;
                    tFootDXR = -(isRun ? 2.4 : 1.6) * s;
                    tArmLY = -(isRun ? 2.6 : 1.8) * s;
                    tArmRY = (isRun ? 2.6 : 1.8) * s;
                    tArmLX = (isRun ? 1.4 : 0.8) * s;
                    tArmRX = -(isRun ? 1.4 : 0.8) * s;
                    targetBob = -Math.abs(s) * (isRun ? 5.0 : 3.0);
                    targetLean = m.facing * (isRun ? 1.3 : 0.6);
                    targetSprout = -m.facing * (isRun ? 1.6 : 0.8) + s * (isRun ? 0.8 : 0.5);
                    if (m.cursor_mode !== 'follow') m.last = now;
                } else {
                    m.roam_target = null;
                    m.next_roam = now + 4.5 + Math.random() * 5.5;
                    m.mood = 'calm';
                    this._mossApplyMood('calm', now, m);
                }
            } else {
                m.roam_target = null;
                m.next_roam = now + 4.5 + Math.random() * 5.5;
                m.mood = 'calm';
                this._mossApplyMood('calm', now, m);
            }
        } else if (active === 'approach') {
            // Playful docked cursor follow: scoot & bounce eagerly toward pointer
            if (this._mossState.docked !== false && this._aiBox && this._aiBox.visible && Math.abs(ptrDx) > 20) {
                const minX = this._aiBox.x + 8;
                const maxX = Math.max(minX, this._aiBox.x + this._aiBox.width - 156 - 6);
                const step = Math.sign(ptrDx) * Math.min(Math.abs(ptrDx), 42 * dt);
                const nx = Math.max(minX, Math.min(maxX, this._mossArea.x + step));
                this._moveMossClamped(nx, this._mossArea.y);
            }
            const p = Math.sin(now * 9.0);
            targetBob = -Math.abs(p) * 2.5;
            targetLean = Math.max(-1.0, Math.min(1.0, ptrDx / 90));
            targetSprout = p * 0.9;
            tArmLY = -1.2 + p * 0.9;
            tArmRY = -1.2 - p * 0.9;
            m.facing = ptrDx >= 0 ? 1 : -1;
        } else if (active === 'dance') {
            const p = now * 6.5;
            const s = Math.sin(p);
            const c = Math.cos(p);
            targetBob = -Math.abs(s) * 5.5;
            targetSway = Math.sin(now * 3.25) * 4.0;
            tArmLY = -2.6 + s * 2.8;
            tArmRY = -2.6 - s * 2.8;
            tArmLX = c * 1.0;
            tArmRX = -c * 1.0;
            tFootL = 2.3 * Math.max(0, s);
            tFootR = 2.3 * Math.max(0, -s);
            tFootDXL = 1.2 * s;
            tFootDXR = -1.2 * s;
            targetSprout = s * 1.4;
            m.eye_state = 'happy';
        } else if (active === 'wake') {
            const w = Math.sin(now * 14.0);
            tArmRY = -3.2 + w * 0.8;
            tArmRX = w * 1.2;
            tArmLY = 0.2;
            targetBob = -1.5;
            targetSprout = w * 0.9;
        } else if (active === 'yawn') {
            tArmLY = -2.8;
            tArmRY = -2.8;
            tArmLX = -0.6;
            tArmRX = 0.6;
            targetBob = -0.8;
            targetSprout = -0.4;
            m.eye_state = 'happy';
        } else if (active === 'cheer' && now < m.cheer_until) {
            tArmLY = -3.2;
            tArmRY = -3.2;
            targetSprout = Math.sin(now * 12.0) * 1.0;
            m.eye_state = 'happy';
        } else if (active === 'love' || active === 'pet') {
            const w = Math.sin(now * 14.0);
            targetSway = Math.sin(now * 4.5) * 1.8;
            tArmLY = -1.8 + w * 1.1;
            tArmRY = -1.8 - w * 1.1;
            tFootL = 1.1 * Math.max(0, w);
            tFootR = 1.1 * Math.max(0, -w);
            targetSprout = Math.sin(now * 9.0) * 1.2;
            m.eye_state = 'happy';
        } else if (active === 'shy') {
            targetSway = Math.sin(now * 6.0) * 0.7;
            tArmLY = 0.6;
            tArmRY = 0.6;
            tArmLX = 1.6;
            tArmRX = -1.6;
            tFootDXL = 0.7;
            tFootDXR = -0.7;
            targetSprout = 0.6;
        } else if (active === 'berry') {
            const chew = Math.sin(now * 10.0);
            tArmLY = 0.4 + chew * 0.3;
            tArmRY = 0.4 + chew * 0.3;
            tArmLX = 2.2;
            tArmRX = -2.2;
            targetBob = Math.abs(chew) * 1.2;
            targetSprout = chew * 0.5;
            m.eye_state = 'happy';
        } else if (active === 'carry') {
            // Worried trembling & frantic kicking because he thinks he might fall!
            const phase = now * 16.0;
            targetSway = Math.sin(now * 34.0) * 1.5;
            targetBob = Math.sin(now * 22.0) * 0.9;
            tFootL = 3.0 * Math.max(0, Math.sin(phase));
            tFootR = 3.0 * Math.max(0, Math.sin(phase + Math.PI));
            tFootDXL = 1.4 * Math.sin(phase);
            tFootDXR = -1.4 * Math.sin(phase);
            tArmLY = -3.0 + Math.sin(phase * 1.1) * 1.6;
            tArmRY = -3.0 - Math.sin(phase * 1.1) * 1.6;
            tArmLX = -0.8;
            tArmRX = 0.8;
            targetSprout = Math.sin(now * 28.0) * 1.6;
        } else if (active === 'worried') {
            targetSway = Math.sin(now * 18.0) * 0.65;
            tArmLY = -0.8;
            tArmRY = -0.8;
            tArmLX = 1.4;
            tArmRX = -1.4;
            targetSprout = Math.sin(now * 10.0) * 0.8;
        } else if (active === 'cry') {
            targetBob = Math.abs(Math.sin(now * 7.5)) * 1.1;
            targetSway = Math.sin(now * 18.0) * 0.4;
            tArmLY = -1.7 + Math.sin(now * 8.0) * 0.3;
            tArmRY = -1.7 + Math.cos(now * 8.0) * 0.3;
            tArmLX = 1.9;
            tArmRX = -1.9;
            targetSprout = -1.3;
        } else if (active === 'thinking') {
            // Hand on chin, slight lean, slow foot tap, upward pondering
            targetLean = -0.75;
            tFootR = 1.6 * Math.max(0, Math.sin(now * 4.2));
            tArmLY = 0.8;
            tArmLX = 0.6;
            tArmRY = -2.2 + Math.sin(now * 2.5) * 0.2;
            tArmRX = -2.6;
            targetBob = Math.sin(now * 1.8) * 0.6;
            targetSprout = Math.sin(now * 2.2) * 0.55;
        } else if (active === 'sleep') {
            targetBob = Math.sin(now * 1.4) * 1.2;
            tArmLY = 0.8;
            tArmRY = 0.8;
            targetSprout = Math.sin(now * 1.4) * 0.3;
            m.eye_state = 'lines';
        } else if (active === 'calm') {
            targetBob = Math.sin(now * 2.0) * 1.0;
            targetSprout = Math.sin(now * 1.8) * 0.4;
            if (!this._mossReduced && m.foot_next <= now && m.lift_foot === null) {
                if (Math.random() < 0.35) {
                    m.lift_foot = Math.random() < 0.5 ? 'l' : 'r';
                    m.foot_next = now + 0.5;
                } else {
                    m.foot_next = now + 2.2;
                }
            }
            if (m.lift_foot) {
                if (m.lift_foot === 'l') tFootL = 1.6;
                else tFootR = 1.6;
                if ((m.lift_foot === 'l' ? m.foot_lift_l : m.foot_lift_r) > 1.2) m.lift_foot = null;
            }
        }

        m.bob_y = this._mossEase(m.bob_y, targetBob, fast);
        m.sway_x = this._mossEase(m.sway_x, targetSway, active === 'carry' ? 0.7 : fast);
        m.lean_x = this._mossEase(m.lean_x, targetLean, fast);
        m.sprout_tilt = this._mossEase(m.sprout_tilt, targetSprout, 0.28);
        m.arm_l_y = this._mossEase(m.arm_l_y, tArmLY, 0.34);
        m.arm_r_y = this._mossEase(m.arm_r_y, tArmRY, 0.34);
        m.arm_l_x = this._mossEase(m.arm_l_x, tArmLX, 0.34);
        m.arm_r_x = this._mossEase(m.arm_r_x, tArmRX, 0.34);
        m.foot_lift_l = this._mossEase(m.foot_lift_l, tFootL, 0.4);
        m.foot_lift_r = this._mossEase(m.foot_lift_r, tFootR, 0.4);
        m.foot_dx_l = this._mossEase(m.foot_dx_l, tFootDXL, 0.4);
        m.foot_dx_r = this._mossEase(m.foot_dx_r, tFootDXR, 0.4);

        // Eye gaze
        if (active === 'approach') {
            const sx = Math.max(-1.2, Math.min(1.2, ptrDx / 36));
            const sy = Math.max(-1.0, Math.min(1.0, ptrDy / 36));
            m.eye_target = [sx, sy];
        } else if (m.cursor_mode === 'ignore' && active === 'calm') {
            // Indifferently look away from cursor
            m.eye_target = [-Math.sign(ptrDx || 1) * 0.9, 0.2];
        } else if (active === 'thinking') {
            m.eye_target = [Math.sin(now * 1.2) * 0.9, -0.8];
        } else if (active === 'carry' || active === 'worried') {
            m.eye_target = [Math.sin(now * 24.0) * 0.45, 0.35];
        } else if (active === 'shy') {
            m.eye_target = [0.8, 0.3];
        } else if (active === 'roam' || active === 'run') {
            m.eye_target = [m.facing * 1.0, 0];
        } else if (active === 'fail' && now <= m.glance_until) {
            m.eye_target = [1.2, 0];
        } else {
            m.eye_target = [0, 0];
        }
        m.eye_shift = [
            this._mossEase(m.eye_shift[0], m.eye_target[0], fast),
            this._mossEase(m.eye_shift[1], m.eye_target[1], fast),
        ];

        // Periodic blink when open
        if (!this._mossReduced && !['sleep', 'love', 'pet', 'dance', 'cheer', 'berry', 'yawn', 'carry'].includes(active)) {
            if (m.blink_until <= now && Math.floor(now * 3) % 140 === 0)
                m.blink_until = now + 0.16;
        } else if (!['love', 'pet'].includes(active)) {
            m.blink_until = 0;
        }
        if (m.blink_until > 0 && now <= m.blink_until && !['love', 'pet'].includes(active)) {
            m.eye_state = 'closed';
        } else if (m.blink_until > 0 && now > m.blink_until) {
            m.blink_until = 0;
            if (!['sleep', 'love', 'pet', 'dance', 'cheer', 'berry', 'yawn'].includes(active)) m.eye_state = 'open';
        }

        if (active === 'wake' && now - m.woke_at >= 0.9) {
            this._mossApplyMood('calm', now, m);
        }

        if (this._mossReduced) {
            m.hop_y = 0; m.bob_y = 0; m.sway_x = 0; m.lean_x = 0; m.sprout_tilt = 0;
            m.foot_lift_l = 0; m.foot_lift_r = 0; m.foot_dx_l = 0; m.foot_dx_r = 0;
            m.arm_l_y = 0; m.arm_r_y = 0; m.arm_l_x = 0; m.arm_r_x = 0;
            m.body_h = 10; m.body_y = 0;
        }
    }

    _mossApplyMood(mood, now, m) {
        const set = (obj) => { for (const k in obj) m[k] = obj[k]; };
        m.mood = mood;
        if (mood === 'calm') {
            set({body_h:10, body_y:0, eye_target:[0,0], eye_state:'open'});
        } else if (mood === 'approach' || mood === 'roam' || mood === 'run') {
            set({body_h:10, body_y:0, eye_state:'open'});
        } else if (mood === 'dance') {
            set({body_h:10, body_y:0, eye_state:'happy'});
            m.mood_until = now + 6.0;
        } else if (mood === 'love' || mood === 'pet') {
            set({body_h:8.6, body_y:1.4, eye_state:'happy'});
            m.mood_until = now + 2.0;
            if (mood === 'pet') m.hop_until = now + 0.5;
        } else if (mood === 'carry') {
            set({body_h:10.4, body_y:-0.5, eye_state:'open'});
        } else if (mood === 'worried') {
            set({body_h:10, body_y:0, eye_state:'open'});
            m.mood_until = now + 3.0;
        } else if (mood === 'cry') {
            set({body_h:9.2, body_y:0.8, eye_state:'open'});
            m.mood_until = now + 4.5;
        } else if (mood === 'shy') {
            set({body_h:9.6, body_y:0.4, eye_state:'open'});
            m.mood_until = now + 2.8;
        } else if (mood === 'yawn') {
            set({body_h:11.2, body_y:-1.2, eye_state:'happy'});
            m.mood_until = now + 1.6;
        } else if (mood === 'land') {
            set({body_h:8.4, body_y:1.6, eye_state:'open'});
            m.mood_until = now + 0.8;
            m.land_until = now + 0.7;
        } else if (mood === 'thinking') {
            set({body_h:10, body_y:0, eye_state:'open'});
            m.mood_until = now + 10.0;
        } else if (mood === 'cheer') {
            set({body_h:10, body_y:0, eye_state:'happy'});
            m.mood_until = now + 1.2;
            m.cheer_until = now + 1.2;
            m.hop_until = now + 0.5;
        } else if (mood === 'fail') {
            set({body_h:10, body_y:0, eye_state:'open'});
            m.mood_until = now + 0.9;
            m.glance_until = now + 0.7;
            m.eye_target = [1, 0];
        } else if (mood === 'berry') {
            set({body_h:10, body_y:0, eye_state:'happy'});
            m.mood_until = now + 2.4;
        } else if (mood === 'sleep') {
            set({body_h:10, body_y:0, eye_state:'lines'});
            m.sleeping = true;
        } else if (mood === 'wake') {
            set({body_h:10, body_y:0, eye_state:'open'});
            m.woke_at = now;
            m.mood_until = now + 0.9;
            m.sleeping = false;
            m.force_sleep = false;
        }
    }

    _mossDraw(cr, baseOx, baseOy, m, now) {
        // Ground contact shadow (stays on ground plane, shrinks with hop)
        if (m.mood !== 'carry') {
            const liftPx = Math.max(0, -(m.hop_y + m.bob_y));
            const shScale = Math.max(0.45, 1.0 - liftPx / 28.0);
            const shW = 16.0 * shScale;
            const shX = baseOx + (16.0 - shW / 2.0) * 2 + (m.sway_x || 0);
            const shY = baseOy + 21.5 * 2;
            cr.save();
            cr.translate(shX + shW, shY);
            cr.scale(shW, 2.2);
            cr.arc(0, 0, 1.0, 0, Math.PI * 2);
            cr.setSourceRGBA(0.05, 0.08, 0.06, 0.28 * shScale);
            cr.fill();
            cr.restore();
        }

        const ox = Math.round(baseOx + (m.sway_x || 0));
        const oy = Math.round(baseOy + (m.hop_y || 0) + (m.bob_y || 0));
        const by = m.body_y;
        const bh = m.body_h;
        const lx = m.lean_x || 0;

        // Back legs (darker shadow tone for 3D depth)
        this._mossFoot(cr, ox, oy, 11.5 - m.foot_dx_l * 0.6, m.foot_lift_l, '#b5593b');
        this._mossFoot(cr, ox, oy, 18.5 + m.foot_dx_r * 0.6, m.foot_lift_r, '#b5593b');

        // Rounded pixel body with multi-tone shading (16w x 10h)
        const bx0 = 8.0 + lx;
        const by0 = 8.0 + by;
        this._mossCell(cr, ox, oy, bx0 + 1, by0, 14, bh, '#d97756');
        this._mossCell(cr, ox, oy, bx0, by0 + 1, 16, Math.max(1.0, bh - 2.0), '#d97756');
        // Top-left sunlit highlight
        this._mossCell(cr, ox, oy, bx0 + 2, by0, 10, 1.2, '#ec9677');
        this._mossCell(cr, ox, oy, bx0 + 1, by0 + 1, 3, 2, '#ec9677');
        // Warm belly glow
        this._mossCell(cr, ox, oy, bx0 + 3, by0 + 2.5, 10, Math.max(1.0, bh - 4.5), '#e68a6a');
        // Bottom shadow rim
        this._mossCell(cr, ox, oy, bx0 + 1, by0 + bh - 1.3, 14, 1.3, '#b5593b');

        // Front legs
        this._mossFoot(cr, ox, oy, 9.2 + m.foot_dx_l, m.foot_lift_l, '#d97756');
        this._mossFoot(cr, ox, oy, 20.8 + m.foot_dx_r, m.foot_lift_r, '#d97756');

        // Little mint sprout on top of head (with physics tilt + affection bloom evolution)
        const st = m.sprout_tilt || 0;
        const sx = bx0 + 7.5 + st * 0.4;
        const sy = by0;
        const mem = this._mossState.memory || {};
        const bond = (mem.berries || 0) + (mem.loves || 0);
        const hrNow = new Date().getHours();
        if ((m.sleeping || m.mood === 'sleep') && (hrNow >= 21 || hrNow < 6)) {
            // Cozy sleep nightcap
            this._mossCell(cr, ox, oy, bx0 + 2.0, by0 - 1.4, 12.0, 2.0, '#cfe3d6');
            this._mossCell(cr, ox, oy, bx0 + 3.5, by0 - 3.6, 8.5, 2.4, '#4c6d94');
            this._mossCell(cr, ox, oy, bx0 + 5.5 + st, by0 - 5.2, 4.2, 2.0, '#4c6d94');
            this._mossCell(cr, ox, oy, bx0 + 9.2 + st * 1.4, by0 - 4.4, 1.8, 1.8, '#fff7f2');
        } else {
            this._mossCell(cr, ox, oy, sx, sy - 2.2, 1.1, 2.4, '#4d9b5c');
            this._mossCell(cr, ox, oy, sx - 2.2 + st, sy - 3.6, 2.5, 1.6, '#7ad18a');
            this._mossCell(cr, ox, oy, sx + 0.8 + st, sy - 3.8, 2.6, 1.6, '#7ad18a');
            this._mossCell(cr, ox, oy, sx + 1.2 + st, sy - 3.8, 1.4, 0.8, '#b5f0c0');
            if (bond >= 8) {
                // Full tiny blossom
                const fx = sx + 0.1 + st;
                const fy = sy - 5.4;
                this._mossCell(cr, ox, oy, fx - 1.1, fy, 1.2, 1.2, '#ff9eb0');
                this._mossCell(cr, ox, oy, fx + 0.9, fy, 1.2, 1.2, '#ff9eb0');
                this._mossCell(cr, ox, oy, fx - 0.1, fy - 0.9, 1.2, 1.2, '#ff9eb0');
                this._mossCell(cr, ox, oy, fx - 0.1, fy + 0.8, 1.2, 1.2, '#ff9eb0');
                this._mossCell(cr, ox, oy, fx, fy, 1.1, 1.1, '#ffd166');
            } else if (bond >= 3) {
                // Tiny flower bud
                this._mossCell(cr, ox, oy, sx - 0.1 + st, sy - 4.8, 1.4, 1.4, '#ff9eb0');
            }
        }

        // Articulated left & right arms + cute paws
        const aly = 11.5 + m.arm_l_y + by * 0.5;
        const ary = 11.5 + m.arm_r_y + by * 0.5;
        const alx = bx0 - 3.8 + m.arm_l_x;
        const arx = bx0 + 15.8 + m.arm_r_x;
        this._mossCell(cr, ox, oy, alx + 1.0, aly, 3.2, 2.6, '#d97756');
        this._mossCell(cr, ox, oy, alx, aly + 0.4, 1.8, 2.2, '#ec9677');
        this._mossCell(cr, ox, oy, alx + 1.0, aly + 1.8, 2.8, 0.8, '#b5593b');
        this._mossCell(cr, ox, oy, arx, ary, 3.2, 2.6, '#d97756');
        this._mossCell(cr, ox, oy, arx + 2.2, ary + 0.4, 1.8, 2.2, '#ec9677');
        this._mossCell(cr, ox, oy, arx + 0.2, ary + 1.8, 2.8, 0.8, '#b5593b');

        // Face coordinates
        const ex = bx0 + 8.0 + m.eye_shift[0];
        const ey = by0 + 3.2 + m.eye_shift[1];

        // Rosy cheeks (extra rosy when loved or shy)
        if (!['fail', 'carry', 'worried'].includes(m.mood)) {
            const cCol = ['love', 'pet', 'shy'].includes(m.mood) ? '#ff7c96' : '#f49f86';
            const cA = ['love', 'pet', 'shy'].includes(m.mood) ? 0.95 : 0.88;
            this._mossCell(cr, ox, oy, ex - 5.4, ey + 2.4, 2.3, 1.3, cCol, cA);
            this._mossCell(cr, ox, oy, ex + 3.1, ey + 2.4, 2.3, 1.3, cCol, cA);
        }

        // Expressive eyes
        if (m.sleeping || m.eye_state === 'lines') {
            this._mossLine(cr, ox, oy, ex - 4.4, ey + 0.8, ex - 2.0, ey + 0.8, '#241916', 1.0);
            this._mossLine(cr, ox, oy, ex + 2.0, ey + 0.8, ex + 4.4, ey + 0.8, '#241916', 1.0);
        } else if (m.mood === 'cry') {
            // Sad squeezed eyes + streaming pixel tears
            this._mossLine(cr, ox, oy, ex - 4.2, ey + 0.3, ex - 2.0, ey + 1.0, '#241916', 0.9);
            this._mossLine(cr, ox, oy, ex + 2.0, ey + 1.0, ex + 4.2, ey + 0.3, '#241916', 0.9);
            for (const tx of [ex - 3.3, ex + 2.6]) {
                const tp = (now * 1.9 + (tx > ex ? 0.4 : 0.0)) % 1.0;
                const ty = ey + 1.3 + tp * 4.5;
                this._mossCell(cr, ox, oy, tx, ty, 1.1, 1.5, '#78c6ff', 1.0 - tp * 0.5);
                this._mossCell(cr, ox, oy, tx + 0.2, ty + 0.2, 0.5, 0.6, '#e6f6ff', 1.0 - tp * 0.5);
            }
        } else if (m.mood === 'carry' || m.mood === 'worried') {
            // Wide worried eyes + trembling pupils + slanted worried brows
            const jx = Math.sin(now * 42.0) * 0.25;
            const jy = Math.cos(now * 36.0) * 0.2;
            for (const side of [-3.6, 2.1]) {
                this._mossCell(cr, ox, oy, ex + side - 0.2, ey - 0.4, 2.2, 2.8, '#fff7f2');
                this._mossCell(cr, ox, oy, ex + side + 0.35 + jx, ey + 0.3 + jy, 1.2, 1.6, '#241916');
                this._mossCell(cr, ox, oy, ex + side + 0.45, ey + 0.1, 0.55, 0.55, '#ffffff');
            }
            this._mossLine(cr, ox, oy, ex - 4.4, ey - 0.7, ex - 1.9, ey - 1.4, '#241916', 0.75);
            this._mossLine(cr, ox, oy, ex + 1.9, ey - 1.4, ex + 4.4, ey - 0.7, '#241916', 0.75);
        } else if (m.eye_state === 'happy') {
            for (const side of [-3.6, 2.4]) {
                this._mossCell(cr, ox, oy, ex + side - 0.6, ey + 0.7, 0.9, 0.9, '#241916');
                this._mossCell(cr, ox, oy, ex + side + 0.2, ey, 1.0, 0.9, '#241916');
                this._mossCell(cr, ox, oy, ex + side + 1.1, ey + 0.7, 0.9, 0.9, '#241916');
            }
        } else if (m.eye_state === 'closed') {
            this._mossLine(cr, ox, oy, ex - 4.2, ey + 1.0, ex - 2.2, ey + 1.0, '#241916', 0.8);
            this._mossLine(cr, ox, oy, ex + 2.2, ey + 1.0, ex + 4.2, ey + 1.0, '#241916', 0.8);
        } else {
            for (const side of [-3.6, 2.2]) {
                this._mossCell(cr, ox, oy, ex + side, ey - 0.3, 1.8, 2.6, '#241916');
                this._mossCell(cr, ox, oy, ex + side + 0.2, ey - 0.1, 0.7, 0.7, '#fff7f2');
            }
            if (m.mood === 'thinking') {
                this._mossLine(cr, ox, oy, ex - 4.0, ey - 1.1, ex - 1.8, ey - 0.8, '#241916', 0.7);
                this._mossLine(cr, ox, oy, ex + 2.0, ey - 1.3, ex + 4.2, ey - 1.5, '#241916', 0.7);
            }
        }

        // Expressive mouth / smile
        if (m.sleeping || m.mood === 'sleep') {
            this._mossCell(cr, ox, oy, ex - 0.5, ey + 2.8, 1.2, 1.2, '#241916');
        } else if (m.mood === 'yawn') {
            this._mossCell(cr, ox, oy, ex - 1.1, ey + 2.1, 2.2, 2.4, '#241916');
            this._mossCell(cr, ox, oy, ex - 0.6, ey + 2.9, 1.2, 1.2, '#f26d7d');
        } else if (m.mood === 'cry') {
            // Trembling sad frown
            const jy = Math.sin(now * 24.0) * 0.2;
            this._mossCell(cr, ox, oy, ex - 1.6, ey + 3.1 + jy, 0.9, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex - 0.8, ey + 2.4 + jy, 1.8, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex + 0.9, ey + 3.1 + jy, 0.9, 0.8, '#241916');
        } else if (m.mood === 'carry' || m.mood === 'worried') {
            // Wavy worried mouth
            this._mossCell(cr, ox, oy, ex - 1.8, ey + 3.0, 0.9, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex - 0.9, ey + 2.3, 1.8, 0.9, '#241916');
            this._mossCell(cr, ox, oy, ex + 0.9, ey + 3.0, 0.9, 0.8, '#241916');
        } else if (m.mood === 'thinking') {
            this._mossCell(cr, ox, oy, ex + 0.2, ey + 2.7, 1.5, 0.8, '#241916');
        } else if (['love', 'pet', 'shy'].includes(m.mood)) {
            // Sweet :3 cat-like happy smile
            this._mossCell(cr, ox, oy, ex - 1.8, ey + 2.3, 0.9, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex - 1.0, ey + 2.8, 1.0, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex + 0.1, ey + 2.8, 1.0, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex + 1.0, ey + 2.3, 0.9, 0.8, '#241916');
        } else if (['cheer', 'dance', 'berry', 'wake'].includes(m.mood)) {
            this._mossCell(cr, ox, oy, ex - 1.8, ey + 2.2, 0.9, 0.9, '#241916');
            this._mossCell(cr, ox, oy, ex - 1.0, ey + 2.8, 2.2, 1.2, '#241916');
            this._mossCell(cr, ox, oy, ex + 1.1, ey + 2.2, 0.9, 0.9, '#241916');
            this._mossCell(cr, ox, oy, ex - 0.5, ey + 3.2, 1.2, 0.8, '#f26d7d');
        } else {
            this._mossCell(cr, ox, oy, ex - 1.5, ey + 2.4, 0.8, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex - 0.7, ey + 2.9, 1.6, 0.8, '#241916');
            this._mossCell(cr, ox, oy, ex + 0.9, ey + 2.4, 0.8, 0.8, '#241916');
        }

        // Berry prop
        if (m.mood === 'berry') {
            this._mossCell(cr, ox, oy, ex - 1.6, by0 + 6.4, 3.2, 2.8, '#e04f5f');
            this._mossCell(cr, ox, oy, ex - 1.0, by0 + 6.8, 0.9, 0.9, '#ff9aa6');
            this._mossCell(cr, ox, oy, ex - 0.6, by0 + 5.5, 1.8, 1.0, '#7ad18a');
        }

        // Worried sweat drop + '!' when picked up or worried
        if ((m.mood === 'carry' || m.mood === 'worried') && !this._mossReduced) {
            const sp = (now * 1.8) % 1.0;
            const syDrop = by0 + 0.8 + sp * 3.8;
            const sa = 1.0 - sp * 0.6;
            this._mossCell(cr, ox, oy, bx0 + 13.8, syDrop, 1.3, 1.8, '#9bd8ff', sa);
            this._mossCell(cr, ox, oy, bx0 + 14.1, syDrop - 0.7, 0.7, 0.8, '#e8f7ff', sa);
            if (m.mood === 'carry') {
                this._mossCell(cr, ox, oy, bx0 + 14.0, by0 - 5.0, 1.1, 2.5, '#ffd166', 0.95);
                this._mossCell(cr, ox, oy, bx0 + 14.0, by0 - 1.8, 1.1, 1.0, '#ffd166', 0.95);
            }
        }

        // Thinking bubble + animated '...' dots
        if (m.mood === 'thinking' && !this._mossReduced) {
            this._mossCell(cr, ox, oy, bx0 + 13.8, by0 - 2.4, 1.1, 1.1, '#dff5e7', 0.8);
            this._mossCell(cr, ox, oy, bx0 + 15.2, by0 - 4.4, 1.5, 1.5, '#dff5e7', 0.88);
            this._mossCell(cr, ox, oy, bx0 + 16.4, by0 - 8.2, 6.2, 3.2, '#e6f7ec', 0.92);
            const activeDot = Math.floor(now * 3.2) % 3;
            for (let i = 0; i < 3; i++) {
                const dy = i === activeDot ? -0.6 : 0;
                this._mossCell(cr, ox, oy, bx0 + 17.2 + i * 1.7, by0 - 7.1 + dy, 0.9, 0.9, '#3a664b', 0.95);
            }
        }

        // Running dust puffs
        if (m.mood === 'run' && !this._mossReduced) {
            const dp = (now * 3.0) % 1.0;
            const dx = bx0 + (m.facing > 0 ? 2.0 : 14.0) - m.facing * dp * 6.0;
            const dy = 18.5 - dp * 2.5;
            const da = (1.0 - dp) * 0.7;
            this._mossCell(cr, ox, oy, dx, dy, 2.2, 1.6, '#e8ece9', da);
            this._mossCell(cr, ox, oy, dx - m.facing * 2.2, dy + 0.6, 1.4, 1.2, '#e8ece9', da * 0.7);
        }

        // Floating multi-hearts when rubbed / loved
        if ((m.mood === 'love' || m.mood === 'pet') && !this._mossReduced) {
            for (const [hOff, hX] of [[0.0, -3.2], [0.38, 2.6], [0.7, 0.0]]) {
                const hp = ((now * 0.9) + hOff) % 1.0;
                const hy = by0 - 3.5 - hp * 8.5;
                const hx = ex + hX + Math.sin(hp * Math.PI * 2) * 1.1;
                const ha = Math.sin(hp * Math.PI) * 0.95;
                const hc = hOff > 0.3 ? '#ff9eb0' : '#f26d7d';
                this._mossCell(cr, ox, oy, hx - 1.1, hy, 1.2, 1.2, hc, ha);
                this._mossCell(cr, ox, oy, hx + 0.4, hy, 1.2, 1.2, hc, ha);
                this._mossCell(cr, ox, oy, hx - 0.35, hy + 0.9, 1.2, 1.2, hc, ha);
            }
        }

        // Floating music notes & headphones when dancing to music
        if (m.mood === 'dance' && !this._mossReduced) {
            if (this._isPlaying) {
                this._mossCell(cr, ox, oy, bx0 + 1.0, by0 - 0.6, 14.0, 0.9, '#394a41');
                this._mossCell(cr, ox, oy, bx0 - 0.6, by0 + 1.6, 1.8, 3.8, '#7ad18a');
                this._mossCell(cr, ox, oy, bx0 + 14.8, by0 + 1.6, 1.8, 3.8, '#7ad18a');
            }
            const p1 = (now * 0.9) % 1;
            const p2 = ((now * 0.9) + 0.5) % 1;
            for (const [phase, nx] of [[p1, bx0 - 1.5], [p2, bx0 + 15.5]]) {
                const ny = by0 - 2.0 - phase * 9.0;
                const na = Math.sin(phase * Math.PI);
                this._mossCell(cr, ox, oy, nx, ny, 1.1, 3.2, '#a8e6cf', na);
                this._mossCell(cr, ox, oy, nx + 1.0, ny, 1.8, 1.0, '#a8e6cf', na);
                this._mossCell(cr, ox, oy, nx - 0.9, ny + 2.2, 1.9, 1.4, '#a8e6cf', na);
            }
        }

        // Weather-reactive props (umbrella/rain, sunglasses, cozy scarf)
        if (this._mossWeather && !m.sleeping && m.mood !== 'carry' && m.mood !== 'sleep') {
            const wd = this._mossWeather.desc || '';
            const wt = this._mossWeather.temp;
            const hr = new Date().getHours();
            if (/rain|drizzle|shower|storm|thunder/.test(wd)) {
                this._mossCell(cr, ox, oy, arx + 1.6, ary - 7.5, 0.8, 9.2, '#8b6f56');
                this._mossCell(cr, ox, oy, arx - 2.5, ary - 9.2, 9.0, 2.0, '#4d9b5c');
                this._mossCell(cr, ox, oy, arx - 1.2, ary - 10.4, 6.4, 1.4, '#7ad18a');
                if (!this._mossReduced) {
                    for (const [rx, rOff] of [[bx0 - 2, 0.0], [bx0 + 17, 0.45], [bx0 + 6, 0.75]]) {
                        const rp = (now * 1.6 + rOff) % 1.0;
                        this._mossCell(cr, ox, oy, rx, by0 - 10 + rp * 20, 0.6, 1.4, '#9bd8ff', 0.75 * (1 - rp));
                    }
                }
            } else if ((wt >= 28 || (/clear|sun/.test(wd) && hr >= 7 && hr <= 18)) && m.eye_state === 'open') {
                this._mossCell(cr, ox, oy, ex - 4.4, ey - 0.3, 3.1, 1.8, '#1e2823');
                this._mossCell(cr, ox, oy, ex + 1.3, ey - 0.3, 3.1, 1.8, '#1e2823');
                this._mossCell(cr, ox, oy, ex - 1.3, ey + 0.1, 2.6, 0.7, '#394a41');
                this._mossCell(cr, ox, oy, ex - 3.8, ey, 0.9, 0.6, '#7ad18a');
                this._mossCell(cr, ox, oy, ex + 1.9, ey, 0.9, 0.6, '#7ad18a');
            } else if (wt <= 15 || /cold|snow|fog|mist/.test(wd)) {
                this._mossCell(cr, ox, oy, bx0 + 1.2, by0 + 6.8, 13.6, 1.7, '#e05a6d');
                this._mossCell(cr, ox, oy, bx0 + 10.8, by0 + 8.2, 2.2, 2.8, '#f49f86');
            }
        }

        // Todo completion confetti burst
        if (m.confetti_until && now < m.confetti_until && !this._mossReduced) {
            const p = 1.0 - (m.confetti_until - now) / 1.6;
            const cols = ['#7ad18a', '#ffd166', '#ff7c96', '#9bd8ff', '#a8e6cf', '#ec9677'];
            for (let i = 0; i < 6; i++) {
                const ang = (i / 6) * Math.PI * 2 + p * 2.0;
                const rad = 4.0 + p * 12.0;
                const cx = bx0 + 8.0 + Math.cos(ang) * rad;
                const cy = by0 + 2.0 - Math.sin(ang) * rad * 0.6 - p * 4.0;
                this._mossCell(cr, ox, oy, cx, cy, 1.2, 1.2, cols[i % cols.length], Math.max(0, 1.0 - p));
            }
        }

        // High CPU warm steam puff
        if ((this._mossCpu || 0) >= 80 && !m.sleeping && !this._mossReduced) {
            const sp = (now * 1.2) % 1.0;
            this._mossCell(cr, ox, oy, bx0 + 2.0, by0 - 2.0 - sp * 6.0, 1.5, 1.2, '#f49f86', (1.0 - sp) * 0.7);
        }

        // Gentle mint firefly / sparkle when calm or curious
        if ((m.mood === 'calm' || m.mood === 'approach') && !this._mossReduced) {
            const fp = (now * 0.35) % 1.0;
            const fx = bx0 + 8.0 + Math.sin(now * 1.7) * 11.0;
            const fy = by0 - 3.0 + Math.cos(now * 2.3) * 3.5;
            const fa = 0.35 + 0.45 * Math.sin(fp * Math.PI * 2);
            this._mossCell(cr, ox, oy, fx, fy, 1.0, 1.0, '#b5f0c0', fa);
            this._mossCell(cr, ox, oy, fx + 0.25, fy + 0.25, 0.5, 0.5, '#ffffff', fa);
        }

        // Multi-layered sleep bubble + floating Zzz
        if (m.sleeping || m.mood === 'sleep') {
            const cycle = (now * 0.55) % 1;
            const radius = (1.7 + Math.sin(cycle * Math.PI) * 2.5) * 2;
            const bx = ox + (ex + 1.2) * 2 + radius * 0.65;
            const by_px = oy + (ey + 3.2) * 2;
            cr.arc(bx, by_px, radius, 0, Math.PI * 2);
            cr.setSourceRGBA(0.81, 0.91, 0.86, 0.66);
            cr.fillPreserve();
            cr.setSourceRGBA(1, 1, 1, 0.88);
            cr.setLineWidth(1.5);
            cr.stroke();
            cr.arc(bx - radius * 0.35, by_px - radius * 0.35, Math.max(1.5, radius * 0.22), 0, Math.PI * 2);
            cr.setSourceRGBA(1, 1, 1, 0.92);
            cr.fill();

            if (!this._mossReduced) {
                for (const [zOff, zScale] of [[0.0, 1.0], [0.45, 0.75]]) {
                    const zp = (now * 0.45 + zOff) % 1;
                    const zx = bx0 + 14.5 + Math.sin(zp * Math.PI * 2) * 1.2 + zOff * 2.0;
                    const zy = by0 - 2.0 - zp * 10.0;
                    const za = Math.sin(zp * Math.PI) * 0.95;
                    const zw = 2.8 * zScale;
                    this._mossCell(cr, ox, oy, zx, zy, zw, 0.8, '#cfe3d6', za);
                    this._mossLine(cr, ox, oy, zx + zw - 0.3, zy + 0.6, zx + 0.3, zy + zw - 0.3, '#cfe3d6', 0.8, za);
                    this._mossCell(cr, ox, oy, zx, zy + zw - 0.3, zw, 0.8, '#cfe3d6', za);
                }
            }
        }

        // Cute FreeLLM AI thought/speech bubble pill above Moss
        if (m.thought_text && now < m.thought_until) {
            const fade = Math.min(1.0, (m.thought_until - now) / 0.8);
            cr.save();
            cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.MEDIUM);
            cr.setFontSize(10.5);
            const ext = cr.textExtents(m.thought_text);
            const pw = Math.min(148, ext.width + 16);
            const ph = 20;
            const px = Math.max(4, Math.min(156 - pw - 4, Math.round(ox + 32 - pw / 2)));
            const py = Math.max(4, Math.round(oy - 14));
            const r = 8;
            cr.newSubPath();
            cr.arc(px + pw - r, py + r, r, -Math.PI / 2, 0);
            cr.arc(px + pw - r, py + ph - r, r, 0, Math.PI / 2);
            cr.arc(px + r, py + ph - r, r, Math.PI / 2, Math.PI);
            cr.arc(px + r, py + r, r, Math.PI, Math.PI * 1.5);
            cr.closePath();
            cr.setSourceRGBA(0.09, 0.15, 0.12, 0.88 * fade);
            cr.fillPreserve();
            cr.setSourceRGBA(0.48, 0.82, 0.54, 0.75 * fade);
            cr.setLineWidth(1.0);
            cr.stroke();
            cr.setSourceRGBA(0.92, 0.97, 0.94, 0.96 * fade);
            cr.moveTo(px + Math.max(8, (pw - ext.width) / 2), py + 14);
            cr.showText(m.thought_text);
            cr.restore();
        }
    }

    _mossFoot(cr, ox, oy, gx, lift, color = '#d97756') {
        const fy = 18.0 - lift;
        this._mossCell(cr, ox, oy, gx, fy, 1.8, 2.8, color);
        this._mossCell(cr, ox, oy, gx - 0.2, fy + 2.0, 2.2, 0.9, '#b5593b');
    }

    _reducedAnimations() {
        try {
            const settings = new Gio.Settings({schema: 'org.gnome.desktop.interface'});
            return settings.get_boolean('enable-animations') === false;
        } catch (_e) { return false; }
    }

    _renderAiResult(d) {
        if (!d) {
            this._aiStatusLbl?.set_text('FreeLLM request failed.');
            this._mossFeel('fail', true);
            return;
        }
        if (!d.ok) {
            this._aiStatusLbl?.set_text(d.error || 'FreeLLM unavailable');
            this._mossFeel('fail', true);
            return;
        }
        this._aiStatusLbl?.set_text('');
        this._mossFeel(d.mood || 'cheer', true);
        if (d.history)
            this._renderAiHistory(d.history);
        else if (d.reply)
            this._appendAiBubble('assistant', d.reply);

        for (const target of d.refresh || []) {
            if (target === 'agenda') this._runHelper('agenda', nd => this._renderAgenda(nd));
            else if (target === 'todos') this._runHelper('todos', nd => this._renderTodos(nd));
            else if (target === 'weather') this._runHelper('weather', nd => this._renderWeather(nd), ['--force']);
            else if (target === 'mpris') this._runHelper('mpris', nd => this._renderMpris(nd));
            else if (target === 'docker') this._runHelper('docker', nd => this._renderDocker(nd));
            else if (target === 'control') this._runHelper('control', nd => this._renderControls(nd), ['--action', 'status']);
            else if (target === 'github') this._runHelper('github', nd => this._renderGithub(nd));
            else if (target === 'rss') this._runHelper('rss', nd => this._renderRss(nd));
        }
        if (d.ui_action) {
            const [kind, val] = d.ui_action.split(':', 2);
            if (kind === 'timer') {
                const secs = Math.max(5, parseInt(val.split(' ')[0], 10) || 0);
                const msg = (val.split(' ').slice(1).join(' ')) || 'Reminder';
                this._setDesktopTimer(secs, msg);
            } else if (kind === 'ui_action') {
                if (val === 'overview') Main.overview.toggle();
                else if (val === 'app_drawer') Main.overview.showApps();
                else if (val === 'show_desktop') this._toggleShowDesktop();
                else if (val === 'workspace') {
                    const idx = Math.max(0, (parseInt(d.ui_action.split(':')[2] || '1', 10) || 1) - 1);
                    const ws = global.workspace_manager.get_workspace_by_index(idx);
                    if (ws) ws.activate(global.get_current_time());
                }
            } else if (kind === 'power_action') {
                const sa = SystemActions.getDefault();
                if (val === 'lock') sa.activateLockScreen();
                else if (val === 'logout') sa.activateLogout();
                else if (val === 'suspend') sa.activateSuspend();
                else if (val === 'reboot') sa.activateRestart();
                else if (val === 'poweroff') sa.activatePowerOff();
            }
        }
    }

    _toggleVolMenu(monitor, railW) {
        if (this._volMenu) {
            const show = !this._volMenu.visible;
            this._hideAllMenus(this._volMenu);
            this._volMenu.visible = show;
            if (show) this._runHelper('control', d => this._renderControls(d), ['--action', 'status']);
            return;
        }
        this._volMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 220,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 320,
        });
        this._volMenuLbl = new St.Label({text: 'Volume: --%', style_class: 'fm-track-title'});
        const row = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
        const muteB = this._makeIconBtn('audio-volume-muted-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-mute'])
        );
        const downB = this._makeIconBtn('list-remove-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-down'])
        );
        this._volPopTrack = new St.Widget({style_class: 'fm-meter-track', width: 95, y_align: Clutter.ActorAlign.CENTER});
        this._volPopFill = new St.Widget({style_class: 'fm-meter-fill', width: 50});
        this._volPopTrack.add_child(this._volPopFill);
        const upB = this._makeIconBtn('list-add-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-up'])
        );
        row.add_child(muteB);
        row.add_child(downB);
        row.add_child(this._volPopTrack);
        row.add_child(upB);
        this._volMenu.add_child(this._volMenuLbl);
        this._volMenu.add_child(row);
        this._attachEscapeClose(this._volMenu);
        this._hideAllMenus(this._volMenu);
        Main.uiGroup.add_child(this._volMenu);
        this._runHelper('control', d => this._renderControls(d), ['--action', 'status']);
    }

    _toggleBrightMenu(monitor, railW) {
        if (this._brightMenu) {
            const show = !this._brightMenu.visible;
            this._hideAllMenus(this._brightMenu);
            this._brightMenu.visible = show;
            if (show) this._runHelper('control', d => this._renderControls(d), ['--action', 'status']);
            return;
        }
        this._brightMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 210,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 290,
        });
        this._brightMenuLbl = new St.Label({text: 'Brightness: --%', style_class: 'fm-track-title'});
        const row = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
        const downB = this._makeIconBtn('list-remove-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'bright-down'])
        );
        this._brightTrack = new St.Widget({style_class: 'fm-meter-track', width: 110, y_align: Clutter.ActorAlign.CENTER});
        this._brightFill = new St.Widget({style_class: 'fm-meter-fill', width: 70});
        this._brightTrack.add_child(this._brightFill);
        const upB = this._makeIconBtn('list-add-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'bright-up'])
        );
        row.add_child(downB);
        row.add_child(this._brightTrack);
        row.add_child(upB);
        this._brightMenu.add_child(this._brightMenuLbl);
        this._brightMenu.add_child(row);
        this._attachEscapeClose(this._brightMenu);
        this._hideAllMenus(this._brightMenu);
        Main.uiGroup.add_child(this._brightMenu);
        this._runHelper('control', d => this._renderControls(d), ['--action', 'status']);
    }

    _toggleWifiMenu(monitor, railW) {
        if (this._wifiMenu) {
            const show = !this._wifiMenu.visible;
            this._hideAllMenus(this._wifiMenu);
            this._wifiMenu.visible = show;
            if (show) this._refreshWifiMenu();
            return;
        }
        this._wifiMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 250,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 340,
        });
        const hdr = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
        hdr.add_child(new St.Label({text: 'Wi-Fi Networks', style_class: 'fm-track-title', x_expand: true}));
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () => this._refreshWifiMenu()));
        this._wifiMenu.add_child(hdr);

        this._wifiToggleBtn = new St.Button({label: 'Turn Wi-Fi Off', style_class: 'fm-power-item', reactive: true});
        this._wifiToggleBtn.connect('clicked', () => {
            this._runHelper('control', d => {
                this._renderControls(d);
                this._refreshWifiMenu();
            }, ['--action', 'wifi-toggle']);
        });
        this._wifiMenu.add_child(this._wifiToggleBtn);

        this._wifiNetBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        this._wifiMenu.add_child(this._wifiNetBox);
        this._attachEscapeClose(this._wifiMenu);
        this._hideAllMenus(this._wifiMenu);
        Main.uiGroup.add_child(this._wifiMenu);
        this._refreshWifiMenu();
    }

    _refreshWifiMenu() {
        if (!this._wifiNetBox) return;
        this._wifiNetBox.destroy_all_children();
        this._wifiNetBox.add_child(new St.Label({text: 'Scanning...', style_class: 'fm-muted-note'}));
        this._runHelper('control', d => {
            this._wifiNetBox.destroy_all_children();
            if (!d) return;
            this._wifiToggleBtn.set_label(d.wifi ? 'Turn Wi-Fi Off' : 'Turn Wi-Fi On');
            if (!d.wifi) {
                this._wifiNetBox.add_child(new St.Label({text: 'Wi-Fi is turned off', style_class: 'fm-muted-note'}));
                return;
            }
            for (const net of d.networks || []) {
                const row = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
                row.add_child(new St.Icon({
                    icon_name: net.in_use ? 'object-select-symbolic' : 'network-wireless-signal-good-symbolic',
                    icon_size: 14,
                }));
                row.add_child(new St.Label({text: net.ssid, x_expand: true}));
                row.add_child(new St.Label({text: `${net.signal}%`, style_class: 'fm-weather-sub'}));
                const btn = new St.Button({style_class: 'fm-power-item', reactive: true, child: row});
                btn.connect('clicked', () => {
                    this._wifiMenu.visible = false;
                    this._runHelper('control', () => this._runHelper('control', st => this._renderControls(st), ['--action', 'status']), ['--action', 'wifi-connect', '--arg', net.ssid]);
                });
                this._wifiNetBox.add_child(btn);
            }
        }, ['--action', 'wifi-list']);
    }

    _togglePowerMenu(monitor, railW) {
        if (this._powerMenu) {
            const show = !this._powerMenu.visible;
            this._hideAllMenus(this._powerMenu);
            this._powerMenu.visible = show;
            return;
        }
        const sa = SystemActions.getDefault();
        this._powerMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: 170,
            x: monitor.x + railW + 10,
            y: monitor.y + monitor.height - 230,
        });
        const items = [
            ['system-lock-screen-symbolic', 'Lock Screen', 'fm-power-item', () => sa.activateLockScreen()],
            ['system-log-out-symbolic', 'Log Out', 'fm-power-item', () => sa.activateLogout()],
            ['weather-clear-night-symbolic', 'Suspend', 'fm-power-item', () => sa.activateSuspend()],
            ['system-reboot-symbolic', 'Restart', 'fm-power-item', () => sa.activateRestart()],
            ['system-shutdown-symbolic', 'Power Off', 'fm-power-item fm-power-item-danger', () => sa.activatePowerOff()],
        ];
        for (const [iconName, label, cls, fn] of items) {
            const row = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
            row.add_child(new St.Icon({icon_name: iconName, icon_size: 15}));
            row.add_child(new St.Label({text: label}));
            const btn = new St.Button({style_class: cls, reactive: true, child: row});
            btn.connect('clicked', () => {
                this._powerMenu.visible = false;
                fn();
            });
            this._powerMenu.add_child(btn);
        }
        this._attachEscapeClose(this._powerMenu);
        this._hideAllMenus(this._powerMenu);
        Main.uiGroup.add_child(this._powerMenu);
    }

    _renderWorkspaces() {
        this._wsBox.destroy_all_children();
        const wsMgr = global.workspace_manager;
        const active = wsMgr.get_active_workspace_index();
        const count = wsMgr.get_n_workspaces();
        for (let i = 0; i < count; i++) {
            const dot = new St.Button({
                style_class: i === active ? 'fm-ws-dot-active' : 'fm-ws-dot',
                x_align: Clutter.ActorAlign.CENTER,
            });
            dot.connect('clicked', () => wsMgr.get_workspace_by_index(i).activate(global.get_current_time()));
            this._wsBox.add_child(dot);
        }
    }

    _renderRunningApps() {
        if (!this._runningAppsBox) return;
        this._runningAppsBox.destroy_all_children();
        const tracker = Shell.WindowTracker.get_default();
        const focusWin = global.display.focus_window;
        const wins = global.display.get_tab_list(Meta.TabList.NORMAL, null).filter(w => !w.is_skip_taskbar());
        for (const win of wins.slice(0, 7)) {
            const app = tracker.get_window_app(win);
            const icon = app
                ? app.create_icon_texture(20)
                : new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: 20});
            const isFocused = win === focusWin && !win.minimized;
            const btn = new St.Button({
                style_class: isFocused ? 'fm-rail-app-btn fm-rail-app-btn-active' : 'fm-rail-app-btn',
                x_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                child: icon,
            });
            btn.connect('clicked', () => {
                if (Main.overview.visible)
                    Main.overview.hide();
                if (win === global.display.focus_window && !win.minimized)
                    win.minimize();
                else
                    Main.activateWindow(win);
            });
            this._runningAppsBox.add_child(btn);
        }
    }

    _buildCenterClock(monitor, railW, scale) {
        const w = Math.round(720 * scale);
        const box = new St.BoxLayout({
            vertical: true,
            reactive: false,
            width: w,
            x: railW + Math.round((monitor.width - railW - w) / 2),
            y: Math.round(112 * scale),
        });
        this._dateLabel = new St.Label({text: '', style_class: 'fm-date-label', x_align: Clutter.ActorAlign.CENTER});
        this._clockLabel = new St.Label({
            text: '',
            style_class: 'fm-clock-label',
            x_align: Clutter.ActorAlign.CENTER,
            style: `font-size: ${Math.round(184 * scale)}px;`,
        });
        this._clockLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        box.add_child(this._dateLabel);
        box.add_child(this._clockLabel);
        this._widgetOn('clock', box);
        this._desktopLayer.add_child(box);
    }

    _updateClock() {
        const now = GLib.DateTime.new_now_local();
        const dayName = DAYS_EN[now.get_day_of_week() % 7];
        const dayNum = now.get_day_of_month();
        const monthName = MONTHS_EN[now.get_month() - 1];
        this._dateLabel.set_text(`${dayName} ${dayNum} ${monthName}`);

        const use24 = this._cfg.clock_24h !== false;
        let hh;
        let suffix = '';
        if (use24) {
            hh = String(now.get_hour()).padStart(2, '0');
        } else {
            let h = now.get_hour() % 12;
            if (h === 0)
                h = 12;
            hh = String(h);
            suffix = now.get_hour() < 12 ? ' AM' : ' PM';
        }
        const mm = String(now.get_minute()).padStart(2, '0');
        this._clockLabel.set_text(`${hh}:${mm}${suffix}`);

        this._railDateLbl.set_text(`${String(dayNum).padStart(2, '0')}\n${MONTHS_SHORT_EN[now.get_month() - 1]}`);
        this._railTimeLbl.set_text(`${hh}\n${mm}`);
    }

    _buildUpperLeft(x, y, width) {
        const col = new St.BoxLayout({vertical: true, x, y, width, style_class: 'fm-col-gap-lg', reactive: false});

        // Weather
        const wSec = this._makeSection('WEATHER', width, 'view-refresh-symbolic', () =>
            this._runHelper('weather', d => this._renderWeather(d), ['--force'])
        );
        const wRow = new St.BoxLayout({style_class: 'fm-row-gap-md'});
        this._wTemp = new St.Label({text: '--°', style_class: 'fm-weather-temp'});
        const wInfo = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._wDesc = new St.Label({text: 'Loading...', style_class: 'fm-weather-desc'});
        this._wSub = new St.Label({text: '', style_class: 'fm-weather-sub'});
        wInfo.add_child(this._wDesc);
        wInfo.add_child(this._wSub);
        const iconFile = Gio.File.new_for_path(
            GLib.build_filenamev([this.path, 'assets', 'weather-clear-day.svg'])
        );
        this._wIcon = new St.Icon({gicon: new Gio.FileIcon({file: iconFile}), icon_size: 46});
        wRow.add_child(this._wTemp);
        wRow.add_child(wInfo);
        wRow.add_child(this._wIcon);
        wSec.add_child(wRow);

        this._wForecastBox = new St.BoxLayout({style_class: 'fm-row-gap-md'});
        wSec.add_child(this._wForecastBox);
        this._widgetOn('weather', wSec);
        col.add_child(wSec);

        // Checklist (input hidden until + is clicked; Escape closes)
        const tSec = this._makeSection('TO DO', width, 'list-add-symbolic', () => {
            this._todoEntry.visible = !this._todoEntry.visible;
            if (this._todoEntry.visible) this._todoEntry.grab_key_focus();
        });
        this._todoListBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        tSec.add_child(this._todoListBox);

        this._todoEntry = new St.Entry({
            hint_text: 'New task (Enter to save)...',
            style_class: 'fm-todo-entry',
            visible: false,
            reactive: true,
            can_focus: true,
        });
        this._todoEntry.clutter_text.connect('activate', () => {
            const txt = this._todoEntry.get_text().trim();
            if (txt) {
                this._todoEntry.set_text('');
                this._todoEntry.visible = false;
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'add', '--arg', txt]);
            }
        });
        this._todoEntry.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this._todoEntry.visible = false;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        tSec.add_child(this._todoEntry);
        this._widgetOn('todos', tSec);
        col.add_child(tSec);

        this._desktopLayer.add_child(col);
    }

    _renderWeather(d) {
        if (!d || !d.available) {
            this._wTemp.set_text('--°');
            this._wDesc.set_text(d?.desc || 'Weather unavailable');
            this._wSub.set_text(d?.city || '');
            this._wIcon.visible = false;
            this._wForecastBox.destroy_all_children();
            return;
        }
        this._wIcon.visible = true;
        if (d.icon) {
            const f = Gio.File.new_for_path(GLib.build_filenamev([this.path, 'assets', d.icon]));
            this._wIcon.gicon = new Gio.FileIcon({file: f});
        }
        this._wTemp.set_text(`${d.temp}°`);
        this._wDesc.set_text(`${d.city} • ${d.desc}`);
        this._wSub.set_text(`Feels like ${d.apparent}° • Humidity ${d.humidity}%`);
        this._mossWeather = {temp: Number(d.temp), desc: String(d.desc || '').toLowerCase()};
        this._wForecastBox.destroy_all_children();
        for (const f of d.forecast || []) {
            const fb = new St.BoxLayout({vertical: true, style_class: 'fm-forecast-col'});
            const dayLbl = new St.Label({text: f.day, style_class: 'fm-forecast-day', x_align: Clutter.ActorAlign.CENTER});
            dayLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const tmpLbl = new St.Label({text: `${f.temp}°`, style_class: 'fm-forecast-temp', x_align: Clutter.ActorAlign.CENTER});
            fb.add_child(dayLbl);
            fb.add_child(tmpLbl);
            this._wForecastBox.add_child(fb);
        }
    }

    _renderTodos(todos) {
        this._todoListBox.destroy_all_children();
        for (const item of todos || []) {
            const row = new St.BoxLayout({style_class: 'fm-todo-row', reactive: true, track_hover: true});
            const chk = new St.Button({
                style_class: item.done ? 'fm-todo-check fm-todo-check-done' : 'fm-todo-check',
                y_align: Clutter.ActorAlign.CENTER,
                can_focus: true,
                child: item.done ? new St.Icon({icon_name: 'object-select-symbolic', icon_size: 11}) : null,
            });
            const onToggleTodo = () => {
                const completing = !item.done;
                this._runHelper('todos', d => {
                    this._renderTodos(d);
                    if (completing && this._moss) {
                        this._moss.confetti_until = (GLib.get_monotonic_time() / 1000000.0) + 1.6;
                        this._mossFeel('cheer', true);
                    }
                }, ['--action', 'toggle', '--arg', item.id]);
            };
            chk.connect('clicked', onToggleTodo);
            const lbl = new St.Button({
                label: item.text,
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                can_focus: true,
                style_class: item.done ? 'fm-todo-text fm-todo-text-done' : 'fm-todo-text',
            });
            lbl.connect('clicked', onToggleTodo);
            const del = new St.Button({
                style_class: 'fm-todo-del',
                opacity: 0,
                can_focus: true,
                child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
            });
            del.connect('clicked', () =>
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'delete', '--arg', item.id])
            );
            row.connect('notify::hover', () => {
                del.opacity = row.hover ? 255 : 0;
            });
            del.connect('key-focus-in', () => { del.opacity = 255; });
            del.connect('key-focus-out', () => { if (!row.hover) del.opacity = 0; });
            row.add_child(chk);
            row.add_child(lbl);
            row.add_child(del);
            this._todoListBox.add_child(row);
        }
    }

    _buildLowerLeft(x, screenH, scale) {
        const width = Math.round(330 * scale);
        const box = new St.BoxLayout({
            vertical: true,
            x,
            y: screenH - Math.round(280 * scale),
            width,
            style_class: 'fm-col-gap-sm',
            reactive: false,
        });

        this._lyricBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm', visible: false});
        this._lyricSub = new St.Label({text: 'Synced lyrics', style_class: 'fm-lyric-sub'});
        this._lyricMain = new St.Label({text: '', style_class: 'fm-lyric-main'});
        this._lyricMain.clutter_text.line_wrap = true;
        this._lyricTrans = new St.Label({text: '', style_class: 'fm-lyric-trans'});
        this._lyricBox.add_child(this._lyricSub);
        this._lyricBox.add_child(this._lyricMain);
        this._lyricBox.add_child(this._lyricTrans);
        box.add_child(this._lyricBox);
        this._widgetOn('lyrics', this._lyricBox);

        const npSec = this._makeSection('NOW PLAYING', width);
        const npRow = new St.BoxLayout({style_class: 'fm-row-gap-md', y_align: Clutter.ActorAlign.CENTER});

        const infoCol = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'fm-col-gap-sm'});
        this._trackTitle = new St.Label({text: 'Player idle', style_class: 'fm-track-title'});
        this._trackTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._trackArtist = new St.Label({text: 'Open AI mic & say "play <song>"', style_class: 'fm-track-artist'});
        this._trackArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const ctrlRow = new St.BoxLayout({style_class: 'fm-row-gap-sm', reactive: true, y_align: Clutter.ActorAlign.CENTER});
        this._timePos = new St.Label({text: '0:00', style_class: 'fm-weather-sub'});
        const prevBtn = this._makeIconBtn('media-skip-backward-symbolic', 'fm-media-btn', () =>
            this._runHelper('mpris-action', () => {}, ['--action', 'Previous'])
        );
        this._playIcon = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 14});
        const playBtn = new St.Button({style_class: 'fm-media-btn', reactive: true, child: this._playIcon});
        playBtn.connect('clicked', () => {
            if (!this._isPlaying && this._lastTrackQuery)
                this._runHelper('mpris-action', () => {}, ['--action', 'PlayLast', '--arg', this._lastTrackQuery]);
            else
                this._runHelper('mpris-action', () => {}, ['--action', 'PlayPause']);
        });
        const nextBtn = this._makeIconBtn('media-skip-forward-symbolic', 'fm-media-btn', () =>
            this._runHelper('mpris-action', () => {}, ['--action', 'Next'])
        );
        this._timeLen = new St.Label({text: '0:00', style_class: 'fm-weather-sub'});
        this._liveBadge = new St.Label({text: 'LIVE', style_class: 'fm-live-badge', visible: false});

        ctrlRow.add_child(this._timePos);
        ctrlRow.add_child(prevBtn);
        ctrlRow.add_child(playBtn);
        ctrlRow.add_child(nextBtn);
        ctrlRow.add_child(this._timeLen);
        ctrlRow.add_child(this._liveBadge);

        this._mediaBarTrack = new St.Widget({style_class: 'fm-meter-track', width: Math.round(240 * scale)});
        this._mediaBarFill = new St.Widget({style_class: 'fm-meter-fill', width: 0});
        this._mediaBarTrack.add_child(this._mediaBarFill);

        infoCol.add_child(this._trackTitle);
        infoCol.add_child(this._trackArtist);
        infoCol.add_child(ctrlRow);
        infoCol.add_child(this._mediaBarTrack);

        npRow.add_child(infoCol);
        npSec.add_child(npRow);
        box.add_child(npSec);
        this._widgetOn('music', npSec);

        // Companion character/cat illustration removed (user preference: keep the music player clean)

        this._desktopLayer.add_child(box);
    }

    _fmtTime(sec) {
        const s = Math.max(0, Math.floor(sec || 0));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    _renderControls(d) {
        if (!d) return;
        const pct = Math.max(0, Math.min(100, d.volume ?? 50));
        if (this._volPopFill)
            this._volPopFill.width = Math.round(95 * (pct / 100));
        if (this._volMenuLbl)
            this._volMenuLbl.set_text(d.muted ? 'Volume: Muted' : `Volume: ${pct}%`);

        const bpct = Math.max(1, Math.min(100, d.brightness ?? 70));
        if (this._brightFill)
            this._brightFill.width = Math.round(110 * (bpct / 100));
        if (this._brightMenuLbl)
            this._brightMenuLbl.set_text(`Brightness: ${bpct}%`);

        const volIconName = d.muted
            ? 'audio-volume-muted-symbolic'
            : (pct > 65 ? 'audio-volume-high-symbolic' : (pct > 25 ? 'audio-volume-medium-symbolic' : 'audio-volume-low-symbolic'));
        if (this._railVolIcon)
            this._railVolIcon.icon_name = volIconName;

        if (this._railWifiIcon && this._railWifiBtn) {
            this._railWifiIcon.icon_name = d.wifi ? 'network-wireless-signal-excellent-symbolic' : 'network-wireless-offline-symbolic';
            this._railWifiBtn.style_class = d.wifi ? 'fm-rail-btn' : 'fm-rail-btn fm-rail-btn-off';
        }
        if (this._railBtIcon && this._railBtBtn) {
            this._railBtIcon.icon_name = d.bt ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
            this._railBtBtn.style_class = d.bt ? 'fm-rail-btn' : 'fm-rail-btn fm-rail-btn-off';
        }
    }

    _renderMpris(d) {
        if (!d || !d.playing) {
            this._isPlaying = false;
            this._playIcon.icon_name = 'media-playback-start-symbolic';
            this._lyricBox.visible = false;
            this._liveBadge.visible = false;
            const lt = d?.last_track;
            if (lt && lt.title) {
                this._lastTrackQuery = lt.query || lt.title;
                this._trackTitle.set_text(lt.title);
                this._trackArtist.set_text(lt.artist || 'Paused');
                this._timePos.set_text('0:00');
                this._timeLen.visible = true;
                this._timeLen.set_text('0:00');
                this._mediaBarTrack.visible = true;
                this._mediaBarFill.width = 0;
            } else {
                this._lastTrackQuery = '';
                this._trackTitle.set_text('No track selected');
                this._trackArtist.set_text('Say "play <song>" in AI Assistant');
                this._timePos.set_text('0:00');
                this._timeLen.visible = false;
                this._mediaBarTrack.visible = false;
            }
            return;
        }
        this._lastTrackQuery = '';
        const prevTrack = this._mossTrackTitle || '';
        this._isPlaying = d.status === 'Playing';
        this._mossTrackTitle = d.title || '';
        if (this._isPlaying && d.title && prevTrack && prevTrack !== d.title && this._moss)
            this._mossFeel('cheer', true);
        this._playIcon.icon_name = this._isPlaying
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._trackTitle.set_text(d.title);
        this._trackArtist.set_text(d.artist || '');
        if (d.lyric && this._isWidgetEnabled('lyrics')) {
            this._lyricBox.visible = true;
            this._lyricMain.set_text(d.lyric);
            this._lyricTrans.set_text(d.lyric_next || '');
        } else {
            this._lyricBox.visible = false;
        }
        this._timePos.set_text(this._fmtTime(d.pos));
        if (d.len > 0) {
            this._liveBadge.visible = false;
            this._timeLen.visible = true;
            this._timeLen.set_text(this._fmtTime(d.len));
            this._mediaBarTrack.visible = true;
            const pct = Math.min(1, d.pos / d.len);
            this._mediaBarFill.width = Math.round(240 * pct);
        } else {
            this._liveBadge.visible = true;
            this._timeLen.visible = false;
            this._mediaBarTrack.visible = false;
        }
    }

    _buildUpperRight(x, y, width) {
        const col = new St.BoxLayout({vertical: true, x, y, width, style_class: 'fm-col-gap-lg', reactive: false});

        // Notifications section (hidden when empty to keep layout quiet)
        this._notifSection = this._makeSection('NOTIFICATIONS', width, 'edit-clear-all-symbolic', () => {
            this._notifs = [];
            this._renderNotifications();
        });
        this._notifListBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        this._notifSection.add_child(this._notifListBox);
        col.add_child(this._notifSection);
        this._widgetOn('notifications', this._notifSection);
        this._renderNotifications();

        // Agenda (input hidden until + is clicked)
        const aSec = this._makeSection('AGENDA', width, 'list-add-symbolic', () => {
            this._agendaEntry.visible = !this._agendaEntry.visible;
            if (this._agendaEntry.visible) this._agendaEntry.grab_key_focus();
        });
        this._agendaBox = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        aSec.add_child(this._agendaBox);
        this._agendaEntry = new St.Entry({
            hint_text: '18:30 Meeting (Enter to save)...',
            style_class: 'fm-todo-entry',
            visible: false,
            reactive: true,
            can_focus: true,
        });
        this._agendaEntry.clutter_text.connect('activate', () => {
            const txt = this._agendaEntry.get_text().trim();
            if (txt) {
                this._agendaEntry.set_text('');
                this._agendaEntry.visible = false;
                this._runHelper('agenda', d => this._renderAgenda(d), ['--action', 'add', '--arg', txt]);
            }
        });
        this._agendaEntry.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this._agendaEntry.visible = false;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        aSec.add_child(this._agendaEntry);
        col.add_child(aSec);
        this._widgetOn('agenda', aSec);

        // System meters
        const sSec = this._makeSection('SYSTEM', width, 'utilities-system-monitor-symbolic', () =>
            GLib.spawn_command_line_async('gnome-system-monitor')
        );
        this._sysMeters = {};
        for (const [key, label] of [['cpu', 'CPU'], ['mem', 'Memory'], ['disk', 'Disk'], ['net', 'Network'], ['battery', 'Battery']]) {
            const row = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
            const lbl = new St.Label({text: label, style_class: 'fm-sys-label'});
            const track = new St.Widget({style_class: 'fm-meter-track', width: 195, y_align: Clutter.ActorAlign.CENTER});
            const fill = new St.Widget({style_class: 'fm-meter-fill', width: 0});
            track.add_child(fill);
            const val = new St.Label({text: '0 %', style_class: 'fm-sys-val'});
            row.add_child(lbl);
            row.add_child(track);
            row.add_child(val);
            sSec.add_child(row);
            this._sysMeters[key] = {fill, val};
            if (key === 'net') {
                this._netSubLbl = new St.Label({text: '↓ 0.0 MB/s  ↑ 0.0 MB/s', style_class: 'fm-net-sub'});
                sSec.add_child(this._netSubLbl);
            }
        }
        col.add_child(sSec);
        this._widgetOn('system', sSec);

        this._desktopLayer.add_child(col);
    }

    _onRealtimeNotification(source, notif) {
        const now = GLib.DateTime.new_now_local();
        const t = `${String(now.get_hour()).padStart(2, '0')}:${String(now.get_minute()).padStart(2, '0')}`;
        this._notifs.unshift({
            id: `${Date.now()}-${Math.random()}`,
            app: source?.title || 'System',
            title: notif.title || 'Notification',
            body: notif.bannerBodyText || '',
            time: t,
        });
        if (this._notifs.length > 3)
            this._notifs.length = 3;
        this._renderNotifications();
    }

    _renderNotifications() {
        if (!this._notifListBox || !this._notifSection) return;
        this._notifListBox.destroy_all_children();
        if (!this._notifs.length) {
            this._notifSection.visible = false;
            return;
        }
        this._notifSection.visible = true;
        for (const n of this._notifs) {
            const card = new St.BoxLayout({style_class: 'fm-live-notif', reactive: true});
            card.add_child(new St.Icon({icon_name: 'notifications-symbolic', icon_size: 16}));
            const txtCol = new St.BoxLayout({vertical: true, x_expand: true});
            txtCol.add_child(new St.Label({text: `${n.app} • ${n.time}`, style_class: 'fm-notif-app'}));
            txtCol.add_child(new St.Label({text: n.title, style_class: 'fm-track-title'}));
            if (n.body)
                txtCol.add_child(new St.Label({text: n.body, style_class: 'fm-weather-sub'}));
            const closeBtn = new St.Button({
                style_class: 'fm-todo-del',
                child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
            });
            closeBtn.connect('clicked', () => {
                this._notifs = this._notifs.filter(x => x.id !== n.id);
                this._renderNotifications();
            });
            card.add_child(txtCol);
            card.add_child(closeBtn);
            this._notifListBox.add_child(card);
        }
    }

    _renderAgenda(d) {
        this._agendaBox.destroy_all_children();
        if (!d || !d.available || !(d.events || []).length) {
            this._agendaBox.add_child(new St.Label({text: 'No upcoming events', style_class: 'fm-muted-note'}));
            return;
        }
        for (const ev of d.events) {
            const r = new St.BoxLayout({style_class: 'fm-todo-row', reactive: true, track_hover: true});
            r.add_child(new St.Label({
                text: ev.time,
                style_class: ev.past ? 'fm-agenda-time fm-agenda-past' : 'fm-agenda-time',
            }));
            r.add_child(new St.Label({
                text: ev.summary,
                style_class: ev.past ? 'fm-agenda-title fm-agenda-past' : 'fm-agenda-title',
                x_expand: true,
            }));
            if (ev.id) {
                const del = new St.Button({
                    style_class: 'fm-todo-del',
                    opacity: 0,
                    can_focus: true,
                    child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
                });
                del.connect('clicked', () =>
                    this._runHelper('agenda', nd => this._renderAgenda(nd), ['--action', 'delete', '--arg', ev.id])
                );
                r.connect('notify::hover', () => { del.opacity = r.hover ? 255 : 0; });
                del.connect('key-focus-in', () => { del.opacity = 255; });
                del.connect('key-focus-out', () => { if (!r.hover) del.opacity = 0; });
                r.add_child(del);
            }
            this._agendaBox.add_child(r);
        }
    }

    _renderSystem(d) {
        if (!d) return;
        for (const k of ['cpu', 'mem', 'disk', 'net']) {
            const pct = Math.max(0, Math.min(100, d[k] || 0));
            this._sysMeters[k].fill.width = Math.round(195 * (pct / 100));
            this._sysMeters[k].val.set_text(`${pct} %`);
        }
        this._netSubLbl.set_text(`↓ ${d.rx_mbs} MB/s   ↑ ${d.tx_mbs} MB/s`);

        const hasBat = typeof d.battery === 'number';
        const batPct = hasBat ? Math.max(0, Math.min(100, d.battery)) : 0;
        const stLower = (d.battery_status || '').toLowerCase();
        const chg = stLower === 'charging' || Boolean(d.ac_online);
        const wasChg = this._batCharging;
        this._mossCpu = d.cpu || 0;
        this._batPct = batPct;
        this._batCharging = hasBat && chg;
        if (wasChg === false && this._batCharging && this._moss) {
            this._mossFeel('cheer', true);
            this._mossAskFreeLLM('charger was just plugged in');
        } else if (hasBat && !this._batCharging && batPct <= 18 && this._moss && this._moss.mood === 'calm') {
            this._mossFeel('worried', true);
        }

        if (this._sysMeters.battery) {
            this._sysMeters.battery.fill.width = hasBat ? Math.round(195 * (batPct / 100)) : 0;
            this._sysMeters.battery.val.set_text(hasBat ? (chg ? `${batPct}% ⚡` : `${batPct} %`) : 'AC');
            if (!this._batCharging)
                this._sysMeters.battery.fill.opacity = 255;
        }
        if (this._railBatBtn && this._railBatIcon && this._railBatLbl) {
            if (!hasBat) {
                this._railBatBtn.visible = false;
            } else {
                this._railBatBtn.visible = true;
                this._railBatLbl.set_text(`${batPct}%`);
                if (chg) this._railBatLbl.add_style_class_name('fm-bat-charging');
                else this._railBatLbl.remove_style_class_name('fm-bat-charging');

                const lvl = Math.min(100, Math.max(0, Math.round(batPct / 10) * 10));
                if (!this._batCharging) {
                    if (this._batAnimTimer) {
                        GLib.Source.remove(this._batAnimTimer);
                        this._batAnimTimer = null;
                    }
                    this._railBatIcon.icon_name = `battery-level-${lvl}-symbolic`;
                } else if (!this._batAnimTimer) {
                    this._batAnimStep = 0;
                    this._batAnimTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
                        if (!this._batCharging || !this._railBatIcon) {
                            this._batAnimTimer = null;
                            return GLib.SOURCE_REMOVE;
                        }
                        const base = Math.min(90, Math.max(0, Math.floor((this._batPct || 0) / 10) * 10));
                        const steps = [];
                        for (let v = base; v <= 100; v += 10) steps.push(v);
                        const cur = steps[this._batAnimStep % steps.length];
                        this._batAnimStep++;
                        this._railBatIcon.icon_name = `battery-level-${cur}-charging-symbolic`;
                        if (this._sysMeters?.battery?.fill) {
                            this._sysMeters.battery.fill.opacity = (this._batAnimStep % 2 === 0) ? 255 : 175;
                        }
                        return GLib.SOURCE_CONTINUE;
                    });
                }
            }
        }
    }

    _buildLowerRight(x, screenH, width, scale) {
        const col = new St.BoxLayout({
            vertical: true,
            x,
            y: screenH - Math.round(355 * scale),
            width,
            style_class: 'fm-col-gap-lg',
            reactive: false,
        });

        const gSec = this._makeSection('GITHUB • CONTRIBUTIONS', width, 'emblem-symbolic-link-symbolic', () => {
            if (this._cfg.github_username)
                GLib.spawn_command_line_async(`xdg-open https://github.com/${this._cfg.github_username}`);
        });
        this._ghBody = new St.BoxLayout({style_class: 'fm-row-gap-lg'});
        gSec.add_child(this._ghBody);
        col.add_child(gSec);
        this._widgetOn('github', gSec);

        const nSec = this._makeSection('TECH NEWS • DEVELOPMENT', width, 'view-refresh-symbolic', () =>
            this._runHelper('rss', d => this._renderRss(d))
        );
        this._rssBody = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        nSec.add_child(this._rssBody);
        col.add_child(nSec);
        this._widgetOn('rss', nSec);

        this._desktopLayer.add_child(col);
    }

    _renderGithub(d) {
        this._ghBody.destroy_all_children();
        if (!d || !d.available) {
            this._ghBody.add_child(new St.Label({
                text: d?.reason || 'GitHub data unavailable',
                style_class: 'fm-muted-note',
            }));
            return;
        }
        const dayCol = new St.BoxLayout({vertical: true, style_class: 'fm-gh-grid'});
        for (const dLbl of ['Mon.', 'Tue.', 'Wed.', 'Thu.', 'Fri.', 'Sat.', 'Sun.'])
            dayCol.add_child(new St.Label({text: dLbl, style_class: 'fm-gh-day'}));

        const grid = new St.BoxLayout({style_class: 'fm-gh-grid'});
        grid.add_child(dayCol);
        const cells = d.cells || [];
        const cols = Math.ceil(cells.length / 7);
        for (let c = 0; c < cols; c++) {
            const colBox = new St.BoxLayout({vertical: true, style_class: 'fm-gh-grid'});
            for (let r = 0; r < 7; r++) {
                const lvl = cells[c * 7 + r] ?? 0;
                colBox.add_child(new St.Widget({style_class: `fm-gh-cell fm-gh-${lvl}`}));
            }
            grid.add_child(colBox);
        }

        const stats = new St.BoxLayout({vertical: true, x_expand: true});
        const numLbl = new St.Label({text: String(d.total), style_class: 'fm-gh-big'});
        numLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const subLbl = new St.Label({text: 'contributions this year', style_class: 'fm-gh-sub'});
        subLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        stats.add_child(numLbl);
        stats.add_child(subLbl);
        if (d.streak)
            stats.add_child(new St.Label({text: `Best streak: ${d.streak} days`, style_class: 'fm-gh-stat'}));
        if (d.repos !== null && d.repos !== undefined)
            stats.add_child(new St.Label({text: `${d.repos} public repos`, style_class: 'fm-gh-stat'}));

        this._ghBody.add_child(grid);
        this._ghBody.add_child(stats);
    }

    _renderRss(d) {
        this._rssBody.destroy_all_children();
        if (!d || !d.available || !(d.items || []).length) {
            this._rssBody.add_child(new St.Label({
                text: `Feed unavailable (${d?.source || 'RSS'})`,
                style_class: 'fm-muted-note',
            }));
            return;
        }
        for (const it of d.items) {
            const r = new St.BoxLayout({style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER});
            r.add_child(new St.Label({text: it.time, style_class: 'fm-news-time'}));
            const tLbl = new St.Label({text: it.title, style_class: 'fm-news-title', x_expand: true});
            tLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            r.add_child(tLbl);
            const btn = new St.Button({
                style_class: 'fm-news-btn',
                reactive: true,
                x_align: Clutter.ActorAlign.START,
                child: r,
            });
            if (it.url)
                btn.connect('clicked', () => GLib.spawn_command_line_async(`xdg-open "${it.url}"`));
            this._rssBody.add_child(btn);
        }
        this._rssBody.add_child(new St.Label({
            text: `Source: ${d.source}`,
            style_class: 'fm-muted-note',
            x_align: Clutter.ActorAlign.END,
        }));
    }
}
