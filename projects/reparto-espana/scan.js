/* scan.js: leer las direcciones de las cartas con la cámara (Scanner).
   El OCR (Tesseract, código abierto) funciona dentro del propio móvil: las imágenes y las direcciones no
   salen del teléfono. La primera vez descarga el lector (unos 4 MB, carpeta ocr/) y queda guardado.
   Sólo se lee lo que hay dentro del recuadro (así no se cuela el remitente) y sólo con la carta quieta.
   Qué hacer con el texto leído lo decide la app: hooks.onText (ver app.js). */
(function (root) {
'use strict';
const $ = s => document.querySelector(s);
const abs = p => new URL(p, location.href).href;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const available = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

let stream = null, worker = null, workerP = null, workerGen = 0, inflight = null, hooks = null, session = 0, running = false;
let torchOn = false, count = 0, chipT = 0, prevSmall = null;
const work = document.createElement('canvas'), wctx = work.getContext('2d', { willReadFrequently: true });
const small = document.createElement('canvas'), sctx = small.getContext('2d', { willReadFrequently: true });

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('no carga ' + src));
    document.head.appendChild(s);
  });
}

// ---------------------------------------------------------------- lector (OCR)
function getWorker(progress) {
  if (worker) return Promise.resolve(worker);
  if (!workerP) {
    const gen = ++workerGen;
    workerP = (async () => {
      if (!root.Tesseract) await loadScript('ocr/tesseract.min.js');
      const w = await root.Tesseract.createWorker('spa', 1, {
        workerPath: abs('ocr/worker.min.js'), corePath: abs('ocr/core'), langPath: abs('ocr/lang'),
        gzip: true, workerBlobURL: false, logger: m => { if (progress) progress(m); },
      });
      await w.setParameters({ tessedit_pageseg_mode: '6' });       // un bloque de texto: la dirección
      if (gen !== workerGen) { w.terminate().catch(() => {}); throw new Error('cancelado'); }   // se cerró mientras tanto
      worker = w;
      return w;
    })().catch(e => { if (gen === workerGen) workerP = null; throw e; });
  }
  return workerP;
}
// Libera el lector (memoria). Si está leyendo, espera a que acabe: cortarlo a medias deja errores sueltos.
function dropWorker() {
  workerGen++;
  const w = worker, job = inflight;
  worker = null; workerP = null;
  if (w) Promise.resolve(job).catch(() => {}).then(() => w.terminate()).catch(() => {});
}

// ---------------------------------------------------------------- cámara
async function startCamera() {
  const video = $('#scanVideo');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play().catch(() => {});
  const track = stream.getVideoTracks()[0];
  const caps = track && track.getCapabilities ? track.getCapabilities() : {};
  if (caps.focusMode && caps.focusMode.indexOf('continuous') >= 0) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  }
  $('#scanTorch').hidden = !caps.torch;
}
function stopCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  const video = $('#scanVideo');
  video.srcObject = null;
  torchOn = false;
  $('#scanTorch').classList.remove('on');
}
function toggleTorch() {
  const track = stream && stream.getVideoTracks()[0];
  if (!track) return;
  torchOn = !torchOn;
  track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => { torchOn = false; });
  $('#scanTorch').classList.toggle('on', torchOn);
}

