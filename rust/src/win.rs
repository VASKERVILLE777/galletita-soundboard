// La ventana de GALLETITA en Windows: WebView2, atajos globales, diálogos y las páginas ocultas del chat.
//
// Todo lo de ventanas ocurre en el hilo principal. Las peticiones de la interfaz se atienden en otros hilos, que
// le piden cosas a este con `Do`.
use crate::app::{App, Host};
use crate::library::Library;
use crate::{hotkeys, loader};
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tao::dpi::LogicalSize;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Icon, Window, WindowBuilder, WindowId};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{SetPermissionStateCompletedHandler, WebResourceRequestedEventHandler};
use windows::core::{w, Interface, HSTRING};
use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, HWND};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE};
use windows::Win32::System::Threading::{AttachThreadInput, CreateMutexW, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_MOUSE};
use windows::Win32::UI::Shell::{SetCurrentProcessExplicitAppUserModelID, ShellExecuteW};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, MessageBoxW, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST, MB_ICONERROR,
    SWP_NOMOVE, SWP_NOSIZE, SW_RESTORE, SW_SHOW, SW_SHOWNORMAL,
};
use wry::{NewWindowResponse, PermissionKind, PermissionResponse, Rect, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

const TITLE: &str = "GALLETITA";
// Con clase propia, buscar la ventana no la confunde con la GALLETITA de Electron ni con una carpeta del mismo nombre.
const CLASS: &str = "GalletitaRust";
const ORIGIN: &str = "https://galletita.localhost";
/// La prueba automática baja también un audio corto de verdad; con GALLETITA_ENLACE se prueba otra página.
fn test_query() -> String {
    let url = std::env::var("GALLETITA_ENLACE").unwrap_or_else(|_| "https://www.youtube.com/watch?v=jNQXAC9IVRw".into());
    let url: String = url.bytes().map(|b| format!("%{b:02X}")).collect();
    format!("?prueba=1&descarga={url}")
}
const READER: &str = include_str!("lector-chat.js");
// Los sonidos y la voz no esperan a un clic, y todo sigue funcionando con la ventana tapada o minimizada.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion \
    --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

enum Do {
    Emit(String),
    Hotkeys(Vec<String>, SyncSender<Vec<String>>),
    Pressed(u32),
    Load,
    Show,
    Focus,
    OpenPage(u64, String),
    ClosePage(u64),
    Quit(Option<PathBuf>),
}

struct WinHost {
    proxy: Mutex<EventLoopProxy<Do>>,
    hwnd: isize,
}

impl WinHost {
    fn send(&self, d: Do) {
        let _ = self.proxy.lock().unwrap().send_event(d);
    }
}

// Ventana a la que pertenecen los diálogos de archivos.
struct Owner(isize);
impl raw_window_handle::HasWindowHandle for Owner {
    fn window_handle(&self) -> Result<raw_window_handle::WindowHandle<'_>, raw_window_handle::HandleError> {
        use raw_window_handle::{HandleError, RawWindowHandle, Win32WindowHandle, WindowHandle};
        let h = Win32WindowHandle::new(std::num::NonZeroIsize::new(self.0).ok_or(HandleError::Unavailable)?);
        Ok(unsafe { WindowHandle::borrow_raw(RawWindowHandle::Win32(h)) })
    }
}
impl raw_window_handle::HasDisplayHandle for Owner {
    fn display_handle(&self) -> Result<raw_window_handle::DisplayHandle<'_>, raw_window_handle::HandleError> {
        Ok(raw_window_handle::DisplayHandle::windows())
    }
}

