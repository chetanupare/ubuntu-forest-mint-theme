import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {resolveMossConfig} from './themes.js';

export class MossMixin {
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
        this._mossRub = { lx: 0, ly: 0, dist: 0, at: 0 };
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
                    this._mossPress = { sx, sy, ax: this._mossArea.x, ay: this._mossArea.y, lsx: sx, lsy: sy, lat: now, vx: 0, vy: 0 };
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
            } else if (t === Clutter.EventType.ENTER) {
                this._mossHovered = true;
            } else if (t === Clutter.EventType.LEAVE) {
                this._mossHovered = false;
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
        const mc = resolveMossConfig(this._cfg);
        if (this._leftRail)
            this._leftRail.visible = !locked;
        if (locked) {
            this._mossWasLocked = true;
            this._hideAllMenus();
            if (this._aiBox)
                this._aiBox.visible = false;
            if (this._mossKeepRunningOnLock && this._mossEnabled) {
                if (mc.show_on_lock_screen && this._mossArea && Main.layoutManager?.uiGroup) {
                    const p = this._mossArea.get_parent();
                    if (p && p !== Main.layoutManager.uiGroup) {
                        p.remove_child(this._mossArea);
                        Main.layoutManager.uiGroup.add_child(this._mossArea);
                    }
                    this._mossArea.reactive = false;
                    this._mossArea.visible = true;
                }
                this._startMossTimer();
            } else {
                this._stopMossTimer();
            }
        } else {
            const unlockedFromLock = this._mossWasLocked === true;
            this._mossWasLocked = false;
            if (this._mossArea && this._desktopLayer && this._mossArea.get_parent() !== this._desktopLayer) {
                const p = this._mossArea.get_parent();
                if (p) p.remove_child(this._mossArea);
                this._desktopLayer.add_child(this._mossArea);
                this._mossArea.reactive = true;
            }
            if (this._mossEnabled) {
                this._startMossTimer();
                if (unlockedFromLock && mc.greeting_on_unlock !== false && this._moss) {
                    const hr = new Date().getHours();
                    const greet = mc.greeting_text || (hr < 12 ? 'Good morning!' : (hr < 18 ? 'Welcome back!' : 'Good evening!'));
                    this._mossSay?.(greet);
                    this._mossFeel('happy', true);
                }
            }
            this._updateClock();
        }
    }

    _mossHit(lx, ly) {
        const m = this._moss || { sway_x: 0, hop_y: 0 };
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
            try { global.stage.disconnect(this._mossDragStageSig); } catch (_e) { }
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
            this._mossState.memory = { berries: 0, loves: 0, carries: 0 };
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
                if (!st.memory) st.memory = { berries: 0, loves: 0, carries: 0 };
                return st;
            }
        } catch (_e) { }
        return { docked: true, x: null, y: null, memory: { berries: 0, loves: 0, carries: 0 } };
    }

    _saveMossState() {
        try {
            const dir = GLib.path_get_dirname(this._mossPath);
            GLib.mkdir_with_parents(dir, 0o755);
            GLib.file_set_contents(this._mossPath, JSON.stringify(this._mossState, null, 2));
        } catch (_e) { }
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
        const mName = resolveMossConfig(this._cfg).name;
        const mem = this._mossState.memory || {};
        this._mossMenu.add_child(new St.Label({
            text: `${mName} • ♥ ${mem.loves || 0} • 🫐 ${mem.berries || 0}`,
            style_class: 'fm-sec-header',
        }));
        const items = [
            [`Ask ${mName} how he feels`, () => {
                this._mossFeel('thinking', true);
                this._mossAskFreeLLM('user asked how you feel right now', true);
            }],
            ['Summarize my day', () => {
                this._mossFeel('thinking', true);
                this._mossAskFreeLLM('give a brief friendly daily summary of my weather, agenda, and todos', true);
            }],
            ['Walk around', () => {
                this._moss.roam_target = null;
                this._mossFeel('roam', true);
            }],
            ['Run around', () => {
                this._moss.roam_target = null;
                this._mossFeel('roam', true);
                this._mossFeel('run', true);
            }],
            ['Hop to random spot', () => {
                this._mossState.docked = false;
                const mon = this._mossMonitor || { x: 0, y: 0, width: 1920, height: 1080 };
                const tx = mon.x + 120 + Math.random() * Math.max(200, mon.width - 360);
                const ty = mon.y + 120 + Math.random() * Math.max(200, mon.height - 320);
                this._moss.roam_target = [tx, ty];
                this._saveMossState();
                this._mossFeel('roam', true);
            }],
            ['Dance!', () => this._mossFeel('dance', true)],
            ['Do a flip!', () => {
                this._moss.hop_until = (GLib.get_monotonic_time() / 1000000.0) + 0.7;
                this._mossFeel('cheer', true);
            }],
            [`Give ${mName} a berry`, () => {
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
                    this._saveConfig(cfg);
                } catch (_e) { }
                this._onSessionModeChanged();
                this._showToast(this._mossKeepRunningOnLock ? `${mName} will keep running on lock screen` : `${mName} will pause on lock screen`);
            }],
            [`Disable ${mName}`, () => {
                this._mossEnabled = false;
                if (this._mossArea) this._mossArea.visible = false;
                this._stopMossTimer();
                try {
                    const cfg = this._loadConfig();
                    cfg.moss_enabled = false;
                    cfg.widgets = cfg.widgets || {};
                    cfg.widgets.moss = false;
                    this._saveConfig(cfg);
                } catch (_e) { }
            }],
        ];
        for (const [label, fn] of items) {
            const btn = new St.Button({ label, style_class: 'fm-power-item', reactive: true, x_align: Clutter.ActorAlign.START });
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
        const mc = resolveMossConfig(this._cfg);
        const [aw, ah] = this._mossArea ? this._mossArea.get_transformed_size() : [156, 154];
        const ox = Math.round(aw / 2 - 32);
        const oy = Math.round(ah - 44);
        cr.save();
        if (mc.scale !== 1.0) {
            const ax = aw / 2;
            const ay = ah - 10;
            cr.translate(ax, ay);
            cr.scale(mc.scale, mc.scale);
            cr.translate(-ax, -ay);
        }
        this._mossDraw(cr, ox, oy, m, now, mc);
        cr.restore();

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
            return { x: Math.round(tx), y: Math.round(ty) };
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
                m.roam_target = { x: gx - 78, y: gy - 126 };
                m.roam_until = now + 0.5;
            } else {
                active = 'approach';
            }
        } else {
            const age = now - m.last;
            const mc = resolveMossConfig(this._cfg);
            const sleepAt = mc.sleep_timeout_sec;
            const yawnAt = Math.max(5, sleepAt - 4);
            if ((timedMoods.includes(m.mood) || m.mood === 'dance' || m.mood === 'approach') && now >= m.mood_until) {
                if (m.mood === 'yawn') active = 'sleep';
                else active = 'calm';
            } else if (age > yawnAt && age <= sleepAt && !m.yawned_for_sleep && !this._mossReduced && m.mood === 'calm') {
                m.yawned_for_sleep = true;
                active = 'yawn';
            } else if (age > sleepAt && m.mood !== 'roam' && m.mood !== 'run') {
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
        const mossCfg = resolveMossConfig(this._cfg);
        if (mossCfg.roam_enabled && active === 'calm' && !this._mossReduced && !this._mossPress && !m.dragging && now >= m.next_roam) {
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
            set({ body_h: 10, body_y: 0, eye_target: [0, 0], eye_state: 'open' });
        } else if (mood === 'approach' || mood === 'roam' || mood === 'run') {
            set({ body_h: 10, body_y: 0, eye_state: 'open' });
        } else if (mood === 'dance') {
            set({ body_h: 10, body_y: 0, eye_state: 'happy' });
            m.mood_until = now + 6.0;
        } else if (mood === 'love' || mood === 'pet') {
            set({ body_h: 8.6, body_y: 1.4, eye_state: 'happy' });
            m.mood_until = now + 2.0;
            if (mood === 'pet') m.hop_until = now + 0.5;
        } else if (mood === 'carry') {
            set({ body_h: 10.4, body_y: -0.5, eye_state: 'open' });
        } else if (mood === 'worried') {
            set({ body_h: 10, body_y: 0, eye_state: 'open' });
            m.mood_until = now + 3.0;
        } else if (mood === 'cry') {
            set({ body_h: 9.2, body_y: 0.8, eye_state: 'open' });
            m.mood_until = now + 4.5;
        } else if (mood === 'shy') {
            set({ body_h: 9.6, body_y: 0.4, eye_state: 'open' });
            m.mood_until = now + 2.8;
        } else if (mood === 'yawn') {
            set({ body_h: 11.2, body_y: -1.2, eye_state: 'happy' });
            m.mood_until = now + 1.6;
        } else if (mood === 'land') {
            set({ body_h: 8.4, body_y: 1.6, eye_state: 'open' });
            m.mood_until = now + 0.8;
            m.land_until = now + 0.7;
        } else if (mood === 'thinking') {
            set({ body_h: 10, body_y: 0, eye_state: 'open' });
            m.mood_until = now + 10.0;
        } else if (mood === 'cheer') {
            set({ body_h: 10, body_y: 0, eye_state: 'happy' });
            m.mood_until = now + 1.2;
            m.cheer_until = now + 1.2;
            m.hop_until = now + 0.5;
        } else if (mood === 'fail') {
            set({ body_h: 10, body_y: 0, eye_state: 'open' });
            m.mood_until = now + 0.9;
            m.glance_until = now + 0.7;
            m.eye_target = [1, 0];
        } else if (mood === 'berry') {
            set({ body_h: 10, body_y: 0, eye_state: 'happy' });
            m.mood_until = now + 2.4;
        } else if (mood === 'sleep') {
            set({ body_h: 10, body_y: 0, eye_state: 'lines' });
            m.sleeping = true;
        } else if (mood === 'wake') {
            set({ body_h: 10, body_y: 0, eye_state: 'open' });
            m.woke_at = now;
            m.mood_until = now + 0.9;
            m.sleeping = false;
            m.force_sleep = false;
        }
    }

    _mossDraw(cr, baseOx, baseOy, m, now, mc = null) {
        if (!mc) mc = resolveMossConfig(this._cfg);
        const sk = mc.skin;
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
        this._mossFoot(cr, ox, oy, 11.5 - m.foot_dx_l * 0.6, m.foot_lift_l, sk.shadow, sk.shadow);
        this._mossFoot(cr, ox, oy, 18.5 + m.foot_dx_r * 0.6, m.foot_lift_r, sk.shadow, sk.shadow);

        // Rounded pixel body with multi-tone shading (16w x 10h)
        const bx0 = 8.0 + lx;
        const by0 = 8.0 + by;
        this._mossCell(cr, ox, oy, bx0 + 1, by0, 14, bh, sk.body);
        this._mossCell(cr, ox, oy, bx0, by0 + 1, 16, Math.max(1.0, bh - 2.0), sk.body);
        // Top-left sunlit highlight
        this._mossCell(cr, ox, oy, bx0 + 2, by0, 10, 1.2, sk.highlight);
        this._mossCell(cr, ox, oy, bx0 + 1, by0 + 1, 3, 2, sk.highlight);
        // Warm belly glow
        this._mossCell(cr, ox, oy, bx0 + 3, by0 + 2.5, 10, Math.max(1.0, bh - 4.5), sk.belly);
        // Bottom shadow rim
        this._mossCell(cr, ox, oy, bx0 + 1, by0 + bh - 1.3, 14, 1.3, sk.shadow);

        // Front legs
        this._mossFoot(cr, ox, oy, 9.2 + m.foot_dx_l, m.foot_lift_l, sk.body, sk.shadow);
        this._mossFoot(cr, ox, oy, 20.8 + m.foot_dx_r, m.foot_lift_r, sk.body, sk.shadow);

        // Species traits (crown/ears/tail/aura) + hover wiggle
        const hoverWiggle = (this._mossHovered && !m.sleeping && !this._mossReduced) ? Math.sin(now * 9.0) * 0.7 : 0;
        const st = (m.sprout_tilt || 0) + hoverWiggle;
        const sx = bx0 + 7.5 + st * 0.4;
        const sy = by0;
        const species = mc.species || 'moss';
        const mem = this._mossState.memory || {};
        const bond = (mem.berries || 0) + (mem.loves || 0);
        const hrNow = new Date().getHours();
        if (species === 'lumi') {
            this._mossCell(cr, ox, oy, bx0 + 5.2, by0 + 4.0, 5.6, 3.2, sk.leaf_hi, 0.55);
        } else if (species === 'pip') {
            const wag = this._mossReduced ? 0 : Math.sin(now * 6.5) * 1.4;
            const tx = m.facing > 0 ? bx0 - 3.6 : bx0 + 16.4;
            this._mossCell(cr, ox, oy, tx, by0 + 5.2 + wag * 0.4, 3.4, 2.2, sk.body);
            this._mossCell(cr, ox, oy, tx + (m.facing > 0 ? -0.4 : 1.2), by0 + 5.0 + wag * 0.5, 1.4, 1.4, sk.highlight);
        }
        if ((m.sleeping || m.mood === 'sleep') && (hrNow >= 21 || hrNow < 6)) {
            // Cozy sleep nightcap
            this._mossCell(cr, ox, oy, bx0 + 2.0, by0 - 1.4, 12.0, 2.0, '#cfe3d6');
            this._mossCell(cr, ox, oy, bx0 + 3.5, by0 - 3.6, 8.5, 2.4, '#4c6d94');
            this._mossCell(cr, ox, oy, bx0 + 5.5 + st, by0 - 5.2, 4.2, 2.0, '#4c6d94');
            this._mossCell(cr, ox, oy, bx0 + 9.2 + st * 1.4, by0 - 4.4, 1.8, 1.8, '#fff7f2');
        } else if (species === 'pebble') {
            // Forest frog eye-bumps + tiny lilypad cap
            this._mossCell(cr, ox, oy, bx0 + 2.2, sy - 2.0, 3.4, 2.4, sk.highlight);
            this._mossCell(cr, ox, oy, bx0 + 10.4, sy - 2.0, 3.4, 2.4, sk.highlight);
            this._mossCell(cr, ox, oy, sx - 2.6 + st * 0.4, sy - 3.4, 6.4, 1.5, sk.leaf);
        } else if (species === 'bramble') {
            // Pine buddy crown tufts
            for (const kx of [2.2, 6.8, 11.4]) {
                this._mossCell(cr, ox, oy, bx0 + kx + st * 0.25, sy - 2.4, 2.4, 2.4, sk.shadow);
                this._mossCell(cr, ox, oy, bx0 + kx + 0.5 + st * 0.35, sy - 3.6, 1.4, 1.4, sk.leaf);
            }
        } else if (species === 'lumi') {
            // Floating glowing wisp halo
            const floatY = this._mossReduced ? 0 : Math.sin(now * 3.5) * 0.9;
            this._mossCell(cr, ox, oy, sx - 3.0 + st * 0.3, sy - 4.2 + floatY, 7.0, 1.3, sk.leaf_hi, 0.9);
            this._mossCell(cr, ox, oy, sx - 1.5 + st * 0.3, sy - 5.5 + floatY, 4.0, 1.0, '#ffffff', 0.75);
        } else if (species === 'pip') {
            // Pointed fox spirit ears with inner tint
            for (const exOff of [1.8, 11.2]) {
                this._mossCell(cr, ox, oy, bx0 + exOff, sy - 3.2, 3.0, 3.2, sk.body);
                this._mossCell(cr, ox, oy, bx0 + exOff + 0.6, sy - 4.4, 1.8, 1.6, sk.highlight);
                this._mossCell(cr, ox, oy, bx0 + exOff + 0.8, sy - 2.4, 1.4, 1.8, '#f4b0c3');
            }
        } else {
            this._mossCell(cr, ox, oy, sx, sy - 2.2, 1.1, 2.4, sk.stem);
            this._mossCell(cr, ox, oy, sx - 2.2 + st, sy - 3.6, 2.5, 1.6, sk.leaf);
            this._mossCell(cr, ox, oy, sx + 0.8 + st, sy - 3.8, 2.6, 1.6, sk.leaf);
            this._mossCell(cr, ox, oy, sx + 1.2 + st, sy - 3.8, 1.4, 0.8, sk.leaf_hi);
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
        if (this._mossHovered && !m.sleeping) {
            this._mossCell(cr, ox, oy, ex - 5.2, ey + 2.2, 2.0, 1.1, '#ff9eb0', 0.45);
            this._mossCell(cr, ox, oy, ex + 3.2, ey + 2.2, 2.0, 1.1, '#ff9eb0', 0.45);
        }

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
            const isBlink = !this._mossReduced && m.mood === 'calm' && (now % 6.2) < 0.14;
            if (isBlink) {
                this._mossLine(cr, ox, oy, ex - 4.2, ey + 1.0, ex - 2.2, ey + 1.0, '#241916', 0.85);
                this._mossLine(cr, ox, oy, ex + 2.2, ey + 1.0, ex + 4.2, ey + 1.0, '#241916', 0.85);
            } else {
                for (const side of [-3.6, 2.2]) {
                    this._mossCell(cr, ox, oy, ex + side, ey - 0.3, 1.8, 2.6, '#241916');
                    this._mossCell(cr, ox, oy, ex + side + 0.2, ey - 0.1, 0.7, 0.7, '#fff7f2');
                }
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

        // Weather-aware leaf umbrella when raining
        const wDesc = this._mossWeather?.desc || '';
        if (/rain|drizzle|shower|thunderstorm/.test(wDesc) && m.mood !== 'carry') {
            this._mossLine(cr, ox, oy, bx0 + 13.5, by0 + 3.0, bx0 + 13.5, by0 - 6.5, '#5a7d64', 0.9);
            this._mossCell(cr, ox, oy, bx0 + 5.5, by0 - 8.0, 14.0, 2.2, '#4d9b5c', 0.92);
            this._mossCell(cr, ox, oy, bx0 + 7.5, by0 - 9.4, 10.0, 1.8, '#7ad18a', 0.92);
        }

        // Pomodoro focus study book when Focus Timer is running
        if (this._focusRunning && this._focusMode === 'focus' && !m.sleeping && m.mood !== 'carry') {
            this._mossCell(cr, ox, oy, bx0 + 4.0, by0 + 7.4, 8.0, 2.8, '#6d4c41', 0.95);
            this._mossCell(cr, ox, oy, bx0 + 4.4, by0 + 7.1, 3.3, 2.4, '#f5ebd6', 0.98);
            this._mossCell(cr, ox, oy, bx0 + 8.3, by0 + 7.1, 3.3, 2.4, '#f5ebd6', 0.98);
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

        // Gentle mint/sunset firefly / sparkle when calm or curious
        if (mc.show_fireflies && (m.mood === 'calm' || m.mood === 'approach') && !this._mossReduced) {
            const fp = (now * 0.35) % 1.0;
            const fx = bx0 + 8.0 + Math.sin(now * 1.7) * 11.0;
            const fy = by0 - 3.0 + Math.cos(now * 2.3) * 3.5;
            const fa = 0.35 + 0.45 * Math.sin(fp * Math.PI * 2);
            const hrFf = new Date().getHours();
            const ffCol = (hrFf >= 19 || hrFf < 6) ? '#ffd166' : '#b5f0c0';
            this._mossCell(cr, ox, oy, fx, fy, 1.0, 1.0, ffCol, fa);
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
        if (mc.show_thought_bubbles && m.thought_text && now < m.thought_until) {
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

    _mossFoot(cr, ox, oy, gx, lift, color = '#d97756', shadow = '#b5593b') {
        const fy = 18.0 - lift;
        this._mossCell(cr, ox, oy, gx, fy, 1.8, 2.8, color);
        this._mossCell(cr, ox, oy, gx - 0.2, fy + 2.0, 2.2, 0.9, shadow);
    }

    _reducedAnimations() {
        try {
            const settings = new Gio.Settings({ schema: 'org.gnome.desktop.interface' });
            return settings.get_boolean('enable-animations') === false;
        } catch (_e) { return false; }
    }
}
