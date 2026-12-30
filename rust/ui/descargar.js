// «Descargar audio»: panel para bajar el sonido de un enlace a la soundboard que se elija. La descarga la hace
// Rust (src/download.rs) y sigue aunque se cierre el panel: el botón muestra el avance.
export function setupDownload({ $, api, toast, boards, activeId, onSaved, onName }) {
  const btn = $('dlBtn'), panel = $('dlPanel'), label = btn.querySelector('span'), url = $('dlUrl'), list = $('dlBoard');
  let busy = false;
  let naming = null; // sonido recién bajado que espera su nombre

  function fillBoards(chosen) {
    list.replaceChildren(...boards().map((b) => new Option(b.name, b.id)));
    list.value = boards().some((b) => b.id === chosen) ? chosen : activeId();
  }

  function open(on) {
    if (!on && naming) finishName($('dlName').value);
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (!on) { if (panel.contains(document.activeElement)) document.activeElement.blur(); return; }
    fillBoards(busy ? list.value : activeId());
    const r = btn.getBoundingClientRect();
    panel.style.left = Math.max(12, Math.min(r.left, innerWidth - panel.offsetWidth - 18)) + 'px';
    panel.style.top = r.bottom + 8 + 'px';
    if (naming) { $('dlName').focus(); $('dlName').select(); }
    else if (!busy) { url.focus(); url.select(); }
  }

  function say(text = '', bad = false) {
    $('dlText').textContent = text;
    $('dlText').hidden = !text;
    $('dlText').classList.toggle('bad', bad);
  }

  function paint(pct) {
    btn.classList.toggle('busy', busy);
    label.textContent = naming ? 'Poner nombre' : !busy ? 'Descargar audio' : pct == null ? 'Descargando…' : `Descargando ${pct} %`;
    for (const el of [url, list, $('dlPaste'), $('dlGo')]) el.disabled = busy;
    $('dlCancel').hidden = !busy;
    $('dlCancel').disabled = false;
    $('dlTrack').hidden = !busy;
    $('dlBar').style.width = (pct ?? 0) + '%';
  }

  // Ya está guardado con el título de la página; aquí se le pone el nombre definitivo.
  function askName(sound, note) {
    naming = sound;
    $('dlDone').textContent = note;
    $('dlName').value = sound.name;
    $('dlForm').hidden = true;
    $('dlNaming').hidden = false;
    // Si se está escribiendo en otra parte, no se le quita el teclado.
    const el = document.activeElement;
    const typing = document.querySelector('dialog[open]') || (el && !panel.contains(el) && el.matches('input:not([type=range], [type=checkbox]), textarea'));
    if (!typing) open(true);
    else toast(`«${sound.name}» ya se descargó. Pulsa «Poner nombre» para cambiárselo.`, 6000);
    paint();
  }
  function finishName(value) {
    const sound = naming, name = value.trim();
    naming = null;
    $('dlForm').hidden = false;
    $('dlNaming').hidden = true;
    say();
    paint();
    if (name && name !== sound.name) onName(sound, name);
    toast(`Guardado como «${sound.name}».`);
  }
  function saveName() {
    if (!$('dlName').value.trim()) { $('dlName').placeholder = 'Escribe un nombre'; $('dlName').focus(); return; }
    open(false);
  }

  async function run() {
    if (naming) { saveName(); return; }
    if (busy) return;
    if (!url.value.trim()) { say('Pega primero el enlace.', true); url.focus(); return; }
    const boardId = list.value;
    busy = true;
    paint();
    say('Empezando…');
    let done = null;
    try {
      const r = await api.downloadAudio(url.value);
      if (r.cancelled) say('Descarga cancelada.');
      else {
        const b = await onSaved(r.sound, boardId);
        const more = r.count > 1 ? ` El enlace era una lista de ${r.count}: se bajó solo el primero.` : '';
        url.value = '';
        done = [r.sound, `Se guardó en «${b.name}».${more}`];
      }
    } catch (err) {
      const error = err.message || String(err);
      say(error, true);
      if (panel.hidden) toast(error, 8000);
    }
    busy = false;
    paint();
    if (done) askName(...done);
    else if (!panel.hidden) url.focus();
  }

  btn.addEventListener('click', () => open(panel.hidden));
  panel.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  $('dlSave').addEventListener('click', saveName);
  $('dlName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveName(); } });
  $('dlCancel').addEventListener('click', () => { $('dlCancel').disabled = true; say('Cancelando…'); api.cancelDownload(); });
  $('dlPaste').addEventListener('click', async () => {
    let text;
    try { text = (await navigator.clipboard.readText()).trim(); } catch { say('Pégalo con Ctrl+V y pulsa Enter.'); url.focus(); return; }
    if (!/https?:\/\/\S/i.test(text)) { say('Lo que copiaste no es un enlace.', true); url.focus(); return; }
    url.value = text;
    run(); // pegar ya empieza la descarga
  });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.stopPropagation(); if (naming) $('dlName').value = ''; open(false); btn.focus(); } }, true);
  api.onDownload((s) => { if (busy && !$('dlCancel').disabled) { paint(s.pct); say(s.text); } });
  paint();
}
