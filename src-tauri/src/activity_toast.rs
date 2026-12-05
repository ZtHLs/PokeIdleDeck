use base64::Engine;
use std::{cell::RefCell, collections::VecDeque, fs, mem::size_of, path::Path, ptr::null_mut};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Webview};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, CreateFontW, CreateRoundRectRgn, DeleteObject, DrawTextW, EndPaint,
            FillRect, GetMonitorInfoW, GetStockObject, InvalidateRect, MonitorFromWindow,
            SelectObject, SetBkMode, SetDCBrushColor, SetTextColor, SetWindowRgn, StretchDIBits,
            BITMAPINFO, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
            ANTIALIASED_QUALITY, DC_BRUSH, DEFAULT_CHARSET, DT_CENTER, DT_END_ELLIPSIS, DT_NOPREFIX,
            DT_SINGLELINE, DT_VCENTER, FW_NORMAL, FW_SEMIBOLD, HDC, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
            PAINTSTRUCT, TRANSPARENT,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::GetDpiForWindow,
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetForegroundWindow,
                KillTimer, RegisterClassW, SetLayeredWindowAttributes, SetTimer, SetWindowPos,
                ShowWindow, UnregisterClassW, HWND_TOPMOST, LWA_ALPHA,
                MA_NOACTIVATE, SW_HIDE, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW,
                WM_LBUTTONDOWN, WM_MOUSEACTIVATE, WM_PAINT, WM_TIMER, WNDCLASSW, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
            },
        },
    },
};

const CLASS: windows_sys::core::PCWSTR = w!("PokeIdleDeckActivityToast");
const DURATION_MS: u32 = 5_000;
const OPACITY: u8 = 255;
const MAX_PENDING: usize = 8;
const LOG_CSS: &str = include_str!("../../dist/deck.css");
const PREFERENCE: &str = "activity-notifications.json";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Category { Capture, Shiny, Purchases, Sales, System }

const CATEGORIES: [Category; 5] = [Category::Capture, Category::Shiny, Category::Purchases, Category::Sales, Category::System];

pub struct Toast {
    pub category: Option<Category>,
    pub account: usize,
    pub title: &'static str,
    pub detail: String,
    pub identity: String,
    pub map: Option<String>,
    pub hunt: Option<String>,
    pub positive: bool,
    pub visual: Option<String>,
}

#[derive(Default)]
struct Overlay {
    window: HWND,
    close: HWND,
    timer: usize,
    categories: Vec<Category>,
    active: Option<Toast>,
    sprite: Option<Sprite>,
    pending: VecDeque<Toast>,
}

thread_local! {
    static OVERLAY: RefCell<Overlay> = RefCell::default();
}

pub fn load_preference(root: &Path) {
    let categories = fs::read(root.join(PREFERENCE)).ok()
        .map_or_else(|| CATEGORIES.to_vec(), |bytes| decode_categories(&bytes));
    OVERLAY.with(|state| state.borrow_mut().categories = categories);
}

fn decode_categories(data: &[u8]) -> Vec<Category> {
    serde_json::from_slice(data).unwrap_or_else(|_| {
        if serde_json::from_slice::<bool>(data).unwrap_or(false) { CATEGORIES.to_vec() } else { Vec::new() }
    })
}

#[tauri::command]
pub async fn activity_notifications(webview: Webview, app: AppHandle, categories: Option<Vec<Category>>) -> Result<Vec<Category>, String> {
    super::require_dashboard(&webview)?;
    let root = super::data_root(&app)?;
    let (send, mut receive) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let result = OVERLAY.with(|state| {
            let mut overlay = state.borrow_mut();
            if let Some(requested) = categories {
                let selected: Vec<_> = CATEGORIES.into_iter().filter(|kind| requested.contains(kind)).collect();
                fs::create_dir_all(&root).map_err(super::message)?;
                let pending = root.join("activity-notifications.tmp");
                fs::write(&pending, serde_json::to_vec(&selected).map_err(super::message)?).map_err(super::message)?;
                fs::rename(&pending, root.join(PREFERENCE)).map_err(super::message)?;
                overlay.pending.retain(|toast| toast.category.is_some_and(|kind| selected.contains(&kind)));
                overlay.categories = selected;
                if overlay.active.as_ref().is_some_and(|toast| !allowed(&overlay, toast)) { show_next(&mut overlay); }
            }
            Ok(overlay.categories.clone())
        });
        let _ = send.try_send(result);
    }).map_err(super::message)?;
    receive.recv().await.ok_or("Não foi possível atualizar as notificações.")?
}

