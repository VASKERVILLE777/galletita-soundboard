// GALLETITA — campana de notificaciones: avisa de una versión nueva y pregunta «ahora» o «más tarde».
export function setupUpdates({ settings, save, $, api, flush }) {
  const panel = $('bellPanel'), bell = $('bellBtn');
  let version = null;   // versión nueva disponible
  let busy = false;     // descargando

  function open(on) {
    panel.hidden = !on;
    bell.setAttribute('aria-expanded', String(on));
    if (!on) return;
    const r = bell.getBoundingClientRect();
    panel.style.left = Math.max(12, Math.min(r.left, innerWidth - panel.offsetWidth - 18)) + 'px';
    panel.style.top = r.bottom + 8 + 'px';
  }

  function render(text) {
    $('bellDot').hidden = !version;
    bell.classList.toggle('new', !!version);
    bell.title = version ? `Versión ${version} disponible` : 'Notificaciones';
    $('updTitle').textContent = version ? `Llegó la versión ${version}` : 'No hay notificaciones';
    $('updText').textContent = text || (version
      ? '¿Quieres actualizar ahora o más tarde? Tus sonidos y ajustes se conservan.'
      : 'Tienes la última versión.');
    $('updAsk').hidden = !version || busy;
    $('updIdle').hidden = !!version;
    $('updTrack').hidden = !busy;
    if (!busy) $('updBar').style.width = '0';
    $('updPage').hidden = true;
  }

  function found(v) {
    if (busy) return;
    const isNew = v && v !== version;
    version = v || null;
    render();
    // Pregunta sola una vez por versión; después de «Más tarde» el aviso se queda en la campana.
    if (isNew && settings.updateLater !== v) open(true);
  }

  async function install() {
    if (busy || !version) return;
    busy = true;
    render('Descargando… GALLETITA se cerrará y se abrirá la versión nueva.');
    try { await flush(); } catch { /* la biblioteca ya guardada sigue intacta */ }
    const r = await api.installUpdate();
    if (r.ok) { $('updText').textContent = 'Abriendo la versión nueva…'; return r; }
    busy = false;
    render(`No se pudo actualizar: ${r.error}. Puedes intentarlo otra vez.`);
    $('updPage').hidden = false;
    return r;
  }

  bell.addEventListener('click', () => open(panel.hidden));
  $('updNow').addEventListener('click', install);
  $('updLater').addEventListener('click', () => { settings.updateLater = version; save(); open(false); });
  $('updPage').addEventListener('click', () => api.openReleases());
  $('updCheck').addEventListener('click', async () => {
    $('updCheck').disabled = true;
    $('updText').textContent = 'Buscando…';
    const r = await api.checkUpdate();
    $('updCheck').disabled = false;
    if (r.error) render('No se pudo buscar. Revisa tu conexión a internet.');
  });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !bell.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });
  api.onUpdate((s) => {
    if (s.type === 'found') found(s.version);
    else if (s.type === 'progress' && busy) {
      $('updBar').style.width = s.pct + '%';
      $('updText').textContent = `Descargando… ${s.pct} %. GALLETITA se cerrará y se abrirá la versión nueva.`;
    }
  });
  render();

  return { found, isOpen: () => !panel.hidden };
}
