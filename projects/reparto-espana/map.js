/* map.js: mapa de la ciudad en un canvas (MapView).
   Rápido en el móvil: el fondo (calles, parques, río, nombres) se pinta una vez en una imagen aparte, sólo
   con los trozos de ciudad que se ven. Al arrastrar o ampliar con los dedos sólo se mueve esa imagen; al
   soltar se vuelve a pintar nítida. Encima, en cada fotograma: recorrido, chinchetas y posición GPS.
   La app le da los datos con `hooks` (ver app.js). */
(function (root) {
'use strict';
const TILE = 600;                                   // m: trozos del mapa (sólo se pintan los visibles)
const WM = [16, 14, 12, 9, 8, 5, 2.5, 3];           // ancho real aproximado (m) por tipo de vía
const MINPX = [2.6, 2.4, 2.1, 1.6, 1.6, 0.9, 0.8, 0.8];
const SMIN = 0.03, SMAX = 6;
const MARGIN = 0.25;                                // el fondo se pinta un 25 % más allá de cada borde
const reduceMotion = () => root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;

function MapView(canvas, model, hooks) {
  this.cv = canvas; this.ctx = canvas.getContext('2d');
  this.M = model; this.h = hooks;
  this.W = 0; this.H = 0; this.DPR = 1;
  this.v = { cx: 0, cy: 0, s: 0.35 };
  this.base = null; this.baseV = null; this.baseDirty = true; this.baseT = 0;
  this.tiles = null; this.labels = null; this.textW = new Map();
  this.C = {}; this.font = hooks.font || 'sans-serif';
  this.ptrs = new Map(); this.tap = null; this.lastTap = null;
  this._queued = false; this._settleT = 0; this._anim = 0;
  this._bind();
}

// ---------------------------------------------------------------- datos del fondo, por trozos
MapView.prototype._build = function () {
  if (this.tiles) return;
  const d = this.M.data, xs = this.M.xs, ys = this.M.ys;
  const tiles = new Map();
  const tileAt = (x, y) => {
    const k = (Math.floor(x / TILE) + 500) * 1000 + Math.floor(y / TILE) + 500;
    let t = tiles.get(k);
    if (!t) { t = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, road: [], park: null, water: null, river: null, rail: null }; tiles.set(k, t); }
    return t;
  };
  const grow = (t, x0, y0, x1, y1) => {
    if (x0 < t.x0) t.x0 = x0; if (y0 < t.y0) t.y0 = y0; if (x1 > t.x1) t.x1 = x1; if (y1 > t.y1) t.y1 = y1;
  };
  d.ways.forEach(w => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 3; k < w.length; k++) {
      const x = xs[w[k]], y = ys[w[k]];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const t = tileAt((x0 + x1) / 2, (y0 + y1) / 2);
    grow(t, x0, y0, x1, y1);
    const p = t.road[w[0]] || (t.road[w[0]] = new Path2D());
    p.moveTo(xs[w[3]], -ys[w[3]]);
    for (let k = 4; k < w.length; k++) p.lineTo(xs[w[k]], -ys[w[k]]);
  });
  const shapes = (arr, layer, close) => arr.forEach(r => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < r.length; k += 2) {
      if (r[k] < x0) x0 = r[k]; if (r[k] > x1) x1 = r[k]; if (r[k + 1] < y0) y0 = r[k + 1]; if (r[k + 1] > y1) y1 = r[k + 1];
    }
    const t = tileAt((x0 + x1) / 2, (y0 + y1) / 2);
    grow(t, x0, y0, x1, y1);
    const p = t[layer] || (t[layer] = new Path2D());
    p.moveTo(r[0], -r[1]);
    for (let k = 2; k < r.length; k += 2) p.lineTo(r[k], -r[k + 1]);
    if (close) p.closePath();
  });
  shapes(d.park, 'park', true); shapes(d.water, 'water', true); shapes(d.river, 'river', false); shapes(d.rail, 'rail', false);
  this.tiles = [...tiles.values()];
  // nombres de calle: los tramos rectos más largos de cada calle, separados entre sí
  const labels = [];
  this.M.streets.forEach(g => {
    if (!g.ways.length) return;
    let cmin = 9;
    const segs = [];
    g.ways.forEach(wi => {
      const w = d.ways[wi];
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
  this.labels = labels;
};

// ---------------------------------------------------------------- tamaño, colores
MapView.prototype.resize = function () {
  const r = this.cv.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  const dpr = Math.min(root.devicePixelRatio || 1, 2.5);
  if (r.width === this.W && r.height === this.H && dpr === this.DPR) return true;
  this.W = r.width; this.H = r.height; this.DPR = dpr;
  this.cv.width = Math.round(this.W * dpr); this.cv.height = Math.round(this.H * dpr);
  this.baseDirty = true;
  this.requestDraw();
  return true;
};
MapView.prototype.setColors = function (C) { this.C = C; this.invalidate(); };
MapView.prototype.invalidate = function () { this.baseDirty = true; this.textW.clear(); this.requestDraw(); };

const toSX = (mv, x) => mv.W / 2 + (x - mv.v.cx) * mv.v.s;
const toSY = (mv, y) => mv.H / 2 - (y - mv.v.cy) * mv.v.s;

// ---------------------------------------------------------------- fondo
MapView.prototype._renderBase = function () {
  this._build();
  const W = this.W, H = this.H, bd = Math.min(this.DPR, 2), C = this.C;
  const vw = Math.round(W * (1 + 2 * MARGIN)), vh = Math.round(H * (1 + 2 * MARGIN));
  const b = this.base || (this.base = document.createElement('canvas'));
  const bw = Math.round(vw * bd), bh = Math.round(vh * bd);
  if (b.width !== bw || b.height !== bh) { b.width = bw; b.height = bh; }
  const g = b.getContext('2d');
  const { cx, cy, s } = this.v;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = C.land; g.fillRect(0, 0, bw, bh);
  const k = bd * s;
  g.setTransform(k, 0, 0, k, bd * (vw / 2 - cx * s), bd * (vh / 2 + cy * s));
  const x0 = cx - vw / 2 / s, x1 = cx + vw / 2 / s, y0 = cy - vh / 2 / s, y1 = cy + vh / 2 / s;
  const vis = this.tiles.filter(t => t.x1 >= x0 && t.x0 <= x1 && t.y1 >= y0 && t.y0 <= y1);
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.fillStyle = C.park; vis.forEach(t => { if (t.park) g.fill(t.park); });
  g.fillStyle = C.water; vis.forEach(t => { if (t.water) g.fill(t.water); });
  g.strokeStyle = C.water; g.lineWidth = Math.max(8, 2 / s); vis.forEach(t => { if (t.river) g.stroke(t.river); });
  g.strokeStyle = C.rail; g.lineWidth = 1.4 / s; g.setLineDash([7 / s, 5 / s]);
  vis.forEach(t => { if (t.rail) g.stroke(t.rail); });
  g.setLineDash([]);
  const px = c => Math.min(Math.max(WM[c] * s, MINPX[c]), 40);
  const strokeCls = c => vis.forEach(t => { if (t.road[c]) g.stroke(t.road[c]); });
  if (s >= 0.7) {                                   // caminos y senderos, sólo de cerca
    const dash = s > 1.2;
    g.strokeStyle = C.track; g.lineWidth = px(7) / s; g.setLineDash(dash ? [4 / s, 3 / s] : []); strokeCls(7);
    g.strokeStyle = C.foot; g.lineWidth = px(6) / s; g.setLineDash(dash ? [3 / s, 2.5 / s] : []); strokeCls(6);
    g.setLineDash([]);
  }
  // de lejos sólo las calles principales: en Madrid o Barcelona hay decenas de miles de tramos a la vista
  const order = s >= 0.45 ? [5, 3, 4, 2, 1, 0] : s >= 0.09 ? [3, 4, 2, 1, 0] : [2, 1, 0];
  for (const c of order) {
    g.strokeStyle = c <= 1 ? C.mainCasing : C.casing;
    g.lineWidth = (px(c) + (c <= 2 ? 1.6 : 1.1)) / s; strokeCls(c);
  }
  for (const c of order) {
    g.strokeStyle = c <= 1 ? C.main : c === 4 ? C.ped : C.road;
    g.lineWidth = px(c) / s; strokeCls(c);
  }
  g.setTransform(bd, 0, 0, bd, 0, 0);
  this._labels(g, vw, vh);
  this.baseV = { cx, cy, s, vw, vh, bd };
  this.baseDirty = false; this.baseT = performance.now();
};
MapView.prototype._labels = function (g, vw, vh) {
  const { cx, cy, s } = this.v;
  if (s < 0.16) return;
  const placed = [];
  let count = 0;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  for (const L of this.labels) {
    if (count > 130) break;
    if (s < 0.32 && L.cls > 1) continue;
    const x = vw / 2 + (L.x - cx) * s, y = vh / 2 - (L.y - cy) * s;
    if (x < -60 || y < -30 || x > vw + 60 || y > vh + 30) continue;
    const font = (L.cls <= 1 ? '600 ' : '500 ') + (s > 1.2 ? 13.5 : 12.5) + 'px ' + this.font;
    g.font = font;
    const key = font + L.text;
    let w = this.textW.get(key);
    if (w == null) { w = g.measureText(L.text).width; this.textW.set(key, w); }
    if (w + 10 > L.len * s) continue;
    let a = -L.ang;
    if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
    const hw = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * 16) / 2 + 3;
    const hh = (Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * 16) / 2 + 3;
    const box = [x - hw, y - hh, x + hw, y + hh];
    if (placed.some(q => q[0] < box[2] && box[0] < q[2] && q[1] < box[3] && box[1] < q[3])) continue;
    placed.push(box); count++;
    g.save();
    g.translate(x, y); g.rotate(a);
    g.strokeStyle = this.C.halo; g.lineWidth = 3.5; g.strokeText(L.text, 0, 0.5);
    g.fillStyle = this.C.label; g.fillText(L.text, 0, 0.5);
    g.restore();
  }
};
// ¿La imagen del fondo cubre toda la pantalla con la vista actual?
MapView.prototype._covered = function () {
  const B = this.baseV, v = this.v;
  if (!B) return false;
  const f = v.s / B.s;
  if (f < 0.5 || f > 1.6) return false;
  const tx = (B.cx - v.cx) * v.s - B.vw / 2 * f + this.W / 2, ty = (v.cy - B.cy) * v.s - B.vh / 2 * f + this.H / 2;
  return tx <= 0 && ty <= 0 && tx + B.vw * f >= this.W && ty + B.vh * f >= this.H;
};

// ---------------------------------------------------------------- dibujo de cada fotograma
MapView.prototype.requestDraw = function () {
  if (this._queued) return;
  this._queued = true;
  requestAnimationFrame(() => { this._queued = false; this.draw(); });
};
MapView.prototype.draw = function () {
  const ctx = this.ctx, W = this.W, H = this.H, DPR = this.DPR;
  if (!W || !this.h.visible()) return;
  const busy = this.ptrs.size > 0 || this._anim;
  // durante un gesto se reutiliza la imagen; si se queda corta (o lleva rato), se vuelve a pintar
  if (this.baseDirty || !this.baseV || (!busy && !this._same()) || (busy && !this._covered() && performance.now() - this.baseT > 280)) {
    this._renderBase();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = this.C.land; ctx.fillRect(0, 0, this.cv.width, this.cv.height);
  const B = this.baseV, v = this.v, f = v.s / B.s;
  const tx = (B.cx - v.cx) * v.s - B.vw / 2 * f + W / 2, ty = (v.cy - B.cy) * v.s - B.vh / 2 * f + H / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.setTransform(DPR * f / B.bd, 0, 0, DPR * f / B.bd, DPR * tx, DPR * ty);
  ctx.drawImage(this.base, 0, 0);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  this._route(); this._gps(); this._pins();
};
MapView.prototype._same = function () {
  const B = this.baseV, v = this.v;
  return B && Math.abs(B.s - v.s) < 1e-9 && Math.abs(B.cx - v.cx) < 1e-6 && Math.abs(B.cy - v.cy) < 1e-6;
};

MapView.prototype._route = function () {
  const seq = this.h.pending();
  if (seq.length < 2) return;
  const ctx = this.ctx, C = this.C;
  const ready = new Path2D(), wait = new Path2D(), pts = [];
  for (let k = 0; k + 1 < seq.length; k++) {
    const a = seq[k], b = seq[k + 1], p = this.h.leg(a, b);
    const q = [toSX(this, a.x), toSY(this, a.y)];
    if (p) for (let i = 0; i < p.length; i += 2) q.push(toSX(this, p[i]), toSY(this, p[i + 1]));
    q.push(toSX(this, b.x), toSY(this, b.y));
    const t = p ? ready : wait;
    t.moveTo(q[0], q[1]);
    for (let i = 2; i < q.length; i += 2) t.lineTo(q[i], q[i + 1]);
    if (p) pts.push(q);
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = C.halo; ctx.lineWidth = 9; ctx.stroke(ready);
  ctx.strokeStyle = C.route; ctx.lineWidth = 5.5; ctx.stroke(ready);
  ctx.setLineDash([4, 6]); ctx.lineWidth = 3; ctx.stroke(wait); ctx.setLineDash([]);
  ctx.strokeStyle = C.routeArrow; ctx.lineWidth = 1.8;           // flechas de sentido
  pts.forEach(q => {
    let acc = 40;
    for (let i = 0; i + 3 < q.length; i += 2) {
      const x0 = q[i], y0 = q[i + 1], dx = q[i + 2] - x0, dy = q[i + 3] - y0, L = Math.hypot(dx, dy);
      if (!L) continue;
      while (acc < L) {
        const ux = dx / L, uy = dy / L, x = x0 + ux * acc, y = y0 + uy * acc;
        if (x > -10 && y > -10 && x < this.W + 10 && y < this.H + 10) {
          ctx.beginPath();
          ctx.moveTo(x - ux * 3 - uy * 3, y - uy * 3 + ux * 3);
          ctx.lineTo(x + ux * 1.5, y + uy * 1.5);
          ctx.lineTo(x - ux * 3 + uy * 3, y - uy * 3 - ux * 3);
          ctx.stroke();
        }
        acc += 70;
      }
      acc -= L;
    }
  });
};

// Chincheta con el número de orden; la punta marca el portal.
function pinPath(ctx, x, y, R) {
  const cy = y - R - 7;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.bezierCurveTo(x - R * 0.3, y - 4, x - R, cy + R * 0.75, x - R, cy);
  ctx.arc(x, cy, R, Math.PI, 0);
  ctx.bezierCurveTo(x + R, cy + R * 0.75, x + R * 0.3, y - 4, x, y);
  ctx.closePath();
  return cy;
}
MapView.prototype._pins = function () {
  const ctx = this.ctx, C = this.C, seq = this.h.pending(), sel = this.h.selected();
  const one = (s, isNext) => {
    const x = toSX(this, s.x), y = toSY(this, s.y);
    if (x < -40 || y < -10 || x > this.W + 40 || y > this.H + 60) return;
    const R = isNext ? 16 : 12;
    const hy = y - R - 7;
    if (s.id === sel) {
      ctx.beginPath(); ctx.arc(x, hy, R + 9, 0, 2 * Math.PI);
      ctx.fillStyle = C.brand; ctx.globalAlpha = 0.22; ctx.fill(); ctx.globalAlpha = 1;
    }
    if (s.approx) {
      ctx.beginPath(); ctx.arc(x, hy, R + 4.5, 0, 2 * Math.PI);
      ctx.setLineDash([3, 3]); ctx.strokeStyle = C.warn; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = isNext ? 8 : 4; ctx.shadowOffsetY = 2;
    pinPath(ctx, x, y, R);
    ctx.fillStyle = isNext ? C.brand : C.surface; ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.lineWidth = isNext ? 2.5 : 2.2; ctx.strokeStyle = isNext ? C.surface : C.brand; ctx.stroke();
    const t = String(s.order);
    ctx.fillStyle = isNext ? C.brandInk : C.brand;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + (isNext ? 15 : t.length > 2 ? 9.5 : 11.5) + 'px ' + this.font;
    ctx.fillText(t, x, hy + 0.5);
  };
  for (let k = seq.length - 1; k >= 1; k--) one(seq[k], false);
  if (seq.length) one(seq[0], true);
};
MapView.prototype._gps = function () {
  const gps = this.h.gps();
  if (!gps) return;
  const ctx = this.ctx, C = this.C, leg = this.h.gpsLeg();
  if (leg) {
    ctx.beginPath(); ctx.moveTo(toSX(this, leg[0]), toSY(this, leg[1]));
    for (let k = 2; k < leg.length; k += 2) ctx.lineTo(toSX(this, leg[k]), toSY(this, leg[k + 1]));
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.setLineDash([1, 9]); ctx.strokeStyle = C.gps; ctx.lineWidth = 6; ctx.stroke(); ctx.setLineDash([]);
  }
  const x = toSX(this, gps.x), y = toSY(this, gps.y);
  if (x < -150 || y < -150 || x > this.W + 150 || y > this.H + 150) return;
  const r = Math.min(gps.acc * this.v.s, 150);
  if (r > 12) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = C.gps; ctx.globalAlpha = 0.14; ctx.fill(); ctx.globalAlpha = 1;
  }
  ctx.beginPath(); ctx.arc(x, y, 9, 0, 2 * Math.PI);
  ctx.fillStyle = C.gps; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = C.surface; ctx.stroke();
};
MapView.prototype.hit = function (x, y) {
  let best = null, bd = 24;
  this.h.pending().forEach((s, i) => {
    const R = i === 0 ? 16 : 12;
    const d = Math.min(Math.hypot(toSX(this, s.x) - x, toSY(this, s.y) - R - 7 - y), Math.hypot(toSX(this, s.x) - x, toSY(this, s.y) - y));
    if (d < bd) { bd = d; best = s; }
  });
  return best;
};

// ---------------------------------------------------------------- mover y ampliar
MapView.prototype._changed = function () {
  this.requestDraw();
  clearTimeout(this._settleT);
  this._settleT = setTimeout(() => { if (!this.ptrs.size && !this._anim) this.requestDraw(); }, 140);
};
MapView.prototype.zoomAt = function (px, py, f) {
  const v = this.v;
  const wx = v.cx + (px - this.W / 2) / v.s, wy = v.cy - (py - this.H / 2) / v.s;
  v.s = Math.min(SMAX, Math.max(SMIN, v.s * f));
  v.cx = wx - (px - this.W / 2) / v.s; v.cy = wy + (py - this.H / 2) / v.s;
  this._changed();
};
MapView.prototype.zoomBy = function (f) {
  const b = this.h.visibleBox();
  this.flyTo(this._zoomed(this.W / 2, (b.top + b.bottom) / 2, f), 220);
};
MapView.prototype._zoomed = function (px, py, f) {
  const v = this.v, s = Math.min(SMAX, Math.max(SMIN, v.s * f));
  const wx = v.cx + (px - this.W / 2) / v.s, wy = v.cy - (py - this.H / 2) / v.s;
  return { s, cx: wx - (px - this.W / 2) / s, cy: wy + (py - this.H / 2) / s };
};
// Vuelo suave hasta otra vista; si el destino queda lejos de lo pintado, salta directamente.
MapView.prototype.flyTo = function (t, ms) {
  cancelAnimationFrame(this._anim); this._anim = 0;
  const a = Object.assign({}, this.v);
  const far = Math.hypot(t.cx - a.cx, t.cy - a.cy) * Math.min(a.s, t.s) > 1.5 * Math.max(this.W, this.H) || t.s / a.s > 12 || a.s / t.s > 12;
  if (!ms || reduceMotion() || far || !this.baseV) { Object.assign(this.v, t); this._changed(); return; }
  const t0 = performance.now();
  const step = now => {
    const u = Math.min(1, (now - t0) / ms), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    this.v.s = Math.exp(Math.log(a.s) + (Math.log(t.s) - Math.log(a.s)) * e);
    this.v.cx = a.cx + (t.cx - a.cx) * e; this.v.cy = a.cy + (t.cy - a.cy) * e;
    this.draw();
    if (u < 1) this._anim = requestAnimationFrame(step);
    else { this._anim = 0; this._changed(); }
  };
  this._anim = requestAnimationFrame(step);
};
// Encuadra unos puntos en la parte del mapa que no tapan la tarjeta de arriba ni la lista de abajo.
MapView.prototype.fitTo = function (pts, ms) {
  if (!pts.length || !this.W) return;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  pts.forEach(p => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
  const { top, bottom } = this.h.visibleBox();
  const pad = 44;
  const s = Math.max(SMIN, Math.min((this.W - 2 * pad - 40) / Math.max(x1 - x0, 1), (bottom - top - 2 * pad - 30) / Math.max(y1 - y0, 1), 1.6));
  const cy = (y0 + y1) / 2 + 14 / s;                              // las chinchetas sobresalen por arriba
  this.flyTo({ s, cx: (x0 + x1) / 2, cy: cy - (this.H / 2 - (top + bottom) / 2) / s }, ms);
};
MapView.prototype.centerOn = function (p, ms) {
  const { top, bottom } = this.h.visibleBox();
  const s = Math.max(this.v.s, 1.1);
  this.flyTo({ s, cx: p.x, cy: p.y - (this.H / 2 - (top + bottom) / 2) / s }, ms);
};
MapView.prototype.showCity = function () { this.v = { cx: 0, cy: 0, s: Math.max(SMIN, (this.W || 400) / 2600) }; this._changed(); };

MapView.prototype._bind = function () {
  const cv = this.cv;
  cv.addEventListener('pointerdown', e => {
    cancelAnimationFrame(this._anim); this._anim = 0;
    cv.setPointerCapture(e.pointerId);
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.tap = this.ptrs.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now(), moved: false } : null;
  });
  cv.addEventListener('pointermove', e => {
    const prev = this.ptrs.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY }, v = this.v;
    if (this.ptrs.size === 1) {
      v.cx -= (cur.x - prev.x) / v.s; v.cy += (cur.y - prev.y) / v.s;
      if (this.tap && Math.hypot(cur.x - this.tap.x, cur.y - this.tap.y) > 8) this.tap.moved = true;
    } else if (this.ptrs.size === 2) {
      let other = null;
      this.ptrs.forEach((p, id) => { if (id !== e.pointerId) other = p; });
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
      const m0x = (prev.x + other.x) / 2, m0y = (prev.y + other.y) / 2, m1x = (cur.x + other.x) / 2, m1y = (cur.y + other.y) / 2;
      if (d0 > 0) this.zoomAt(m0x, m0y, d1 / d0);
      v.cx -= (m1x - m0x) / v.s; v.cy += (m1y - m0y) / v.s;
    }
    this.ptrs.set(e.pointerId, cur);
    this._changed();
  });
  const end = e => {
    if (!this.ptrs.has(e.pointerId)) return;
    this.ptrs.delete(e.pointerId);
    const tap = this.tap;
    if (tap && !tap.moved && Date.now() - tap.t < 450 && e.type === 'pointerup') {
      const now = Date.now();
      if (this.lastTap && now - this.lastTap.t < 320 && Math.hypot(this.lastTap.x - tap.x, this.lastTap.y - tap.y) < 30) {
        this.flyTo(this._zoomed(tap.x, tap.y, 2), 220); this.lastTap = null;
      } else {
        this.lastTap = { x: tap.x, y: tap.y, t: now };
        const s = this.hit(tap.x - cv.getBoundingClientRect().left, tap.y - cv.getBoundingClientRect().top);
        if (s && this.h.onTap) this.h.onTap(s);
      }
    }
    this.tap = null;
    this._changed();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('wheel', e => { e.preventDefault(); this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
};

root.MapView = MapView;
})(typeof window !== 'undefined' ? window : this);
