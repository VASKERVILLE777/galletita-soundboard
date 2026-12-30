// Biblioteca de sonidos: library.json + carpeta library/ con los audios e imágenes copiados.
// Mismo formato que la GALLETITA de Electron, para poder traer su biblioteca tal cual.
use serde_json::{json, Map, Value};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub const AUDIO_EXT: &[&str] = &["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "webm", "opus"];
pub const IMAGE_EXT: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

pub struct Library {
    pub dir: PathBuf,
    file: PathBuf,
    lock: Mutex<()>,
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn ext_of(name: &str) -> String {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn base_name(name: &str) -> Option<String> {
    let n = Path::new(name).file_name()?.to_string_lossy().to_string();
    // Un nombre con «:» abriría otra unidad o un flujo alternativo de NTFS.
    (!n.contains([':', '\\', '/'])).then_some(n)
}

impl Library {
    /// Abre la biblioteca de `data`. Si aún no existe y se indica `import`, trae la de la GALLETITA de Electron.
    pub fn open(data: &Path, import: Option<&Path>) -> io::Result<Library> {
        let lib = Library { dir: data.join("library"), file: data.join("library.json"), lock: Mutex::new(()) };
        fs::create_dir_all(&lib.dir)?;
        if !lib.file.exists() {
            let start = match import {
                Some(old) if old.join("library.json").exists() => lib.import(old)?,
                _ => json!({ "boards": [], "settings": {} }),
            };
            lib.write(&start)?;
        }
        Ok(lib)
    }

    // Copia la biblioteca de Electron sin modificarla. Los archivos se enlazan (no ocupan el doble); si el
    // disco no lo permite, se copian. GALLETITA nunca reescribe un audio: borrar aquí no borra allí.
    fn import(&self, old: &Path) -> io::Result<Value> {
        let mut data: Value = serde_json::from_slice(&fs::read(old.join("library.json"))?).unwrap_or_else(|_| json!({}));
        if let Ok(entries) = fs::read_dir(old.join("library")) {
            for e in entries.flatten() {
                let to = self.dir.join(e.file_name());
                if e.path().is_file() && !to.exists() && fs::hard_link(e.path(), &to).is_err() {
                    fs::copy(e.path(), &to)?;
                }
            }
        }
        if let Some(s) = data.get_mut("settings").and_then(Value::as_object_mut) {
            // Las salidas de audio tienen otros identificadores aquí; «Más tarde» era para otra app.
            for k in ["outputs", "outputId", "virtualId", "updateLater"] {
                s.shift_remove(k);
            }
            s.insert("importada".into(), json!(true));
        }
        Ok(data)
    }

    /// { boards: [{ id, name, sounds }], activeBoardId, settings }
    pub fn read(&self) -> Value {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let data: Value = fs::read(&self.file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| json!({}));
        let mut boards: Vec<Value> = data["boards"]
            .as_array()
            .map(|l| l.iter().filter(|b| b["id"].as_str().is_some_and(|s| !s.is_empty())).cloned().collect())
            .unwrap_or_default();
        for b in &mut boards {
            if !b["sounds"].is_array() {
                b["sounds"] = json!([]);
            }
            if b["name"].as_str().unwrap_or("").is_empty() {
                b["name"] = json!("Soundboard");
            }
        }
        if boards.is_empty() {
            let sounds = if data["sounds"].is_array() { data["sounds"].clone() } else { json!([]) };
            boards.push(json!({ "id": new_id(), "name": "Principal", "sounds": sounds }));
        }
        let active = match data["activeBoardId"].as_str() {
            Some(id) if boards.iter().any(|b| b["id"] == id) => json!(id),
            _ => boards[0]["id"].clone(),
        };
        let settings = if data["settings"].is_object() { data["settings"].clone() } else { json!({}) };
        json!({ "boards": boards, "activeBoardId": active, "settings": settings })
    }

    pub fn write(&self, data: &Value) -> io::Result<()> {
        if !data["boards"].is_array() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "biblioteca no válida"));
        }
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(data)?)?;
        fs::rename(&tmp, &self.file)
    }

    fn sound(name: &str, audio: String) -> Value {
        json!({ "id": new_id(), "name": name, "audio": audio, "image": null, "volume": 1 })
    }

    /// Guarda un archivo con un nombre único y devuelve ese nombre.
    pub fn store(&self, original: &str, bytes: &[u8], allowed: &[&str]) -> Option<String> {
        let ext = ext_of(original);
        if bytes.is_empty() || !allowed.contains(&ext.as_str()) {
            return None;
        }
        let name = format!("{}.{ext}", new_id());
        fs::write(self.dir.join(&name), bytes).ok()?;
        Some(name)
    }

    pub fn copy_in(&self, src: &Path, allowed: &[&str]) -> Option<String> {
        let ext = ext_of(&src.to_string_lossy());
        if !allowed.contains(&ext.as_str()) || !src.is_file() {
            return None;
        }
        let name = format!("{}.{ext}", new_id());
        fs::copy(src, self.dir.join(&name)).ok()?;
        Some(name)
    }

    pub fn add_paths(&self, paths: &[PathBuf]) -> Value {
        paths
            .iter()
            .filter_map(|p| {
                let audio = self.copy_in(p, AUDIO_EXT)?;
                Some(Self::sound(&p.file_stem()?.to_string_lossy(), audio))
            })
            .collect()
    }

    pub fn add_upload(&self, name: &str, bytes: &[u8]) -> Option<Value> {
        let audio = self.store(name, bytes, AUDIO_EXT)?;
        Some(Self::sound(&Path::new(name).file_stem()?.to_string_lossy(), audio))
    }

    pub fn add_recording(&self, name: &str, flac: &[u8]) -> Option<Value> {
        let audio = self.store("grabacion.flac", flac, AUDIO_EXT)?;
        let name: String = name.chars().take(60).collect();
        // Las grabaciones empiezan al 150 % de volumen (se cambia en el panel de cada una).
        Some(json!({ "id": new_id(), "name": name, "audio": audio, "image": null, "volume": 1.5, "rec": true }))
    }

    /// Agrega un audio recién bajado (la fecha de la lista es la de ahora).
    pub fn add_download(&self, name: &str, file: &Path) -> Option<Value> {
        Some(Self::sound(name, self.copy_in(file, AUDIO_EXT)?))
    }

    pub fn file(&self, name: &str) -> Option<PathBuf> {
        Some(self.dir.join(base_name(name)?))
    }

    /// Tamaño y fecha de modificación (vista de lista).
    pub fn stat(&self, names: &[String]) -> Value {
        let mut out = Map::new();
        for n in names {
            let Some(meta) = self.file(n).and_then(|p| fs::metadata(p).ok()) else { continue };
            out.insert(n.clone(), json!({ "size": meta.len(), "mtime": mtime_ms(&meta) }));
        }
        Value::Object(out)
    }

    pub fn delete(&self, names: &[String]) {
        for n in names.iter().filter(|n| !n.is_empty()) {
            if let Some(p) = self.file(n) {
                let _ = fs::remove_file(p);
            }
        }
    }
}

