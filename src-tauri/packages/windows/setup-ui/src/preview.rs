//! The preview: every state and error, played without installing anything, in a real window (`--preview`)
//! or frame by frame into a video (`--record`).

use crate::scene::{
    Elem, Event, Params, STAGE_CANCELLING, STAGE_EXTRACT, STAGE_PREWARM, STAGE_WEBVIEW_INSTALLED, STAGE_WEBVIEW_INSTALLING, STAGE_WEBVIEW_PRESENT,
};

pub enum Step {
    Ev(Event),
    Pointer(f32, f32),
}

pub struct Script {
    pub params: Params,
    pub steps: Vec<(f64, Step)>,
    pub length: f64,
}

pub const SCENES: [&str; 23] = [
    "appear-and-hover",
    "keyboard",
    "install",
    "install-steps",
    "update-steps",
    "update-auto",
    "install-webview2",
    "folder-errors",
    "webview2-error",
    "write-error",
    "close-confirm",
    "cancel",
    "close-over-existing",
    "uninstall",
    "uninstall-close",
    "uninstall-confirm",
    "uninstall-note",
    "uninstall-kept-elsewhere",
    "update",
    "update-running",
    "uninstall-error",
    "reduced-motion",
    "paths",
];

const NONEMPTY: &str = "The folder already holds other files. Choose an empty folder or an existing installation.";
const NO_SPACE: &str = "Not enough free space on the selected drive.";
pub const WEBVIEW_FAILED: &str = "Microsoft Edge WebView2 Runtime could not be installed, and Abysse cannot start without it. Installed files were not changed.
Connect to the internet and run setup again, or install WebView2 from the Microsoft site.";
const WRITE_FAILED: &str = "Could not replace all Abysse files. Retry this installer.";
const DATA_FOLDER: &str = "%APPDATA%\\local.abysse.desktop";
/// What installer.nsi sends in these cases (appRunningInstall, appRunningRemove, profilePreserved).
const RUNNING: (&str, &str, &str) = (
    "Abysse is running. Close it: right-click its icon in the tray and choose Exit. Then run setup again.",
    "Abysse сейчас запущена. Закройте её: правый клик по значку в трее → «Выход». Затем запустите установку снова.",
    "Abysse 正在运行。请先关闭它：右键单击托盘中的图标，选择“退出”，然后重新运行安装程序。",
);
const STILL_RUNNING: (&str, &str, &str) = (
    "Abysse is running. Close it before uninstalling: right-click its icon in the tray and choose Exit. Then run the uninstall again.",
    "Abysse сейчас запущена. Перед удалением её нужно закрыть: правый клик по значку в трее → «Выход». Затем запустите удаление снова.",
    "Abysse 正在运行。卸载前请先关闭它：右键单击托盘中的图标，选择“退出”，然后重新运行卸载。",
);
const KEPT_ELSEWHERE: (&str, &str, &str) = (
    "Abysse was uninstalled. Your subscriptions, modules and settings stay in %APPDATA%\\local.abysse.desktop.",
    "Abysse удалена. Подписки, модули и настройки остались в папке %APPDATA%\\local.abysse.desktop.",
    "Abysse 已卸载。您的订阅、模块和设置仍保留在 %APPDATA%\\local.abysse.desktop 中。",
);

fn params(uninstall: bool) -> Params {
    Params {
        own_border: false,
        uninstall,
        version: "1.0.0".to_string(),
        dir: "D:\\Apps\\Abysse".to_string(),
        size_mb: 912,
        desktop: !uninstall,
        hue: 288.0,
        reduced: false,
        fresh: true,
        data: if uninstall { 1 } else { 0 },
        data_folder: DATA_FOLDER.to_string(),
        dir_fixed: false,
        auto: false,
        restart: false,
    }
}

struct Builder {
    steps: Vec<(f64, Step)>,
    t: f64,
    seed: u32,
}

