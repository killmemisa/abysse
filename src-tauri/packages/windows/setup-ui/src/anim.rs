//! Time curves. Everything on screen is a pure function of the clock, so a recording is reproducible.

pub fn clamp01(v: f32) -> f32 {
    v.clamp(0.0, 1.0)
}

pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

pub fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp01((x - a) / (b - a));
    t * t * (3.0 - 2.0 * t)
}

/// The app's `--ui-ease`: cubic-bezier(0.22, 1, 0.36, 1).
pub fn ui_ease(t: f32) -> f32 {
    const X1: f32 = 0.22;
    const Y1: f32 = 1.0;
    const X2: f32 = 0.36;
    const Y2: f32 = 1.0;
    let t = clamp01(t);
    if t <= 0.0 || t >= 1.0 {
        return t;
    }
    let curve = |a: f32, b: f32, s: f32| 3.0 * (1.0 - s) * (1.0 - s) * s * a + 3.0 * (1.0 - s) * s * s * b + s * s * s;
    let slope = |a: f32, b: f32, s: f32| 3.0 * (1.0 - s) * (1.0 - s) * a + 6.0 * (1.0 - s) * s * (b - a) + 3.0 * s * s * (1.0 - b);
    let mut s = t;
    for _ in 0..6 {
        let dx = slope(X1, X2, s);
        if dx.abs() < 1e-4 {
            break;
        }
        s = clamp01(s - (curve(X1, X2, s) - t) / dx);
    }
    curve(Y1, Y2, s)
}

/// Gathering motion: starts slowly, ends fast, for what collapses into a point.
pub fn ease_in(t: f32) -> f32 {
    let t = clamp01(t);
    t * t * t
}

pub fn ease_in_out(t: f32) -> f32 {
    let t = clamp01(t);
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        let f = -2.0 * t + 2.0;
        1.0 - f * f * f / 2.0
    }
}

/// A light bounce: about 9% past the target at 240 ms, settled by 600 ms.
pub fn bounce(seconds: f32) -> f32 {
    if seconds <= 0.0 {
        return 0.0;
    }
    1.0 - (-10.0 * seconds).exp() * (13.0 * seconds).cos()
}

/// Eased progress of a tween that started at `start` (seconds) after `delay`, both tween lengths in ms.
pub fn tween(now: f64, start: f64, delay_ms: f32, dur_ms: f32) -> f32 {
    if !start.is_finite() {
        return 0.0;
    }
    ui_ease(((now - start) as f32 * 1000.0 - delay_ms) / dur_ms)
}

/// Linear version of [`tween`].
pub fn ramp(now: f64, start: f64, delay_ms: f32, dur_ms: f32) -> f32 {
    if !start.is_finite() {
        return 0.0;
    }
    clamp01(((now - start) as f32 * 1000.0 - delay_ms) / dur_ms)
}

/// Follows a target with an interruptible exponential, which reads like the ease curve above
/// and can reverse at any moment: hover, press and focus.
#[derive(Clone, Copy, Default)]
pub struct Follow {
    pub value: f32,
    pub target: f32,
}

impl Follow {
    pub fn step(&mut self, dt: f32, tau: f32) {
        if tau <= 0.0 {
            self.value = self.target;
            return;
        }
        self.value += (self.target - self.value) * (1.0 - (-dt / tau).exp());
        if (self.target - self.value).abs() < 0.002 {
            self.value = self.target;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_curve_runs_from_start_to_end_without_going_back() {
        assert_eq!(ui_ease(0.0), 0.0);
        assert_eq!(ui_ease(1.0), 1.0);
        let mut last = 0.0;
        for i in 1..=200 {
            let value = ui_ease(i as f32 / 200.0);
            assert!(value >= last - 1e-4, "{value} after {last}");
            last = value;
        }
        // cubic-bezier(0.22, 1, 0.36, 1) has done most of its way by the middle.
        assert!(ui_ease(0.5) > 0.9);
    }

    #[test]
    fn the_bounce_is_light_and_settles() {
        let peak = (0..120).map(|i| bounce(i as f32 / 200.0)).fold(0.0f32, f32::max);
        assert!(peak > 1.04 && peak < 1.12, "{peak}");
        assert!((bounce(0.8) - 1.0).abs() < 0.01);
    }
}
