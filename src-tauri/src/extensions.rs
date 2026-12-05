use std::{fs, path::{Path, PathBuf}, process::Command, sync::mpsc, time::Duration};
use std::os::windows::process::CommandExt;
use tauri::{webview::WebviewBuilder, AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use webview2_com::{
    BrowserExtensionEnableCompletedHandler, CoTaskMemPWSTR, ProfileAddBrowserExtensionCompletedHandler,
    ProfileGetBrowserExtensionsCompletedHandler, Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_8, ICoreWebView2_13, ICoreWebView2_19, ICoreWebView2BrowserExtension, ICoreWebView2Environment8, ICoreWebView2Profile7,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    },
};
use windows_core::{HSTRING, Interface};

const HUNT: &str = "PokeCatch";
const ROTOM: &str = "Rotom Sniper";
const ROTOM_DIR: &str = "rotom";
const ROTOM_ID: &str = "olccbpdjdkbfgondiiaicmlifhbcggmk";
const ROTOM_INSTALLER: &str = include_str!("install-rotom.ps1");
const HUNT_FILES: &[(&str, &[u8])] = &[
    ("manifest.json", include_bytes!("../extensions/pokecatch/manifest.json")),
    ("src/core.js", include_bytes!("../extensions/pokecatch/src/core.js")),
    ("src/game.js", include_bytes!("../extensions/pokecatch/src/game.js")),
    ("src/deck-panel.js", include_bytes!("../extensions/pokecatch/src/deck-panel.js")),
];

pub struct Package {
    name: &'static str,
    enabled: bool,
    path: PathBuf,
}

pub fn rotom_installed(root: &Path) -> bool {
    root.join("extensions").join(ROTOM_DIR).join("manifest.json").is_file()
}

fn run_rotom_installer(root: &Path, check: bool) -> Result<(), String> {
    let output = Command::new("powershell.exe")
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ROTOM_INSTALLER.trim_start_matches('\u{feff}')])
        .env("IDLEDECK_ROTOM_DEST", root.join("extensions"))
        .env("IDLEDECK_ROTOM_CHECK", if check { "1" } else { "0" })
        .env("IDLEDECK_WEBVIEW_VERSION", tauri::webview_version().unwrap_or_default())
        .creation_flags(0x08000000)
        .output().map_err(super::message)?;
    if output.status.success() && rotom_installed(root) {
        Ok(())
    } else {
        Err(format!("Falha ao instalar PokeSniper pela Chrome Web Store. {}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}

pub fn install_rotom(root: &Path) -> Result<(), String> {
    if rotom_installed(root) { return Ok(()); }
    run_rotom_installer(root, false)
}

pub fn check_rotom_once(root: PathBuf) {
    if !rotom_installed(&root) { return; }
    static CHECK: std::sync::Once = std::sync::Once::new();
    CHECK.call_once(|| { tauri::async_runtime::spawn_blocking(move || run_rotom_installer(&root, true)); });
}

pub fn apply_rotom_update(root: &Path) -> std::io::Result<()> {
    let folder = root.join("extensions");
    let current = folder.join(ROTOM_DIR);
    let staged = folder.join("rotom-pending");
    let previous = folder.join("rotom-previous");
    if previous.is_dir() && !current.exists() {
        fs::rename(&previous, &current)?;
    }
    if !staged.join("manifest.json").is_file() { return Ok(()); }
    if previous.is_dir() { fs::remove_dir_all(&previous)?; }
    if current.is_dir() { fs::rename(&current, &previous)?; }
    if let Err(error) = fs::rename(&staged, &current) {
        if previous.is_dir() { let _ = fs::rename(&previous, &current); }
        return Err(error);
    }
    if previous.is_dir() { let _ = fs::remove_dir_all(&previous); }
    Ok(())
}

pub fn packages(root: &Path, hunt: bool, rotom: bool) -> Result<[Package; 2], String> {
    let folder = root.join("extensions");
    let hunt_folder = folder.join("pokecatch");
    if hunt {
        for (name, data) in HUNT_FILES {
            let target = hunt_folder.join(name);
            if fs::read(&target).is_ok_and(|existing| existing == *data) { continue; }
            fs::create_dir_all(target.parent().expect("extension file has a directory")).map_err(super::message)?;
            fs::write(target, data).map_err(super::message)?;
        }
    }
    if rotom && !rotom_installed(root) {
        return Err("Instale o PokeSniper nas configurações desta conta.".into());
    }
    Ok([
        Package { name: HUNT, enabled: hunt, path: hunt_folder },
        Package { name: ROTOM, enabled: rotom, path: folder.join(ROTOM_DIR) },
    ])
}

fn profile(native: &tauri::webview::PlatformWebview) -> windows_core::Result<ICoreWebView2Profile7> {
    unsafe { native.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast() }
}

fn installed(profile: &ICoreWebView2Profile7) -> Result<Vec<(String, ICoreWebView2BrowserExtension)>, String> {
    let profile = profile.clone();
    let (send, receive) = mpsc::channel();
    ProfileGetBrowserExtensionsCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            profile.GetBrowserExtensions(&handler).map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, list| {
            let _ = send.send(status.map(|_| list));
            Ok(())
        }),
    ).map_err(super::message)?;
    let list = receive.try_recv().map_err(super::message)?.map_err(super::message)?
        .ok_or("O WebView2 não retornou a lista de extensões.")?;
    let mut count = 0;
    unsafe { list.Count(&mut count) }.map_err(super::message)?;
    let mut result = Vec::with_capacity(count as usize);
    for index in 0..count {
        let extension = unsafe { list.GetValueAtIndex(index) }.map_err(super::message)?;
        let mut name = windows_core::PWSTR::null();
        unsafe { extension.Name(&mut name) }.map_err(super::message)?;
        result.push((CoTaskMemPWSTR::from(name).to_string(), extension));
    }
    Ok(result)
}

fn add(profile: &ICoreWebView2Profile7, folder: &Path) -> Result<(), String> {
    let profile = profile.clone();
    let folder = HSTRING::from(folder);
    let (send, receive) = mpsc::channel();
    ProfileAddBrowserExtensionCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            profile.AddBrowserExtension(&folder, &handler).map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, _| { let _ = send.send(status); Ok(()) }),
    ).map_err(super::message)?;
    receive.try_recv().map_err(super::message)?.map_err(super::message)
}

