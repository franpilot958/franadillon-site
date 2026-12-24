/* app.js: pantallas de «Ruta de reparto» (toda España: se elige la ciudad y se descarga sólo esa).
   1. Direcciones: se dicen, se escanean con la cámara (scan.js), se escriben o se pegan. «Terminar» abre
      una ventana con todas para revisar si falta alguna; desde ella, «Hacer la ruta».
   2. Ruta: mapa (map.js) con el recorrido, la siguiente entrega y un botón de Google Maps en cada dirección.
   Calles y recorrido: core.js (Core). */
(function () {
'use strict';
const $ = s => document.querySelector(s);
const STORE_PREFIX = 'reparto-es-';               // + ciudad: cada ciudad guarda su propia lista
const OLD_STORES = { lleida: ['ruta-reparto-lleida-v2', 'ruta-reparto-lleida-v1'] };   // la app anterior (sólo Lleida)
const SET_STORE = 'ruta-reparto-ajustes';
let STORE = STORE_PREFIX + 'lleida';
let CITIES = [];              // data/cities.json: ciudades que se pueden descargar
const SPEED_KMH = 4.5;
const FONT = '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FONT_PX = { normal: 18, grande: 20, enorme: 22 };
const EXAMPLE_LLEIDA = ['Mayor 31', 'Blondel 52', 'rambla Fernando 18', 'San Martín 40',
  'plaza San Juan 5', 'Caballeros 20', 'Cataluña 7', 'Prat de la Riba 30'];
// Ejemplo en otras ciudades: 8 calles del centro con números, dichas sin el tipo de vía.
function examples() {
  if (M.city.id === 'lleida') return EXAMPLE_LLEIDA;
  const c = M.streets.filter(g => g.ways.length && g.type && g.addrs.length >= 4).map(g => {
    const a = g.addrs.slice().sort((p, q) => p.n - q.n)[g.addrs.length >> 1];
    return { g, a, d: Math.hypot(a.x, a.y) };
  }).sort((p, q) => p.d - q.d);
  const out = [], seen = new Set();
  for (const { g, a } of c) {
    const main = Core.nameParts(g.name).main;
    if (seen.has(main) || main.length > 22) continue;
    const t = main + ' ' + a.n, r = M.resolve(t);         // sólo las que se encuentran sin preguntar
    if (r.length !== 1 || r[0].status !== 'ok' || r[0].street !== g) continue;
    seen.add(main); out.push(t);
    if (out.length === 8) break;
  }
  return out;
}

let M = null;                 // callejero y red peatonal (Core.Model)
let mapView = null;           // mapa (se crea la primera vez que se abre la ruta)
let stops = [];               // direcciones, en el orden en que se añadieron
let sequence = [];            // direcciones situadas, en orden de reparto
let anchor = null;            // desde dónde sale el recorrido que queda (última entregada o «desde aquí»)
let nextId = 1;
let selectedId = null;
let freshId = null;           // la última añadida: se resalta un momento
let view = 'list';            // 'list' = paso 1, 'route' = paso 2
let settings = { font: 'normal', wake: false, city: '' };
const distCache = new Map();  // id -> Map(id -> metros a pie)
const legCache = new Map();   // 'a>b' -> [x, y, ...] camino para dibujar
let legJob = 0;
let startPoint = null;        // {x, y, t}: «ordenar desde donde estoy»
let gps = null;               // última posición del GPS {x, y, acc, t}
let gpsLeg = null;            // camino desde la posición actual hasta la siguiente {id, x, y, pts, m}

// ================================================================ utilidades
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    if (k === 'class') e.className = attrs[k];
    else if (k === 'text') e.textContent = attrs[k];
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]);
    else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]);
  }
  kids.flat().forEach(k => { if (k != null) e.append(k.nodeType ? k : document.createTextNode(k)); });
  return e;
}
const svgNS = 'http://www.w3.org/2000/svg';
const S = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  more: '<circle cx="12" cy="5.5" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="18.5" r="1.8" fill="currentColor"/>',
  nav: '<path d="M12 2.8l7 17.4-7-4-7 4z" fill="currentColor"/>',
  chev: '<path d="M9.5 5.5L16 12l-6.5 6.5" ' + S + ' stroke-width="2.2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" ' + S + '/>',
  cam: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.4-2h5l1.4 2h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" ' + S + '/><circle cx="12" cy="12.5" r="3.4" ' + S + '/>',
  pen: '<path d="M4.5 19.5h4l10-10-4-4-10 10z" ' + S + '/>',
  paste: '<rect x="5.5" y="4.5" width="13" height="16" rx="2.5" ' + S + '/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h4" ' + S + '/>',
  walk: '<circle cx="13.5" cy="4.5" r="1.9" fill="currentColor"/><path d="M10.5 21l2.2-6 2.3 2.5V21M12.7 15l-1.4-4.6 3.4-1.9 1.6 3.3 2.7 1.2M11.3 10.4L8.5 12v3" ' + S + '/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5" ' + S + '/><path d="M4.5 7.5l7.5 5.5 7.5-5.5" ' + S + '/>',
  warn: '<path d="M12 4l9 16H3z" ' + S + '/><path d="M12 10v4M12 17h.01" ' + S + '/>',
  info: '<circle cx="12" cy="12" r="9" ' + S + '/><path d="M12 11v5M12 8h.01" ' + S + '/>',
  edit: '<path d="M4.5 19.5h4l10-10-4-4-10 10z" ' + S + '/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" ' + S + '/>',
  swap: '<path d="M7 7h11l-3-3M17 17H6l3 3" ' + S + '/>',
  minus: '<path d="M6 12h12" ' + S + '/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9" ' + S + '/><circle cx="15" cy="7" r="2" ' + S + '/><circle cx="9" cy="17" r="2" ' + S + '/>',
  help: '<circle cx="12" cy="12" r="9" ' + S + '/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8 1c0 1.7-2.4 2-2.4 3.7M12 17h.01" ' + S + '/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" ' + S + '/>',
  fresh: '<path d="M5 5h14v14H5z" ' + S + '/><path d="M9 12h6M12 9v6" ' + S + '/>',
  map: '<path d="M9 4.5L3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2z M9 4.5v13M15 6.5v13" ' + S + '/>',
};
function icon(name, cls) {
  const s = document.createElementNS(svgNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
  s.innerHTML = ICONS[name];
  return s;
}
const SRC_ICON = { camara: 'cam' };          // las leídas con la cámara llevan su icono: conviene mirarlas
const fmtKm = m => (m / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: m < 10000 ? 1 : 0 });
const fmtM = m => (m < 1000 ? Math.round(m / 10) * 10 + ' m' : fmtKm(m) + ' km');
const fmtMin = m => {
  const min = Math.max(1, Math.round(m / 1000 / SPEED_KMH * 60));
  return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min';
};
const numTxt = s => (s.num != null ? ', ' + s.num + (s.suf || '') : '');
function label(s) { return s.street ? s.street.name + numTxt(s) : s.raw; }
// Nombre en dos partes: tipo de vía pequeño ("Avinguda") y nombre propio grande ("Blondel, 52").
function parts(s) {
  if (!s.street) return { type: '', main: s.raw };
  const p = Core.nameParts(s.street.name);
  return { type: p.type, main: p.main + numTxt(s) };
}
const letters = s => s.count || 1;
const cartas = n => n + (n === 1 ? ' carta' : ' cartas');
function approxText(s) {
  if (s.approx === 1) return 'número aproximado';
  if (s.approx === 2) return 'número aproximado (fuera de los que hay en el mapa)';
  if (s.approx === 3) return s.num == null ? 'sin número: mitad de la calle' : 'calle sin números en el mapa';
  return '';
}
// ¿Lo dicho suena distinto del nombre de la calle encontrada? Entonces se enseña debajo, para comprobarlo.
// (Se comparan como lo hace el buscador: sin tipo de vía, sin «de/del», castellano = catalán.)
const nameKey = t => Core.analyzeName(Core.wordsToDigits(Core.tokenize(t)).filter(w => !/^\d/.test(w)).join(' ')).joined;
const saidDiffers = s => !!s.raw && (!s.street || nameKey(s.raw) !== nameKey(s.street.name));
const visible = () => stops.filter(s => !s.delivered);
const vibrate = p => { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* sin vibración */ } };

