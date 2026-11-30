//! Software painting. It costs the same on any machine and needs no video card, driver or remote GPU:
//! the window works over RDP and on a virtual machine with the very code that was measured here.
//! Everything is drawn into a 32-bit top-down buffer whose alpha stays 255.

use std::sync::OnceLock;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct IRect {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl IRect {
    pub const fn new(x0: i32, y0: i32, x1: i32, y1: i32) -> Self {
        Self { x0, y0, x1, y1 }
    }
    pub fn is_empty(self) -> bool {
        self.x0 >= self.x1 || self.y0 >= self.y1
    }
    pub fn intersect(self, o: IRect) -> IRect {
        IRect::new(self.x0.max(o.x0), self.y0.max(o.y0), self.x1.min(o.x1), self.y1.min(o.y1))
    }
    pub fn overlaps(self, o: IRect) -> bool {
        !self.intersect(o).is_empty()
    }
    pub fn contains(self, x: i32, y: i32) -> bool {
        x >= self.x0 && x < self.x1 && y >= self.y0 && y < self.y1
    }
    pub fn union(self, o: IRect) -> IRect {
        if self.is_empty() {
            return o;
        }
        if o.is_empty() {
            return self;
        }
        IRect::new(self.x0.min(o.x0), self.y0.min(o.y0), self.x1.max(o.x1), self.y1.max(o.y1))
    }
}

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub const fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Self { x, y, w, h }
    }
    pub fn scaled(self, s: f32) -> Rect {
        Rect::new(self.x * s, self.y * s, self.w * s, self.h * s)
    }
    pub fn lerp(self, o: Rect, t: f32) -> Rect {
        Rect::new(
            self.x + (o.x - self.x) * t,
            self.y + (o.y - self.y) * t,
            self.w + (o.w - self.w) * t,
            self.h + (o.h - self.h) * t,
        )
    }
    pub fn offset(self, dx: f32, dy: f32) -> Rect {
        Rect::new(self.x + dx, self.y + dy, self.w, self.h)
    }
    pub fn grown(self, d: f32) -> Rect {
        Rect::new(self.x - d, self.y - d, self.w + 2.0 * d, self.h + 2.0 * d)
    }
    pub fn outer(self, margin: f32) -> IRect {
        IRect::new(
            (self.x - margin).floor() as i32,
            (self.y - margin).floor() as i32,
            (self.x + self.w + margin).ceil() as i32,
            (self.y + self.h + margin).ceil() as i32,
        )
    }
}

/// 0x00RRGGBB.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Color(pub u32);

impl Color {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Color(((r as u32) << 16) | ((g as u32) << 8) | b as u32)
    }
    pub fn hsl(h: f32, s: f32, l: f32) -> Self {
        let [r, g, b] = hsl_f(h, s, l);
        Color::rgb((r * 255.0).round() as u8, (g * 255.0).round() as u8, (b * 255.0).round() as u8)
    }
    pub fn mix(self, o: Color, t: f32) -> Color {
        let t = t.clamp(0.0, 1.0);
        let m = |a: u32, b: u32| (a as f32 + (b as f32 - a as f32) * t).round() as u32;
        let (a, b) = (self.0, o.0);
        Color((m((a >> 16) & 255, (b >> 16) & 255) << 16) | (m((a >> 8) & 255, (b >> 8) & 255) << 8) | m(a & 255, b & 255))
    }
    pub fn r(self) -> u32 {
        (self.0 >> 16) & 255
    }
    pub fn g(self) -> u32 {
        (self.0 >> 8) & 255
    }
    pub fn b(self) -> u32 {
        self.0 & 255
    }
}

pub fn hsl_f(h: f32, s: f32, l: f32) -> [f32; 3] {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = (h.rem_euclid(360.0)) / 60.0;
    let x = c * (1.0 - (hp.rem_euclid(2.0) - 1.0).abs());
    let (r, g, b) = match hp as i32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    [r + m, g + m, b + m]
}

