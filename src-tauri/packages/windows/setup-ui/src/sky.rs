//! The app's sky: its seeded stars with their twinkle and depth, over the same mist colors.
//! The app's fluid mist needs a GPU, so here two layers of baked smoke slide past each other: the shape
//! keeps changing without the boiling of a noise that changes in place.
//!
//! The cost stays low because nothing is drawn twice for no reason. A small share of the mist is refreshed
//! per frame, in scattered tiles, and each star is touched only when what it shows changes.

use crate::anim::{clamp01, smoothstep};
use crate::gfx::{add, hsl_f, noise, Frame, IRect};
use crate::planet::Planet;
use crate::scene::{WINDOW_H, WINDOW_W};

/// Size of a repaint tile, in device pixels.
pub const TILE: i32 = 32;
/// A star is looked at every this many frames: its twinkle takes seconds, so a few steps a second are plenty.
const STAR_GROUPS: u32 = 12;
const NOISE_SIZE: usize = 256;

#[derive(Clone, Copy)]
struct Star {
    /// Position in the window, in logical pixels.
    x: f32,
    y: f32,
    size: f32,
    bright: bool,
    light: f32,
    phase: f32,
    rate: f32,
    amplitude: f32,
    tint: [f32; 3],
    /// What the sky around it lets through: the edge falloff and the vignette.
    visibility: f32,
    /// Parallax per unit of pointer offset, in logical pixels.
    depth_x: f32,
    depth_y: f32,
    group: u32,
    /// What is on screen now.
    shown_x: f32,
    shown_y: f32,
    shown_opacity: f32,
    shown_bounds: IRect,
}

pub struct Quality {
    /// How many tiles of mist per frame, and a pause (in frames) between stars updates.
    pub mist_cycle_frames: u32,
    pub star_divider: u32,
}

pub struct Sky {
    pub w: i32,
    pub h: i32,
    scale: f32,
    pixels: Vec<u32>,
    smoke: Vec<f32>,
    stars: Vec<Star>,
    /// Scattered refresh order.
    tile_order: Vec<(i32, i32)>,
    tile_cursor: usize,
    tile_debt: f32,
    frame: u32,
    accent: [f32; 3],
    cool: [f32; 3],
    pointer_x: f32,
    pointer_y: f32,
    pub still: bool,
    pub quality: Quality,
    planet: Planet,
}

fn lcg(seed: &mut u32) -> f32 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    (*seed as f64 / 4294967296.0) as f32
}

impl Sky {
    /// A sky for this moment `t`, so that moving to a monitor of another scale does not turn it back.
    pub fn new(w: i32, h: i32, scale: f32, hue: f32, t: f64) -> Self {
        let mut sky = Sky {
            w,
            h,
            scale,
            pixels: vec![0xFF00_0000; (w * h) as usize],
            smoke: bake_smoke(),
            stars: Vec::new(),
            tile_order: Vec::new(),
            tile_cursor: 0,
            tile_debt: 0.0,
            frame: 0,
            accent: hsl_f(hue, 0.5, 0.57),
            cool: hsl_f(hue + 295.0, 0.28, 0.54),
            pointer_x: 0.0,
            pointer_y: 0.0,
            still: false,
            quality: Quality { mist_cycle_frames: 24, star_divider: 1 },
            planet: Planet::new(w, h, scale, hue),
        };
        sky.seed_stars();
        let mut seed = 0x51ED_270Bu32;
        let (tw, th) = (((w + TILE - 1) / TILE).max(1), ((h + TILE - 1) / TILE).max(1));
        for ty in 0..th {
            for tx in 0..tw {
                sky.tile_order.push((tx, ty));
            }
        }
        for i in (1..sky.tile_order.len()).rev() {
            let j = (lcg(&mut seed) * (i + 1) as f32) as usize;
            sky.tile_order.swap(i, j.min(i));
        }
        sky.refresh_all(t as f32);
        sky
    }