// ================================================================ guardar en este móvil
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      v: 2, view, nextId, startPoint,
      stops: stops.map(s => ({
        id: s.id, raw: s.raw, said: s.said, status: s.status, skey: s.street ? s.street.key : null,
        num: s.num, suf: s.suf, x: s.x, y: s.y, approx: s.approx, delivered: s.delivered,
        deliveredAt: s.deliveredAt, order: s.order, count: s.count || 1, src: s.src || '',
        choices: (s.choices || []).map(c => c.key), alts: (s.alts || []).map(c => c.key),
      })),
    }));
  } catch (e) { /* sin almacenamiento: la lista vive sólo mientras la página esté abierta */ }
}
function restore() {
  let d = null, imported = false;
  try { d = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { d = null; }
  for (const old of (d ? [] : OLD_STORES[M.city.id] || [])) {   // primera vez: la lista de la app anterior
    try { d = JSON.parse(localStorage.getItem(old) || 'null'); } catch (e) { d = null; }
    if (d && (d.example || !Array.isArray(d.stops) || !d.stops.length)) d = null;
    imported = !!d;
    if (d) break;
  }
  if (!d || !Array.isArray(d.stops)) return false;
  const byKey = k => (k && M.byKey.get(k)) || null;
  nextId = d.nextId || 1;
  view = d.view === 'route' ? 'route' : 'list';
  startPoint = d.startPoint && isFinite(d.startPoint.x) ? d.startPoint : null;
  stops = d.stops.map(o => {
    const s = Object.assign({ count: 1, src: '' }, o, { street: byKey(o.skey), snap: null });
    s.choices = (o.choices || []).map(byKey).filter(Boolean);
    s.alts = (o.alts || []).map(byKey).filter(Boolean);
    if (s.status === 'ok' && !s.street) s.status = 'notfound';
    delete s.skey;
    return s;
  });
  nextId = Math.max(nextId, ...stops.map(s => s.id + 1), 1);
  if (imported) { save(); setTimeout(() => toast('He recuperado tu lista de la versión anterior de la app.'), 600); }
  return true;
}
function loadSettings() {
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SET_STORE) || '{}')); } catch (e) { /* por defecto */ }
  if (!FONT_PX[settings.font]) settings.font = 'normal';
}
function saveSettings() { try { localStorage.setItem(SET_STORE, JSON.stringify(settings)); } catch (e) { /* nada */ } }
function applySettings() {
  document.documentElement.style.fontSize = FONT_PX[settings.font] + 'px';
  if (view === 'route') layoutSheet();
  placeToast();
}

// ================================================================ direcciones
function makeStop(raw, r, src) {
  const s = {
    id: nextId++, raw, said: r.said, status: r.status, num: r.num, suf: r.suf || '', count: 1, src: src || '',
    street: null, x: null, y: null, approx: 0, choices: r.choices || [], alts: r.alts || [],
    delivered: false, deliveredAt: 0, order: null, snap: null,
  };
  if (r.status === 'ok') place(s, r.street);
  return s;
}
function place(s, street) {
  const loc = M.locate(street, s.num, s.suf);
  s.street = street; s.status = 'ok';
  if (!loc) { s.status = 'notfound'; return; }
  s.x = loc.x; s.y = loc.y; s.approx = loc.approx; s.snap = null;
  forget(s.id);
}
function forget(id) {
  distCache.delete(id);
  distCache.forEach(row => row.delete(id));
  [...legCache.keys()].forEach(k => { const [a, b] = k.split('>'); if (+a === id || +b === id) legCache.delete(k); });
}
// Otra carta para una dirección que ya está en la lista (y sin entregar).
function findDup(street, num, suf, except) {
  if (!street) return null;
  return stops.find(s => s !== except && !s.delivered && s.status === 'ok' && s.street === street &&
    s.num === num && (s.suf || '') === (suf || '')) || null;
}

// Añade lo escrito, dictado o pegado. Devuelve las direcciones nuevas o aumentadas.
function addText(text, src) {
  text = String(text || '').trim();
  if (!text) return [];
  const res = M.resolve(text);
  if (!res.length) { flash('No entiendo «' + text + '». Di la calle y el número.', 'bad'); return []; }
  return addResults(res.map(r => ({ r, raw: res.length === 1 ? text : r.said })), src);
}
function addResults(items, src) {
  const touched = [];
  let dups = 0;
  items.forEach(({ r, raw }) => {
    const dup = r.status === 'ok' ? findDup(r.street, r.num, r.suf) : null;
    if (dup) { dup.count = letters(dup) + 1; dups++; touched.push(dup); return; }
    const s = makeStop(raw, r, src);
    stops.push(s); touched.push(s);
  });
  if (!touched.length) return touched;
  freshId = touched[touched.length - 1].id;
  afterChange(true);
  if (touched.length === 1) {
    const s = touched[0];
    if (dups) flash('Ya estaba: ' + label(s) + '. Ahora son ' + cartas(letters(s)) + '.', 'ok');
    else if (s.status === 'ok') flash('Añadida: ' + label(s) + (s.approx ? ' (nº aproximado)' : ''), 'ok');
    else if (s.status === 'ambiguous') flash('¿Qué calle es «' + s.raw + '»? Elígela en la lista.', 'warn');
    else flash('No encuentro «' + s.raw + '». Corrígela en la lista.', 'bad');
  } else {
    const rev = touched.filter(s => s.status !== 'ok').length;
    flash('Añadidas ' + touched.length + ' direcciones' + (rev ? '; ' + rev + ' por revisar' : '') + '.', rev ? 'warn' : 'ok');
  }
  scrollToEnd();
  return touched;
}
// Texto pegado: una lista suya (una dirección por línea) o el texto de unos sobres (copiado de una foto
// con Google Lens, por ejemplo), con nombres, códigos postales... En ese caso sólo se cogen las direcciones.
function addPasted(text) {
  const lines = String(text).split(/\n+/).map(l => l.trim()).filter(Boolean);
  const withNum = lines.filter(l => /\d/.test(l)).length;
  const city = M.city, cp = new RegExp('\\b(' + (city.cp || ['--']).join('|') + ')\\d{2}\\b');
  const named = new RegExp('\\b(' + city.names.map(n => Core.basic(n)).join('|') + ')\\b');
  const envelopes = cp.test(text) || named.test(Core.basic(text)) || (lines.length >= 3 && withNum <= lines.length / 2);
  if (!envelopes) return addText(text, 'pegado');
  const found = M.readEnvelope(text).filter(c => c.score >= 0.7);
  if (!found.length) { flash('No he encontrado direcciones de ' + city.name + ' en lo que has pegado.', 'bad'); return []; }
  return addResults(found.map(c => ({ r: c.r, raw: c.line })), 'pegado');
}
function scrollToEnd() {
  const box = !$('#review').hidden ? $('#revScroll') : view === 'list' ? $('#listScroll') : null;
  if (box) requestAnimationFrame(() => box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }));
}

// En la ruta se recalcula al momento; en la lista, al pulsar «Hacer la ruta».
function afterChange(reroute) {
  if (view === 'route') { if (reroute) computeRoute(); else buildLegs(); }
  save();
  renderAll();
}

