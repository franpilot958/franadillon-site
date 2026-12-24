/* core.js: callejero de una ciudad (Lleida, Santiago, Sevilla, Barcelona, Madrid...), búsqueda de direcciones (dichas, escritas o leídas de un sobre con la
   cámara), red peatonal y orden de reparto.
   No toca la página (sin DOM), así se puede probar con JavaScriptCore: ver tests/test_core.js.
   Datos: data/<ciudad>.json, generado por build_city.py desde OpenStreetMap (ODbL). */
(function (root) {
'use strict';

// ============================================================ texto
// Forma básica: minúsculas, sin acentos, l·l -> l, ñ -> ny (castellano ñ = catalán ny).
function basic(s) {
  return String(s).toLowerCase()
    .replace(/[’`´]/g, "'")
    .replace(/l·l|l\.l|ŀl/g, 'l')
    .replace(/ñ/g, 'ny')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function tokenize(s) { return basic(s).split(/[^a-z0-9]+/).filter(Boolean); }

// Clave fonética: tolera b/v, c/z/s, ll/l, ny/n, x/ch/tx, letras dobles, h muda...
function phon(t) {
  if (/^\d/.test(t)) return t;
  let s = t.replace(/tx/g, 'ch').replace(/ig$/, 'ch').replace(/x/g, 'ch').replace(/ch/g, 'X');
  s = s.replace(/gu(?=[ei])|g(?=[ei])/g, m => (m === 'gu' ? 'G' : 'j')).replace(/G/g, 'g');
  s = s.replace(/qu(?=[ei])/g, 'k').replace(/q/g, 'k').replace(/c(?=[ei])/g, 's').replace(/c/g, 'k');
  s = s.replace(/ny/g, 'n').replace(/z/g, 's').replace(/[vw]/g, 'b').replace(/y/g, 'i').replace(/h/g, '');
  s = s.replace(/(.)\1+/g, '$1').replace(/X/g, 'x');
  return s;
}

function lev(a, b) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (!la) return lb; if (!lb) return la;
  let prev = new Array(lb + 1), cur = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const t = prev; prev = cur; cur = t;
  }
  return prev[lb];
}

// Tipos de vía (catalán, castellano, abreviaturas) -> forma canónica.
const TYPES = {};
[
  ['carrer', 'carrer c cl calle call carre cal cll rua'],
  ['avinguda', 'avinguda avenida avda avd av avgda'],
  ['placa', 'placa plaza pl pza plz plca plza praza pr'],
  ['placeta', 'placeta plazuela plazoleta placita pracinya prazuela'],
  ['passeig', 'passeig paseo pg pso pseo'],
  ['passatge', 'passatge pasaje ptge psje passaje pje'],
  ['rambla', 'rambla rbla'],
  ['cami', 'cami camino cno caminyo'],
  ['carretera', 'carretera ctra crta estrada'],
  ['travessia', 'travessia travesia trav travesa'],
  ['travessera', 'travessera travesera'],
  ['ronda', 'ronda rda rolda'],
  ['baixada', 'baixada bajada'],
  ['pujada', 'pujada subida'],
  ['costa', 'costa cuesta costanilla'],
  ['rotonda', 'rotonda'],
  ['glorieta', 'glorieta gta'],
  ['passarela', 'passarela pasarela'],
  ['jardins', 'jardins jardines'],
  ['parc', 'parc parque'],
  ['partida', 'partida ptda'],
  ['poligon', 'poligon poligono'],
  ['grup', 'grup grupo'],
  ['blocs', 'blocs bloques bloque'],
  ['urbanitzacio', 'urbanitzacio urbanizacion urb'],
  ['acces', 'acces acceso'],
  ['pont', 'pont puente ponte'],
  ['ruela', 'ruela callejon callejuela carrero'],
  ['pista', 'pista'], ['lugar', 'lugar lg'], ['via', 'via'], ['corredoira', 'corredoira'],
  ['calzada', 'calzada'], ['tunel', 'tunel'], ['escalinata', 'escalinata'], ['riera', 'riera'],
  ['torrent', 'torrent'], ['moll', 'moll muelle'], ['bulevar', 'bulevar boulevard'], ['carrera', 'carrera'],
  ['senda', 'senda'], ['vereda', 'vereda'], ['canyada', 'canyada'], ['colonia', 'colonia'],
  ['barrio', 'barrio barri'], ['alameda', 'alameda'], ['canton', 'canton'],
].forEach(([canon, list]) => list.split(' ').forEach(w => { TYPES[w] = canon; }));
// Euskera: el tipo va detrás del nombre ("Ercilla kalea", "Sabino Arana etorbidea"); "kale" también delante
// ("Kale Nagusia"). Al decirlo en castellano ("calle Ercilla") se encuentra igual.
const EU_POST = {
  kalea: 'carrer', kale: 'carrer', etorbidea: 'avinguda', hiribidea: 'avinguda', enparantza: 'placa',
  plazatxoa: 'placeta', pasealekua: 'passeig', ibilbidea: 'passeig', pasabidea: 'passatge',
  igarobidea: 'passatge', errepidea: 'carretera', bidea: 'cami', zeharkalea: 'travessia', kalezuloa: 'ruela',
  aldapa: 'costa', biribilgunea: 'rotonda', zubia: 'pont', lorategiak: 'jardins', parkea: 'parc',
  zumarkalea: 'alameda', auzoa: 'barrio', auzunea: 'barrio', galtzada: 'calzada', eskailerak: 'escalinata',
  pasaia: 'passatge', ertzbidea: 'avinguda', moila: 'moll', kaia: 'moll', bidexka: 'senda', plaza: 'placa',
  estrata: 'carretera', kantoia: 'canton', etxaldea: 'lugar', bailara: 'barrio', zidorra: 'senda',
  zeharbidea: 'travessia', ibilbide: 'passeig',
};
TYPES.kale = 'carrer'; TYPES.kalea = 'carrer';
const postType = (t, last) => (EU_POST[t] && (t !== 'plaza' || LANG === 'eu') && last ? EU_POST[t] : '');
// Reconoce el tipo de vía aunque el dictado lo escriba mal ("abenida", "plassa").
const PTYPES = {};
Object.keys(TYPES).forEach(w => { if (w.length >= 4) PTYPES[phon(w)] = TYPES[w]; });
function typeOf(t) {
  if (TYPES[t]) return TYPES[t];
  if (t.length < 5 || /^\d/.test(t)) return '';
  const k = phon(t);
  if (PTYPES[k]) return PTYPES[k];
  for (const w in PTYPES) if (w.length >= 5 && lev(k, w) <= 1) return PTYPES[w];
  return '';
}
const TYPE_LABEL = {
  carrer: 'Carrer', avinguda: 'Avinguda', placa: 'Plaça', placeta: 'Placeta', passeig: 'Passeig',
  passatge: 'Passatge', rambla: 'Rambla', cami: 'Camí', carretera: 'Carretera', travessia: 'Travessia',
  travessera: 'Travessera', ronda: 'Ronda', baixada: 'Baixada', pujada: 'Pujada', costa: 'Costa',
  rotonda: 'Rotonda', glorieta: 'Glorieta', passarela: 'Passarel·la', jardins: 'Jardins', parc: 'Parc',
  partida: 'Partida', poligon: 'Polígon', grup: 'Grup', blocs: 'Blocs', urbanitzacio: 'Urbanització',
  acces: 'Accés', pont: 'Pont',
};

// Palabras que, dichas solas, son sólo el tipo de vía ("calle 25" no dice qué calle).
const ONLY_TYPE = new Set('calle carrer c cl avenida avinguda av avda plaza placa pl pza paseo passeig pasaje passatge camino cami rua praza kalea kale etorbidea'.split(' '));
const STOP = new Set('de del dels d la el les els l i y a al en na sa lo los las s n e'.split(' '));
// artículos gallegos: sólo en ciudades gallegas (en castellano "dos" es un número: "Dos de Mayo")
const STOP_GL = new Set('do da dos das o os as'.split(' '));
let LANG = '';
const isStop = x => STOP.has(x) || (LANG === 'gl' && STOP_GL.has(x)) || (LANG === 'eu' && x === 'eta');
const MONTHS = new Set('enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre'.split(' '));

// Palabras castellanas (y variantes) -> forma catalana de los nombres de Lleida.
const DICT = {};
// euskera -> la misma forma que el castellano ("Kale Nagusia" = "calle Mayor")
Object.assign(DICT, { nagusia: 'major', berria: 'nova', barria: 'nova', zaharra: 'vella' });   // calle Nueva, Vieja
(`mayor:major san:sant santo:sant sta:santa sto:sant jose:josep juan:joan jaime:jaume pedro:pere
francisco:francesc antonio:antoni miguel:miquel agustin:agusti enrique:enric pablo:pau paz:pau
lorenzo:llorenc luis:lluis jorge:jordi carlos:carles cristobal:cristofol martin:marti ignacio:ignasi
andres:andreu guillermo:guillem anselmo:anselm javier:xavier fernando:ferran domingo:domenec
jeronimo:jeroni alfredo:alfred emilio:emili felipe:felip isidro:isidre vicente:vicenc mateo:mateu
ricardo:ricard federico:frederic alfonso:alfons valentin:valenti narciso:narcis eduardo:eduard
arturo:artur eugenio:eugeni hilario:hilari prudencio:prudenci clemente:climent simeon:simeo
leandro:leandre baldomero:baldomer bonifacio:bonifaci pascual:pasqual melchor:melcior mario:marius
dolores:dolors carmen:carme merced:merce mercedes:merce lucia:llucia trinidad:trinitat
asuncion:assumpcio violante:violant ramon:ramon esteban:esteve tomas:tomas pio:pius pius:pius
gaspar:gaspar baltasar:baltasar joaquin:joaqui juana:joana josefa:josepa magin:magi jacinto:jacint
obispo:bisbe mosen:mossen padre:pare madre:mare hermanos:germans hermanas:germanes
arquitecto:arquitecte ingeniero:enginyer maestro:mestre presidente:president principe:princep
rey:rei reyes:reis conde:comte condes:comtes baron:baro almirante:almirall canonigo:canonge abad:abat
beato:beat medico:metge juglar:joglar labrador:llaurador embajador:ambaixador ferroviarios:ferroviaris
bomberos:bombers estudiantes:estudiants voluntariado:voluntariat templarios:templers
hospitalarios:hospitalers carmelitas:carmelites maristas:maristes trinitarios:trinitaris
agustinos:agustins frailes:frares monjas:monges descalzos:descalcos timbaleros:timbalers
caballeros:cavallers amigos:amics mujer:dona trabajadora:treballadora trabajo:treball
rio:riu virgen:verge sierra:serra castillo:castell valle:vall villa:vila fuente:font fuentes:fonts
monasterio:monestir viejo:vell vieja:vella nuevo:nou nueva:nova ciudad:ciutat cruz:creu cruces:creus
roble:roure parque:parc campo:camp campos:camps puente:pont molino:moli nuestra:nostra senora:senyora
jardin:jardi oro:or olivo:olivera universidad:universitat puerta:porta palacio:palau pilares:pilans
magnolias:magnolies ensenanza:ensenyanca escaleras:escales escalera:escala cochera:cotxera
catolico:catolic catolicos:catolics ruisenor:rossinyol deposito:diposit cristo:crist juego:joc
hierro:ferro redonda:rodona huerta:horta salud:salut union:unio progreso:progres comercio:comerc
pirineos:pirineus castano:castanyer acebo:grevol arco:arc paises:paisos catalanes:catalans
colegio:collegi cordoba:cordova derechos:drets humanos:humans detras:darrera balsa:bassa eje:eix
orfeon:orfeo leridano:lleidata matadero:escorxador sede:seu golondrinas:orenetes fondo:fons buen:bon
azucar:sucre francia:franca bajas:baixes neptuno:neptu corte:cort cerdana:cerdanya blancas:blanques
victimas:victimes terrorismo:terrorisme compania:companyia solidaridad:solidaritat
desamparados:desemparats huesca:osca libertad:llibertat peregrino:pelegri caldererias:caldereries
septiembre:setembre mayo:maig zaragoza:saragossa lerida:lleida cataluna:catalunya catalunya:catalunya
aragon:arago castilla:castella andalucia:andalusia asturias:asturies gerona:girona valencia:valencia
mallorca:mallorca baleares:balears ribagorza:ribagorca segria:segria noguera:noguera urgel:urgell
balaguer:balaguer tarrega:tarrega cervera:cervera mollerusa:mollerussa tremp:tremp sort:sort
pallars:pallars aran:aran garrigues:garrigues seo:seu segrian:segria gardeny:gardeny
iglesia:esglesia hospital:hospital estacion:estacio mercado:mercat teatro:teatre ayuntamiento:ajuntament
industria:industria escuela:escola escuelas:escoles cementerio:cementiri torres:torres torre:torre
canonigos:canonges general:general doctor:doctor doctora:doctora alcalde:alcalde cardenal:cardenal
pintor:pintor escultor:escultor periodista:periodista cronista:cronista poeta:poeta musico:music
pasaje:passatge calle:carrer avenida:avinguda plaza:placa paseo:passeig camino:cami
zamenhof:zamenhof zammenhoff:zamenhof montesori:montessori sicoris:sicoris lolin:lolin
once:11 onze:11 doce:12 dotze:12 quatre:4 cuatro:4 tres:3 dos:2 primero:1 primer:1 segundo:2 segon:2
xose:josep xoan:joan xurxo:jordi xesus:jesus lourenzo:llorenc domingos:domenec martinyo:marti
bieito:benet benito:benet cayetano:caetano pelayo:paio virxe:verge castelo:castell ponte:pont fonte:font
fontes:fonts novo:nou vello:vell maior:major nosa:nostra cidade:ciutat igrexa:esglesia rainya:reina
huertas:hortas hombre:home huerfanas:orfas praza:placa rua:carrer xeneral:general doutor:doctor
doutora:doctora maestra:mestra arxentina:argentina xardin:jardi muinyo:moli abajo:abaixo
estrada:carretera caminyo:cami azabacheria:acibecheria
ii:2 iii:3 iv:4 vi:6 vii:7 viii:8 ix:9 xi:11 xii:12 xiii:13 xxiii:23`).split(/\s+/).forEach(p => {
  const [k, v] = p.split(':'); if (k && v) DICT[k] = v;
});

// Palabras de cargo o tratamiento: pesan poco ("calle Fleming" = "Carrer del Doctor Fleming").
const TITLE = new Set(('sant santa doctor doctora bisbe mossen pare mare germans germanes arquitecte enginyer ' +
  'mestre alcalde general president princep rei reina reis comte comtes baro almirall canonge cardenal abat ' +
  'beat beata cronista periodista metge joglar veguer corregidor ambaixador pintor escultor poeta music ' +
  'senyora nostra mare verge capita coronel').split(' '));

// Números dichos con palabras (castellano) -> cifras.
const NUMW = {
  cero: 0, uno: 1, un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8,
  nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16,
  diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintiun: 21, veintiuna: 21,
  veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27,
  veintiocho: 28, veintinueve: 29,
};
const TENS = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 };
const HUND = {
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
  seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800,
  novecientos: 900, novecientas: 900,
};
function wordsToDigits(toks, articleDos, inName) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    // gallego: "Monte dos Postes" (dos = de los), no el número 2, si sigue una palabra del nombre
    const nx = toks[i + 1];
    if (articleDos && t === 'dos' && nx && /^[a-z]/.test(nx) && !(nx in NUMW) && !(nx in TENS) &&
        !FLOOR.has(nx) && !SEPARATOR.has(nx) && nx !== 'y') { out.push(t); continue; }
    const isNumW = w => w in NUMW || w in TENS || w in HUND;
    if (isNumW(t) && nx === 'de' && MONTHS.has(toks[i + 2])) { out.push(t); continue; }      // "Dos de Mayo"
    if (t === 'diez' && i > 0 && /^[a-z]/.test(toks[i - 1]) && (inName || (nx && (/^\d/.test(nx) || isNumW(nx))))) { out.push(t); continue; } // Gabriel Díez 12
    if (!(t in NUMW || t in TENS || t in HUND)) { out.push(t); continue; }
    if ((t === 'un' || t === 'una') && i < toks.length - 1) { out.push(t); continue; } // artículo
    let v = 0, j = i;
    if (toks[j] in HUND) { v += HUND[toks[j]]; j++; }
    if (toks[j] in TENS) {
      v += TENS[toks[j]]; j++;
      if (toks[j] === 'y' && toks[j + 1] in NUMW && NUMW[toks[j + 1]] < 10) { v += NUMW[toks[j + 1]]; j += 2; }
    } else if (toks[j] in NUMW) { v += NUMW[toks[j]]; j++; }
    if (j === i) { out.push(t); continue; }
    out.push(String(v)); i = j - 1;
  }
  return out;
}

const FLOOR = new Set(('piso planta puerta escalera esc bajo bajos entresuelo principal atico sobreatico ' +
  'izquierda derecha izq izda dcha der centro primero primera segundo segunda tercero tercera cuarto cuarta ' +
  'quinto quinta sexto sexta septimo septima octavo octava noveno novena decimo decima pis porta baixos ' +
  'entresol atic esquerra dreta letra local tienda bis o a').split(' '));
const MARKER = new Set(['numero', 'num', 'nro', 'nm']);
const SEPARATOR = new Set(['siguiente', 'despues', 'luego', 'otra', 'otro']);

// ============================================================ nombres de calle
function analyzeName(name) {
  // números con letras también en el nombre ("Calle Nevero Diecisiete" = "Nevero 17"), como en lo dicho
  let toks = wordsToDigits(tokenize(name), LANG === 'gl', true);
  let type = '';
  if (toks.length > 1 && TYPES[toks[0]]) { type = TYPES[toks[0]]; toks = toks.slice(1); }
  else if (toks.length > 1 && postType(toks[toks.length - 1], true)) {     // euskera: "Ercilla kalea"
    type = postType(toks[toks.length - 1], true); toks = toks.slice(0, -1);
  }
  return analyzeTokens(type, toks);
}
function analyzeTokens(type, toks) {
  let t = toks.filter(x => !isStop(x)).map(x => DICT[x] || x).filter(x => !isStop(x));
  if (!t.length) t = toks.slice();                 // "Carrer A", "Carrer B"
  if (!t.length && type) t = [type];
  const keys = t.map(phon);
  const w = t.map(x => (TITLE.has(x) ? 0.3 : 1));
  return { type, toks: t, keys, w, joined: keys.join('') };
}

function tokSim(a, b) {
  if (a === b) return 1;
  const an = /^\d/.test(a), bn = /^\d/.test(b);
  if (an || bn) return (an && bn && parseInt(a, 10) === parseInt(b, 10)) ? 0.9 : 0;
  const la = a.length, lb = b.length;
  if (Math.min(la, lb) <= 2) return 0;
  let sim = 1 - lev(a, b) / Math.max(la, lb);
  if (Math.min(la, lb) >= 4 && (a.startsWith(b) || b.startsWith(a))) sim = Math.max(sim, 0.88);
  return sim < 0.55 ? 0 : sim;
}

function scoreStreet(q, s) {
  const nq = q.keys.length, ns = s.keys.length;
  if (!nq || !ns) return 0;
  const bestS = new Array(ns).fill(0);
  let qs = 0, qw = 0;
  for (let i = 0; i < nq; i++) {
    let b = 0;
    for (let j = 0; j < ns; j++) {
      const v = tokSim(q.keys[i], s.keys[j]);
      if (v > b) b = v;
      if (v > bestS[j]) bestS[j] = v;
    }
    const w = TITLE.has(q.toks[i]) ? 0.4 : 1;
    qs += b * w; qw += w;
  }
  let ss = 0, sw = 0;
  for (let j = 0; j < ns; j++) { ss += bestS[j] * s.w[j]; sw += s.w[j]; }
  let score = 0.65 * qs / qw + 0.35 * ss / sw;
  const jl = Math.max(q.joined.length, s.joined.length);
  if (jl >= 5) score = Math.max(score, 1 - lev(q.joined, s.joined) / jl - 0.05);
  if (q.type && s.type) score += q.type === s.type ? 0.05 : -0.07;
  else if (!q.type && s.type === 'carrer') score += 0.02;
  return score;
}

// ============================================================ modelo
// extra (optional): official house numbers, data/<ciudad>-portales.json (CartoCiudad, build_portales.py):
// { names: [street name], addr: [[name_idx, "12A", x, y]] }. A name that is in data.names adds numbers to that
// OSM street; any other name becomes a street with numbers only (no ways), found by name like the rest.
function Model(data, extra) {
  this.data = data;
  this.extra = extra || null;
  const city = this.city = data.city || { id: 'lleida', name: 'Lleida', names: ['lleida', 'lerida'], cp: ['250', '251'] };
  LANG = city.lang || '';
  const words = city.names.map(w => basic(w).replace(/[^a-z0-9 ]/g, '').replace(/ /g, '\\s+')).join('|');
  this.cityEnd = new RegExp('\\b(' + words + '|espa[ñn]a|espanya|spain)\\s*[,.]?\\s*$', 'i');
  const xs = this.xs = new Float64Array(data.nodes.length / 2);
  const ys = this.ys = new Float64Array(data.nodes.length / 2);
  for (let i = 0; i < xs.length; i++) { xs[i] = data.nodes[2 * i]; ys[i] = data.nodes[2 * i + 1]; }
  this._buildStreets();
  this._buildGraph();
}

Model.prototype._buildStreets = function () {
  const data = this.data, byKey = new Map(), streets = [];
  const nameStreet = this.nameStreet = new Array(data.names.length);
  const slashAlias = [];        // "Calle Uría / Cai Uría": la calle es la primera, la otra se busca como alias
  data.names.forEach((name, i) => {
    const parts = name.split(/\s+\/\s+/);
    if (parts.length > 1) slashAlias.push([i, parts.slice(1).join(' / ')]);
    const a = analyzeName(parts[0]);
    if (!a.toks.length) return;
    const key = a.type + '|' + a.toks.join(' ');
    let g = byKey.get(key);
    if (!g) {
      g = Object.assign({ key, ways: [], addrs: [], nameCount: new Map() }, a);
      byKey.set(key, g); streets.push(g);
    }
    nameStreet[i] = g;
  });
  data.ways.forEach((w, wi) => {
    const g = w[1] >= 0 ? nameStreet[w[1]] : null;
    if (!g) return;
    g.ways.push(wi);
    const n = data.names[w[1]];
    g.nameCount.set(n, (g.nameCount.get(n) || 0) + 1);
  });
  data.addr.forEach(([ni, hn, x, y]) => {
    const g = nameStreet[ni];
    if (!g) return;
    const m = /^(\d+)([A-Z]?)$/.exec(hn);
    if (!m) return;
    g.addrs.push({ n: +m[1], s: m[2], x, y });
    const n = data.names[ni];
    if (!g.nameCount.has(n)) g.nameCount.set(n, 0);
  });
  this.nOfficial = 0;
  const ex = this.extra;
  let exStreets = [];
  if (ex && ex.addr && ex.names) {
    const byName = new Map();
    data.names.forEach((n, i) => { if (nameStreet[i] && !byName.has(n)) byName.set(n, nameStreet[i]); });
    const gs = ex.names.map(n => {
      if (byName.has(n)) return byName.get(n);
      const a = analyzeName(n);
      if (!a.toks.length) return null;
      let key = a.type + '|' + a.toks.join(' ');
      while (byKey.has(key)) key += '+';      // same name as another street far away: a separate street
      const g = Object.assign({ key, ways: [], addrs: [], nameCount: new Map([[n, 0]]), official: true }, a);
      byKey.set(key, g); streets.push(g);
      return g;
    });
    exStreets = gs;
    const have = new Set();
    streets.forEach(g => g.addrs.forEach(a => have.add(g.key + '|' + a.n + a.s)));
    ex.addr.forEach(([ni, hn, x, y]) => {
      const g = gs[ni], m = g && /^(\d+)([A-Z]?)$/.exec(hn);
      if (!m) return;
      const k = g.key + '|' + m[1] + m[2];
      if (have.has(k)) return;
      have.add(k);
      g.addrs.push({ n: +m[1], s: m[2], x, y });
      this.nOfficial++;
    });
  }
  // Calles sin tipo ("Prat de la Riba") se unen a la única calle con el mismo nombre y tipo.
  const byToks = new Map();
  streets.forEach(g => { if (g.type) { const k = g.toks.join(' '); (byToks.get(k) || byToks.set(k, []).get(k)).push(g); } });
  const keep = [];
  const LINEAR = new Set(['', 'carrer', 'avinguda', 'passeig', 'rambla', 'ronda']);
  streets.forEach(g => {
    if (!g.official && (!g.type || (!g.ways.length && LINEAR.has(g.type)))) {
      const c = (byToks.get(g.toks.join(' ')) || []).filter(h => h !== g && h.ways.length && LINEAR.has(h.type));
      if (c.length === 1) {
        c[0].addrs.push(...g.addrs); c[0].ways.push(...g.ways);
        data.names.forEach((n, i) => { if (nameStreet[i] === g) nameStreet[i] = c[0]; });
        return;
      }
    }
    keep.push(g);
  });
  keep.forEach((g, i) => {
    g.id = i;
    let best = null, bc = -1;
    g.nameCount.forEach((c, n) => {
      const pretty = n.charAt(0) === n.charAt(0).toUpperCase() ? 1 : 0;   // "carrer Mariola" pierde
      if (c * 2 + pretty > bc) { bc = c * 2 + pretty; best = n; }
    });
    g.name = best;
    g.label = shortLabel(best);
    delete g.nameCount;
  });
  this.streets = keep;
  // primeras palabras de los nombres ("Porta da Pena", "Quinta"): no se quitan como si fueran pisos
  this.firstToks = new Set(keep.map(g => g.toks[0]));
  this.byKey = new Map(keep.map(g => [g.key, g]));
  // otros nombres de la misma calle en OSM (name:es, name:gl, alt_name, old_name...)
  const aliasOf = [...(data.alias || []).concat(slashAlias).map(([ni, alts]) => [nameStreet[ni], alts]),
    ...((ex && ex.alias) || []).map(([ni, alts]) => [exStreets[ni], alts])];   // "Uretako Kalea" (CartoCiudad)
  aliasOf.forEach(([g, alts]) => {
    if (!g) return;
    alts.split(/\s+\/\s+/).forEach(alt => {         // "Calle Diputación / Diputazio kalea": dos nombres
      const a = analyzeName(alt);
      if (!a.toks.length || a.type + '|' + a.toks.join(' ') === g.key) return;
      if (g.alts && g.alts.some(b => b.type === a.type && b.joined === a.joined)) return;
      (g.alts || (g.alts = [])).push(a);
    });
  });
};

// Nombre corto para el mapa: "Avinguda de Blondel" -> "Av. Blondel".
const ABBR = { carrer: 'C.', calle: 'C.', rua: 'Rúa', avinguda: 'Av.', avenida: 'Av.', placa: 'Pl.', plaza: 'Pl.',
  praza: 'Pr.', passeig: 'Pg.', paseo: 'P.º', passatge: 'Ptge.', pasaje: 'Pje.', rambla: 'Rbla.',
  carretera: 'Ctra.', estrada: 'Estr.', travessia: 'Trav.', travesia: 'Trav.', travesa: 'Trav.', cami: 'Camí',
  camino: 'Cno.', glorieta: 'Gta.' };
function shortLabel(name) {
  const m = /^(\S+)\s+(.*)$/.exec(name);
  if (!m) return name;
  const t = basic(m[1]);
  if (!TYPES[t] || !ABBR[t]) return name;
  const rest = m[2].replace(/^(de les |de la |de los |de las |dels |del |de l'|de l’|d'|d’|do |da |dos |das |de )/i, '');
  return ABBR[t] + ' ' + rest;
}

Model.prototype._buildGraph = function () {
  const data = this.data, xs = this.xs, ys = this.ys, N = xs.length;
  const ea = [], eb = [], ew = [], eway = [];
  data.ways.forEach((w, wi) => {
    if (!w[2]) return;
    for (let k = 3; k < w.length - 1; k++) {
      const a = w[k], b = w[k + 1];
      if (a === b) continue;
      ea.push(a); eb.push(b); ew.push(Math.hypot(xs[a] - xs[b], ys[a] - ys[b])); eway.push(wi);
    }
  });
  const deg = new Int32Array(N + 1);
  for (let i = 0; i < ea.length; i++) { deg[ea[i] + 1]++; deg[eb[i] + 1]++; }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const off = deg, fill = off.slice(0, N);
  const to = new Int32Array(off[N]), wt = new Float64Array(off[N]);
  for (let i = 0; i < ea.length; i++) {
    to[fill[ea[i]]] = eb[i]; wt[fill[ea[i]]++] = ew[i];
    to[fill[eb[i]]] = ea[i]; wt[fill[eb[i]]++] = ew[i];
  }
  this.off = off; this.to = to; this.wt = wt;
  // componentes conexas: sólo se usan las grandes (evita patios o tramos sueltos)
  const comp = new Int32Array(N).fill(-1), size = [];
  for (let s = 0; s < N; s++) {
    if (comp[s] >= 0 || off[s] === off[s + 1]) continue;
    const id = size.length; let n = 0; const st = [s]; comp[s] = id;
    while (st.length) {
      const u = st.pop(); n++;
      for (let e = off[u]; e < off[u + 1]; e++) if (comp[to[e]] < 0) { comp[to[e]] = id; st.push(to[e]); }
    }
    size.push(n);
  }
  const good = size.map(n => n >= 150);
  // tramos para situar cada dirección sobre la red (rejilla de 50 m)
  const CELL = this.CELL = 50, grid = this.grid = new Map();
  const sa = [], sb = [], sw = [];
  for (let i = 0; i < ea.length; i++) {
    if (!good[comp[ea[i]]]) continue;
    const id = sa.length; sa.push(ea[i]); sb.push(eb[i]); sw.push(eway[i]);
    const x0 = Math.floor(Math.min(xs[ea[i]], xs[eb[i]]) / CELL), x1 = Math.floor(Math.max(xs[ea[i]], xs[eb[i]]) / CELL);
    const y0 = Math.floor(Math.min(ys[ea[i]], ys[eb[i]]) / CELL), y1 = Math.floor(Math.max(ys[ea[i]], ys[eb[i]]) / CELL);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const k = gx * 100000 + gy;
      (grid.get(k) || grid.set(k, []).get(k)).push(id);
    }
  }
  this.segA = sa; this.segB = sb; this.segWay = sw;
};

// ---------------------------------------------------------------- geometría
function projSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + t * dx, qy = ay + t * dy;
  return { t, x: qx, y: qy, d: Math.hypot(px - qx, py - qy) };
}

// Sitúa un punto sobre la red peatonal; prefiere un tramo de su propia calle si está cerca.
Model.prototype.snap = function (x, y, street) {
  const xs = this.xs, ys = this.ys, C = this.CELL;
  const cx = Math.floor(x / C), cy = Math.floor(y / C);
  let best = null, bestSame = null;
  const seen = new Set();
  for (let r = 0; r <= 14; r++) {
    for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
      if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
      const list = this.grid.get(gx * 100000 + gy);
      if (!list) continue;
      for (const s of list) {
        if (seen.has(s)) continue; seen.add(s);
        const a = this.segA[s], b = this.segB[s];
        const p = projSeg(x, y, xs[a], ys[a], xs[b], ys[b]);
        if (!best || p.d < best.d) best = Object.assign({ seg: s }, p);
        const w = this.data.ways[this.segWay[s]];
        if (street && w[1] >= 0 && this.nameStreet[w[1]] === street && (!bestSame || p.d < bestSame.d))
          bestSame = Object.assign({ seg: s }, p);
      }
    }
    if (best && (r + 1) * C > Math.max(best.d, 70) + C) break;
  }
  if (!best) return null;
  const p = bestSame && bestSame.d < 70 ? bestSame : best;
  const a = this.segA[p.seg], b = this.segB[p.seg];
  const len = Math.hypot(xs[a] - xs[b], ys[a] - ys[b]);
  return { seg: p.seg, a, b, t: p.t, x: p.x, y: p.y, off: p.d, da: p.t * len, db: (1 - p.t) * len, len };
};

// ---------------------------------------------------------------- búsqueda de calles
Model.prototype.searchStreets = function (q, num, limit) {
  const res = [];
  for (const s of this.streets) {
    let sc = scoreStreet(q, s);
    if (s.alts) for (const a of s.alts) { const v = scoreStreet(q, a); if (v > sc) sc = v; }
    if (sc < 0.4) continue;
    if (num != null && s.addrs.some(a => a.n === num)) sc += 0.03;   // el portal existe en esa calle
    if (!s.ways.length) sc -= 0.03;
    res.push({ street: s, score: sc });
  }
  res.sort((a, b) => b.score - a.score);
  // misma calle con nombres casi iguales: deja la mejor
  return res.slice(0, limit || 6);
};

// Divide un texto (una línea, o lo dictado) en direcciones sueltas.
// Abreviaturas con punto ("D. Armando Palacio Valdés", "Sta. María", "Avda. Madrid", "J. R. Jiménez"):
// el punto no separa dos direcciones.
const ABBR_DOT = new RegExp('(^|[\\s(,])(' + ('d dª dña dna sta sto sr sra srta dr dra avda avd av pza pl ctra ' +
  'cra gral fco hnos hno ntra nra mª cl urb bda pje psje ptge trav cno glta gta rda prof pdte mtro vda st')
  .split(' ').join('|') + '|[a-zà-ÿ])\\.\\s+(?=[a-zà-ÿ])', 'gi');
Model.prototype.splitText = function (text) {
  const out = [];
  String(text).replace(ABBR_DOT, '$1$2 ').split(/[\n;]+|\s\/\s|\.\s+(?=[A-Za-zÀ-ÿ])/).forEach(line => {
    let raw = line.replace(/\b(0[1-9]|[1-4]\d|5[0-2])\d{3}\b/g, ' ')   // código postal
      .replace(/\b[Pp][º°]\.?\s*/g, 'paseo ')
      .replace(/\s*\([^)]*\)\s*$/, ' ')                                  // "(A Coruña)"
      .replace(/\b(catalu[ñn]ya|galicia|andaluc[ií]a)\s*[,.]?\s*$/i, ' ');
    raw = basic(raw).replace(this.cityEnd, ' ')
      .replace(/\bs\s*\/\s*n\b/gi, ' ')
      .replace(/\bn\s*[º°o]\.?\s*(?=\d)/gi, ' ')
      .replace(/(\d)\s*[ºª°]/g, '$1 ');
    let toks = wordsToDigits(tokenize(raw), this.city.lang === 'gl').filter(t => !MARKER.has(t));
    // "n 25", "no 25"
    toks = toks.filter((t, i) => !((t === 'n' || t === 'no') && /^\d/.test(toks[i + 1] || '')));
    // separa varias direcciones: tras un número, un tipo de vía o una palabra separadora empieza otra
    let cur = [], seenNum = false;
    const flush = () => { if (cur.length) out.push(cur); cur = []; seenNum = false; };
    for (const t of toks) {
      if (SEPARATOR.has(t)) { flush(); continue; }
      if (seenNum && typeOf(t) && cur.length) flush();
      cur.push(t);
      if (/^\d/.test(t) && cur.length > 1) seenNum = true;
    }
    flush();
  });
  return out.map(toks => {
    // sobra delante: pisos dictados de la anterior, o un nombre de persona antes del tipo de vía
    while (toks.length && FLOOR.has(toks[0]) && !typeOf(toks[0]) && !this.firstToks.has(DICT[toks[0]] || toks[0])) toks = toks.slice(1);
    return toks;
  }).filter(t => t.length);
};

// Interpreta una dirección (tokens) y busca la calle. Devuelve un resultado listo para la lista.
Model.prototype.resolveTokens = function (toks) {
  const splits = [];
  for (let i = 1; i < toks.length; i++) if (/^\d/.test(toks[i])) splits.push(i);
  const cand = [];
  // Lecturas posibles de las palabras de la calle. Un nombre puede contener una palabra de tipo de vía
  // ("Alcalde Costa", "Rosa Parks", "Ronda de Sant Martí"), y delante puede ir el nombre de una persona.
  const readings = st => {
    const out = [];
    const add = (type, rest) => { const q = analyzeTokens(type, rest); if (q.toks.length) out.push(q); };
    add('', st);                                               // todo es nombre
    if (st.length > 1 && typeOf(st[0])) add(typeOf(st[0]), st.slice(1));
    const ti = st.findIndex((t, i) => i > 0 && TYPES[t]);      // "Juan Pérez calle Mayor"
    if (ti > 0 && ti < st.length - 1) add(TYPES[st[ti]], st.slice(ti + 1));
    return out;
  };
  const tryStreet = (streetToks, num, suf, rest) => {
    if (streetToks.length === 1 && ONLY_TYPE.has(streetToks[0])) return;   // sólo "calle": falta el nombre
    const best = new Map();
    let bestQ = null, bestTop = -1;
    readings(streetToks).forEach(q => {
      const found = this.searchStreets(q, num, 8);
      found.forEach(f => { const b = best.get(f.street); if (!b || f.score > b.score) best.set(f.street, f); });
      const top = found.length ? found[0].score : 0;
      if (top > bestTop) { bestTop = top; bestQ = q; }
    });
    if (!bestQ) return;
    const found = [...best.values()].sort((a, b) => b.score - a.score).slice(0, 6);
    cand.push({ q: bestQ, num, suf, rest, found, top: found.length ? found[0].score : 0, streetToks });
  };
  splits.forEach(i => {
    const m = /^(\d+)([a-z]?)$/.exec(toks[i]);
    let num = m ? +m[1] : parseInt(toks[i], 10), suf = m && m[2] ? m[2].toUpperCase() : '';
    let rest = toks.slice(i + 1);
    if (!suf && rest.length && (/^[a-h]$/.test(rest[0]) || rest[0] === 'bis')) {
      suf = rest[0] === 'bis' ? '' : rest[0].toUpperCase(); rest = rest.slice(1);
    }
    tryStreet(toks.slice(0, i), num, suf, rest);
  });
  if (!splits.length) tryStreet(toks, null, '', []);
  if (!cand.length) return [];
  cand.sort((a, b) => b.top - a.top);
  const c = cand[0];
  const out = [this._decide(c)];
  // ¿lo que sigue al número es otra dirección? ("calle mayor 25 y blondel 10")
  const rest = c.rest.filter(t => !FLOOR.has(t) && !isStop(t));
  if (rest.length >= 2 && rest.some(t => /^\d/.test(t)) && !/^\d/.test(rest[0])) {
    const r = c.rest.slice(c.rest.findIndex(t => t === rest[0]));
    out.push(...this.resolveTokens(r));
  }
  return out;
};

Model.prototype._decide = function (c) {
  const f = c.found;
  const said = c.streetToks.join(' ') + (c.num != null ? ' ' + c.num + (c.suf || '') : '');
  const base = { said, num: c.num, suf: c.suf, alts: f.slice(0, 6).map(x => x.street) };
  if (!f.length || f[0].score < 0.55) {
    return Object.assign(base, { status: 'notfound', score: f.length ? f[0].score : 0,
      choices: f.filter(x => x.score >= 0.45).slice(0, 4).map(x => x.street) });
  }
  const b = f[0].score, s2 = f.length > 1 ? f[1].score : 0;
  // Dos calles con el mismo nombre en sitios distintos (pedanías: "Calle Platón" en Murcia y en El Palmar).
  // Si el número sólo existe en una, es esa; si no, se pregunta.
  const s0 = f[0].street;
  const tw = f.filter(x => x.street !== s0 && x.street.type === s0.type && x.street.joined === s0.joined && b - x.score < 0.06);
  if (tw.length) {
    const group = [f[0], ...tw];
    const withNum = c.num == null ? [] : group.filter(x => x.street.addrs.some(a => a.n === c.num && (!c.suf || a.s === c.suf)));
    if (withNum.length === 1) return Object.assign(base, { status: 'ok', street: withNum[0].street, score: withNum[0].score });
    return Object.assign(base, { status: 'ambiguous', score: b, twins: true, choices: group.slice(0, 5).map(x => x.street) });
  }
  const clear = (b >= 0.9 && b - s2 >= 0.06) || (b >= 0.75 && b - s2 >= 0.15) || (b >= 0.97 && b - s2 >= 0.03) ||
    (b >= 0.8 && b - s2 >= 0.1) || (b >= 0.7 && s2 < 0.5);
  if (clear) return Object.assign(base, { status: 'ok', street: f[0].street, score: b });
  // Calles con el mismo nombre ("Carrer" y "Plaça de Sant Joan"): si el número sólo existe en una, es esa.
  if (c.num != null && b >= 0.85) {
    const close = f.filter(x => x.score >= b - 0.1);
    const withNum = close.filter(x => x.street.addrs.some(a => a.n === c.num));
    if (withNum.length === 1) return Object.assign(base, { status: 'ok', street: withNum[0].street, score: withNum[0].score });
  }
  return Object.assign(base, {
    status: 'ambiguous', score: b,
    choices: f.filter(x => x.score >= Math.max(0.5, b - 0.2)).slice(0, 5).map(x => x.street),
  });
};

Model.prototype.resolve = function (text) {
  const out = [];
  this.splitText(text).forEach(t => out.push(...this.resolveTokens(t)));
  return out;
};

// ---------------------------------------------------------------- texto leído de un sobre (OCR)
// Cifras y letras que el OCR confunde en las direcciones: "3l" -> "31", "2O" -> "20", "MAJ0R" -> "MAJOR".
const OCR_DIGIT = { l: '1', I: '1', i: '1', '|': '1', '!': '1', O: '0', o: '0', S: '5', s: '5', B: '8', Z: '2', z: '2' };
function fixOcrWord(w) {
  const nd = (w.match(/\d/g) || []).length;
  if (!nd) return w;
  const nl = w.length - nd;
  if (/^\d/.test(w) || nd >= nl) {                         // un número con letras coladas
    const m = /^(.*\d)([A-Ha-h])$/.exec(w);                  // "25B": la B puede ser "bis"
    const core = m ? m[1] : w, suf = m ? m[2] : '';
    const mapped = core.replace(/[lIi|!OoSsBZz]/g, c => OCR_DIGIT[c]);
    return /^\d{1,4}$/.test(mapped) ? mapped + suf : w;
  }
  if (nd === 1 && nl >= 3 && /[a-zà-ÿ]\d[a-zà-ÿ]/i.test(w))   // una cifra suelta dentro de una palabra
    return w.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's').replace(/8/g, 'b');
  return w;
}
function cleanOcr(text) {
  return String(text || '').split(/\r?\n/).map(line => line
    .replace(/[“”"«»_~*•<>\[\]{}=]/g, ' ')
    .replace(/\b[Pp][º°]\.?\s*/g, 'Paseo ')
    .replace(/[0-9A-Za-zÀ-ÿ|!]+/g, fixOcrWord)
    .replace(/([A-Za-zÀ-ÿ]{3,})(\d{1,3})\b/g, '$1 $2')      // "MAJOR31"
    .replace(/\s+/g, ' ').trim()).join('\n');
}
// Direcciones de la ciudad que aparecen en el texto de un sobre: se salta nombres, código postal, ciudad,
// referencias... Devuelve [{ r, line, score }] de mejor a peor (r: resultado de resolve, con número).
Model.prototype.readEnvelope = function (text) {
  const lines = cleanOcr(text).split('\n').filter(l => /[A-Za-zÀ-ÿ]{2}/.test(l));
  const found = new Map();
  const consider = (t, li) => {
    if (!/\d/.test(t)) return;                               // sin número no sirve para repartir
    this.resolve(t).forEach(r => {
      if (r.status === 'notfound' || r.num == null || r.num < 1 || r.num > 999) return;
      const key = (r.street ? r.street.key : r.choices.map(c => c.key).join('/')) + '#' + r.num + (r.suf || '');
      const prev = found.get(key);
      if (!prev || r.score > prev.score || (r.score === prev.score && t.length < prev.line.length))   // a igualdad, sin el nombre
        found.set(key, { r, line: t, li, score: r.score });
    });
  };
  lines.forEach((l, i) => {
    consider(l, i);
    if (i + 1 < lines.length && !/\d/.test(l) && /\d/.test(lines[i + 1])) consider(l + ' ' + lines[i + 1], i);
  });
  return [...found.values()].sort((a, b) => b.score - a.score || a.li - b.li);
};

// "Avinguda de Blondel" -> { type: 'Avinguda', main: 'Blondel' }: el nombre propio, para leerlo de un vistazo.
function nameParts(name) {
  const m = /^(\S+)\s+(.+)$/.exec(name || '');
  const e = /^(.+)\s+(\S+)$/.exec(name || '');
  if ((!m || !TYPES[basic(m[1])]) && e && postType(basic(e[2]), true)) return { type: e[2], main: e[1] };   // "Ercilla kalea"
  if (!m || !TYPES[basic(m[1])]) return { type: '', main: name || '' };
  const main = m[2].replace(/^(de les |de la |de los |de las |dels |del |de l'|de l’|d'|d’|do |da |dos |das |de )/i, '');
  return { type: m[1], main: main || m[2] };
}

// ---------------------------------------------------------------- situar el portal
Model.prototype._snapToStreet = function (street, x, y) {
  let best = null;
  const xs = this.xs, ys = this.ys;
  for (const wi of street.ways) {
    const w = this.data.ways[wi];
    for (let k = 3; k < w.length - 1; k++) {
      const p = projSeg(x, y, xs[w[k]], ys[w[k]], xs[w[k + 1]], ys[w[k + 1]]);
      if (!best || p.d < best.d) best = p;
    }
  }
  return best;
};

// approx: 0 portal exacto, 1 entre dos portales conocidos, 2 cerca del portal conocido más próximo,
//         3 sin número o calle sin portales en el mapa (mitad de la calle)
Model.prototype.locate = function (street, num, suf) {
  const A = street.addrs;
  if (num != null && A.length) {
    const ex = A.find(a => a.n === num && a.s === (suf || '')) || A.find(a => a.n === num);
    if (ex) return { x: ex.x, y: ex.y, approx: 0 };
    const same = A.filter(a => a.n % 2 === num % 2 && !a.s);
    const pool = same.length ? same : A;
    let lo = null, hi = null;
    for (const a of pool) {
      if (a.n < num && (!lo || a.n > lo.n)) lo = a;
      if (a.n > num && (!hi || a.n < hi.n)) hi = a;
    }
    if (lo && hi && Math.hypot(lo.x - hi.x, lo.y - hi.y) < 700) {
      const f = (num - lo.n) / (hi.n - lo.n);
      return { x: lo.x + f * (hi.x - lo.x), y: lo.y + f * (hi.y - lo.y), approx: 1 };
    }
    // fuera del tramo conocido: prolonga a lo largo de la calle desde los dos últimos portales
    const end = lo || hi;
    const others = pool.filter(a => a !== end).sort((a, b) => Math.abs(a.n - end.n) - Math.abs(b.n - end.n));
    if (others.length && street.ways.length) {
      const o = others[0];
      const d = Math.hypot(end.x - o.x, end.y - o.y), dn = Math.abs(end.n - o.n);
      if (d > 1 && dn > 0) {
        const along = Math.min(Math.abs(num - end.n) * d / dn, 250);
        const ux = (end.x - o.x) / d, uy = (end.y - o.y) / d;
        const p = this._snapToStreet(street, end.x + ux * along, end.y + uy * along);
        if (p) return { x: p.x, y: p.y, approx: 2 };
      }
    }
    return { x: end.x, y: end.y, approx: 2 };
  }
  // sin número: punto de la calle más cercano a su centro
  let sx = 0, sy = 0, n = 0;
  const xs = this.xs, ys = this.ys;
  for (const wi of street.ways) { const w = this.data.ways[wi]; for (let k = 3; k < w.length; k++) { sx += xs[w[k]]; sy += ys[w[k]]; n++; } }
  if (!n) { for (const a of A) { sx += a.x; sy += a.y; n++; } return n ? { x: sx / n, y: sy / n, approx: 3 } : null; }
  const p = this._snapToStreet(street, sx / n, sy / n);
  return { x: p.x, y: p.y, approx: 3 };
};

// ---------------------------------------------------------------- caminos más cortos
function Heap(cap) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
Heap.prototype.push = function (key, val) {
  if (this.n === this.k.length) {
    const k = new Float64Array(this.n * 2), v = new Int32Array(this.n * 2);
    k.set(this.k); v.set(this.v); this.k = k; this.v = v;
  }
  let i = this.n++;
  const K = this.k, V = this.v;
  while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
  K[i] = key; V[i] = val;
};
Heap.prototype.pop = function () {
  const K = this.k, V = this.v, top = V[0], topk = K[0];
  const key = K[--this.n], val = V[this.n];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= this.n) break;
    if (c + 1 < this.n && K[c + 1] < K[c]) c++;
    if (K[c] >= key) break;
    K[i] = K[c]; V[i] = V[c]; i = c;
  }
  K[i] = key; V[i] = val;
  this.lastKey = topk;
  return top;
};

// Dijkstra desde un punto situado en un tramo; si se da `target`, para al llegar a él.
Model.prototype.dijkstra = function (src, target) {
  const N = this.xs.length, off = this.off, to = this.to, wt = this.wt;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N), h = new Heap(1024);
  dist[src.a] = src.off + src.da; h.push(dist[src.a], src.a);
  if (src.off + src.db < dist[src.b]) { dist[src.b] = src.off + src.db; h.push(dist[src.b], src.b); }
  let left = target ? 2 : -1;
  while (h.n) {
    const u = h.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (target && (u === target.a || u === target.b) && --left === 0) break;
    if (target && h.lastKey > this._bestTo(dist, target)) break;
    const du = dist[u];
    for (let e = off[u]; e < off[u + 1]; e++) {
      const v = to[e], nd = du + wt[e];
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; h.push(nd, v); }
    }
  }
  return { dist, prev };
};
Model.prototype._bestTo = function (dist, t) { return Math.min(dist[t.a] + t.da, dist[t.b] + t.db); };

// Distancias a pie desde `src` hasta cada uno de `targets` (puntos situados). Como dijkstra + walkDist,
// pero para en cuanto todas son definitivas: con las paradas de un barrio no recorre toda la ciudad.
Model.prototype.distancesFrom = function (src, targets) {
  const N = this.xs.length, off = this.off, to = this.to, wt = this.wt;
  const dist = new Float64Array(N).fill(Infinity), done = new Uint8Array(N), h = new Heap(1024);
  dist[src.a] = src.off + src.da; h.push(dist[src.a], src.a);
  if (src.off + src.db < dist[src.b]) { dist[src.b] = src.off + src.db; h.push(dist[src.b], src.b); }
  const far = () => { let m = 0; for (const t of targets) { const b = this._bestTo(dist, t); if (b > m) m = b; } return m; };
  let pops = 0;
  while (h.n) {
    const u = h.pop();
    if (done[u]) continue;
    done[u] = 1;
    if ((++pops & 127) === 0 && h.lastKey > far()) break;     // todo lo que falta está más lejos
    const du = dist[u];
    for (let e = off[u]; e < off[u + 1]; e++) {
      const v = to[e], nd = du + wt[e];
      if (nd < dist[v]) { dist[v] = nd; h.push(nd, v); }
    }
  }
  const dj = { dist };
  return targets.map(t => this.walkDist(dj, src, t));
};

// Distancia a pie (m) entre dos puntos situados; usa un Dijkstra ya calculado desde `u`.
Model.prototype.walkDist = function (dj, u, v) {
  let d = this._bestTo(dj.dist, v) + v.off;
  if (u.seg === v.seg) d = Math.min(d, u.off + Math.abs(u.t - v.t) * u.len + v.off);
  if (!isFinite(d)) d = 1.4 * Math.hypot(u.x - v.x, u.y - v.y) + 50;   // red no conectada
  return d;
};

// Camino para dibujar entre dos puntos situados: lista plana [x, y, x, y, ...].
Model.prototype.legPath = function (u, v) {
  if (u.seg === v.seg) return [u.x, u.y, v.x, v.y];
  const dj = this.dijkstra(u, v);
  const da = dj.dist[v.a] + v.da, db = dj.dist[v.b] + v.db;
  if (!isFinite(Math.min(da, db))) return [u.x, u.y, v.x, v.y];
  let n = da <= db ? v.a : v.b;
  const chain = [];
  while (n >= 0) { chain.push(n); n = dj.prev[n]; }
  chain.reverse();
  const pts = [u.x, u.y];
  for (const k of chain) pts.push(this.xs[k], this.ys[k]);
  pts.push(v.x, v.y);
  return pts;
};

// ---------------------------------------------------------------- orden de visita
// Camino abierto más corto que pasa por todos (heurística: vecino más próximo + 2-opt + or-opt).
// D: matriz n*n de distancias; fixed: índice del punto de salida obligatorio o -1 (salida libre).
function solveOrder(n, D, fixed) {
  if (n <= 1) return n ? [0] : [];
  if (n === 2) return fixed === 1 ? [1, 0] : [0, 1];
  const cost = p => { let c = 0; for (let i = 0; i + 1 < p.length; i++) c += D[p[i] * n + p[i + 1]]; return c; };
  let starts;
  if (fixed >= 0) starts = [fixed];
  else if (n <= 40) starts = [...Array(n).keys()];
  else {
    // los puntos más alejados del resto son buenos extremos
    const ecc = [...Array(n).keys()].map(i => { let s = 0; for (let j = 0; j < n; j++) s += D[i * n + j]; return [s, i]; });
    ecc.sort((a, b) => b[0] - a[0]);
    starts = ecc.slice(0, 16).map(e => e[1]);
    for (let k = 0; k < 8; k++) starts.push(Math.floor(k * n / 8));
  }
  let best = null, bestC = Infinity;
  for (const s of starts) {
    const p = nearestNeighbour(n, D, s);
    improve(p, n, D, fixed >= 0);
    const c = cost(p);
    if (c < bestC - 1e-9) { bestC = c; best = p; }
  }
  return best;
}
function nearestNeighbour(n, D, s) {
  const used = new Uint8Array(n), p = [s]; used[s] = 1;
  for (let k = 1; k < n; k++) {
    const u = p[p.length - 1]; let bj = -1, bd = Infinity;
    for (let j = 0; j < n; j++) if (!used[j] && D[u * n + j] < bd) { bd = D[u * n + j]; bj = j; }
    used[bj] = 1; p.push(bj);
  }
  return p;
}
function improve(p, n, D, fixedStart) {
  const d = (a, b) => D[a * n + b];
  const first = fixedStart ? 1 : 0;
  let improved = true, guard = 0;
  while (improved && guard++ < 200) {
    improved = false;
    // 2-opt en camino abierto (los extremos pueden moverse)
    for (let i = first; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        let delta = 0;
        if (i > 0) delta += d(p[i - 1], p[j]) - d(p[i - 1], p[i]);
        if (j < n - 1) delta += d(p[i], p[j + 1]) - d(p[j], p[j + 1]);
        if (delta < -1e-6) { reverse(p, i, j); improved = true; }
      }
    }
    // or-opt: mover tramos de 1 a 3 paradas a otro sitio (también dados la vuelta)
    for (let L = 1; L <= 3; L++) {
      for (let i = first; i + L <= n; i++) {
        const seg = p.slice(i, i + L);
        const before = i > 0 ? p[i - 1] : -1, after = i + L < n ? p[i + L] : -1;
        let removeGain = 0;
        if (before >= 0) removeGain += d(before, seg[0]);
        if (after >= 0) removeGain += d(seg[L - 1], after);
        if (before >= 0 && after >= 0) removeGain -= d(before, after);
        const rest = p.slice(0, i).concat(p.slice(i + L));
        let bestDelta = -1e-6, bestPos = -1, bestRev = false;
        for (let k = (fixedStart ? 1 : 0); k <= rest.length; k++) {
          if (k === i) continue;
          const a = k > 0 ? rest[k - 1] : -1, b = k < rest.length ? rest[k] : -1;
          for (const rev of [false, true]) {
            const s0 = rev ? seg[L - 1] : seg[0], s1 = rev ? seg[0] : seg[L - 1];
            let add = 0;
            if (a >= 0) add += d(a, s0);
            if (b >= 0) add += d(s1, b);
            if (a >= 0 && b >= 0) add -= d(a, b);
            const delta = add - removeGain;
            if (delta < bestDelta) { bestDelta = delta; bestPos = k; bestRev = rev; }
          }
        }
        if (bestPos >= 0) {
          const ins = bestRev ? seg.slice().reverse() : seg;
          const np = rest.slice(0, bestPos).concat(ins, rest.slice(bestPos));
          for (let k = 0; k < n; k++) p[k] = np[k];
          improved = true;
        }
      }
    }
  }
}
function reverse(p, i, j) { while (i < j) { const t = p[i]; p[i] = p[j]; p[j] = t; i++; j--; } }

root.Core = { Model, solveOrder, basic, tokenize, phon, lev, analyzeName, scoreStreet, wordsToDigits, shortLabel, TYPE_LABEL,
  cleanOcr, nameParts };
})(typeof window !== 'undefined' ? window : this);