/// A glyph or icon coverage bitmap, drawn in any color.
pub struct Mask {
    pub w: i32,
    pub h: i32,
    pub data: Vec<u8>,
    /// Distance from the top of the bitmap to the text baseline, and to the left edge of the first glyph.
    pub baseline: f32,
    pub left: f32,
    /// Advance width of the text, without the bitmap's padding.
    pub advance: f32,
    /// Wrapped text: the padding above its first line and the height of its lines, in device pixels.
    pub pad_top: f32,
    pub box_h: f32,
}

/// Premultiplied BGRA.
pub struct Sprite {
    pub w: i32,
    pub h: i32,
    pub data: Vec<u32>,
}

/// One drawing step. The list of them is compared between frames: only what changed is painted again.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Cmd {
    /// A rounded rectangle with an optional border just inside its edge.
    Fill { rect: Rect, radius: f32, color: Color, alpha: f32, border: Color, border_alpha: f32, border_w: f32 },
    /// CSS-like blurred shadow of a rounded rectangle.
    Glow { rect: Rect, radius: f32, sigma: f32, color: Color, alpha: f32 },
    /// The progress line: a horizontal gradient, with a highlight running along it.
    Bar { rect: Rect, color0: Color, color1: Color, alpha: f32, blik_x: f32, blik_w: f32, blik_alpha: f32 },
    /// Soft light added to what is below.
    Radial { cx: f32, cy: f32, radius: f32, color: Color, alpha: f32 },
    Ring { cx: f32, cy: f32, radius: f32, width: f32, color: Color, alpha: f32 },
    Mask { id: u32, x: f32, y: f32, color: Color, alpha: f32 },
    Sprite { id: u32, x: f32, y: f32, alpha: f32 },
    /// The check mark, drawn progressively.
    Check { cx: f32, cy: f32, size: f32, width: f32, progress: f32, color: Color, alpha: f32 },
    /// A plain transparent layer.
    Veil { rect: IRect, color: Color, alpha: f32 },
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Item {
    pub bbox: IRect,
    pub cmd: Cmd,
}

pub struct Frame<'a> {
    pub px: &'a mut [u32],
    pub w: i32,
    pub h: i32,
}

#[inline(always)]
pub fn blend(dst: u32, src: u32, a: u32) -> u32 {
    let drb = dst & 0x00FF_00FF;
    let dg = dst & 0x0000_FF00;
    let srb = src & 0x00FF_00FF;
    let sg = src & 0x0000_FF00;
    let rb = drb.wrapping_add(srb.wrapping_sub(drb).wrapping_mul(a) >> 8) & 0x00FF_00FF;
    let g = dg.wrapping_add(sg.wrapping_sub(dg).wrapping_mul(a) >> 8) & 0x0000_FF00;
    0xFF00_0000 | rb | g
}

#[inline(always)]
pub fn add(dst: u32, r: u32, g: u32, b: u32) -> u32 {
    let nr = (((dst >> 16) & 255) + r).min(255);
    let ng = (((dst >> 8) & 255) + g).min(255);
    let nb = ((dst & 255) + b).min(255);
    0xFF00_0000 | (nr << 16) | (ng << 8) | nb
}

/// Ordered noise that hides the bands of very dark, wide gradients.
pub struct Noise {
    pub table: [u8; 4096],
}

pub fn noise() -> &'static Noise {
    static NOISE: OnceLock<Noise> = OnceLock::new();
    NOISE.get_or_init(|| {
        let mut table = [0u8; 4096];
        for y in 0..64 {
            for x in 0..64 {
                let v = 52.982_918_f32 * (0.067_110_56_f32 * x as f32 + 0.005_837_15_f32 * y as f32).fract();
                table[y * 64 + x] = (v.fract() * 255.99) as u8;
            }
        }
        Noise { table }
    })
}

#[inline(always)]
fn dither(x: i32, y: i32, n: &Noise) -> f32 {
    n.table[((y & 63) as usize) * 64 + (x & 63) as usize] as f32 / 256.0
}

struct ErfTable {
    values: [f32; 1024],
}

const ERF_RANGE: f32 = 4.0;

fn erf_table() -> &'static ErfTable {
    static TABLE: OnceLock<ErfTable> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut values = [0f32; 1024];
        for (i, v) in values.iter_mut().enumerate() {
            let x = (i as f32 / 1023.0 * 2.0 - 1.0) * ERF_RANGE;
            *v = erf(x);
        }
        ErfTable { values }
    })
}

