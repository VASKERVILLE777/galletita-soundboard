// «Grabar audio»: graba lo que suena en el equipo (la salida predeterminada de Windows, por WASAPI loopback)
// y lo guarda en FLAC, sin pérdida de calidad. Mientras no suena nada, Windows no manda datos: se rellena
// con silencio para que la grabación dure lo que duró de verdad.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

pub const RATE: usize = 48000;
const MAX_FRAMES: usize = RATE * (10 * 60 + 5);
const SILENCE: f32 = 0.0003; // ≈ -70 dBFS: por debajo se considera que no sonó nada

#[derive(Default)]
struct Take {
    pcm: Vec<i16>, // estéreo intercalado
    peak: f32,
    error: Option<String>,
}

impl Take {
    fn frames(&self) -> usize {
        self.pcm.len() / 2
    }
    fn push(&mut self, l: f32, r: f32) {
        if self.frames() >= MAX_FRAMES {
            return;
        }
        for v in [l, r] {
            self.peak = self.peak.max(v.abs());
            self.pcm.push((v.clamp(-1.0, 1.0) * 32767.0).round() as i16);
        }
    }
    #[cfg_attr(not(windows), allow(dead_code))]
    fn pad_to(&mut self, frames: usize) {
        self.pcm.resize(frames.min(MAX_FRAMES).max(self.frames()) * 2, 0);
    }
}

pub struct Recorder {
    stop: Arc<AtomicBool>,
    take: Arc<Mutex<Take>>,
    thread: JoinHandle<()>,
}

impl Recorder {
    /// Empieza a grabar. `ended` se llama si Windows corta la grabación (p. ej. se quitó el dispositivo).
    pub fn start(ended: impl Fn() + Send + 'static) -> Result<Recorder, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let take = Arc::new(Mutex::new(Take::default()));
        let (tx, rx) = std::sync::mpsc::channel();
        let (s, t) = (stop.clone(), take.clone());
        let thread = std::thread::spawn(move || {
            if let Err(e) = capture(&s, &t, &tx) {
                t.lock().unwrap().error = Some(e.clone());
                if tx.send(Err(e)).is_ok() && !s.load(Ordering::Relaxed) {
                    ended();
                }
            }
        });
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(Recorder { stop, take, thread }),
            Ok(Err(e)) => Err(e),
            Err(_) => {
                stop.store(true, Ordering::Relaxed);
                Err("Windows no entregó el audio".into())
            }
        }
    }

    /// Detiene y devuelve el FLAC, o None si no sonó nada.
    pub fn finish(self) -> Result<Option<Vec<u8>>, String> {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.thread.join();
        let take = std::mem::take(&mut *self.take.lock().unwrap_or_else(|e| e.into_inner()));
        if take.peak < SILENCE {
            return match take.error {
                Some(e) => Err(e),
                None => Ok(None),
            };
        }
        encode(&take.pcm).map(Some)
    }
}

fn encode(pcm: &[i16]) -> Result<Vec<u8>, String> {
    use flacenc::component::BitRepr;
    use flacenc::error::Verify;
    let samples: Vec<i32> = pcm.iter().map(|&v| v as i32).collect();
    let cfg = flacenc::config::Encoder::default().into_verified().map_err(|e| format!("{e:?}"))?;
    let src = flacenc::source::MemSource::from_samples(&samples, 2, 16, RATE);
    let stream = flacenc::encode_with_fixed_block_size(&cfg, src, cfg.block_size).map_err(|e| format!("{e:?}"))?;
    let mut sink = flacenc::bitsink::ByteSink::new();
    stream.write(&mut sink).map_err(|e| format!("{e:?}"))?;
    Ok(sink.as_slice().to_vec())
}

type Ready = std::sync::mpsc::Sender<Result<(), String>>;

#[cfg(windows)]
fn capture(stop: &AtomicBool, take: &Mutex<Take>, ready: &Ready) -> Result<(), String> {
    use std::time::Instant;
    wasapi::initialize_mta().ok().map_err(|e| e.to_string())?;
    let mut t0: Option<Instant> = None;
    let mut fails = 0;
    loop {
        let r = capture_device(stop, take, &mut t0, &mut fails, ready);
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        // Se cambió o desconectó la salida predeterminada: se sigue con la nueva.
        fails += 1;
        if t0.is_none() || fails > 5 {
            return r.map_err(|e| e.to_string());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

#[cfg(windows)]
fn capture_device(stop: &AtomicBool, take: &Mutex<Take>, t0: &mut Option<std::time::Instant>, fails: &mut u32, ready: &Ready) -> Result<(), Box<dyn std::error::Error>> {
    use std::collections::VecDeque;
    use std::time::Instant;
    use wasapi::{DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};
    let device = DeviceEnumerator::new()?.get_default_device(Direction::Render)?;
    let mut client = device.get_iaudioclient()?;
    let format = WaveFormat::new(32, 32, SampleType::Float, RATE, 2, None);
    let mode = StreamMode::PollingShared { autoconvert: true, buffer_duration_hns: 5_000_000 };
    // Capturar de una salida = loopback.
    client.initialize_client(&format, Direction::Capture, mode, None)?;
    let cap = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let start = *t0.get_or_insert_with(|| {
        let _ = ready.send(Ok(()));
        Instant::now()
    });
    let mut queue: VecDeque<u8> = VecDeque::new();
    let mut last_data = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        while cap.get_next_packet_size()?.unwrap_or(0) > 0 {
            cap.read_from_device_to_deque(&mut queue)?;
        }
        let mut t = take.lock().unwrap();
        let n = queue.len() / 8;
        if n > 0 {
            last_data = Instant::now();
            *fails = 0;
            let bytes: Vec<u8> = queue.drain(..n * 8).collect();
            for f in bytes.chunks_exact(8) {
                t.push(f32::from_le_bytes([f[0], f[1], f[2], f[3]]), f32::from_le_bytes([f[4], f[5], f[6], f[7]]));
            }
        } else if last_data.elapsed() > Duration::from_millis(80) {
            t.pad_to((start.elapsed().as_secs_f64() * RATE as f64) as usize);
        }
        drop(t);
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = client.stop_stream();
    Ok(())
}

// Fuera de Windows (servidor de desarrollo): un tono flojo, para probar la interfaz.
#[cfg(not(windows))]
fn capture(stop: &AtomicBool, take: &Mutex<Take>, ready: &Ready) -> Result<(), String> {
    let _ = ready.send(Ok(()));
    let mut i = 0u32;
    while !stop.load(Ordering::Relaxed) {
        let mut t = take.lock().unwrap();
        for _ in 0..RATE / 100 {
            let v = (i as f32 * std::f32::consts::TAU * 440.0 / RATE as f32).sin() * 0.1;
            t.push(v, v);
            i += 1;
        }
        drop(t);
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graba_y_codifica_flac() {
        let r = Recorder::start(|| {}).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let flac = r.finish().unwrap().unwrap();
        assert_eq!(&flac[..4], b"fLaC");
    }

    #[test]
    fn rellena_silencios_y_respeta_el_maximo() {
        let mut t = Take::default();
        t.push(0.5, -0.5);
        t.pad_to(100);
        assert_eq!((t.frames(), t.peak), (100, 0.5));
        t.pad_to(50);
        assert_eq!(t.frames(), 100);
        t.pad_to(usize::MAX / 4);
        assert_eq!(t.frames(), MAX_FRAMES);
    }
}