fn allowed(overlay: &Overlay, toast: &Toast) -> bool {
    toast.category.is_some_and(|category| overlay.categories.contains(&category))
}

pub fn enqueue(app: &AppHandle, toast: Toast) {
    let _ = app.run_on_main_thread(move || {
        OVERLAY.with(|state| {
            let mut overlay = state.borrow_mut();
            if !allowed(&overlay, &toast) { return; }
            if overlay.pending.len() >= MAX_PENDING {
                overlay.pending.pop_front();
            }
            overlay.pending.push_back(toast);
            if overlay.active.is_none() {
                show_next(&mut overlay);
            }
        });
    });
}

fn hide(overlay: &mut Overlay) {
    if !overlay.close.is_null() {
        unsafe { ShowWindow(overlay.close, SW_HIDE) };
    }
    if !overlay.window.is_null() {
        unsafe {
            KillTimer(overlay.window, overlay.timer);
            ShowWindow(overlay.window, SW_HIDE);
        }
    }
    overlay.active = None;
    overlay.sprite = None;
}

fn show_next(overlay: &mut Overlay) {
    hide(overlay);
    let Some(toast) = overlay.pending.pop_front() else { return };
    if overlay.window.is_null() {
        overlay.window = create_window();
    }
    let window = overlay.window;
    if !window.is_null() && overlay.close.is_null() {
        overlay.close = unsafe {
            CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, CLASS, w!("Fechar notificação"),
                WS_POPUP, 0, 0, 0, 0, window, null_mut(), GetModuleHandleW(std::ptr::null()), std::ptr::null())
        };
    }
    let rows = usize::from(toast.map.is_some()) + usize::from(toast.hunt.is_some());
    if !window.is_null() && position_window(window, overlay.close, 86 + rows as i32 * 17) {
        overlay.sprite = toast.visual.as_deref().and_then(Sprite::decode);
        overlay.active = Some(toast);
        overlay.timer = overlay.timer.wrapping_add(1).max(1);
        unsafe {
            if SetTimer(window, overlay.timer, DURATION_MS, None) != 0 {
                InvalidateRect(window, std::ptr::null(), 0);
                if !overlay.close.is_null() { InvalidateRect(overlay.close, std::ptr::null(), 0); }
                return;
            }
        }
        hide(overlay);
    }
    overlay.pending.clear();
}

fn create_window() -> HWND {
    unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            lpszClassName: CLASS,
            ..std::mem::zeroed()
        };
        if RegisterClassW(&class) == 0 {
            return null_mut();
        }
        let window = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            CLASS, w!("PokeIdleDECK"), WS_POPUP, 0, 0, 0, 0,
            null_mut(), null_mut(), instance, std::ptr::null(),
        );
        if window.is_null() || SetLayeredWindowAttributes(window, 0, OPACITY, LWA_ALPHA) == 0 {
            if !window.is_null() {
                DestroyWindow(window);
            }
            UnregisterClassW(CLASS, instance);
            return null_mut();
        }
        window
    }
}