pub fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("galletita-{}", new_id()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn trae_la_biblioteca_de_electron_sin_tocarla() {
        let (old, new) = (tmp(), tmp());
        fs::create_dir_all(old.join("library")).unwrap();
        fs::write(old.join("library/a.mp3"), b"audio").unwrap();
        let original = json!({ "boards": [{ "id": "b1", "name": "Drip", "sounds": [{ "id": "s1", "name": "Uno", "audio": "a.mp3" }] }],
            "activeBoardId": "b1", "settings": { "sfxVolume": 30, "outputs": ["viejo"], "hotkeys": { "stop": "F1" } } });
        fs::write(old.join("library.json"), original.to_string()).unwrap();

        let lib = Library::open(&new, Some(&old)).unwrap();
        let got = lib.read();
        assert_eq!(got["boards"], original["boards"]);
        assert_eq!(got["settings"]["sfxVolume"], 30);
        assert_eq!(got["settings"]["hotkeys"]["stop"], "F1");
        assert!(got["settings"].get("outputs").is_none());
        // Borrar en la nueva no borra en la original.
        lib.delete(&["a.mp3".into()]);
        assert!(!new.join("library/a.mp3").exists());
        assert_eq!(fs::read(old.join("library/a.mp3")).unwrap(), b"audio");
        assert_eq!(fs::read_to_string(old.join("library.json")).unwrap(), original.to_string());
        // La segunda vez no se vuelve a importar.
        lib.write(&json!({ "boards": [], "settings": {} })).unwrap();
        assert_eq!(Library::open(&new, Some(&old)).unwrap().read()["boards"][0]["name"], "Principal");
    }

    #[test]
    fn no_sale_de_su_carpeta() {
        let d = tmp();
        let lib = Library::open(&d, None).unwrap();
        lib.delete(&["../library.json".into()]);
        assert!(d.join("library.json").exists());
        assert_eq!(lib.file("../library.json").unwrap(), d.join("library/library.json"));
        assert!(lib.file("C:x").is_none());
        assert!(lib.add_upload("virus.exe", b"x").is_none());
        assert_eq!(lib.add_upload("Risa larga.MP3", b"x").unwrap()["name"], "Risa larga");
    }

    #[test]
    fn archivo_dañado_no_rompe_el_arranque() {
        let d = tmp();
        fs::write(d.join("library.json"), "{mal").unwrap();
        assert_eq!(Library::open(&d, None).unwrap().read()["boards"].as_array().unwrap().len(), 1);
    }
}
