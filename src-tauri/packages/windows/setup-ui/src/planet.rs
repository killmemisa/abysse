//! The app's planet as its home screen shows it: a dark globe with dotted continents, lit from the upper
//! left, with the violet limb and haze. It is drawn once per size, and the sky lays it over its mist.

use crate::anim::smoothstep;
use crate::gfx::{hsl_f, IRect};

/// The app globe's land, one bit per degree (see `scripts/build-setup-ui-land.mjs`).
static LAND: &[u8; 8100] = include_bytes!("../assets/land-360x180.bin");

/// Where the planet stands, in logical pixels of the window. The window's lower right corner lies inside
/// the disc: with the limb passing just beside it, a sliver of sky was left in the corner.
pub const CX: f32 = 848.0;
pub const CY: f32 = 330.0;
pub const R: f32 = 300.0;
/// How far the haze reaches past the limb, in logical pixels. It fades out over the outer half, so the
/// edge of the planet's patch never shows on the sky.
const HAZE: f32 = 120.0;
/// The view: the longitude in the middle and how far the north leans toward the viewer, in degrees.
const LON0: f32 = 34.0;
const LAT0: f32 = 22.0;

pub struct Planet {
    rect: IRect,
    w: i32,
    /// Per pixel: the light the planet adds (0x00RRGGBB) and how much of the sky stays behind it (0..=256).
    light: Vec<u32>,
    keep: Vec<u16>,
}

fn land(lat: f32, lon: f32) -> bool {
    let x = ((lon + 180.0).rem_euclid(360.0) as usize).min(359);
    let y = ((90.0 - lat).clamp(0.0, 179.99) as usize).min(179);
    let i = y * 360 + x;
    LAND[i >> 3] & (0x80 >> (i & 7)) != 0
}

fn normalize(x: f32, y: f32, z: f32) -> (f32, f32, f32) {
    let l = (x * x + y * y + z * z).sqrt();
    (x / l, y / l, z / l)
}

