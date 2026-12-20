/* app.js: pantalla de Ruta de reparto (mapa, lista, dictado). La lógica está en core.js (Core). */
(function () {
'use strict';
const $ = s => document.querySelector(s);
const STORE = 'ruta-reparto-lleida-v1';
const SPEED_KMH = 4.5;
const EXAMPLE = ['calle Mayor 31', 'avenida Blondel 52', 'rambla Fernando 18', 'calle San Martín 40',
  'plaza San Juan 5', 'calle Caballeros 20', 'avenida Cataluña 7', 'avenida Prat de la Riba 30'];

let M = null;                 // callejero y red peatonal (Core.Model)
let stops = [];               // direcciones de la lista
let sequence = [];            // direcciones situadas, en orden de reparto
let example = false;          // la lista actual es el ejemplo
let nextId = 1;
let selectedId = null;
const distCache = new Map();  // id -> Map(id -> metros a pie)
const legCache = new Map();   // 'a>b' -> [x, y, ...] camino para dibujar
let legJob = 0;
let startPoint = null;        // {x, y, t}: «ordenar desde donde estoy»
let gps = null;               // última posición del GPS {x, y, acc, t}
let gpsLeg = null;            // camino desde la posición actual hasta la siguiente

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
function icon(name) {
  const paths = {
    check: 'M5 12.5l4.5 4.5L19 7.5',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
  };
  const s = document.createElementNS(svgNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ico');
  const p = document.createElementNS(svgNS, 'path');
  p.setAttribute('d', paths[name]); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', name === 'more' ? '3.2' : '2.8'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
  s.appendChild(p);
  return s;
}
const fmtKm = m => (m / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: m < 10000 ? 1 : 0 });
const fmtMin = m => {
  const min = Math.round(m / 1000 / SPEED_KMH * 60);
  return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min';
};
function label(s) {
  if (!s.street) return s.raw;
  return s.street.name + (s.num != null ? ', ' + s.num + (s.suf || '') : '');
}
function approxText(s) {
  if (s.approx === 1) return 'número aproximado';
  if (s.approx === 2) return 'número aproximado (fuera de los que hay en el mapa)';
  if (s.approx === 3) return s.num == null ? 'sin número: mitad de la calle' : 'calle sin números en el mapa';
  return '';
}

// ================================================================ guardar en este móvil
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      v: 1, example, nextId, startPoint,
      stops: stops.map(s => ({
        id: s.id, raw: s.raw, said: s.said, status: s.status, skey: s.street ? s.street.key : null,
        num: s.num, suf: s.suf, x: s.x, y: s.y, approx: s.approx, delivered: s.delivered,
        deliveredAt: s.deliveredAt, order: s.order,
        choices: (s.choices || []).map(c => c.key), alts: (s.alts || []).map(c => c.key),
      })),
    }));
  } catch (e) { /* sin almacenamiento: la lista vive sólo mientras la página esté abierta */ }
}
function restore() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { d = null; }
  if (!d || !Array.isArray(d.stops)) return false;
  const byKey = k => (k && M.byKey.get(k)) || null;
  example = !!d.example; nextId = d.nextId || 1;
  startPoint = d.startPoint && isFinite(d.startPoint.x) ? d.startPoint : null;
  stops = d.stops.map(o => {
    const s = Object.assign({}, o, { street: byKey(o.skey), snap: null });
    s.choices = (o.choices || []).map(byKey).filter(Boolean);
    s.alts = (o.alts || []).map(byKey).filter(Boolean);
    if (s.status === 'ok' && !s.street) { s.status = 'notfound'; }
    delete s.skey;
    return s;
  });
  nextId = Math.max(nextId, ...stops.map(s => s.id + 1), 1);
  return true;
}

