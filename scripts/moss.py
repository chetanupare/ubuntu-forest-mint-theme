#!/usr/bin/env python3
"""Moss — a tiny, expressive flat pixel desktop companion.

GTK3 + Cairo renderer. Draws Moss as a flat terracotta-orange pixel creature
(~48 logical px wide including arms) built on a small pixel grid and scaled
with crisp, nearest-neighbor edges.

Interaction model (matches the original desktop Moss):
  * Short click (< drag threshold)        -> pet (squash, blink, hop)
  * Cross the drag threshold              -> pick up & drag (feet paddle)
  * Release after a drag                  -> landing only (no click)
  * Right click                           -> treats menu

Preserved: FreeLLM mood hooks (thinking / reply complete / request fail),
docking, dragging and saved position. Respects GTK reduced-motion (expressive
still poses, no looping tween).

Run: /usr/bin/python3 moss.py [--preview N]   (preview writes N frames to PNG)
"""
import math
import time
import json
import sys
from pathlib import Path

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, Gdk, GLib
import cairo


# ----------------------------------------------------------------------------- palette
BODY  = "#d97756"   # flat terracotta orange
EYE   = "#2a1f1c"   # dark eyes (the whole face)
RIM   = "#cfe3d6"   # chat rim line
OUTLINE_NONE = None

DRAG_THRESHOLD = 6          # px before a press becomes a drag
IDLE_SLEEP_SEC = 25
IDLE_CALM_SEC  = 3
TICK_MS        = 50

STATE_PATH = Path.home() / ".config" / "forest-mint" / "moss.json"


# ----------------------------------------------------------------------------- pixel grid
SCALE = 2                 # 1 grid cell = 2 px -> crisp nearest-neighbor edges
GW, GH = 24, 16           # grid size (24 x 16 cells = 48 x 32 px)
SPRITE_W = GW * SCALE
SPRITE_H = GH * SCALE


def cell(cr, ox, oy, gx, gy, gw, gh, color):
    """Draw a crisp, grid-aligned filled rectangle (nearest-neighbor friendly)."""
    x = ox + gx * SCALE
    y = oy + gy * SCALE
    w = gw * SCALE
    h = gh * SCALE
    cr.rectangle(x, y, w, h)
    cr.set_source_rgb(
        int(color[1:3], 16) / 255.0,
        int(color[3:5], 16) / 255.0,
        int(color[5:7], 16) / 255.0,
    )
    cr.fill()


def line(cr, ox, oy, x1, y1, x2, y2, color, width=1):
    cr.set_source_rgb(
        int(color[1:3], 16) / 255.0,
        int(color[3:5], 16) / 255.0,
        int(color[5:7], 16) / 255.0,
    )
    cr.set_line_width(width * SCALE)
    cr.move_to(ox + x1 * SCALE, oy + y1 * SCALE)
    cr.line_to(ox + x2 * SCALE, oy + y2 * SCALE)
    cr.stroke()