/// Windows 11 pinta la barra del color pedido; Windows 10 solo distingue entre clara y oscura.
fn paint_title_bar(hwnd: HWND, back: &str, ink: &str) -> bool {
    // «#rrggbb» → 0x00BBGGRR, el orden de Windows
    let color = |s: &str| u32::from_str_radix(s.trim().strip_prefix('#')?, 16).ok().filter(|_| s.trim().len() == 7).map(u32::swap_bytes).map(|c| c >> 8);
    let (Some(back), Some(ink)) = (color(back), color(ink)) else { return false };
    let set = |what: DWMWINDOWATTRIBUTE, v: u32| unsafe { DwmSetWindowAttribute(hwnd, what, &v as *const u32 as _, 4) }.is_ok();
    let luz = |c: u32| (c & 255) + (c >> 8 & 255) + (c >> 16 & 255);
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, (luz(back) < luz(ink)) as u32);
    set(DWMWA_BORDER_COLOR, back);
    set(DWMWA_TEXT_COLOR, ink) && set(DWMWA_CAPTION_COLOR, back)
}

impl Host for WinHost {
    fn emit(&self, channel: &str, data: &Value) {
        self.send(Do::Emit(format!("window.__aviso&&__aviso({},{data})", json!(channel))));
    }
    fn set_hotkeys(&self, list: Vec<String>) -> Vec<String> {
        let (tx, rx) = sync_channel(1);
        self.send(Do::Hotkeys(list, tx));
        rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default()
    }
    fn pick_files(&self, title: &str, kind: &str, exts: &[&str], many: bool) -> Vec<PathBuf> {
        let d = rfd::FileDialog::new().set_title(title).add_filter(kind, exts).set_parent(&Owner(self.hwnd));
        if many { d.pick_files() } else { d.pick_file().map(|f| vec![f]) }.unwrap_or_default()
    }
    fn open_page(&self, id: u64, url: &str) {
        self.send(Do::OpenPage(id, url.into()));
    }
    fn close_page(&self, id: u64) {
        self.send(Do::ClosePage(id));
    }
    fn open_url(&self, url: &str) {
        unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL) };
    }
    fn title_bar(&self, back: &str, ink: &str) -> bool {
        paint_title_bar(HWND(self.hwnd as _), back, ink)
    }
    fn focus(&self) {
        // A veces Windows se niega al primer intento (sobre todo si estaba minimizada): se insiste medio segundo.
        for _ in 0..6 {
            self.send(Do::Focus);
            std::thread::sleep(Duration::from_millis(90));
            if unsafe { GetForegroundWindow() } == HWND(self.hwnd as _) {
                return;
            }
        }
    }
    fn quit(&self, relaunch: Option<PathBuf>) {
        self.send(Do::Quit(relaunch));
    }
}

fn fail(text: &str) -> ! {
    unsafe { MessageBoxW(None, &HSTRING::from(text), w!("GALLETITA Rust"), MB_ICONERROR) };
    std::process::exit(1)
}

