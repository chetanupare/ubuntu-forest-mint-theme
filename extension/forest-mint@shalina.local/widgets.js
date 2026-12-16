import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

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

export class WidgetsMixin {
    _buildCenterClock(monitor, railW, scale) {
        const w = Math.round(720 * scale);
        const box = new St.BoxLayout({
            vertical: true,
            reactive: false,
            width: w,
            x: railW + Math.round((monitor.width - railW - w) / 2),
            y: Math.round(112 * scale),
        });
        this._dateLabel = new St.Label({ text: '', style_class: 'fm-date-label', x_align: Clutter.ActorAlign.CENTER });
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
        this._registerDraggablePanel('clock', box, false);
    }

    _updateClock() {
        if (this._disabled || !this._clockLabel || !this._dateLabel) return;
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

        if (this._railDateLbl)
            this._railDateLbl.set_text(`${String(dayNum).padStart(2, '0')}\n${MONTHS_SHORT_EN[now.get_month() - 1]}`);
        if (this._railTimeLbl)
            this._railTimeLbl.set_text(`${hh}\n${mm}`);
    }

    _buildUpperLeft(x, y, width) {
        const col = new St.BoxLayout({ vertical: true, x, y, width, style_class: 'fm-col-gap-lg', reactive: false });

        // Weather
        const wSec = this._makeSection('WEATHER', width, 'view-refresh-symbolic', () =>
            this._runHelper('weather', d => this._renderWeather(d), ['--force'])
        );
        const wRow = new St.BoxLayout({ style_class: 'fm-row-gap-md' });
        this._wTemp = new St.Label({ text: '--°', style_class: 'fm-weather-temp' });
        const wInfo = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true });
        this._wDesc = new St.Label({ text: 'Loading...', style_class: 'fm-weather-desc' });
        const wDescBtn = new St.Button({
            reactive: true,
            x_align: Clutter.ActorAlign.START,
            child: this._wDesc,
        });
        wDescBtn.connect('clicked', () => {
            const list = Array.isArray(this._cfg?.weather_cities)
                ? this._cfg.weather_cities.map(c => String(c || '').trim()).filter(Boolean)
                : [];
            if (list.length < 2) return;
            const cur = (this._cfg?.city || '').trim();
            const idx = list.findIndex(c => c.toLowerCase() === cur.toLowerCase());
            const nextCity = list[(idx + 1) % list.length];
            const cfg = this._loadConfig();
            cfg.city = nextCity;
            this._saveConfig(cfg);
            this._runHelper('weather', d => this._renderWeather(d), ['--force']);
        });
        this._wSub = new St.Label({ text: '', style_class: 'fm-weather-sub' });
        wInfo.add_child(wDescBtn);
        wInfo.add_child(this._wSub);
        const iconFile = Gio.File.new_for_path(
            GLib.build_filenamev([this.path, 'assets', 'weather-clear-day.svg'])
        );
        this._wIcon = new St.Icon({ gicon: new Gio.FileIcon({ file: iconFile }), icon_size: 46 });
        wRow.add_child(this._wTemp);
        wRow.add_child(wInfo);
        wRow.add_child(this._wIcon);
        wSec.add_child(wRow);

        this._wForecastBox = new St.BoxLayout({ style_class: 'fm-row-gap-md' });
        wSec.add_child(this._wForecastBox);
        this._widgetOn('weather', wSec);
        col.add_child(wSec);

        // Checklist (input hidden until + is clicked; Escape closes)
        const tSec = this._makeSection('TO DO', width, 'list-add-symbolic', () => {
            this._todoEntry.visible = !this._todoEntry.visible;
            if (this._todoEntry.visible) this._todoEntry.grab_key_focus();
        });
        const tClearBtn = this._makeIconBtn('edit-clear-all-symbolic', 'fm-sec-action', () =>
            this._runHelper('todos', d => this._renderTodos(d), ['--action', 'clear_done'])
        );
        const tHdr = tSec.get_first_child();
        this._todoHdrLbl = tHdr ? tHdr.get_first_child() : null;
        if (tHdr && tHdr.add_child) tHdr.add_child(tClearBtn);
        this._todoListBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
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
        this._registerDraggablePanel('upper_left', col, false);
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
            this._wIcon.gicon = new Gio.FileIcon({ file: f });
        }
        this._wTemp.set_text(`${d.temp}°`);
        this._wDesc.set_text(`${d.city} • ${d.desc}`);
        const windPart = (d.wind !== undefined && d.wind !== null) ? ` • Wind ${d.wind} ${d.wind_unit || 'km/h'}` : '';
        this._wSub.set_text(`Feels like ${d.apparent}° • Humidity ${d.humidity}%${windPart}`);
        this._mossWeather = { temp: Number(d.temp), desc: String(d.desc || '').toLowerCase() };
        this._wForecastBox.destroy_all_children();
        for (const f of d.forecast || []) {
            const fb = new St.BoxLayout({ vertical: true, style_class: 'fm-forecast-col' });
            const dayLbl = new St.Label({ text: f.day, style_class: 'fm-forecast-day', x_align: Clutter.ActorAlign.CENTER });
            dayLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const tmpText = (f.min !== undefined && f.min !== null) ? `${f.temp}°/${f.min}°` : `${f.temp}°`;
            const tmpLbl = new St.Label({ text: tmpText, style_class: 'fm-forecast-temp', x_align: Clutter.ActorAlign.CENTER });
            fb.add_child(dayLbl);
            fb.add_child(tmpLbl);
            this._wForecastBox.add_child(fb);
        }
    }

    _renderTodos(todos) {
        this._todoListBox.destroy_all_children();
        const list = todos || [];
        if (this._todoHdrLbl) {
            const doneCount = list.filter(t => t.done).length;
            this._todoHdrLbl.set_text(list.length ? `TO DO • ${doneCount}/${list.length}` : 'TO DO');
        }
        for (const item of list) {
            const row = new St.BoxLayout({ style_class: 'fm-todo-row', reactive: true, track_hover: true });
            const chk = new St.Button({
                style_class: item.done ? 'fm-todo-check fm-todo-check-done' : 'fm-todo-check',
                y_align: Clutter.ActorAlign.CENTER,
                can_focus: true,
                child: item.done ? new St.Icon({ icon_name: 'object-select-symbolic', icon_size: 11 }) : null,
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
            const pinBtn = new St.Button({
                style_class: 'fm-todo-del',
                opacity: item.pinned ? 220 : 0,
                can_focus: true,
                child: new St.Icon({ icon_name: item.pinned ? 'starred-symbolic' : 'non-starred-symbolic', icon_size: 12 }),
            });
            pinBtn.connect('clicked', () =>
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'pin', '--arg', item.id])
            );
            const del = new St.Button({
                style_class: 'fm-todo-del',
                opacity: 0,
                can_focus: true,
                child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }),
            });
            del.connect('clicked', () =>
                this._runHelper('todos', d => this._renderTodos(d), ['--action', 'delete', '--arg', item.id])
            );
            row.connect('notify::hover', () => {
                del.opacity = row.hover ? 255 : 0;
                pinBtn.opacity = (row.hover || item.pinned) ? 230 : 0;
            });
            del.connect('key-focus-in', () => { del.opacity = 255; });
            del.connect('key-focus-out', () => { if (!row.hover) del.opacity = 0; });
            row.add_child(chk);
            row.add_child(lbl);
            row.add_child(pinBtn);
            row.add_child(del);
            this._todoListBox.add_child(row);
        }
    }

    _buildLowerLeft(x, screenH, scale) {
        const width = Math.round(330 * scale);
        const minLowerY = Math.round(screenH * 0.48);
        const box = new St.BoxLayout({
            vertical: true,
            x,
            y: Math.max(minLowerY, screenH - Math.round(310 * scale)),
            width,
            style_class: 'fm-col-gap-sm',
            reactive: false,
        });

        this._lyricBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm', visible: false });
        this._lyricSub = new St.Label({ text: 'Synced lyrics', style_class: 'fm-lyric-sub' });
        this._lyricMain = new St.Label({ text: '', style_class: 'fm-lyric-main' });
        this._lyricMain.clutter_text.line_wrap = true;
        this._lyricTrans = new St.Label({ text: '', style_class: 'fm-lyric-trans' });
        this._lyricBox.add_child(this._lyricSub);
        this._lyricBox.add_child(this._lyricMain);
        this._lyricBox.add_child(this._lyricTrans);
        box.add_child(this._lyricBox);
        this._widgetOn('lyrics', this._lyricBox);

        const npSec = this._makeSection('NOW PLAYING', width);
        const npRow = new St.BoxLayout({ style_class: 'fm-row-gap-md', y_align: Clutter.ActorAlign.CENTER });
        this._albumArt = new St.Icon({ icon_size: 46, style_class: 'fm-album-art', visible: false });
        npRow.add_child(this._albumArt);

        const infoCol = new St.BoxLayout({ vertical: true, x_expand: true, style_class: 'fm-col-gap-sm' });
        this._trackTitle = new St.Label({ text: 'Player idle', style_class: 'fm-track-title' });
        this._trackTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._trackArtist = new St.Label({ text: 'Open AI mic & say "play <song>"', style_class: 'fm-track-artist' });
        this._trackArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const ctrlRow = new St.BoxLayout({ style_class: 'fm-row-gap-sm', reactive: true, y_align: Clutter.ActorAlign.CENTER });
        this._timePos = new St.Label({ text: '0:00', style_class: 'fm-weather-sub' });
        const prevBtn = this._makeIconBtn('media-skip-backward-symbolic', 'fm-media-btn', () =>
            this._runHelper('mpris-action', () => { }, ['--action', 'Previous'])
        );
        this._playIcon = new St.Icon({ icon_name: 'media-playback-start-symbolic', icon_size: 14 });
        const playBtn = new St.Button({ style_class: 'fm-media-btn', reactive: true, child: this._playIcon });
        playBtn.connect('clicked', () => {
            if (!this._isPlaying && this._lastTrackQuery)
                this._runHelper('mpris-action', () => { }, ['--action', 'PlayLast', '--arg', this._lastTrackQuery]);
            else
                this._runHelper('mpris-action', () => { }, ['--action', 'PlayPause']);
        });
        const nextBtn = this._makeIconBtn('media-skip-forward-symbolic', 'fm-media-btn', () =>
            this._runHelper('mpris-action', () => { }, ['--action', 'Next'])
        );
        this._timeLen = new St.Label({ text: '0:00', style_class: 'fm-weather-sub' });
        this._liveBadge = new St.Label({ text: 'LIVE', style_class: 'fm-live-badge', visible: false });

        ctrlRow.add_child(this._timePos);
        ctrlRow.add_child(prevBtn);
        ctrlRow.add_child(playBtn);
        ctrlRow.add_child(nextBtn);
        ctrlRow.add_child(this._timeLen);
        ctrlRow.add_child(this._liveBadge);
        this._eqBars = [];
        const eqBox = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.END, height: 14 });
        for (let i = 0; i < 5; i++) {
            const bar = new St.Widget({ style_class: 'fm-meter-fill', width: 3, height: 3 });
            this._eqBars.push(bar);
            eqBox.add_child(bar);
        }
        ctrlRow.add_child(eqBox);

        const trackW = Math.round(240 * scale);
        this._mediaBarTrack = new St.Widget({ style_class: 'fm-meter-track', width: trackW, reactive: true });
        this._mediaBarFill = new St.Widget({ style_class: 'fm-meter-fill', width: 0 });
        this._mediaBarTrack.add_child(this._mediaBarFill);
        this._mediaBarTrack.connect('button-press-event', (_a, ev) => {
            if (!this._isPlaying || !(this._mediaLen > 0)) return Clutter.EVENT_PROPAGATE;
            const [sx] = ev.get_coords();
            const [tx] = this._mediaBarTrack.get_transformed_position();
            const pct = Math.max(0, Math.min(1, (sx - tx) / trackW));
            const targetSec = Math.round(pct * this._mediaLen);
            this._mediaBarFill.width = Math.round(trackW * pct);
            this._runHelper('mpris-action', () => { }, ['--action', 'SeekTo', '--arg', String(targetSec)]);
            return Clutter.EVENT_STOP;
        });

        infoCol.add_child(this._trackTitle);
        infoCol.add_child(this._trackArtist);
        infoCol.add_child(ctrlRow);
        infoCol.add_child(this._mediaBarTrack);

        npRow.add_child(infoCol);
        npSec.add_child(npRow);
        box.add_child(npSec);
        this._widgetOn('music', npSec);

        // Focus / Pomodoro Timer widget
        const focusMin = Math.max(1, Number(this._cfg?.focus_min) || 25);
        this._focusSecs = focusMin * 60;
        this._focusMode = 'focus';
        this._focusRunning = false;
        this._focusCountToday = 0;
        this._focusCountDate = new Date().toDateString();
        const fSec = this._makeSection('FOCUS TIMER', width, 'view-refresh-symbolic', () => this._resetFocusTimer());
        const fRow = new St.BoxLayout({ style_class: 'fm-row-gap-md', y_align: Clutter.ActorAlign.CENTER });
        this._focusLbl = new St.Label({ text: this._fmtTime(this._focusSecs), style_class: 'fm-agenda-time', x_expand: true });
        this._focusCountLbl = new St.Label({ text: '', style_class: 'fm-muted-note', visible: false, y_align: Clutter.ActorAlign.CENTER });
        this._focusModeBtn = new St.Button({
            label: 'Focus',
            style_class: 'fm-media-btn',
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusModeBtn.connect('clicked', () => {
            this._focusMode = this._focusMode === 'focus' ? 'break' : 'focus';
            this._focusModeBtn.label = this._focusMode === 'focus' ? 'Focus' : 'Break';
            this._resetFocusTimer();
        });
        this._focusPlayIcon = new St.Icon({ icon_name: 'media-playback-start-symbolic', icon_size: 14 });
        const fPlayBtn = new St.Button({ style_class: 'fm-media-btn', reactive: true, child: this._focusPlayIcon });
        fPlayBtn.connect('clicked', () => this._toggleFocusTimer());
        fRow.add_child(this._focusLbl);
        fRow.add_child(this._focusCountLbl);
        fRow.add_child(this._focusModeBtn);
        fRow.add_child(fPlayBtn);
        fSec.add_child(fRow);
        this._widgetOn('focus', fSec);
        box.add_child(fSec);

        this._desktopLayer.add_child(box);
        this._registerDraggablePanel('lower_left', box, false);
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
            if (this._railMediaIcon) this._railMediaIcon.icon_name = 'media-playback-start-symbolic';
            this._lyricBox.visible = false;
            this._liveBadge.visible = false;
            const lt = d?.last_track;
            const artPath = lt?.art_path || '';
            if (this._albumArt) {
                if (artPath && GLib.file_test(artPath, GLib.FileTest.EXISTS)) {
                    this._albumArt.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(artPath) });
                    this._albumArt.visible = true;
                } else {
                    this._albumArt.visible = false;
                }
            }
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
        if (this._eqBars) {
            const t = Date.now() / 180;
            for (let i = 0; i < this._eqBars.length; i++) {
                this._eqBars[i].height = this._isPlaying
                    ? Math.round(4 + Math.abs(Math.sin(t + i * 1.15)) * 10)
                    : 3;
            }
        }
        this._mossTrackTitle = d.title || '';
        if (this._isPlaying && d.title && prevTrack && prevTrack !== d.title && this._moss)
            this._mossFeel('cheer', true);
        this._playIcon.icon_name = this._isPlaying
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        if (this._railMediaIcon)
            this._railMediaIcon.icon_name = this._playIcon.icon_name;
        this._trackTitle.set_text(d.title);
        this._trackArtist.set_text(d.artist || '');
        if (this._albumArt) {
            if (d.art_path && GLib.file_test(d.art_path, GLib.FileTest.EXISTS)) {
                this._albumArt.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(d.art_path) });
                this._albumArt.visible = true;
            } else {
                this._albumArt.visible = false;
            }
        }
        if (d.lyric && this._isWidgetEnabled('lyrics')) {
            this._lyricBox.visible = true;
            this._lyricMain.set_text(d.lyric);
            this._lyricTrans.set_text(d.lyric_next || '');
        } else {
            this._lyricBox.visible = false;
        }
        this._timePos.set_text(this._fmtTime(d.pos));
        this._mediaLen = d.len || 0;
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
        const col = new St.BoxLayout({ vertical: true, x, y, width, style_class: 'fm-col-gap-lg', reactive: false });

        // Notifications section (hidden when empty to keep layout quiet)
        this._notifSection = this._makeSection('NOTIFICATIONS', width, 'edit-clear-all-symbolic', () => {
            this._notifs = [];
            this._saveNotifs();
            this._renderNotifications();
        });
        try {
            this._dndSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
            const dndIcon = new St.Icon({
                icon_name: this._dndSettings.get_boolean('show-banners') ? 'notifications-symbolic' : 'notifications-disabled-symbolic',
                icon_size: 13,
            });
            const dndBtn = new St.Button({ style_class: 'fm-sec-action', reactive: true, child: dndIcon });
            dndBtn.connect('clicked', () => {
                const cur = this._dndSettings.get_boolean('show-banners');
                this._dndSettings.set_boolean('show-banners', !cur);
                dndIcon.icon_name = !cur ? 'notifications-symbolic' : 'notifications-disabled-symbolic';
                this._showToast(!cur ? 'Notifications enabled' : 'Do Not Disturb enabled');
            });
            const hdr = this._notifSection.get_first_child();
            if (hdr && hdr.add_child) hdr.add_child(dndBtn);
        } catch (_e) { }
        this._loadNotifs();
        this._notifListBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        this._notifSection.add_child(this._notifListBox);
        col.add_child(this._notifSection);
        this._widgetOn('notifications', this._notifSection);
        this._renderNotifications();

        // Agenda (input hidden until + is clicked)
        const aSec = this._makeSection('AGENDA', width, 'list-add-symbolic', () => {
            this._agendaEntry.visible = !this._agendaEntry.visible;
            if (this._agendaEntry.visible) this._agendaEntry.grab_key_focus();
        });
        this._agendaBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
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
        for (const [key, label] of [['cpu', 'CPU'], ['mem', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk'], ['net', 'Network'], ['battery', 'Battery']]) {
            const row = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER, visible: key !== 'gpu' });
            const lbl = new St.Label({ text: label, style_class: 'fm-sys-label' });
            const track = new St.Widget({ style_class: 'fm-meter-track', width: 185, y_align: Clutter.ActorAlign.CENTER });
            const fill = new St.Widget({ style_class: 'fm-meter-fill', width: 0 });
            track.add_child(fill);
            const val = new St.Label({ text: '0 %', style_class: 'fm-sys-val' });
            val.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            row.add_child(lbl);
            row.add_child(track);
            row.add_child(val);
            sSec.add_child(row);
            this._sysMeters[key] = { row, fill, val };
            if (key === 'net') {
                this._netSubLbl = new St.Label({ text: '↓ 0.0 MB/s  ↑ 0.0 MB/s', style_class: 'fm-net-sub' });
                sSec.add_child(this._netSubLbl);
            }
        }
        this._sysTempLbl = new St.Label({ text: '', style_class: 'fm-muted-note', visible: false, x_align: Clutter.ActorAlign.START });
        sSec.add_child(this._sysTempLbl);
        col.add_child(sSec);
        this._widgetOn('system', sSec);

        this._desktopLayer.add_child(col);
        this._registerDraggablePanel('upper_right', col, false);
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
        if (this._notifs.length > 5)
            this._notifs.length = 5;
        this._saveNotifs();
        this._renderNotifications();
    }

    _notifsCachePath() {
        return GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'forest-mint', 'notifications.json']);
    }

    _loadNotifs() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._notifsCachePath());
            if (ok) {
                const arr = JSON.parse(new TextDecoder().decode(bytes));
                if (Array.isArray(arr)) this._notifs = arr.slice(0, 5);
            }
        } catch (_e) { }
    }

    _saveNotifs() {
        try {
            const p = this._notifsCachePath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(p), 0o755);
            GLib.file_set_contents(p, JSON.stringify((this._notifs || []).slice(0, 5)));
        } catch (_e) { }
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
            const card = new St.BoxLayout({ style_class: 'fm-live-notif', reactive: true });
            card.add_child(new St.Icon({ icon_name: 'notifications-symbolic', icon_size: 16 }));
            const txtCol = new St.BoxLayout({ vertical: true, x_expand: true });
            txtCol.add_child(new St.Label({ text: `${n.app} • ${n.time}`, style_class: 'fm-notif-app' }));
            txtCol.add_child(new St.Label({ text: n.title, style_class: 'fm-track-title' }));
            if (n.body)
                txtCol.add_child(new St.Label({ text: n.body, style_class: 'fm-weather-sub' }));
            const closeBtn = new St.Button({
                style_class: 'fm-todo-del',
                child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }),
            });
            closeBtn.connect('clicked', () => {
                this._notifs = this._notifs.filter(x => x.id !== n.id);
                this._saveNotifs();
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
            this._agendaBox.add_child(new St.Label({ text: 'No upcoming events', style_class: 'fm-muted-note' }));
            return;
        }
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        let nextBadgeAssigned = false;
        for (const ev of d.events) {
            const r = new St.BoxLayout({ style_class: 'fm-todo-row', reactive: true, track_hover: true });
            r.add_child(new St.Label({
                text: ev.time,
                style_class: ev.past ? 'fm-agenda-time fm-agenda-past' : 'fm-agenda-time',
            }));
            r.add_child(new St.Label({
                text: ev.summary,
                style_class: ev.past ? 'fm-agenda-title fm-agenda-past' : 'fm-agenda-title',
                x_expand: true,
            }));
            if (!ev.past && !nextBadgeAssigned && typeof ev.time === 'string') {
                const m = ev.time.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
                if (m) {
                    let hh = parseInt(m[1], 10);
                    const mm = parseInt(m[2], 10);
                    const ampm = (m[3] || '').toUpperCase();
                    if (ampm === 'PM' && hh < 12) hh += 12;
                    if (ampm === 'AM' && hh === 12) hh = 0;
                    const diff = (hh * 60 + mm) - nowMin;
                    if (diff >= -15) {
                        let badge = 'now';
                        if (diff > 0) {
                            const h = Math.floor(diff / 60);
                            const rem = diff % 60;
                            badge = h > 0 ? (rem > 0 ? `in ${h}h ${rem}m` : `in ${h}h`) : `in ${rem}m`;
                        }
                        r.add_child(new St.Label({ text: badge, style_class: 'fm-agenda-time' }));
                        nextBadgeAssigned = true;
                    }
                }
            }
            if (ev.id) {
                const del = new St.Button({
                    style_class: 'fm-todo-del',
                    opacity: 0,
                    can_focus: true,
                    child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }),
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
            this._sysMeters[k].fill.width = Math.round(185 * (pct / 100));
            this._sysMeters[k].val.set_text(`${pct}%`);
        }
        if (this._sysMeters.gpu) {
            if (typeof d.gpu === 'number') {
                const gpct = Math.max(0, Math.min(100, d.gpu));
                this._sysMeters.gpu.row.visible = true;
                this._sysMeters.gpu.fill.width = Math.round(185 * (gpct / 100));
                this._sysMeters.gpu.val.set_text(`${gpct}%`);
            } else {
                this._sysMeters.gpu.row.visible = false;
            }
        }
        this._netSubLbl.set_text(`↓ ${d.rx_mbs} MB/s   ↑ ${d.tx_mbs} MB/s`);
        if (this._sysTempLbl) {
            const parts = [];
            if (typeof d.temp_c === 'number') parts.push(`Temp ${d.temp_c}°C`);
            if (d.uptime) parts.push(`Up ${d.uptime}`);
            if (parts.length) {
                this._sysTempLbl.set_text(parts.join(' • '));
                this._sysTempLbl.visible = true;
            } else {
                this._sysTempLbl.visible = false;
            }
        }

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
            this._sysMeters.battery.fill.width = hasBat ? Math.round(185 * (batPct / 100)) : 0;
            this._sysMeters.battery.val.set_text(hasBat ? (chg ? `${batPct}%⚡` : `${batPct}%`) : 'AC');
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
                        if (this._disabled || !this._batCharging || !this._railBatIcon || !this._leftRail) {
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
        const minLowerY = Math.round(screenH * 0.45);
        const col = new St.BoxLayout({
            vertical: true,
            x,
            y: Math.max(minLowerY, screenH - Math.round(455 * scale)),
            width,
            style_class: 'fm-col-gap-lg',
            reactive: false,
        });

        const notesSec = this._makeSection('QUICK NOTES', width);
        this._notesListBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        notesSec.add_child(this._notesListBox);
        this._noteEntry = new St.Entry({
            hint_text: '+ Add a note...',
            style_class: 'fm-todo-entry',
            can_focus: true,
        });
        this._noteEntry.clutter_text.connect('activate', () => {
            const txt = this._noteEntry.get_text().trim();
            if (!txt) return;
            this._noteEntry.set_text('');
            this._runHelper('notes', d => this._renderNotes(d), ['--action', 'add', '--arg', txt]);
        });
        notesSec.add_child(this._noteEntry);
        this._widgetOn('notes', notesSec);
        col.add_child(notesSec);

        const gSec = this._makeSection('GITHUB • CONTRIBUTIONS', width, 'emblem-symbolic-link-symbolic', () => {
            if (this._cfg.github_username)
                GLib.spawn_command_line_async(`xdg-open https://github.com/${this._cfg.github_username}`);
        });
        this._ghBody = new St.BoxLayout({ style_class: 'fm-row-gap-lg' });
        gSec.add_child(this._ghBody);
        col.add_child(gSec);
        this._widgetOn('github', gSec);

        const nSec = this._makeSection('TECH NEWS • DEVELOPMENT', width, 'view-refresh-symbolic', () =>
            this._runHelper('rss', d => this._renderRss(d))
        );
        this._rssBody = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        nSec.add_child(this._rssBody);
        col.add_child(nSec);
        this._widgetOn('rss', nSec);

        this._desktopLayer.add_child(col);
        this._registerDraggablePanel('lower_right', col, false);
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
        const dayCol = new St.BoxLayout({ vertical: true, style_class: 'fm-gh-grid' });
        for (const dLbl of ['Mon.', 'Tue.', 'Wed.', 'Thu.', 'Fri.', 'Sat.', 'Sun.'])
            dayCol.add_child(new St.Label({ text: dLbl, style_class: 'fm-gh-day' }));

        const grid = new St.BoxLayout({ style_class: 'fm-gh-grid' });
        grid.add_child(dayCol);
        const cells = d.cells || [];
        const cols = Math.ceil(cells.length / 7);
        for (let c = 0; c < cols; c++) {
            const colBox = new St.BoxLayout({ vertical: true, style_class: 'fm-gh-grid' });
            for (let r = 0; r < 7; r++) {
                const lvl = cells[c * 7 + r] ?? 0;
                colBox.add_child(new St.Widget({ style_class: `fm-gh-cell fm-gh-${lvl}` }));
            }
            grid.add_child(colBox);
        }

        const stats = new St.BoxLayout({ vertical: true, x_expand: true });
        const numLbl = new St.Label({ text: String(d.total), style_class: 'fm-gh-big' });
        numLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const subLbl = new St.Label({ text: 'contributions this year', style_class: 'fm-gh-sub' });
        subLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        stats.add_child(numLbl);
        stats.add_child(subLbl);
        if (d.streak)
            stats.add_child(new St.Label({ text: `Best streak: ${d.streak} days`, style_class: 'fm-gh-stat' }));
        if (d.repos !== null && d.repos !== undefined)
            stats.add_child(new St.Label({ text: `${d.repos} public repos`, style_class: 'fm-gh-stat' }));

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
            const r = new St.BoxLayout({ style_class: 'fm-row-gap-sm', y_align: Clutter.ActorAlign.CENTER });
            r.add_child(new St.Label({ text: it.time, style_class: 'fm-news-time' }));
            const tLbl = new St.Label({ text: it.title, style_class: 'fm-news-title', x_expand: true });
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

    _toggleFocusTimer() {
        if (this._focusRunning) {
            this._focusRunning = false;
            if (this._focusTimer) {
                GLib.Source.remove(this._focusTimer);
                this._focusTimer = null;
            }
            if (this._focusPlayIcon) this._focusPlayIcon.icon_name = 'media-playback-start-symbolic';
            return;
        }
        this._focusRunning = true;
        if (this._focusPlayIcon) this._focusPlayIcon.icon_name = 'media-playback-pause-symbolic';
        this._focusTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!this._focusRunning) return GLib.SOURCE_REMOVE;
            this._focusSecs = Math.max(0, (this._focusSecs || 0) - 1);
            if (this._focusLbl) this._focusLbl.set_text(this._fmtTime(this._focusSecs));
            if (this._focusSecs === 0) {
                this._focusRunning = false;
                this._focusTimer = null;
                if (this._focusPlayIcon) this._focusPlayIcon.icon_name = 'media-playback-start-symbolic';
                if (this._cfg?.focus_sound !== false) {
                    try { GLib.spawn_command_line_async('canberra-gtk-play -i complete -d "Forest Mint Focus"'); } catch (_e) { }
                }
                const wasFocus = this._focusMode === 'focus';
                if (wasFocus) {
                    const todayStr = new Date().toDateString();
                    if (this._focusCountDate !== todayStr) {
                        this._focusCountDate = todayStr;
                        this._focusCountToday = 0;
                    }
                    this._focusCountToday = (this._focusCountToday || 0) + 1;
                    if (this._focusCountLbl) {
                        this._focusCountLbl.set_text(`×${this._focusCountToday}`);
                        this._focusCountLbl.visible = true;
                    }
                }
                this._showToast(wasFocus ? 'Focus session complete!' : 'Break complete!');
                if (this._moss) {
                    this._moss.confetti_until = (GLib.get_monotonic_time() / 1000000.0) + 2.0;
                    this._mossFeel('cheer', true);
                }
                if (wasFocus && this._cfg?.focus_auto_break === true) {
                    this._focusMode = 'break';
                    if (this._focusModeBtn) this._focusModeBtn.label = 'Break';
                    const breakMin = Math.max(1, Number(this._cfg?.break_min) || 5);
                    this._focusSecs = breakMin * 60;
                    if (this._focusLbl) this._focusLbl.set_text(this._fmtTime(this._focusSecs));
                    this._toggleFocusTimer();
                }
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _resetFocusTimer() {
        this._focusRunning = false;
        if (this._focusTimer) {
            GLib.Source.remove(this._focusTimer);
            this._focusTimer = null;
        }
        const focusMin = Math.max(1, Number(this._cfg?.focus_min) || 25);
        const breakMin = Math.max(1, Number(this._cfg?.break_min) || 5);
        this._focusSecs = (this._focusMode === 'break' ? breakMin : focusMin) * 60;
        if (this._focusLbl) this._focusLbl.set_text(this._fmtTime(this._focusSecs));
        if (this._focusPlayIcon) this._focusPlayIcon.icon_name = 'media-playback-start-symbolic';
    }

    _renderNotes(items) {
        if (!this._notesListBox) return;
        this._notesListBox.destroy_all_children();
        const list = (items || []).slice(0, 4);
        if (!list.length) {
            this._notesListBox.add_child(new St.Label({ text: 'No notes yet', style_class: 'fm-muted-note' }));
            return;
        }
        for (const it of list) {
            const row = new St.BoxLayout({ style_class: 'fm-todo-row', reactive: true, track_hover: true });
            const lbl = new St.Label({ text: it.text || '', style_class: 'fm-todo-text', x_expand: true });
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const del = this._makeIconBtn('window-close-symbolic', 'fm-todo-del', () =>
                this._runHelper('notes', d => this._renderNotes(d), ['--action', 'delete', '--arg', String(it.id)])
            );
            row.add_child(lbl);
            row.add_child(del);
            this._notesListBox.add_child(row);
        }
    }
}