// ================================================================ recorrido
function ensureSnap(s) { if (!s.snap) s.snap = M.snap(s.x, s.y, s.street); }
function dist(u, v) {
  const r = distCache.get(u.id);
  if (r && r.has(v.id)) return r.get(v.id);
  const r2 = distCache.get(v.id);
  return r2 && r2.has(u.id) ? r2.get(u.id) : Infinity;
}
function computeRoute() {
  const located = stops.filter(s => s.status === 'ok');
  located.forEach(ensureSnap);
  const usable = located.filter(s => s.snap);
  const done = usable.filter(s => s.delivered).sort((a, b) => a.deliveredAt - b.deliveredAt);
  const pend = usable.filter(s => !s.delivered);
  anchor = done.length ? done[done.length - 1] : null;                 // sigue desde la última entregada
  if (startPoint && (!anchor || startPoint.t > anchor.deliveredAt)) {   // o desde donde pidió ordenar
    const snap = M.snap(startPoint.x, startPoint.y, null);
    if (snap) anchor = { id: -1, x: startPoint.x, y: startPoint.y, snap, delivered: true };
  }
  const nodes = anchor ? [anchor].concat(pend) : pend;
  nodes.forEach(u => {                                                  // sólo las distancias que faltan
    const row = distCache.get(u.id) || new Map();
    const missing = nodes.filter(v => v !== u && !row.has(v.id) && !(distCache.get(v.id) && distCache.get(v.id).has(u.id)));
    if (!missing.length) return;
    const ds = M.distancesFrom(u.snap, missing.map(v => v.snap));
    missing.forEach((v, i) => row.set(v.id, ds[i]));
    distCache.set(u.id, row);
  });
  const n = nodes.length, D = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) D[i * n + j] = i === j ? 0 : dist(nodes[i], nodes[j]);
  const ord = n ? Core.solveOrder(n, D, anchor ? 0 : -1) : [];
  const pendOrdered = ord.map(i => nodes[i]).filter(s => s !== anchor);
  sequence = done.concat(pendOrdered);
  stops.forEach(s => { s.order = null; });
  sequence.forEach((s, k) => { s.order = k + 1; });
  buildLegs();
}
// Caminos de cada tramo, poco a poco para no bloquear la pantalla.
function buildLegs() {
  const job = ++legJob;
  const seq = pendingSeq(), pairs = [];
  for (let k = 0; k + 1 < seq.length; k++) pairs.push([seq[k], seq[k + 1]]);
  let i = 0;
  const step = () => {
    if (job !== legJob) return;
    const t0 = performance.now();
    while (i < pairs.length && performance.now() - t0 < 25) {
      const [a, b] = pairs[i++];
      const key = a.id + '>' + b.id;
      if (!legCache.has(key) && a.snap && b.snap) legCache.set(key, M.legPath(a.snap, b.snap));
    }
    if (mapView) mapView.requestDraw();
    if (i < pairs.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}
function pendingSeq() { return sequence.filter(s => !s.delivered && s.status === 'ok'); }
function nextStop() { return pendingSeq()[0] || null; }
function remainingMeters() {
  const p = pendingSeq();
  let m = 0;
  for (let k = 0; k + 1 < p.length; k++) { const d = dist(p[k], p[k + 1]); if (isFinite(d)) m += d; }
  return m;
}
// Metros desde la parada anterior (o desde la última entregada) hasta esta.
function legMeters(p, k) {
  const prev = k > 0 ? p[k - 1] : anchor;
  if (!prev) return null;
  const d = dist(prev, p[k]);
  return isFinite(d) ? d : null;
}

// ================================================================ acciones
function toggleDelivered(s) {
  s.delivered = !s.delivered;
  s.deliveredAt = s.delivered ? Date.now() : 0;
  if (selectedId === s.id) selectedId = null;
  if (s.delivered) vibrate(25);
  afterChange(false);
  if (!s.delivered) { flash('Devuelta a la lista: ' + label(s), 'ok'); return; }
  const n = nextStop();
  if (!n && view === 'route') { showParty(); return; }
  toast('Entregada: ' + label(s) + (n ? '. Siguiente: la ' + n.order + '.' : '.'),
    () => { s.delivered = false; s.deliveredAt = 0; afterChange(false); });
}
function openDelivered() {
  const done = stops.filter(s => s.delivered).sort((a, b) => b.deliveredAt - a.deliveredAt);
  const hhmm = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  openModal('Entregadas: ' + done.length, el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Si marcaste una por error, devuélvela a la lista.' }),
    el('ul', { class: 'done-list' }, done.map(s => el('li', null,
      el('span', { class: 'done-txt' },
        el('strong', { text: label(s) }),
        el('span', { class: 'done-time', text: 'a las ' + hhmm(s.deliveredAt) + (letters(s) > 1 ? ' · ' + cartas(letters(s)) : '') })),
      el('button', { class: 'btn btn-tonal sm', type: 'button', onclick: () => { closeModal(); toggleDelivered(s); } }, 'Devolver')))),
    el('div', { class: 'dlg-actions' }, el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function removeStop(s, quiet) {
  const before = stops.slice();
  stops = stops.filter(x => x !== s);
  forget(s.id);
  if (selectedId === s.id) selectedId = null;
  afterChange(true);
  if (!quiet) toast('Borrada: ' + label(s), () => { stops = before; afterChange(true); });
}
function chooseStreet(s, street) {
  place(s, street);
  const dup = s.status === 'ok' ? findDup(s.street, s.num, s.suf, s) : null;
  if (dup) {                                         // era otra carta de una dirección que ya estaba
    dup.count = letters(dup) + letters(s);
    stops = stops.filter(x => x !== s);
    freshId = dup.id;
    afterChange(true);
    flash('Ya estaba: ' + label(dup) + '. Ahora son ' + cartas(letters(dup)) + '.', 'ok');
    return;
  }
  freshId = s.id;
  afterChange(true);
  flash('Situada: ' + label(s) + (s.approx ? ' (nº aproximado)' : ''), 'ok');
}
function newList() {
  const before = { stops: stops.slice(), startPoint };
  stops = []; sequence = []; selectedId = null; startPoint = null; anchor = null;
  distCache.clear(); legCache.clear();
  closeReview(); hideParty();
  showView('list');
  toast('Lista vacía. Ya puedes añadir direcciones.', () => { stops = before.stops; startPoint = before.startPoint; afterChange(true); });
}
function loadExample() {
  examples().forEach(t => M.resolve(t).forEach(r => stops.push(makeStop(t, r, 'texto'))));
  afterChange(true);
  flash('Ejemplo: 8 direcciones del centro. Pulsa «Terminar» para seguir.', 'ok');
}

// ================================================================ pantallas
function showView(v) {
  const changed = v !== view || $(v === 'list' ? '#viewList' : '#viewRoute').hidden;
  view = v;
  $('#viewList').hidden = v !== 'list';
  $('#viewRoute').hidden = v !== 'route';
  if (changed) {
    const shown = $(v === 'list' ? '#viewList' : '#viewRoute');
    shown.classList.remove('enter'); void shown.offsetWidth; shown.classList.add('enter');
  }
  if (v === 'route') ensureMap();
  save();
  renderAll();
  placeToast();
  updateWake();
}
function goRoute() {
  if (dict && dict.active()) dict.stop().catch(() => {});
  closeReview();
  view = 'route';
  computeRoute();
  selectedId = null;
  showView('route');
  setSheet('mid');
  if (mapView) { mapView.resize(); fitAll(0); }
}
function goList() {
  selectedId = null;
  showView('list');
  scrollToEnd();
}

function renderAll() {
  if (!M) return;
  renderCounts();
  if (view === 'list') renderEntries();
  else { updateGpsLeg(); renderNext(); renderRoute(); updateFromHere(); layoutSheet(); if (mapView) mapView.requestDraw(); }
  if (!$('#review').hidden) renderReview();
  freshId = null;
}
function renderCounts() {
  const vis = visible();
  const bad = vis.filter(s => s.status !== 'ok').length;
  const nDone = stops.length - vis.length;
  const nLetters = vis.reduce((a, s) => a + letters(s), 0);
  $('#statN').textContent = vis.length;
  $('#statNTxt').textContent = (vis.length === 1 ? 'dirección' : 'direcciones') + (nLetters > vis.length ? ' · ' + cartas(nLetters) : '');
  const rev = $('#statRev'); rev.hidden = !bad; rev.querySelector('b').textContent = bad;
  const dn = $('#statDone'); dn.hidden = !nDone; dn.querySelector('b').textContent = nDone;
  dn.querySelector('span').textContent = nDone === 1 ? 'entregada' : 'entregadas';
  const dc = $('#doneCount'); dc.hidden = !nDone; dc.querySelector('span').textContent = nDone + (nDone === 1 ? ' entregada' : ' entregadas');
  $('#finishBtn').disabled = !vis.length;
  const fn = $('#finishN'); fn.hidden = !vis.length; fn.textContent = vis.length;
}

// ---------------------------------------------------------------- paso 1: lista de direcciones
function renderEntries() {
  const ol = $('#entries');
  ol.textContent = '';
  const vis = visible();
  vis.forEach((s, i) => ol.appendChild(entryRow(s, i + 1)));
  const empty = $('#emptyL');
  empty.hidden = vis.length > 0;
  const allDone = stops.length > 0;
  $('#emptyT').textContent = allDone ? '¡Todo entregado!' : 'Empieza la lista';
  $('#emptyP').textContent = allDone ? 'Si llegan más cartas, añádelas como antes.' : 'Añade las direcciones de las cartas de hoy, de la forma que te resulte más cómoda:';
  $('#exampleBtn').hidden = allDone;
}
function entryRow(s, n) {
  if (s.status !== 'ok') return askRow(s, n);
  const p = parts(s), sub = [];
  if (saidDiffers(s)) sub.push(el('span', { text: '«' + s.raw + '»' }));
  if (s.approx) sub.push(el('span', { class: 'tag warn', text: 'nº aproximado' }));
  const src = SRC_ICON[s.src];
  return el('li', { class: 'entry' + (s.id === freshId ? ' fresh' : ''), 'data-id': s.id },
    el('button', { class: 'entry-main', type: 'button', 'aria-label': n + '. ' + label(s) + '. Opciones', onclick: () => openStopMenu(s) },
      el('span', { class: 'entry-n', text: String(n) }),
      el('span', null,
        el('span', { class: 'entry-type' }, p.type || 'Calle', src ? icon(src) : null),
        el('span', { class: 'entry-addr', text: p.main }),
        sub.length ? el('span', { class: 'entry-sub' }, sub) : null),
      el('span', { class: 'entry-side' },
        letters(s) > 1 ? el('span', { class: 'tag count', text: cartas(letters(s)) }) : null,
        icon('more'))));
}
// Calles con el mismo nombre en sitios distintos (pedanías): debajo de cada una, dónde queda, para poder elegir.
const COMPASS = ['al este', 'al noreste', 'al norte', 'al noroeste', 'al oeste', 'al suroeste', 'al sur', 'al sureste'];
function whereHint(s, c, choices) {
  if (!choices.some(o => o !== c && o.type === c.type && o.joined === c.joined)) return '';
  const p = M.locate(c, s.num, s.suf);
  if (!p) return '';
  let near = Infinity;
  visible().forEach(o => { if (o !== s && o.x != null) near = Math.min(near, Math.hypot(o.x - p.x, o.y - p.y)); });
  if (near < Infinity) return 'a ' + fmtM(near) + ' de otra de tus cartas';
  const d = Math.hypot(p.x, p.y);
  if (d < 800) return 'en el centro';
  return 'a ' + fmtM(d) + ' ' + COMPASS[(Math.round(Math.atan2(p.y, p.x) / (Math.PI / 4)) + 8) % 8] + ' del centro';
}
function askRow(s, n) {
  const amb = s.status === 'ambiguous';
  const choices = (amb ? s.choices : (s.choices && s.choices.length ? s.choices : (s.alts || []).slice(0, 3))).slice(0, 5);
  return el('li', { class: 'entry ask ' + (amb ? 'amb' : 'nf') + (s.id === freshId ? ' fresh' : ''), 'data-id': s.id },
    el('div', { class: 'ask-head' },
      el('span', { class: 'entry-n', text: String(n) }),
      el('p', { class: 'ask-q' },
        amb ? '¿Qué calle es ' : 'No encuentro ', el('strong', { text: '«' + s.raw + '»' }),
        amb ? '?' : '.', choices.length ? el('small', { text: amb ? 'Toca la buena:' : '¿Es alguna de estas?' }) : null)),
    choices.length ? el('div', { class: 'choices' }, choices.map(c => {
      const where = whereHint(s, c, choices);
      return el('button', { class: 'choice', type: 'button', onclick: () => chooseStreet(s, c) },
        el('span', {}, c.name + numTxt(s), where ? el('small', { class: 'choice-where', text: where }) : null), icon('chev'));
    })) : null,
    el('div', { class: 'ask-foot' },
      el('button', { class: 'btn sm', type: 'button', onclick: () => openEdit(s) }, 'Corregir'),
      el('button', { class: 'btn sm danger', type: 'button', onclick: () => removeStop(s) }, 'Borrar')));
}

// ---------------------------------------------------------------- revisar al terminar
function openReview() {
  if (!visible().length) return;
  if (dict && dict.active()) dict.stop().catch(() => {});
  const v = $('#addr').value.trim();
  if (v) { $('#addr').value = ''; addText(v, 'texto'); }          // lo que quedó escrito sin añadir
  $('#review').hidden = false;
  $('#revMsg').hidden = true;
  renderReview();
  $('#revScroll').scrollTop = 0;
  placeToast();
}
function closeReview() {
  if ($('#review').hidden) return;
  $('#review').hidden = true;
  $('#revAddr').value = '';
  if (view === 'list') renderAll();
  placeToast();
}
function renderReview() {
  const vis = visible();
  const bad = vis.filter(s => s.status !== 'ok').length;
  const ok = vis.length - bad;
  const nLetters = vis.reduce((a, s) => a + letters(s), 0);
  $('#revSub').textContent = vis.length + (vis.length === 1 ? ' dirección' : ' direcciones') +
    (nLetters > vis.length ? ' · ' + cartas(nLetters) : '');
  const note = $('#revNote');
  note.textContent = '';
  note.className = 'rev-note' + (bad ? ' warn' : '');
  note.append(icon(bad ? 'warn' : 'info'), el('span', { text: bad
    ? (bad === 1 ? '1 dirección está sin situar: elige la calle o corrígela' : bad + ' direcciones están sin situar: elige la calle o corrígelas') +
      '. Si no, se quedan fuera de la ruta.'
    : 'Compáralas con las cartas. Si falta alguna, añádela abajo.' }));
  const ol = $('#revList');
  ol.textContent = '';
  vis.forEach((s, i) => ol.appendChild(entryRow(s, i + 1)));
  $('#goRoute').disabled = !ok;
  $('#goRouteTxt').textContent = ok ? 'Hacer la ruta (' + ok + ')' : 'Hacer la ruta';
}

// ---------------------------------------------------------------- paso 2: ruta
function renderNext() {
  const p = pendingSeq(), n = p[0];
  $('#next').hidden = !n;
  $('#allDone').hidden = !!n;
  if (!n) {
    $('#allDoneTxt').textContent = sequence.some(s => s.delivered) ? '¡Todo entregado!' : 'No hay direcciones en la ruta.';
    return;
  }
  const total = sequence.length;
  $('#nextK').textContent = p.length === 1 ? 'Última entrega' : 'Siguiente';
  $('#nextProg').textContent = n.order + ' de ' + total;
  $('#nextPin').textContent = n.order;
  const pp = parts(n);
  $('#nextType').textContent = pp.type || 'Calle';
  $('#nextAddr').textContent = pp.main;
  const meta = $('#nextMeta');
  meta.textContent = '';
  if (gpsLeg && gpsLeg.id === n.id) meta.append(el('span', null, icon('walk'), fmtM(gpsLeg.m) + ' · ' + fmtMin(gpsLeg.m)));
  else { const d = legMeters(p, 0); if (d != null) meta.append(el('span', null, icon('walk'), fmtM(d) + (anchor && anchor.id === -1 ? ' desde donde ordenaste' : ' desde la anterior'))); }
  if (letters(n) > 1) meta.append(el('span', null, icon('mail'), cartas(letters(n))));
  if (n.approx) meta.append(el('span', { class: 'warn', text: 'nº aproximado' }));
  $('#nextNav').href = mapsUrl(n);
  $('#nextNav').setAttribute('aria-label', 'Cómo llegar con Google Maps a ' + label(n));
}
function renderRoute() {
  const ol = $('#route');
  ol.textContent = '';
  const p = pendingSeq();
  p.forEach((s, k) => ol.appendChild(routeRow(s, k, p)));
  const total = sequence.length, left = p.length, done = total - left;
  $('#progBar').style.width = (total ? Math.round(100 * done / total) : 0) + '%';
  let txt;
  if (!left) txt = total ? 'Todas entregadas (' + total + ')' : 'Sin direcciones';
  else {
    const m = remainingMeters();
    txt = (done ? 'Quedan ' + left + ' de ' + total : left + (left === 1 ? ' dirección' : ' direcciones')) +
      (left > 1 ? ' · ' + fmtKm(m) + ' km · ' + fmtMin(m) + ' a pie' : '');
  }
  $('#routeSum').textContent = txt;
  const unplaced = visible().filter(s => s.status !== 'ok' || !sequence.includes(s)).length;
  const w = $('#routeWarn');
  w.hidden = !unplaced;
  w.textContent = unplaced === 1 ? '1 dirección sin situar no está en la ruta: corrígela en «Direcciones».'
    : unplaced + ' direcciones sin situar no están en la ruta: corrígelas en «Direcciones».';
}
function routeRow(s, k, p) {
  const pp = parts(s), meta = [];
  const d = legMeters(p, k);
  if (d != null) meta.push(el('span', { text: '+' + fmtM(d) }));
  if (letters(s) > 1) meta.push(el('span', { class: 'tag count', text: cartas(letters(s)) }));
  if (s.approx) meta.push(el('span', { class: 'tag warn', text: 'nº aprox.' }));
  return el('li', { class: 'stop' + (k === 0 ? ' is-next' : '') + (s.id === selectedId ? ' sel' : ''), 'data-id': s.id },
    el('button', { class: 'stop-main', type: 'button', 'aria-label': 'Ver en el mapa: ' + s.order + '. ' + label(s), onclick: () => select(s, true) },
      el('span', { class: 'num', text: String(s.order) }),
      el('span', null,
        el('span', { class: 'stop-type', text: pp.type || 'Calle' }),
        el('span', { class: 'stop-addr', text: pp.main }),
        meta.length ? el('span', { class: 'stop-meta' }, meta) : null)),
    el('a', { class: 'sq nav', href: mapsUrl(s), target: '_blank', rel: 'noopener', 'aria-label': 'Cómo llegar con Google Maps a ' + label(s) },
      icon('nav'), el('span', { text: 'Ir' })),
    el('button', { class: 'sq ok', type: 'button', 'aria-label': 'Marcar entregada: ' + label(s), onclick: () => toggleDelivered(s) },
      icon('check'), el('span', { text: 'Entregar' })));
}
// Coordenadas reales (grados) de un punto del mapa, y enlace a Google Maps a pie hasta él.
function latLon(x, y) {
  const o = M.data.origin;
  return { lat: o[0] + y / M.data.ky, lon: o[1] + x / M.data.kx };
}
function mapsUrl(s) {
  const p = latLon(s.x, s.y);
  return 'https://www.google.com/maps/dir/?api=1&destination=' + p.lat.toFixed(6) + '%2C' + p.lon.toFixed(6) + '&travelmode=walking';
}
function select(s, center) {
  selectedId = s.id;
  renderRoute();
  if (center && mapView) {
    if (sheetSize === 'max') setSheet('mid');
    mapView.centerOn(s, 380);
  }
  if (mapView) mapView.requestDraw();
}
function updateFromHere() {
  $('#fromHere').hidden = !(gps && inCity(gps.x, gps.y) && pendingSeq().length > 1);
}

// ---------------------------------------------------------------- fin del reparto
let confettiRaf = 0;
function showParty() {
  const done = stops.filter(s => s.delivered && s.status === 'ok').sort((a, b) => a.deliveredAt - b.deliveredAt);
  let m = 0;
  for (let k = 1; k < done.length; k++) { const d = dist(done[k - 1], done[k]); if (isFinite(d)) m += d; }
  $('#pN').textContent = done.length;
  $('#pL').textContent = done.reduce((a, s) => a + letters(s), 0);
  $('#pK').textContent = fmtKm(m);
  const t = done.length > 1 ? done[done.length - 1].deliveredAt - done[0].deliveredAt : 0;
  const min = Math.round(t / 60000);
  $('#partyTxt').textContent = min >= 1 ? 'Has tardado ' + (min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min') + '. ¡Buen trabajo!' : '¡Buen trabajo!';
  $('#party').hidden = false;
  vibrate([40, 60, 40, 60, 80]);
  confetti();
}
function hideParty() { $('#party').hidden = true; cancelAnimationFrame(confettiRaf); }
function confetti() {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = $('#confetti'), g = cv.getContext('2d');
  const W = cv.width = cv.clientWidth * (window.devicePixelRatio || 1), H = cv.height = cv.clientHeight * (window.devicePixelRatio || 1);
  const cols = ['#C8401E', '#FF8A5B', '#12805A', '#2FB383', '#1E5BD8', '#FFD98A', '#1B2340'];
  const P = Array.from({ length: 140 }, () => ({
    x: W * Math.random(), y: -H * Math.random() * 0.6, vx: (Math.random() - 0.5) * W * 0.004, vy: H * (0.004 + Math.random() * 0.006),
    r: (4 + Math.random() * 5) * (window.devicePixelRatio || 1), a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3, c: cols[Math.floor(Math.random() * cols.length)],
  }));
  const t0 = performance.now();
  const step = now => {
    g.clearRect(0, 0, W, H);
    P.forEach(p => {
      p.x += p.vx; p.y += p.vy; p.a += p.va;
      g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.fillStyle = p.c; g.fillRect(-p.r, -p.r / 2, 2 * p.r, p.r); g.restore();
    });
    if (now - t0 < 3200 && !$('#party').hidden) confettiRaf = requestAnimationFrame(step); else g.clearRect(0, 0, W, H);
  };
  confettiRaf = requestAnimationFrame(step);
}

// ---------------------------------------------------------------- mensajes
let flashT = 0;
function flash(text, kind) {
  const m = !$('#review').hidden ? $('#revMsg') : view === 'list' ? $('#msg') : null;
  if (!m || (window.Scanner && Scanner.isOpen())) { if (!m) toast(text); return; }
  m.textContent = text; m.className = 'msg ' + (kind || ''); m.hidden = false;
  clearTimeout(flashT);
  flashT = setTimeout(() => { $('#msg').hidden = true; $('#revMsg').hidden = true; }, 5000);
}
let toastT = 0, undoFn = null;
function toast(text, undo) {
  $('#toastTxt').textContent = text;
  undoFn = undo || null;
  $('#undo').hidden = !undo;
  const t = $('#toast');
  t.hidden = true; void t.offsetWidth; t.hidden = false;
  placeToast();
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; undoFn = null; }, 7000);
}
function placeToast() {
  let b = 24;
  if (!$('#review').hidden) b = $('#review .panel-foot').offsetHeight + 12;
  else if (view === 'list') b = $('#dock').offsetHeight + 12;
  else b = sheetH + 12;
  document.documentElement.style.setProperty('--toast-b', b + 'px');
}

// ---------------------------------------------------------------- ventanas
function openModal(title, body, kicker) {
  const d = $('#dialog');
  d.textContent = '';
  d.append(kicker ? el('p', { class: 'dlg-kicker', text: kicker }) : '', el('h2', { id: 'dlgTitle', text: title }), body);
  const m = $('#modal');
  m.hidden = false;
  d.style.animation = 'none'; void d.offsetWidth; d.style.animation = '';
  const f = d.querySelector('input:not([type=checkbox]), textarea');
  if (f) setTimeout(() => f.focus(), 30);
}
function closeModal() { $('#modal').hidden = true; }
const menuBtn = (ic, text, fn, cls) => el('button', { class: 'btn btn-tonal menu-btn' + (cls ? ' ' + cls : ''), type: 'button', onclick: fn }, icon(ic), text);

function openStopMenu(s) {
  const ok = s.status === 'ok';
  const alts = (s.alts || []).filter(c => c !== s.street);
  const p = parts(s);
  openModal(p.main, el('div', { class: 'dlg-body' },
    saidDiffers(s) ? el('p', { class: 'dlg-note', text: 'Dijiste o escribiste: «' + s.raw + '»' }) : null,
    s.approx ? el('p', { class: 'dlg-note', text: 'Posición: ' + approxText(s) + '.' }) : null,
    letters(s) > 1 ? el('p', { class: 'dlg-note', text: cartas(letters(s)) + ' para esta dirección.' }) : null,
    el('div', { class: 'dlg-actions' },
      ok ? el('a', { class: 'btn btn-nav', href: mapsUrl(s), target: '_blank', rel: 'noopener', onclick: closeModal },
        icon('nav'), 'Cómo llegar · Google Maps') : null,
      menuBtn('edit', 'Corregir la dirección', () => openEdit(s)),
      alts.length ? menuBtn('swap', 'Es otra calle…', () => openAlts(s, alts)) : null,
      letters(s) > 1 ? menuBtn('minus', 'Quitar una carta', () => { s.count = letters(s) - 1; closeModal(); afterChange(false); flash(label(s) + ': ' + cartas(letters(s)) + '.', 'ok'); }) : null,
      menuBtn('trash', 'Borrar esta dirección', () => { closeModal(); removeStop(s); }, 'danger'),
      el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar'))),
    p.type ? (s.street.name.split(' ')[0]) : '');
}
function openAlts(s, alts) {
  openModal('¿Qué calle es?', el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Dijiste o escribiste: «' + s.raw + '»' }),
    el('div', { class: 'dlg-actions' },
      alts.map(c => el('button', { class: 'choice', type: 'button', onclick: () => { closeModal(); chooseStreet(s, c); } },
        el('span', { text: c.name + numTxt(s) }), icon('chev'))),
      el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openEdit(s) {
  const inp = el('input', { class: 'field', type: 'text', value: s.raw || '', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Calle y número' });
  const go = ev => {
    if (ev) ev.preventDefault();
    const v = inp.value.trim();
    if (!v) return;
    const res = M.resolve(v);
    if (!res.length) { inp.setCustomValidity('Escribe la calle y el número'); inp.reportValidity(); return; }
    closeModal();
    const idx = stops.indexOf(s);
    const ns = makeStop(v, res[0], s.src || 'texto');
    ns.id = s.id; ns.delivered = s.delivered; ns.deliveredAt = s.deliveredAt; ns.count = letters(s);
    forget(s.id);
    stops.splice(idx, 1, ns);
    res.slice(1).forEach(rr => stops.push(makeStop(rr.said, rr, 'texto')));
    if (ns.status === 'ok') { chooseStreet(ns, ns.street); return; }
    freshId = ns.id;
    afterChange(true);
  };
  inp.addEventListener('input', () => inp.setCustomValidity(''));
  openModal('Corregir la dirección', el('form', { class: 'dlg-body', onsubmit: go },
    inp,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'btn btn-brand', type: 'submit' }, 'Guardar'),
      el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openPaste() {
  const ta = el('textarea', { class: 'field', rows: '8', placeholder: 'Una dirección por línea:\nMayor 31\nBlondel 52\n…', 'aria-label': 'Lista de direcciones' });
  openModal('Pegar una lista', el('form', { class: 'dlg-body', onsubmit: ev => {
    ev.preventDefault();
    const v = ta.value.trim();
    if (!v) return;
    closeModal();
    addPasted(v);
  } },
    el('p', { class: 'dlg-note', text: 'Pega una lista (una dirección por línea) o el texto copiado de una foto de los sobres: se quedan sólo las direcciones.' }),
    ta,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'btn btn-brand', type: 'submit' }, 'Añadir'),
      el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openNewList() {
  const n = stops.length;
  if (!n) { closeModal(); return; }
  openModal('¿Empezar una lista nueva?', el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Se quitarán las ' + n + ' direcciones de ahora (también las entregadas). Podrás deshacerlo justo después.' }),
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'btn btn-tonal danger', type: 'button', onclick: () => { closeModal(); newList(); } }, 'Sí, lista nueva'),
      el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openMore() {
  const empty = !stops.length;
  openModal('Más opciones', el('div', { class: 'dlg-body' }, el('div', { class: 'dlg-actions' },
    menuBtn('paste', 'Pegar una lista', openPaste),
    empty ? menuBtn('spark', 'Probar con un ejemplo', () => { closeModal(); loadExample(); }) : null,
    empty ? null : menuBtn('fresh', 'Empezar una lista nueva', openNewList, 'danger'),
    menuBtn('sliders', 'Ajustes', openSettings),
    menuBtn('help', 'Cómo funciona', openHelp),
    el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function openSettings() {
  const seg = (name, opts, cur, pick) => el('div', { class: 'seg', role: 'radiogroup', 'aria-label': name },
    opts.map(([v, txt]) => el('button', { type: 'button', class: 'seg-btn' + (v === cur ? ' on' : ''), role: 'radio',
      'aria-checked': v === cur ? 'true' : 'false', onclick: () => { pick(v); openSettings(); } }, txt)));
  openModal('Ajustes', el('div', { class: 'dlg-body' },
    el('p', { class: 'set-k', text: 'Ciudad' }),
    el('div', { class: 'city-row' }, el('strong', { text: M.city.name }),
      el('button', { class: 'btn btn-tonal city-change', type: 'button', onclick: openCities }, 'Cambiar')),
    el('p', { class: 'set-k', text: 'Tamaño de la letra' }),
    seg('Tamaño de la letra', [['normal', 'Normal'], ['grande', 'Grande'], ['enorme', 'Muy grande']], settings.font,
      v => { settings.font = v; saveSettings(); applySettings(); }),
    el('label', { class: 'switch-row' },
      el('span', null, el('strong', { text: 'Pantalla siempre encendida' }),
        el('span', { class: 'dlg-note', text: 'Durante la ruta, para no tener que desbloquear el móvil. Gasta más batería.' })),
      el('input', { type: 'checkbox', class: 'switch', checked: settings.wake ? '' : null, 'aria-label': 'Pantalla siempre encendida',
        onchange: e => { settings.wake = e.target.checked; saveSettings(); updateWake(); } })),
    el('div', { class: 'dlg-actions' }, el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function openHelp() {
  const tpl = $('#helpTpl').content.cloneNode(true);
  const body = el('div', { class: 'dlg-body help' }, tpl,
    el('div', { class: 'dlg-actions' }, el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar')));
  openModal('Cómo funciona', body);
  const src = body.querySelector('.data-src');
  if (src && M) src.textContent = 'Callejero de ' + M.city.name + ': © colaboradores de OpenStreetMap (ODbL), ' +
    M.data.source.replace(/^.*downloaded /, 'descargado el ') + ': ' + M.streets.length + ' calles y ' +
    M.streets.reduce((t, g) => t + g.addrs.length, 0).toLocaleString('es-ES') + ' portales' +
    (M.nOfficial ? ' (' + M.nOfficial.toLocaleString('es-ES') + ' de CartoCiudad © IGN/CNIG, CC BY 4.0)' : '') +
    '. Letra Inter (SIL OFL). Lector de cartas: Tesseract (Apache 2.0), dentro del móvil.';
}

// ================================================================ dictado
let dict = null, dictNoLang = false;
const mics = () => [$('#mic'), $('#revMic')];
const target = () => (!$('#review').hidden ? $('#revAddr') : $('#addr'));
function setupDictation() {
  let p = Promise.resolve(null);
  try { if (window.claude && typeof window.claude.use === 'function') p = Promise.resolve(window.claude.use('dictation')).catch(() => null); } catch (e) { /* sin Claude */ }
  p.then(d => {
    if (!d) d = webSpeech();
    if (!d) { noMic(); return; }
    dict = d;
    mics().forEach(m => { m.hidden = false; });
    $('#kbdHint').hidden = true;
    layoutActions();
    d.onPartial(({ text }) => { showHear(text); });
    d.onFinal(({ text, alts }) => {
      const inp = target();
      const prefix = inp.value.trim() ? inp.value.trim() + ' ' : '';
      const options = (alts && alts.length ? alts : [text]).map(a => String(a).trim()).filter(Boolean);
      if (!options.length) return;
      inp.value = bestTranscript(prefix, options);
      showHear('');
      autoAdd(inp);
    });
    d.onState(({ state, reason }) => {
      const on = state !== 'idle';
      mics().forEach(m => {
        m.classList.toggle('on', on);
        m.setAttribute('aria-pressed', on ? 'true' : 'false');
        m.setAttribute('aria-label', on ? 'Parar el micrófono' : 'Dictar una dirección');
      });
      $('#mic .lbl').textContent = on ? 'Parar' : 'Hablar';
      document.querySelectorAll('.hear').forEach(h => { h.hidden = !on; });
      if (on) showHear('');
      if (state === 'idle') {
        if (reason === 'not_granted') { noMic(); flash('El micrófono no está permitido. Escribe la dirección o usa el micrófono del teclado.', 'warn'); }
        else if (reason === 'unavailable') {
          if (!dictNoLang) { dictNoLang = true; flash('Vuelve a pulsar «Hablar».', 'warn'); }
          else { noMic(); flash('El dictado no está disponible aquí. Usa el micrófono del teclado.', 'warn'); }
        } else if (reason === 'rate_limited') flash('El micrófono está ocupado. Prueba otra vez en unos segundos.', 'warn');
        else if (reason === 'upstream_error') flash('No se pudo usar el micrófono. Prueba otra vez.', 'bad');
        const v = target().value.trim();
        if (v) flash('Falta el número de «' + v + '»: dilo, escríbelo o pulsa Añadir.', 'warn');
      }
      placeToast();
    });
  });
}
// De las versiones que oye el teléfono, se queda con la que mejor casa con una calle de Lleida.
function bestTranscript(prefix, options) {
  if (options.length < 2) return prefix + options[0];
  let best = prefix + options[0], bv = -Infinity;
  options.forEach((o, i) => {
    const t = prefix + o;
    const res = M.resolve(t);
    let v = 0;
    res.forEach(r => { v += r.status === 'ok' ? 2 + (r.score || 0) : r.status === 'ambiguous' ? 1 : 0; });
    v = res.length ? v / res.length : -1;
    v -= i * 0.02;                              // a igualdad, la que el teléfono cree más probable
    if (v > bv) { bv = v; best = t; }
  });
  return best;
}
// Dictado con el reconocimiento de voz del propio navegador (Chrome en Android).
// Escucha frase a frase y vuelve a escuchar mientras se le hable; se para sola tras un silencio.
function webSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const H = { partial: [], final: [], state: [] };
  const emit = (k, e) => H[k].forEach(f => { try { f(e); } catch (err) { /* sigue */ } });
  let rec = null, wanted = false, state = 'idle', lastFinal = '', lastFinalT = 0;
  const setState = (st, reason) => { state = st; emit('state', reason ? { state: st, reason } : { state: st }); };
  function session(resolve, reject) {
    let heard = false, err = null, opened = false;
    rec = new SR();
    rec.lang = 'es-ES'; rec.continuous = false; rec.interimResults = true; rec.maxAlternatives = 5;
    rec.onstart = () => { opened = true; if (state !== 'listening') setState('listening'); if (resolve) resolve(); };
    rec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i], t = r[0].transcript.trim();
        if (r.isFinal) {
          if (t && !(t === lastFinal && Date.now() - lastFinalT < 2000)) {
            lastFinal = t; lastFinalT = Date.now(); heard = true;
            const alts = [];
            for (let j = 0; j < r.length; j++) { const a = r[j].transcript.trim(); if (a && alts.indexOf(a) < 0) alts.push(a); }
            emit('final', { text: ' ' + t, alts });
          }
        } else interim += t + ' ';
      }
      emit('partial', { text: interim.trim() });
    };
    rec.onerror = e => { err = e.error; };
    rec.onend = () => {
      rec = null;
      emit('partial', { text: '' });
      const denied = err === 'not-allowed' || err === 'service-not-allowed';
      if (!opened && reject) reject({ code: denied ? 'not_granted' : 'upstream_error', message: String(err) });
      if (wanted && heard && !err) { session(null, null); return; }   // escucha la siguiente dirección
      wanted = false;
      setState('idle', denied ? 'not_granted' : (err && err !== 'no-speech' && err !== 'aborted') ? 'upstream_error' : 'stopped');
    };
    try { rec.start(); } catch (e) {
      rec = null; wanted = false; setState('idle', 'upstream_error');
      if (reject) reject({ code: 'upstream_error', message: String(e) });
    }
  }
  return {
    start() {
      if (state !== 'idle') return Promise.resolve();
      wanted = true; setState('starting');
      return new Promise((res, rej) => session(res, rej));
    },
    stop() { wanted = false; if (rec) { try { rec.stop(); } catch (e) { /* ya parado */ } } return Promise.resolve(); },
    active() { return state !== 'idle'; },
    onPartial(f) { H.partial.push(f); return () => {}; },
    onFinal(f) { H.final.push(f); return () => {}; },
    onState(f) { H.state.push(f); return () => {}; },
  };
}
function noMic() {
  mics().forEach(m => { m.hidden = true; });
  $('#kbdHint').hidden = false;
  dict = null;
  layoutActions();
  placeToast();
}
function layoutActions() {
  const n = ['#mic', '#scanBtn', '#finishBtn'].filter(id => !$(id).hidden).length;
  $('#actions').className = 'actions' + (n === 2 ? ' two' : n === 1 ? ' one' : '');
}
function showHear(text) {
  document.querySelectorAll('.hear-txt').forEach(h => { h.textContent = text ? '«' + text + '»' : 'di la calle y el número…'; });
}
function micClick() {
  if (!dict) return;
  if (dict.active()) { dict.stop().catch(() => {}); return; }
  dict.start(dictNoLang ? undefined : { language: 'es' }).catch(err => {
    const c = err && err.code;
    if (c === 'not_granted') { noMic(); flash('El micrófono no está permitido. Escribe la dirección o usa el micrófono del teclado.', 'warn'); }
    else if (c === 'dismissed') flash('Pulsa otra vez «Hablar» y acepta para dictar.', 'warn');
    else if (c === 'unavailable' && !dictNoLang) { dictNoLang = true; flash('Vuelve a pulsar «Hablar».', 'warn'); }
    else if (c === 'unavailable') noMic();
  });
}
// Mientras dicta: en cuanto lo dicho tiene calle y número, se añade solo.
function autoAdd(inp) {
  const v = inp.value.trim();
  if (!v) return;
  const segs = M.splitText(v);
  if (!segs.length) { inp.value = ''; return; }    // sólo "tercero segunda" y similares
  const complete = segs.every(t => t.slice(1).some(x => /^\d/.test(x)));
  if (!complete) return;
  inp.value = '';
  addText(v, 'voz');
}

// ================================================================ cámara (scan.js)
let scanMemo = null;
function openScanner() {
  if (!window.Scanner || !Scanner.available) { flash('Este móvil no deja usar la cámara aquí.', 'warn'); return; }
  if (dict && dict.active()) dict.stop().catch(() => {});
  scanMemo = { key: null, t: 0, added: new Map() };
  Scanner.open({
    onText: scanText,
    undo: s => { if (stops.includes(s)) removeStop(s, true); },
    plusOne: s => { s.count = letters(s) + 1; afterChange(false); },
    onClose: n => {
      if (n) flash(n === 1 ? 'Leída 1 carta con la cámara.' : 'Leídas ' + n + ' cartas con la cámara.', 'ok');
      renderAll(); scrollToEnd();
    },
  });
}
// Decide qué hacer con lo que lee la cámara. Para no añadir lecturas equivocadas, pide que la misma
// dirección salga dos veces seguidas (o una vez, si se lee muy claro). `moved`: la imagen ha cambiado desde
// la lectura anterior; si no, es la misma carta que sigue delante y no se vuelve a contar.
function scanText(text, conf, moved) {
  const now = Date.now();
  const cands = M.readEnvelope(text).filter(c => c.score >= (c.r.status === 'ok' ? 0.8 : 0.88));
  if (!cands.length) {                                    // nada que parezca una dirección de Lleida
    const t = text.replace(/\s+/g, ' ').trim();
    const words = (t.match(/[A-Za-zÀ-ÿ]{4,}/g) || []).length;
    if (conf >= 65 && words >= 2) return { kind: 'hint', text: t.slice(0, 34) };   // se lee bien, pero no es de aquí
    return t.length >= 6 ? { kind: 'hint', text: '' } : { kind: 'none' };          // se lee mal
  }
  const c = cands[0], r = c.r;
  const key = (r.street ? r.street.key : r.choices.map(x => x.key).join('/')) + '#' + r.num + (r.suf || '');
  const shown = r.street ? r.street.name + numTxt(r) : c.line;
  const seenAt = scanMemo.added.get(key);
  if (seenAt && now - seenAt < 8000 && !moved) { scanMemo.added.set(key, now); return { kind: 'seen' }; }   // la misma carta sigue delante
  const again = scanMemo.key === key && now - scanMemo.t < 6000;
  scanMemo.key = key; scanMemo.t = now;
  if (!again && !(c.score >= 0.95 && conf >= 75)) return { kind: 'maybe', label: shown };
  scanMemo.added.set(key, now);
  const dup = r.status === 'ok' ? findDup(r.street, r.num, r.suf) : null;
  if (dup) return { kind: 'dup', label: label(dup), stop: dup };
  const s = makeStop(c.line, r, 'camara');
  stops.push(s); freshId = s.id;
  afterChange(true);
  return { kind: 'added', label: s.status === 'ok' ? label(s) : '«' + c.line + '»', stop: s, ambiguous: s.status !== 'ok' };
}

// ================================================================ posición (GPS) y pantalla encendida
let gpsWatch = null, gpsCenter = false;
// ¿Dentro del municipio (su rectángulo, con 1 km de margen)? Si no, el GPS no se usa para el recorrido.
function inCity(x, y) {
  const b = M.city.bbox;
  if (!b) return Math.abs(x) < 6000 && Math.abs(y) < 6000;
  return x > b[0] - 1000 && x < b[2] + 1000 && y > b[1] - 1000 && y < b[3] + 1000;
}
function startGps(center) {
  if (!navigator.geolocation) { flash('Este móvil no da la ubicación a la página.', 'warn'); return; }
  gpsCenter = center;
  if (gpsWatch != null) {
    if (center && gps && inCity(gps.x, gps.y) && mapView) { mapView.centerOn(gps, 380); gpsCenter = false; }
    return;
  }
  gpsWatch = navigator.geolocation.watchPosition(pos => {
    const o = M.data.origin;
    gps = { x: (pos.coords.longitude - o[1]) * M.data.kx, y: (pos.coords.latitude - o[0]) * M.data.ky,
      acc: pos.coords.accuracy || 0, t: Date.now() };
    $('#locBtn').classList.add('on');
    if (!inCity(gps.x, gps.y)) {
      if (gpsCenter) flash('Estás fuera de ' + M.city.name + ': tu posición no se usa para el recorrido.', 'warn');
      gpsCenter = false;
    } else if (gpsCenter && mapView) { mapView.centerOn(gps, 380); gpsCenter = false; }
    // sólo el mapa y la tarjeta: la lista no se rehace con cada posición (así no se pierden toques)
    const before = gpsLeg && gpsLeg.m;
    updateFromHere(); updateGpsLeg();
    if (view === 'route' && gpsLeg && Math.abs((gpsLeg.m || 0) - (before || 0)) > 5) renderNext();
    if (mapView) mapView.requestDraw();
  }, err => {
    if (err.code === 1) {
      flash('La ubicación no está permitida. Actívala para esta página en los ajustes de Chrome.', 'warn');
      stopGps();
    } else if (gpsCenter) flash('Todavía no hay señal de GPS. Prueba otra vez en un momento.', 'warn');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
}
function stopGps() {
  if (gpsWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null; gps = null; gpsLeg = null;
  $('#locBtn').classList.remove('on');
  updateFromHere(); if (mapView) mapView.requestDraw();
}
// Si ya dio permiso otro día, se activa sola sin preguntar.
function autoGps() {
  if (!navigator.permissions || !navigator.geolocation) return;
  navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGps(false); }).catch(() => {});
}
// Camino a pie desde donde está hasta la siguiente dirección (y cuántos metros son).
function updateGpsLeg() {
  const n = nextStop();
  if (!gps || !n || !n.snap || !inCity(gps.x, gps.y)) { gpsLeg = null; return; }
  if (gpsLeg && gpsLeg.id === n.id && Math.hypot(gpsLeg.x - gps.x, gpsLeg.y - gps.y) < 15) return;
  const sn = M.snap(gps.x, gps.y, null);
  if (!sn) { gpsLeg = null; return; }
  const pts = [gps.x, gps.y].concat(M.legPath(sn, n.snap), [n.x, n.y]);
  let m = 0;
  for (let k = 2; k < pts.length; k += 2) m += Math.hypot(pts[k] - pts[k - 2], pts[k + 1] - pts[k - 1]);
  gpsLeg = { id: n.id, x: gps.x, y: gps.y, pts, m };
}
function orderFromHere() {
  if (!gps || !inCity(gps.x, gps.y)) return;
  startPoint = { x: gps.x, y: gps.y, t: Date.now() };
  forget(-1);
  afterChange(true);
  const n = nextStop();
  toast(n ? 'Ordenado desde donde estás. Empieza por: ' + label(n) : 'Ordenado.');
  fitAll(380);
}
let wakeLock = null;
async function updateWake() {
  const want = settings.wake && view === 'route' && document.visibilityState === 'visible';
  if (want && !wakeLock && navigator.wakeLock) {
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    catch (e) { wakeLock = null; }
  } else if (!want && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

// ================================================================ mapa (map.js)
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = n => cs.getPropertyValue(n).trim();
  return {
    land: g('--m-land'), road: g('--m-road'), main: g('--m-main'), mainCasing: g('--m-main-casing'), ped: g('--m-ped'),
    casing: g('--m-casing'), foot: g('--m-foot'), track: g('--m-track'), water: g('--m-water'), park: g('--m-park'),
    rail: g('--m-rail'), label: g('--m-label'), halo: g('--m-halo'), route: g('--brand'), routeArrow: '#FFFFFF',
    brand: g('--brand'), brandInk: g('--brand-ink'), surface: g('--surface'), warn: g('--warn'), gps: g('--gps'),
  };
}
function ensureMap() {
  if (mapView || !M) return;
  mapView = new MapView($('#map'), M, {
    font: FONT,
    visible: () => view === 'route',
    pending: pendingSeq,
    leg: (a, b) => legCache.get(a.id + '>' + b.id) || null,
    selected: () => selectedId,
    gps: () => (gps && inCity(gps.x, gps.y) ? gps : null),
    gpsLeg: () => (gpsLeg ? gpsLeg.pts : null),
    visibleBox,
    onTap: s => {
      select(s, false);
      if (sheetSize === 'min') setSheet('mid');
      const row = document.querySelector('.stop[data-id="' + s.id + '"]');
      if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
  });
  mapView.setColors(readColors());
  mapView.resize();
  new ResizeObserver(() => { if (mapView.resize()) layoutSheet(); }).observe($('#map'));
}
function visibleBox() {
  const top = $('.float-top').getBoundingClientRect().bottom + 6;
  const H = mapView ? mapView.H : window.innerHeight;
  return { top, bottom: Math.max(top + 120, H - sheetH) };
}
function fitAll(ms) {
  if (!mapView) return;
  let pts = pendingSeq();
  if (!pts.length) pts = stops.filter(s => s.status === 'ok');
  if (gps && inCity(gps.x, gps.y) && pts.length) pts = pts.concat([gps]);
  if (pts.length) mapView.fitTo(pts, ms); else mapView.showCity();
}

// ---------------------------------------------------------------- hoja inferior (ruta)
const sheet = $('#sheet');
let sheetSize = 'mid', sheetH = 0;
function sheetHeights() {
  const H = $('#viewRoute').clientHeight;
  const head = $('#sheetHead').offsetHeight;
  const inset = parseFloat(getComputedStyle(sheet).paddingBottom) || 0;
  const min = head + inset + 4;
  return { min, mid: Math.max(min, Math.round(H * 0.47)), max: Math.max(min, Math.round(H * 0.9)) };
}
function layoutSheet(px) {
  if (view !== 'route' || !$('#viewRoute').clientHeight) return;
  const hs = sheetHeights();
  sheetH = px != null ? Math.min(Math.max(px, hs.min), hs.max) : hs[sheetSize];
  sheet.style.height = sheetH + 'px';
  document.documentElement.style.setProperty('--sheet-h', sheetH + 'px');
  $('#viewRoute').dataset.sheet = px != null ? 'drag' : sheetSize;
  $('#grip').setAttribute('aria-label', sheetSize === 'max' ? 'Ver más mapa' : 'Ver más lista');
  placeToast();
}
function setSheet(size) { sheetSize = size; layoutSheet(); }
(function gripDrag() {
  // Tocar el asa: más lista / más mapa. Arrastrarla: el tamaño que se quiera (se ajusta al más cercano).
  const g = $('#grip');
  let st = null, dragEnd = 0;
  g.addEventListener('pointerdown', e => { g.setPointerCapture(e.pointerId); st = { y: e.clientY, h: sheetH, moved: false }; sheet.classList.add('dragging'); });
  g.addEventListener('pointermove', e => {
    if (!st) return;
    const dy = e.clientY - st.y;
    if (Math.abs(dy) > 6) st.moved = true;
    if (st.moved) layoutSheet(st.h - dy);
  });
  const up = () => {
    if (!st) return;
    sheet.classList.remove('dragging');
    if (st.moved) {
      const hs = sheetHeights();
      let best = 'mid', bd = Infinity;
      for (const k of ['min', 'mid', 'max']) { const d = Math.abs(hs[k] - sheetH); if (d < bd) { bd = d; best = k; } }
      setSheet(best);
      dragEnd = Date.now();
    }
    st = null;
  };
  g.addEventListener('pointerup', up);
  g.addEventListener('pointercancel', up);
  g.addEventListener('click', () => {
    if (Date.now() - dragEnd < 400) return;               // el clic que sigue a un arrastre
    setSheet(sheetSize === 'min' ? 'mid' : sheetSize === 'mid' ? 'max' : 'min');
  });
})();

// ================================================================ arranque
function bindUI() {
  const addFrom = inp => e => {
    e.preventDefault();
    const v = inp.value;
    if (!v.trim()) { inp.focus(); return; }
    if (addText(v, 'texto').length) inp.value = '';
  };
  const pasteInto = e => {
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (/\n/.test(t.trim())) { e.preventDefault(); addPasted(t); }
  };
  $('#addForm').addEventListener('submit', addFrom($('#addr')));
  $('#revForm').addEventListener('submit', addFrom($('#revAddr')));
  $('#addr').addEventListener('paste', pasteInto);
  $('#revAddr').addEventListener('paste', pasteInto);
  mics().forEach(m => m.addEventListener('click', micClick));
  $('#scanBtn').addEventListener('click', openScanner);
  $('#revScan').addEventListener('click', openScanner);
  $('#finishBtn').addEventListener('click', openReview);
  $('#moreBtn').addEventListener('click', openMore);
  $('#exampleBtn').addEventListener('click', loadExample);
  $('#statDone').addEventListener('click', openDelivered);
  $('#doneCount').addEventListener('click', openDelivered);
  $('#statRev').addEventListener('click', () => {
    const li = document.querySelector('#entries .entry.ask');
    if (li) li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  $('#revClose').addEventListener('click', closeReview);
  $('#goRoute').addEventListener('click', goRoute);
  $('#backBtn').addEventListener('click', goList);
  $('#allDoneBack').addEventListener('click', goList);
  $('#allDoneNew').addEventListener('click', openNewList);
  $('#partyClose').addEventListener('click', hideParty);
  $('#partyNew').addEventListener('click', () => { hideParty(); openNewList(); });
  $('#zin').addEventListener('click', () => mapView && mapView.zoomBy(1.6));
  $('#zout').addEventListener('click', () => mapView && mapView.zoomBy(1 / 1.6));
  $('#fit').addEventListener('click', () => fitAll(380));
  $('#locBtn').addEventListener('click', () => startGps(true));
  $('#fromHere').addEventListener('click', orderFromHere);
  $('#nextDone').addEventListener('click', () => { const n = nextStop(); if (n) toggleDelivered(n); });
  $('#nextInfo').addEventListener('click', () => { const n = nextStop(); if (n) select(n, true); });
  $('#undo').addEventListener('click', () => { const f = undoFn; $('#toast').hidden = true; undoFn = null; if (f) f(); });
  $('#modal').addEventListener('click', e => { if (e.target === $('#modal')) closeModal(); });
  $('#review').addEventListener('click', e => { if (e.target === $('#review')) closeReview(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (window.Scanner && Scanner.isOpen()) Scanner.close();
    else if (!$('#modal').hidden) closeModal();
    else if (!$('#party').hidden) hideParty();
    else if (!$('#review').hidden) closeReview();
  });
  document.addEventListener('visibilitychange', updateWake);
  new ResizeObserver(placeToast).observe($('#dock'));
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const recolor = () => { if (mapView) mapView.setColors(readColors()); };
  if (mq.addEventListener) mq.addEventListener('change', recolor);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (mapView) mapView.invalidate(); layoutSheet(); placeToast(); });
  const d = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#heroDate').textContent = d.charAt(0).toUpperCase() + d.slice(1);
  $('#scanBtn').hidden = !(window.Scanner && Scanner.available);
  $('#revScan').hidden = $('#scanBtn').hidden;
  layoutActions();
}

// ================================================================ ciudad
const mb = c => ((c.gzip || c.bytes) / 1e6 + (c.portales ? c.portales.bytes / 4e6 : 0)).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' MB';
// Lista de ciudades con buscador. pick(c) se llama con la elegida.
function cityChooser(pick, current) {
  const list = el('div', { class: 'city-list', role: 'list' });
  const find = el('input', { class: 'city-find', type: 'search', placeholder: 'Buscar ciudad', 'aria-label': 'Buscar ciudad',
    autocomplete: 'off', oninput: () => fill(find.value) });
  const fill = q => {
    const k = Core.basic(q || '');
    list.replaceChildren(...CITIES.filter(c => !k || [c.name, ...(c.names || [])].some(n => Core.basic(n).includes(k))).map(c =>
      el('button', { type: 'button', role: 'listitem', class: 'city-btn' + (c.id === current ? ' on' : ''), onclick: () => pick(c) },
        el('span', { text: c.name }), el('small', { text: mb(c) }))));
  };
  fill('');
  return el('div', { class: 'city-chooser' }, CITIES.length > 8 ? find : null, list);
}
function openCities() {
  openModal('¿En qué ciudad repartes?', el('div', { class: 'dlg-body' },
    cityChooser(c => {
      if (c.id === M.city.id) { closeModal(); return; }
      settings.city = c.id; saveSettings();
      location.reload();                       // la lista de esta ciudad queda guardada para cuando vuelvas
    }, M.city.id),
    el('p', { class: 'dlg-note', text: 'Cada ciudad guarda su propia lista. Se descarga sólo la ciudad que eliges.' }),
    el('div', { class: 'dlg-actions' }, el('button', { class: 'btn btn-quiet', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function firstCity() {
  $('#loadTxt').textContent = '¿En qué ciudad repartes?';
  $('#loading').querySelector('.load-bar').hidden = true;
  const box = $('#cityPick');
  box.replaceChildren(cityChooser(c => {
    settings.city = c.id; saveSettings();
    box.hidden = true; $('#loading').querySelector('.load-bar').hidden = false;
    loadCity(c);
  }), el('p', { class: 'city-note', text: 'Se descarga sólo esa ciudad. La puedes cambiar luego en Ajustes.' }));
  box.hidden = false;
}
async function loadCity(c) {
  $('#loadTxt').textContent = 'Cargando el callejero de ' + c.name + '…';
  let data, extra = null;
  try {
    const get = f => fetch('data/' + f).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
    [data, extra] = await Promise.all([get(c.file), c.portales ? get(c.portales.file).catch(() => null) : null]);
  } catch (e) {
    $('#loadTxt').textContent = 'No se pudo cargar el callejero de ' + c.name + '. Comprueba la conexión y vuelve a abrir la página.';
    return;
  }
  M = new Core.Model(data, extra);
  STORE = STORE_PREFIX + c.id;
  window.CITY_NAME = M.city.name;
  $('#map').setAttribute('aria-label', 'Mapa de ' + M.city.name + ' con el recorrido');
  restore();
  $('#loading').hidden = true;
  if (view === 'route' && stops.some(s => s.status === 'ok' && !s.delivered)) {
    view = 'route';
    computeRoute();
    showView('route');
    setSheet('mid');
    fitAll(0);
  } else showView('list');
  autoGps();
}

async function init() {
  loadSettings();
  applySettings();
  bindUI();
  setupDictation();
  try {
    const r = await fetch('data/cities.json');
    if (!r.ok) throw new Error(r.status);
    CITIES = (await r.json()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  } catch (e) {
    $('#loadTxt').textContent = 'No se pudo cargar la lista de ciudades. Comprueba la conexión y vuelve a abrir la página.';
    return;
  }
  // Enlace de una ciudad (reparto-espana/madrid/ lleva a ?ciudad=madrid): esa ciudad queda elegida y la
  // dirección se limpia, para que recargar o cambiar de ciudad en Ajustes no vuelva a ella.
  const asked = new URLSearchParams(location.search).get('ciudad');
  if (asked != null) {
    if (CITIES.some(c => c.id === asked)) { settings.city = asked; saveSettings(); }
    history.replaceState(null, '', location.pathname);
  }
  const c = CITIES.find(c => c.id === settings.city);
  if (c) loadCity(c); else firstCity();
}
init();
})();