# ----------------------------------------------------------------------------- creature
class Creature:
    """Flat pixel moss creature. All coordinates in grid cells unless noted."""

    def __init__(self, reduced=False):
        self.reduced = reduced
        self.mood = "calm"
        self.last = time.monotonic()
        self.pointer = (0.0, 0.0)      # local pointer position (px)
        self.dragging = False
        self.drag_vx = 0.0
        self.sleeping = False

        # animation state (grid cells / px)
        self.body_h = 8                # body height in cells (8 normal, 7 squashed)
        self.body_y = 0                # body vertical offset (cells)
        self.hop_y = 0.0               # vertical hop offset (px)
        self.arm_y = 0                 # arm vertical offset (cells)
        self.foot_lift_l = 0.0         # left foot pair lift (cells)
        self.foot_lift_r = 0.0         # right foot pair lift (cells)
        self.eye_shift = (0, 0)        # current eye shift (grid cells)
        self.eye_target = (0, 0)       # target eye shift (grid cells)
        self.eye_state = "open"        # open / closed / lines
        self.blink_until = 0.0

        # timers
        self.cheer_until = 0.0
        self.land_until = 0.0
        self.hop_until = 0.0
        self.glance_until = 0.0
        self.woke_at = 0.0
        self.foot_next = 0.0           # next idle foot-lift time
        self.lift_foot = None          # 'l' or 'r' for idle lift

    # ------------------------------------------------------------------ mood triggers
    def set_mood(self, mood, duration=None):
        self.sleeping = False
        now = time.monotonic()
        # Default lifetimes for timed moods (0 = driven by another flag/timer).
        default_for = {
            "pet": 1.2, "land": 0.7, "cheer": 0.5, "fail": 0.7,
            "berry": 2.0, "wake": 0.75, "thinking": 0.0,
            "approach": 0.0, "carry": 0.0, "sleep": 0.0, "calm": 0.0,
        }
        self.mood_until = now + (duration if duration is not None else default_for.get(mood, 0))
        self.last = now
        if mood == "calm":
            self._target(body_h=8, body_y=0, arm_y=0, eye_target=(0, 0),
                         eye_state="open")
        elif mood == "approach":
            self._target(body_h=8, body_y=0, arm_y=0, eye_state="open")
        elif mood == "pet":
            self._target(body_h=7, body_y=1, arm_y=0, eye_state="closed")
            self.blink_until = now + 0.18
            self.hop_until = now + 0.5
        elif mood == "carry":
            self._target(body_h=8, body_y=-1, arm_y=0)
            self.foot_lift_l = 0.0
            self.foot_lift_r = 0.0
        elif mood == "land":
            self._target(body_h=7, body_y=1, arm_y=0)
            self.foot_lift_l = 0.0
            self.foot_lift_r = 0.0
            self.land_until = now + 0.7
        elif mood == "thinking":
            self._target(body_h=8, body_y=0, arm_y=0)
        elif mood == "cheer":
            self._target(body_h=8, body_y=0, arm_y=-2)
            self.cheer_until = now + 0.5
        elif mood == "fail":
            self._target(body_h=8, body_y=0, arm_y=0)
            self.glance_until = now + 0.7
            self.eye_target = (1, 0)
        elif mood == "berry":
            self._target(body_h=8, body_y=0, arm_y=1)
        elif mood == "sleep":
            self._target(body_h=8, body_y=0, arm_y=0, eye_state="lines")
            self.sleeping = True
        elif mood == "wake":
            self._target(body_h=8, body_y=0, arm_y=0, eye_state="open")
            self.woke_at = now
            self.sleeping = False
        self.mood = mood

    def _target(self, **kw):
        for k, v in kw.items():
            setattr(self, k, v)

    def set_dragging(self, dragging, vx=0.0):
        self.dragging = dragging
        self.drag_vx = vx
        if dragging:
            self.set_mood("carry")
        elif not self.sleeping and self.mood not in ("land", "cheer", "pet"):
            self.set_mood("land")

    def pointer_at(self, x, y):
        self.pointer = (x, y)

    # ------------------------------------------------------------------ update
    def update(self, dt):
        now = time.monotonic()
        fast = 1.0 if self.reduced else 0.22

        # effective mood
        active = self.mood
        if self.sleeping:
            active = "sleep"
        elif now < getattr(self, "mood_until", 0) and self.mood in (
                "pet", "land", "cheer", "fail", "thinking", "wake"):
            active = self.mood
        elif self.dragging:
            active = "carry"
        else:
            age = now - self.last
            if self.mood in ("pet", "land", "cheer", "fail", "thinking", "wake") \
                    and now >= getattr(self, "mood_until", 0):
                active = "calm"
            elif age > IDLE_SLEEP_SEC:
                active = "sleep"
            elif age > IDLE_CALM_SEC and self.mood != "sleep":
                active = "calm"

        if active != self.mood:
            self.set_mood(active)

        # helper to ease a value
        def ease(cur, target, rate):
            if cur == target:
                return target
            return cur + (target - cur) * rate

        # body squash / height ease
        target_h = 8
        target_by = 0
        if active == "pet":
            target_h = 7; target_by = 1
        elif active == "land" and now < self.land_until:
            target_h = 7; target_by = 1
        elif active == "land":
            target_h = 8; target_by = 0
        self.body_h = ease(self.body_h, target_h, fast)
        self.body_y = ease(self.body_y, target_by, fast)

        # arm ease
        target_ay = 0
        if active == "cheer" and now < self.cheer_until:
            target_ay = -2
        elif active == "cheer":
            target_ay = 0
        elif active == "berry":
            target_ay = 1
        self.arm_y = ease(self.arm_y, target_ay, fast)

        # eye tracking for approach
        if active == "approach":
            px, py = self.pointer
            sx = max(-1, min(1, int(round(px / 26.0))))
            sy = max(-1, min(1, int(round((py + 6) / 26.0))))
            self.eye_target = (sx, sy)
            # hold gaze briefly, then return
            if now > getattr(self, "gaze_until", 0):
                self.gaze_until = now + 0.6
            if now > self.gaze_until:
                self.eye_target = (0, 0)
        else:
            self.eye_target = (0, 0)
        self.eye_shift = (
            ease(self.eye_shift[0], self.eye_target[0], fast),
            ease(self.eye_shift[1], self.eye_target[1], fast),
        )

        # hop (pet click)
        if now < self.hop_until:
            w = 1.0 - (self.hop_until - now) / 0.5
            self.hop_y = -10.0 * math.sin(w * math.pi)
        else:
            self.hop_y = ease(self.hop_y, 0.0, fast)

        # land compress then straighten
        if active == "land" and now < self.land_until:
            w = 1.0 - (self.land_until - now) / 0.7
            self.body_y = 1.0 + 1.0 * w  # compress on contact then settle
            self.hop_y = ease(self.hop_y, 0.0, fast)
        elif active == "land":
            self.body_y = ease(self.body_y, 0.0, fast)

        # carry: feet paddle alternating pairs
        if active == "carry":
            phase = (now - self.mood_until) * 6.0
            self.foot_lift_l = 0.0
            self.foot_lift_r = 0.0
            # paddle only while actively being dragged (set by caller via drag_vx)
            if abs(self.drag_vx) > 0.5:
                self.foot_lift_l = 0.5 * max(0.0, math.sin(phase))
                self.foot_lift_r = 0.5 * max(0.0, math.sin(phase + math.pi))
        else:
            self.foot_lift_l = ease(self.foot_lift_l, 0.0, fast)
            self.foot_lift_r = ease(self.foot_lift_r, 0.0, fast)

        # thinking: tap one foot slowly
        if active == "thinking":
            self.foot_lift_l = 0.0
            self.foot_lift_r = 0.35 * max(0.0, math.sin(now * 2.5))
        elif active not in ("carry", "thinking"):
            pass

        # fail: glance sideways (already set eye_target), then back
        if active == "fail" and now > self.glance_until:
            self.eye_target = (0, 0)

        # idle: occasionally blink or lift one foot
        if active == "calm" and not self.reduced:
            if self.blink_until <= now and (int(now * 2.5) % 120) == 0:
                self.blink_until = now + 0.15
            if self.foot_next <= now and self.lift_foot is None:
                import random as _r
                if _r.random() < 0.35:
                    self.lift_foot = _r.choice(["l", "r"])
                    self.foot_next = now + 0.5
                else:
                    self.foot_next = now + 2.0
            if self.lift_foot:
                if self.lift_foot == "l":
                    self.foot_lift_l = ease(self.foot_lift_l, 0.5, fast)
                else:
                    self.foot_lift_r = ease(self.foot_lift_r, 0.5, fast)
                if (self.foot_lift_l if self.lift_foot == "l" else self.foot_lift_r) > 0.48:
                    self.lift_foot = None
        else:
            self.blink_until = 0.0

        # blink
        if not self.reduced and active not in ("sleep", "pet"):
            if self.blink_until <= now and (int(now * 3.0) % 140) == 0:
                self.blink_until = now + 0.15
        if self.blink_until > 0 and now > self.blink_until:
            self.blink_until = 0.0
            if active not in ("sleep", "pet"):
                self.eye_state = "open"
        if self.eye_state == "closed" and now > self.blink_until:
            self.eye_state = "open"

        # wake sequence
        if active == "wake":
            elapsed = now - self.woke_at
            if elapsed >= 0.75:
                self.set_mood("calm")

        # reduced motion: still expressive poses, no loops
        if self.reduced:
            self.hop_y = 0.0
            self.foot_lift_l = 0.0
            self.foot_lift_r = 0.0
            self.body_h = 8
            self.body_y = 0

    # ------------------------------------------------------------------ drawing
    def draw(self, cr, ox, oy):
        """Draw the pixel sprite at window origin (ox, oy) in px."""
        s = SCALE
        # feet (behind / below body)
        self._foot(cr, ox, oy, 7,  self.foot_lift_l)
        self._foot(cr, ox, oy, 9,  self.foot_lift_l)
        self._foot(cr, ox, oy, 14, self.foot_lift_r)
        self._foot(cr, ox, oy, 16, self.foot_lift_r)
        # body
        cell(cr, ox, oy, 6, 4 + round(self.body_y), 12, int(self.body_h), BODY)
        # arms
        ay = 7 + self.arm_y
        cell(cr, ox, oy, 0, ay, 4, 3, BODY)
        cell(cr, ox, oy, 20, ay, 4, 3, BODY)
        # eyes (on top of body)
        ex, ey = self.eye_shift
        if self.sleeping or self.eye_state == "lines":
            # two short horizontal lines
            line(cr, ox, oy, 8 + ex, 6 + ey, 9 + ex, 6 + ey, EYE, width=1)
            line(cr, ox, oy, 14 + ex, 6 + ey, 15 + ex, 6 + ey, EYE, width=1)
        elif self.eye_state == "closed":
            pass  # blink: eyes hidden briefly
        else:
            cell(cr, ox, oy, 8 + ex, 6 + ey, 1, 2, EYE)
            cell(cr, ox, oy, 14 + ex, 6 + ey, 1, 2, EYE)

    def _foot(self, cr, ox, oy, gx, lift):
        cell(cr, ox, oy, gx, 12 - round(lift), 1, 2, BODY)


