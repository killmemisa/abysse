//! Text and icons, rasterized once by the system's DirectWrite and Direct2D in software mode, then kept
//! as coverage bitmaps. Inter travels inside the program; a character it lacks falls back to a system font.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;

use windows::core::{w, Interface, Ref, Result, BOOL, PCWSTR};
use windows::Win32::Foundation::{E_FAIL, E_INVALIDARG};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_FIGURE_BEGIN_HOLLOW, D2D1_FIGURE_END_CLOSED, D2D1_FIGURE_END_OPEN, D2D1_PIXEL_FORMAT, D2D_SIZE_F,
    D2D1_BEZIER_SEGMENT,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Factory, ID2D1GeometrySink, ID2D1StrokeStyle, D2D1_ARC_SEGMENT, D2D1_ARC_SIZE_LARGE, D2D1_ARC_SIZE_SMALL, D2D1_CAP_STYLE_ROUND,
    D2D1_DASH_STYLE_SOLID, D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT, D2D1_LINE_JOIN_ROUND,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_SOFTWARE, D2D1_RENDER_TARGET_USAGE_NONE, D2D1_STROKE_STYLE_PROPERTIES, D2D1_SWEEP_DIRECTION_CLOCKWISE,
    D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE, D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, IDWriteFontCollectionLoader, IDWriteFontCollectionLoader_Impl, IDWriteFontFile,
    IDWriteFontFileEnumerator, IDWriteFontFileEnumerator_Impl, IDWriteFontFileLoader, IDWriteFontFileLoader_Impl, IDWriteFontFileStream, IDWriteFontFileStream_Impl,
    IDWriteRenderingParams, IDWriteTextLayout, IDWriteTextLayout1, DWRITE_FACTORY_TYPE_ISOLATED, DWRITE_FONT_FEATURE, DWRITE_FONT_FEATURE_TAG_TABULAR_FIGURES,
    DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_LINE_METRICS, DWRITE_PIXEL_GEOMETRY_FLAT,
    DWRITE_RENDERING_MODE_NATURAL_SYMMETRIC, DWRITE_TEXT_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_METRICS, DWRITE_TEXT_RANGE,
    DWRITE_WORD_WRAPPING_NO_WRAP, DWRITE_WORD_WRAPPING_WRAP,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppPBGRA, IWICImagingFactory, WICBitmapCacheOnDemand, WICBitmapDitherTypeNone, WICBitmapInterpolationModeFant,
    WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand, WICRect,
};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows_core::implement;
use windows_numerics::{Matrix3x2, Vector2};

use crate::gfx::{Mask, Sprite};

static FONTS: [&[u8]; 2] = [include_bytes!("../assets/Inter-Text-400.ttf"), include_bytes!("../assets/Inter-Text-650.ttf")];
static LOGO: &[u8] = include_bytes!("../assets/logo-72.png");

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Font {
    Text400,
    Text650,
}

