// Versiones nuevas. La edición en Rust tiene sus propias publicaciones en GitHub (etiqueta «rust-vX.Y.Z» y archivo
// GALLETITA-Rust-X.Y.Z.exe), aparte de las de Electron, para que ninguna de las dos instale la otra.
//
// Siempre queda un solo exe: Windows no deja borrar un exe abierto, pero sí cambiarle el nombre. El actual pasa a
// llamarse «.viejo», el nuevo ocupa su lugar y al abrir se borra el viejo. Los accesos directos siguen sirviendo.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

const REPO: &str = "VASKERVILLE777/galletita-soundboard";
pub const RELEASES_URL: &str = "https://github.com/VASKERVILLE777/galletita-soundboard/releases";

#[derive(Clone, Debug, PartialEq)]
pub struct Update {
    pub version: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

/// Cliente HTTPS que usa los certificados de Windows (también funciona con antivirus que revisan el tráfico).
pub fn agent(timeout: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_global(timeout)
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .build()
        .into()
}

fn parse(v: &str) -> Option<[u32; 3]> {
    let mut it = v.split('.').map(|n| if n.bytes().all(|b| b.is_ascii_digit()) { n.parse().ok() } else { None });
    let out = [it.next()??, it.next()??, it.next()??];
    it.next().is_none().then_some(out)
}

/// La publicación más nueva que `current` que traiga su exe y su huella.
fn pick(releases: &Value, current: &str) -> Option<Update> {
    let now = parse(current)?;
    releases
        .as_array()?
        .iter()
        .filter(|r| r["draft"] != true)
        .filter_map(|r| {
            let version = r["tag_name"].as_str()?.strip_prefix("rust-v")?;
            let v = parse(version).filter(|v| *v > now)?;
            let name = format!("GALLETITA-Rust-{version}.exe");
            let a = r["assets"].as_array()?.iter().find(|a| a["name"] == name.as_str() && a["state"] == "uploaded")?;
            let sha256 = a["digest"].as_str()?.strip_prefix("sha256:").filter(|s| s.len() == 64)?.to_lowercase();
            let url = a["browser_download_url"].as_str().filter(|u| u.starts_with(&format!("{RELEASES_URL}/download/")))?;
            Some((v, Update { version: version.into(), url: url.into(), size: a["size"].as_u64()?, sha256 }))
        })
        .max_by_key(|(v, _)| *v)
        .map(|(_, u)| u)
}

pub fn check(current: &str) -> Result<Option<Update>, String> {
    let mut res = agent(Some(Duration::from_secs(20)))
        .get(format!("https://api.github.com/repos/{REPO}/releases?per_page=50"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "GALLETITA")
        .call()
        .map_err(|e| e.to_string())?;
    match res.status().as_u16() {
        200 => {
            let v: Value = res.body_mut().read_json().map_err(|e| e.to_string())?;
            Ok(pick(&v, current))
        }
        404 => Ok(None),
        s => Err(format!("GitHub respondió {s}")),
    }
}

/// Descarga el exe y lo comprueba contra la huella publicada antes de darlo por bueno.
pub fn download(up: &Update, dir: &Path, progress: impl Fn(u32)) -> Result<PathBuf, String> {
    let res = agent(None).get(&up.url).header("User-Agent", "GALLETITA").call().map_err(|e| e.to_string())?;
    if res.status().as_u16() != 200 {
        return Err(format!("GitHub respondió {}", res.status().as_u16()));
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = dir.join("GALLETITA-Rust.part");
    let r = save(res.into_body().into_reader(), up, &part, progress);
    if r.is_err() {
        let _ = fs::remove_file(&part);
    }
    r.map(|_| part)
}

fn save(mut from: impl Read, up: &Update, part: &Path, progress: impl Fn(u32)) -> Result<(), String> {
    let mut f = fs::File::create(part).map_err(|e| e.to_string())?;
    let (mut hash, mut got, mut last, mut buf) = (Sha256::new(), 0u64, 101, vec![0u8; 65536]);
    loop {
        let n = from.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        got += n as u64;
        if got > up.size {
            return Err("la descarga no coincide con la publicada".into());
        }
        hash.update(&buf[..n]);
        f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        let pct = (got * 100 / up.size.max(1)) as u32;
        if pct != last {
            last = pct;
            progress(pct);
        }
    }
    f.sync_all().map_err(|e| e.to_string())?;
    let hex: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != up.size || hex != up.sha256 {
        return Err("la descarga llegó incompleta o dañada".into());
    }
    Ok(())
}

fn old_name(exe: &Path) -> PathBuf {
    exe.with_extension("exe.viejo")
}

/// Pone el exe nuevo en el lugar del actual. Si algo falla, deja el que había.
pub fn swap(new: &Path, exe: &Path) -> Result<(), String> {
    let (old, next) = (old_name(exe), exe.with_extension("exe.nuevo"));
    let _ = fs::remove_file(&old);
    fs::copy(new, &next).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(exe, &old) {
        let _ = fs::remove_file(&next);
        return Err(e.to_string());
    }
    if let Err(e) = fs::rename(&next, exe) {
        let _ = fs::rename(&old, exe);
        let _ = fs::remove_file(&next);
        return Err(e.to_string());
    }
    let _ = fs::remove_file(new);
    Ok(())
}

pub fn clean(exe: &Path) {
    let _ = fs::remove_file(old_name(exe));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rel(tag: &str, name: &str, digest: &str) -> Value {
        json!({ "tag_name": tag, "draft": false, "prerelease": true, "assets": [{ "name": name, "state": "uploaded", "size": 3, "digest": digest,
            "browser_download_url": format!("{RELEASES_URL}/download/{tag}/{name}") }] })
    }

    #[test]
    fn elige_solo_versiones_de_rust_mas_nuevas() {
        let d = format!("sha256:{}", "a".repeat(64));
        let list = json!([
            rel("v9.9.9", "GALLETITA-9.9.9.exe", &d),
            rel("rust-v1.0.9", "GALLETITA-Rust-1.0.9.exe", &d),
            rel("rust-v1.0.10", "GALLETITA-Rust-1.0.10.exe", &d),
            rel("rust-v2.0.0", "GALLETITA-Rust-2.0.0.exe", "sin huella"),
        ]);
        assert_eq!(pick(&list, "1.0.0").unwrap().version, "1.0.10");
        assert!(pick(&list, "1.0.10").is_none());
    }

    #[test]
    fn comprueba_la_descarga_y_reemplaza_el_exe() {
        let dir = std::env::temp_dir().join(format!("galletita-up-{}", crate::library::new_id()));
        fs::create_dir_all(&dir).unwrap();
        let sha: String = Sha256::digest(b"new").iter().map(|b| format!("{b:02x}")).collect();
        let up = Update { version: "1.0.1".into(), url: String::new(), size: 3, sha256: sha };
        let (part, exe) = (dir.join("d.part"), dir.join("GALLETITA-Rust.exe"));
        assert!(save(&b"bad"[..], &up, &part, |_| {}).is_err());
        assert!(save(&b"news"[..], &up, &part, |_| {}).is_err());
        save(&b"new"[..], &up, &part, |_| {}).unwrap();
        fs::write(&exe, "old").unwrap();
        swap(&part, &exe).unwrap();
        assert_eq!(fs::read_to_string(&exe).unwrap(), "new");
        clean(&exe);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }
}