// Copia lo que hay dentro del recuadro (con un poco de margen), al tamaño que mejor lee el OCR.
// Devuelve cuánto se ha movido desde la vez anterior y cuánto «texto» parece haber.
function grab() {
  const video = $('#scanVideo'), guide = $('#scanGuide');
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const r = video.getBoundingClientRect(), g = guide.getBoundingClientRect();
  const sc = Math.max(r.width / vw, r.height / vh);                 // el vídeo llena la pantalla (cover)
  const ox = r.left + (r.width - vw * sc) / 2, oy = r.top + (r.height - vh * sc) / 2;
  let sx = (g.left - ox) / sc, sy = (g.top - oy) / sc, sw = g.width / sc, sh = g.height / sc;
  sx -= sw * 0.04; sy -= sh * 0.08; sw *= 1.08; sh *= 1.16;
  sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
  if (sw < 40 || sh < 20) return null;
  const k = Math.min(2, Math.max(1, 1100 / sw));
  work.width = Math.round(sw * k); work.height = Math.round(sh * k);
  wctx.drawImage(video, sx, sy, sw, sh, 0, 0, work.width, work.height);
  small.width = 96; small.height = Math.max(8, Math.round(96 * sh / sw));
  sctx.drawImage(work, 0, 0, small.width, small.height);
  const d = sctx.getImageData(0, 0, small.width, small.height).data, n = small.width * small.height;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
  let motion = 99, edges = 0;
  if (prevSmall && prevSmall.length === n) { motion = 0; for (let i = 0; i < n; i++) motion += Math.abs(gray[i] - prevSmall[i]); motion /= n; }
  for (let i = 0; i + 1 < n; i++) if ((i + 1) % small.width) edges += Math.abs(gray[i] - gray[i + 1]);
  prevSmall = gray;
  return { motion, edges: edges / n };
}
// Gris con el contraste estirado: el OCR distingue mejor la tinta del papel.
function enhance() {
  const img = wctx.getImageData(0, 0, work.width, work.height), d = img.data, n = d.length / 4;
  const hist = new Uint32Array(256), g = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const v = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8; g[i] = v; hist[v]++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
  const span = Math.max(40, hi - lo);
  for (let i = 0; i < n; i++) {
    let v = (g[i] - lo) * 255 / span;
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v;
  }
  wctx.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------- bucle de lectura
// Lee sólo con la carta quieta. Tras una lectura que no necesita más (añadida, ya vista, sin dirección),
// no vuelve a leer hasta que cambie la imagen o pase un rato: ahorra batería.
const REST = { added: 2500, seen: 2500, dup: 2500, hint: 800, none: 800 };
async function loop(my) {
  let still = 0, moved = true, last = null, lastT = 0;    // moved: ha cambiado la imagen (¿otra carta?)
  while (running && my === session) {
    const f = grab();
    if (f && hooks.onFrame) hooks.onFrame(f);
    if (!f || !worker) { await sleep(150); continue; }
    if (f.motion > 9) { still = 0; moved = true; status('Mantén la carta quieta…'); await sleep(120); continue; }
    if (f.edges < 1.5) { still = 0; moved = true; status('Pon la dirección dentro del recuadro'); await sleep(200); continue; }
    if (++still < 2) { await sleep(90); continue; }
    if (!moved && REST[last] && performance.now() - lastT < REST[last]) { await sleep(150); continue; }
    enhance();
    $('#scanGuide').classList.add('reading');
    let data = null;
    const job = inflight = worker.recognize(work);
    try { data = (await job).data; } catch (e) { data = null; }
    if (inflight === job) inflight = null;
    $('#scanGuide').classList.remove('reading');
    if (!running || my !== session) break;
    if (!data) { status('No he podido leer. Prueba otra vez.'); await sleep(400); continue; }
    const out = hooks.onText(data.text || '', data.confidence || 0, moved) || { kind: 'none' };
    moved = false; last = out.kind; lastT = performance.now();
    feedback(out);
    await sleep(out.kind === 'added' ? 1300 : 60);
  }
}

// ---------------------------------------------------------------- lo que ve ella
function status(t) { $('#scanStatus').textContent = t; }
function feedback(o) {
  const guide = $('#scanGuide');
  if (o.kind === 'added') {
    count++;
    $('#scanCount').textContent = count === 1 ? '1 leída' : count + ' leídas';
    guide.classList.remove('ok'); void guide.offsetWidth; guide.classList.add('ok');
    setTimeout(() => guide.classList.remove('ok'), 1400);
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    status(o.ambiguous ? '¡Leída! Luego te pregunto qué calle es.' : '¡Leída! Pasa a la siguiente carta.');
    chip('ok', o.label, 'Deshacer', () => { hooks.undo(o.stop); count = Math.max(0, count - 1);
      $('#scanCount').textContent = count === 1 ? '1 leída' : count + ' leídas'; chipHide(); status('Quitada. Pasa a la siguiente carta.'); });
  } else if (o.kind === 'dup') {
    status('Ya está en la lista. Si es otra carta para ahí, pulsa «+1 carta».');
    chip('dup', 'Ya estaba: ' + o.label, '+1 carta', () => { hooks.plusOne(o.stop); chipHide(); status('Anotada otra carta para esa dirección.');
      if (navigator.vibrate) navigator.vibrate(30); });
  } else if (o.kind === 'seen') status('Ya leída. Pasa a la siguiente carta.');
  else if (o.kind === 'maybe') status('¿' + o.label + '? Un momento…');
  else if (o.kind === 'hint') status(o.text ? 'No veo una calle de ' + (root.CITY_NAME || 'la ciudad') + ' en «' + o.text + '…»'
    : 'No la leo bien: acércala o busca más luz. Si está escrita a mano, díctala.');
  else status('Busca la dirección y ponla dentro del recuadro.');
}
function chip(kind, text, btn, fn) {
  const c = $('#scanChip');
  c.className = 'scan-chip ' + kind;
  $('#scanChipTxt').textContent = text;
  const b = $('#scanChipBtn');
  b.textContent = btn; b.onclick = fn;
  c.hidden = false;
  clearTimeout(chipT); chipT = setTimeout(chipHide, 6000);
}
function chipHide() { $('#scanChip').hidden = true; }
function loading(on, text, frac) {
  $('#scanLoad').hidden = !on;
  if (!on) return;
  $('#scanLoadTxt').textContent = text;
  $('#scanLoadBar').style.width = Math.round(100 * Math.max(0.03, Math.min(1, frac || 0))) + '%';
}

// ---------------------------------------------------------------- abrir y cerrar
async function open(h) {
  hooks = h; running = true; count = 0; prevSmall = null;
  const my = ++session;
  $('#scanner').hidden = false;
  $('#scanCount').textContent = '0 leídas';
  chipHide();
  status('Abriendo la cámara…');
  try { await startCamera(); } catch (e) {
    if (my !== session) return;
    const n = e && e.name;
    status(n === 'NotAllowedError' || n === 'SecurityError'
      ? 'La cámara no está permitida. Actívala para esta página en los ajustes de Chrome.'
      : 'No encuentro la cámara de este móvil.');
    return;
  }
  if (my !== session) { stopCamera(); return; }
  if (!worker) {
    const first = !localStorage.getItem('reparto-lector');
    loading(true, first ? 'Preparando el lector de cartas (sólo la primera vez, unos 4 MB)…' : 'Preparando el lector…', 0.05);
    getWorker(m => {
      if (my !== session || !m) return;
      if (m.status === 'loading tesseract core') loading(true, $('#scanLoadTxt').textContent, 0.05 + 0.45 * (m.progress || 0));
      else if (m.status === 'loading language traineddata') loading(true, $('#scanLoadTxt').textContent, 0.5 + 0.45 * (m.progress || 0));
      else if (m.status === 'initializing api') loading(true, $('#scanLoadTxt').textContent, 0.97);
    }).then(() => {
      if (my !== session) return;
      try { localStorage.setItem('reparto-lector', '1'); } catch (e) { /* sin almacenamiento */ }
      loading(false);
      status('Pon la dirección dentro del recuadro');
    }).catch(() => {
      if (my !== session) return;
      loading(false);
      status('No se pudo preparar el lector. Comprueba la conexión y vuelve a abrir la cámara.');
    });
  } else status('Pon la dirección dentro del recuadro');
  loop(my);
}
function close() {
  if (!running) return;
  running = false; session++;
  stopCamera();
  dropWorker();                                   // libera memoria; la próxima vez se carga de lo guardado
  loading(false); chipHide();
  $('#scanner').hidden = true;
  if (hooks && hooks.onClose) hooks.onClose(count);
}

function bind() {
  $('#scanClose').addEventListener('click', close);
  $('#scanDone').addEventListener('click', close);
  $('#scanTorch').addEventListener('click', toggleTorch);
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();

root.Scanner = { open, close, available, isOpen: () => running };
})(typeof window !== 'undefined' ? window : this);