/// Abramowitz and Stegun 7.1.26.
fn erf(x: f32) -> f32 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let x = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * x);
    let y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * (-x * x).exp();
    sign * y
}

#[inline(always)]
fn erf_fast(table: &ErfTable, x: f32) -> f32 {
    if x <= -ERF_RANGE {
        return -1.0;
    }
    if x >= ERF_RANGE {
        return 1.0;
    }
    let idx = (x + ERF_RANGE) / (2.0 * ERF_RANGE) * 1023.0;
    table.values[idx as usize]
}

#[inline(always)]
fn sd_round_rect(px: f32, py: f32, cx: f32, cy: f32, hw: f32, hh: f32, r: f32) -> f32 {
    let qx = (px - cx).abs() - (hw - r);
    let qy = (py - cy).abs() - (hh - r);
    let ax = qx.max(0.0);
    let ay = qy.max(0.0);
    (ax * ax + ay * ay).sqrt() + qx.max(qy).min(0.0) - r
}

/// How far a command can paint, in pixels.
pub fn bounds(cmd: &Cmd, masks: &[Mask], sprites: &[Sprite]) -> IRect {
    match *cmd {
        Cmd::Fill { rect, .. } => rect.outer(1.0),
        Cmd::Glow { rect, sigma, .. } => rect.outer(sigma * 3.0 + 1.0),
        Cmd::Bar { rect, blik_x, blik_w, blik_alpha, .. } => {
            let mut out = rect.outer(1.0);
            if blik_alpha > 0.0 {
                out = out.union(Rect::new(blik_x - blik_w, rect.y, blik_w * 2.0, rect.h).outer(1.0));
            }
            out
        }
        Cmd::Radial { cx, cy, radius, .. } => Rect::new(cx - radius, cy - radius, radius * 2.0, radius * 2.0).outer(1.0),
        Cmd::Ring { cx, cy, radius, width, .. } => {
            let r = radius + width;
            Rect::new(cx - r, cy - r, r * 2.0, r * 2.0).outer(1.0)
        }
        Cmd::Mask { id, x, y, .. } => {
            let m = &masks[id as usize];
            Rect::new(x, y, m.w as f32, m.h as f32).outer(1.0)
        }
        Cmd::Sprite { id, x, y, .. } => {
            let s = &sprites[id as usize];
            Rect::new(x, y, s.w as f32, s.h as f32).outer(1.0)
        }
        Cmd::Check { cx, cy, size, width, .. } => {
            let r = size / 2.0 + width;
            Rect::new(cx - r, cy - r, r * 2.0, r * 2.0).outer(1.0)
        }
        Cmd::Veil { rect, .. } => rect,
    }
}

pub fn paint(f: &mut Frame, item: &Item, clip: IRect, masks: &[Mask], sprites: &[Sprite]) {
    let area = item.bbox.intersect(clip).intersect(IRect::new(0, 0, f.w, f.h));
    if area.is_empty() {
        return;
    }
    match item.cmd {
        Cmd::Fill { rect, radius, color, alpha, border, border_alpha, border_w } => {
            paint_fill(f, area, rect, radius, color, alpha, border, border_alpha, border_w)
        }
        Cmd::Glow { rect, radius, sigma, color, alpha } => paint_glow(f, area, rect, radius, sigma, color, alpha),
        Cmd::Bar { rect, color0, color1, alpha, blik_x, blik_w, blik_alpha } => {
            paint_bar(f, area, rect, color0, color1, alpha, blik_x, blik_w, blik_alpha)
        }
        Cmd::Radial { cx, cy, radius, color, alpha } => paint_radial(f, area, cx, cy, radius, color, alpha),
        Cmd::Ring { cx, cy, radius, width, color, alpha } => paint_ring(f, area, cx, cy, radius, width, color, alpha),
        Cmd::Mask { id, x, y, color, alpha } => paint_mask(f, area, &masks[id as usize], x, y, color, alpha),
        Cmd::Sprite { id, x, y, alpha } => paint_sprite(f, area, &sprites[id as usize], x, y, alpha),
        Cmd::Check { cx, cy, size, width, progress, color, alpha } => paint_check(f, area, cx, cy, size, width, progress, color, alpha),
        Cmd::Veil { color, alpha, .. } => paint_veil(f, area, color, alpha),
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_fill(f: &mut Frame, area: IRect, rect: Rect, radius: f32, color: Color, alpha: f32, border: Color, border_alpha: f32, border_w: f32) {
    let (hw, hh) = (rect.w / 2.0, rect.h / 2.0);
    let (cx, cy) = (rect.x + hw, rect.y + hh);
    let r = radius.min(hw).min(hh).max(0.0);
    let fill_a = alpha * 256.0;
    let border_a = border_alpha * 256.0;
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let px = (area.x0 + i as i32) as f32 + 0.5;
            let dist = sd_round_rect(px, py, cx, cy, hw, hh, r);
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let mut out = blend(*d, color.0, (cov * fill_a) as u32);
            if border_a > 0.0 {
                let ring = cov - (0.5 - (dist + border_w)).clamp(0.0, 1.0);
                if ring > 0.0 {
                    out = blend(out, border.0, (ring * border_a) as u32);
                }
            }
            *d = out;
        }
    }
}

