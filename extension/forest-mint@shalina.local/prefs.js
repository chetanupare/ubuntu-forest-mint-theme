import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {LAYOUT_PRESETS, MOSS_SKINS, THEME_PRESETS} from './themes.js';

const WIDGET_DEFS = [
    ['clock', 'Clock', 'Upper-center oversized clock and date'],
    ['weather', 'Weather', 'Current temperature and conditions'],
    ['todos', 'Checklist / Todos', 'Interactive desktop checklist'],
    ['music', 'Media Player', 'MPRIS now-playing controls and progress'],
    ['lyrics', 'Lyrics', 'Synced lyrics line under media player'],
    ['focus', 'Focus Timer', '25/5 Pomodoro focus timer'],
    ['notifications', 'Notifications', 'Recent desktop notifications'],
    ['agenda', 'Agenda', 'Upcoming ICS calendar events'],
    ['system', 'System Meters', 'CPU, RAM, disk, and network meters'],
    ['notes', 'Quick Notes', 'Persistent desktop quick notes'],
    ['github', 'GitHub Grid', 'Contribution heatmap'],
    ['rss', 'RSS Feed', 'Latest headlines from configured feed'],
    ['docker', 'Docker', 'Left-rail Docker containers menu'],
    ['smarthome', 'Smart Home', 'Left-rail Smart Home Hub menu'],
    ['ai', 'AI Assistant', 'Left-rail FreeLLM chat toggle and box'],
    ['moss', 'Moss Companion', 'Interactive desktop pet'],
];

export default class ForestMintPreferences extends ExtensionPreferences {
    _configPath() {
        return GLib.build_filenamev([GLib.get_home_dir(), '.config', 'forest-mint', 'config.json']);
    }

    _loadConfig() {
        try {
            const f = Gio.File.new_for_path(this._configPath());
            if (f.query_exists(null)) {
                const [, bytes] = f.load_contents(null);
                return JSON.parse(new TextDecoder().decode(bytes));
            }
        } catch (_e) {}
        return {};
    }

    _saveConfig(cfg) {
        try {
            const path = this._configPath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
            GLib.file_set_contents(path, JSON.stringify(cfg, null, 2));
        } catch (_e) {}
    }

    _updateConfig(mutator) {
        const cfg = this._loadConfig();
        mutator(cfg);
        this._saveConfig(cfg);
    }

