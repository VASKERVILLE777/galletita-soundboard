// WebView2 se abre con WebView2Loader.dll. Para que GALLETITA sea un solo exe, esa DLL (de Microsoft) va dentro:
// se deja en la carpeta de datos y se carga desde ahí al arrancar. Estas funciones reemplazan a las que el
// enlazador buscaría en una DLL al lado del exe.
use std::ffi::c_void;
use std::path::Path;
use std::sync::OnceLock;
use windows::core::{s, HRESULT, HSTRING, PCSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

static DLL: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/WebView2Loader.dll"));
static MODULE: OnceLock<usize> = OnceLock::new();
const E_FAIL: HRESULT = HRESULT(0x80004005u32 as i32);

/// Hay que llamarla antes de crear la primera ventana web.
pub fn init(dir: &Path) -> Result<(), String> {
    let file = dir.join("WebView2Loader.dll");
    if std::fs::read(&file).ok().as_deref() != Some(DLL) {
        std::fs::write(&file, DLL).map_err(|e| e.to_string())?;
    }
    let module = unsafe { LoadLibraryW(&HSTRING::from(file.as_os_str())) }.map_err(|e| e.to_string())?;
    let _ = MODULE.set(module.0 as usize);
    Ok(())
}

fn find(name: PCSTR) -> Option<unsafe extern "system" fn() -> isize> {
    let module = HMODULE(*MODULE.get()? as *mut c_void);
    unsafe { GetProcAddress(module, name) }
}

macro_rules! forward {
    ($name:ident, $export:literal, ($($arg:ident),*)) => {
        #[no_mangle]
        unsafe extern "system" fn $name($($arg: *mut c_void),*) -> HRESULT {
            match find(s!($export)) {
                Some(f) => {
                    let f: unsafe extern "system" fn($(forward!(@ty $arg)),*) -> HRESULT = std::mem::transmute(f);
                    f($($arg),*)
                }
                None => E_FAIL,
            }
        }
    };
    (@ty $arg:ident) => { *mut c_void };
}

forward!(CreateCoreWebView2EnvironmentWithOptions, "CreateCoreWebView2EnvironmentWithOptions", (folder, data, options, handler));
forward!(GetAvailableCoreWebView2BrowserVersionString, "GetAvailableCoreWebView2BrowserVersionString", (folder, version));
