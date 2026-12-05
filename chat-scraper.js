// Se carga en las ventanas ocultas del chat de Kick y del LIVE de TikTok: lee los comentarios
// nuevos que aparecen en la página y se los pasa a GALLETITA. No escribe nada ni toca la página.
const { ipcRenderer } = require('electron');

const send = (data) => ipcRenderer.send('chatsrc:page', data);
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Texto de un elemento: los emotes (imágenes) se cambian por su nombre.
function textOf(el) {
  if (!el) return '';
  const c = el.cloneNode(true);
  c.querySelectorAll('[data-emote-name]').forEach((e) => e.replaceWith(' ' + e.getAttribute('data-emote-name') + ' '));
  c.querySelectorAll('img[alt]').forEach((e) => e.replaceWith(' ' + e.alt + ' '));
  c.querySelectorAll('svg, title').forEach((e) => e.remove());
  return clean(c.textContent);
}

const PLATFORMS = {
  // Kick (kick.com/popout/CANAL/chat): lista virtual; cada fila tiene un data-index que solo crece.
  kick: {
    rows: () => document.querySelectorAll('[data-index]'),
    key: (row) => Number(row.getAttribute('data-index')),
    parse(row) {
      const name = row.querySelector('button[title]')?.getAttribute('title');
      const sep = [...row.querySelectorAll('span[aria-hidden="true"]')].find((s) => s.textContent.includes(':'));
      const text = textOf(sep?.nextElementSibling);
      return name && text ? { name, text } : null;
    },
    ready: () => document.readyState === 'complete' && !!document.querySelector('[data-index], #chatroom, [id*="chatroom"]'),
  },
  // TikTok (tiktok.com/@USUARIO/live)
  tiktok: {
    rows: () => document.querySelectorAll('[data-e2e="chat-message"]'),
    key: null,
    parse(row) {
      const nameEl = row.querySelector('[data-e2e="message-owner-name"]');
      const name = clean(nameEl?.getAttribute('title') || nameEl?.textContent);
      let text = '';
      for (const node of row.querySelectorAll('*')) {
        if (node.children.length || node.closest('[data-e2e="message-owner-name"]')) continue;
        const t = clean(node.textContent);
        if (t && t !== name && !/^\d{1,3}$/.test(t)) text += (text ? ' ' : '') + t;
      }
      return name && text ? { name, text } : null;
    },
    ready: () => !!document.querySelector('[data-e2e="chat-message"], [data-e2e="chat-room"], [class*="ChatRoom"]'),
  },
};

const plat = /kick\.com$/.test(location.hostname) ? PLATFORMS.kick : /tiktok\.com$/.test(location.hostname) ? PLATFORMS.tiktok : null;

if (plat) {
  const seen = new WeakSet();
  let maxKey = -Infinity;
  let started = false;

  // Marca lo que ya hay (no se lee) o lee lo nuevo.
  function poll(read) {
    for (const row of plat.rows()) {
      if (plat.key) {
        const k = plat.key(row);
        if (!(k > maxKey)) continue;
        const m = plat.parse(row);
        if (!m) continue; // fila aún sin pintar: se vuelve a mirar en la siguiente pasada
        maxKey = k;
        if (read) send({ msg: m });
      } else {
        if (seen.has(row)) continue;
        const m = plat.parse(row);
        if (!m) continue;
        seen.add(row);
        if (read) send({ msg: m });
      }
    }
  }

  const t0 = Date.now();
  const timer = setInterval(() => {
    if (!started) {
      if (plat.ready()) {
        poll(false); // los comentarios que ya estaban al abrir no se leen
        started = true;
        send({ state: 'on' });
      } else if (Date.now() - t0 > 40000) {
        clearInterval(timer);
        send({ state: 'notfound' });
      }
      return;
    }
    poll(true);
  }, 700);
}