fn enable(extension: ICoreWebView2BrowserExtension, enabled: bool) -> Result<(), String> {
    let mut previous = false.into();
    unsafe { extension.IsEnabled(&mut previous) }.map_err(super::message)?;
    if previous.as_bool() == enabled { return Ok(()); }
    let (send, receive) = mpsc::channel();
    BrowserExtensionEnableCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            extension.Enable(enabled, &handler).map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status| { let _ = send.send(status); Ok(()) }),
    ).map_err(super::message)?;
    receive.try_recv().map_err(super::message)?.map_err(super::message)
}

fn extension_id(extension: &ICoreWebView2BrowserExtension) -> Result<String, String> {
    let mut id = windows_core::PWSTR::null();
    unsafe { extension.Id(&mut id) }.map_err(super::message)?;
    Ok(CoTaskMemPWSTR::from(id).to_string())
}

fn verify_profile(profile: &ICoreWebView2Profile7, expected: Option<&str>) -> Result<(), String> {
    let Some(expected) = expected else { return Ok(()); };
    let mut name = windows_core::PWSTR::null();
    unsafe { profile.ProfileName(&mut name) }.map_err(super::message)?;
    if CoTaskMemPWSTR::from(name).to_string() != expected {
        return Err("O WebView2 não abriu o perfil solicitado. Atualize o runtime ou use o perfil anterior.".into());
    }
    Ok(())
}

pub fn configure(game: &Webview, packages: [Package; 2], name: Option<String>) -> Result<(), String> {
    on_webview(game, move |native| {
        let profile = profile(&native).map_err(super::message)?;
        verify_profile(&profile, name.as_deref())?;
        let installed = installed(&profile)?;
        for package in packages {
            let mut found = false;
            for (name, extension) in &installed {
                if !name.starts_with(package.name) { continue; }
                let same = package.name != ROTOM || extension_id(extension)? == ROTOM_ID;
                enable(extension.clone(), same && package.enabled)?;
                found |= same;
            }
            if package.enabled && !found {
                let label = if package.name == HUNT { "DexHunt" } else { "PokeSniper" };
                add(&profile, &package.path).map_err(|error| format!("{label}: {error}"))?;
            }
        }
        Ok(())
    })
}