impl Font {
    fn family(self) -> PCWSTR {
        match self {
            Font::Text400 => w!("Abysse Inter Text 400"),
            Font::Text650 => w!("Abysse Inter Text 650"),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Style {
    /// Dark text on a light shape: DirectWrite's contrast correction depends on the color of the text.
    pub dark: bool,
    pub font: Font,
    /// Logical pixels.
    pub size: f32,
    /// In em, like CSS letter-spacing.
    pub tracking: f32,
    pub tabular: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct StyleKey(Font, u32, i32, bool, u32, bool, bool);

/// How a text longer than its width goes on: not at all, or wrapped in lines centered or flush left.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Wrap {
    No,
    Center(f32),
    Left(f32),
}

impl Wrap {
    fn width(self) -> Option<f32> {
        match self {
            Wrap::No => None,
            Wrap::Center(w) | Wrap::Left(w) => Some(w),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Icon {
    Download,
    Open,
    Folder,
    Disk,
    Minimize,
    Close,
    Trash,
    Desktop,
    Info,
    Layers,
}

impl Icon {
    fn paths(self) -> &'static [&'static str] {
        match self {
            Icon::Download => &["M12 4v12", "m6 11 6 6 6-6", "M19 21H5"],
            Icon::Open => &["M7 17 17 7", "M8 7h9v9"],
            Icon::Folder => &["M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"],
            Icon::Disk => &["M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0Z", "M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6", "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"],
            Icon::Minimize => &["M6 12h12"],
            Icon::Close => &["M18 6 6 18", "M6 6l12 12"],
            Icon::Trash => &["M4 7h16", "M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2", "M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"],
            Icon::Desktop => &["M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", "M8 20h8", "M12 16v4"],
            Icon::Info => &["M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18Z", "M12 11v5", "M12 8h.01"],
            Icon::Layers => &["m12 3 9 5-9 5-9-5 9-5Z", "m3 13 9 5 9-5"],
        }
    }
}

#[implement(IDWriteFontFileStream)]
struct FontStream {
    data: &'static [u8],
}

impl IDWriteFontFileStream_Impl for FontStream_Impl {
    fn ReadFileFragment(&self, start: *mut *mut c_void, offset: u64, size: u64, context: *mut *mut c_void) -> Result<()> {
        let end = offset.checked_add(size).ok_or(E_INVALIDARG)?;
        if end > self.data.len() as u64 {
            return Err(E_FAIL.into());
        }
        unsafe {
            *start = self.data.as_ptr().add(offset as usize) as *mut c_void;
            *context = std::ptr::null_mut();
        }
        Ok(())
    }
    fn ReleaseFileFragment(&self, _context: *mut c_void) {}
    fn GetFileSize(&self) -> Result<u64> {
        Ok(self.data.len() as u64)
    }
    fn GetLastWriteTime(&self) -> Result<u64> {
        Ok(0)
    }
}

#[implement(IDWriteFontFileLoader)]
struct FontLoader;

impl IDWriteFontFileLoader_Impl for FontLoader_Impl {
    fn CreateStreamFromKey(&self, key: *const c_void, size: u32) -> Result<IDWriteFontFileStream> {
        if size != 4 {
            return Err(E_INVALIDARG.into());
        }
        let index = unsafe { *(key as *const u32) } as usize;
        let data = *FONTS.get(index).ok_or(E_INVALIDARG)?;
        Ok(FontStream { data }.into())
    }
}

#[implement(IDWriteFontFileEnumerator)]
struct FontEnumerator {
    factory: IDWriteFactory,
    loader: IDWriteFontFileLoader,
    index: Cell<i32>,
}

impl IDWriteFontFileEnumerator_Impl for FontEnumerator_Impl {
    fn MoveNext(&self) -> Result<BOOL> {
        let next = self.index.get() + 1;
        self.index.set(next);
        Ok(BOOL::from((next as usize) < FONTS.len()))
    }
    fn GetCurrentFontFile(&self) -> Result<IDWriteFontFile> {
        let key = self.index.get() as u32;
        unsafe { self.factory.CreateCustomFontFileReference(&key as *const u32 as *const c_void, 4, &self.loader) }
    }
}

#[implement(IDWriteFontCollectionLoader)]
struct CollectionLoader {
    loader: IDWriteFontFileLoader,
}

impl IDWriteFontCollectionLoader_Impl for CollectionLoader_Impl {
    fn CreateEnumeratorFromKey(&self, factory: Ref<IDWriteFactory>, _key: *const c_void, _size: u32) -> Result<IDWriteFontFileEnumerator> {
        let factory = factory.ok()?.clone();
        Ok(FontEnumerator { factory, loader: self.loader.clone(), index: Cell::new(-1) }.into())
    }
}

/// Rasterizes for one scale. Bitmaps are numbered; the numbers stay valid until [`Assets::rescale`].
pub struct Assets {
    dwrite: IDWriteFactory,
    d2d: ID2D1Factory,
    wic: IWICImagingFactory,
    collection: IDWriteFontCollection,
    params: IDWriteRenderingParams,
    stroke: ID2D1StrokeStyle,
    pub scale: f32,
    pub masks: Vec<Mask>,
    pub sprites: Vec<Sprite>,
    text: HashMap<StyleKey, HashMap<String, u32>>,
    /// Layout is asked for at every frame and takes tens of microseconds: once per text is enough.
    widths: RefCell<HashMap<StyleKey, HashMap<String, f32>>>,
    heights: RefCell<HashMap<StyleKey, HashMap<String, f32>>>,
    icons: HashMap<(Icon, u32, u32), u32>,
    logos: HashMap<u32, (u32, u32)>,
}

impl Assets {
    pub fn new(scale: f32) -> Result<Self> {
        unsafe {
            let dwrite: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_ISOLATED)?;
            let loader: IDWriteFontFileLoader = FontLoader.into();
            dwrite.RegisterFontFileLoader(&loader)?;
            let collection_loader: IDWriteFontCollectionLoader = CollectionLoader { loader: loader.clone() }.into();
            dwrite.RegisterFontCollectionLoader(&collection_loader)?;
            let key = 0u32;
            let collection = dwrite.CreateCustomFontCollection(&collection_loader, &key as *const u32 as *const c_void, 4)?;
            let d2d: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let wic: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let params = dwrite.CreateCustomRenderingParams(1.8, 0.5, 0.0, DWRITE_PIXEL_GEOMETRY_FLAT, DWRITE_RENDERING_MODE_NATURAL_SYMMETRIC)?;
            let stroke = d2d.CreateStrokeStyle(
                &D2D1_STROKE_STYLE_PROPERTIES {
                    startCap: D2D1_CAP_STYLE_ROUND,
                    endCap: D2D1_CAP_STYLE_ROUND,
                    dashCap: D2D1_CAP_STYLE_ROUND,
                    lineJoin: D2D1_LINE_JOIN_ROUND,
                    miterLimit: 10.0,
                    dashStyle: D2D1_DASH_STYLE_SOLID,
                    dashOffset: 0.0,
                },
                None,
            )?;
            Ok(Assets {
                dwrite,
                d2d,
                wic,
                collection,
                params,
                stroke,
                scale,
                masks: Vec::new(),
                sprites: Vec::new(),
                text: HashMap::new(),
                widths: RefCell::new(HashMap::new()),
                heights: RefCell::new(HashMap::new()),
                icons: HashMap::new(),
                logos: HashMap::new(),
            })
        }
    }

    pub fn rescale(&mut self, scale: f32) {
        self.scale = scale;
        self.masks.clear();
        self.sprites.clear();
        self.text.clear();
        self.widths.borrow_mut().clear();
        self.heights.borrow_mut().clear();
        self.icons.clear();
        self.logos.clear();
    }

    fn layout(&self, text: &str, style: &Style, wrap: Wrap) -> Result<IDWriteTextLayout> {
        let wide: Vec<u16> = text.encode_utf16().collect();
        let px = style.size * self.scale;
        unsafe {
            let format = self.dwrite.CreateTextFormat(
                style.font.family(),
                &self.collection,
                DWRITE_FONT_WEIGHT_NORMAL,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                px,
                w!("ru-ru"),
            )?;
            format.SetWordWrapping(if wrap.width().is_some() { DWRITE_WORD_WRAPPING_WRAP } else { DWRITE_WORD_WRAPPING_NO_WRAP })?;
            format.SetTextAlignment(if matches!(wrap, Wrap::Center(_)) { DWRITE_TEXT_ALIGNMENT_CENTER } else { DWRITE_TEXT_ALIGNMENT_LEADING })?;
            let layout = self.dwrite.CreateTextLayout(&wide, &format, wrap.width().map(|w| w * self.scale).unwrap_or(16000.0), 16000.0)?;
            let range = DWRITE_TEXT_RANGE { startPosition: 0, length: wide.len() as u32 };
            if style.tracking != 0.0 {
                let spaced: IDWriteTextLayout1 = layout.cast()?;
                spaced.SetCharacterSpacing(0.0, style.tracking * px, 0.0, range)?;
            }
            if style.tabular {
                let typography = self.dwrite.CreateTypography()?;
                typography.AddFontFeature(DWRITE_FONT_FEATURE { nameTag: DWRITE_FONT_FEATURE_TAG_TABULAR_FIGURES, parameter: 1 })?;
                layout.SetTypography(&typography, range)?;
            }
            Ok(layout)
        }
    }

    /// Width of the text in logical pixels.
    pub fn measure(&self, text: &str, style: &Style) -> f32 {
        let key = style_key(style, Wrap::No);
        if let Some(found) = self.widths.borrow().get(&key).and_then(|m| m.get(text)) {
            return *found;
        }
        let Ok(layout) = self.layout(text, style, Wrap::No) else { return 0.0 };
        let mut metrics = DWRITE_TEXT_METRICS::default();
        unsafe {
            if layout.GetMetrics(&mut metrics).is_err() {
                return 0.0;
            }
        }
        let width = metrics.widthIncludingTrailingWhitespace / self.scale;
        self.widths.borrow_mut().entry(key).or_default().insert(text.to_string(), width);
        width
    }

    /// Height of the lines of a text wrapped to a width, in logical pixels.
    pub fn height(&self, text: &str, style: &Style, wrap: Wrap) -> f32 {
        let key = style_key(style, wrap);
        if let Some(found) = self.heights.borrow().get(&key).and_then(|m| m.get(text)) {
            return *found;
        }
        let Ok(layout) = self.layout(text, style, wrap) else { return 0.0 };
        let mut metrics = DWRITE_TEXT_METRICS::default();
        unsafe {
            if layout.GetMetrics(&mut metrics).is_err() {
                return 0.0;
            }
        }
        let height = metrics.height / self.scale;
        self.heights.borrow_mut().entry(key).or_default().insert(text.to_string(), height);
        height
    }

    /// The number of a bitmap of this text.
    pub fn text(&mut self, text: &str, style: &Style, wrap: Wrap) -> u32 {
        let key = style_key(style, wrap);
        if let Some(found) = self.text.get(&key).and_then(|m| m.get(text)) {
            return *found;
        }
        let mask = self.render_text(text, style, wrap).unwrap_or_else(|_| Mask { w: 1, h: 1, data: vec![0], baseline: 0.0, left: 0.0, advance: 0.0, pad_top: 0.0, box_h: 0.0 });
        let id = self.masks.len() as u32;
        self.masks.push(mask);
        self.text.entry(key).or_default().insert(text.to_string(), id);
        id
    }

    fn render_text(&self, text: &str, style: &Style, wrap: Wrap) -> Result<Mask> {
        let layout = self.layout(text, style, wrap)?;
        unsafe {
            let mut metrics = DWRITE_TEXT_METRICS::default();
            layout.GetMetrics(&mut metrics)?;
            let overhang = layout.GetOverhangMetrics()?;
            let mut line = [DWRITE_LINE_METRICS::default(); 16];
            let mut lines = 0u32;
            layout.GetLineMetrics(Some(&mut line), &mut lines)?;
            let pad_x = (overhang.left.max(overhang.right).max(0.0)).ceil() as i32 + 2;
            let pad_y = (overhang.top.max(overhang.bottom).max(0.0)).ceil() as i32 + 2;
            let box_w = wrap.width().map(|w| w * self.scale).unwrap_or(metrics.widthIncludingTrailingWhitespace);
            let w = box_w.ceil() as i32 + pad_x * 2;
            let h = metrics.height.ceil() as i32 + pad_y * 2;
            let mut mask = self.draw_mask(w, h, style.dark, |target, brush| {
                target.DrawTextLayout(Vector2 { X: pad_x as f32, Y: pad_y as f32 }, &layout, brush, D2D1_DRAW_TEXT_OPTIONS_NONE);
                Ok(())
            })?;
            mask.baseline = (pad_y as f32 + line[0].baseline).round();
            mask.left = pad_x as f32;
            mask.advance = metrics.widthIncludingTrailingWhitespace;
            mask.pad_top = pad_y as f32;
            mask.box_h = metrics.height;
            Ok(mask)
        }
    }

    fn draw_mask(
        &self,
        w: i32,
        h: i32,
        dark: bool,
        draw: impl FnOnce(&windows::Win32::Graphics::Direct2D::ID2D1RenderTarget, &windows::Win32::Graphics::Direct2D::ID2D1SolidColorBrush) -> Result<()>,
    ) -> Result<Mask> {
        let (w, h) = (w.max(1), h.max(1));
        unsafe {
            let bitmap = self.wic.CreateBitmap(w as u32, h as u32, &GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnDemand)?;
            let target = self.d2d.CreateWicBitmapRenderTarget(
                &bitmap,
                &D2D1_RENDER_TARGET_PROPERTIES {
                    r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
                    pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED },
                    dpiX: 96.0,
                    dpiY: 96.0,
                    usage: D2D1_RENDER_TARGET_USAGE_NONE,
                    minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
                },
            )?;
            target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            target.SetTextRenderingParams(&self.params);
            let shade = if dark { 0.0 } else { 1.0 };
            let brush = target.CreateSolidColorBrush(&D2D1_COLOR_F { r: shade, g: shade, b: shade, a: 1.0 }, None)?;
            target.BeginDraw();
            target.Clear(Some(&D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.0 }));
            draw(&target, &brush)?;
            target.EndDraw(None, None)?;
            let mut pixels = vec![0u8; (w * h * 4) as usize];
            bitmap.CopyPixels(&WICRect { X: 0, Y: 0, Width: w, Height: h }, (w * 4) as u32, &mut pixels)?;
            let data = pixels.chunks_exact(4).map(|p| p[3]).collect();
            Ok(Mask { w, h, data, baseline: 0.0, left: 0.0, advance: 0.0, pad_top: 0.0, box_h: 0.0 })
        }
    }

    /// The number of a bitmap of this icon, `size` and `stroke` in logical pixels and the icon's own 24 units.
    pub fn icon(&mut self, icon: Icon, size: f32, stroke: f32) -> u32 {
        let key = (icon, (size * 100.0) as u32, (stroke * 100.0) as u32);
        if let Some(found) = self.icons.get(&key) {
            return *found;
        }
        let mask = self.render_icon(icon, size, stroke).unwrap_or_else(|_| Mask { w: 1, h: 1, data: vec![0], baseline: 0.0, left: 0.0, advance: 0.0, pad_top: 0.0, box_h: 0.0 });
        let id = self.masks.len() as u32;
        self.masks.push(mask);
        self.icons.insert(key, id);
        id
    }

    fn render_icon(&self, icon: Icon, size: f32, stroke: f32) -> Result<Mask> {
        let px = size * self.scale;
        // Even, as whole-pixel icons are: they rest on the pixel grid like in a browser.
        let box_px = (px.ceil() as i32 + 4 + 1) & !1;
        let k = px / 24.0;
        let offset = (box_px as f32 - px) / 2.0;
        unsafe {
            let geometry = self.d2d.CreatePathGeometry()?;
            let sink = geometry.Open()?;
            for path in icon.paths() {
                add_svg_path(&sink, path)?;
            }
            sink.Close()?;
            let stroke_style = self.stroke.clone();
            let mut mask = self.draw_mask(box_px, box_px, false, |target, brush| {
                let matrix = Matrix3x2 { M11: k, M12: 0.0, M21: 0.0, M22: k, M31: offset, M32: offset };
                target.SetTransform(&matrix);
                target.DrawGeometry(&geometry, brush, stroke, &stroke_style);
                Ok(())
            })?;
            mask.advance = box_px as f32;
            Ok(mask)
        }
    }

    /// The window's logo: (number, side in pixels). The picture brings its own rounded plate, so it is drawn whole:
    /// a rounding of its own here would dim the plate's glowing corners.
    pub fn logo(&mut self, size: f32) -> (u32, u32) {
        let side = (size * self.scale).round() as u32;
        if let Some(found) = self.logos.get(&side) {
            return *found;
        }
        let sprite = self.render_logo(side).unwrap_or_else(|_| Sprite { w: side as i32, h: side as i32, data: vec![0; (side * side) as usize] });
        let id = self.sprites.len() as u32;
        self.sprites.push(sprite);
        self.logos.insert(side, (id, side));
        (id, side)
    }

    fn render_logo(&self, side: u32) -> Result<Sprite> {
        unsafe {
            let stream = self.wic.CreateStream()?;
            stream.InitializeFromMemory(LOGO)?;
            let decoder = self.wic.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)?;
            let frame = decoder.GetFrame(0)?;
            let scaler = self.wic.CreateBitmapScaler()?;
            scaler.Initialize(&frame, side, side, WICBitmapInterpolationModeFant)?;
            let converter = self.wic.CreateFormatConverter()?;
            converter.Initialize(&scaler, &GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;
            let mut bytes = vec![0u8; (side * side * 4) as usize];
            converter.CopyPixels(&WICRect { X: 0, Y: 0, Width: side as i32, Height: side as i32 }, side * 4, &mut bytes)?;
            // Premultiplied BGRA bytes as the sprites' 0xAARRGGBB words.
            let data = bytes.chunks_exact(4).map(|p| u32::from_le_bytes([p[0], p[1], p[2], p[3]])).collect();
            Ok(Sprite { w: side as i32, h: side as i32, data })
        }
    }
}

fn style_key(style: &Style, wrap: Wrap) -> StyleKey {
    let width = wrap.width().map(|w| (w * 10.0) as u32).unwrap_or(0);
    StyleKey(style.font, (style.size * 100.0) as u32, (style.tracking * 10000.0) as i32, style.tabular, width, style.dark, matches!(wrap, Wrap::Left(_)))
}

/// Enough of the SVG path language for the icons of the concept.
fn add_svg_path(sink: &ID2D1GeometrySink, d: &str) -> Result<()> {
    let bytes = d.as_bytes();
    let mut i = 0usize;
    let mut command = b'M';
    let (mut x, mut y) = (0f32, 0f32);
    let (mut start_x, mut start_y) = (0f32, 0f32);
    let (mut control_x, mut control_y) = (0f32, 0f32);
    let mut open = false;
    let mut last_cubic = false;

    fn number(bytes: &[u8], i: &mut usize) -> f32 {
        while *i < bytes.len() && (bytes[*i] == b' ' || bytes[*i] == b',') {
            *i += 1;
        }
        let begin = *i;
        if *i < bytes.len() && bytes[*i] == b'-' {
            *i += 1;
        }
        let mut dot = false;
        while *i < bytes.len() && (bytes[*i].is_ascii_digit() || (bytes[*i] == b'.' && !dot)) {
            dot |= bytes[*i] == b'.';
            *i += 1;
        }
        std::str::from_utf8(&bytes[begin..*i]).unwrap_or("0").parse().unwrap_or(0.0)
    }

    unsafe {
        while i < bytes.len() {
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b',') {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            if bytes[i].is_ascii_alphabetic() {
                command = bytes[i];
                i += 1;
                if command == b'Z' || command == b'z' {
                    if open {
                        sink.EndFigure(D2D1_FIGURE_END_CLOSED);
                        open = false;
                    }
                    x = start_x;
                    y = start_y;
                    continue;
                }
            }
            let relative = command.is_ascii_lowercase();
            let (base_x, base_y) = if relative { (x, y) } else { (0.0, 0.0) };
            let upper = command.to_ascii_uppercase();
            let mut cubic = false;
            match upper {
                b'M' => {
                    let (nx, ny) = (number(bytes, &mut i) + base_x, number(bytes, &mut i) + base_y);
                    if open {
                        sink.EndFigure(D2D1_FIGURE_END_OPEN);
                    }
                    sink.BeginFigure(Vector2 { X: nx, Y: ny }, D2D1_FIGURE_BEGIN_HOLLOW);
                    open = true;
                    x = nx;
                    y = ny;
                    start_x = nx;
                    start_y = ny;
                    command = if relative { b'l' } else { b'L' };
                }
                b'L' => {
                    x = number(bytes, &mut i) + base_x;
                    y = number(bytes, &mut i) + base_y;
                    sink.AddLine(Vector2 { X: x, Y: y });
                }
                b'H' => {
                    x = number(bytes, &mut i) + base_x;
                    sink.AddLine(Vector2 { X: x, Y: y });
                }
                b'V' => {
                    y = number(bytes, &mut i) + base_y;
                    sink.AddLine(Vector2 { X: x, Y: y });
                }
                b'C' | b'S' => {
                    let (x1, y1) = if upper == b'C' {
                        (number(bytes, &mut i) + base_x, number(bytes, &mut i) + base_y)
                    } else if last_cubic {
                        (2.0 * x - control_x, 2.0 * y - control_y)
                    } else {
                        (x, y)
                    };
                    let (x2, y2) = (number(bytes, &mut i) + base_x, number(bytes, &mut i) + base_y);
                    let (nx, ny) = (number(bytes, &mut i) + base_x, number(bytes, &mut i) + base_y);
                    sink.AddBezier(&D2D1_BEZIER_SEGMENT { point1: Vector2 { X: x1, Y: y1 }, point2: Vector2 { X: x2, Y: y2 }, point3: Vector2 { X: nx, Y: ny } });
                    control_x = x2;
                    control_y = y2;
                    x = nx;
                    y = ny;
                    cubic = true;
                }
                b'A' => {
                    let (rx, ry) = (number(bytes, &mut i), number(bytes, &mut i));
                    let rotation = number(bytes, &mut i);
                    let large = number(bytes, &mut i) != 0.0;
                    let sweep = number(bytes, &mut i) != 0.0;
                    let (nx, ny) = (number(bytes, &mut i) + base_x, number(bytes, &mut i) + base_y);
                    sink.AddArc(&D2D1_ARC_SEGMENT {
                        point: Vector2 { X: nx, Y: ny },
                        size: D2D_SIZE_F { width: rx, height: ry },
                        rotationAngle: rotation,
                        sweepDirection: if sweep { D2D1_SWEEP_DIRECTION_CLOCKWISE } else { D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE },
                        arcSize: if large { D2D1_ARC_SIZE_LARGE } else { D2D1_ARC_SIZE_SMALL },
                    });
                    x = nx;
                    y = ny;
                }
                _ => return Err(E_INVALIDARG.into()),
            }
            last_cubic = cubic;
        }
        if open {
            sink.EndFigure(D2D1_FIGURE_END_OPEN);
        }
    }
    Ok(())
}
