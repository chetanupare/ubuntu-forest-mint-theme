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
BODY       = "#d97756"   # terracotta base
BODY_HI    = "#ec9677"   # sunlit top highlight
BODY_BELLY = "#e68a6a"   # warm front/belly
BODY_SH    = "#b5593b"   # shadow / back limbs
BODY_OUT   = "#7d3924"   # subtle crease
CHEEK      = "#f49f86"   # rosy blush
EYE        = "#241916"   # deep dark eyes & mouth
EYE_SHINE  = "#fff7f2"   # crisp eye catchlight
TONGUE     = "#f26d7d"   # happy mouth accent
LEAF       = "#7ad18a"   # forest-mint sprout
LEAF_HI    = "#b5f0c0"   # sprout highlight
LEAF_STEM  = "#4d9b5c"   # sprout stem
RIM        = "#cfe3d6"   # chat rim line

DRAG_THRESHOLD = 6          # px before a press becomes a drag
IDLE_SLEEP_SEC = 25
IDLE_CALM_SEC  = 3
TICK_MS        = 50

STATE_PATH = Path.home() / ".config" / "forest-mint" / "moss.json"


# ----------------------------------------------------------------------------- pixel grid
SCALE = 2                 # 1 grid cell = 2 px -> crisp nearest-neighbor edges
GW, GH = 32, 24           # grid size (32 x 24 cells = 64 x 48 px)
SPRITE_W = GW * SCALE
SPRITE_H = GH * SCALE


def cell(cr, ox, oy, gx, gy, gw, gh, color, alpha=1.0):
    """Draw a crisp, grid-aligned filled rectangle (nearest-neighbor friendly)."""
    x = ox + gx * SCALE
    y = oy + gy * SCALE
    w = gw * SCALE
    h = gh * SCALE
    cr.rectangle(x, y, w, h)
    cr.set_source_rgba(
        int(color[1:3], 16) / 255.0,
        int(color[3:5], 16) / 255.0,
        int(color[5:7], 16) / 255.0,
        alpha,
    )
    cr.fill()


