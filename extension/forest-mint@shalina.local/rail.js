import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import { LAYOUT_PRESETS, THEME_PRESETS } from './themes.js';

export class RailMixin {
    _makeIconBtn(iconName, styleClass, onClick) {
        const btn = new St.Button({
            style_class: styleClass,
            x_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({ icon_name: iconName, icon_size: 17 }),
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _railMenuX(monitor, railW, menuW) {
        return (this._cfg?.rail_position || 'left') === 'right'
            ? (monitor.x + monitor.width - railW - menuW - 10)
            : (monitor.x + railW + 10);
    }

    _buildLeftRail(monitor, railW) {
        const isRight = (this._cfg?.rail_position || 'left') === 'right';
        this._leftRail = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-rail',
            reactive: true,
            x: isRight ? (monitor.x + monitor.width - railW) : monitor.x,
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
                    try { win.disconnect(uid); } catch (_e) { }
                    this._renderRunningApps();
                });
            }
        })]);
        this._signals.push([wsMgr, wsMgr.connect('active-workspace-changed', () => this._renderRunningApps())]);

        this._leftRail.add_child(new St.Widget({ y_expand: true }));

        // Vertical OS label
        const vWrap = new St.Widget({ width: railW, height: 220, clip_to_allocation: false });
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

        this._leftRail.add_child(new St.Widget({ y_expand: true }));

        // Compact date + time
        this._railDateLbl = new St.Label({ text: '--\n---', style_class: 'fm-rail-date', x_align: Clutter.ActorAlign.CENTER });
        this._railTimeLbl = new St.Label({ text: '--\n--', style_class: 'fm-rail-time', x_align: Clutter.ActorAlign.CENTER });
        this._leftRail.add_child(this._railDateLbl);
        this._leftRail.add_child(this._railTimeLbl);

        // AI Assistant Mic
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

        // Volume popover + scroll
        this._railVolIcon = new St.Icon({ icon_name: 'audio-volume-high-symbolic', icon_size: 17 });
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

        // Wi-Fi popover
        this._railWifiIcon = new St.Icon({ icon_name: 'network-wireless-signal-excellent-symbolic', icon_size: 17 });
        this._railWifiBtn = new St.Button({
            style_class: 'fm-rail-btn',
            x_align: Clutter.ActorAlign.CENTER,
            child: this._railWifiIcon,
        });
        this._railWifiBtn.connect('clicked', () => this._toggleWifiMenu(monitor, railW));
        this._leftRail.add_child(this._railWifiBtn);

        // Bluetooth toggle
        this._railBtIcon = new St.Icon({ icon_name: 'bluetooth-active-symbolic', icon_size: 17 });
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
        this._railBatIcon = new St.Icon({ icon_name: 'battery-level-100-symbolic', icon_size: 16 });
        this._railBatLbl = new St.Label({ text: '--%', style_class: 'fm-rail-bat-lbl' });
        const batBox = new St.BoxLayout({ vertical: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER });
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

        // Single Control Center Hub icon (opens all secondary options)
        this._leftRail.add_child(
            this._makeIconBtn('open-menu-symbolic', 'fm-rail-btn', () =>
                this._toggleHubMenu(monitor, railW)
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
        for (const m of [this._hubMenu, this._powerMenu, this._volMenu, this._brightMenu, this._wifiMenu, this._dockerMenu, this._shMenu, this._mossMenu, this._widgetsMenu, this._themeMenu]) {
            if (m && m !== except)
                m.visible = false;
        }
    }

    _toggleHubMenu(monitor, railW) {
        if (this._hubMenu) {
            const show = !this._hubMenu.visible;
            this._hideAllMenus(this._hubMenu);
            this._hubMenu.visible = show;
            return;
        }
        const menuW = 240;
        this._hubMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: menuW,
            x: this._railMenuX(monitor, railW, menuW),
            y: Math.max(monitor.y + 12, monitor.y + monitor.height - 420),
        });
        this._hubMenu.add_child(new St.Label({ text: 'CONTROL PANEL', style_class: 'fm-sec-header' }));

        const items = [
            ['display-brightness-symbolic', 'Brightness', () => this._toggleBrightMenu(monitor, railW)],
            ['media-playback-start-symbolic', 'Play / Pause Media', () => {
                if (!this._isPlaying && this._lastTrackQuery)
                    this._runHelper('mpris-action', () => { }, ['--action', 'PlayLast', '--arg', this._lastTrackQuery]);
                else
                    this._runHelper('mpris-action', () => { }, ['--action', 'PlayPause']);
            }],
            ['applications-graphics-symbolic', 'Color Themes', () => this._toggleThemeMenu(monitor, railW)],
            ['preferences-desktop-wallpaper-symbolic', 'Change Wallpaper', () => GLib.spawn_command_line_async('gnome-control-center background')],
            ['view-grid-symbolic', 'Toggle Widgets', () => this._toggleWidgetsMenu(monitor, railW)],
            ['transform-move-symbolic', 'Toggle Drag Layout', () => {
                const cfg = this._loadConfig();
                cfg.layout_edit_mode = !(cfg.layout_edit_mode === true);
                this._saveConfig(cfg);
                this._syncDraggablePanels();
                this._showToast(cfg.layout_edit_mode ? 'Drag widgets to reposition' : 'Widget positions locked');
            }],
            ['edit-undo-symbolic', 'Reset Widget Positions', () => {
                const cfg = this._loadConfig();
                cfg.widget_positions = {};
                this._saveConfig(cfg);
                this._syncDraggablePanels();
                this._showToast('Widget positions reset');
            }],
            ['view-fullscreen-symbolic', 'Collapse / Expand All', () => {
                const anyOpen = (this._sectionBoxes || []).some(s => !s.isCollapsed());
                this._setAllSectionsCollapsed(anyOpen);
            }],
            ['applications-engineering-symbolic', 'Docker Containers', () => this._toggleDockerMenu(monitor, railW)],
            ['go-home-symbolic', 'Smart Home Hub', () => this._toggleSmartHomeMenu(monitor, railW)],
            ['notifications-symbolic', 'Notifications & Calendar', () => Main.panel.statusArea.dateMenu?.menu.toggle()],
            ['preferences-other-symbolic', 'GNOME Quick Settings', () => Main.panel.statusArea.quickSettings?.menu.toggle()],
            ['preferences-desktop-theme-symbolic', 'Theme Preferences', () => this.openPreferences()],
            ['preferences-system-symbolic', 'System Settings', () => GLib.spawn_command_line_async('gnome-control-center')],
        ];
        for (const [iconName, label, fn] of items) {
            const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
            row.add_child(new St.Icon({ icon_name: iconName, icon_size: 15 }));
            row.add_child(new St.Label({ text: label }));
            const btn = new St.Button({ style_class: 'fm-power-item', reactive: true, child: row });
            btn.connect('clicked', () => {
                this._hubMenu.visible = false;
                fn();
            });
            this._hubMenu.add_child(btn);
        }
        this._attachEscapeClose(this._hubMenu);
        this._hideAllMenus(this._hubMenu);
        Main.uiGroup.add_child(this._hubMenu);
    }

    _toggleThemeMenu(monitor, railW) {
        if (this._themeMenu) {
            const show = !this._themeMenu.visible;
            this._hideAllMenus(this._themeMenu);
            this._themeMenu.visible = show;
            if (show) this._renderThemeMenu();
            return;
        }
        const menuW = 210;
        const menuH = 220;
        this._themeMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: menuW,
            x: this._railMenuX(monitor, railW, menuW),
            y: Math.max(monitor.y + 12, monitor.y + monitor.height - menuH - 16),
        });
        this._renderThemeMenu();
        this._attachEscapeClose(this._themeMenu);
        this._hideAllMenus(this._themeMenu);
        Main.uiGroup.add_child(this._themeMenu);
    }

    _renderThemeMenu() {
        if (!this._themeMenu) return;
        this._themeMenu.destroy_all_children();
        this._themeMenu.add_child(new St.Label({ text: 'COLOR SCHEME', style_class: 'fm-sec-title' }));
        const cur = this._cfg.theme || 'forest-mint';
        for (const [key, preset] of Object.entries(THEME_PRESETS)) {
            const active = key === cur;
            const btn = new St.Button({
                label: `${active ? '✓' : '  '} ${preset.label}`,
                style_class: 'fm-power-item',
                reactive: true,
                x_align: Clutter.ActorAlign.START,
            });
            btn.connect('clicked', () => {
                const cfg = this._loadConfig();
                cfg.theme = key;
                if (key === 'auto') this._autoThemeColors = null;
                this._saveConfig(cfg);
                this._applyTheme();
                this._renderThemeMenu();
            });
            this._themeMenu.add_child(btn);
        }
        if (this._cfg.theme_colors && this._cfg.theme_colors.accent) {
            const rst = new St.Button({
                label: `Reset accent (${this._cfg.theme_colors.accent})`,
                style_class: 'fm-power-item',
                reactive: true,
                x_align: Clutter.ActorAlign.START,
            });
            rst.connect('clicked', () => {
                const cfg = this._loadConfig();
                if (cfg.theme_colors) delete cfg.theme_colors.accent;
                this._saveConfig(cfg);
                this._applyTheme();
                this._renderThemeMenu();
            });
            this._themeMenu.add_child(rst);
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
        const menuH = 590;
        this._widgetsMenu = new St.BoxLayout({
            vertical: true,
            style_class: 'fm-power-menu',
            reactive: true,
            width: menuW,
            x: this._railMenuX(monitor, railW, menuW),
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
        this._widgetsMenu.add_child(new St.Label({ text: 'WIDGETS', style_class: 'fm-sec-title' }));

        const defs = [
            ['clock', 'Clock'],
            ['weather', 'Weather'],
            ['todos', 'Checklist / Todos'],
            ['music', 'Media Player'],
            ['lyrics', 'Lyrics'],
            ['focus', 'Focus Timer'],
            ['notifications', 'Notifications'],
            ['agenda', 'Agenda'],
            ['system', 'System Meters'],
            ['notes', 'Quick Notes'],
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
                    this._saveConfig(cfg);
                } catch (_e) { }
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
                this._saveConfig(cfg);
            } catch (_e) { }
            this._applyWidgetVisibility();
            this._renderWidgetsMenu();
        });
        this._widgetsMenu.add_child(enableAllBtn);

        const refreshBtn = new St.Button({
            label: 'Refresh all widgets',
            style_class: 'fm-power-item',
            reactive: true,
            x_align: Clutter.ActorAlign.START,
        });
        refreshBtn.connect('clicked', () => {
            this._widgetsMenu.visible = false;
            this._refreshAll();
        });
        this._widgetsMenu.add_child(refreshBtn);

        this._widgetsMenu.add_child(new St.Label({ text: 'PRESETS', style_class: 'fm-sec-title' }));
        for (const [pkey, preset] of Object.entries(LAYOUT_PRESETS)) {
            const pbtn = new St.Button({
                label: preset.label,
                style_class: 'fm-power-item',
                reactive: true,
                x_align: Clutter.ActorAlign.START,
            });
            pbtn.connect('clicked', () => {
                const cfg = this._loadConfig();
                cfg.widgets = cfg.widgets || {};
                for (const [k] of defs) {
                    cfg.widgets[k] = preset.widgets.includes(k);
                }
                cfg.moss_enabled = cfg.widgets.moss !== false;
                this._saveConfig(cfg);
                this._applyWidgetVisibility();
                this._renderWidgetsMenu();
            });
            this._widgetsMenu.add_child(pbtn);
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
            x: this._railMenuX(monitor, railW, 220),
            y: monitor.y + monitor.height - 320,
        });
        this._volMenuLbl = new St.Label({ text: 'Volume: --%', style_class: 'fm-track-title' });
        const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
        const muteB = this._makeIconBtn('audio-volume-muted-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-mute'])
        );
        const downB = this._makeIconBtn('list-remove-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'vol-down'])
        );
        this._volPopTrack = new St.Widget({ style_class: 'fm-meter-track', width: 95, y_align: Clutter.ActorAlign.CENTER });
        this._volPopFill = new St.Widget({ style_class: 'fm-meter-fill', width: 50 });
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
            x: this._railMenuX(monitor, railW, 210),
            y: monitor.y + monitor.height - 290,
        });
        this._brightMenuLbl = new St.Label({ text: 'Brightness: --%', style_class: 'fm-track-title' });
        const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
        const downB = this._makeIconBtn('list-remove-symbolic', 'fm-media-btn', () =>
            this._runHelper('control', d => this._renderControls(d), ['--action', 'bright-down'])
        );
        this._brightTrack = new St.Widget({ style_class: 'fm-meter-track', width: 110, y_align: Clutter.ActorAlign.CENTER });
        this._brightFill = new St.Widget({ style_class: 'fm-meter-fill', width: 70 });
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
            x: this._railMenuX(monitor, railW, 250),
            y: monitor.y + monitor.height - 340,
        });
        const hdr = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
        hdr.add_child(new St.Label({ text: 'Wi-Fi Networks', style_class: 'fm-track-title', x_expand: true }));
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () => this._refreshWifiMenu()));
        this._wifiMenu.add_child(hdr);

        this._wifiToggleBtn = new St.Button({ label: 'Turn Wi-Fi Off', style_class: 'fm-power-item', reactive: true });
        this._wifiToggleBtn.connect('clicked', () => {
            this._runHelper('control', d => {
                this._renderControls(d);
                this._refreshWifiMenu();
            }, ['--action', 'wifi-toggle']);
        });
        this._wifiMenu.add_child(this._wifiToggleBtn);

        this._wifiNetBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        this._wifiMenu.add_child(this._wifiNetBox);
        this._attachEscapeClose(this._wifiMenu);
        this._hideAllMenus(this._wifiMenu);
        Main.uiGroup.add_child(this._wifiMenu);
        this._refreshWifiMenu();
    }

    _refreshWifiMenu() {
        if (!this._wifiNetBox) return;
        this._wifiNetBox.destroy_all_children();
        this._wifiNetBox.add_child(new St.Label({ text: 'Scanning...', style_class: 'fm-muted-note' }));
        this._runHelper('control', d => {
            this._wifiNetBox.destroy_all_children();
            if (!d) return;
            this._wifiToggleBtn.set_label(d.wifi ? 'Turn Wi-Fi Off' : 'Turn Wi-Fi On');
            if (!d.wifi) {
                this._wifiNetBox.add_child(new St.Label({ text: 'Wi-Fi is turned off', style_class: 'fm-muted-note' }));
                return;
            }
            for (const net of d.networks || []) {
                const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
                row.add_child(new St.Icon({
                    icon_name: net.in_use ? 'object-select-symbolic' : 'network-wireless-signal-good-symbolic',
                    icon_size: 14,
                }));
                row.add_child(new St.Label({ text: net.ssid, x_expand: true }));
                row.add_child(new St.Label({ text: `${net.signal}%`, style_class: 'fm-weather-sub' }));
                const btn = new St.Button({ style_class: 'fm-power-item', reactive: true, child: row });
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
            x: this._railMenuX(monitor, railW, 170),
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
            const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
            row.add_child(new St.Icon({ icon_name: iconName, icon_size: 15 }));
            row.add_child(new St.Label({ text: label }));
            const btn = new St.Button({ style_class: cls, reactive: true, child: row });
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
                : new St.Icon({ icon_name: 'application-x-executable-symbolic', icon_size: 20 });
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
}
