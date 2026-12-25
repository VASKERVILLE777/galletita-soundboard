// Traduce los atajos guardados («Ctrl+Shift+F1», «num5», «MediaPlayPause») a los nombres de tecla estándar.
// Devuelve los modificadores (ctrl, alt, shift, win) y el código de la tecla.
pub struct Accel {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
    pub code: String,
}

pub fn parse(accel: &str) -> Option<Accel> {
    let mut a = Accel { ctrl: false, alt: false, shift: false, meta: false, code: String::new() };
    let parts: Vec<&str> = accel.split('+').collect();
    let (key, mods) = parts.split_last()?;
    for m in mods {
        match *m {
            "Ctrl" => a.ctrl = true,
            "Alt" => a.alt = true,
            "Shift" => a.shift = true,
            "Super" => a.meta = true,
            _ => return None,
        }
    }
    a.code = code(key)?;
    Some(a)
}

fn code(key: &str) -> Option<String> {
    let b = key.as_bytes();
    if b.len() == 1 && b[0].is_ascii_uppercase() {
        return Some(format!("Key{key}"));
    }
    if b.len() == 1 && b[0].is_ascii_digit() {
        return Some(format!("Digit{key}"));
    }
    if key.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=24).contains(&n)) {
        return Some(key.into());
    }
    if let Some(n) = key.strip_prefix("num").filter(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit()) {
        return Some(format!("Numpad{n}"));
    }
    Some(
        match key {
            "Space" | "Tab" | "Enter" | "Backspace" | "Delete" | "Insert" | "Home" | "End" | "PageUp" | "PageDown" | "MediaPlayPause" | "MediaStop" => key,
            "Esc" => "Escape",
            "Up" => "ArrowUp",
            "Down" => "ArrowDown",
            "Left" => "ArrowLeft",
            "Right" => "ArrowRight",
            "-" => "Minus",
            "=" => "Equal",
            "[" => "BracketLeft",
            "]" => "BracketRight",
            ";" => "Semicolon",
            "'" => "Quote",
            "," => "Comma",
            "." => "Period",
            "/" => "Slash",
            "\\" => "Backslash",
            "`" => "Backquote",
            "numadd" => "NumpadAdd",
            "numsub" => "NumpadSubtract",
            "nummult" => "NumpadMultiply",
            "numdiv" => "NumpadDivide",
            "numdec" => "NumpadDecimal",
            "MediaNextTrack" => "MediaTrackNext",
            "MediaPreviousTrack" => "MediaTrackPrevious",
            _ => return None,
        }
        .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traduce_atajos() {
        let a = parse("Ctrl+Shift+F1").unwrap();
        assert!(a.ctrl && a.shift && !a.alt && !a.meta && a.code == "F1");
        for (k, c) in [("1", "Digit1"), ("A", "KeyA"), ("num5", "Numpad5"), ("numadd", "NumpadAdd"), ("-", "Minus"), ("Right", "ArrowRight"), ("Esc", "Escape")] {
            assert_eq!(parse(k).unwrap().code, c);
        }
        assert!(parse("Ctrl+").is_none() && parse("F25").is_none() && parse("Hola+A").is_none());
    }
}