    /// The same star sequence as `CosmicEngine.seedStars`, cut to the part of the 1500 x 900 sky the window shows.
    /// The planet hides the stars behind it.
    fn seed_stars(&mut self) {
        const VIEW_W: f32 = 1500.0;
        const VIEW_H: f32 = 900.0;
        const LEFT: f32 = (VIEW_W - WINDOW_W) / 2.0;
        const TOP: f32 = (VIEW_H - WINDOW_H) / 2.0;
        let mut seed = 0x4f12b9u32;
        let mut group = 0u32;
        for i in 0..4200 {
            let distance = 18.0 + lcg(&mut seed).powf(0.6) * 120.0;
            let x = (lcg(&mut seed) * 2.0 - 1.0) * 1.18;
            let y = (lcg(&mut seed) * 2.0 - 1.0) * 1.18;
            let bright = i < 36;
            let size = if bright {
                5.0 + lcg(&mut seed) * 4.0
            } else {
                let r = lcg(&mut seed);
                1.1 + r * r * 2.2
            };
            let phase = lcg(&mut seed) * std::f32::consts::PI * 40.0;
            let light = if bright { 0.85 + lcg(&mut seed) * 0.15 } else { 0.4 + lcg(&mut seed) * 0.6 };
            let tint = lcg(&mut seed);
            if i % 7 == 0 || i == 25 {
                continue;
            }
            let px = (0.5 + 0.5 * x) * VIEW_W - LEFT;
            let py = (0.5 - 0.5 * y) * VIEW_H - TOP;
            if !(-12.0..=WINDOW_W + 12.0).contains(&px) || !(-12.0..=WINDOW_H + 12.0).contains(&py) || Planet::hides(px, py) {
                continue;
            }
            let rate = 1.05 + (phase * 0.37).fract() * 0.85;
            let amplitude = 0.26 + (0.38 - 0.26) * smoothstep(1.4, 5.0, size);
            let tint_rgb = if tint < 0.15 {
                [1.0, 0.83, 0.65]
            } else if tint < 0.5 {
                [0.7, 0.82, 1.0]
            } else {
                [0.93, 0.9, 1.0]
            };
            let (u, v) = ((px + LEFT) / VIEW_W, (py + TOP) / VIEW_H);
            let edge = 0.5 + 0.5 * (16.0 * u * (1.0 - u) * v * (1.0 - v)).max(0.0).powf(0.7);
            let point = (size * (70.0 / distance).clamp(0.85, 1.5)).max(1.15);
            // The camera of the app moves by 0.85 x pointer in a frustum this wide at this distance, reduced for a small window.
            let extent = distance * 0.5206;
            let depth = 0.85 / extent * 0.5 * WINDOW_W * 0.42;
            self.stars.push(Star {
                x: px,
                y: py,
                size: point,
                bright,
                light,
                phase,
                rate,
                amplitude,
                tint: tint_rgb,
                visibility: edge * shade_keep(px / WINDOW_W, py / WINDOW_H),
                depth_x: depth,
                depth_y: depth * 0.76,
                group,
                shown_x: f32::NAN,
                shown_y: f32::NAN,
                shown_opacity: 0.0,
                shown_bounds: IRect::default(),
            });
            group = (group + 1) % STAR_GROUPS;
        }
        // The brightest ones are drawn at every step, so a large star never lags.
        for star in self.stars.iter_mut() {
            if star.bright {
                star.group = u32::MAX;
            }
        }
    }

    fn refresh_all(&mut self, t: f32) {
        let order = std::mem::take(&mut self.tile_order);
        for &(tx, ty) in &order {
            self.refresh_tile(tx, ty, t);
        }
        self.tile_order = order;
    }

    pub fn tile_rect(&self, tx: i32, ty: i32) -> IRect {
        IRect::new(tx * TILE, ty * TILE, ((tx + 1) * TILE).min(self.w), ((ty + 1) * TILE).min(self.h))
    }

