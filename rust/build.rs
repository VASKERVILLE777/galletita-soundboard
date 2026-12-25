use std::path::PathBuf;
use std::{env, fs};

fn main() {
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=assets");
    if env::var("CARGO_CFG_WINDOWS").is_err() {
        return;
    }
    // WebView2Loader.dll viene en el paquete webview2-com-sys (ver src/loader.rs).
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let meta = std::process::Command::new(env::var("CARGO").unwrap()).args(["metadata", "--format-version=1", "--offline"]).output().expect("cargo metadata");
    let meta: serde_json::Value = serde_json::from_slice(&meta.stdout).expect("cargo metadata");
    let pkg = meta["packages"].as_array().unwrap().iter().find(|p| p["name"] == "webview2-com-sys").expect("webview2-com-sys");
    let dir = PathBuf::from(pkg["manifest_path"].as_str().unwrap()).parent().unwrap().join("x64");
    fs::copy(dir.join("WebView2Loader.dll"), out.join("WebView2Loader.dll")).expect("WebView2Loader.dll");

    let v = env::var("CARGO_PKG_VERSION").unwrap();
    let rc = out.join("galletita.rc");
    let assets = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("assets");
    let path = |f: &str| assets.join(f).to_string_lossy().replace('\\', "/");
    fs::write(&rc, format!(r#"#pragma code_page(65001)
1 ICON "{ico}"
1 24 "{manifest}"
1 VERSIONINFO
FILEVERSION {n},0
PRODUCTVERSION {n},0
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "0C0A04B0"
    BEGIN
      VALUE "ProductName", "GALLETITA Rust"
      VALUE "FileDescription", "GALLETITA Rust"
      VALUE "FileVersion", "{v}"
      VALUE "ProductVersion", "{v}"
      VALUE "OriginalFilename", "GALLETITA-Rust.exe"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x0C0A, 1200
  END
END
"#, ico = path("galletita.ico"), manifest = path("galletita.manifest"), n = v.replace('.', ","))).unwrap();
    embed_resource::compile(&rc, embed_resource::NONE).manifest_required().unwrap();
}
