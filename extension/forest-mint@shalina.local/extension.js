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

        // 5. Start periodic updates
        this._updateClock();
        this._refreshAll();

        this._addTimer(1, () => {
            this._updateClock();
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(2, () => {
            this._runHelper('system', data => this._renderSystem(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(2, () => {
            this._runHelper('mpris', data => this._renderMpris(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(15, () => {
            if (this._dockerMenu?.visible)
                this._runHelper('docker', data => this._renderDocker(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(60, () => {
            this._runHelper('agenda', data => this._renderAgenda(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(900, () => {
            this._runHelper('weather', data => this._renderWeather(data));
            return GLib.SOURCE_CONTINUE;
        });
        this._addTimer(1800, () => {
            this._runHelper('github', data => this._renderGithub(data));
            this._runHelper('rss', data => this._renderRss(data));
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        for (const id of this._timers)
            GLib.Source.remove(id);
        this._timers = [];
        if (this._mossTimer) {
            GLib.Source.remove(this._mossTimer);
            this._mossTimer = null;
        }
        if (this._mossDragStageSig) {
            try { global.stage.disconnect(this._mossDragStageSig); } catch (_e) {}
            this._mossDragStageSig = null;
        }
        if (this._aiCancellable) {
            try { this._aiCancellable.cancel(); } catch (_e) {}
            this._aiCancellable = null;
        }

        for (const [obj, sigId] of this._signals) {
            try {
                obj.disconnect(sigId);
            } catch (_e) {
                // already destroyed
            }
        }
        this._signals = [];

        for (const p of [this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu]) {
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

    _refreshAll() {
        this._runHelper('weather', d => this._renderWeather(d));
        this._runHelper('todos', d => this._renderTodos(d));
        this._runHelper('system', d => this._renderSystem(d));
        this._runHelper('agenda', d => this._renderAgenda(d));
        this._runHelper('github', d => this._renderGithub(d));
        this._runHelper('rss', d => this._renderRss(d));
        this._runHelper('mpris', d => this._renderMpris(d));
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
                const uid = win.connect('unmanaged', () => this._renderRunningApps());
                this._signals.push([win, uid]);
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
        vWrap.add_child(vLabel);
        this._leftRail.add_child(vWrap);

        this._leftRail.add_child(new St.Widget({y_expand: true}));

        // Compact date + time
        this._railDateLbl = new St.Label({text: '--\n---', style_class: 'fm-rail-date', x_align: Clutter.ActorAlign.CENTER});
        this._railTimeLbl = new St.Label({text: '--\n--', style_class: 'fm-rail-time', x_align: Clutter.ActorAlign.CENTER});
        this._leftRail.add_child(this._railDateLbl);
        this._leftRail.add_child(this._railTimeLbl);

        // Docker, Smart Home & AI Assistant rail buttons
        this._leftRail.add_child(
            this._makeIconBtn('applications-engineering-symbolic', 'fm-rail-btn', () =>
                this._toggleDockerMenu(monitor, railW)
            )
        );
        this._leftRail.add_child(
            this._makeIconBtn('go-home-symbolic', 'fm-rail-btn', () =>
                this._toggleSmartHomeMenu(monitor, railW)
            )
        );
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

        // Settings & Power
        this._leftRail.add_child(
            this._makeIconBtn('preferences-system-symbolic', 'fm-rail-btn', () =>
                GLib.spawn_command_line_async('gnome-control-center')
            )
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
        for (const m of [this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu]) {
            if (m && m !== except)
                m.visible = false;
        }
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
        this._mossEnabled = this._cfg.moss_enabled !== false;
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
                if (!this._mossHit(sx - ax, sy - ay))
                    return Clutter.EVENT_PROPAGATE;
                if (btn === 3) {
                    this._openMossMenu(sx, sy);
                    return Clutter.EVENT_STOP;
                }
                if (btn === 1) {
                    m.pointer = [sx - ax, sy - ay];
                    m.last = now;
                    this._mossPress = {sx, sy, ax: this._mossArea.x, ay: this._mossArea.y};
                    this._mossDragging = false;
                    if (m.sleeping) this._mossFeel('wake', true);
                    else m.eye_state = 'open';
                    return Clutter.EVENT_STOP;
                }
            } else if (t === Clutter.EventType.MOTION) {
                const [sx, sy] = ev.get_coords();
                const [ax, ay] = this._mossArea.get_transformed_position();
                m.pointer = [sx - ax, sy - ay];
                m.last = now;
                const near = Math.hypot(m.pointer[0], m.pointer[1]) < 80;
                if (near && !this._mossDragging && !this._mossPress)
                    this._mossFeel('approach', true);
                if (this._mossPress) {
                    const dx = sx - this._mossPress.sx;
                    const dy = sy - this._mossPress.sy;
                    if (!this._mossDragging && Math.hypot(dx, dy) > 5) {
                        this._mossDragging = true;
                        m.dragging = true;
                        m.drag_vx = dx * 0.5;
                        this._mossState.docked = false;
                        this._mossApplyMood('carry', now, m);
                        this._saveMossState();
                        this._attachStageDrag();
                    }
                    if (this._mossDragging)
                        this._moveMossClamped(this._mossPress.ax + dx, this._mossPress.ay + dy);
                    return Clutter.EVENT_STOP;
                }
            } else if (t === Clutter.EventType.BUTTON_RELEASE) {
                if (ev.get_button() === 1 && this._mossPress) {
                    const was_drag = this._mossDragging;
                    this._mossPress = null;
                    this._mossDragging = false;
                    m.dragging = false;
                    if (was_drag) {
                        // landing only — never also a click
                        this._mossApplyMood('land', now, m);
                        this._saveMossState();
                    } else if (!m.sleeping) {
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
        this._mossTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            if (!this._mossArea || !this._mossArea.visible)
                return GLib.SOURCE_CONTINUE;
            const now = GLib.get_monotonic_time() / 1000000.0;
            const m = this._moss;
            if (this._aiActiveReq !== null || this._aiRecording) {
                m.last = now;  // ongoing chat activity keeps Moss awake
            }
            this._mossTick(0.05, now, m);
            this._mossMood = m.mood;
            this._mossArea.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _mossHit(lx, ly) {
        const nx = (lx - 78) / 24;
        const ny = (ly - 138) / 16;
        return (nx * nx + ny * ny) <= 1.05;
    }

    _attachStageDrag() {
        if (this._mossDragStageSig) return;
        this._mossDragStageSig = global.stage.connect('captured-event', (_st, ev) => {
            if (!this._mossDragging || !this._mossPress)
                return Clutter.EVENT_PROPAGATE;
            const t = ev.type();
            if (t === Clutter.EventType.MOTION) {
                const [sx, sy] = ev.get_coords();
                const dx = sx - this._mossPress.sx;
                const dy = sy - this._mossPress.sy;
                this._moveMossClamped(this._mossPress.ax + dx, this._mossPress.ay + dy);
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE && ev.get_button() === 1) {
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
            love: 'pet', happy: 'cheer', concerned: 'fail',
            surprise: 'cheer', berry: 'berry', sleep: 'sleep', wake: 'wake'
        };
        const pm = map[mood] || 'calm';
        this._mossMood = pm;
        this._mossApplyMood(pm, now, this._moss);
        this._moss.last = wake ? now : now - 30;
        this._mossArea?.queue_repaint();
    }

    _loadMossState() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._mossPath);
            if (ok)
                return JSON.parse(new TextDecoder().decode(bytes));
        } catch (_e) {}
        return {docked: true, x: null, y: null};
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
        const menuW = 190;
        const menuH = 195;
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
        const items = [
            ['Give Moss a berry', () => this._mossFeel('berry', true)],
            ['Play peekaboo', () => this._mossFeel('surprise', true)],
            ['Take a nap', () => this._mossFeel('sleep', false)],
            ['Return to chat', () => {
                this._mossState.docked = true;
                this._saveMossState();
                this._updateMossDock();
                this._mossFeel('curious', true);
            }],
            ['Disable Moss', () => {
                this._mossEnabled = false;
                if (this._mossArea) this._mossArea.visible = false;
                try {
                    const cfg = this._loadConfig();
                    cfg.moss_enabled = false;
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
        this._mossTick(0.05, now, m);

        const [aw, ah] = this._mossArea ? this._mossArea.get_transformed_size() : [156, 154];
        const ox = Math.round(aw / 2 - 24);
        const oy = Math.round(ah - 32);  // sprite feet sit on the bottom edge (the chat rim)
        this._mossDraw(cr, ox, oy, m);

        cr.$dispose();
    }

    _mossNewState() {
        const now = GLib.get_monotonic_time() / 1000000.0;
        return {
            mood: 'calm', mood_until: 0,
            body_h: 8, body_y: 0, hop_y: 0, arm_y: 0,
            foot_lift_l: 0, foot_lift_r: 0,
            eye_shift: [0, 0], eye_target: [0, 0], eye_state: 'open',
            blink_until: 0,
            cheer_until: 0, land_until: 0, hop_until: 0,
            glance_until: 0, woke_at: 0, foot_next: 0, lift_foot: null,
            last: now, dragging: false, drag_vx: 0, sleeping: false,
            pointer: [0, 0], gaze_until: 0
        };
    }

    _mossInk(cr, hex) {
        const h = hex.replace('#', '');
        cr.setSourceRGB(
            parseInt(h.slice(0, 2), 16) / 255,
            parseInt(h.slice(2, 4), 16) / 255,
            parseInt(h.slice(4, 6), 16) / 255
        );
    }

    _mossCell(cr, ox, oy, gx, gy, gw, gh, color) {
        const x = ox + gx * 2, y = oy + gy * 2;
        const w = gw * 2, h = gh * 2;
        cr.rectangle(x, y, w, h);
        this._mossInk(cr, color);
        cr.fill();
    }

    _mossLine(cr, ox, oy, x1, y1, x2, y2, color, width) {
        this._mossInk(cr, color);
        cr.setLineWidth(width * 2);
        cr.moveTo(ox + x1 * 2, oy + y1 * 2);
        cr.lineTo(ox + x2 * 2, oy + y2 * 2);
        cr.stroke();
    }

    _mossEase(cur, target, rate) {
        if (cur === target) return target;
        return cur + (target - cur) * rate;
    }

    _mossTick(dt, now, m) {
        const fast = this._mossReduced ? 1 : 0.22;

        let active = m.mood;
        if (m.sleeping) active = 'sleep';
        else if (now < m.mood_until && ['pet','land','cheer','fail','thinking','wake'].includes(m.mood)) {
            active = m.mood;
        } else if (m.dragging) active = 'carry';
        else {
            const age = now - m.last;
            if (['pet','land','cheer','fail','thinking','wake'].includes(m.mood) && now >= m.mood_until)
                active = 'calm';
            else if (age > 25) active = 'sleep';
            else if (age > 3 && m.mood !== 'sleep') active = 'calm';
        }
        if (active !== m.mood) {
            m.mood = active;
            this._mossApplyMood(active, now, m);
        }

        let target_h = 8, target_by = 0;
        if (active === 'pet') { target_h = 7; target_by = 1; }
        else if (active === 'land' && now < m.land_until) { target_h = 7; target_by = 1; }
        else if (active === 'land') { target_h = 8; target_by = 0; }
        m.body_h = this._mossEase(m.body_h, target_h, fast);
        m.body_y = this._mossEase(m.body_y, target_by, fast);

        let target_ay = 0;
        if (active === 'cheer' && now < m.cheer_until) target_ay = -2;
        else if (active === 'cheer') target_ay = 0;
        else if (active === 'berry') target_ay = 1;
        m.arm_y = this._mossEase(m.arm_y, target_ay, fast);

        if (active === 'approach') {
            const [px, py] = m.pointer;
            const sx = Math.max(-1, Math.min(1, Math.round(px / 26)));
            const sy = Math.max(-1, Math.min(1, Math.round((py + 6) / 26)));
            m.eye_target = [sx, sy];
            if (now > m.gaze_until) m.gaze_until = now + 0.6;
            if (now > m.gaze_until) m.eye_target = [0, 0];
        } else {
            m.eye_target = [0, 0];
        }
        m.eye_shift = [
            this._mossEase(m.eye_shift[0], m.eye_target[0], fast),
            this._mossEase(m.eye_shift[1], m.eye_target[1], fast),
        ];

        if (now < m.hop_until) {
            const w = 1 - (m.hop_until - now) / 0.5;
            m.hop_y = -10 * Math.sin(w * Math.PI);
        } else {
            m.hop_y = this._mossEase(m.hop_y, 0, fast);
        }

        if (active === 'land' && now < m.land_until) {
            const w = 1 - (m.land_until - now) / 0.7;
            m.body_y = 1 + 1 * w;
            m.hop_y = this._mossEase(m.hop_y, 0, fast);
        } else if (active === 'land') {
            m.body_y = this._mossEase(m.body_y, 0, fast);
        }

        if (active === 'carry') {
            const phase = (now - m.mood_until) * 6;
            if (Math.abs(m.drag_vx) > 0.5) {
                m.foot_lift_l = 0.5 * Math.max(0, Math.sin(phase));
                m.foot_lift_r = 0.5 * Math.max(0, Math.sin(phase + Math.PI));
            } else {
                m.foot_lift_l = 0; m.foot_lift_r = 0;
            }
        } else {
            m.foot_lift_l = this._mossEase(m.foot_lift_l, 0, fast);
            m.foot_lift_r = this._mossEase(m.foot_lift_r, 0, fast);
        }

        if (active === 'thinking') {
            m.foot_lift_l = 0;
            m.foot_lift_r = 0.35 * Math.max(0, Math.sin(now * 2.5));
        }

        if (active === 'fail' && now > m.glance_until) m.eye_target = [0, 0];

        if (active === 'calm' && !this._mossReduced) {
            if (m.blink_until <= now && Math.floor(now * 2.5) % 120 === 0)
                m.blink_until = now + 0.15;
            if (m.foot_next <= now && m.lift_foot === null) {
                if (Math.random() < 0.35) {
                    m.lift_foot = Math.random() < 0.5 ? 'l' : 'r';
                    m.foot_next = now + 0.5;
                } else {
                    m.foot_next = now + 2;
                }
            }
            if (m.lift_foot) {
                const key = m.lift_foot === 'l' ? 'foot_lift_l' : 'foot_lift_r';
                m[key] = this._mossEase(m[key], 0.5, fast);
                if (m[key] > 0.48) m.lift_foot = null;
            }
        } else {
            m.blink_until = 0;
        }

        if (!this._mossReduced && active !== 'sleep' && active !== 'pet') {
            if (m.blink_until <= now && Math.floor(now * 3) % 140 === 0)
                m.blink_until = now + 0.15;
        }
        if (m.blink_until > 0 && now > m.blink_until) {
            m.blink_until = 0;
            if (active !== 'sleep' && active !== 'pet') m.eye_state = 'open';
        }
        if (m.eye_state === 'closed' && now > m.blink_until) m.eye_state = 'open';

        if (active === 'wake' && now - m.woke_at >= 0.75) {
            this._mossApplyMood('calm', now, m);
        }

        if (this._mossReduced) {
            m.hop_y = 0; m.foot_lift_l = 0; m.foot_lift_r = 0;
            m.body_h = 8; m.body_y = 0;
        }
    }

    _mossApplyMood(mood, now, m) {
        const set = (obj) => { for (const k in obj) m[k] = obj[k]; };
        m.mood = mood;
        if (mood === 'calm') {
            set({body_h:8, body_y:0, arm_y:0, eye_target:[0,0], eye_state:'open'});
        } else if (mood === 'approach') {
            set({body_h:8, body_y:0, arm_y:0, eye_state:'open'});
        } else if (mood === 'pet') {
            set({body_h:7, body_y:1, arm_y:0, eye_state:'closed'});
            m.blink_until = now + 0.18;
            m.hop_until = now + 0.5;
        } else if (mood === 'carry') {
            set({body_h:8, body_y:-1, arm_y:0});
            m.foot_lift_l = 0; m.foot_lift_r = 0;
        } else if (mood === 'land') {
            set({body_h:7, body_y:1, arm_y:0});
            m.foot_lift_l = 0; m.foot_lift_r = 0;
            m.land_until = now + 0.7;
        } else if (mood === 'thinking') {
            set({body_h:8, body_y:0, arm_y:0});
        } else if (mood === 'cheer') {
            set({body_h:8, body_y:0, arm_y:-2});
            m.cheer_until = now + 0.5;
        } else if (mood === 'fail') {
            set({body_h:8, body_y:0, arm_y:0});
            m.glance_until = now + 0.7;
            m.eye_target = [1, 0];
        } else if (mood === 'berry') {
            set({body_h:8, body_y:0, arm_y:1});
        } else if (mood === 'sleep') {
            set({body_h:8, body_y:0, arm_y:0, eye_state:'lines'});
            m.sleeping = true;
        } else if (mood === 'wake') {
            set({body_h:8, body_y:0, arm_y:0, eye_state:'open'});
            m.woke_at = now;
            m.sleeping = false;
        }
    }

    _mossDraw(cr, ox, oy, m) {
        this._mossFoot(cr, ox, oy, 7, m.foot_lift_l);
        this._mossFoot(cr, ox, oy, 9, m.foot_lift_l);
        this._mossFoot(cr, ox, oy, 14, m.foot_lift_r);
        this._mossFoot(cr, ox, oy, 16, m.foot_lift_r);
        this._mossCell(cr, ox, oy, 6, 4 + Math.round(m.body_y), 12, Math.round(m.body_h), '#d97756');
        const ay = 7 + m.arm_y;
        this._mossCell(cr, ox, oy, 0, ay, 4, 3, '#d97756');
        this._mossCell(cr, ox, oy, 20, ay, 4, 3, '#d97756');
        const [ex, ey] = m.eye_shift;
        if (m.sleeping || m.eye_state === 'lines') {
            this._mossLine(cr, ox, oy, 8 + ex, 6 + ey, 9 + ex, 6 + ey, '#2a1f1c', 1);
            this._mossLine(cr, ox, oy, 14 + ex, 6 + ey, 15 + ex, 6 + ey, '#2a1f1c', 1);
        } else if (m.eye_state === 'closed') {
            // blink: eyes hidden
        } else {
            this._mossCell(cr, ox, oy, 8 + ex, 6 + ey, 1, 2, '#2a1f1c');
            this._mossCell(cr, ox, oy, 14 + ex, 6 + ey, 1, 2, '#2a1f1c');
        }
    }

    _mossFoot(cr, ox, oy, gx, lift) {
        this._mossCell(cr, ox, oy, gx, 12 - Math.round(lift), 1, 2, '#d97756');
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
        this._mossFeel('cheer', true);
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
        }
        if (d.ui_action) {
            const [kind, val] = d.ui_action.split(':', 2);
            const sa = SystemActions.getDefault();
            if (kind === 'ui_action') {
                if (val === 'overview') Main.overview.toggle();
                else if (val === 'app_drawer') Main.overview.showApps();
                else if (val === 'show_desktop') this._toggleShowDesktop();
                else if (val === 'workspace') {
                    const idx = Math.max(0, (parseInt(d.ui_action.split(':')[2] || '1', 10) || 1) - 1);
                    const ws = global.workspace_manager.get_workspace_by_index(idx);
                    if (ws) ws.activate(global.get_current_time());
                }
            } else if (kind === 'power_action') {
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
        this._desktopLayer.add_child(box);
    }

    _updateClock() {
        const now = GLib.DateTime.new_now_local();
        const dayName = DAYS_EN[now.get_day_of_week() % 7];
        const dayNum = now.get_day_of_month();
        const monthName = MONTHS_EN[now.get_month() - 1];
        this._dateLabel.set_text(`${dayName} ${dayNum} ${monthName}`);

        const hh = String(now.get_hour()).padStart(2, '0');
        const mm = String(now.get_minute()).padStart(2, '0');
        this._clockLabel.set_text(`${hh}:${mm}`);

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
            chk.connect('clicked', () =>
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'toggle', '--arg', item.id])
            );
            const lbl = new St.Button({
                label: item.text,
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                can_focus: true,
                style_class: item.done ? 'fm-todo-text fm-todo-text-done' : 'fm-todo-text',
            });
            lbl.connect('clicked', () =>
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'toggle', '--arg', item.id])
            );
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

        const npSec = this._makeSection('NOW PLAYING', width);
        const npRow = new St.BoxLayout({style_class: 'fm-row-gap-md', y_align: Clutter.ActorAlign.CENTER});

        this._fallbackArtPath = GLib.build_filenamev([this.path, 'assets', 'album-fallback.png']);
        this._artWidget = new St.Bin({
            style_class: 'fm-art-square',
            width: 52,
            height: 52,
            y_align: Clutter.ActorAlign.CENTER,
            style: `background-image: url("file://${this._fallbackArtPath}");`,
        });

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

        npRow.add_child(this._artWidget);
        npRow.add_child(infoCol);
        npSec.add_child(npRow);
        box.add_child(npSec);

        // Separate companion character/cat illustration (non-overlapping, as in reference)
        const catFile = Gio.File.new_for_path(
            GLib.build_filenamev([this.path, 'assets', 'companion-cat.svg'])
        );
        const catIcon = new St.Icon({
            gicon: new Gio.FileIcon({file: catFile}),
            icon_size: Math.round(82 * scale),
            reactive: false,
            x: x + Math.round(225 * scale),
            y: screenH - Math.round(178 * scale),
        });

        this._desktopLayer.add_child(box);
        this._desktopLayer.add_child(catIcon);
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
        const fallbackStyle = `background-image: url("file://${this._fallbackArtPath}");`;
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
                this._artWidget.set_style(lt.art_path ? `background-image: url("file://${lt.art_path}");` : fallbackStyle);
            } else {
                this._lastTrackQuery = '';
                this._trackTitle.set_text('No track selected');
                this._trackArtist.set_text('Say "play <song>" in AI Assistant');
                this._timePos.set_text('0:00');
                this._timeLen.visible = false;
                this._mediaBarTrack.visible = false;
                this._artWidget.set_style(fallbackStyle);
            }
            return;
        }
        this._lastTrackQuery = '';
        this._isPlaying = d.status === 'Playing';
        this._playIcon.icon_name = this._isPlaying
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._trackTitle.set_text(d.title);
        this._trackArtist.set_text(d.artist || '');
        if (d.lyric) {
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
        this._artWidget.set_style(d.art_path ? `background-image: url("file://${d.art_path}");` : fallbackStyle);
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

        // System meters
        const sSec = this._makeSection('SYSTEM', width, 'utilities-system-monitor-symbolic', () =>
            GLib.spawn_command_line_async('gnome-system-monitor')
        );
        this._sysMeters = {};
        for (const [key, label] of [['cpu', 'CPU'], ['mem', 'Memory'], ['disk', 'Disk'], ['net', 'Network']]) {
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
        }
        this._netSubLbl = new St.Label({text: '↓ 0.0 MB/s  ↑ 0.0 MB/s', style_class: 'fm-net-sub'});
        sSec.add_child(this._netSubLbl);
        col.add_child(sSec);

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

        const nSec = this._makeSection('TECH NEWS • DEVELOPMENT', width, 'view-refresh-symbolic', () =>
            this._runHelper('rss', d => this._renderRss(d))
        );
        this._rssBody = new St.BoxLayout({vertical: true, style_class: 'fm-col-gap-sm'});
        nSec.add_child(this._rssBody);
        col.add_child(nSec);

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