fn paint_glow(f: &mut Frame, area: IRect, rect: Rect, radius: f32, sigma: f32, color: Color, alpha: f32) {
    let table = erf_table();
    let n = noise();
    let (hw, hh) = (rect.w / 2.0, rect.h / 2.0);
    let (cx, cy) = (rect.x + hw, rect.y + hh);
    let r = radius.min(hw).min(hh).max(0.0);
    let s = 1.0 / (sigma.max(0.01) * std::f32::consts::SQRT_2);
    // The thickness of the shape decides how bright its blur can get: a thin line glows much less than a pill.
    let thickness = 2.0 * hw.min(hh);
    let a255 = alpha * 255.0;
    // Between the rounded ends the distance depends on the row alone, which saves most of the work on a long shape.
    let (straight_x0, straight_x1) = ((cx - (hw - r)).ceil() as i32, (cx + (hw - r)).floor() as i32);
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        let row_dist = (py - cy).abs() - hh;
        let row_a = 0.5 * (erf_fast(table, (row_dist + thickness) * s) - erf_fast(table, row_dist * s)) * a255;
        let noise_row = &n.table[(y as usize & 63) * 64..(y as usize & 63) * 64 + 64];
        for (i, d) in row.iter_mut().enumerate() {
            let x = area.x0 + i as i32;
            let a = if x >= straight_x0 && x < straight_x1 {
                row_a
            } else {
                let dist = sd_round_rect(x as f32 + 0.5, py, cx, cy, hw, hh, r);
                0.5 * (erf_fast(table, (dist + thickness) * s) - erf_fast(table, dist * s)) * a255
            };
            let a = a + noise_row[x as usize & 63] as f32 / 256.0;
            if a < 1.0 {
                continue;
            }
            *d = blend(*d, color.0, (a as u32 + 1).min(256));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_bar(f: &mut Frame, area: IRect, rect: Rect, color0: Color, color1: Color, alpha: f32, blik_x: f32, blik_w: f32, blik_alpha: f32) {
    let (hw, hh) = (rect.w / 2.0, rect.h / 2.0);
    let (cx, cy) = (rect.x + hw, rect.y + hh);
    let r = hw.min(hh);
    let fill_a = alpha * 256.0;
    let (r0, g0, b0) = (color0.r() as f32, color0.g() as f32, color0.b() as f32);
    let (r1, g1, b1) = (color1.r() as f32, color1.g() as f32, color1.b() as f32);
    let inv_w = 1.0 / rect.w.max(1.0);
    let inv_blik = if blik_w > 0.0 { 1.0 / blik_w } else { 0.0 };
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let px = (area.x0 + i as i32) as f32 + 0.5;
            let dist = sd_round_rect(px, py, cx, cy, hw, hh, r);
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let t = ((px - rect.x) * inv_w).clamp(0.0, 1.0);
            let mut cr = r0 + (r1 - r0) * t;
            let mut cg = g0 + (g1 - g0) * t;
            let mut cb = b0 + (b1 - b0) * t;
            if blik_alpha > 0.0 {
                let u = (px - blik_x) * inv_blik;
                let h = (-u * u).exp() * blik_alpha;
                cr += (255.0 - cr) * h;
                cg += (255.0 - cg) * h;
                cb += (255.0 - cb) * h;
            }
            let c = ((cr as u32) << 16) | ((cg as u32) << 8) | cb as u32;
            *d = blend(*d, c, (cov * fill_a) as u32);
        }
    }
}

