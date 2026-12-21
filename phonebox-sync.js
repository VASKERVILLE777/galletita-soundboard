// GALLETITA ↔ PhoneBox: una página «GALLETITA» en PhoneBox con el aspecto de la app (soundboards a la izquierda y
// los sonidos en cuadrícula). Se vuelve a generar sola cada vez que cambia la biblioteca, así que los sonidos y
// soundboards nuevos, borrados, renombrados o movidos aparecen en el teléfono sin hacer nada.
//
// Cómo suena: la página es un widget «Custom HTML» de PhoneBox. Al tocar un sonido llama a phonebox.run('gtt', n);
// PhoneBox ejecuta la tecla «gtt» (curl.exe ... -d n) y GALLETITA recibe /num?n en 127.0.0.1. n = 0 es «Parar»,
// n = 1, 2, 3… son los sonidos en el orden de la última sincronización (ver numMap).
// Solo se tocan la tecla y la página con id «gtt…»; todo lo demás de PhoneBox se queda como está.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PB_PORT_FILE = path.join(process.env.APPDATA || '', 'PhoneBox', 'running-port');
const KEY_ID = 'gtt';
const PAGE_ID = 'gtt-galletita';
const ours = (x) => typeof x?.id === 'string' && (x.id === KEY_ID || x.id.startsWith('gtt-'));

function pbPort() {
  try { const p = parseInt(fs.readFileSync(PB_PORT_FILE, 'utf8'), 10); if (p > 0) return p; } catch {}
  return 8765;
}