def line(cr, ox, oy, x1, y1, x2, y2, color, width=1, alpha=1.0):
    cr.set_source_rgba(
        int(color[1:3], 16) / 255.0,
        int(color[3:5], 16) / 255.0,
        int(color[5:7], 16) / 255.0,
        alpha,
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
        self.force_sleep = False

        # animation state (grid cells / px)
        self.body_h = 10.0             # body height in cells (10 normal, 8.5 squashed)
        self.body_y = 0.0              # body vertical offset (cells)
        self.hop_y = 0.0               # vertical hop offset (px)
        self.bob_y = 0.0               # idle / walk / run / dance vertical bob (px)
        self.sway_x = 0.0              # horizontal sway (px)
        self.lean_x = 0.0              # horizontal lean during run/walk (cells)
        self.sprout_tilt = 0.0         # sprout physics tilt (cells)
        self.arm_l_y = 0.0             # left arm vertical offset (cells)
        self.arm_r_y = 0.0             # right arm vertical offset (cells)
        self.arm_l_x = 0.0             # left arm horizontal offset (cells)
        self.arm_r_x = 0.0             # right arm horizontal offset (cells)
        self.foot_lift_l = 0.0         # left foot pair lift (cells)
        self.foot_lift_r = 0.0         # right foot pair lift (cells)
        self.foot_dx_l = 0.0           # left foot horizontal stride (cells)
        self.foot_dx_r = 0.0           # right foot horizontal stride (cells)
        self.eye_shift = (0.0, 0.0)    # current eye shift (grid cells)
        self.eye_target = (0.0, 0.0)   # target eye shift (grid cells)
        self.eye_state = "open"        # open / closed / lines / happy
        self.facing = 1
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
        default_for = {
            "pet": 1.2, "land": 0.7, "cheer": 0.8, "fail": 0.9,
            "berry": 2.4, "wake": 0.9, "thinking": 10.0,
            "dance": 6.0, "roam": 5.0, "run": 4.0,
            "approach": 0.0, "carry": 0.0, "sleep": 0.0, "calm": 0.0,
        }
        self.mood_until = now + (duration if duration is not None else default_for.get(mood, 0))
        self.last = now
        if mood == "calm":
            self._target(body_h=10, body_y=0, eye_target=(0, 0), eye_state="open")
        elif mood in ("approach", "roam", "run"):
            self._target(body_h=10, body_y=0, eye_state="open")
        elif mood == "dance":
            self._target(body_h=10, body_y=0, eye_state="happy")
        elif mood == "pet":
            self._target(body_h=8.5, body_y=1.5, eye_state="happy")
            self.hop_until = now + 0.5
        elif mood == "carry":
            self._target(body_h=10, body_y=-1, eye_state="open")
        elif mood == "land":
            self._target(body_h=8.5, body_y=1.5, eye_state="open")
            self.land_until = now + 0.7
        elif mood == "thinking":
            self._target(body_h=10, body_y=0, eye_state="open")
        elif mood == "cheer":
            self._target(body_h=10, body_y=0, eye_state="happy")
            self.cheer_until = now + 0.8
            self.hop_until = now + 0.5
        elif mood == "fail":
            self._target(body_h=10, body_y=0, eye_state="open")
            self.glance_until = now + 0.7
            self.eye_target = (1, 0)
        elif mood == "berry":
            self._target(body_h=10, body_y=0, eye_state="happy")
        elif mood == "sleep":
            self._target(body_h=10, body_y=0, eye_state="lines")
            self.sleeping = True
        elif mood == "wake":
            self._target(body_h=10, body_y=0, eye_state="open")
            self.woke_at = now
            self.sleeping = False
            self.force_sleep = False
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
            if abs(cur - target) < 0.005:
                return target
            return cur + (target - cur) * rate

        # body squash / height ease
        target_h = 10.0
        target_by = 0.0
        if active == "pet":
            target_h = 8.5; target_by = 1.5
        elif active == "land" and now < self.land_until:
            target_h = 8.5; target_by = 1.5
        elif active == "dance":
            beat = abs(math.sin(now * 6.5))
            target_h = 8.8 if beat > 0.65 else 10.2
            target_by = 1.2 if beat > 0.65 else -0.2
        elif active == "run":
            target_h = 9.4; target_by = 0.6
        self.body_h = ease(self.body_h, target_h, fast)
        self.body_y = ease(self.body_y, target_by, fast)

        # hop (pet / cheer)
        if now < self.hop_until:
            w = 1.0 - (self.hop_until - now) / 0.5
            self.hop_y = -15.0 * math.sin(w * math.pi)
        else:
            self.hop_y = ease(self.hop_y, 0.0, fast)

        if active == "land" and now < self.land_until:
            w = 1.0 - (self.land_until - now) / 0.7
            self.body_y = 1.5 + 1.0 * (1.0 - w)

        # gait, arms, sway, bob, lean, sprout physics
        target_bob = 0.0
        target_sway = 0.0
        target_lean = 0.0
        target_sprout = 0.0
        t_arm_ly = 0.0; t_arm_ry = 0.0; t_arm_lx = 0.0; t_arm_rx = 0.0
        t_foot_l = 0.0; t_foot_r = 0.0; t_foot_dxl = 0.0; t_foot_dxr = 0.0

        if active == "roam":
            s = math.sin(now * 9.0)
            t_foot_l = 2.2 * max(0.0, s)
            t_foot_r = 2.2 * max(0.0, -s)
            t_foot_dxl = 1.6 * s
            t_foot_dxr = -1.6 * s
            t_arm_ly = -1.8 * s
            t_arm_ry = 1.8 * s
            t_arm_lx = 0.8 * s
            t_arm_rx = -0.8 * s
            target_bob = -abs(s) * 3.0
            target_lean = self.facing * 0.6
            target_sprout = -self.facing * 0.8 + s * 0.5
        elif active == "run":
            s = math.sin(now * 14.5)
            t_foot_l = 2.8 * max(0.0, s)
            t_foot_r = 2.8 * max(0.0, -s)
            t_foot_dxl = 2.4 * s
            t_foot_dxr = -2.4 * s
            t_arm_ly = -2.6 * s
            t_arm_ry = 2.6 * s
            t_arm_lx = 1.4 * s
            t_arm_rx = -1.4 * s
            target_bob = -abs(s) * 5.0
            target_lean = self.facing * 1.3
            target_sprout = -self.facing * 1.6 + s * 0.8
        elif active == "dance":
            s = math.sin(now * 6.5)
            c = math.cos(now * 6.5)
            target_bob = -abs(s) * 5.5
            target_sway = math.sin(now * 3.25) * 4.0
            t_arm_ly = -2.6 + s * 2.8
            t_arm_ry = -2.6 - s * 2.8
            t_arm_lx = c * 1.0
            t_arm_rx = -c * 1.0
            t_foot_l = 2.3 * max(0.0, s)
            t_foot_r = 2.3 * max(0.0, -s)
            t_foot_dxl = 1.2 * s
            t_foot_dxr = -1.2 * s
            target_sprout = math.sin(now * 6.5) * 1.4
            self.eye_state = "happy"
        elif active == "wake":
            w = math.sin(now * 14.0)
            t_arm_ry = -3.2 + w * 0.8
            t_arm_rx = w * 1.2
            t_arm_ly = 0.2
            target_bob = -1.5
            target_sprout = w * 0.9
        elif active == "cheer" and now < self.cheer_until:
            t_arm_ly = -3.2; t_arm_ry = -3.2
            target_sprout = math.sin(now * 12.0) * 1.0
            self.eye_state = "happy"
        elif active == "pet":
            w = math.sin(now * 16.0)
            t_arm_ly = -2.0 + w * 1.1; t_arm_ry = -2.0 - w * 1.1
            t_foot_l = 1.0 * max(0.0, w); t_foot_r = 1.0 * max(0.0, -w)
            target_sprout = w * 1.0
            self.eye_state = "happy"
        elif active == "berry":
            chew = math.sin(now * 10.0)
            t_arm_ly = 0.4 + chew * 0.3; t_arm_ry = 0.4 + chew * 0.3
            t_arm_lx = 2.2; t_arm_rx = -2.2
            target_bob = abs(chew) * 1.2
            target_sprout = chew * 0.5
            self.eye_state = "happy"
        elif active == "carry":
            phase = now * 13.0
            t_foot_l = 2.6 * max(0.0, math.sin(phase))
            t_foot_r = 2.6 * max(0.0, math.sin(phase + math.pi))
            t_foot_dxl = 1.0 * math.sin(phase)
            t_foot_dxr = -1.0 * math.sin(phase)
            t_arm_ly = -2.4 + math.sin(phase) * 1.5
            t_arm_ry = -2.4 - math.sin(phase) * 1.5
            target_sprout = math.sin(phase) * 1.2
        elif active == "thinking":
            t_foot_r = 1.5 * max(0.0, math.sin(now * 3.5))
            t_arm_ly = -0.6; t_arm_ry = 1.2
            target_sprout = math.sin(now * 2.0) * 0.4
        elif active == "sleep":
            target_bob = math.sin(now * 1.4) * 1.2
            t_arm_ly = 0.8; t_arm_ry = 0.8
            target_sprout = math.sin(now * 1.4) * 0.3
            self.eye_state = "lines"
        elif active == "calm":
            target_bob = math.sin(now * 2.0) * 1.0
            target_sprout = math.sin(now * 1.8) * 0.4

        self.bob_y = ease(self.bob_y, target_bob, fast)
        self.sway_x = ease(self.sway_x, target_sway, fast)
        self.lean_x = ease(self.lean_x, target_lean, fast)
        self.sprout_tilt = ease(self.sprout_tilt, target_sprout, 0.28)
        self.arm_l_y = ease(self.arm_l_y, t_arm_ly, 0.34)
        self.arm_r_y = ease(self.arm_r_y, t_arm_ry, 0.34)
        self.arm_l_x = ease(self.arm_l_x, t_arm_lx, 0.34)
        self.arm_r_x = ease(self.arm_r_x, t_arm_rx, 0.34)
        self.foot_lift_l = ease(self.foot_lift_l, t_foot_l, 0.4)
        self.foot_lift_r = ease(self.foot_lift_r, t_foot_r, 0.4)
        self.foot_dx_l = ease(self.foot_dx_l, t_foot_dxl, 0.4)
        self.foot_dx_r = ease(self.foot_dx_r, t_foot_dxr, 0.4)

        # eye tracking
        if active == "approach":
            px, py = self.pointer
            sx = max(-1.2, min(1.2, px / 24.0))
            sy = max(-1.0, min(1.0, (py + 6) / 24.0))
            self.eye_target = (sx, sy)
        elif active in ("roam", "run"):
            self.eye_target = (self.facing * 1.0, 0.0)
        elif active == "fail" and now <= self.glance_until:
            self.eye_target = (1.2, 0.0)
        else:
            self.eye_target = (0.0, 0.0)
        self.eye_shift = (
            ease(self.eye_shift[0], self.eye_target[0], fast),
            ease(self.eye_shift[1], self.eye_target[1], fast),
        )

        # blink
        if not self.reduced and active not in ("sleep", "pet", "dance", "cheer", "berry"):
            if self.blink_until <= now and (int(now * 3.0) % 140) == 0:
                self.blink_until = now + 0.16
        elif active != "pet":
            self.blink_until = 0.0
        if self.blink_until > 0 and now <= self.blink_until and active != "pet":
            self.eye_state = "closed"
        elif self.blink_until > 0 and now > self.blink_until:
            self.blink_until = 0.0
            if active not in ("sleep", "pet", "dance", "cheer", "berry"):
                self.eye_state = "open"

        if active == "wake" and (now - self.woke_at) >= 0.9:
            self.set_mood("calm")

        if self.reduced:
            self.hop_y = 0.0; self.bob_y = 0.0; self.sway_x = 0.0; self.lean_x = 0.0
            self.sprout_tilt = 0.0
            self.foot_lift_l = 0.0; self.foot_lift_r = 0.0
            self.foot_dx_l = 0.0; self.foot_dx_r = 0.0
            self.arm_l_y = 0.0; self.arm_r_y = 0.0
            self.arm_l_x = 0.0; self.arm_r_x = 0.0
            self.body_h = 10.0; self.body_y = 0.0

    # ------------------------------------------------------------------ drawing
    def draw(self, cr, ox, oy):
        """Draw high-detail 32x24 pixel Moss sprite at (ox, oy) in px."""
        now = time.monotonic()

        # Ground contact shadow (stays on ground plane, shrinks with hop)
        if self.mood != "carry":
            lift_px = max(0.0, -(self.hop_y + self.bob_y))
            sh_scale = max(0.45, 1.0 - lift_px / 28.0)
            sh_w = 16.0 * sh_scale
            sh_x = ox + (16.0 - sh_w / 2.0) * SCALE + self.sway_x
            sh_y = oy + 21.5 * SCALE
            cr.save()
            cr.translate(sh_x + sh_w * SCALE / 2.0, sh_y)
            cr.scale(sh_w * SCALE / 2.0, 2.2)
            cr.arc(0, 0, 1.0, 0, math.pi * 2)
            cr.set_source_rgba(0.05, 0.08, 0.06, 0.28 * sh_scale)
            cr.fill()
            cr.restore()

        ox = round(ox + self.sway_x)
        oy = round(oy + self.hop_y + self.bob_y)
        by = self.body_y
        bh = self.body_h
        lx = self.lean_x

        # Back legs (darker shadow tone for 3D depth)
        self._foot(cr, ox, oy, 11.5 - self.foot_dx_l * 0.6, self.foot_lift_l, BODY_SH)
        self._foot(cr, ox, oy, 18.5 + self.foot_dx_r * 0.6, self.foot_lift_r, BODY_SH)

        # Rounded pixel body with multi-tone shading (16w x 10h)
        bx0 = 8.0 + lx
        by0 = 8.0 + by
        cell(cr, ox, oy, bx0 + 1, by0, 14, bh, BODY)
        cell(cr, ox, oy, bx0, by0 + 1, 16, max(1.0, bh - 2.0), BODY)
        # Top-left sunlit highlight
        cell(cr, ox, oy, bx0 + 2, by0, 10, 1.2, BODY_HI)
        cell(cr, ox, oy, bx0 + 1, by0 + 1, 3, 2, BODY_HI)
        # Warm belly glow
        cell(cr, ox, oy, bx0 + 3, by0 + 2.5, 10, max(1.0, bh - 4.5), BODY_BELLY)
        # Bottom shadow rim
        cell(cr, ox, oy, bx0 + 1, by0 + bh - 1.3, 14, 1.3, BODY_SH)

        # Front legs (bright terracotta + tiny foot pad)
        self._foot(cr, ox, oy, 9.2 + self.foot_dx_l, self.foot_lift_l, BODY)
        self._foot(cr, ox, oy, 20.8 + self.foot_dx_r, self.foot_lift_r, BODY)

        # Little mint sprout on top of head (with physics tilt)
        st = self.sprout_tilt
        sx = bx0 + 7.5 + st * 0.4
        sy = by0
        cell(cr, ox, oy, sx, sy - 2.2, 1.1, 2.4, LEAF_STEM)
        cell(cr, ox, oy, sx - 2.2 + st, sy - 3.6, 2.5, 1.6, LEAF)
        cell(cr, ox, oy, sx + 0.8 + st, sy - 3.8, 2.6, 1.6, LEAF)
        cell(cr, ox, oy, sx + 1.2 + st, sy - 3.8, 1.4, 0.8, LEAF_HI)

        # Articulated left & right arms + cute paws
        aly = 11.5 + self.arm_l_y + by * 0.5
        ary = 11.5 + self.arm_r_y + by * 0.5
        alx = bx0 - 3.8 + self.arm_l_x
        arx = bx0 + 15.8 + self.arm_r_x
        # Left arm + paw
        cell(cr, ox, oy, alx + 1.0, aly, 3.2, 2.6, BODY)
        cell(cr, ox, oy, alx, aly + 0.4, 1.8, 2.2, BODY_HI)
        cell(cr, ox, oy, alx + 1.0, aly + 1.8, 2.8, 0.8, BODY_SH)
        # Right arm + paw
        cell(cr, ox, oy, arx, ary, 3.2, 2.6, BODY)
        cell(cr, ox, oy, arx + 2.2, ary + 0.4, 1.8, 2.2, BODY_HI)
        cell(cr, ox, oy, arx + 0.2, ary + 1.8, 2.8, 0.8, BODY_SH)

        # Face coordinates
        ex = bx0 + 8.0 + self.eye_shift[0]
        ey = by0 + 3.2 + self.eye_shift[1]

        # Rosy cheeks
        if self.mood not in ("fail", "carry"):
            cell(cr, ox, oy, ex - 5.4, ey + 2.4, 2.2, 1.2, CHEEK, 0.9)
            cell(cr, ox, oy, ex + 3.2, ey + 2.4, 2.2, 1.2, CHEEK, 0.9)

        # Expressive eyes
        if self.sleeping or self.eye_state == "lines":
            line(cr, ox, oy, ex - 4.4, ey + 0.8, ex - 2.0, ey + 0.8, EYE, width=1.0)
            line(cr, ox, oy, ex + 2.0, ey + 0.8, ex + 4.4, ey + 0.8, EYE, width=1.0)
        elif self.eye_state == "happy":
            for side in (-3.6, 2.4):
                cell(cr, ox, oy, ex + side - 0.6, ey + 0.7, 0.9, 0.9, EYE)
                cell(cr, ox, oy, ex + side + 0.2, ey, 1.0, 0.9, EYE)
                cell(cr, ox, oy, ex + side + 1.1, ey + 0.7, 0.9, 0.9, EYE)
        elif self.eye_state == "closed":
            line(cr, ox, oy, ex - 4.2, ey + 1.0, ex - 2.2, ey + 1.0, EYE, width=0.8)
            line(cr, ox, oy, ex + 2.2, ey + 1.0, ex + 4.2, ey + 1.0, EYE, width=0.8)
        else:
            for side in (-3.6, 2.2):
                cell(cr, ox, oy, ex + side, ey - 0.3, 1.8, 2.6, EYE)
                cell(cr, ox, oy, ex + side + 0.2, ey - 0.1, 0.7, 0.7, EYE_SHINE)

        # Expressive mouth / smile
        if self.sleeping or self.mood == "sleep":
            cell(cr, ox, oy, ex - 0.5, ey + 2.8, 1.2, 1.2, EYE)
        elif self.mood == "carry":
            cell(cr, ox, oy, ex - 0.7, ey + 2.5, 1.5, 1.8, EYE)
            cell(cr, ox, oy, ex - 0.3, ey + 2.9, 0.7, 0.9, TONGUE)
        elif self.mood in ("pet", "cheer", "dance", "berry", "wake"):
            cell(cr, ox, oy, ex - 1.8, ey + 2.2, 0.9, 0.9, EYE)
            cell(cr, ox, oy, ex - 1.0, ey + 2.8, 2.2, 1.2, EYE)
            cell(cr, ox, oy, ex + 1.1, ey + 2.2, 0.9, 0.9, EYE)
            cell(cr, ox, oy, ex - 0.5, ey + 3.2, 1.2, 0.8, TONGUE)
        else:
            cell(cr, ox, oy, ex - 1.5, ey + 2.4, 0.8, 0.8, EYE)
            cell(cr, ox, oy, ex - 0.7, ey + 2.9, 1.6, 0.8, EYE)
            cell(cr, ox, oy, ex + 0.9, ey + 2.4, 0.8, 0.8, EYE)

        # Berry prop
        if self.mood == "berry":
            cell(cr, ox, oy, ex - 1.6, by0 + 6.4, 3.2, 2.8, "#e04f5f")
            cell(cr, ox, oy, ex - 1.0, by0 + 6.8, 0.9, 0.9, "#ff9aa6")
            cell(cr, ox, oy, ex - 0.6, by0 + 5.5, 1.8, 1.0, LEAF)

        # Running dust puffs
        if self.mood == "run" and not self.reduced:
            dp = (now * 3.0) % 1.0
            dx = bx0 + (2.0 if self.facing > 0 else 14.0) - self.facing * dp * 6.0
            dy = 18.5 - dp * 2.5
            da = (1.0 - dp) * 0.7
            cell(cr, ox, oy, dx, dy, 2.2, 1.6, "#e8ece9", da)
            cell(cr, ox, oy, dx - self.facing * 2.2, dy + 0.6, 1.4, 1.2, "#e8ece9", da * 0.7)

        # Floating heart when petted
        if self.mood == "pet" and not self.reduced:
            p = max(0.0, 1.0 - (self.mood_until - now) / 1.2)
            hy = by0 - 4.0 - p * 6.0
            ha = max(0.0, 1.0 - p * 0.8)
            cell(cr, ox, oy, ex - 1.8, hy, 1.4, 1.4, TONGUE, ha)
            cell(cr, ox, oy, ex + 0.6, hy, 1.4, 1.4, TONGUE, ha)
            cell(cr, ox, oy, ex - 0.6, hy + 1.0, 1.4, 1.4, TONGUE, ha)

        # Floating music notes when dancing
        if self.mood == "dance" and not self.reduced:
            p1 = (now * 0.9) % 1.0
            p2 = ((now * 0.9) + 0.5) % 1.0
            for phase, nx in ((p1, bx0 - 1.5), (p2, bx0 + 15.5)):
                ny = by0 - 2.0 - phase * 9.0
                na = math.sin(phase * math.pi)
                cell(cr, ox, oy, nx, ny, 1.1, 3.2, "#a8e6cf", na)
                cell(cr, ox, oy, nx + 1.0, ny, 1.8, 1.0, "#a8e6cf", na)
                cell(cr, ox, oy, nx - 0.9, ny + 2.2, 1.9, 1.4, "#a8e6cf", na)

        # Multi-layered sleep bubble + floating Zzz
        if self.sleeping or self.mood == "sleep":
            cycle = (now * 0.55) % 1.0
            radius = (1.7 + math.sin(cycle * math.pi) * 2.5) * SCALE
            bx = ox + (ex + 1.2) * SCALE + radius * 0.65
            by_px = oy + (ey + 3.2) * SCALE
            cr.arc(bx, by_px, radius, 0, math.pi * 2)
            cr.set_source_rgba(0.81, 0.91, 0.86, 0.66)
            cr.fill_preserve()
            cr.set_source_rgba(1, 1, 1, 0.88)
            cr.set_line_width(1.5)
            cr.stroke()
            cr.arc(bx - radius * 0.35, by_px - radius * 0.35, max(1.5, radius * 0.22), 0, math.pi * 2)
            cr.set_source_rgba(1, 1, 1, 0.92)
            cr.fill()
            if not self.reduced:
                for z_off, z_scale in ((0.0, 1.0), (0.45, 0.75)):
                    zp = (now * 0.45 + z_off) % 1.0
                    zx = bx0 + 14.5 + math.sin(zp * math.pi * 2) * 1.2 + z_off * 2.0
                    zy = by0 - 2.0 - zp * 10.0
                    za = math.sin(zp * math.pi) * 0.95
                    zw = 2.8 * z_scale
                    cell(cr, ox, oy, zx, zy, zw, 0.8, RIM, za)
                    line(cr, ox, oy, zx + zw - 0.3, zy + 0.6, zx + 0.3, zy + zw - 0.3, RIM, width=0.8, alpha=za)
                    cell(cr, ox, oy, zx, zy + zw - 0.3, zw, 0.8, RIM, za)

    def _foot(self, cr, ox, oy, gx, lift, color=BODY):
        fy = 18.0 - lift
        cell(cr, ox, oy, gx, fy, 1.8, 2.8, color)
        cell(cr, ox, oy, gx - 0.2, fy + 2.0, 2.2, 0.9, BODY_SH)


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
    moods = ["calm", "roam", "run", "dance", "pet", "berry", "wake", "sleep"]
    n = max(frames, len(moods))
    for i, m in enumerate(moods[:n]):
        creature.set_mood(m)
        for _ in range(8):
            creature.update(TICK_MS / 1000.0)
        cr.set_operator(cairo.OPERATOR_CLEAR)
        cr.paint()
        cr.set_operator(cairo.OPERATOR_OVER)
        creature.draw(cr, 53, 38)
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