pub fn on_webview<T: Send + 'static>(
    game: &Webview,
    call: impl FnOnce(tauri::webview::PlatformWebview) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = mpsc::channel();
    game.with_webview(move |native| { let _ = send.send(call(native)); }).map_err(super::message)?;
    receive.recv_timeout(Duration::from_secs(30)).map_err(super::message)?
}

pub fn open_rotom(
    app: &AppHandle, game: &Webview, account: usize, label: &str, position: LogicalPosition<f64>,
    folder: PathBuf, args: String, name: Option<String>,
) -> Result<(), String> {
    let id = on_webview(game, |native| {
        let profile = profile(&native).map_err(super::message)?;
        installed(&profile)?.into_iter().find_map(|(name, extension)| {
            (name.starts_with(ROTOM) && extension_id(&extension).ok().as_deref() == Some(ROTOM_ID))
                .then(|| ROTOM_ID.to_owned())
        }).ok_or_else(|| "O PokeSniper ainda não está disponível nesta conta.".into())
    })?;
    if id.len() != 32 || !id.bytes().all(|letter| (b'a'..=b'p').contains(&letter)) {
        return Err("Identificador de extensão inválido.".into());
    }
    let page = format!("chrome-extension://{id}/cockpit.html");
    let url = page.parse().map_err(super::message)?;
    let window = app.get_window("deck").ok_or("Janela do IdleDeck indisponível.")?;
    let view = window.add_child(
        WebviewBuilder::new(label, WebviewUrl::External("about:blank".parse().unwrap()))
            .data_directory(folder)
            .browser_extensions_enabled(true)
            .additional_browser_args(&args)
            .initialization_script(ROTOM_STATUS)
            .focused(false),
        position, LogicalSize::new(1.0, 1.0),
    ).map_err(super::message)?;
    let result = (|| {
        mute(&view);
        view.hide().map_err(super::message)?;
        if name.is_some() {
            on_webview(&view, move |native| verify_profile(&profile(&native).map_err(super::message)?, name.as_deref()))?;
        }
        super::activity::listen_rotom(app, &view, account, page)?;
        view.navigate(url).map_err(super::message)
    })();
    if result.is_err() { let _ = view.close(); }
    result?;
    Ok(())
}

const ROTOM_STATUS: &str = r#"
(() => {
  if (location.protocol !== 'chrome-extension:' || location.pathname !== '/cockpit.html') return;
  const storage = globalThis.chrome?.storage;
  const bridge = globalThis.chrome?.webview;
  if (!storage?.local || !bridge) return;
  const key = 'rotom_sniper_enabled';
  const send = value => bridge.postMessage('idledeck:' + JSON.stringify({kind: 'rotom', running: value === true}));
  storage.local.get(key, values => send(values[key] ?? true));
  storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, key)) send(changes[key].newValue);
  });
})();
"#;

pub fn mute(view: &Webview) {
    let _ = view.with_webview(|native| unsafe {
        if let Ok(web) = native.controller().CoreWebView2().and_then(|web| web.cast::<ICoreWebView2_8>()) {
            let _ = web.SetIsMuted(true);
        }
    });
}

pub fn memory_target(view: &Webview, low: bool) {
    let target = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW }
        else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
    let _ = view.with_webview(move |native| unsafe {
        if let Ok(web) = native.controller().CoreWebView2().and_then(|web| web.cast::<ICoreWebView2_19>()) {
            let _ = web.SetMemoryUsageTargetLevel(target);
        }
    });
}


pub fn processes(view: &Webview) -> Result<Vec<u32>, String> {
    on_webview(view, |native| {
        let mut ids = Vec::new();
        unsafe {
            let environment = native.environment().cast::<ICoreWebView2Environment8>().map_err(super::message)?;
            let list = environment.GetProcessInfos().map_err(super::message)?;
            let mut count = 0;
            list.Count(&mut count).map_err(super::message)?;
            for index in 0..count {
                let process = list.GetValueAtIndex(index).map_err(super::message)?;
                let mut pid = 0;
                process.ProcessId(&mut pid).map_err(super::message)?;
                if pid > 0 { ids.push(pid as u32); }
            }
        }
        ids.sort_unstable();
        ids.dedup();
        Ok(ids)
    })
}