function request(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: pbPort(), method, path: p, headers, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('PhoneBox no responde')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// Lista plana de sonidos en el orden de la biblioteca: posición + 1 = número que manda el teléfono.
function numMap(boards) {
  return boards.flatMap((b) => (b.sounds || []).map((s) => s.id));
}

// Miniatura pequeña (data URL) de la imagen de un sonido, si tiene; así el teléfono la ve sin pedir nada al PC.
function thumb(libDir, file) {
  if (!file || !libDir) return '';
  try {
    const { nativeImage } = require('electron');
    const img = nativeImage.createFromPath(path.join(libDir, path.basename(file)));
    if (img.isEmpty()) return '';
    return 'data:image/jpeg;base64,' + img.resize({ width: 96, height: 96, quality: 'good' }).toJPEG(70).toString('base64');
  } catch { return ''; }
}

// Fecha de modificación del audio (la misma que usa la vista de lista del escritorio para ordenar).
function mtime(libDir, file) {
  try { return Math.round(fs.statSync(path.join(libDir, path.basename(file))).mtimeMs); } catch { return 0; }
}

function pageHtml(boards, libDir, settings = {}) {
  let n = 0;
  // El mismo orden que tiene GALLETITA en el escritorio (vista de lista ordenada por nombre o fecha; si no, el orden propio).
  const ls = settings.listSort;
  const sort = settings.viewSize === 'list' && ls && ['name', 'date'].includes(ls.by) ? { by: ls.by, dir: ls.dir === 'desc' ? 'desc' : 'asc' } : null;
  const data = boards.map((b) => ({
    name: String(b.name || 'Soundboard'),
    sounds: (b.sounds || []).map((s) => ({ n: ++n, name: String(s.name || 'Sonido').trim() || 'Sonido', img: thumb(libDir, s.image), t: libDir ? mtime(libDir, s.audio) : 0 })),
  }));
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<style>
*{box-sizing:border-box}
html,body{height:100%}
body{display:flex;height:100vh;margin:0;overflow:hidden;background:#000;color:#fff;font-family:"Segoe UI",Roboto,system-ui,sans-serif;font-size:15px;user-select:none;-webkit-tap-highlight-color:transparent}
.scroll{overflow-y:auto;touch-action:pan-y;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;min-height:0;flex:1}
.scroll::-webkit-scrollbar{width:4px}.scroll::-webkit-scrollbar-thumb{background:rgba(255,255,255,.5);border-radius:2px}
.side{width:36%;max-width:260px;flex:none;border-right:1px solid rgba(255,255,255,.22);display:flex;flex-direction:column;padding:8px 6px;min-height:0}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px;padding:2px 4px 8px 8px}
.brand b{white-space:nowrap}
.vol{flex:1;min-width:0;display:flex;align-items:center;gap:5px;font-size:11px;font-weight:400;color:rgba(255,255,255,.75)}
.vol input{flex:1;min-width:40px;accent-color:#ff8a00;touch-action:none;height:24px}
.vol span{width:32px;text-align:right}
.head{font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:rgba(255,255,255,.72);padding:0 8px 6px}
.board{display:flex;align-items:center;width:100%;min-height:46px;background:none;border:1px solid transparent;color:rgba(255,255,255,.85);text-align:left;padding:8px 10px;margin-bottom:3px;border-radius:9px;font:inherit;font-weight:600}
.board span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.board small{color:rgba(255,255,255,.55);font-weight:400;margin-left:6px;font-size:12px}
.board.active{background:#fff;color:#000}.board.active small{color:rgba(0,0,0,.6)}
.stop{margin-top:6px;min-height:44px;background:#000;color:#fff;border:1px solid #fff;border-radius:9px;font:inherit;font-weight:700}
.main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;padding:8px 8px 0}
.top{display:flex;gap:8px;align-items:center;margin-bottom:6px}
.top h1{margin:0;font-size:17px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.top input{width:42%;background:#000;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:9px;padding:8px 10px;font:inherit;font-size:14px}
.row{position:relative;overflow:hidden;display:flex;align-items:center;gap:10px;width:100%;min-height:50px;background:none;border:0;border-bottom:1px solid rgba(255,255,255,.14);color:#fff;padding:6px 4px;font:inherit;text-align:left}
.row:active,.row.hit{background:rgba(255,255,255,.16)}
.num{width:26px;flex:none;text-align:right;color:rgba(255,255,255,.5);font-size:12px}
.art{width:36px;height:36px;flex:none;border:1px solid rgba(255,255,255,.3);border-radius:8px;display:grid;place-items:center;font-size:13px;font-weight:800;overflow:hidden}
.art img{width:100%;height:100%;object-fit:cover}
.name{flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.name small{display:block;font-weight:400;font-size:11px;color:rgba(255,255,255,.55)}
.go{width:32px;height:32px;flex:none;border-radius:50%;background:#fff;color:#000;display:grid;place-items:center;font-size:12px}
.empty{color:rgba(255,255,255,.6);padding:20px}
.sortbtn{flex:none;background:#000;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:9px;padding:8px 9px;font:inherit;font-size:12px;white-space:nowrap}
.menu{position:absolute;right:8px;top:46px;background:#000;border:1px solid #fff;border-radius:10px;padding:4px;z-index:5;min-width:170px}
.menu button{display:block;width:100%;background:none;border:0;color:#fff;text-align:left;padding:10px 12px;border-radius:7px;font:inherit;font-size:14px}
.menu button.on{background:#fff;color:#000;font-weight:700}
.row .bar{position:absolute;left:0;bottom:0;height:3px;width:0;background:#ff8a00;border-radius:2px;pointer-events:none}
.openbtn{flex:none;background:#000;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:9px;padding:8px 9px;font:inherit;font-size:12px;white-space:nowrap}
.openbtn:active{background:#fff;color:#000}
</style>
<div class="side"><div class="brand"><b>GALLETITA 💗</b><label class="vol" title="Volumen general">🔊<input id="vol" type="range" min="0" max="150" step="5" value="100"><span id="volOut">100%</span></label></div><div class="head">Soundboards</div><div class="scroll" id="boards"></div><button class="stop" id="stop">⏹ Parar</button></div>
<div class="main"><div class="top"><h1 id="title"></h1><button class="openbtn" id="open">↗ Abrir</button><input id="q" type="search" placeholder="Buscar"><button class="sortbtn" id="sortbtn"></button></div><div class="menu" id="menu" hidden></div><div class="scroll" id="list"></div></div>
<script>
var B=${json},cur=0,KEY=${JSON.stringify(KEY_ID)},S=${JSON.stringify(sort)};
var SORTS=[[null,'Orden propio'],[{by:'name',dir:'asc'},'Nombre A→Z'],[{by:'name',dir:'desc'},'Nombre Z→A'],[{by:'date',dir:'desc'},'Más recientes'],[{by:'date',dir:'asc'},'Más antiguos']];
var coll=new Intl.Collator('es',{numeric:true,sensitivity:'base'});
function same(a,b){return (!a&&!b)||(a&&b&&a.by===b.by&&a.dir===b.dir)}
function sortLabel(){for(var i=0;i<SORTS.length;i++)if(same(SORTS[i][0],S))return SORTS[i][1];return 'Ordenar'}
function sorted(l){if(!S)return l;var g=S.dir==='desc'?-1:1;return l.slice().sort(function(a,b){return g*(S.by==='date'?a.t-b.t:coll.compare(a.name,b.name))})}
function menu(){var m=document.getElementById('menu');if(!m.hidden){m.hidden=true;return}m.innerHTML='';
SORTS.forEach(function(o){var x=el('button',same(o[0],S)?'on':'',o[1]);x.onclick=function(){S=o[0];m.hidden=true;sounds(true)};m.appendChild(x)});m.hidden=false}
try{cur=Math.min(B.length-1,Math.max(0,+localStorage.getItem('gttBoard')||0))}catch(e){}
function ini(s){var w=s.replace(/[^\\p{L}\\p{N} ]/gu,' ').trim().split(/\\s+/);return ((w[0]||'')[0]||'♪').toUpperCase()+((w[1]||'')[0]||'').toUpperCase()}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function play(n,r){phonebox.run(KEY,n);if(r){r.classList.add('hit');setTimeout(function(){r.classList.remove('hit')},250)}}
function boards(){var bl=document.getElementById('boards');bl.innerHTML='';
B.forEach(function(b,i){var x=el('button','board'+(i===cur?' active':''));x.appendChild(el('span','',b.name));x.appendChild(el('small','',b.sounds.length));
x.onclick=function(){cur=i;try{localStorage.setItem('gttBoard',i)}catch(e){};document.getElementById('q').value='';boards();sounds(true)};bl.appendChild(x)})}
function sounds(toTop){var q=document.getElementById('q').value.trim().toLowerCase(),g=document.getElementById('list');g.innerHTML='';
var list=q?B.reduce(function(a,b){return a.concat(b.sounds.map(function(s){return {n:s.n,name:s.name,img:s.img,t:s.t,board:b.name}}))},[]).filter(function(s){return s.name.toLowerCase().indexOf(q)>=0}):(B[cur]?B[cur].sounds:[]);list=sorted(list);document.getElementById('sortbtn').textContent='⇅ '+sortLabel();
document.getElementById('title').textContent=q?'Resultados ('+list.length+')':(B[cur]?B[cur].name:'Sin soundboards');
if(!list.length)g.appendChild(el('div','empty',q?'Nada con ese nombre':'Este soundboard está vacío'));
list.forEach(function(s,i){var r=el('button','row'),a=el('div','art'),nm=el('div','name',s.name);
if(s.img){var im=new Image();im.src=s.img;a.appendChild(im)}else a.textContent=ini(s.name);
if(s.board)nm.appendChild(el('small','',s.board));
r.appendChild(el('div','num',i+1));r.appendChild(a);r.appendChild(nm);r.appendChild(el('div','go','▶'));r.dataset.n=s.n;r.appendChild(el('div','bar'));
r.onclick=function(){play(s.n,r)};g.appendChild(r)});if(toTop)g.scrollTop=0}
document.getElementById('q').oninput=function(){sounds(true)};document.getElementById('stop').onclick=function(){play(0)};document.getElementById('sortbtn').onclick=menu;
document.getElementById('open').onclick=function(){phonebox.run(KEY,-1)};
// Línea naranja: GALLETITA avisa por PhoneBox (valor «galletita») de qué suena, desde qué segundo y cuánto dura.
var P=null,lastBar=null;
phonebox.on('push',function(d){var all=d&&(d.items||d)||{},it=all.galletita,vv=all['galletita-vol'];if(it)P=it.data||it;
if(vv&&!dragging){vv=vv.data||vv;if(typeof vv.v==='number'){vol.value=vv.v;volOut.textContent=Math.round(vv.v)+'%'}}});
var vol=document.getElementById('vol'),volOut=document.getElementById('volOut'),dragging=false;
vol.addEventListener('pointerdown',function(){dragging=true});addEventListener('pointerup',function(){dragging=false});addEventListener('pointercancel',function(){dragging=false});
vol.oninput=function(){volOut.textContent=vol.value+'%';phonebox.run(KEY,-1000-(+vol.value))};
(function tick(){var bar=null,w=0;
if(P&&P.n>0&&P.dur>0){var f=((Date.now()-P.at)/1000+P.pos)/P.dur;if(f<1){var r=document.querySelector('.row[data-n="'+P.n+'"]');if(r){bar=r.querySelector('.bar');w=Math.max(0,f)*100}}}
if(lastBar&&lastBar!==bar)lastBar.style.width='0';if(bar)bar.style.width=w+'%';lastBar=bar;requestAnimationFrame(tick)})();
boards();sounds();var a=document.querySelector('.board.active');if(a)a.scrollIntoView({block:'nearest'});
</script>`;
}

// PhoneBox pasa las comillas tal cual: solo se ponen si la ruta tiene espacios.
const quoteIfSpaces = (p) => (/\s/.test(p) ? `"${p}"` : p);

// Escribe %USERPROFILE%\.galletita\phonebox-tap.js (JScript para wscript) y devuelve su ruta.
function tapScript(remotePort, exePath) {
  // En la carpeta del usuario (no en AppData): así PhoneBox siempre la encuentra.
  const file = path.join(require('node:os').homedir(), '.galletita', 'phonebox-tap.js');
  const src = `// GALLETITA: lo usa PhoneBox para tocar un sonido sin abrir ninguna ventana (wscript no tiene consola).\r\n`
    + `var a = WScript.Arguments, n = a.length ? a(a.length - 1) : '';\r\n`
    + `try { var x = new ActiveXObject('MSXML2.ServerXMLHTTP'); x.setTimeouts(1000, 1000, 2000, 2000); `
    + `x.open('GET', 'http://127.0.0.1:${remotePort}/' + (n == '-1' ? 'focus' : +n <= -1000 ? 'vol?' + (-n - 1000) : 'num?' + n), false); x.send(); } catch (e) {\r\n`
    // -1 = «Abrir GALLETITA»: si no está abierta, se abre.
    + `  if (n == '-1' && ${JSON.stringify(exePath || '')}) new ActiveXObject('WScript.Shell').Run('"' + ${JSON.stringify(exePath || '')} + '"', 1, false);\r\n}\r\n`;
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== src) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, src); }
  } catch {}
  return file;
}

function build(boards, remotePort, libDir, settings, exePath) {
  const total = numMap(boards).length;
  const key = {
    id: KEY_ID, label: 'GALLETITA', icon: '🍪', color: '#000000',
    // El número llega como último argumento: «-d n» con -G lo pone en la dirección (…/num?n).
    // wscript.exe no abre ninguna ventana (curl.exe abría una de consola vacía en cada toque).
    // El número llega como último argumento y tapScript lo manda a GALLETITA (…/num?n).
    cmd: 'wscript.exe', args: quoteIfSpaces(tapScript(remotePort, exePath)),
    toggle: false, subPageHold: false, value: { min: -1150, max: Math.max(1, total), step: 1 }, // -1000…-1150 = volumen 0…150 %, -1 = abrir GALLETITA, 0 = parar
  };
  const page = {
    id: PAGE_ID, title: 'GALLETITA', icon: '🍪', enabled: true,
    widgets: [{ id: 'galletita', type: 'html', x: 0, y: 0, w: 12, h: 6, options: { html: pageHtml(boards, libDir, settings), swipe: false } }],
  };
  return { key, page };
}

async function syncPhoneBox(boards, remotePort, libDir, settings, exePath) {
  const got = await request('GET', '/api/settings');
  if (got.status !== 200) throw new Error('PhoneBox respondió ' + got.status);
  const cfg = JSON.parse(got.text);
  const version = got.headers['x-config-version'];
  const shortcuts = Array.isArray(cfg.shortcuts) ? cfg.shortcuts : [];
  const pages = Array.isArray(cfg.pages) ? cfg.pages : [];
  const { key, page } = build(boards, remotePort, libDir, settings, exePath);
  const oldKey = shortcuts.find((s) => s.id === KEY_ID);
  const oldPage = pages.find((p) => p.id === PAGE_ID);
  // Se respeta lo que cambies a mano en PhoneBox (icono, color, si la página se muestra).
  const newKey = { ...(oldKey || {}), ...key, ...(oldKey ? { icon: oldKey.icon, color: oldKey.color, label: oldKey.label } : {}) };
  const newPage = { ...(oldPage || {}), ...page, ...(oldPage ? { icon: oldPage.icon, title: oldPage.title, enabled: oldPage.enabled } : {}) };

  const leftovers = shortcuts.some((s) => ours(s) && s.id !== KEY_ID) || pages.some((p) => ours(p) && p.id !== PAGE_ID);
  if (!leftovers && JSON.stringify(oldKey) === JSON.stringify(newKey) && JSON.stringify(oldPage) === JSON.stringify(newPage)) {
    return { changed: false, sounds: numMap(boards).length };
  }
  // La tecla y la página se quedan en su sitio si ya existían; si no, van al final.
  const put = (list, item, id) => (list.some((x) => x.id === id) ? list.filter((x) => !ours(x) || x.id === id).map((x) => (x.id === id ? item : x)) : [...list.filter((x) => !ours(x)), item]);
  cfg.shortcuts = put(shortcuts, newKey, KEY_ID);
  cfg.pages = put(pages, newPage, PAGE_ID);
  const headers = { 'Content-Type': 'application/json' };
  if (version) headers['X-Config-Version'] = version;
  const res = await request('PUT', '/api/settings', { body: JSON.stringify(cfg), headers });
  if (res.status < 200 || res.status >= 300) throw new Error('PhoneBox no guardó: ' + res.status + ' ' + res.text.slice(0, 200));
  return { changed: true, sounds: numMap(boards).length };
}

// Le dice a la página de PhoneBox qué suena: { n, pos, dur, at } o { n: 0 }.
async function pushPlaying(data) {
  const res = await request('POST', '/api/push/galletita', { body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });
  if (res.status >= 300) throw new Error('PhoneBox respondió ' + res.status);
}

// Le dice a la página de PhoneBox el volumen general actual (0–150).
async function pushVolume(v) {
  const res = await request('POST', '/api/push/galletita-vol', { body: JSON.stringify({ v: Math.round(v) }), headers: { 'Content-Type': 'application/json' } });
  if (res.status >= 300) throw new Error('PhoneBox respondió ' + res.status);
}

module.exports = { pushVolume, pushPlaying, syncPhoneBox, build, numMap, pageHtml };