fn bring_to_front(h: HWND) {
    unsafe {
        let _ = ShowWindow(h, if IsIconic(h).as_bool() { SW_RESTORE } else { SW_SHOW });
        // Windows no deja que un programa en segundo plano se ponga delante; unido un momento al que está
        // al frente, sí. Encima de todas y de vuelta a normal la sube aunque aun así niegue el teclado.
        let (front, me) = (GetWindowThreadProcessId(GetForegroundWindow(), None), GetCurrentThreadId());
        // Windows deja pasar al frente a quien generó la última entrada; un movimiento de ratón de cero píxeles cuenta.
        SendInput(&[INPUT { r#type: INPUT_MOUSE, ..Default::default() }], size_of::<INPUT>() as i32);
        let joined = front != 0 && front != me && AttachThreadInput(me, front, true).as_bool();
        for z in [HWND_TOPMOST, HWND_NOTOPMOST] {
            let _ = SetWindowPos(h, Some(z), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        }
        let _ = SetForegroundWindow(h);
        if joined {
            let _ = AttachThreadInput(me, front, false);
        }
    }
}

// Una sola GALLETITA Rust a la vez. Si ya hay una abierta, se trae al frente.
fn only_one(updated: bool) {
    // Después de actualizar, la anterior tarda un momento en cerrarse.
    for _ in 0..if updated { 60 } else { 1 } {
        let already = unsafe {
            let h = CreateMutexW(None, false, w!("GALLETITA-Rust"));
            let already = h.is_err() || windows::Win32::Foundation::GetLastError() == ERROR_ALREADY_EXISTS;
            if let (true, Ok(h)) = (already, h) {
                let _ = windows::Win32::Foundation::CloseHandle(h);
            }
            already
        };
        if !already {
            return; // el mutex queda abierto hasta que termina el proceso
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if let Ok(h) = unsafe { FindWindowW(&HSTRING::from(CLASS), None) } {
        bring_to_front(h);
    }
    std::process::exit(0)
}

pub fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // --prueba[=carpeta]: abre con una biblioteca temporal, se prueba sola y deja resultado.json.
    let test = args.iter().find_map(|a| a.strip_prefix("--prueba")).map(|d| match d.strip_prefix('=') {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => std::env::temp_dir().join("galletita-rust-prueba"),
    });
    if test.is_none() {
        only_one(args.iter().any(|a| a == "--actualizada"));
    }
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(w!("com.galletita.rust")) };
    let exe = std::env::current_exe().unwrap_or_default();
    let appdata = PathBuf::from(std::env::var_os("APPDATA").unwrap_or_else(|| fail("Windows no dice dónde está la carpeta de datos (APPDATA).")));
    let data = test.clone().unwrap_or_else(|| appdata.join("GALLETITA Rust"));
    let electron = appdata.join("GALLETITA");
    if let Some(d) = &test {
        let _ = std::fs::remove_dir_all(d);
    }
    let library = std::fs::create_dir_all(&data)
        .and_then(|_| Library::open(&data, test.is_none().then_some(electron.as_path())))
        .unwrap_or_else(|e| fail(&format!("No se pudo abrir la biblioteca de sonidos:\n{e}")));
    if let Err(e) = loader::init(&data) {
        fail(&format!("No se pudo preparar WebView2:\n{e}"));
    }

    let event_loop: EventLoop<Do> = EventLoopBuilder::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_window_classname(CLASS)
        .with_inner_size(LogicalSize::new(1180.0, 780.0))
        .with_min_inner_size(LogicalSize::new(900.0, 600.0))
        .with_window_icon(icon())
        .with_background_color((6, 34, 42, 255))
        .with_visible(false)
        .build(&event_loop)
        .unwrap_or_else(|e| fail(&format!("No se pudo abrir la ventana:\n{e}")));

    paint_title_bar(HWND(window.hwnd() as _), "#041a22", "#f1faf7");
    let host = Arc::new(WinHost { proxy: Mutex::new(event_loop.create_proxy()), hwnd: window.hwnd() as isize });
    let app = App::new(host, library, &data, &exe, test.is_some());
    let mut web = WebContext::new(Some(data.join("WebView2")));
    let view = main_view(&window, &mut web, app.clone(), event_loop.create_proxy())
        .unwrap_or_else(|e| fail(&format!("No se pudo abrir WebView2, la parte de Windows que dibuja la ventana.\nInstálalo gratis desde https://go.microsoft.com/fwlink/p/?LinkId=2124703 y vuelve a abrir GALLETITA.\n\n{e}")));
    allow_audio_devices(&view, event_loop.create_proxy());

    let manager = GlobalHotKeyManager::new().ok();
    let proxy = Mutex::new(event_loop.create_proxy());
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        if e.state() == HotKeyState::Pressed {
            let _ = proxy.lock().unwrap().send_event(Do::Pressed(e.id()));
        }
    }));
    if test.is_none() {
        app.start_background();
    }

    let mut keys: Vec<(HotKey, String)> = vec![];
    let mut pages = Pages { dir: data.join("Chat"), web: None, open: HashMap::new() };
    let mut closing = false;
    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => {}
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } if window_id == window.id() => {
                // La interfaz guarda lo pendiente (también una grabación a medias) y pide salir.
                // Si no responde, el segundo clic en la X cierra igual.
                if std::mem::replace(&mut closing, true) || view.evaluate_script("window.__cerrar?__cerrar():window.__salir()").is_err() {
                    app.close();
                    *flow = ControlFlow::Exit;
                }
            }
            Event::WindowEvent { window_id, event: WindowEvent::Resized(_), .. } if window_id == window.id() => {
                let _ = view.evaluate_script(&format!("window.__aviso&&__aviso('window:minimized',{})", window.is_minimized()));
            }
            Event::WindowEvent { window_id, event: WindowEvent::Destroyed, .. } => pages.destroyed(window_id),
            Event::UserEvent(d) => match d {
                Do::Emit(js) => {
                    let _ = view.evaluate_script(&js);
                }
                Do::Hotkeys(list, reply) => {
                    if let Some(m) = &manager {
                        for (k, _) in keys.drain(..) {
                            let _ = m.unregister(k);
                        }
                        for a in list {
                            if let Some(k) = hotkey(&a).filter(|k| m.register(*k).is_ok()) {
                                keys.push((k, a));
                            }
                        }
                    }
                    let _ = reply.send(keys.iter().map(|(_, a)| a.clone()).collect());
                }
                Do::Pressed(id) => {
                    if let Some((_, a)) = keys.iter().find(|(k, _)| k.id() == id) {
                        let _ = view.evaluate_script(&format!("window.__aviso&&__aviso('hotkey:fired',{})", json!(a)));
                    }
                }
                Do::Load => {
                    let _ = view.load_url(&format!("{ORIGIN}/index.html{}", if app.test { test_query() } else { String::new() }));
                }
                Do::Show => window.set_visible(true),
                Do::Focus => bring_to_front(HWND(window.hwnd() as _)),
                Do::OpenPage(id, url) => {
                    if pages.open(target, id, &url, &app).is_err() {
                        app.chat.from_page(id, json!({ "state": "closed" }));
                    }
                }
                Do::ClosePage(id) => {
                    pages.open.remove(&id);
                }
                Do::Quit(relaunch) => {
                    if let Some(exe) = relaunch {
                        let _ = std::process::Command::new(exe).arg("--actualizada").spawn();
                    }
                    *flow = ControlFlow::Exit;
                }
            },
            _ => {}
        }
    });
}