fn mix(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

impl Planet {
    pub fn new(win_w: i32, win_h: i32, scale: f32, hue: f32) -> Self {
        let x0 = (((CX - R - HAZE) * scale).floor() as i32).clamp(0, win_w);
        let y0 = (((CY - R - HAZE) * scale).floor() as i32).clamp(0, win_h);
        let x1 = (((CX + R + HAZE) * scale).ceil() as i32).clamp(0, win_w);
        let y1 = (((CY + R + HAZE) * scale).ceil() as i32).clamp(0, win_h);
        let (w, h) = (x1 - x0, y1 - y0);
        let mut light = vec![0u32; (w * h).max(0) as usize];
        let mut keep = vec![256u16; (w * h).max(0) as usize];
        let accent = hsl_f(hue, 1.0, 0.80);
        let haze_color = hsl_f(hue, 0.9, 0.66);
        const OCEAN_DARK: [f32; 3] = [0.016, 0.012, 0.026];
        const OCEAN_LIT: [f32; 3] = [0.060, 0.044, 0.086];
        const LAND_DARK: [f32; 3] = [0.090, 0.070, 0.110];
        const LAND_LIT: [f32; 3] = [0.380, 0.320, 0.430];
        let (cx, cy, r) = (CX * scale, CY * scale, R * scale);
        let (lx, ly, lz) = normalize(-0.72, 0.52, 0.46);
        let flat = (lx * lx + ly * ly).sqrt();
        let (sx_light, sy_light) = (lx / flat, ly / flat);
        let (sin0, cos0) = LAT0.to_radians().sin_cos();
        // A dot covers this share of its degree, like the app's pixel continents.
        const DOT: f32 = 0.34;
        let offsets = [(-0.25f32, -0.25f32), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)];
        for py in 0..h {
            for px in 0..w {
                let fx = (x0 + px) as f32 + 0.5;
                let fy = (y0 + py) as f32 + 0.5;
                let dx = (fx - cx) / r;
                let dy = (cy - fy) / r;
                let d = (dx * dx + dy * dy).sqrt();
                // How much the lit side faces this point of the limb: the app's limb glows most toward the light.
                let side = if d > 0.0 { (0.5 + 0.5 * (dx * sx_light + dy * sy_light) / d).clamp(0.0, 1.0) } else { 0.5 };
                let cover = ((1.0 - d) * r + 0.5).clamp(0.0, 1.0);
                let mut color = [0f32; 3];
                if cover > 0.0 {
                    let (sx, sy) = (dx / d.max(1.0), dy / d.max(1.0));
                    let z = (1.0 - sx * sx - sy * sy).max(0.0).sqrt();
                    let diffuse = (sx * lx + sy * ly + z * lz).max(0.0);
                    let lit = diffuse.powf(0.85);
                    let mut land_share = 0.0;
                    for (ox, oy) in offsets {
                        let qx = (fx + ox - cx) / r;
                        let qy = (cy - fy - oy) / r;
                        let q = qx * qx + qy * qy;
                        if q >= 1.0 {
                            continue;
                        }
                        let qz = (1.0 - q).sqrt();
                        let lat = (qz * sin0 + qy * cos0).clamp(-1.0, 1.0).asin().to_degrees();
                        let lon = LON0 + qx.atan2(qz * cos0 - qy * sin0).to_degrees();
                        if land(lat, lon) && (lon.rem_euclid(1.0) - 0.5).abs() < DOT && (lat.rem_euclid(1.0) - 0.5).abs() < DOT {
                            land_share += 0.25;
                        }
                    }
                    let ocean = mix(OCEAN_DARK, OCEAN_LIT, lit);
                    let ground = mix(LAND_DARK, LAND_LIT, lit);
                    color = mix(ocean, ground, land_share);
                    // The violet limb: strongest at the very edge and on the lit side.
                    let fresnel = (1.0 - z).powf(2.6);
                    let edge = (-(1.0 - d).max(0.0) * r / (1.8 * scale)).exp();
                    let rim = fresnel * (0.30 + 0.85 * side) + edge * (0.25 + 0.75 * side) * 0.9;
                    for ch in 0..3 {
                        color[ch] = (color[ch] + accent[ch] * rim * 0.85) * cover;
                    }
                }
                if d > 1.0 - 2.0 / r {
                    // The haze beyond the limb, in logical pixels from it.
                    let t = ((d - 1.0).max(0.0) * R).max(0.0);
                    let reach = 1.0 - smoothstep(HAZE * 0.5, HAZE, t);
                    let haze = reach * (0.30 + 0.70 * side) * (0.50 * (-t / 9.0).exp() + 0.20 * (-t / 34.0).exp());
                    for ch in 0..3 {
                        color[ch] += haze_color[ch] * haze;
                    }
                }
                let i = (py * w + px) as usize;
                keep[i] = ((1.0 - cover) * 256.0).round() as u16;
                // A little dither keeps the dark gradients free of bands.
                let n = (((x0 + px) as u32).wrapping_mul(73856093) ^ ((y0 + py) as u32).wrapping_mul(19349663)) % 997;
                let n = n as f32 / 997.0 - 0.5;
                let byte = |v: f32| ((v * 255.0 + n).round().clamp(0.0, 255.0)) as u32;
                light[i] = (byte(color[0]) << 16) | (byte(color[1]) << 8) | byte(color[2]);
            }
        }
        Planet { rect: IRect::new(x0, y0, x1, y1), w, light, keep }
    }

    /// Whether a star at this logical point would sit on the planet.
    pub fn hides(x: f32, y: f32) -> bool {
        let (dx, dy) = (x - CX, y - CY);
        dx * dx + dy * dy < (R + 6.0) * (R + 6.0)
    }

    /// Lays the planet over the sky's pixels inside `area`.
    pub fn compose(&self, pixels: &mut [u32], stride: i32, area: IRect) {
        let area = area.intersect(self.rect);
        if area.is_empty() {
            return;
        }
        for y in area.y0..area.y1 {
            let row = (y * stride) as usize;
            let own = ((y - self.rect.y0) * self.w) as usize;
            for x in area.x0..area.x1 {
                let i = own + (x - self.rect.x0) as usize;
                let (keep, add) = (self.keep[i] as u32, self.light[i]);
                if keep == 256 && add == 0 {
                    continue;
                }
                let p = &mut pixels[row + x as usize];
                let c = *p;
                let r = ((((c >> 16) & 0xFF) * keep) >> 8) + ((add >> 16) & 0xFF);
                let g = ((((c >> 8) & 0xFF) * keep) >> 8) + ((add >> 8) & 0xFF);
                let b = (((c & 0xFF) * keep) >> 8) + (add & 0xFF);
                *p = 0xFF00_0000 | (r.min(255) << 16) | (g.min(255) << 8) | b.min(255);
            }
        }
    }
}