fn paint_radial(f: &mut Frame, area: IRect, cx: f32, cy: f32, radius: f32, color: Color, alpha: f32) {
    let n = noise();
    let inv = 1.0 / (radius * radius).max(1.0);
    let (cr, cg, cb) = (color.r() as f32 * alpha, color.g() as f32 * alpha, color.b() as f32 * alpha);
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5 - cy;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let x = area.x0 + i as i32;
            let px = x as f32 + 0.5 - cx;
            let q = 1.0 - (px * px + py * py) * inv;
            if q <= 0.0 {
                continue;
            }
            let v = q * q;
            let noise = dither(x, y, n);
            *d = add(*d, (cr * v + noise) as u32, (cg * v + noise) as u32, (cb * v + noise) as u32);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_ring(f: &mut Frame, area: IRect, cx: f32, cy: f32, radius: f32, width: f32, color: Color, alpha: f32) {
    let a = alpha * 256.0;
    let half = width / 2.0;
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5 - cy;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let px = (area.x0 + i as i32) as f32 + 0.5 - cx;
            let dist = ((px * px + py * py).sqrt() - radius).abs() - half;
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                *d = blend(*d, color.0, (cov * a) as u32);
            }
        }
    }
}

fn paint_mask(f: &mut Frame, area: IRect, m: &Mask, x: f32, y: f32, color: Color, alpha: f32) {
    let a = (alpha * 256.0) as u32;
    if a == 0 {
        return;
    }
    let (ix, iy) = (x.floor() as i32, y.floor() as i32);
    // A resting text is on a whole pixel. Only a moving one is resampled, so that slow motion does not step.
    let fx = ((x - x.floor()) * 16.0).round() as u32;
    let fy = ((y - y.floor()) * 16.0).round() as u32;
    let (ix, fx) = if fx == 16 { (ix + 1, 0) } else { (ix, fx) };
    let (iy, fy) = if fy == 16 { (iy + 1, 0) } else { (iy, fy) };
    let stride = m.w;
    let sample = |sx: i32, sy: i32| -> u32 {
        if sx < 0 || sy < 0 || sx >= m.w || sy >= m.h {
            0
        } else {
            m.data[(sy * stride + sx) as usize] as u32
        }
    };
    for dy in area.y0..area.y1 {
        let sy = dy - iy;
        if sy < -1 || sy > m.h {
            continue;
        }
        let start = (dy * f.w + area.x0) as usize;
        let end = (dy * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        if fx == 0 && fy == 0 {
            if sy < 0 || sy >= m.h {
                continue;
            }
            for (i, d) in row.iter_mut().enumerate() {
                let sx = area.x0 + i as i32 - ix;
                if sx < 0 || sx >= m.w {
                    continue;
                }
                let c = m.data[(sy * stride + sx) as usize] as u32;
                if c != 0 {
                    *d = blend(*d, color.0, ((c + (c >> 7)) * a) >> 8);
                }
            }
        } else {
            for (i, d) in row.iter_mut().enumerate() {
                let sx = area.x0 + i as i32 - ix;
                let c00 = sample(sx, sy);
                let c10 = sample(sx - 1, sy);
                let c01 = sample(sx, sy - 1);
                let c11 = sample(sx - 1, sy - 1);
                let top = c01 * (16 - fx) + c11 * fx;
                let bottom = c00 * (16 - fx) + c10 * fx;
                let c = (top * fy + bottom * (16 - fy)) >> 8;
                if c != 0 {
                    *d = blend(*d, color.0, ((c + (c >> 7)) * a) >> 8);
                }
            }
        }
    }
}

fn paint_sprite(f: &mut Frame, area: IRect, s: &Sprite, x: f32, y: f32, alpha: f32) {
    let (ix, iy) = (x.round() as i32, y.round() as i32);
    let ga = (alpha * 256.0) as u32;
    for dy in area.y0..area.y1 {
        let sy = dy - iy;
        if sy < 0 || sy >= s.h {
            continue;
        }
        let start = (dy * f.w + area.x0) as usize;
        let end = (dy * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let sx = area.x0 + i as i32 - ix;
            if sx < 0 || sx >= s.w {
                continue;
            }
            let src = s.data[(sy * s.w + sx) as usize];
            let sa = ((src >> 24) * ga) >> 8;
            if sa == 0 {
                continue;
            }
            let inv = 256 - (sa + (sa >> 7));
            let srb = ((src & 0x00FF_00FF).wrapping_mul(ga) >> 8) & 0x00FF_00FF;
            let sg = ((src & 0x0000_FF00).wrapping_mul(ga) >> 8) & 0x0000_FF00;
            let drb = ((*d & 0x00FF_00FF).wrapping_mul(inv) >> 8) & 0x00FF_00FF;
            let dg = ((*d & 0x0000_FF00).wrapping_mul(inv) >> 8) & 0x0000_FF00;
            *d = 0xFF00_0000 | srb.wrapping_add(drb) | sg.wrapping_add(dg);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_check(f: &mut Frame, area: IRect, cx: f32, cy: f32, size: f32, width: f32, progress: f32, color: Color, alpha: f32) {
    // The icon's path "M20 6 9 17l-5-5", drawn from its short end.
    let u = size / 24.0;
    let point = |x: f32, y: f32| (cx + (x - 12.0) * u, cy + (y - 12.0) * u);
    let (ax, ay) = point(4.0, 12.0);
    let (bx, by) = point(9.0, 17.0);
    let (cx2, cy2) = point(20.0, 6.0);
    let first = ((bx - ax).powi(2) + (by - ay).powi(2)).sqrt();
    let second = ((cx2 - bx).powi(2) + (cy2 - by).powi(2)).sqrt();
    let drawn = (first + second) * progress.clamp(0.0, 1.0);
    if drawn <= 0.0 {
        return;
    }
    let (ex1, ey1) = if drawn < first {
        let t = drawn / first;
        (ax + (bx - ax) * t, ay + (by - ay) * t)
    } else {
        (bx, by)
    };
    let tail = drawn - first;
    let (ex2, ey2) = if tail > 0.0 {
        let t = tail / second;
        (bx + (cx2 - bx) * t, by + (cy2 - by) * t)
    } else {
        (bx, by)
    };
    let half = width / 2.0;
    let a = alpha * 256.0;
    let seg = |px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32| -> f32 {
        let (dx, dy) = (x1 - x0, y1 - y0);
        let len = dx * dx + dy * dy;
        let t = if len > 0.0 { (((px - x0) * dx + (py - y0) * dy) / len).clamp(0.0, 1.0) } else { 0.0 };
        let (qx, qy) = (x0 + dx * t - px, y0 + dy * t - py);
        (qx * qx + qy * qy).sqrt()
    };
    for y in area.y0..area.y1 {
        let py = y as f32 + 0.5;
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        let row = &mut f.px[start..end];
        for (i, d) in row.iter_mut().enumerate() {
            let px = (area.x0 + i as i32) as f32 + 0.5;
            let mut dist = seg(px, py, ax, ay, ex1, ey1);
            if tail > 0.0 {
                dist = dist.min(seg(px, py, bx, by, ex2, ey2));
            }
            let cov = (half + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                *d = blend(*d, color.0, (cov * a) as u32);
            }
        }
    }
}

fn paint_veil(f: &mut Frame, area: IRect, color: Color, alpha: f32) {
    let a = (alpha * 256.0) as u32;
    for y in area.y0..area.y1 {
        let start = (y * f.w + area.x0) as usize;
        let end = (y * f.w + area.x1) as usize;
        for d in f.px[start..end].iter_mut() {
            *d = blend(*d, color.0, a);
        }
    }
}
