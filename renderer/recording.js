// Graba lo que se oye en el equipo (la salida predeterminada de Windows) y lo agrega como un sonido más.
//
// El audio llega por getDisplayMedia: main.js responde con el sonido del sistema ('loopback') y, como vídeo,
// la propia ventana de GALLETITA (Chromium obliga a pedir vídeo). Esa pista de vídeo se corta al instante.

const MAX_SECONDS = 10 * 60;   // al llegar aquí se detiene y se guarda sola
const SILENCE = 0.0003;        // ≈ -70 dBFS: por debajo se considera que no sonó nada

export function setupRecording({ $, api, toast, onSaved, onDone }) {
  const btn = $('recordBtn');
  let rec = null;       // { stream, ctx, recorder, chunks, analyser, peak, startedAt, timer, done }
  let starting = false;
  let closing = false;

  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function paint() {
    btn.classList.toggle('recording', !!rec);
    btn.textContent = rec ? `■ Detener ${fmt((performance.now() - rec.startedAt) / 1000)}` : '● Grabar audio';
    btn.title = rec ? 'Detener y guardar la grabación' : 'Grabar lo que estás escuchando en el PC';
  }

  async function start() {
    if (rec || starting) return;
    starting = true;
    let stream, ctx;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      stream.getVideoTracks().forEach((t) => t.stop());
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error('Windows no entregó el audio');
      // Contexto propio y sin salida: rellena los silencios (Windows no manda datos cuando no suena nada).
      ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
      await ctx.resume();
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 32768; // ≈ 0,7 s: cubre de sobra el tiempo entre dos medidas
      const dest = ctx.createMediaStreamDestination();
      dest.channelCount = 2;
      src.connect(analyser);
      src.connect(dest);
      const recorder = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 });
      const r = { stream, ctx, recorder, chunks: [], analyser, peak: 0, startedAt: performance.now() };
      const buf = new Float32Array(analyser.fftSize);
      r.measure = () => {
        analyser.getFloatTimeDomainData(buf);
        for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > r.peak) r.peak = v; }
      };
      recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
      r.stopped = new Promise((res) => { recorder.onstop = res; });
      track.onended = () => stop(); // p. ej. si se desconecta el dispositivo: se guarda lo grabado
      recorder.start(1000);
      r.timer = setInterval(() => {
        r.measure(); paint();
        if (performance.now() - r.startedAt >= MAX_SECONDS * 1000) { stop(); }
      }, 250);
      rec = r;
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close().catch(() => {});
      toast('No se pudo grabar el audio: ' + (err.message || err), 6000);
    } finally {
      starting = false;
      paint();
    }
  }

  // Detiene, guarda y devuelve el sonido nuevo (o null si no se guardó nada).
  function stop() {
    if (!rec) return Promise.resolve(null);
    if (!rec.done) rec.done = finish(rec);
    return rec.done;
  }

  async function finish(r) {
    clearInterval(r.timer);
    r.measure();
    let saved = null;
    try {
      if (r.recorder.state !== 'inactive') r.recorder.stop();
      await r.stopped;
      if (r.peak < SILENCE) {
        toast('No se grabó nada porque no sonó nada. Se graba la salida predeterminada de Windows.', 7000);
        return null;
      }
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
      const name = `Grabación ${p2(d.getDate())}-${p2(d.getMonth() + 1)} ${p2(d.getHours())}.${p2(d.getMinutes())}.${p2(d.getSeconds())}`;
      const data = await new Blob(r.chunks, { type: 'audio/webm' }).arrayBuffer();
      const sound = await api.saveRecording(name, data);
      if (!sound) throw new Error('la grabación llegó vacía');
      await onSaved(sound);
      saved = sound;
      return sound;
    } catch (err) {
      toast('No se pudo guardar la grabación: ' + (err.message || err), 8000);
      return null;
    } finally {
      r.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
      r.ctx.close().catch(() => {});
      rec = null;
      paint();
      if (saved && !closing) onDone(saved);
    }
  }

  const toggle = () => (rec ? stop() : start());
  btn.addEventListener('click', toggle);

  // Cerrar GALLETITA mientras graba: primero se guarda y luego se cierra.
  window.addEventListener('beforeunload', (e) => {
    if (!rec) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    stop().finally(() => window.close());
  });

  paint();
  return { start, stop, toggle, isRecording: () => !!rec };
}