fn icon() -> Option<Icon> {
    let img = image::load_from_memory(include_bytes!("../assets/icono.png")).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Icon::from_rgba(img.into_raw(), w, h).ok()
}

fn hotkey(accel: &str) -> Option<HotKey> {
    let a = hotkeys::parse(accel)?;
    let mut m = Modifiers::empty();
    for (on, x) in [(a.ctrl, Modifiers::CONTROL), (a.alt, Modifiers::ALT), (a.shift, Modifiers::SHIFT), (a.meta, Modifiers::META)] {
        if on {
            m |= x;
        }
    }
    Some(HotKey::new(Some(m), Code::from_str(&a.code).ok()?))
}

fn main_view(window: &Window, web: &mut WebContext, app: Arc<App>, proxy: EventLoopProxy<Do>) -> wry::Result<WebView> {
    WebViewBuilder::new_with_web_context(web)
        .with_https_scheme(true)
        .with_additional_browser_args(BROWSER_ARGS)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_background_color((6, 34, 42, 255))
        .with_asynchronous_custom_protocol("galletita".into(), move |_, req, responder| {
            let app = app.clone();
            std::thread::spawn(move || {
                let uri = req.uri();
                let r = app.handle(req.method().as_str(), uri.path(), uri.query().unwrap_or(""), req.body());
                let out = wry::http::Response::builder().status(r.status).header("Content-Type", r.mime).header("Cache-Control", "no-cache").body(r.body);
                responder.respond(out.expect("respuesta válida"));
            });
        })
        // Esta ventana solo muestra GALLETITA: nunca navega a otra página ni abre otras.
        .with_navigation_handler(|url| url.starts_with(&format!("{ORIGIN}/")) || url == "about:blank")
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        // Solo para ver y elegir las salidas de audio: Windows lo pide como «micrófono», pero no se graba.
        // El portapapeles, solo al pulsar «Pegar» en «Descargar audio».
        .with_permission_handler(|k| if matches!(k, PermissionKind::Microphone | PermissionKind::ClipboardRead) { PermissionResponse::Allow } else { PermissionResponse::Deny })
        .with_on_page_load_handler(move |e, url| {
            if matches!(e, wry::PageLoadEvent::Finished) && url.starts_with(ORIGIN) {
                let _ = proxy.send_event(Do::Show);
            }
        })
        .build(window)
}