    fillPreferencesWindow(window) {
        const cfg = this._loadConfig();

        // 1. General Page
        const generalPage = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });

        const displayGroup = new Adw.PreferencesGroup({title: 'Display & Clock'});

        const clockRow = new Adw.SwitchRow({
            title: '24-Hour Clock',
            subtitle: 'Use 24-hour time format instead of 12-hour AM/PM',
            active: cfg.clock_24h !== false,
        });
        clockRow.connect('notify::active', () =>
            this._updateConfig(c => { c.clock_24h = clockRow.active; })
        );
        displayGroup.add(clockRow);

        const railRow = new Adw.EntryRow({
            title: 'Left Rail Label',
            text: cfg.rail_label || 'UBUNTU 26.04 LTS PERSONAL',
        });
        railRow.connect('changed', () =>
            this._updateConfig(c => { c.rail_label = railRow.text; })
        );
        displayGroup.add(railRow);

        const railPosModel = new Gtk.StringList();
        railPosModel.append('left');
        railPosModel.append('right');
        const railPosRow = new Adw.ComboRow({
            title: 'Rail Position',
            model: railPosModel,
            selected: cfg.rail_position === 'right' ? 1 : 0,
        });
        railPosRow.connect('notify::selected', () =>
            this._updateConfig(c => {
                c.rail_position = railPosRow.selected === 1 ? 'right' : 'left';
            })
        );
        displayGroup.add(railPosRow);

        const opacityRow = Adw.SpinRow.new_with_range(0.45, 0.95, 0.05);
        opacityRow.digits = 2;
        opacityRow.title = 'Glass Surface Opacity';
        const curOp = Number(cfg.surface_opacity);
        opacityRow.value = Number.isFinite(curOp) ? Math.min(0.95, Math.max(0.45, curOp)) : 0.65;
        opacityRow.connect('notify::value', () =>
            this._updateConfig(c => {
                c.surface_opacity = Number(opacityRow.value.toFixed(2));
            })
        );
        displayGroup.add(opacityRow);

        const themeKeys = Object.keys(THEME_PRESETS);
        const themeModel = new Gtk.StringList();
        for (const k of themeKeys) themeModel.append(THEME_PRESETS[k].label);
        const curThemeIdx = Math.max(0, themeKeys.indexOf(cfg.theme || 'forest-mint'));
        const themeRow = new Adw.ComboRow({
            title: 'Color Scheme',
            model: themeModel,
            selected: curThemeIdx,
        });
        themeRow.connect('notify::selected', () =>
            this._updateConfig(c => {
                c.theme = themeKeys[themeRow.selected] || 'forest-mint';
            })
        );
        displayGroup.add(themeRow);

        const accentRow = new Adw.EntryRow({
            title: 'Custom Accent Hex (optional, e.g. #9cf6c8)',
            text: (cfg.theme_colors && cfg.theme_colors.accent) || '',
        });
        accentRow.connect('changed', () => {
            const val = accentRow.text.trim();
            if (!val || /^#[0-9a-fA-F]{6}$/.test(val)) {
                this._updateConfig(c => {
                    c.theme_colors = c.theme_colors || {};
                    if (val) c.theme_colors.accent = val;
                    else delete c.theme_colors.accent;
                });
            }
        });
        displayGroup.add(accentRow);

        const focusRow = Adw.SpinRow.new_with_range(5, 120, 5);
        focusRow.title = 'Focus Timer (minutes)';
        focusRow.value = Math.max(5, Math.min(120, Number(cfg.focus_min) || 25));
        focusRow.connect('notify::value', () =>
            this._updateConfig(c => { c.focus_min = Math.round(focusRow.value); })
        );
        displayGroup.add(focusRow);

        const breakRow = Adw.SpinRow.new_with_range(1, 30, 1);
        breakRow.title = 'Break Timer (minutes)';
        breakRow.value = Math.max(1, Math.min(30, Number(cfg.break_min) || 5));
        breakRow.connect('notify::value', () =>
            this._updateConfig(c => { c.break_min = Math.round(breakRow.value); })
        );
        displayGroup.add(breakRow);

        const autoBreakRow = new Adw.SwitchRow({
            title: 'Auto-Start Break',
            subtitle: 'Automatically start Break timer when a Focus session ends',
            active: cfg.focus_auto_break === true,
        });
        autoBreakRow.connect('notify::active', () =>
            this._updateConfig(c => { c.focus_auto_break = autoBreakRow.active; })
        );
        displayGroup.add(autoBreakRow);

        const focusSoundRow = new Adw.SwitchRow({
            title: 'Focus Completion Sound',
            subtitle: 'Play a desktop chime when Focus or Break finishes',
            active: cfg.focus_sound !== false,
        });
        focusSoundRow.connect('notify::active', () =>
            this._updateConfig(c => { c.focus_sound = focusSoundRow.active; })
        );
        displayGroup.add(focusSoundRow);

        generalPage.add(displayGroup);

        const kbGroup = new Adw.PreferencesGroup({
            title: 'Keyboard Shortcuts',
            description: 'Click a shortcut row and press a key combination to rebind',
        });
        let kbSettings = null;
        try {
            kbSettings = this.getSettings('org.gnome.shell.extensions.forest-mint');
        } catch (_e) { }
        for (const [key, title, defAccel] of [
            ['toggle-ai', 'Toggle AI Assistant', '<Super><Shift>a'],
            ['toggle-focus', 'Start / Pause Focus Timer', '<Super><Shift>f'],
            ['toggle-widgets', 'Toggle Desktop HUD Widgets', '<Super><Shift>w'],
            ['toggle-moss', 'Show / Hide Moss Companion', '<Super><Shift>m'],
        ]) {
            const cur = kbSettings ? (kbSettings.get_strv(key)[0] || defAccel) : defAccel;
            const row = new Adw.ActionRow({ title, subtitle: cur, activatable: Boolean(kbSettings) });
            if (kbSettings) {
                const resetBtn = new Gtk.Button({
                    icon_name: 'edit-undo-symbolic',
                    valign: Gtk.Align.CENTER,
                    tooltip_text: `Reset to ${defAccel}`,
                    css_classes: ['flat'],
                });
                resetBtn.connect('clicked', () => {
                    kbSettings.set_strv(key, [defAccel]);
                    row.subtitle = defAccel;
                });
                row.add_suffix(resetBtn);
                row.connect('activated', () => {
                    row.subtitle = 'Press new shortcut (Esc to cancel)...';
                    const dlg = new Gtk.Window({
                        transient_for: window,
                        modal: true,
                        title: `Set Shortcut: ${title}`,
                        default_width: 340,
                        default_height: 120,
                    });
                    const lbl = new Gtk.Label({
                        label: 'Press the new key combination...\n(Press Escape to cancel)',
                        justify: Gtk.Justification.CENTER,
                    });
                    dlg.set_child(lbl);
                    const ctrl = new Gtk.EventControllerKey();
                    ctrl.connect('key-pressed', (_c, keyval, _keycode, state) => {
                        if (keyval === Gdk.KEY_Escape) {
                            row.subtitle = kbSettings.get_strv(key)[0] || defAccel;
                            dlg.close();
                            return true;
                        }
                        const mods = state & Gtk.accelerator_get_default_mod_mask();
                        if (!Gtk.accelerator_valid(keyval, mods))
                            return false;
                        const accel = Gtk.accelerator_name(keyval, mods);
                        if (accel) {
                            kbSettings.set_strv(key, [accel]);
                            row.subtitle = accel;
                            dlg.close();
                        }
                        return true;
                    });
                    dlg.add_controller(ctrl);
                    dlg.present();
                });
            }
            kbGroup.add(row);
        }
        generalPage.add(kbGroup);

        const feedsGroup = new Adw.PreferencesGroup({title: 'Weather & Feeds'});

        const cityRow = new Adw.EntryRow({
            title: 'Weather City (leave blank for IP auto-detect)',
            text: cfg.city || '',
        });
        cityRow.connect('changed', () =>
            this._updateConfig(c => { c.city = cityRow.text.trim(); })
        );
        feedsGroup.add(cityRow);

        const unitModel = new Gtk.StringList();
        unitModel.append('celsius');
        unitModel.append('fahrenheit');
        const unitRow = new Adw.ComboRow({
            title: 'Weather Unit',
            model: unitModel,
            selected: cfg.weather_unit === 'fahrenheit' ? 1 : 0,
        });
        unitRow.connect('notify::selected', () =>
            this._updateConfig(c => {
                c.weather_unit = unitRow.selected === 1 ? 'fahrenheit' : 'celsius';
            })
        );
        feedsGroup.add(unitRow);

        const ghRow = new Adw.EntryRow({
            title: 'GitHub Username',
            text: cfg.github_username || '',
        });
        ghRow.connect('changed', () =>
            this._updateConfig(c => { c.github_username = ghRow.text.trim(); })
        );
        feedsGroup.add(ghRow);

        const rssRow = new Adw.EntryRow({
            title: 'RSS Feed URL',
            text: cfg.rss_url || 'https://hnrss.org/frontpage',
        });
        rssRow.connect('changed', () =>
            this._updateConfig(c => { c.rss_url = rssRow.text.trim(); })
        );
        feedsGroup.add(rssRow);

        const rssLabelRow = new Adw.EntryRow({
            title: 'RSS Source Label',
            text: cfg.rss_source_label || 'Hacker News',
        });
        rssLabelRow.connect('changed', () =>
            this._updateConfig(c => { c.rss_source_label = rssLabelRow.text; })
        );
        feedsGroup.add(rssLabelRow);

        const agendaDaysRow = Adw.SpinRow.new_with_range(1, 7, 1);
        agendaDaysRow.title = 'Agenda Lookahead (days)';
        agendaDaysRow.value = Math.max(1, Math.min(7, Number(cfg.agenda_days) || 1));
        agendaDaysRow.connect('notify::value', () =>
            this._updateConfig(c => { c.agenda_days = Math.round(agendaDaysRow.value); })
        );
        feedsGroup.add(agendaDaysRow);

        generalPage.add(feedsGroup);

        const backupGroup = new Adw.PreferencesGroup({
            title: 'Config Backup & Reset',
            description: 'Export your settings or restore UI defaults (API keys & tokens are preserved)',
        });
        const exportRow = new Adw.ActionRow({
            title: 'Export Config JSON',
            subtitle: 'Save a backup copy of ~/.config/forest-mint/config.json',
            activatable: true,
        });
        exportRow.add_suffix(new Gtk.Image({ icon_name: 'document-save-symbolic', valign: Gtk.Align.CENTER }));
        exportRow.connect('activated', () => {
            try {
                const dialog = new Gtk.FileDialog({ initial_name: 'forest-mint-config.json' });
                dialog.save(window, null, (dlg, res) => {
                    try {
                        const file = dlg.save_finish(res);
                        if (file) {
                            const data = JSON.stringify(this._loadConfig(), null, 2);
                            file.replace_contents(data, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                        }
                    } catch (_e) { }
                });
            } catch (_e) { }
        });
        backupGroup.add(exportRow);

        const resetRow = new Adw.ActionRow({
            title: 'Reset UI Defaults',
            subtitle: 'Restore default theme, timers, widgets, and Moss look',
            activatable: true,
        });
        resetRow.add_suffix(new Gtk.Image({ icon_name: 'edit-undo-symbolic', valign: Gtk.Align.CENTER }));
        resetRow.connect('activated', () => {
            this._updateConfig(c => {
                c.theme = 'forest-mint';
                c.theme_colors = {};
                c.focus_min = 25;
                c.break_min = 5;
                c.focus_auto_break = false;
                c.focus_sound = true;
                c.moss_enabled = true;
                c.moss_keep_running_on_lock = false;
                c.moss = {
                    name: 'Moss',
                    skin: 'terracotta',
                    scale: 1.0,
                    roam_enabled: true,
                    sleep_timeout_sec: 25,
                    show_thought_bubbles: true,
                    show_fireflies: true,
                    show_on_lock_screen: false,
                    greeting_on_unlock: true,
                };
                c.widgets = {};
            });
            window.close();
        });
        backupGroup.add(resetRow);
        generalPage.add(backupGroup);

        window.add(generalPage);

        // 2. Moss Page
        const mossPage = new Adw.PreferencesPage({
            title: 'Moss',
            icon_name: 'face-smile-symbolic',
        });
        const mossGroup = new Adw.PreferencesGroup({title: 'Moss Companion'});

        const mossOn = (cfg.widgets && typeof cfg.widgets.moss === 'boolean')
            ? cfg.widgets.moss
            : (cfg.moss_enabled !== false);

        const mossEnabledRow = new Adw.SwitchRow({
            title: 'Enable Moss',
            subtitle: 'Show the interactive Moss desktop companion',
            active: mossOn,
        });
        const mossLockRow = new Adw.SwitchRow({
            title: 'Keep Running on Lock Screen',
            subtitle: 'Keep Moss animation timer running while screen is locked',
            active: cfg.moss_keep_running_on_lock === true,
        });
        mossEnabledRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss_enabled = mossEnabledRow.active;
                c.widgets = c.widgets || {};
                c.widgets.moss = mossEnabledRow.active;
            })
        );
        mossLockRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss_keep_running_on_lock = mossLockRow.active;
            })
        );
        mossGroup.add(mossEnabledRow);
        mossGroup.add(mossLockRow);

        const mc = (cfg.moss && typeof cfg.moss === 'object') ? cfg.moss : {};
        const mossNameRow = new Adw.EntryRow({
            title: 'Companion Name',
            text: mc.name || 'Moss',
        });
        mossNameRow.connect('changed', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.name = mossNameRow.text.trim() || 'Moss';
            })
        );
        mossGroup.add(mossNameRow);

        const skinKeys = Object.keys(MOSS_SKINS);
        const skinModel = new Gtk.StringList();
        for (const k of skinKeys) skinModel.append(MOSS_SKINS[k].label);
        const skinRow = new Adw.ComboRow({
            title: 'Moss Skin',
            model: skinModel,
            selected: Math.max(0, skinKeys.indexOf(mc.skin || 'terracotta')),
        });
        skinRow.connect('notify::selected', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.skin = skinKeys[skinRow.selected] || 'terracotta';
            })
        );
        mossGroup.add(skinRow);

        const scales = [0.8, 1.0, 1.2, 1.4];
        const scaleModel = new Gtk.StringList();
        for (const s of scales) scaleModel.append(`${s.toFixed(1)}x`);
        const curScaleIdx = Math.max(0, scales.indexOf(Number(mc.scale) || 1.0));
        const scaleRow = new Adw.ComboRow({
            title: 'Moss Size',
            model: scaleModel,
            selected: curScaleIdx,
        });
        scaleRow.connect('notify::selected', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.scale = scales[scaleRow.selected] || 1.0;
            })
        );
        mossGroup.add(scaleRow);

        const roamRow = new Adw.SwitchRow({
            title: 'Autonomous Roaming',
            subtitle: 'Let Moss wander around the desktop when idle',
            active: mc.roam_enabled !== false,
        });
        roamRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.roam_enabled = roamRow.active;
            })
        );
        mossGroup.add(roamRow);

        const bubblesRow = new Adw.SwitchRow({
            title: 'Thought Bubbles',
            subtitle: 'Show AI thought bubbles above Moss',
            active: mc.show_thought_bubbles !== false,
        });
        bubblesRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.show_thought_bubbles = bubblesRow.active;
            })
        );
        mossGroup.add(bubblesRow);

        const fireflyRow = new Adw.SwitchRow({
            title: 'Fireflies',
            subtitle: 'Show ambient firefly particles around Moss',
            active: mc.show_fireflies !== false,
        });
        fireflyRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.show_fireflies = fireflyRow.active;
            })
        );
        mossGroup.add(fireflyRow);

        const showLockRow = new Adw.SwitchRow({
            title: 'Show on Lock Screen',
            subtitle: 'Display Moss non-interactively on the lock screen (requires Keep Running on Lock Screen)',
            active: mc.show_on_lock_screen === true,
        });
        showLockRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.show_on_lock_screen = showLockRow.active;
            })
        );
        mossGroup.add(showLockRow);

        const greetRow = new Adw.SwitchRow({
            title: 'Greeting on Unlock',
            subtitle: 'Show a time-of-day greeting when unlocking your session',
            active: mc.greeting_on_unlock !== false,
        });
        greetRow.connect('notify::active', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.greeting_on_unlock = greetRow.active;
            })
        );
        mossGroup.add(greetRow);

        const sleepRow = new Adw.SpinRow({
            title: 'Sleep Timeout (seconds)',
            subtitle: 'Idle time before Moss falls asleep',
            adjustment: new Gtk.Adjustment({
                lower: 10,
                upper: 600,
                step_increment: 5,
                value: Number(mc.sleep_timeout_sec) || 25,
            }),
        });
        sleepRow.connect('notify::value', () =>
            this._updateConfig(c => {
                c.moss = c.moss || {};
                c.moss.sleep_timeout_sec = Math.round(sleepRow.value);
            })
        );
        mossGroup.add(sleepRow);

        mossPage.add(mossGroup);
        window.add(mossPage);

        // 3. Widgets Page
        const widgetsPage = new Adw.PreferencesPage({
            title: 'Widgets',
            icon_name: 'view-grid-symbolic',
        });
        const widgetsGroup = new Adw.PreferencesGroup({
            title: 'Desktop & Rail Widgets',
            description: 'Changes apply live to your desktop',
        });

        const presetKeys = Object.keys(LAYOUT_PRESETS);
        const presetModel = new Gtk.StringList();
        presetModel.append('Custom');
        for (const k of presetKeys) presetModel.append(LAYOUT_PRESETS[k].label);
        const presetRow = new Adw.ComboRow({
            title: 'Apply Layout Preset',
            model: presetModel,
            selected: 0,
        });
        const widgetRows = {};
        presetRow.connect('notify::selected', () => {
            if (presetRow.selected === 0) return;
            const p = LAYOUT_PRESETS[presetKeys[presetRow.selected - 1]];
            if (!p) return;
            this._updateConfig(c => {
                c.widgets = c.widgets || {};
                for (const [k] of WIDGET_DEFS) {
                    const on = p.widgets.includes(k);
                    c.widgets[k] = on;
                    if (widgetRows[k]) widgetRows[k].active = on;
                }
                c.moss_enabled = c.widgets.moss !== false;
                mossEnabledRow.active = c.moss_enabled;
            });
        });
        widgetsGroup.add(presetRow);

        const wCfg = cfg.widgets || {};
        for (const [key, title, subtitle] of WIDGET_DEFS) {
            const active = key === 'moss' ? mossOn : (wCfg[key] !== false);
            const row = new Adw.SwitchRow({title, subtitle, active});
            widgetRows[key] = row;
            row.connect('notify::active', () =>
                this._updateConfig(c => {
                    c.widgets = c.widgets || {};
                    c.widgets[key] = row.active;
                    if (key === 'moss') {
                        c.moss_enabled = row.active;
                        mossEnabledRow.active = row.active;
                    }
                })
            );
            widgetsGroup.add(row);
        }
        widgetsPage.add(widgetsGroup);
        window.add(widgetsPage);

        // 4. Integrations Page (AI & Smart Home)
        const intPage = new Adw.PreferencesPage({
            title: 'Integrations',
            icon_name: 'network-server-symbolic',
        });

        const aiGroup = new Adw.PreferencesGroup({
            title: 'AI Assistant (FreeLLM)',
            description: 'Configure your local or remote FreeLLM endpoint',
        });
        for (const [key, title, defVal] of [
            ['freellm_url', 'FreeLLM Base URL', 'http://127.0.0.1:3001'],
            ['freellm_model', 'Model', 'auto'],
            ['freellm_voice', 'TTS Voice', 'alloy'],
        ]) {
            const row = new Adw.EntryRow({ title, text: cfg[key] || defVal });
            row.connect('changed', () => this._updateConfig(c => { c[key] = row.text.trim(); }));
            aiGroup.add(row);
        }
        const aiKeyRow = new Adw.PasswordEntryRow({
            title: 'FreeLLM API Key',
            text: cfg.freellm_api_key || '',
        });
        aiKeyRow.connect('changed', () => this._updateConfig(c => { c.freellm_api_key = aiKeyRow.text.trim(); }));
        aiGroup.add(aiKeyRow);
        intPage.add(aiGroup);

        const shGroup = new Adw.PreferencesGroup({
            title: 'Smart Home & Audio',
            description: 'Home Assistant, Matter Hub, Bluetooth speaker, and router gateway',
        });
        for (const [key, title, defVal] of [
            ['ha_url', 'Home Assistant URL', 'http://127.0.0.1:8123'],
            ['matter_hub_url', 'Matter Hub URL', 'http://127.0.0.1:8482'],
            ['bt_speaker_mac', 'Bluetooth Speaker MAC', ''],
            ['bt_speaker_name', 'Bluetooth Speaker Name', ''],
            ['router_ip', 'Router Gateway IP (optional)', ''],
        ]) {
            const row = new Adw.EntryRow({ title, text: cfg[key] || defVal });
            row.connect('changed', () => this._updateConfig(c => { c[key] = row.text.trim(); }));
            shGroup.add(row);
        }
        const haTokenRow = new Adw.PasswordEntryRow({
            title: 'Home Assistant Token',
            text: cfg.ha_token || '',
        });
        haTokenRow.connect('changed', () => this._updateConfig(c => { c.ha_token = haTokenRow.text.trim(); }));
        shGroup.add(haTokenRow);
        intPage.add(shGroup);

        window.add(intPage);
    }
}