fn position_window(window: HWND, close: HWND, logical_height: i32) -> bool {
    unsafe {
        let monitor = MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..std::mem::zeroed()
        };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return false;
        }
        let work = info.rcWork;
        SetWindowPos(window, null_mut(), work.left, work.top, 1, 1, SWP_NOACTIVATE | SWP_NOZORDER);
        let dpi = GetDpiForWindow(window);
        let px = |value| scale(value, dpi);
        let margin = px(18);
        let width = px(370).min(work.right - work.left - margin * 2);
        let height = px(logical_height);
        if width <= px(80) || work.bottom - work.top < height + margin * 2 {
            return false;
        }
        let region = CreateRoundRectRgn(0, 0, width, height, px(20), px(20));
        if !region.is_null() && SetWindowRgn(window, region, 0) == 0 {
            DeleteObject(region);
        }
        let x = work.right - width - margin;
        let y = work.bottom - height - margin;
        if SetWindowPos(window, HWND_TOPMOST, x, y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW) == 0 {
            return false;
        }
        if !close.is_null() {
            SetWindowPos(close, HWND_TOPMOST, x + width - px(34), y + px(8),
                px(26), px(25), SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
        true
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_TIMER | WM_LBUTTONDOWN => {
            OVERLAY.with(|state| {
                let mut overlay = state.borrow_mut();
                let expired = message == WM_TIMER && window == overlay.window && wparam == overlay.timer;
                let dismissed = message == WM_LBUTTONDOWN && window == overlay.close;
                if (expired || dismissed) && overlay.active.is_some() { show_next(&mut overlay); }
            });
            0
        }
        WM_PAINT => {
            let mut paint: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(window, &mut paint);
            OVERLAY.with(|state| {
                if let Ok(overlay) = state.try_borrow() {
                    if let Some(toast) = &overlay.active {
                        if window == overlay.close { draw_close(window, dc); }
                        else { draw(window, dc, toast, overlay.sprite.as_ref()); }
                    }
                }
            });
            EndPaint(window, &paint);
            0
        }
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}

fn scale(value: i32, dpi: u32) -> i32 {
    (value * dpi.max(96) as i32 + 48) / 96
}

unsafe fn draw_close(window: HWND, dc: HDC) {
    let mut rect: RECT = std::mem::zeroed();
    GetClientRect(window, &mut rect);
    let brush = GetStockObject(DC_BRUSH);
    SetDCBrushColor(dc, 0x403124);
    FillRect(dc, &rect, brush);
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, 0xfff4f1);
    let font = CreateFontW(-scale(20, GetDpiForWindow(window)), 0, 0, 0, FW_NORMAL as i32,
        0, 0, 0, DEFAULT_CHARSET as u32, 0, 0, ANTIALIASED_QUALITY as u32, 0, w!("Segoe UI"));
    let previous = if font.is_null() { null_mut() } else { SelectObject(dc, font) };
    DrawTextW(dc, w!("×"), 1, &mut rect, DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_NOPREFIX);
    if !font.is_null() {
        SelectObject(dc, previous);
        DeleteObject(font);
    }
}

fn css_color(rule: &str, property: &str, fallback: COLORREF) -> COLORREF {
    rule.split_once(property)
        .and_then(|(_, value)| value.trim_start().strip_prefix('#'))
        .and_then(|value| value.get(..6))
        .and_then(|value| u32::from_str_radix(value, 16).ok())
        .map(|rgb| (rgb & 0xff00) | ((rgb & 0xff0000) >> 16) | ((rgb & 0xff) << 16))
        .unwrap_or(fallback)
}

struct Sprite {
    width: i32,
    height: i32,
    rgba: Vec<u8>,
}

impl Sprite {
    fn decode(visual: &str) -> Option<Self> {
        let encoded = visual.strip_prefix("data:image/png;base64,")?;
        if encoded.len() > 24_576 { return None; }
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
        let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
        decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
        let mut reader = decoder.read_info().ok()?;
        let (width, height) = reader.info().size();
        if width == 0 || height == 0 || width > 56 || height > 56 { return None; }
        let mut rgba = vec![0; reader.output_buffer_size()?];
        let info = reader.next_frame(&mut rgba).ok()?;
        if info.color_type != png::ColorType::Rgba { return None; }
        Some(Self { width: width as i32, height: height as i32, rgba })
    }

