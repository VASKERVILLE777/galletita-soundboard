// «Grabar audio»: graba lo que se oye en el equipo y lo agrega como un sonido más. La captura la hace Rust
// (src/recording.rs); aquí están el botón, el contador y lo que se guarda al terminar.
const MAX_SECONDS = 10 * 60; // al llegar aquí se detiene y se guarda sola

export function setupRecording({ $, api, toast, onSaved, onDone }) {
  const btn = $('recordBtn');
  let rec = null;       // { startedAt, timer, done }
  let starting = false;

  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function paint() {
    btn.classList.toggle('recording', !!rec);
    btn.textContent = rec ? (rec.done ? 'Guardando…' : `Detener ${fmt((performance.now() - rec.startedAt) / 1000)}`) : 'Grabar audio';
    btn.title = rec ? 'Detener y guardar la grabación' : 'Grabar lo que estás escuchando en el PC';
  }

  async function start() {
    if (rec || starting) return;
    starting = true;
    try {
      await api.startRecording();
      rec = { startedAt: performance.now() };
      rec.timer = setInterval(() => {
        paint();
        if (performance.now() - rec.startedAt >= MAX_SECONDS * 1000) stop();
      }, 250);
    } catch (err) {
      toast('No se pudo grabar el audio: ' + err.message, 6000);
    } finally {
      starting = false;
      paint();
    }
  }

  // Detiene, guarda y devuelve el sonido nuevo (o null si no se guardó nada).
  function stop({ quiet = false } = {}) {
    if (!rec) return Promise.resolve(null);
    if (!rec.done) { rec.done = finish(rec, quiet); paint(); }
    return rec.done;
  }

  async function finish(r, quiet) {
    clearInterval(r.timer);
    let saved = null;
    try {
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
      const name = `Grabación ${p2(d.getDate())}-${p2(d.getMonth() + 1)} ${p2(d.getHours())}.${p2(d.getMinutes())}.${p2(d.getSeconds())}`;
      const sound = await api.stopRecording(name);
      if (sound.silent) {
        toast('No se grabó nada porque no sonó nada. Se graba la salida predeterminada de Windows.', 7000);
        return null;
      }
      await onSaved(sound);
      return (saved = sound);
    } catch (err) {
      toast('No se pudo guardar la grabación: ' + err.message, 8000);
      return null;
    } finally {
      rec = null;
      paint();
      if (saved && !quiet) onDone(saved);
    }
  }

  const toggle = () => (rec ? stop() : start());
  btn.addEventListener('click', toggle);
  api.onRecordingEnded(() => stop()); // Windows cortó la captura: se guarda lo grabado
  paint();
  return { start, stop, toggle, isRecording: () => !!rec };
}
