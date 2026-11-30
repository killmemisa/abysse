//! Frame-by-frame rendering without a window: raw BGRA on standard output, for FFmpeg to make a video of.
//! The clock is virtual, so a recording shows every frame the window would show, and none is lost.

use std::io::Write;
use std::sync::Arc;

use crate::compose::Compositor;
use crate::gfx::{add, blend, Color};
use crate::preview::{script, Player, Step, SCENES};
use crate::scene::{Scene, Shared, WINDOW_H, WINDOW_W};
use crate::Options;

/// The concept's page around the window, and its Windows 11 corner.
const CANVAS_W: f32 = 1080.0;
const CANVAS_H: f32 = 720.0;
const CORNER: f32 = 8.0;

pub fn run(o: &Options) -> i32 {
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
    }
    let names: Vec<String> = match &o.scene {
        Some(name) => vec![name.clone()],
        None => SCENES.iter().map(|s| s.to_string()).collect(),
    };
    let mut out = std::io::stdout().lock();
    let scale = o.dpi.unwrap_or(96) as f32 / 96.0;
    let mut mismatches = 0u64;
    let mut frames = 0u64;
    for name in &names {
        let Some(mut script) = script(name) else {
            eprintln!("No such scene: {name}");
            return 2;
        };
        if o.reduced == Some(true) {
            script.params.reduced = true;
        }
        let shared = Arc::new(Shared::new(&script.params.dir, script.params.desktop));
        let hue = script.params.hue;
        let mut scene = match Scene::new(script.params, shared.clone(), scale) {
            Ok(scene) => scene,
            Err(error) => {
                eprintln!("{error}");
                return 3;
            }
        };
        let (w, h) = scene.device_size();
        let mut px = vec![0xFF00_0000u32; (w * h) as usize];
        let mut check = vec![0u32; (w * h) as usize];
        let mut compositor = Compositor::new(w, h, scale, hue, 0.0);
        let mut canvas = Canvas::new(w, h, scale);
        let mut player = Player::new(script.steps);
        let total = (script.length * o.fps).round() as i64;
        scene.start_clock(0.0);
        let mut bytes = Vec::new();
        for k in 0..total {
            let t = k as f64 / o.fps;
            player.due(t, |step| match step {
                Step::Ev(event) => scene.event(event.clone()),
                Step::Pointer(x, y) => scene.set_pointer(*x, *y),
            });
            shared.effects.lock().unwrap().clear();
            scene.advance(t);
            compositor.frame(&mut scene, t, &mut px);
            frames += 1;
            if o.verify {
                compositor.full_repaint(&scene, &mut check);
                let differing = px.iter().zip(check.iter()).filter(|(a, b)| a != b).count();
                if differing > 0 {
                    mismatches += 1;
                    eprintln!("{name}: frame {k} differs from a full repaint in {differing} pixels");
                }
                continue;
            }
            let ms = t * 1000.0;
            if ms < o.from_ms || ms > o.to_ms {
                continue;
            }
            if o.canvas {
                canvas.put(&px);
                write_pixels(&mut out, &canvas.px, &mut bytes);
            } else {
                write_pixels(&mut out, &px, &mut bytes);
            }
        }
    }
    let _ = out.flush();
    if o.verify {
        eprintln!("{frames} frames checked, {mismatches} differ");
        return if mismatches == 0 { 0 } else { 1 };
    }
    0
}

fn write_pixels(out: &mut impl Write, px: &[u32], bytes: &mut Vec<u8>) {
    bytes.clear();
    bytes.reserve(px.len() * 4);
    for p in px {
        bytes.extend_from_slice(&p.to_le_bytes());
    }
    let _ = out.write_all(bytes);
}

/// The window on the concept's page: rounded corners and a soft shadow, as Windows 11 would give it.
struct Canvas {
    w: i32,
    h: i32,
    win_w: i32,
    win_h: i32,
    left: i32,
    top: i32,
    corner: Vec<u8>,
    corner_size: i32,
    /// The hairline Windows 11 draws around a window, following its corners: (window pixel, strength).
    line: Vec<(i32, i32, u32)>,
    back: Vec<u32>,
    px: Vec<u32>,
}