    unsafe fn draw(&self, dc: HDC, x: i32, y: i32, size: i32, background: COLORREF) {
        let mut bitmap: BITMAPINFO = std::mem::zeroed();
        bitmap.bmiHeader.biSize = size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
        bitmap.bmiHeader.biWidth = self.width;
        bitmap.bmiHeader.biHeight = -self.height;
        bitmap.bmiHeader.biPlanes = 1;
        bitmap.bmiHeader.biBitCount = 32;
        bitmap.bmiHeader.biCompression = BI_RGB;
        let mut pixels = self.rgba.clone();
        for pixel in pixels.chunks_exact_mut(4) {
            let alpha = u32::from(pixel[3]);
            pixel.swap(0, 2);
            for (channel, shift) in pixel[..3].iter_mut().zip([16, 8, 0]) {
                let bg = (background >> shift) & 255;
                *channel = ((u32::from(*channel) * alpha + bg * (255 - alpha)) / 255) as u8;
            }
        }
        StretchDIBits(dc, x, y, size, size, 0, 0, self.width, self.height, pixels.as_ptr().cast(),
            &bitmap, DIB_RGB_COLORS, SRCCOPY);
    }
}

unsafe fn draw(window: HWND, dc: HDC, toast: &Toast, sprite: Option<&Sprite>) {
    let mut bounds: RECT = std::mem::zeroed();
    GetClientRect(window, &mut bounds);
    let dpi = GetDpiForWindow(window);
    let px = |value| scale(value, dpi);
    let account_rule = format!("[data-slot=\"{}\"]", toast.account);
    let rule = LOG_CSS.split_once(&account_rule)
        .and_then(|(_, rules)| rules.split_once('}')).map_or("", |(rule, _)| rule);
    let accent = css_color(rule, "--accent:", 0x966e56);
    let tint = css_color(rule, "--tint:", 0x382419);
    let event_color = if toast.positive {
        css_color(LOG_CSS, "--green:", accent)
    } else {
        css_color(LOG_CSS, "--gold:", accent)
    };
    let muted = css_color(LOG_CSS, "--muted:", 0xd5bbae);
    let brush = GetStockObject(DC_BRUSH);
    SetDCBrushColor(dc, tint);
    FillRect(dc, &bounds, brush);
    SetDCBrushColor(dc, accent);
    let stripe = RECT { right: px(4), ..bounds };
    FillRect(dc, &stripe, brush);

    if let Some(sprite) = sprite { sprite.draw(dc, px(12), px(23), px(52), tint); }
    SetBkMode(dc, TRANSPARENT as i32);
    let mut lines = vec![
        (12, 12, FW_SEMIBOLD, accent, toast.identity.as_str()),
        (32, 16, FW_SEMIBOLD, event_color, toast.title),
        (55, 14, FW_NORMAL, 0xfff4f1, toast.detail.as_str()),
    ];
    for (row, context) in [&toast.map, &toast.hunt].into_iter().flatten().enumerate() {
        lines.push((76 + row as i32 * 17, 12, FW_NORMAL, muted, context.as_str()));
    }
    for (top, size, weight, color, label) in lines {
        let font = CreateFontW(-px(size), 0, 0, 0, weight as i32, 0, 0, 0,
            DEFAULT_CHARSET as u32, 0, 0, ANTIALIASED_QUALITY as u32, 0, w!("Segoe UI"));
        let previous = if font.is_null() { null_mut() } else { SelectObject(dc, font) };
        SetTextColor(dc, color);
        let right = bounds.right - px(if top < 40 { 38 } else { 14 });
        let mut rect = RECT { left: px(if sprite.is_some() && (32..=55).contains(&top) { 68 } else { 15 }), top: px(top), right, ..bounds };
        let text: Vec<u16> = label.encode_utf16().collect();
        DrawTextW(dc, text.as_ptr(), text.len() as i32, &mut rect,
            DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        if !font.is_null() {
            SelectObject(dc, previous);
            DeleteObject(font);
        }
    }
}