impl Builder {
    fn new() -> Self {
        Builder { steps: Vec::new(), t: 0.0, seed: 0x7A31_44D5 }
    }
    fn wait(&mut self, seconds: f64) -> &mut Self {
        self.t += seconds;
        self
    }
    fn ev(&mut self, event: Event) -> &mut Self {
        self.steps.push((self.t, Step::Ev(event)));
        self
    }
    fn pointer(&mut self, from: (f32, f32), to: (f32, f32), seconds: f64) -> &mut Self {
        let n = (seconds * 30.0) as i32;
        for i in 0..=n {
            let k = i as f32 / n.max(1) as f32;
            self.steps.push((self.t + i as f64 / 30.0, Step::Pointer(from.0 + (to.0 - from.0) * k, from.1 + (to.1 - from.1) * k)));
        }
        self.t += seconds;
        self
    }
    fn random(&mut self) -> f32 {
        self.seed = self.seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.seed >> 8) as f32 / 16777216.0
    }
    /// Reports the way a real extraction does: small steps every now and then, with a pause at a large file.
    fn progress(&mut self, from: f32, to: f32, seconds: f64) -> &mut Self {
        let end = self.t + seconds;
        let mut value = from;
        let total = to - from;
        while self.t < end {
            let pause = if self.random() < 0.06 { 0.45 + self.random() as f64 * 0.5 } else { 0.05 + self.random() as f64 * 0.12 };
            self.t += pause;
            let share = (pause / seconds) as f32;
            value = (value + total * share).min(to);
            self.steps.push((self.t, Step::Ev(Event::Progress((value * 10000.0) as u32))));
        }
        self.steps.push((self.t, Step::Ev(Event::Progress((to * 10000.0) as u32))));
        self
    }
    fn done(self, params: Params, tail: f64) -> Script {
        let length = self.t + tail;
        Script { params, steps: self.steps, length }
    }
}