impl Canvas {
    fn new(win_w: i32, win_h: i32, scale: f32) -> Self {
        let w = (CANVAS_W * scale).round() as i32;
        let h = (CANVAS_H * scale).round() as i32;
        let left = ((w - win_w) / 2).max(0);
        let top = ((h - win_h) / 2).max(0);
        let mut back = vec![0u32; (w * h) as usize];
        let shadow_cx = left as f32 + win_w as f32 / 2.0;
        let shadow_cy = top as f32 + win_h as f32 / 2.0 + 18.0 * scale;
        let (hw, hh) = (WINDOW_W * scale / 2.0, WINDOW_H * scale / 2.0);
        let reach = 58.0 * scale;
        for y in 0..h {
            for x in 0..w {
                // radial-gradient(120% 120% at 30% 20%, #1d1a24, #0b0a0e 70%)
                let u = (x as f32 / w as f32 - 0.3) / 1.2;
                let v = (y as f32 / h as f32 - 0.2) / 1.2;
                let t = ((u * u + v * v).sqrt() / 0.7).clamp(0.0, 1.0);
                let c = Color::rgb(0x1d, 0x1a, 0x24).mix(Color::rgb(0x0b, 0x0a, 0x0e), t);
                let qx = (x as f32 + 0.5 - shadow_cx).abs() - hw;
                let qy = (y as f32 + 0.5 - shadow_cy).abs() - hh;
                let dist = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0);
                let shade = (1.0 - (dist / reach).clamp(0.0, 1.0)).powi(2) * 0.62;
                back[(y * w + x) as usize] = blend(0xFF00_0000 | c.0, 0, (shade * 256.0) as u32);
            }
        }
        let corner_size = (CORNER * scale).ceil() as i32 + 1;
        let r = CORNER * scale;
        let mut corner = vec![255u8; (corner_size * corner_size) as usize];
        for y in 0..corner_size {
            for x in 0..corner_size {
                let dx = r - (x as f32 + 0.5);
                let dy = r - (y as f32 + 0.5);
                let d = if dx > 0.0 && dy > 0.0 { (dx * dx + dy * dy).sqrt() - r } else { -1.0 };
                corner[(y * corner_size + x) as usize] = (((0.5 - d).clamp(0.0, 1.0)) * 255.0) as u8;
            }
        }
        let mut line = Vec::new();
        let (half_w, half_h) = (win_w as f32 / 2.0, win_h as f32 / 2.0);
        for y in 0..win_h {
            for x in 0..win_w {
                if x > corner_size && x < win_w - 1 - corner_size && y > 0 && y < win_h - 1 {
                    continue;
                }
                let qx = (x as f32 + 0.5 - half_w).abs() - (half_w - r);
                let qy = (y as f32 + 0.5 - half_h).abs() - (half_h - r);
                let d = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - r;
                let strength = (1.0 - (d + 0.5).abs()).clamp(0.0, 1.0);
                if strength > 0.0 {
                    line.push((x, y, (strength * 0.09 * 255.0) as u32));
                }
            }
        }
        Canvas { w, h, win_w, win_h, left, top, corner, corner_size, line, px: back.clone(), back }
    }

    fn put(&mut self, window: &[u32]) {
        self.px.copy_from_slice(&self.back);
        let (ww, wh) = (self.win_w, self.win_h);
        for y in 0..wh {
            let from = (y * ww) as usize;
            let to = ((y + self.top) * self.w + self.left) as usize;
            self.px[to..to + ww as usize].copy_from_slice(&window[from..from + ww as usize]);
        }
        let cs = self.corner_size;
        for y in 0..cs {
            for x in 0..cs {
                let a = self.corner[(y * cs + x) as usize] as u32;
                if a == 255 {
                    continue;
                }
                for (wx, wy) in [(x, y), (ww - 1 - x, y), (x, wh - 1 - y), (ww - 1 - x, wh - 1 - y)] {
                    let i = (wy * ww + wx) as usize;
                    let c = window[i];
                    let target = ((wy + self.top) * self.w + wx + self.left) as usize;
                    self.px[target] = blend(self.back[target], c, a + (a >> 7));
                }
            }
        }
        for &(x, y, g) in &self.line {
            let i = ((y + self.top) * self.w + x + self.left) as usize;
            self.px[i] = add(self.px[i], g, g, g);
        }
        let _ = self.h;
    }
}
