//! Frame rate and processor load of a real run, written as JSON when the window closes.

use std::time::Instant;

use windows::Win32::Foundation::FILETIME;
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

pub struct Stats {
    path: String,
    started: Instant,
    last: Option<Instant>,
    intervals: Vec<f32>,
    work: Vec<f32>,
    present: Vec<f32>,
    rects: u64,
    painted: u64,
    /// Frames handed over too late for the refresh they were meant for.
    late_presents: u64,
    cpu_start: f64,
    pub limit: Option<f64>,
    context: String,
    pub vblanks: u32,
    pub vblank_ms: f64,
    pub pacing: &'static str,
    width: i32,
    height: i32,
    pixels_total: u64,
    /// What NSIS and the user did, in ms from the start: the real pauses between the steps of an installation.
    created: Instant,
    events: Vec<(f64, String)>,
}

fn process_cpu_ms() -> f64 {
    let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    unsafe {
        if GetProcessTimes(GetCurrentProcess(), &mut created, &mut exited, &mut kernel, &mut user).is_err() {
            return 0.0;
        }
    }
    let ms = |f: FILETIME| (((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64) as f64 / 10_000.0;
    ms(kernel) + ms(user)
}

impl Stats {
    pub fn new(path: String, limit: Option<f64>, context: String, width: i32, height: i32) -> Self {
        Stats {
            path,
            started: Instant::now(),
            last: None,
            intervals: Vec::with_capacity(64 * 1024),
            work: Vec::with_capacity(64 * 1024),
            present: Vec::with_capacity(64 * 1024),
            rects: 0,
            painted: 0,
            late_presents: 0,
            cpu_start: process_cpu_ms(),
            limit,
            context,
            vblanks: 1,
            vblank_ms: 0.0,
            pacing: "",
            width,
            height,
            pixels_total: 0,
            created: Instant::now(),
            events: Vec::new(),
        }
    }

    /// Starts over, so a measurement leaves out startup.
    pub fn reset(&mut self) {
        self.started = Instant::now();
        self.last = None;
        self.intervals.clear();
        self.work.clear();
        self.present.clear();
        self.rects = 0;
        self.painted = 0;
        self.late_presents = 0;
        self.pixels_total = 0;
        self.cpu_start = process_cpu_ms();
    }

    /// One frame: drawn from `begin` to `drawn`, held, then handed over from `presenting` to `end`.
    #[allow(clippy::too_many_arguments)]
    pub fn frame(&mut self, begin: Instant, drawn: Instant, presenting: Instant, end: Instant, late: bool, painted: u64, rects: usize) {
        self.present.push(end.duration_since(presenting).as_secs_f32() * 1000.0);
        self.rects += rects as u64;
        if let Some(last) = self.last {
            self.intervals.push(begin.duration_since(last).as_secs_f32() * 1000.0);
        }
        self.last = Some(begin);
        self.work.push((drawn.duration_since(begin) + end.duration_since(presenting)).as_secs_f32() * 1000.0);
        self.late_presents += late as u64;
        self.painted += painted;
        self.pixels_total += (self.width * self.height) as u64;
    }

    pub fn event(&mut self, what: String) {
        self.events.push((self.created.elapsed().as_secs_f64() * 1000.0, what));
    }

    pub fn finished(&self) -> bool {
        self.limit.is_some_and(|limit| self.started.elapsed().as_secs_f64() >= limit)
    }

    pub fn write(&mut self) {
        let elapsed = self.started.elapsed().as_secs_f64();
        let cpu = process_cpu_ms() - self.cpu_start;
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
        let quantile = |values: &mut Vec<f32>, q: f64| -> f64 {
            if values.is_empty() {
                return 0.0;
            }
            values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            values[((values.len() - 1) as f64 * q).round() as usize] as f64
        };
        let frames = self.intervals.len();
        let fps = if elapsed > 0.0 { self.work.len() as f64 / elapsed } else { 0.0 };
        let expected = if frames > 0 { self.intervals.iter().map(|v| *v as f64).sum::<f64>() / frames as f64 } else { 0.0 };
        let late = self.intervals.iter().filter(|v| **v as f64 > expected * 1.5).count();
        let (i50, i99, imax) = (quantile(&mut self.intervals, 0.5), quantile(&mut self.intervals, 0.99), quantile(&mut self.intervals, 1.0));
        let (w50, w99, wmax) = (quantile(&mut self.work, 0.5), quantile(&mut self.work, 0.99), quantile(&mut self.work, 1.0));
        let present50 = quantile(&mut self.present, 0.5);
        let rects = if self.work.is_empty() { 0.0 } else { self.rects as f64 / self.work.len() as f64 };
        let share = if self.pixels_total > 0 { self.painted as f64 / self.pixels_total as f64 } else { 0.0 };
        let text = format!(
            "{{\"context\":\"{}\",\"window\":\"{}x{}\",\"seconds\":{:.2},\"frames\":{},\"fps\":{:.2},\"pacing\":\"{}\",\"vblank_ms\":{:.3},\"vblanks_per_frame\":{},\"interval_ms\":{{\"median\":{:.2},\"p99\":{:.2},\"max\":{:.2}}},\"late_frames\":{},\"late_presents\":{},\"work_ms\":{{\"median\":{:.3},\"p99\":{:.3},\"max\":{:.3}}},\"present_ms_median\":{:.3},\"rects_per_frame\":{:.1},\"painted_share\":{:.4},\"cpu_ms\":{:.1},\"cpu_percent_of_one_core\":{:.2},\"cpu_percent_of_machine\":{:.3},\"logical_processors\":{},\"events\":[{}]}}\n",
            self.context,
            self.width,
            self.height,
            elapsed,
            self.work.len(),
            fps,
            self.pacing,
            self.vblank_ms,
            self.vblanks,
            i50,
            i99,
            imax,
            late,
            self.late_presents,
            w50,
            w99,
            wmax,
            present50,
            rects,
            share,
            cpu,
            cpu / (elapsed * 1000.0) * 100.0,
            cpu / (elapsed * 1000.0) * 100.0 / cores as f64,
            cores,
            self.events.iter().map(|(ms, what)| format!("[{ms:.1},\"{what}\"]")).collect::<Vec<_>>().join(","),
        );
        let _ = std::fs::write(&self.path, text);
    }
}