// ================================================================ direcciones
function makeStop(raw, r) {
  const s = {
    id: nextId++, raw, said: r.said, status: r.status, num: r.num, suf: r.suf || '',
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

// Añade lo escrito, dictado o pegado. Devuelve cuántas direcciones se añadieron.
function addText(text) {
  text = String(text || '').trim();
  if (!text) return 0;
  const res = M.resolve(text);
  if (!res.length) { flash('No entiendo «' + text + '». Di o escribe la calle y el número.', 'bad'); return 0; }
  if (example) { stops = []; example = false; distCache.clear(); legCache.clear(); }
  const added = res.map(r => makeStop(res.length === 1 ? text : r.said, r));
  stops.push(...added);
  afterChange(true);
  const okOnes = added.filter(s => s.status === 'ok');
  if (added.length === 1) {
    const s = added[0];
    if (s.status === 'ok') flash('Añadida: ' + label(s) + (s.approx ? ' (aprox.)' : ''), 'ok');
    else if (s.status === 'ambiguous') flash('¿Qué calle es «' + s.raw + '»? Elígela en la lista.', 'warn');
    else flash('No encuentro «' + s.raw + '». Corrígela en la lista.', 'bad');
  } else {
    const rev = added.length - okOnes.length;
    flash('Añadidas ' + added.length + ' direcciones' + (rev ? '; ' + rev + ' por revisar en la lista' : '') + '.', rev ? 'warn' : 'ok');
  }
  if (added.some(s => s.status !== 'ok') && sheetSize === 'min') setSheet('mid');
  return added.length;
}

function afterChange(reroute) {
  if (reroute) computeRoute(); else buildLegs();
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
  let anchor = done.length ? done[done.length - 1] : null;     // sigue desde la última entregada
  if (startPoint && (!anchor || startPoint.t > anchor.deliveredAt)) {   // o desde donde pidió ordenar
    const snap = M.snap(startPoint.x, startPoint.y, null);
    if (snap) anchor = { id: -1, x: startPoint.x, y: startPoint.y, snap, delivered: true };
  }
  const nodes = anchor ? [anchor].concat(pend) : pend;
  nodes.forEach(u => {
    const row = distCache.get(u.id);
    if (row && nodes.every(v => v === u || row.has(v.id) || (distCache.get(v.id) && distCache.get(v.id).has(u.id)))) return;
    const dj = M.dijkstra(u.snap);
    const nr = row || new Map();
    usable.forEach(v => { if (v !== u) nr.set(v.id, M.walkDist(dj, u.snap, v.snap)); });
    distCache.set(u.id, nr);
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
  const pairs = [];
  const seq = pendingSeq();
  for (let k = 0; k + 1 < seq.length; k++) pairs.push([seq[k], seq[k + 1]]);
  let i = 0;
  const step = () => {
    if (job !== legJob) return;
    const t0 = performance.now();
    while (i < pairs.length && performance.now() - t0 < 30) {
      const [a, b] = pairs[i++];
      const key = a.id + '>' + b.id;
      if (!legCache.has(key) && a.snap && b.snap) legCache.set(key, M.legPath(a.snap, b.snap));
    }
    requestDraw();
    if (i < pairs.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}
function nextStop() { return sequence.find(s => !s.delivered) || null; }
// Metros que quedan por andar: tramos que llegan a una dirección aún sin entregar.
function pendingSeq() { return sequence.filter(s => !s.delivered); }
function remainingMeters() {
  const p = pendingSeq();
  let m = 0;
  for (let k = 0; k + 1 < p.length; k++) {
    const d = dist(p[k], p[k + 1]);
    if (isFinite(d)) m += d;
  }
  return m;
}

// ================================================================ acciones
function toggleDelivered(s) {
  s.delivered = !s.delivered;
  s.deliveredAt = s.delivered ? Date.now() : 0;
  if (selectedId === s.id) selectedId = null;
  afterChange(false);
  if (s.delivered) {
    const n = nextStop();
    toast('Entregada la ' + s.order + ' · ' + label(s) + (n ? '. Siguiente: la ' + n.order + '.' : '. ¡Todas entregadas!'),
      () => { s.delivered = false; s.deliveredAt = 0; afterChange(false); });
  } else flash('Devuelta a la lista: ' + s.order + ' · ' + label(s), 'ok');
}
function openDelivered() {
  const done = stops.filter(s => s.status === 'ok' && s.delivered).sort((a, b) => b.deliveredAt - a.deliveredAt);
  const hhmm = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  openModal('Entregadas: ' + done.length, el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Si marcaste una por error, devuélvela a la lista.' }),
    el('ul', { class: 'done-list' }, done.map(s => el('li', null,
      el('span', { class: 'done-txt' },
        el('strong', { text: s.order + ' · ' + label(s) }),
        el('span', { class: 'done-time', text: 'entregada a las ' + hhmm(s.deliveredAt) })),
      el('button', { class: 'ghost', type: 'button', onclick: () => { closeModal(); toggleDelivered(s); } }, 'Devolver')))),
    el('div', { class: 'dlg-actions' }, el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function removeStop(s) {
  const before = stops.slice();
  stops = stops.filter(x => x !== s);
  forget(s.id);
  if (selectedId === s.id) selectedId = null;
  afterChange(true);
  toast('Borrada: ' + label(s), () => { stops = before; afterChange(true); });
}
function chooseStreet(s, street) {
  place(s, street);
  afterChange(true);
  flash('Situada: ' + label(s) + (s.approx ? ' (aprox.)' : ''), 'ok');
}
function newList() {
  const before = { stops: stops.slice(), example };
  stops = []; example = false; sequence = []; selectedId = null; startPoint = null;
  distCache.clear(); legCache.clear();
  afterChange(true);
  toast('Lista vacía. Ya puedes añadir direcciones.', () => { stops = before.stops; example = before.example; afterChange(true); fitAll(); });
}
function loadExample() {
  stops = []; example = true;
  EXAMPLE.forEach(t => M.resolve(t).forEach(r => stops.push(makeStop(t, r))));
}

// ================================================================ pantalla: lista
function renderAll() {
  renderList(); renderSummary(); renderNext();
  updateGpsLeg();
  $('#fromHere').hidden = !(gps && inLleida(gps.x, gps.y) && stops.some(s => s.status === 'ok' && !s.delivered));
  requestDraw();
}

function renderSummary() {
  const sum = $('#summary');
  const ok = stops.filter(s => s.status === 'ok');
  const rev = stops.length - ok.length;
  const left = ok.filter(s => !s.delivered).length;
  let txt;
  if (!stops.length) txt = 'Añade la primera dirección';
  else if (!ok.length) txt = rev + (rev === 1 ? ' dirección por revisar' : ' direcciones por revisar');
  else if (!left) txt = 'Todas entregadas (' + ok.length + ')';
  else {
    const anyDone = ok.length > left;
    txt = (anyDone ? 'Quedan ' + left + ' de ' + ok.length : ok.length + (ok.length === 1 ? ' dirección' : ' direcciones')) +
      (left > 1 || anyDone ? ' · ' + fmtKm(remainingMeters()) + ' km · ' + fmtMin(remainingMeters()) + ' a pie' : '');
  }
  sum.querySelector('.sum-main').textContent = txt;
  const warn = sum.querySelector('.sum-warn');
  warn.hidden = !(rev && ok.length);
  warn.textContent = rev + ' por revisar';
  const nDone = ok.length - left, dc = $('#doneCount');
  dc.hidden = !nDone;
  dc.textContent = 'Entregadas: ' + nDone;
  $('#exampleBar').hidden = !example;
}

function renderNext() {
  const n = nextStop();
  const card = $('#next');
  if (!n || example) { card.hidden = true; return; }
  card.hidden = false;
  card.querySelector('.next-num').textContent = n.order;
  card.querySelector('.next-addr').textContent = label(n);
  card.querySelector('.next-note').textContent = approxText(n);
  card.querySelector('.next-note').hidden = !n.approx;
  $('#nextNav').href = mapsUrl(n);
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

function renderList() {
  const ol = $('#list');
  ol.textContent = '';
  const attention = stops.filter(s => s.status !== 'ok');
  const ordered = stops.filter(s => s.status === 'ok' && !s.delivered).sort((a, b) => (a.order || 1e9) - (b.order || 1e9));
  attention.forEach(s => ol.appendChild(rowAsk(s)));
  const nx = nextStop();
  ordered.forEach(s => ol.appendChild(rowOk(s, s === nx)));
  const empty = $('#empty');
  empty.hidden = attention.length + ordered.length > 0;
  empty.textContent = stops.length ? '¡Todo entregado! Puedes verlas en «Entregadas».'
    : 'No hay direcciones. Pulsa el micrófono y di, por ejemplo, «calle Mayor 25».';
}

function rowOk(s, isNext) {
  const sub = [];
  if (s.raw && s.raw.toLowerCase() !== label(s).toLowerCase()) sub.push(el('span', { class: 'said', text: '«' + s.raw + '»' }));
  if (s.approx) sub.push(el('span', { class: 'chip', text: 'aprox.' }));
  return el('li', { class: 'stop' + (s.delivered ? ' done' : '') + (isNext ? ' is-next' : '') + (s.id === selectedId ? ' sel' : ''), 'data-id': s.id },
    el('button', { class: 'num', type: 'button', 'aria-label': 'Ver la ' + (s.order || '') + ' en el mapa', onclick: () => select(s, true) },
      s.delivered ? icon('check') : String(s.order || '·')),
    el('button', { class: 'body', type: 'button', onclick: () => select(s, true) },
      el('span', { class: 'addr', text: label(s) }),
      sub.length ? el('span', { class: 'sub' }, sub) : null),
    el('button', { class: 'more', type: 'button', 'aria-label': 'Más opciones: ' + label(s), onclick: () => openStopMenu(s) }, icon('more')),
    el('button', { class: 'check', type: 'button', 'aria-pressed': s.delivered ? 'true' : 'false',
      'aria-label': (s.delivered ? 'Desmarcar entregada: ' : 'Marcar entregada: ') + label(s), onclick: () => toggleDelivered(s) },
      icon('check'), el('span', { text: s.delivered ? 'Hecho' : 'Entregar' })));
}

function rowAsk(s) {
  const amb = s.status === 'ambiguous';
  const choices = (amb ? s.choices : s.choices || []).slice(0, 5);
  return el('li', { class: 'stop ask ' + (amb ? 'amb' : 'nf'), 'data-id': s.id },
    el('p', { class: 'ask-q' }, amb ? '¿Qué calle es ' : 'No encuentro ', el('strong', { text: '«' + s.raw + '»' }), amb ? '?' : '.'),
    choices.length ? el('div', { class: 'choices' }, choices.map(c =>
      el('button', { class: 'choice', type: 'button', onclick: () => chooseStreet(s, c) },
        c.name + (s.num != null ? ', ' + s.num + (s.suf || '') : '')))) : null,
    el('div', { class: 'ask-foot' },
      el('button', { class: 'ghost', type: 'button', onclick: () => openEdit(s) }, 'Corregir'),
      el('button', { class: 'ghost danger', type: 'button', onclick: () => removeStop(s) }, 'Borrar')));
}

function select(s, center) {
  selectedId = s.id;
  renderList();
  if (center) {
    if (sheetSize === 'max') setSheet('mid');
    centerOn(s);
  }
  requestDraw();
}

// ---------------------------------------------------------------- mensajes
let flashT = 0;
function flash(text, kind) {
  const m = $('#msg');
  m.textContent = text; m.className = 'msg ' + (kind || ''); m.hidden = false;
  clearTimeout(flashT); flashT = setTimeout(() => { m.hidden = true; layoutSheet(); }, 5000);
  layoutSheet();
}
let toastT = 0, undoFn = null;
function toast(text, undo) {
  $('#toastTxt').textContent = text;
  undoFn = undo;
  $('#undo').hidden = !undo;
  $('#toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; undoFn = null; }, 7000);
}

// ---------------------------------------------------------------- ventanas
function openModal(title, body) {
  const d = $('#dialog');
  d.textContent = '';
  d.append(el('h2', { id: 'dlgTitle', text: title }), body);
  $('#modal').hidden = false;
  const f = d.querySelector('input, textarea, button');
  if (f) setTimeout(() => f.focus(), 30);
}
function closeModal() { $('#modal').hidden = true; }

function openStopMenu(s) {
  const alts = (s.alts || []).filter(c => c !== s.street);
  openModal((s.order ? s.order + ' · ' : '') + label(s), el('div', { class: 'dlg-body' },
    s.raw ? el('p', { class: 'dlg-note', text: 'Dijiste o escribiste: «' + s.raw + '»' }) : null,
    s.approx ? el('p', { class: 'dlg-note', text: 'Posición: ' + approxText(s) + '.' }) : null,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'big', type: 'button', onclick: () => { closeModal(); select(s, true); } }, 'Ver en el mapa'),
      el('button', { class: 'big', type: 'button', onclick: () => { closeModal(); toggleDelivered(s); } },
        s.delivered ? 'Marcar como pendiente' : 'Marcar como entregada'),
      el('button', { class: 'big', type: 'button', onclick: () => openEdit(s) }, 'Corregir la dirección'),
      alts.length ? el('button', { class: 'big', type: 'button', onclick: () => openAlts(s, alts) }, 'Es otra calle…') : null,
      el('button', { class: 'big danger', type: 'button', onclick: () => { closeModal(); removeStop(s); } }, 'Borrar esta dirección'),
      el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cerrar'))));
}
function openAlts(s, alts) {
  openModal('¿Qué calle es?', el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Dijiste o escribiste: «' + s.raw + '»' }),
    el('div', { class: 'dlg-actions' },
      alts.map(c => el('button', { class: 'big', type: 'button', onclick: () => { closeModal(); chooseStreet(s, c); } },
        c.name + (s.num != null ? ', ' + s.num + (s.suf || '') : ''))),
      el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openEdit(s) {
  const inp = el('input', { id: 'editInput', class: 'field', type: 'text', value: s.raw || '', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Calle y número' });
  const go = ev => {
    if (ev) ev.preventDefault();
    const v = inp.value.trim();
    if (!v) return;
    const res = M.resolve(v);
    if (!res.length) { inp.setCustomValidity('Escribe la calle y el número'); inp.reportValidity(); return; }
    closeModal();
    const r = res[0];
    const idx = stops.indexOf(s);
    const ns = makeStop(v, r);
    ns.id = s.id; ns.delivered = s.delivered; ns.deliveredAt = s.deliveredAt;
    forget(s.id);
    stops.splice(idx, 1, ns);
    res.slice(1).forEach(rr => stops.push(makeStop(rr.said, rr)));
    afterChange(true);
    if (ns.status === 'ok') { flash('Corregida: ' + label(ns), 'ok'); select(ns, true); }
  };
  inp.addEventListener('input', () => inp.setCustomValidity(''));
  openModal('Corregir la dirección', el('form', { class: 'dlg-body', onsubmit: go },
    inp,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'big primary', type: 'submit' }, 'Guardar'),
      el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openPaste() {
  const ta = el('textarea', { id: 'pasteArea', class: 'field', rows: '8', placeholder: 'Una dirección por línea:\ncalle Mayor 31\navenida Blondel 52\n…', 'aria-label': 'Lista de direcciones' });
  openModal('Pegar una lista', el('form', { class: 'dlg-body', onsubmit: ev => {
    ev.preventDefault();
    const v = ta.value.trim();
    if (!v) return;
    closeModal();
    addText(v);
    fitAll();
  } },
    el('p', { class: 'dlg-note', text: 'Pega aquí las direcciones (mantén pulsado y elige «Pegar»). Una por línea.' }),
    ta,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'big primary', type: 'submit' }, 'Añadir todas'),
      el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openNewList() {
  const n = stops.length;
  if (!n) { flash('La lista ya está vacía.', ''); return; }
  openModal('¿Empezar una lista nueva?', el('div', { class: 'dlg-body' },
    el('p', { class: 'dlg-note', text: 'Se quitarán las ' + n + ' direcciones de ahora. Podrás deshacerlo justo después.' }),
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'big danger', type: 'button', onclick: () => { closeModal(); newList(); } }, 'Sí, lista nueva'),
      el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cancelar'))));
}
function openHelp() {
  const tpl = $('#helpTpl').content.cloneNode(true);
  const body = el('div', { class: 'dlg-body help' }, tpl,
    el('div', { class: 'dlg-actions' }, el('button', { class: 'big ghost', type: 'button', onclick: closeModal }, 'Cerrar')));
  openModal('Cómo funciona', body);
  const src = body.querySelector('.data-src');
  if (src && M) src.textContent = 'Callejero: © colaboradores de OpenStreetMap (licencia ODbL), ' + M.data.source.replace(/^.*downloaded /, 'descargado el ') + '. ' +
    M.streets.length + ' calles y ' + M.data.addr.length + ' portales.';
}

// ================================================================ dictado
let dict = null, dictNoLang = false;
function setupDictation() {
  const p = (window.claude && typeof window.claude.use === 'function') ? window.claude.use('dictation') : Promise.resolve(null);
  p.then(d => {
    if (!d) d = webSpeech();
    if (!d) return;
    dict = d;
    $('#mic').hidden = false;
    $('#kbdHint').hidden = true;
    d.onPartial(({ text }) => { showHear(text); });
    d.onFinal(({ text }) => {
      const inp = $('#addr');
      inp.value = inp.value.trim() ? inp.value + text : text.replace(/^\s+/, '');
      showHear('');
      autoAdd();
    });
    d.onState(({ state, reason }) => {
      const mic = $('#mic');
      const on = state !== 'idle';
      mic.classList.toggle('on', on);
      mic.setAttribute('aria-pressed', on ? 'true' : 'false');
      mic.setAttribute('aria-label', on ? 'Parar el micrófono' : 'Dictar una dirección');
      $('#hear').hidden = !on;
      if (on) showHear('');
      if (state === 'idle') {
        if (reason === 'not_granted') { hideMic(); flash('El micrófono no está permitido. Escribe la dirección o usa el micrófono del teclado.', 'warn'); }
        else if (reason === 'unavailable') {
          if (!dictNoLang) { dictNoLang = true; flash('Vuelve a pulsar el micrófono.', 'warn'); }
          else { hideMic(); flash('El dictado no está disponible aquí. Usa el micrófono del teclado.', 'warn'); }
        } else if (reason === 'rate_limited') flash('El micrófono está ocupado. Prueba otra vez en unos segundos.', 'warn');
        else if (reason === 'upstream_error') flash('No se pudo usar el micrófono. Prueba otra vez.', 'bad');
        const v = $('#addr').value.trim();
        if (v) flash('Falta el número de «' + v + '»: dilo, escríbelo o pulsa Añadir.', 'warn');
      }
      layoutSheet();
    });
  }).catch(() => {});
}
// Dictado con el reconocimiento de voz del propio navegador (Chrome en Android), fuera de Claude.
// Misma forma que el dictado de Claude. Escucha frase a frase y vuelve a escuchar
// mientras se le hable; se para sola tras un silencio.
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
    rec.lang = 'es-ES'; rec.continuous = false; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onstart = () => { opened = true; if (state !== 'listening') setState('listening'); if (resolve) resolve(); };
    rec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i], t = r[0].transcript.trim();
        if (r.isFinal) {
          if (t && !(t === lastFinal && Date.now() - lastFinalT < 2000)) {
            lastFinal = t; lastFinalT = Date.now(); heard = true;
            emit('final', { text: ' ' + t });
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
function hideMic() { $('#mic').hidden = true; $('#kbdHint').hidden = false; dict = null; layoutSheet(); }
function showHear(text) {
  $('#hearTxt').textContent = text ? '«' + text + '»' : 'Di la calle y el número…';
}
function micClick() {
  if (!dict) return;
  if (dict.active()) { dict.stop().catch(() => {}); return; }
  dict.start(dictNoLang ? undefined : { language: 'es' }).catch(err => {
    const c = err && err.code;
    if (c === 'not_granted') { hideMic(); flash('El micrófono no está permitido. Escribe la dirección o usa el micrófono del teclado.', 'warn'); }
    else if (c === 'dismissed') flash('Pulsa otra vez el micrófono y acepta para dictar.', 'warn');
    else if (c === 'unavailable' && !dictNoLang) { dictNoLang = true; flash('Vuelve a pulsar el micrófono.', 'warn'); }
    else if (c === 'unavailable') hideMic();
  });
}
// Mientras dicta: en cuanto lo dicho tiene calle y número, se añade solo.
function autoAdd() {
  const inp = $('#addr');
  const v = inp.value.trim();
  if (!v) return;
  const segs = M.splitText(v);
  if (!segs.length) { inp.value = ''; return; }    // sólo "tercero segunda" y similares
  const complete = segs.every(t => t.slice(1).some(x => /^\d/.test(x)));
  if (!complete) return;
  inp.value = '';
  addText(v);
}

// ================================================================ mapa
const cv = $('#map'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
const view = { cx: 0, cy: 0, s: 0.35 };
let paths = null, labels = [], C = {};
let drawQueued = false;
const textW = new Map();

function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = n => cs.getPropertyValue(n).trim();
  C = {
    land: g('--m-land'), road: g('--m-road'), main: g('--m-main'), ped: g('--m-ped'), casing: g('--m-casing'),
    foot: g('--m-foot'), track: g('--m-track'), water: g('--m-water'), park: g('--m-park'), rail: g('--m-rail'),
    label: g('--m-label'), halo: g('--m-halo'), accent: g('--accent'), accentInk: g('--accent-ink'),
    ink: g('--ink'), panel: g('--panel'), ok: g('--ok'), done: g('--m-done'), warn: g('--warn'), gps: g('--gps'),
  };
}
function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}
function resize() {
  const r = cv.getBoundingClientRect();
  W = r.width; H = r.height; DPR = Math.min(window.devicePixelRatio || 1, 2.5);
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  layoutSheet();
  requestDraw();
}
const toSX = x => W / 2 + (x - view.cx) * view.s;
const toSY = y => H / 2 - (y - view.cy) * view.s;

function buildPaths() {
  const d = M.data, xs = M.xs, ys = M.ys;
  const cls = [];
  for (let c = 0; c < 8; c++) cls.push(new Path2D());
  d.ways.forEach(w => {
    const p = cls[w[0]];
    p.moveTo(xs[w[3]], -ys[w[3]]);
    for (let k = 4; k < w.length; k++) p.lineTo(xs[w[k]], -ys[w[k]]);
  });
  const shape = (arr, close) => {
    const p = new Path2D();
    arr.forEach(r => {
      p.moveTo(r[0], -r[1]);
      for (let k = 2; k < r.length; k += 2) p.lineTo(r[k], -r[k + 1]);
      if (close) p.closePath();
    });
    return p;
  };
  paths = { cls, water: shape(d.water, true), park: shape(d.park, true), river: shape(d.river, false), rail: shape(d.rail, false) };
}
function buildLabels() {
  labels = [];
  const xs = M.xs, ys = M.ys;
  M.streets.forEach(g => {
    if (!g.ways.length) return;
    let cmin = 9;
    const segs = [];
    g.ways.forEach(wi => {
      const w = M.data.ways[wi];
      if (w[0] > 5) return;
      cmin = Math.min(cmin, w[0]);
      for (let k = 3; k < w.length - 1; k++) {
        const a = w[k], b = w[k + 1];
        const dx = xs[b] - xs[a], dy = ys[b] - ys[a], L = Math.hypot(dx, dy);
        if (L >= 28) segs.push({ x: (xs[a] + xs[b]) / 2, y: (ys[a] + ys[b]) / 2, ang: Math.atan2(dy, dx), len: L });
      }
    });
    segs.sort((a, b) => b.len - a.len);
    const chosen = [];
    for (const s of segs) {
      if (chosen.length >= 6) break;
      if (chosen.every(c => Math.hypot(c.x - s.x, c.y - s.y) > 320)) chosen.push(s);
    }
    chosen.forEach(c => labels.push(Object.assign(c, { text: g.label, cls: cmin })));
  });
  labels.sort((a, b) => a.cls - b.cls || b.len - a.len);
}

const WM = [16, 14, 12, 9, 8, 5, 2.5, 3];          // ancho real aproximado (m) por tipo de vía
const MINPX = [2.6, 2.4, 2.1, 1.5, 1.5, 0.9, 0.8, 0.8];
function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = C.land; ctx.fillRect(0, 0, cv.width, cv.height);
  if (!paths) return;
  const s = view.s, k = DPR * s;
  ctx.setTransform(k, 0, 0, k, DPR * (W / 2 - view.cx * s), DPR * (H / 2 + view.cy * s));
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.fillStyle = C.park; ctx.fill(paths.park);
  ctx.fillStyle = C.water; ctx.fill(paths.water);
  ctx.strokeStyle = C.water; ctx.lineWidth = Math.max(8, 2 / s); ctx.stroke(paths.river);
  ctx.strokeStyle = C.rail; ctx.lineWidth = 1.6 / s; ctx.setLineDash([7 / s, 5 / s]); ctx.stroke(paths.rail); ctx.setLineDash([]);
  const px = c => Math.min(Math.max(WM[c] * s, MINPX[c]), 40);
  const lod = s >= 0.2;
  if (lod) {
    const dash = s > 0.9;
    ctx.strokeStyle = C.track; ctx.lineWidth = px(7) / s; ctx.setLineDash(dash ? [4 / s, 3 / s] : []); ctx.stroke(paths.cls[7]);
    ctx.strokeStyle = C.foot; ctx.lineWidth = px(6) / s; ctx.setLineDash(dash ? [3 / s, 2.5 / s] : []); ctx.stroke(paths.cls[6]);
    ctx.setLineDash([]);
  }
  const order = lod ? [5, 3, 4, 2, 1, 0] : [3, 4, 2, 1, 0];
  ctx.strokeStyle = C.casing;
  for (const c of order) { ctx.lineWidth = (px(c) + (c <= 2 ? 2 : 1.3)) / s; ctx.stroke(paths.cls[c]); }
  for (const c of order) {
    ctx.strokeStyle = c <= 1 ? C.main : c === 4 ? C.ped : C.road;
    ctx.lineWidth = px(c) / s; ctx.stroke(paths.cls[c]);
  }
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  drawLabels();
  drawRoute();
  drawGps();
  drawMarkers();
}

function drawLabels() {
  const s = view.s;
  if (s < 0.16) return;
  const placed = [];
  let count = 0;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const L of labels) {
    if (count > 90) break;
    if (s < 0.32 && L.cls > 1) continue;
    const x = toSX(L.x), y = toSY(L.y);
    if (x < -60 || y < -30 || x > W + 60 || y > H + 30) continue;
    const font = (L.cls <= 1 ? '700 ' : '400 ') + (s > 1.2 ? 14 : 13) + 'px "Atkinson Hyperlegible", system-ui, sans-serif';
    ctx.font = font;
    const key = font + L.text;
    let w = textW.get(key);
    if (w == null) { w = ctx.measureText(L.text).width; textW.set(key, w); }
    if (w + 10 > L.len * s) continue;
    let a = -L.ang;
    if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
    const hw = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * 16) / 2 + 2;
    const hh = (Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * 16) / 2 + 2;
    const box = [x - hw, y - hh, x + hw, y + hh];
    if (placed.some(b => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3])) continue;
    placed.push(box); count++;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(a);
    ctx.strokeStyle = C.halo; ctx.lineWidth = 3.5; ctx.strokeText(L.text, 0, 0.5);
    ctx.fillStyle = C.label; ctx.fillText(L.text, 0, 0.5);
    ctx.restore();
  }
}

function legPoints(a, b) {
  const p = legCache.get(a.id + '>' + b.id);
  const pts = [toSX(a.x), toSY(a.y)];
  if (p) for (let k = 0; k < p.length; k += 2) pts.push(toSX(p[k]), toSY(p[k + 1]));
  pts.push(toSX(b.x), toSY(b.y));
  return { pts, ready: !!p };
}
function drawRoute() {
  const seq = pendingSeq();
  if (seq.length < 2) return;
  const todoPath = new Path2D(), waitPath = new Path2D();
  const todoPts = [];
  for (let k = 0; k + 1 < seq.length; k++) {
    const { pts, ready } = legPoints(seq[k], seq[k + 1]);
    const target = ready ? todoPath : waitPath;
    target.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) target.lineTo(pts[i], pts[i + 1]);
    if (ready) todoPts.push(pts);
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = C.panel; ctx.lineWidth = 9; ctx.stroke(todoPath);
  ctx.strokeStyle = C.accent; ctx.lineWidth = 5.5; ctx.stroke(todoPath);
  ctx.setLineDash([4, 6]); ctx.lineWidth = 3; ctx.stroke(waitPath); ctx.setLineDash([]);
  // flechas de sentido
  ctx.strokeStyle = C.accentInk; ctx.lineWidth = 2;
  todoPts.forEach(pts => {
    let acc = 40;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const x0 = pts[i], y0 = pts[i + 1], dx = pts[i + 2] - x0, dy = pts[i + 3] - y0, L = Math.hypot(dx, dy);
      if (!L) continue;
      while (acc < L) {
        const ux = dx / L, uy = dy / L, x = x0 + ux * acc, y = y0 + uy * acc;
        ctx.beginPath();
        ctx.moveTo(x - ux * 3 - uy * 3, y - uy * 3 + ux * 3);
        ctx.lineTo(x + ux * 1.5, y + uy * 1.5);
        ctx.lineTo(x - ux * 3 + uy * 3, y - uy * 3 - ux * 3);
        ctx.stroke();
        acc += 70;
      }
      acc -= L;
    }
  });
}

function drawMarkers() {
  const nx = nextStop();
  const placedStops = sequence.slice();
  const draw1 = (s, isNext) => {
    const x = toSX(s.x), y = toSY(s.y);
    if (x < -30 || y < -30 || x > W + 30 || y > H + 30) return;
    const R = isNext ? 19 : 15;
    if (s.id === selectedId) {
      ctx.beginPath(); ctx.arc(x, y, R + 8, 0, 2 * Math.PI);
      ctx.fillStyle = C.accent; ctx.globalAlpha = 0.25; ctx.fill(); ctx.globalAlpha = 1;
    }
    if (s.approx && !s.delivered) {
      ctx.beginPath(); ctx.arc(x, y, R + 4, 0, 2 * Math.PI);
      ctx.setLineDash([3, 3]); ctx.strokeStyle = C.warn; ctx.lineWidth = 2.5; ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.beginPath(); ctx.arc(x, y, R, 0, 2 * Math.PI);
    ctx.fillStyle = s.delivered ? C.ok : isNext ? C.ink : C.accent;
    ctx.fill();
    ctx.lineWidth = isNext ? 4 : 2.5; ctx.strokeStyle = isNext ? C.accent : C.panel; ctx.stroke();
    ctx.fillStyle = s.delivered ? C.panel : isNext ? C.panel : C.accentInk;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (s.delivered) {
      ctx.strokeStyle = C.panel; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(x - 6, y + 0.5); ctx.lineTo(x - 1.5, y + 5); ctx.lineTo(x + 6.5, y - 4.5); ctx.stroke();
    } else {
      const t = String(s.order);
      ctx.font = '700 ' + (isNext ? 17 : t.length > 2 ? 12 : 14) + 'px "Atkinson Hyperlegible", system-ui, sans-serif';
      ctx.fillText(t, x, y + 1);
    }
  };
  placedStops.filter(s => !s.delivered && s !== nx).reverse().forEach(s => draw1(s, false));
  if (nx) draw1(nx, true);
}

function hitStop(x, y) {
  let best = null, bd = 26;
  sequence.forEach(s => {
    if (s.delivered) return;
    const d = Math.hypot(toSX(s.x) - x, toSY(s.y) - y);
    if (d < bd) { bd = d; best = s; }
  });
  return best;
}

// ---------------------------------------------------------------- posición (GPS)
let gpsWatch = null, gpsCenter = false;
function inLleida(x, y) { return Math.abs(x) < 6000 && Math.abs(y) < 6000; }
function startGps(center) {
  if (!navigator.geolocation) { flash('Este móvil no da la ubicación a la página.', 'warn'); return; }
  gpsCenter = center;
  if (gpsWatch != null) {
    if (center && gps && inLleida(gps.x, gps.y)) { centerOn(gps); gpsCenter = false; }
    return;
  }
  gpsWatch = navigator.geolocation.watchPosition(pos => {
    const o = M.data.origin;
    gps = { x: (pos.coords.longitude - o[1]) * M.data.kx, y: (pos.coords.latitude - o[0]) * M.data.ky,
      acc: pos.coords.accuracy || 0, t: Date.now() };
    $('#locBtn').classList.add('on');
    if (!inLleida(gps.x, gps.y)) {
      if (gpsCenter) flash('Estás fuera de Lleida: tu posición no se usa para el recorrido.', 'warn');
      gpsCenter = false;
    } else if (gpsCenter) { centerOn(gps); gpsCenter = false; }
    renderAll();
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
  renderAll();
}
// Si ya dio permiso otro día, se activa sola sin preguntar.
function autoGps() {
  if (!navigator.permissions || !navigator.geolocation) return;
  navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGps(false); }).catch(() => {});
}
// Vista previa: camino a pie desde donde está hasta la siguiente dirección.
function updateGpsLeg() {
  const n = nextStop();
  if (!gps || !n || !n.snap || !inLleida(gps.x, gps.y)) { gpsLeg = null; return; }
  if (gpsLeg && gpsLeg.id === n.id && Math.hypot(gpsLeg.x - gps.x, gpsLeg.y - gps.y) < 15) return;
  const sn = M.snap(gps.x, gps.y, null);
  if (!sn) { gpsLeg = null; return; }
  gpsLeg = { id: n.id, x: gps.x, y: gps.y, pts: [gps.x, gps.y].concat(M.legPath(sn, n.snap), [n.x, n.y]) };
}
function drawGps() {
  if (!gps) return;
  if (gpsLeg) {
    const p = gpsLeg.pts;
    ctx.beginPath(); ctx.moveTo(toSX(p[0]), toSY(p[1]));
    for (let k = 2; k < p.length; k += 2) ctx.lineTo(toSX(p[k]), toSY(p[k + 1]));
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.setLineDash([1, 9]); ctx.strokeStyle = C.gps; ctx.lineWidth = 6; ctx.stroke(); ctx.setLineDash([]);
  }
  const x = toSX(gps.x), y = toSY(gps.y);
  if (x < -150 || y < -150 || x > W + 150 || y > H + 150) return;
  const r = Math.min(gps.acc * view.s, 150);
  if (r > 12) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = C.gps; ctx.globalAlpha = 0.14; ctx.fill(); ctx.globalAlpha = 1;
  }
  ctx.beginPath(); ctx.arc(x, y, 9, 0, 2 * Math.PI);
  ctx.fillStyle = C.gps; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = C.panel; ctx.stroke();
}
function orderFromHere() {
  if (!gps || !inLleida(gps.x, gps.y)) return;
  startPoint = { x: gps.x, y: gps.y, t: Date.now() };
  forget(-1);
  afterChange(true);
  const n = nextStop();
  flash(n ? 'Ordenado desde donde estás. Empieza por la ' + n.order + ': ' + label(n) : 'Ordenado.', 'ok');
  fitAll();
}

// ---------------------------------------------------------------- mover y ampliar
const SMIN = 0.03, SMAX = 6;
function zoomAt(px, py, f) {
  const wx = view.cx + (px - W / 2) / view.s, wy = view.cy - (py - H / 2) / view.s;
  view.s = Math.min(SMAX, Math.max(SMIN, view.s * f));
  view.cx = wx - (px - W / 2) / view.s; view.cy = wy + (py - H / 2) / view.s;
  requestDraw();
}
function visibleBox() {
  const top = $('#next').hidden ? 70 : $('#next').getBoundingClientRect().bottom + 6;
  const bottom = Math.max(top + 120, H - sheetH);
  return { top, bottom };
}
function fitTo(pts) {
  if (!pts.length) return;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  pts.forEach(p => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
  const { top, bottom } = visibleBox();
  const pad = 44;
  const s = Math.min((W - 2 * pad) / Math.max(x1 - x0, 1), (bottom - top - 2 * pad) / Math.max(y1 - y0, 1), 1.6);
  view.s = Math.max(SMIN, s);
  view.cx = (x0 + x1) / 2;
  view.cy = (y0 + y1) / 2 - (H / 2 - (top + bottom) / 2) / view.s;
  requestDraw();
}
function fitAll() {
  let pts = stops.filter(s => s.status === 'ok' && !s.delivered);
  if (!pts.length) pts = stops.filter(s => s.status === 'ok');
  if (gps && inLleida(gps.x, gps.y) && pts.length) pts = pts.concat([gps]);
  if (pts.length) fitTo(pts);
  else { view.s = Math.max(SMIN, W / 2600); view.cx = 0; view.cy = 0; requestDraw(); }
}
function centerOn(s) {
  const { top, bottom } = visibleBox();
  if (view.s < 0.9) view.s = 1.1;
  view.cx = s.x;
  view.cy = s.y - (H / 2 - (top + bottom) / 2) / view.s;
  requestDraw();
}

const ptrs = new Map();
let tap = null, lastTap = null;
cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  tap = ptrs.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now(), moved: false } : null;
});
cv.addEventListener('pointermove', e => {
  const prev = ptrs.get(e.pointerId);
  if (!prev) return;
  const cur = { x: e.clientX, y: e.clientY };
  if (ptrs.size === 1) {
    view.cx -= (cur.x - prev.x) / view.s; view.cy += (cur.y - prev.y) / view.s;
    if (tap && Math.hypot(cur.x - tap.x, cur.y - tap.y) > 8) tap.moved = true;
  } else if (ptrs.size === 2) {
    let other = null;
    ptrs.forEach((p, id) => { if (id !== e.pointerId) other = p; });
    const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
    const m0x = (prev.x + other.x) / 2, m0y = (prev.y + other.y) / 2, m1x = (cur.x + other.x) / 2, m1y = (cur.y + other.y) / 2;
    if (d0 > 0) zoomAt(m0x, m0y, d1 / d0);
    view.cx -= (m1x - m0x) / view.s; view.cy += (m1y - m0y) / view.s;
  }
  ptrs.set(e.pointerId, cur);
  requestDraw();
});
const endPtr = e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (tap && !tap.moved && Date.now() - tap.t < 450 && e.type === 'pointerup') {
    const now = Date.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(lastTap.x - tap.x, lastTap.y - tap.y) < 30) {
      zoomAt(tap.x, tap.y, 2); lastTap = null;
    } else {
      lastTap = { x: tap.x, y: tap.y, t: now };
      const s = hitStop(tap.x, tap.y);
      if (s) {
        select(s, false);
        const row = document.querySelector('.stop[data-id="' + s.id + '"]');
        if (sheetSize === 'min') setSheet('mid');
        if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }
  tap = null;
};
cv.addEventListener('pointerup', endPtr);
cv.addEventListener('pointercancel', endPtr);
cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });

// ---------------------------------------------------------------- hoja inferior (lista)
const sheet = $('#sheet');
let sheetSize = 'mid', sheetH = 0;
function sheetHeights() {
  const head = $('#sheetHead').offsetHeight;
  const inset = parseFloat(getComputedStyle(sheet).paddingBottom) || 0;
  const min = head + inset + 6;
  return { min, mid: Math.max(min, Math.round(H * 0.5)), max: Math.max(min, Math.round(H * 0.9)) };
}
function layoutSheet(px) {
  const hs = sheetHeights();
  sheetH = px != null ? Math.min(Math.max(px, hs.min), hs.max) : hs[sheetSize];
  sheet.style.height = sheetH + 'px';
  document.documentElement.style.setProperty('--sheet-h', sheetH + 'px');
  $('#grip').setAttribute('aria-label', sheetSize === 'max' ? 'Ver más mapa' : 'Ver más lista');
}
function setSheet(size) { sheetSize = size; layoutSheet(); }
(function gripDrag() {
  const g = $('#grip');
  let st = null;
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
    if (!st.moved) setSheet(sheetSize === 'min' ? 'mid' : sheetSize === 'mid' ? 'max' : 'min');
    else {
      const hs = sheetHeights();
      let best = 'mid', bd = Infinity;
      for (const k of ['min', 'mid', 'max']) { const d = Math.abs(hs[k] - sheetH); if (d < bd) { bd = d; best = k; } }
      setSheet(best);
    }
    st = null;
  };
  g.addEventListener('pointerup', up);
  g.addEventListener('pointercancel', up);
})();

// ================================================================ arranque
function bindUI() {
  $('#addForm').addEventListener('submit', e => {
    e.preventDefault();
    const inp = $('#addr');
    const v = inp.value;
    if (!v.trim()) { inp.focus(); return; }
    if (addText(v)) inp.value = '';
  });
  $('#addr').addEventListener('paste', e => {
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (/\n/.test(t.trim())) { e.preventDefault(); addText(t); fitAll(); }
  });
  $('#mic').addEventListener('click', micClick);
  $('#pasteBtn').addEventListener('click', openPaste);
  $('#newBtn').addEventListener('click', openNewList);
  $('#helpBtn').addEventListener('click', openHelp);
  $('#zin').addEventListener('click', () => zoomAt(W / 2, (visibleBox().top + visibleBox().bottom) / 2, 1.6));
  $('#zout').addEventListener('click', () => zoomAt(W / 2, (visibleBox().top + visibleBox().bottom) / 2, 1 / 1.6));
  $('#fit').addEventListener('click', fitAll);
  $('#locBtn').addEventListener('click', () => startGps(true));
  $('#fromHere').addEventListener('click', orderFromHere);
  $('#doneCount').addEventListener('click', openDelivered);
  $('#nextDone').addEventListener('click', () => { const n = nextStop(); if (n) toggleDelivered(n); });
  $('#nextInfo').addEventListener('click', () => { const n = nextStop(); if (n) select(n, true); });
  $('#startMine').addEventListener('click', () => {
    stops = []; example = false; sequence = []; startPoint = null; distCache.clear(); legCache.clear();
    afterChange(true); fitAll();
    setSheet('mid');
    $('#addr').focus();
  });
  $('#undo').addEventListener('click', () => { const f = undoFn; $('#toast').hidden = true; undoFn = null; if (f) f(); });
  $('#modal').addEventListener('click', e => { if (e.target === $('#modal')) closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
  new ResizeObserver(resize).observe(cv);
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const recolor = () => { readColors(); requestDraw(); };
  if (mq.addEventListener) mq.addEventListener('change', recolor);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { textW.clear(); requestDraw(); layoutSheet(); });
}

async function init() {
  readColors();
  bindUI();
  resize();
  setupDictation();
  let data;
  try {
    const r = await fetch('lleida.json');
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
  } catch (e) {
    $('#loadTxt').textContent = 'No se pudo cargar el callejero. Cierra y vuelve a abrir la página.';
    return;
  }
  M = new Core.Model(data);
  buildPaths();
  buildLabels();
  if (!restore()) loadExample();
  computeRoute();
  renderAll();
  layoutSheet();
  fitAll();
  $('#loading').hidden = true;
  autoGps();
}
init();
})();
