//! The window of the Abysse installer and uninstaller. NSIS stays the engine: it starts this program only
//! when run by hand, tells it what happens, and reads back what the user chose. See `installer.nsi`.
#![cfg_attr(not(test), windows_subsystem = "windows")]

mod anim;
mod compose;
mod gfx;
mod i18n;
mod planet;
mod preview;
mod record;
mod scene;
mod sky;
mod stats;
mod text;
mod window;

pub struct Options {
    pub own_border: bool,
    pub uninstall: bool,
    pub version: String,
    pub dir: String,
    pub size_mb: u32,
    pub desktop: bool,
    pub fresh: bool,
    pub data: u8,
    pub data_folder: String,
    pub dir_fixed: bool,
    pub auto: bool,
    pub restart: bool,
    pub lang: u32,
    pub product: String,
    pub token: String,
    pub parent: u32,
    pub dpi: Option<u32>,
    pub reduced: Option<bool>,
    pub remote: bool,
    pub no_activate: bool,
    pub topmost: bool,
    pub position: Option<(i32, i32)>,
    pub stats: Option<String>,
    pub stats_seconds: Option<f64>,
    pub preview: bool,
    pub scene: Option<String>,
    pub record: bool,
    pub canvas: bool,
    /// Frames per second of a recording's clock: 90 is what the window shows on a 180 Hz display.
    pub fps: f64,
    pub from_ms: f64,
    pub to_ms: f64,
    pub verify: bool,
    pub backdrop: bool,
    pub failed_at_start: Option<String>,
    /// For a check: the window behaves as if moved to a monitor of this DPI after this many seconds.
    pub dpi_change: Option<(f64, u32)>,
}

fn parse_options() -> Options {
    let mut o = Options {
        own_border: false,
        uninstall: false,
        version: env!("CARGO_PKG_VERSION").to_string(),
        dir: String::new(),
        size_mb: 0,
        desktop: true,
        fresh: true,
        data: 0,
        data_folder: String::new(),
        dir_fixed: false,
        auto: false,
        restart: false,
        lang: 1033,
        product: String::new(),
        token: String::new(),
        parent: 0,
        dpi: None,
        reduced: None,
        remote: false,
        no_activate: false,
        topmost: false,
        position: None,
        stats: None,
        stats_seconds: None,
        preview: false,
        scene: None,
        record: false,
        canvas: false,
        fps: 60.0,
        from_ms: 0.0,
        to_ms: f64::INFINITY,
        verify: false,
        backdrop: false,
        failed_at_start: None,
        dpi_change: None,
    };
    let mut args = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned());
    while let Some(arg) = args.next() {
        let mut next = || args.next().unwrap_or_default();
        match arg.as_str() {
            "--mode" => o.uninstall = next() == "uninstall",
            "--own-border" => o.own_border = true,
            "--version" => o.version = next(),
            "--dir" => o.dir = next(),
            "--size-mb" => o.size_mb = next().parse().unwrap_or(0),
            "--desktop" => o.desktop = next() != "0",
            "--fresh" => o.fresh = next() != "0",
            "--data" => o.data = next().parse().unwrap_or(0),
            "--data-folder" => o.data_folder = next(),
            "--dir-fixed" => o.dir_fixed = true,
            "--auto" => o.auto = true,
            "--restart" => o.restart = true,
            "--lang" => o.lang = next().parse().unwrap_or(1033),
            "--product" => o.product = next(),
            "--token" => o.token = next(),
            "--parent" => o.parent = next().parse().unwrap_or(0),
            "--failed" => o.failed_at_start = Some(next()),
            "--dpi" => o.dpi = next().parse().ok(),
            "--reduced-motion" => o.reduced = Some(true),
            "--remote" => o.remote = true,
            "--no-activate" => o.no_activate = true,
            "--topmost" => o.topmost = true,
            "--position" => {
                let value = next();
                let mut parts = value.split(',').filter_map(|v| v.parse::<i32>().ok());
                if let (Some(x), Some(y)) = (parts.next(), parts.next()) {
                    o.position = Some((x, y));
                }
            }
            "--stats" => o.stats = Some(next()),
            "--stats-seconds" => o.stats_seconds = next().parse().ok(),
            "--preview" => o.preview = true,
            "--scene" => o.scene = Some(next()),
            "--record" => o.record = true,
            "--canvas" => o.canvas = true,
            "--fps" => o.fps = next().parse::<f64>().unwrap_or(60.0).clamp(1.0, 1000.0),
            "--from-ms" => o.from_ms = next().parse().unwrap_or(0.0),
            "--to-ms" => o.to_ms = next().parse().unwrap_or(f64::INFINITY),
            "--verify-repaint" => o.verify = true,
            "--backdrop" => o.backdrop = true,
            "--dpi-change" => {
                let value = next();
                if let Some((seconds, dpi)) = value.split_once(':') {
                    if let (Ok(seconds), Ok(dpi)) = (seconds.parse(), dpi.parse()) {
                        o.dpi_change = Some((seconds, dpi));
                    }
                }
            }
            _ => {}
        }
    }
    o
}

fn main() {
    let options = parse_options();
    i18n::set_language(options.lang);
    i18n::set_product(&options.product);
    let code = if options.record || options.verify { record::run(&options) } else { window::run(options) };
    std::process::exit(code);
}