# ----------------------------------------------------------------------------- window
class Moss(Gtk.Window):
    def __init__(self, state_path=STATE_PATH):
        super().__init__(title="Moss")
        self.state_path = Path(state_path)
        self.set_decorated(False)
        self.set_resizable(False)
        self.set_keep_above(True)
        self.set_skip_taskbar_hint(True)
        self.set_accept_focus(False)
        self.set_default_size(170, 105)
        self.set_app_paintable(True)
        visual = self.get_screen().get_rgba_visual()
        if visual:
            self.set_visual(visual)

        settings = Gtk.Settings.get_default()
        self.reduced = bool(settings.get_property("gtk-enable-animations")) is False

        self.creature = Creature(reduced=self.reduced)
        self.press = None
        self.dragging = False
        self.press_root = None

        self.add_events(
            Gdk.EventMask.BUTTON_PRESS_MASK
            | Gdk.EventMask.BUTTON_RELEASE_MASK
            | Gdk.EventMask.POINTER_MOTION_MASK
            | Gdk.EventMask.LEAVE_NOTIFY_MASK
        )
        self.connect("draw", self.paint)
        self.connect("button-press-event", self.down)
        self.connect("button-release-event", self.up)
        self.connect("motion-notify-event", self.motion)
        self.connect("leave-notify-event", self.leave)
        self.connect("configure-event", self._on_configure)
        self.connect("destroy", Gtk.main_quit)

        self.set_tooltip_text(
            "Moss · Click to pet · Drag to move · Right-click for treats"
        )
        self._restore_pos()
        GLib.timeout_add(TICK_MS, self.tick)

    # ------------------------------------------------------------------ state
    def _restore_pos(self):
        try:
            if self.state_path.exists():
                data = json.loads(self.state_path.read_text())
                if not data.get("docked", True) and "x" in data and "y" in data:
                    self.move(int(data["x"]), int(data["y"]))
        except Exception:
            pass

    def _save_state(self, docked=None, x=None, y=None):
        try:
            data = {}
            if self.state_path.exists():
                data = json.loads(self.state_path.read_text())
            if docked is not None:
                data["docked"] = docked
            if x is not None and y is not None:
                data["x"] = int(x)
                data["y"] = int(y)
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            self.state_path.write_text(json.dumps(data, indent=2))
        except Exception:
            pass

    def _on_configure(self, *_: object) -> None:
        x, y = self.get_position()
        if self.get_visible():
            self._save_state(x=x, y=y)

    # ------------------------------------------------------------------ input
    def down(self, _, e):
        if e.button == 3:
            self._open_menu(e)
            return True
        if e.button == 1:
            self.press = (e.x_root, e.y_root)
            self.press_root = (e.x_root, e.y_root)
            self.dragging = False
            if self.creature.sleeping:
                self.creature.set_mood("wake")
                self.creature.last = time.monotonic()
            else:
                self.creature.eye_state = "open"
            return True
        return False

    def motion(self, _, e):
        alloc = self.get_allocation()
        lx = e.x - alloc.width / 2
        ly = e.y - alloc.height / 2
        self.creature.pointer_at(lx, ly)
        px, py = self.creature.pointer
        near = math.hypot(px, py) < 80
        if near and not self.dragging and not self.press:
            self.creature.set_mood("approach")
            self.creature.last = time.monotonic()

        if self.press and e.state & Gdk.ModifierType.BUTTON1_MASK:
            dist = math.hypot(e.x_root - self.press_root[0],
                              e.y_root - self.press_root[1])
            if not self.dragging and dist > DRAG_THRESHOLD:
                self.dragging = True
                self.creature.set_dragging(True)
                self._save_state(docked=False)
                self.begin_move_drag(
                    1, int(e.x_root), int(e.y_root), e.time
                )
        return True

    def up(self, _, e):
        if e.button == 1 and self.press:
            was_drag = self.dragging
            self.press = None
            self.dragging = False
            if was_drag:
                # landing only — never also a click
                self.creature.set_dragging(False)
                self._save_state()
            elif not self.creature.sleeping:
                self.creature.set_mood("pet", 1.2)
        return True

    def leave(self, *_):
        self.creature.pointer = (0.0, 0.0)

    # ------------------------------------------------------------------ menu
    def _open_menu(self, e):
        menu = Gtk.Menu()
        items = [
            ("Give Moss a berry", "berry", 2.0),
            ("FreeLLM thinking", "thinking", None),
            ("Reply complete (cheer)", "cheer", None),
            ("Request failed", "fail", None),
            ("Play peekaboo", "surprise", None),
            ("Take a nap", "sleep", None),
            ("Return to chat", None, None),
            ("Quit Moss", "quit", None),
        ]
        for title, mood, dur in items:
            item = Gtk.MenuItem(label=title)

            def cb(_item, m=mood, d=dur):
                if m == "quit":
                    Gtk.main_quit()
                elif m is None:
                    self._save_state(docked=True)
                    self.creature.set_mood("calm")
                else:
                    self.creature.set_mood(m, d if d else None)
                    self.creature.last = time.monotonic()

            item.connect("activate", cb)
            menu.append(item)
        self.menu = menu
        menu.show_all()
        menu.popup_at_pointer(e)

    # ------------------------------------------------------------------ tick / paint
    def tick(self):
        self.creature.update(TICK_MS / 1000.0)
        self.queue_draw()
        return True

    def paint(self, _, c):
        c.set_operator(cairo.OPERATOR_CLEAR)
        c.paint()
        c.set_operator(cairo.OPERATOR_OVER)

        alloc = self.get_allocation()
        ox = alloc.width / 2 - SPRITE_W / 2
        rim_y = 14                      # top edge of chat where Moss stands
        # sprite sits with feet bottom on the rim -> origin above the rim
        oy = rim_y - SPRITE_H
        self.creature.draw(c, ox, oy)

        # draw the chat rim line (the perch) for context
        cr = c
        cr.set_source_rgb(
            int(RIM[1:3], 16) / 255.0,
            int(RIM[3:5], 16) / 255.0,
            int(RIM[5:7], 16) / 255.0,
        )
        cr.set_line_width(2.0)
        cr.move_to(ox - 56, rim_y)
        cr.line_to(ox + 56, rim_y)
        cr.stroke()


# ----------------------------------------------------------------------------- preview
def render_preview(frames, outdir):
    import os as _os
    _os.makedirs(outdir, exist_ok=True)
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 170, 105)
    cr = cairo.Context(surface)
    creature = Creature(reduced=False)
    moods = ["calm", "approach", "pet", "carry", "land", "thinking",
             "cheer", "fail", "sleep", "wake"]
    n = frames
    step = max(1, len(moods) // n)
    for i in range(n):
        m = moods[min(i * step, len(moods) - 1)]
        creature.set_mood(m)
        for _ in range(8):
            creature.update(TICK_MS / 1000.0)
        cr.set_operator(cairo.OPERATOR_CLEAR)
        cr.paint()
        cr.set_operator(cairo.OPERATOR_OVER)
        creature.draw(cr, 85, 36)
        path = Path(outdir) / f"{i:02d}_{m}.png"
        surface.write_to_png(str(path))
        print("wrote", path)


def main():
    preview = False
    frames = 12
    args = sys.argv[1:]
    if "--preview" in args:
        preview = True
        if "--frames" in args:
            frames = int(args[args.index("--frames") + 1])
    if preview:
        render_preview(frames, "/tmp/opencode/moss_preview")
        return

    pet = Moss()
    pet.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