// Con este permiso ya dado, la interfaz ve los nombres de las salidas de audio sin abrir nunca el micrófono.
fn allow_audio_devices(view: &WebView, proxy: EventLoopProxy<Do>) {
    let grant = || -> windows::core::Result<()> {
        let proxy = proxy.clone();
        unsafe {
            let profile: ICoreWebView2Profile4 = view.webview().cast::<ICoreWebView2_13>()?.Profile()?.cast()?;
            let done = SetPermissionStateCompletedHandler::create(Box::new(move |_| {
                let _ = proxy.send_event(Do::Load);
                Ok(())
            }));
            profile.SetPermissionState(COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, &HSTRING::from(ORIGIN), COREWEBVIEW2_PERMISSION_STATE_ALLOW, &done)
        }
    };
    if grant().is_err() {
        let _ = proxy.send_event(Do::Load); // WebView2 antiguo: la interfaz lo pide ella misma
    }
}

// ---------- Páginas ocultas del chat (Kick y TikTok) ----------
struct Pages {
    dir: PathBuf,
    web: Option<WebContext>,
    open: HashMap<u64, (WebView, Window)>, // primero se cierra la página y después su ventana
}

impl Pages {
    fn open(&mut self, target: &EventLoopWindowTarget<Do>, id: u64, url: &str, app: &Arc<App>) -> Result<(), Box<dyn std::error::Error>> {
        self.open.remove(&id);
        let window = WindowBuilder::new().with_title("GALLETITA · chat").with_visible(false).with_skip_taskbar(true).with_inner_size(LogicalSize::new(1100.0, 800.0)).build(target)?;
        let app = app.clone();
        // Datos aparte: estas páginas no comparten nada con la ventana de GALLETITA.
        let web = self.web.get_or_insert_with(|| WebContext::new(Some(PathBuf::from(Path::new(&self.dir)))));
        let view = WebViewBuilder::new_with_web_context(web)
            .with_additional_browser_args(BROWSER_ARGS)
            .with_bounds(Rect { position: LogicalSizeZero.into(), size: LogicalSize::new(1100.0, 800.0).into() })
            .with_initialization_script_for_main_only(READER, true)
            .with_ipc_handler(move |req| {
                if let Ok(v) = serde_json::from_str::<Value>(req.body()) {
                    app.chat.from_page(id, v);
                }
            })
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .with_permission_handler(|_| PermissionResponse::Deny)
            .build(&window)?;
        quiet(&view)?;
        view.load_url(url)?;
        self.open.insert(id, (view, window));
        Ok(())
    }

    fn destroyed(&mut self, w: WindowId) {
        self.open.retain(|_, (_, win)| win.id() != w);
    }
}

struct LogicalSizeZero;
impl From<LogicalSizeZero> for wry::dpi::Position {
    fn from(_: LogicalSizeZero) -> Self {
        wry::dpi::LogicalPosition::new(0.0, 0.0).into()
    }
}

// Sin sonido, vídeo ni imágenes: solo hace falta el texto del chat.
fn quiet(view: &WebView) -> windows::core::Result<()> {
    let env = view.environment();
    unsafe {
        let web = view.webview();
        web.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
        #[allow(deprecated)]
        for (filter, kind) in [
            (w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE),
            (w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA),
            (w!("*.flv*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
            (w!("*.m3u8*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
            (w!("*.mp4*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
            (w!("*://pull-*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),
        ] {
            web.AddWebResourceRequestedFilter(filter, kind)?;
        }
        let mut token = 0;
        web.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetResponse(&env.CreateWebResourceResponse(None, 403, w!("Bloqueado"), w!(""))?)?;
                }
                Ok(())
            })),
            &mut token,
        )
    }
}