    fn refresh_tile(&mut self, tx: i32, ty: i32, t: f32) {
        let rect = self.tile_rect(tx, ty);
        // Smoke has no fine detail: its spacing follows the scale, so a larger window costs no more evaluations.
        let grid = if self.scale >= 1.5 { 16 } else { 8 };
        let nx = ((rect.x1 - rect.x0 + grid - 1) / grid + 1) as usize;
        let ny = ((rect.y1 - rect.y0 + grid - 1) / grid + 1) as usize;
        let mut values = [[0f32; 3]; 81];
        for gy in 0..ny {
            for gx in 0..nx {
                let x = (rect.x0 + gx as i32 * grid) as f32 / self.scale;
                let y = (rect.y0 + gy as i32 * grid) as f32 / self.scale;
                values[gy * nx + gx] = self.mist_at(x, y, t);
            }
        }
        let table = noise();
        let inv = 1.0 / grid as f32;
        let w = self.w;
        for y in rect.y0..rect.y1 {
            let gy = ((y - rect.y0) / grid) as usize;
            let fy = ((y - rect.y0) % grid) as f32 * inv;
            let row_start = (y * w + rect.x0) as usize;
            let row_end = (y * w + rect.x1) as usize;
            let row = &mut self.pixels[row_start..row_end];
            let noise_row = &table.table[(y as usize & 63) * 64..(y as usize & 63) * 64 + 64];
            let mut i = 0usize;
            let mut gx = 0usize;
            while i < row.len() {
                // Along the row a grid cell is a straight line per channel, so each pixel is one addition.
                let (a, b, c, e) = (&values[gy * nx + gx], &values[gy * nx + gx + 1], &values[(gy + 1) * nx + gx], &values[(gy + 1) * nx + gx + 1]);
                let mut r = (a[0] + (c[0] - a[0]) * fy) * 255.0;
                let mut g = (a[1] + (c[1] - a[1]) * fy) * 255.0;
                let mut bl = (a[2] + (c[2] - a[2]) * fy) * 255.0;
                let dr = ((b[0] + (e[0] - b[0]) * fy) * 255.0 - r) * inv;
                let dg = ((b[1] + (e[1] - b[1]) * fy) * 255.0 - g) * inv;
                let db = ((b[2] + (e[2] - b[2]) * fy) * 255.0 - bl) * inv;
                let end = (i + grid as usize).min(row.len());
                for (offset, d) in row[i..end].iter_mut().enumerate() {
                    let n = noise_row[(rect.x0 as usize + i + offset) & 63] as f32 / 256.0;
                    let red = ((r + n) as u32).min(255);
                    let green = ((g + n) as u32).min(255);
                    let blue = ((bl + n) as u32).min(255);
                    *d = 0xFF00_0000 | (red << 16) | (green << 8) | blue;
                    r += dr;
                    g += dg;
                    bl += db;
                }
                i = end;
                gx += 1;
            }
        }
        self.planet.compose(&mut self.pixels, w, rect);
    }

    /// The color of the sky without stars, 0..1 per channel, after the concept's filter and shade.
    fn mist_at(&self, x: f32, y: f32, t: f32) -> [f32; 3] {
        let (u, v) = (x / WINDOW_W, y / WINDOW_H);
        let aspect = WINDOW_H / WINDOW_W;
        let (su0, sv0) = (u * 0.40 + t * 0.0026 + 0.13, v * aspect * 0.40 - t * 0.0014 + 0.31);
        let wide = self.sample(su0, sv0);
        let fine = self.sample(u * 0.83 - t * 0.0041 + 0.57, v * aspect * 0.83 + t * 0.0023 + 0.09);
        let cross = self.sample(u * 0.23 + t * 0.0013 + 0.77, v * aspect * 0.23 + t * 0.0031 + 0.52);
        let shape = |w: f32| smoothstep(0.44, 0.74, w * 0.72 + fine * 0.28) * (0.35 + 1.0 * smoothstep(0.34, 0.66, cross));
        let r = shape(wide) * 1.05;
        let g = smoothstep(0.42, 0.72, cross * 0.5 + fine * 0.5) * 0.5;
        // Self-shadowing as in the app's mist shader gives the smoke its volume.
        let shadow_r = shape(self.sample(su0 - 0.012, sv0 + 0.018)) * 1.05;
        let sheen = 0.5 + 0.5 * (u * 5.2 - v * 3.4 + t * 0.16 + (v * 6.0 + t * 0.07).sin() * 0.8).sin();
        let density = (1.0 - (-r * 1.35 - g * 0.45).exp()).max(0.0).powf(1.25);
        let light = (0.94 + (r - shadow_r) * 1.3).clamp(0.72, 1.2);
        let blend_t = smoothstep(0.1, 0.9, u * 0.62 + v * 0.38) * 0.3 + sheen * 0.7;
        let amount = density * 0.19 * light * (0.88 + 0.28 * sheen);
        let mut color = [0f32; 3];
        const BASE: [f32; 3] = [0.0118, 0.0157, 0.0275];
        for ch in 0..3 {
            color[ch] = BASE[ch] + (self.cool[ch] + (self.accent[ch] - self.cool[ch]) * blend_t) * amount;
        }
        // brightness(1.35) saturate(1.25) of the concept's sky.
        let gray = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
        for c in color.iter_mut() {
            *c = (gray + (*c - gray) * 1.25) * 1.35;
        }
        let keep = shade_keep(u, v);
        const SHADE: [f32; 3] = [7.0 / 255.0, 6.0 / 255.0, 10.0 / 255.0];
        for ch in 0..3 {
            color[ch] = SHADE[ch] + (color[ch] - SHADE[ch]) * keep;
        }
        color
    }

