use std::{cell::RefCell, collections::VecDeque, mem::size_of, ptr::null_mut};
use tauri::AppHandle;
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, CreateFontW, CreateRoundRectRgn, DeleteObject, DrawTextW, EndPaint,
            FillRect, GetMonitorInfoW, GetStockObject, InvalidateRect, MonitorFromWindow,
            SelectObject, SetBkMode, SetDCBrushColor, SetTextColor, SetWindowRgn,
            ANTIALIASED_QUALITY, DC_BRUSH, DEFAULT_CHARSET, DT_END_ELLIPSIS, DT_NOPREFIX,
            DT_SINGLELINE, FW_NORMAL, FW_SEMIBOLD, HDC, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
            PAINTSTRUCT, TRANSPARENT,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::GetDpiForWindow,
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetForegroundWindow,
                KillTimer, RegisterClassW, SetLayeredWindowAttributes, SetTimer, SetWindowPos,
                ShowWindow, UnregisterClassW, HTTRANSPARENT, HWND_TOPMOST, LWA_ALPHA,
                MA_NOACTIVATE, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOZORDER,
                WM_MOUSEACTIVATE, WM_NCHITTEST, WM_PAINT, WM_TIMER, WNDCLASSW, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
            },
        },
    },
};

const CLASS: windows_sys::core::PCWSTR = w!("PokeIdleDeckActivityToast");
const TIMER: usize = 1;
const DURATION_MS: u32 = 5_000;
const OPACITY: u8 = 191;
const MAX_PENDING: usize = super::activity::LIMIT;
const LOG_CSS: &str = include_str!("../../dist/deck.css");

pub struct Toast {
    pub account: usize,
    pub title: &'static str,
    pub detail: String,
    pub identity: String,
    pub map: Option<String>,
    pub hunt: Option<String>,
    pub captured: bool,
}

#[derive(Default)]
struct Overlay {
    window: HWND,
    active: Option<Toast>,
    pending: VecDeque<Toast>,
}

thread_local! {
    static OVERLAY: RefCell<Overlay> = RefCell::default();
}

pub fn enqueue(app: &AppHandle, toast: Toast) {
    let _ = app.run_on_main_thread(move || {
        OVERLAY.with(|state| {
            let mut overlay = state.borrow_mut();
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

fn show_next(overlay: &mut Overlay) {
    overlay.active = None;
    if !overlay.window.is_null() {
        unsafe { ShowWindow(overlay.window, SW_HIDE) };
    }
    let Some(toast) = overlay.pending.pop_front() else { return };
    if overlay.window.is_null() {
        overlay.window = create_window();
    }
    let window = overlay.window;
    let rows = usize::from(toast.map.is_some()) + usize::from(toast.hunt.is_some());
    if !window.is_null() && position_window(window, 86 + rows as i32 * 17) {
        overlay.active = Some(toast);
        unsafe {
            if SetTimer(window, TIMER, DURATION_MS, None) != 0 {
                ShowWindow(window, SW_SHOWNOACTIVATE);
                InvalidateRect(window, std::ptr::null(), 0);
                return;
            }
        }
        overlay.active = None;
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
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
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

fn position_window(window: HWND, logical_height: i32) -> bool {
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
        SetWindowPos(window, HWND_TOPMOST, work.right - width - margin, work.bottom - height - margin,
            width, height, SWP_NOACTIVATE) != 0
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_TIMER if wparam == TIMER => {
            KillTimer(window, TIMER);
            OVERLAY.with(|state| show_next(&mut state.borrow_mut()));
            0
        }
        WM_PAINT => {
            let mut paint: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(window, &mut paint);
            OVERLAY.with(|state| {
                if let Ok(overlay) = state.try_borrow() {
                    if let Some(toast) = &overlay.active {
                        draw(window, dc, toast);
                    }
                }
            });
            EndPaint(window, &paint);
            0
        }
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}

fn scale(value: i32, dpi: u32) -> i32 {
    (value * dpi.max(96) as i32 + 48) / 96
}

fn css_color(rule: &str, property: &str, fallback: COLORREF) -> COLORREF {
    rule.split_once(property)
        .and_then(|(_, value)| value.trim_start().strip_prefix('#'))
        .and_then(|value| value.get(..6))
        .and_then(|value| u32::from_str_radix(value, 16).ok())
        .map(|rgb| (rgb & 0xff00) | ((rgb & 0xff0000) >> 16) | ((rgb & 0xff) << 16))
        .unwrap_or(fallback)
}

unsafe fn draw(window: HWND, dc: HDC, toast: &Toast) {
    let mut bounds: RECT = std::mem::zeroed();
    GetClientRect(window, &mut bounds);
    let dpi = GetDpiForWindow(window);
    let px = |value| scale(value, dpi);
    let account_rule = format!("[data-slot=\"{}\"]", toast.account);
    let rule = LOG_CSS.split_once(&account_rule)
        .and_then(|(_, rules)| rules.split_once('}')).map_or("", |(rule, _)| rule);
    let accent = css_color(rule, "--accent:", 0x966e56);
    let tint = css_color(rule, "--tint:", 0x382419);
    let event_color = if toast.captured {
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
        let mut rect = RECT { left: px(15), top: px(top), right: bounds.right - px(14), ..bounds };
        let text: Vec<u16> = label.encode_utf16().collect();
        DrawTextW(dc, text.as_ptr(), text.len() as i32, &mut rect,
            DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        if !font.is_null() {
            SelectObject(dc, previous);
            DeleteObject(font);
        }
    }
}
