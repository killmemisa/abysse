//! Puts a frame together, repainting only what changed since the last one.

use crate::gfx::{self, Cmd, Frame, IRect, Item};
use crate::scene::Scene;
use crate::sky::Sky;

/// Size of a dirty cell, in device pixels.
const CELL: i32 = 16;

pub struct Compositor {
    w: i32,
    h: i32,
    columns: i32,
    rows: i32,
    pub sky: Sky,
    list: Vec<Item>,
    prev: Vec<Item>,
    cells: Vec<bool>,
    pub rects: Vec<IRect>,
    force_full: bool,
    /// Painted pixels of the last frame.
    pub painted: u64,
}

impl Compositor {
    pub fn new(w: i32, h: i32, scale: f32, hue: f32, t: f64) -> Self {
        let columns = (w + CELL - 1) / CELL;
        let rows = (h + CELL - 1) / CELL;
        Compositor {
            w,
            h,
            columns,
            rows,
            sky: Sky::new(w, h, scale, hue, t),
            list: Vec::with_capacity(64),
            prev: Vec::with_capacity(64),
            cells: vec![false; (columns * rows) as usize],
            rects: Vec::with_capacity(128),
            force_full: true,
            painted: 0,
        }
    }

    pub fn invalidate(&mut self) {
        self.force_full = true;
    }

    fn mark(cells: &mut [bool], columns: i32, rows: i32, r: IRect) {
        if r.is_empty() {
            return;
        }
        let x0 = (r.x0 / CELL).clamp(0, columns);
        let x1 = ((r.x1 + CELL - 1) / CELL).clamp(0, columns);
        let y0 = (r.y0 / CELL).clamp(0, rows);
        let y1 = ((r.y1 + CELL - 1) / CELL).clamp(0, rows);
        for y in y0..y1 {
            let row = (y * columns) as usize;
            cells[row + x0 as usize..row + x1 as usize].fill(true);
        }
    }

    /// Produces one frame into `px`. Afterwards `rects` holds what has to reach the screen.
    pub fn frame(&mut self, scene: &mut Scene, now: f64, px: &mut [u32]) {
        scene.build(&mut self.list);
        let (columns, rows) = (self.columns, self.rows);
        let cells = &mut self.cells;
        let pointer = scene.sky_pointer();
        self.sky.still = scene.reduced();
        self.sky.advance(now, pointer, |r| Self::mark(cells, columns, rows, r));

        if self.force_full {
            self.force_full = false;
            self.sky.settle(now, pointer);
            cells.fill(true);
        } else {
            let common = self.list.len().min(self.prev.len());
            for i in 0..common {
                let (old, new) = (&self.prev[i], &self.list[i]);
                if old != new {
                    Self::mark(cells, columns, rows, change_of(old, new));
                }
            }
            for item in self.list[common..].iter().chain(self.prev[common..].iter()) {
                Self::mark(cells, columns, rows, item.bbox);
            }
        }

        self.rects.clear();
        let mut open: Vec<IRect> = Vec::with_capacity(32);
        for y in 0..rows {
            let mut runs: Vec<(i32, i32)> = Vec::with_capacity(8);
            let row = (y * columns) as usize;
            let mut x = 0;
            while x < columns {
                if cells[row + x as usize] {
                    let begin = x;
                    while x < columns && cells[row + x as usize] {
                        x += 1;
                    }
                    runs.push((begin, x));
                } else {
                    x += 1;
                }
            }
            // A run with the same columns as one above just extends it.
            let mut still_open: Vec<IRect> = Vec::with_capacity(open.len());
            for rect in open.drain(..) {
                if let Some(pos) = runs.iter().position(|(a, b)| a * CELL == rect.x0 && (b * CELL).min(self.w) == rect.x1) {
                    runs.swap_remove(pos);
                    still_open.push(IRect::new(rect.x0, rect.y0, rect.x1, ((y + 1) * CELL).min(self.h)));
                } else {
                    self.rects.push(rect);
                }
            }
            open = still_open;
            for (a, b) in runs {
                open.push(IRect::new(a * CELL, y * CELL, (b * CELL).min(self.w), ((y + 1) * CELL).min(self.h)));
            }
        }
        self.rects.append(&mut open);
        cells.fill(false);

        let mut frame = Frame { px, w: self.w, h: self.h };
        self.painted = 0;
        for i in 0..self.rects.len() {
            let rect = self.rects[i];
            self.painted += ((rect.x1 - rect.x0) * (rect.y1 - rect.y0)) as u64;
            self.sky.compose(&mut frame, rect);
            for item in &self.list {
                if item.bbox.overlaps(rect) {
                    gfx::paint(&mut frame, item, rect, &scene.assets.masks, &scene.assets.sprites);
                }
            }
        }
        std::mem::swap(&mut self.list, &mut self.prev);
    }

    /// Paints everything from nothing, for checking the partial repaint against.
    pub fn full_repaint(&mut self, scene: &Scene, px: &mut [u32]) {
        let mut frame = Frame { px, w: self.w, h: self.h };
        let all = IRect::new(0, 0, self.w, self.h);
        self.sky.compose(&mut frame, all);
        for item in &self.prev {
            gfx::paint(&mut frame, item, all, &scene.assets.masks, &scene.assets.sprites);
        }
    }
}

/// What must be repainted when a step changed. A line that only grew repaints near its end: its glow is
/// the most expensive thing on screen, and the rest of it stays as it was.
fn change_of(old: &Item, new: &Item) -> IRect {
    if let (
        Cmd::Glow { rect: a, radius: ra, sigma: sa, color: ca, alpha: aa },
        Cmd::Glow { rect: b, radius: rb, sigma: sb, color: cb, alpha: ab },
    ) = (&old.cmd, &new.cmd)
    {
        if a.x == b.x && a.y == b.y && a.h == b.h && ra == rb && sa == sb && ca == cb && aa == ab {
            let reach = sa * 3.0 + 1.0;
            let (ea, eb) = (a.x + a.w, b.x + b.w);
            let x0 = (ea.min(eb) - reach - ra).floor() as i32;
            let x1 = (ea.max(eb) + reach).ceil() as i32;
            return IRect::new(x0, old.bbox.y0, x1, old.bbox.y1);
        }
    }
    old.bbox.union(new.bbox)
}