    /// A cubic B-spline: no plateaus or creases at the texels, however far the smoke is magnified.
    #[inline]
    fn sample(&self, u: f32, v: f32) -> f32 {
        let size = NOISE_SIZE as f32;
        let (x, y) = (u.rem_euclid(1.0) * size, v.rem_euclid(1.0) * size);
        let (ix, iy) = (x as usize, y as usize);
        let (fx, fy) = (x - ix as f32, y - iy as f32);
        let weights = |t: f32| {
            let t2 = t * t;
            let t3 = t2 * t;
            [(1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0, (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0, (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0, t3 / 6.0]
        };
        let (wx, wy) = (weights(fx), weights(fy));
        let mask = NOISE_SIZE - 1;
        let mut sum = 0.0;
        for (j, wj) in wy.iter().enumerate() {
            let row = ((iy + j + NOISE_SIZE - 1) & mask) * NOISE_SIZE;
            let mut line = 0.0;
            for (i, wi) in wx.iter().enumerate() {
                line += wi * self.smoke[row + ((ix + i + NOISE_SIZE - 1) & mask)];
            }
            sum += wj * line;
        }
        sum
    }

    /// Advances the sky one frame and reports the rectangles that changed.
    pub fn advance(&mut self, t: f64, pointer: (f32, f32), mut dirty: impl FnMut(IRect)) {
        self.frame = self.frame.wrapping_add(1);
        if self.still {
            return;
        }
        let t = t as f32;
        let tiles = self.tile_order.len() as f32 / self.quality.mist_cycle_frames.max(1) as f32;
        self.tile_debt += tiles;
        while self.tile_debt >= 1.0 {
            self.tile_debt -= 1.0;
            let (tx, ty) = self.tile_order[self.tile_cursor];
            self.tile_cursor = (self.tile_cursor + 1) % self.tile_order.len();
            self.refresh_tile(tx, ty, t);
            dirty(self.tile_rect(tx, ty));
        }
        let moved = (pointer.0 - self.pointer_x).abs().max((pointer.1 - self.pointer_y).abs());
        self.pointer_x = pointer.0;
        self.pointer_y = pointer.1;
        // A fast pointer needs every star at every frame, otherwise the parallax would step.
        let everyone = moved > 0.004;
        // A slowing one still carries the nearest stars almost a pixel between their turns: while the pointer moves
        // at all every star follows it, and only those whose turn it is take up their twinkle.
        let following = moved > 0.0004;
        let group_now = (self.frame / self.quality.star_divider.max(1)) % STAR_GROUPS;
        let on_step = self.frame % self.quality.star_divider.max(1) == 0;
        let scale = self.scale;
        for star in self.stars.iter_mut() {
            let turn = everyone || star.group == u32::MAX || (on_step && star.group == group_now);
            if !(turn || following) {
                continue;
            }
            let (x, y, opacity) = star_state(star, t, pointer.0, pointer.1);
            let opacity = if turn || star.shown_x.is_nan() { opacity } else { star.shown_opacity };
            let (dx, dy) = (x * scale, y * scale);
            let visible_change = (opacity - star.shown_opacity).abs() * star.visibility > 0.004;
            let moved_enough = (dx - star.shown_x).abs() > 0.04 || (dy - star.shown_y).abs() > 0.04;
            if !(visible_change || moved_enough || star.shown_x.is_nan()) {
                continue;
            }
            if !star.shown_x.is_nan() {
                dirty(star.shown_bounds);
            }
            star.shown_x = dx;
            star.shown_y = dy;
            star.shown_opacity = opacity;
            star.shown_bounds = star_bounds(dx, dy, star.size * scale);
            dirty(star.shown_bounds);
        }
    }

    /// Puts every star at its place for time `t` before the first frame.
    pub fn settle(&mut self, t: f64, pointer: (f32, f32)) {
        let scale = self.scale;
        for star in self.stars.iter_mut() {
            let (x, y, opacity) = star_state(star, t as f32, pointer.0, pointer.1);
            star.shown_x = x * scale;
            star.shown_y = y * scale;
            star.shown_opacity = opacity;
            star.shown_bounds = star_bounds(star.shown_x, star.shown_y, star.size * scale);
        }
        self.pointer_x = pointer.0;
        self.pointer_y = pointer.1;
    }

    /// Copies the sky and its stars into the frame.
    pub fn compose(&self, f: &mut Frame, rect: IRect) {
        let w = self.w as usize;
        for y in rect.y0..rect.y1 {
            let start = y as usize * w + rect.x0 as usize;
            let len = (rect.x1 - rect.x0) as usize;
            f.px[start..start + len].copy_from_slice(&self.pixels[start..start + len]);
        }
        for star in &self.stars {
            let b = star.shown_bounds;
            if b.x0 < rect.x1 && b.x1 > rect.x0 && b.y0 < rect.y1 && b.y1 > rect.y0 {
                draw_star(f, star, star.size * self.scale, rect.intersect(b));
            }
        }
    }
}

fn star_state(star: &Star, t: f32, pointer_x: f32, pointer_y: f32) -> (f32, f32, f32) {
    let shimmer = 0.85 * (t * star.rate + star.phase).sin() + 0.15 * (t * star.rate * 0.53 + star.phase * 2.3).sin();
    let opacity = star.light * (0.82 + star.amplitude * shimmer);
    let drift_x = (t * 0.11 + star.phase).sin() * 0.8;
    let drift_y = (t * 0.085 + star.phase * 1.3).cos() * 0.6;
    (star.x + drift_x - pointer_x * star.depth_x, star.y + drift_y - pointer_y * star.depth_y, opacity)
}

fn star_bounds(x: f32, y: f32, size: f32) -> IRect {
    let r = if size < 2.2 { 2.0 } else { size * 0.5 + 1.0 };
    IRect::new((x - r).floor() as i32, (y - r).floor() as i32, (x + r).ceil() as i32 + 1, (y + r).ceil() as i32 + 1)
}

fn draw_star(f: &mut Frame, star: &Star, size: f32, area: IRect) {
    // Stars go through the concept's filter and shade like the rest of the sky.
    let strength = (star.shown_opacity * star.visibility * 1.35 * 255.0).max(0.0);
    let (r, g, b) = (star.tint[0] * strength, star.tint[1] * strength, star.tint[2] * strength);
    let (sx, sy) = (star.shown_x, star.shown_y);
    if size < 2.2 {
        // A tiny point: its light is split between the pixels it covers, so a slow drift has no steps.
        let fx = sx - 0.5;
        let fy = sy - 0.5;
        let (ix, iy) = (fx.floor() as i32, fy.floor() as i32);
        let (tx, ty) = (fx - fx.floor(), fy - fy.floor());
        for (dx, dy, weight) in [(0, 0, (1.0 - tx) * (1.0 - ty)), (1, 0, tx * (1.0 - ty)), (0, 1, (1.0 - tx) * ty), (1, 1, tx * ty)] {
            let (x, y) = (ix + dx, iy + dy);
            if !area.contains(x, y) {
                continue;
            }
            let i = (y * f.w + x) as usize;
            f.px[i] = add(f.px[i], (r * weight) as u32, (g * weight) as u32, (b * weight) as u32);
        }
        return;
    }
    let half = size * 0.5;
    let inv_half = 1.0 / half;
    for y in area.y0..area.y1 {
        for x in area.x0..area.x1 {
            let px = (x as f32 + 0.5 - sx) * inv_half;
            let py = (y as f32 + 0.5 - sy) * inv_half;
            let d = (px * px + py * py).max(0.0);
            if d >= 1.0 {
                continue;
            }
            let core = (-d * 4.5).exp();
            let spikes = if star.bright {
                (-(px.abs()) * 65.0 - py.abs() * 6.0).exp() + (-(py.abs()) * 65.0 - px.abs() * 6.0).exp()
            } else {
                0.0
            };
            let alpha = (core + spikes * 0.55) * (1.0 - smoothstep(0.6, 1.0, d));
            let i = (y * f.w + x) as usize;
            f.px[i] = add(f.px[i], (r * alpha) as u32, (g * alpha) as u32, (b * alpha) as u32);
        }
    }
}

/// How much of the sky the concept's two shade gradients let through at this point of the window.
fn shade_keep(u: f32, v: f32) -> f32 {
    // radial-gradient(70% 60% at 50% 46%, .15, .72 100%) over linear-gradient(180deg, .2, .65).
    let rx = (u - 0.5) / 0.7;
    let ry = (v - 0.46) / 0.6;
    let radial = clamp01((rx * rx + ry * ry).sqrt());
    let a1 = 0.15 + (0.72 - 0.15) * radial;
    let a2 = 0.2 + (0.65 - 0.2) * clamp01(v);
    (1.0 - a1) * (1.0 - a2)
}

/// Tileable smoke: warped fractal noise, baked once at start.
fn bake_smoke() -> Vec<f32> {
    const PERIOD: i32 = 8;
    let mut seed = 0x2B99_41C7u32;
    let mut gradients = vec![[0f32; 2]; 4096];
    for g in gradients.iter_mut() {
        let a = lcg(&mut seed) * std::f32::consts::TAU;
        *g = [a.cos(), a.sin()];
    }
    let gradient_noise = |x: f32, y: f32, period: i32| -> f32 {
        let (x0, y0) = (x.floor() as i32, y.floor() as i32);
        let (fx, fy) = (x - x0 as f32, y - y0 as f32);
        let corner = |ix: i32, iy: i32, dx: f32, dy: f32| -> f32 {
            let (px, py) = (ix.rem_euclid(period), iy.rem_euclid(period));
            let hash = (px as u32).wrapping_mul(73856093) ^ (py as u32).wrapping_mul(19349663) ^ (period as u32).wrapping_mul(83492791);
            let g = gradients[(hash % 4096) as usize];
            g[0] * dx + g[1] * dy
        };
        let sx = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
        let sy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
        let a = corner(x0, y0, fx, fy);
        let b = corner(x0 + 1, y0, fx - 1.0, fy);
        let c = corner(x0, y0 + 1, fx, fy - 1.0);
        let d = corner(x0 + 1, y0 + 1, fx - 1.0, fy - 1.0);
        let top = a + (b - a) * sx;
        top + (c + (d - c) * sx - top) * sy
    };
    let fbm = |x: f32, y: f32| -> f32 {
        let mut sum = 0.0;
        let mut amp = 0.5;
        let mut period = PERIOD;
        let (mut fx, mut fy) = (x, y);
        for _ in 0..4 {
            sum += gradient_noise(fx, fy, period) * amp;
            amp *= 0.5;
            fx *= 2.0;
            fy *= 2.0;
            period *= 2;
        }
        sum
    };
    let mut out = vec![0f32; NOISE_SIZE * NOISE_SIZE];
    let n = NOISE_SIZE as f32;
    for y in 0..NOISE_SIZE {
        for x in 0..NOISE_SIZE {
            let (u, v) = (x as f32 / n * PERIOD as f32, y as f32 / n * PERIOD as f32);
            let wx = fbm(u + 1.7, v + 9.2);
            let wy = fbm(u + 8.3, v + 2.8);
            let value = fbm(u + wx * 4.0, v + wy * 4.0);
            out[y * NOISE_SIZE + x] = clamp01(0.5 + value * 1.25);
        }
    }
    out
}