pub fn script(name: &str) -> Option<Script> {
    let mut b = Builder::new();
    Some(match name {
        "appear-and-hover" => {
            b.wait(1.6);
            b.pointer((0.5, -0.4), (0.0, 0.1), 0.5);
            b.ev(Event::Hot(Elem::Primary)).wait(1.1);
            b.ev(Event::Down(Elem::Primary)).wait(0.28);
            b.ev(Event::Up).wait(0.7);
            b.ev(Event::Hot(Elem::None)).wait(0.7);
            b.pointer((0.0, 0.1), (-0.5, 0.75), 0.4);
            b.ev(Event::Hot(Elem::Folder)).wait(0.7);
            b.ev(Event::Hot(Elem::Toggle)).wait(0.4);
            b.ev(Event::Click(Elem::Toggle)).wait(0.7);
            b.ev(Event::Click(Elem::Toggle)).wait(0.7);
            b.ev(Event::Hot(Elem::None));
            b.pointer((-0.5, 0.75), (0.9, -0.9), 0.6);
            b.ev(Event::Hot(Elem::Minimize)).wait(0.5);
            b.ev(Event::Hot(Elem::Close)).wait(0.7);
            b.ev(Event::Hot(Elem::None));
            b.done(params(false), 2.5)
        }
        "keyboard" => {
            b.wait(1.2);
            b.ev(Event::KeyboardMode(true)).ev(Event::Focus(Elem::Primary)).wait(1.0);
            b.ev(Event::Focus(Elem::Folder)).wait(0.9);
            b.ev(Event::Focus(Elem::Toggle)).wait(0.9);
            b.ev(Event::Click(Elem::Toggle)).wait(0.7);
            b.ev(Event::Click(Elem::Toggle)).wait(0.7);
            b.ev(Event::Focus(Elem::Minimize)).wait(0.7);
            b.ev(Event::Focus(Elem::Close)).wait(0.7);
            b.ev(Event::Focus(Elem::Primary)).wait(1.0);
            b.done(params(false), 0.6)
        }
        "install" => {
            b.wait(1.4);
            b.ev(Event::Hot(Elem::Primary)).wait(0.6);
            b.ev(Event::Down(Elem::Primary)).wait(0.14);
            b.ev(Event::Up).ev(Event::Hot(Elem::None)).wait(0.05);
            b.ev(Event::Begin).wait(0.02);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0));
            // NSIS counts its own first steps too: a few percent arrive before the files begin.
            b.progress(0.0, 0.03, 1.2);
            b.ev(Event::Stage(STAGE_EXTRACT, 1));
            b.wait(0.4);
            b.progress(0.03, 1.0, 11.0);
            b.wait(0.45);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(3.0);
            b.ev(Event::Done(String::new())).wait(2.4);
            b.ev(Event::Hot(Elem::Primary)).wait(0.9);
            b.ev(Event::Hot(Elem::Secondary)).wait(0.7);
            b.ev(Event::Hot(Elem::None));
            b.done(params(false), 1.2)
        }
        "install-steps" => {
            // What installer.nsi really reports, timed as a fresh installation of 1.0.12 in the test VM went: before
            // its first file NSIS unpacks its whole archive (4 s with no report), then the files take a sixth of a
            // second, then the service 1.3 s.
            b.wait(1.4);
            b.ev(Event::Click(Elem::Primary)).wait(0.03);
            b.ev(Event::Begin).ev(Event::Progress(100)).ev(Event::Progress(300)).ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(1.83);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(4.06);
            b.ev(Event::Progress(600)).wait(0.03);
            b.ev(Event::Progress(2770)).wait(0.05);
            b.ev(Event::Progress(4260)).wait(0.05);
            b.ev(Event::Progress(6230)).wait(0.03);
            b.ev(Event::Progress(8200)).ev(Event::Stage(STAGE_PREWARM, 0)).wait(1.31);
            b.ev(Event::Progress(9400)).wait(0.4);
            b.ev(Event::Done(String::new()));
            b.done(params(false), 2.4)
        }
        "update-steps" => {
            // An update over 1.0.11 with its service running, timed as in the test VM: replacing the service takes
            // 25.6 s after the last file.
            let mut p = params(false);
            p.fresh = false;
            p.dir_fixed = true;
            b.wait(1.4);
            b.ev(Event::Click(Elem::Primary)).wait(0.03);
            b.ev(Event::Begin).ev(Event::Progress(100)).ev(Event::Progress(300)).ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(1.52);
            b.ev(Event::Stage(STAGE_EXTRACT, 0)).wait(4.0);
            b.ev(Event::Progress(600)).wait(0.1);
            b.ev(Event::Progress(2770)).wait(0.06);
            b.ev(Event::Progress(4260)).wait(0.08);
            b.ev(Event::Progress(6230)).wait(0.08);
            b.ev(Event::Progress(8200)).ev(Event::Stage(STAGE_PREWARM, 0)).wait(25.56);
            b.ev(Event::Progress(9400)).wait(0.29);
            b.ev(Event::Done(String::new()));
            b.done(p, 2.4)
        }
        "update-auto" => {
            // The app's own update (/P /UPDATE): the window starts at work, asks nothing and ends without buttons,
            // until setup closes it. Timed as the update from 1.0.11 in the test VM, the service step shortened.
            let mut p = params(false);
            p.fresh = false;
            p.dir_fixed = true;
            p.auto = true;
            p.restart = true;
            b.wait(0.05);
            b.ev(Event::Begin).ev(Event::Progress(100)).ev(Event::Progress(300)).ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(1.52);
            b.ev(Event::Stage(STAGE_EXTRACT, 0)).wait(4.0);
            b.ev(Event::Progress(600)).wait(0.1);
            b.ev(Event::Progress(2770)).wait(0.06);
            b.ev(Event::Progress(4260)).wait(0.08);
            b.ev(Event::Progress(6230)).wait(0.08);
            b.ev(Event::Progress(8200)).ev(Event::Stage(STAGE_PREWARM, 0)).wait(6.0);
            b.ev(Event::Progress(9400)).wait(0.29);
            b.ev(Event::Done(String::new()));
            b.done(p, 5.0)
        }
        "install-webview2" => {
            b.wait(1.2);
            b.ev(Event::Begin).wait(0.2);
            b.ev(Event::Stage(STAGE_WEBVIEW_INSTALLING, 0)).wait(4.4);
            b.ev(Event::Stage(STAGE_WEBVIEW_INSTALLED, 0)).wait(0.2);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 1.0, 6.0);
            b.wait(0.45);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(1.6);
            b.ev(Event::Done(String::new()));
            b.done(params(false), 2.5)
        }
        "folder-errors" => {
            b.wait(1.2);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::FolderError(NONEMPTY.to_string())).wait(2.4);
            b.ev(Event::FolderPicked("E:\\Abysse".to_string())).wait(0.7);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::FolderError(NO_SPACE.to_string())).wait(2.2);
            b.ev(Event::FolderPicked("G:\\Программы\\Abysse".to_string())).wait(0.7);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::FolderError(crate::i18n::pick(RUNNING).to_string())).wait(2.2);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::Begin);
            b.done(params(false), 1.4)
        }
        "webview2-error" => {
            b.wait(1.0);
            b.ev(Event::Begin).wait(0.2);
            b.ev(Event::Stage(STAGE_WEBVIEW_INSTALLING, 0)).wait(2.6);
            b.ev(Event::Failed { text: WEBVIEW_FAILED.to_string(), link: true }).wait(1.6);
            b.ev(Event::Hot(Elem::Link)).wait(0.7);
            b.ev(Event::Hot(Elem::Primary)).wait(0.7);
            b.ev(Event::Hot(Elem::None));
            b.done(params(false), 1.0)
        }
        "write-error" => {
            b.wait(1.0);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 0.42, 3.0);
            b.wait(0.2);
            b.ev(Event::Failed { text: WRITE_FAILED.to_string(), link: false });
            b.done(params(false), 2.6)
        }
        "close-confirm" => {
            b.wait(1.0);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 0.35, 2.4);
            b.ev(Event::CloseRequest);
            b.progress(0.35, 0.5, 1.3);
            b.ev(Event::Hot(Elem::DialogLeave));
            b.progress(0.5, 0.56, 0.5);
            b.ev(Event::Hot(Elem::DialogStay));
            b.progress(0.56, 0.62, 0.5);
            b.ev(Event::Click(Elem::DialogStay)).ev(Event::Hot(Elem::None));
            b.progress(0.62, 1.0, 2.2);
            b.wait(0.4);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(0.8);
            b.ev(Event::CloseRequest).wait(1.6);
            b.ev(Event::Click(Elem::DialogStay)).wait(0.8);
            b.ev(Event::Done(String::new()));
            b.done(params(false), 2.4)
        }
        "cancel" => {
            b.wait(1.0);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 0.45, 2.6);
            b.ev(Event::CloseRequest).wait(1.2);
            b.ev(Event::Hot(Elem::DialogLeave)).wait(0.5);
            b.ev(Event::Click(Elem::DialogLeave)).ev(Event::Hot(Elem::None)).wait(0.1);
            b.ev(Event::Stage(STAGE_CANCELLING, 0)).wait(2.4);
            b.done(params(false), 0.2)
        }
        "close-over-existing" => {
            // Over an existing version: before the files change it can stop, while they change it cannot.
            let mut p = params(false);
            p.fresh = false;
            b.wait(1.0);
            b.ev(Event::Begin).wait(0.2);
            b.ev(Event::Stage(STAGE_WEBVIEW_INSTALLING, 0)).wait(1.6);
            b.ev(Event::CloseRequest).wait(2.0);
            b.ev(Event::Click(Elem::DialogStay)).wait(0.8);
            b.ev(Event::Stage(STAGE_WEBVIEW_INSTALLED, 0)).wait(0.1);
            b.ev(Event::Stage(STAGE_EXTRACT, 0)).wait(0.3);
            b.progress(0.0, 0.4, 2.4);
            b.ev(Event::CloseRequest);
            b.progress(0.4, 0.55, 1.2);
            b.ev(Event::Hot(Elem::DialogStay));
            b.progress(0.55, 0.62, 0.6);
            b.ev(Event::Click(Elem::DialogStay)).ev(Event::Hot(Elem::None));
            b.progress(0.62, 1.0, 2.2);
            b.wait(0.4);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(1.0);
            b.ev(Event::Done(String::new()));
            b.done(p, 2.4)
        }
        "uninstall" => {
            b.wait(1.5);
            b.ev(Event::Hot(Elem::Primary)).wait(0.5);
            b.ev(Event::Down(Elem::Primary)).wait(0.14);
            b.ev(Event::Up).ev(Event::Hot(Elem::None)).wait(0.05);
            b.ev(Event::Begin).wait(2.0);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.35);
            b.progress(0.0, 1.0, 4.5);
            b.wait(0.45);
            b.ev(Event::Done(crate::i18n::fill(crate::i18n::tr().removed_kept, crate::i18n::product(), "")));
            b.done(params(true), 2.8)
        }
        "uninstall-close" => {
            b.wait(1.2);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 0)).wait(0.35);
            b.progress(0.0, 0.3, 1.4);
            b.ev(Event::CloseRequest);
            b.progress(0.3, 0.6, 2.0);
            b.ev(Event::Click(Elem::DialogStay));
            b.progress(0.6, 1.0, 1.6);
            b.wait(0.45);
            b.ev(Event::Done(crate::i18n::fill(crate::i18n::tr().removed_deleted, crate::i18n::product(), "")));
            b.done(params(true), 2.4)
        }
        "uninstall-confirm" => {
            // The data choice switched on: the confirmation stays visibly different from the plain one.
            b.wait(1.6);
            b.ev(Event::Hot(Elem::Toggle)).wait(0.5);
            b.ev(Event::Click(Elem::Toggle)).wait(1.4);
            b.done(params(true), 0.4)
        }
        "uninstall-note" => {
            let mut p = params(true);
            p.data = 2;
            b.wait(2.2);
            b.done(p, 0.4)
        }
        "uninstall-kept-elsewhere" => {
            // Without a grant the data stays: the end says where, on as many lines as it takes.
            let mut p = params(true);
            p.data = 2;
            b.wait(1.2);
            b.ev(Event::Begin).wait(0.4);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 1.0, 2.0);
            b.wait(0.45);
            b.ev(Event::Done(crate::i18n::pick(KEPT_ELSEWHERE).to_string()));
            b.done(p, 2.4)
        }
        "update" => {
            let mut p = params(false);
            p.fresh = false;
            p.dir_fixed = true;
            b.wait(2.0);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::Begin).wait(0.2);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 0)).wait(0.3);
            b.progress(0.0, 1.0, 3.0);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(1.0);
            b.ev(Event::Done(String::new()));
            b.done(p, 2.4)
        }
        "update-running" => {
            // Over a running version: setup waits a few seconds for it to exit, then says how to close it.
            let mut p = params(false);
            p.fresh = false;
            p.dir_fixed = true;
            b.wait(1.0);
            b.ev(Event::Click(Elem::Primary)).wait(0.06);
            b.ev(Event::Begin).wait(0.2);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(1.2);
            b.ev(Event::Failed { text: crate::i18n::pick(RUNNING).to_string(), link: false });
            b.done(p, 2.6)
        }
        "uninstall-error" => {
            b.wait(0.0);
            b.ev(Event::Failed { text: crate::i18n::pick(STILL_RUNNING).to_string(), link: false });
            b.done(params(true), 2.6)
        }
        "reduced-motion" => {
            let mut p = params(false);
            p.reduced = true;
            b.wait(1.2);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 1.0, 4.0);
            b.wait(0.4);
            b.ev(Event::Stage(STAGE_PREWARM, 0)).wait(1.2);
            b.ev(Event::Done(String::new()));
            b.done(p, 2.0)
        }
        "paths" => {
            // A long path is shortened in the middle, and characters Inter lacks come from a system font.
            let mut p = params(false);
            p.dir = "G:\\Программы и файлы\\Очень длинная папка с разными приложениями\\Музыка и видео\\Abysse".to_string();
            b.wait(1.4);
            b.ev(Event::FolderPicked("D:\\应用程序\\مجلد\\Abysse".to_string())).wait(1.4);
            b.ev(Event::Begin).wait(0.05);
            b.ev(Event::Stage(STAGE_WEBVIEW_PRESENT, 0)).wait(0.05);
            b.ev(Event::Stage(STAGE_EXTRACT, 1)).wait(0.3);
            b.progress(0.0, 0.3, 1.0);
            b.done(p, 0.6)
        }
        _ => return None,
    })
}

/// Plays a script against a scene as its clock runs.
pub struct Player {
    pub steps: Vec<(f64, Step)>,
    next: usize,
}

impl Player {
    pub fn new(mut steps: Vec<(f64, Step)>) -> Self {
        steps.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        Player { steps, next: 0 }
    }

    pub fn due(&mut self, t: f64, mut on: impl FnMut(&Step)) {
        while self.next < self.steps.len() && self.steps[self.next].0 <= t {
            on(&self.steps[self.next].1);
            self.next += 1;
        }
    }
}
