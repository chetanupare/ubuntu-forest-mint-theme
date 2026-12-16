import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

export class PanelsMixin {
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
            x: this._railMenuX(monitor, railW, 360),
            y: monitor.y + monitor.height - 460,
        });
        const hdr = new St.BoxLayout({ style_class: 'fm-sec-row', reactive: true });
        hdr.add_child(new St.Label({ text: 'SMART HOME HUB', style_class: 'fm-sec-header', x_expand: true }));
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () =>
            this._runHelper('smarthome', d => this._renderSmartHome(d))
        ));
        hdr.add_child(this._makeIconBtn('emblem-symbolic-link-symbolic', 'fm-sec-action', () =>
            GLib.spawn_command_line_async('xdg-open http://localhost:8123')
        ));
        this._shMenu.add_child(hdr);

        this._shStatus = new St.Label({ text: 'Checking Smart Home...', style_class: 'fm-weather-sub' });
        this._shList = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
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
                this._runHelper('smarthome', () => { }, ['--action', 'alexa_tts', '--arg', msg]);
            }
        });
        this._shMenu.add_child(this._shStatus);
        this._shMenu.add_child(this._shList);
        this._shMenu.add_child(this._shAlexaEntry);
        this._attachEscapeClose(this._shMenu);
        this._hideAllMenus(this._shMenu);
        Main.layoutManager.addChrome(this._shMenu, { trackFullscreen: true });
        this._runHelper('smarthome', d => this._renderSmartHome(d));
    }

    _makeShCard(title, sub, isOn, buttons) {
        const card = new St.BoxLayout({ vertical: true, style_class: 'fm-todo-row', reactive: true });
        const top = new St.BoxLayout({ reactive: true, y_align: Clutter.ActorAlign.CENTER });
        top.add_child(new St.Widget({ style_class: isOn ? 'fm-docker-dot-on' : 'fm-docker-dot-off' }));
        const info = new St.BoxLayout({ vertical: true, x_expand: true });
        info.add_child(new St.Label({ text: title, style_class: 'fm-docker-name' }));
        info.add_child(new St.Label({ text: sub, style_class: 'fm-docker-status' }));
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
                const dpad = new St.BoxLayout({ style_class: 'fm-row-gap-sm', reactive: true, x_align: Clutter.ActorAlign.CENTER });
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
            x: this._railMenuX(monitor, railW, 340),
            y: monitor.y + monitor.height - 390,
        });
        const hdr = new St.BoxLayout({ style_class: 'fm-sec-row', reactive: true });
        this._dockerHdrLbl = new St.Label({ text: 'DOCKER • CONTAINERS', style_class: 'fm-sec-header', x_expand: true });
        hdr.add_child(this._dockerHdrLbl);
        hdr.add_child(this._makeIconBtn('view-refresh-symbolic', 'fm-sec-action', () =>
            this._runHelper('docker', d => this._renderDocker(d))
        ));
        this._dockerMenu.add_child(hdr);
        this._dockerSummary = new St.Label({ text: 'Checking Docker...', style_class: 'fm-weather-sub' });
        this._dockerScroll = new St.ScrollView({
            style: 'max-height: 290px;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            reactive: true,
        });
        this._dockerList = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        this._dockerScroll.set_child(this._dockerList);
        this._dockerMenu.add_child(this._dockerSummary);
        this._dockerMenu.add_child(this._dockerScroll);
        this._attachEscapeClose(this._dockerMenu);
        this._hideAllMenus(this._dockerMenu);
        Main.layoutManager.addChrome(this._dockerMenu, { trackFullscreen: true });
        this._runHelper('docker', d => this._renderDocker(d));
    }

    _renderDocker(d) {
        if (!this._dockerList) return;
        this._dockerList.destroy_all_children();
        if (!d || !d.available) {
            if (this._dockerHdrLbl) this._dockerHdrLbl.set_text('DOCKER • CONTAINERS');
            this._dockerSummary.set_text(d?.reason || 'Docker unavailable');
            return;
        }
        if (this._dockerHdrLbl) this._dockerHdrLbl.set_text(`DOCKER • ${d.running}/${d.total} RUNNING`);
        this._dockerSummary.set_text(`${d.running} running / ${d.total} total`);
        for (const c of d.containers || []) {
            const row = new St.BoxLayout({ style_class: 'fm-todo-row', reactive: true, y_align: Clutter.ActorAlign.CENTER });
            const isUp = c.state === 'running';
            row.add_child(new St.Widget({ style_class: isUp ? 'fm-docker-dot-on' : 'fm-docker-dot-off' }));
            const info = new St.BoxLayout({ vertical: true, x_expand: true });
            info.add_child(new St.Label({ text: c.name, style_class: 'fm-docker-name' }));
            info.add_child(new St.Label({ text: c.status, style_class: 'fm-docker-status' }));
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
        const hdr = new St.BoxLayout({ style_class: 'fm-sec-row', reactive: true });
        hdr.add_child(new St.Label({ text: 'AI ASSISTANT • FREELLM', style_class: 'fm-sec-header', x_expand: true }));
        this._aiSpeakIcon = new St.Icon({ icon_name: 'audio-volume-high-symbolic', icon_size: 13 });
        const speakBtn = new St.Button({ style_class: 'fm-sec-action', child: this._aiSpeakIcon });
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
            this._lastAiReply = '';
            this._runHelper('ai', () => this._renderAiHistory([]), ['--action', 'clear']);
        });
        const copyBtn = this._makeIconBtn('edit-copy-symbolic', 'fm-sec-action', () => {
            if (!this._lastAiReply) return;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, this._lastAiReply);
            this._aiStatusLbl?.set_text('Copied reply to clipboard');
        });
        const collapseBtn = this._makeIconBtn('window-minimize-symbolic', 'fm-sec-action', () => {
            this._aiBox.visible = false;
            this._updateMossDock();
        });
        hdr.add_child(speakBtn);
        hdr.add_child(replayBtn);
        hdr.add_child(copyBtn);
        hdr.add_child(clearBtn);
        hdr.add_child(collapseBtn);
        this._aiBox.add_child(hdr);

        this._aiScroll = new St.ScrollView({
            style_class: 'fm-ai-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            reactive: true,
        });
        this._aiMsgBox = new St.BoxLayout({ vertical: true, style_class: 'fm-col-gap-sm' });
        this._aiScroll.set_child(this._aiMsgBox);
        this._aiBox.add_child(this._aiScroll);

        this._aiStatusLbl = new St.Label({ text: '', style_class: 'fm-ai-reply' });
        this._aiBox.add_child(this._aiStatusLbl);

        const cancelAi = () => {
            if (this._aiActiveReq === null) return;
            this._aiReqId++;
            this._aiActiveReq = null;
            this._aiRecording = false;
            this._aiMicBtn.style_class = 'fm-media-btn';
            this._aiCancelBtn.visible = false;
            if (this._aiCancellable) {
                try { this._aiCancellable.cancel(); } catch (_e) { }
                this._aiCancellable = null;
            }
            this._aiStatusLbl.set_text('Cancelled.');
            this._mossFeel('calm', true);
        };

        const startAiRequest = (args, statusText) => {
            if (this._aiCancellable) {
                try { this._aiCancellable.cancel(); } catch (_e) { }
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

        const inputRow = new St.BoxLayout({ style_class: 'fm-row-gap-sm', reactive: true, y_align: Clutter.ActorAlign.CENTER });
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
        this._registerDraggablePanel('ai', this._aiBox, true);
    }

    _appendAiBubble(role, text) {
        if (!this._aiMsgBox) return;
        if (role !== 'user' && text)
            this._lastAiReply = text;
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

}
