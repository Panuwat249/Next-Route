/* nav.js: turn-by-turn car navigation, Google-Maps style, in a tilted 3D MapLibre map.
   - route + turn list + lane data from OSRM (CONFIG.SNAP_HOSTS), Thai instructions and Thai voice
   - follows the phone's GPS (watchPosition), snaps to the route, re-routes when you leave it
   - bridges are read from the OpenFreeMap vector tiles and drawn as real 3D decks with pillars and railings;
     the route and the car ride on top of the deck, tunnels/underpasses are marked; "ขึ้นสะพาน / ลอดใต้สะพาน / ไม่ต้องขึ้นสะพาน" hints
   - "จำลองขับ" drives the route without GPS (to preview a trip, or on a computer) */
const NV = { map: null, ready: false, style: null, from: null, to: null, R: null, on: false, sim: false, simSpd: 1, paused: false, follow: true,
  watch: null, fix: null, s: 0, ts: 0, dispS: 0, pos: null, brg: 0, off: 0, rerouting: false, said: new Set(), muted: false, raf: 0, last: 0,
  bridges: new Map(), brKey: '', destMk: null, vecSrc: null, bannerStep: -1, lastIdle: 0 };
try { NV.muted = localStorage.getItem('nav-mute') === '1'; NV.sat = localStorage.getItem('nav-sat') === '1'; NV.tm = localStorage.getItem('nav-tm') || 'car'; NV.mode = localStorage.getItem('nav-night') || 'auto'; } catch (e) {}
if (!['car', 'moto', 'walk'].includes(NV.tm)) NV.tm = 'car'; if (!['auto', 'day', 'night'].includes(NV.mode)) NV.mode = 'auto';
const TM = { car: { verb: 'ขับรถ', word: 'รถยนต์' }, moto: { verb: 'ขี่มอเตอร์ไซค์', word: 'มอเตอร์ไซค์' }, walk: { verb: 'เดิน', word: 'เดิน' } };

/* ---------- small geometry kit (metres, local flat projection) ---------- */
const NR = 6371008.8, DEG = Math.PI / 180;
const nHav = (a, b) => { const dLa = (b[1] - a[1]) * DEG, dLo = (b[0] - a[0]) * DEG, s = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLo / 2) ** 2; return 2 * NR * Math.asin(Math.min(1, Math.sqrt(s))); };
const nBrg = (a, b) => { const y = Math.sin((b[0] - a[0]) * DEG) * Math.cos(b[1] * DEG), x = Math.cos(a[1] * DEG) * Math.sin(b[1] * DEG) - Math.sin(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.cos((b[0] - a[0]) * DEG); return (Math.atan2(y, x) / DEG + 360) % 360; };
const mPerLng = lat => NR * DEG * Math.cos(lat * DEG), mPerLat = NR * DEG;
const offLL = (p, dx, dy) => [p[0] + dx / mPerLng(p[1]), p[1] + dy / mPerLat]; // move p by dx m east, dy m north
const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };
const lerpAng = (a, b, t) => { const d = ((b - a) % 360 + 540) % 360 - 180; return (a + d * t + 360) % 360; };
function nProj(p, a, b) { // nearest point on segment a-b to p: {t, d}
  const kx = mPerLng(p[1]), ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * mPerLat, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * mPerLat;
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
  const x = ax + dx * t, y = ay + dy * t; return { t, d: Math.hypot(x, y) };
}
function segX(p1, p2, q1, q2) { // do segments cross? returns t along p1-p2 or -1
  const d = (p2[0] - p1[0]) * (q2[1] - q1[1]) - (p2[1] - p1[1]) * (q2[0] - q1[0]); if (!d) return -1;
  const t = ((q1[0] - p1[0]) * (q2[1] - q1[1]) - (q1[1] - p1[1]) * (q2[0] - q1[0])) / d, u = ((q1[0] - p1[0]) * (p2[1] - p1[1]) - (q1[1] - p1[1]) * (p2[0] - p1[0])) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
}
const fmtD = m => m >= 1000 ? (m >= 10000 ? Math.round(m / 1000) : (Math.round(m / 100) / 10).toFixed(1)) + ' กม.' : (m < 50 ? Math.max(0, Math.round(m / 5) * 5) : Math.round(m / 10) * 10) + ' ม.';
const fmtDParts = m => { const t = fmtD(m).split(' '); return `${t[0]}<small>${t[1]}</small>`; };
const fmtDur = sec => { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? m + ' นาที' : Math.floor(m / 60) + ' ชม. ' + (m % 60 ? (m % 60) + ' นาที' : ''); };
const nvClock = sec => { const d = new Date(Date.now() + sec * 1000 + 7 * 3600e3); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };

/* ---------- route along-distance helpers ---------- */
function rPoint(R, s) { // point + segment index at distance s along the route
  const c = R.cum, n = c.length; s = Math.max(0, Math.min(R.len, s));
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
  const a = R.co[lo], b = R.co[hi], L = c[hi] - c[lo], t = L ? (s - c[lo]) / L : 0;
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], i: lo };
}
function rSlice(R, s0, s1) { // coordinates of the route between two distances
  s0 = Math.max(0, s0); s1 = Math.min(R.len, s1); if (s1 <= s0) return [];
  const a = rPoint(R, s0), b = rPoint(R, s1), out = [a.p]; for (let i = a.i + 1; i <= b.i; i++) out.push(R.co[i]); out.push(b.p); return out;
}
function rSnap(R, p, sHint, back = 80, ahead = 1500) { // nearest route position to p (searched near sHint when given)
  let best = { d: 1e9, s: 0 }; const c = R.cum;
  let i0 = 0, i1 = R.co.length - 1;
  if (sHint != null) { i0 = rPoint(R, sHint - back).i; i1 = Math.min(R.co.length - 1, rPoint(R, sHint + ahead).i + 1); }
  for (let i = i0; i < i1; i++) { const r = nProj(p, R.co[i], R.co[i + 1]); if (r.d < best.d) best = { d: r.d, s: c[i] + (c[i + 1] - c[i]) * r.t }; }
  return best;
}
const rBrgAt = (R, s) => { const a = rPoint(R, s - 8).p, b = rPoint(R, s + 30).p; return nBrg(a, b); };

/* ---------- Thai instructions + arrow icons ---------- */
const MODA = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180, 'slight left': -45, left: -90, 'sharp left': -135, none: 0 };
const MODT = { straight: 'ตรงไป', 'slight right': 'เบี่ยงขวา', right: 'เลี้ยวขวา', 'sharp right': 'เลี้ยวขวาหักศอก', uturn: 'กลับรถ', 'slight left': 'เบี่ยงซ้าย', left: 'เลี้ยวซ้าย', 'sharp left': 'เลี้ยวซ้ายหักศอก' };
const sideOf = m => /left/.test(m || '') ? 'ซ้าย' : /right/.test(m || '') ? 'ขวา' : '';
function arrowSVG(ang, sz = 24, w = 2.6, extra = '') {
  if (ang === 'arrive') return `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" ${extra}><path d="M12 22s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z" fill="currentColor" fill-opacity=".2"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/></svg>`;
  if (ang === 'round') return `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}><circle cx="12" cy="11" r="4.5"/><path d="M12 22v-6.5M16 7.5l3.5-3.5M15 4h4.5v4.5"/></svg>`;
  let d;
  if (Math.abs(ang) >= 180) d = 'M8 22V10a4 4 0 0 1 8 0v8M12.5 14.5 16 18l3.5-3.5'; // U-turn (Thailand drives on the left: turn back to the right)
  else if (!ang) d = 'M12 22V3M6.5 8.5 12 3l5.5 5.5';
  else {
    const a = ang * DEG, ex = 12 + 8.5 * Math.sin(a), ey = 11 - 8.5 * Math.cos(a), h = (o) => { const b = a + Math.PI + o; return `${(ex + 5 * Math.sin(b)).toFixed(2)} ${(ey - 5 * Math.cos(b)).toFixed(2)}`; };
    d = `M12 22v-8.5Q12 11 ${(12 + 2.5 * Math.sin(a)).toFixed(2)} ${(11 - 2.5 * Math.cos(a)).toFixed(2)}L${ex.toFixed(2)} ${ey.toFixed(2)}M${h(-.7)}L${ex.toFixed(2)} ${ey.toFixed(2)}L${h(.7)}`;
  }
  return `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}><path d="${d}"/></svg>`;
}
const stepAng = st => st.type === 'arrive' ? 'arrive' : /roundabout|rotary/.test(st.type) ? 'round' : st.type === 'depart' ? 0 : (MODA[st.mod] ?? 0);
const roadOf = st => st.name ? st.name + (st.ref && !st.name.includes(st.ref) ? ` (${st.ref})` : '') : st.ref || '';
function instr(st) {
  const r = roadOf(st), sd = sideOf(st.mod), dst = st.dest ? st.dest.split(',')[0].trim() : '', mv = MODT[st.mod] || 'ตรงไป';
  switch (st.type) {
    case 'depart': return 'มุ่งหน้า' + (r ? 'ไปตาม ' + r : 'ออกเดินทาง');
    case 'arrive': return 'ถึงจุดหมาย' + (sd ? ` อยู่ทาง${sd}มือ` : '');
    case 'merge': return `รวมเข้า${r ? ' ' + r : 'ทางหลัก'}${sd ? ` (ชิด${sd})` : ''}`;
    case 'on ramp': return `ขึ้นทางลาด${sd ? 'ด้าน' + sd : ''}${dst ? ' ไป ' + dst : r ? ' เข้า ' + r : ''}`;
    case 'off ramp': return `ใช้ทางออก${sd ? 'ด้าน' + sd : ''}${dst ? ' ไป ' + dst : r ? ' เข้า ' + r : ''}`;
    case 'fork': return `ชิด${sd || 'ตรง'}ที่ทางแยก${dst ? ' ไป ' + dst : r ? ' ไป ' + r : ''}`;
    case 'end of road': return `สุดทาง ${mv}${r ? ' เข้า ' + r : ''}`;
    case 'roundabout': case 'rotary': case 'roundabout turn': return `เข้าวงเวียน ออกทางออกที่ ${st.exit || 1}${r ? ' เข้า ' + r : ''}`;
    case 'exit roundabout': case 'exit rotary': return 'ออกจากวงเวียน' + (r ? ' เข้า ' + r : '');
    case 'new name': return 'ตรงไปต่อ' + (r ? ' เข้า ' + r : '');
    case 'continue': return (st.mod === 'straight' || !st.mod ? 'ตรงไปต่อ' : mv) + (r ? ' ตาม ' + r : '');
    default: return mv + (r ? ' เข้า ' + r : '');
  }
}

/* ---------- routing ---------- */
async function nvFetchRoute(a, b) {
  // car: OSRM car profile · motorcycle: car roads minus motorways/expressways (closed to motorcycles in Thailand) · walk: OSRM foot profile
  const ll = `${a.lng.toFixed(6)},${a.lat.toFixed(6)};${b.lng.toFixed(6)},${b.lat.toFixed(6)}?overview=full&geometries=geojson&steps=true&alternatives=false`;
  const tries = NV.tm === 'walk' ? CONFIG.FOOT_HOSTS.map(h => [h, '/route/v1/foot/' + ll])
    : NV.tm === 'moto' ? CONFIG.SNAP_HOSTS.map(h => [h, '/route/v1/driving/' + ll + '&exclude=motorway']).concat(CONFIG.SNAP_HOSTS.map(h => [h, '/route/v1/driving/' + ll, 1]))
    : CONFIG.SNAP_HOSTS.map(h => [h, '/route/v1/driving/' + ll]);
  for (const [h, q, loose] of tries) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 15000);
    try { const r = await fetch(h + q, { signal: ac.signal }); if (!r.ok) continue; const j = await r.json(); if (j.code === 'Ok' && j.routes && j.routes[0]) { j.routes[0].loose = !!loose; return j.routes[0]; } }
    catch (e) {} finally { clearTimeout(t); }
  }
  return null;
}
function nvBuild(rt) { // OSRM route → our structure (distances along route for every turn, junction, tunnel)
  const co = rt.geometry.coordinates, cum = [0];
  for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + nHav(co[i - 1], co[i]));
  const R = { co, cum, len: cum[cum.length - 1], dur: rt.duration, tm: NV.tm, loose: rt.loose, steps: [], xs: [], tunnels: [], tolls: [], bridgeOn: [], tunOn: [], under: [], skip: [], scale: rt.distance ? cum[cum.length - 1] / rt.distance : 1 };
  let s = 0; const legs = rt.legs || [];
  legs.forEach(lg => (lg.steps || []).forEach(sp => {
    const m = sp.maneuver || {}, ints = sp.intersections || [];
    const step = { s: s * R.scale, len: sp.distance * R.scale, dur: sp.duration, type: m.type, mod: m.modifier, exit: m.exit, name: sp.name || '', ref: sp.ref || '', dest: sp.destinations || '', lanes: null, ints: [] };
    if (ints[0] && ints[0].lanes) step.lanes = ints[0].lanes;
    let hint = step.s;
    ints.forEach((x, k) => {
      const sn = k === 0 ? { s: step.s } : rSnap(R, x.location, hint, 30, sp.distance * R.scale + 60); hint = sn.s;
      const it = { s: sn.s, classes: x.classes || [], lanes: x.lanes || null, n: (x.bearings || []).length }; step.ints.push(it); if (k) R.xs.push(it);
    });
    step.text = instr(step); R.steps.push(step); s += sp.distance;
  }));
  // tunnel / toll intervals: a class on an intersection describes the road leaving it
  const all = R.steps.flatMap(st => st.ints);
  all.forEach((x, k) => { const nx = all[k + 1] ? all[k + 1].s : R.len; if (x.classes.includes('tunnel')) R.tunnels.push([x.s, nx]); if (x.classes.includes('toll') || x.classes.includes('motorway')) R.tolls.push([x.s, nx]); });
  R.tunnels = mergeIv(R.tunnels); R.tolls = mergeIv(R.tolls);
  // a coarse grid over route segments for the bridge matching
  R.grid = new Map(); const G = 0.002;
  for (let i = 0; i < co.length - 1; i++) {
    const x0 = Math.floor(Math.min(co[i][0], co[i + 1][0]) / G), x1 = Math.floor(Math.max(co[i][0], co[i + 1][0]) / G), y0 = Math.floor(Math.min(co[i][1], co[i + 1][1]) / G), y1 = Math.floor(Math.max(co[i][1], co[i + 1][1]) / G);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x + ',' + y; let a = R.grid.get(k); if (!a) R.grid.set(k, a = []); a.push(i); }
  }
  R.gsize = G;
  return R;
}
const mergeIv = iv => { const o = []; iv.sort((a, b) => a[0] - b[0]).forEach(v => { const l = o[o.length - 1]; if (l && v[0] - l[1] < 15) l[1] = Math.max(l[1], v[1]); else o.push(v.slice()); }); return o; };
const inIv = (iv, s) => iv.find(v => s >= v[0] && s <= v[1]);
function rNear(R, p, maxD) { // route segments near p via the grid: best {d, s, i}
  const G = R.gsize, gx = Math.floor(p[0] / G), gy = Math.floor(p[1] / G); let best = null;
  for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const i of R.grid.get(x + ',' + y) || []) {
    const r = nProj(p, R.co[i], R.co[i + 1]); if (r.d <= maxD && (!best || r.d < best.d)) best = { d: r.d, s: R.cum[i] + (R.cum[i + 1] - R.cum[i]) * r.t, i };
  }
  return best;
}

/* ---------- 3D bridges from the vector tiles ---------- */
const BR_W = { motorway: 15, trunk: 13, primary: 11, secondary: 9, tertiary: 8, minor: 7, service: 5, track: 4, rail: 9, transit: 9, path: 3 };
const LAYER_H = 6.2;
function brHeightFn(len, h, cutA, cutB) { // deck height along a bridge way: ramps at real ends, flat where the tile cut it
  const ramp = Math.min(len * 0.38, 90);
  return x => { let f = 1; if (!cutA && x < ramp) f = Math.min(f, x / ramp); if (!cutB && len - x < ramp) f = Math.min(f, (len - x) / ramp); const e = f * f * (3 - 2 * f); return 1.2 + (h - 1.2) * e; };
}
const onTileEdge = p => { const n = 2 ** 14, x = (p[0] + 180) / 360 * n, y = (1 - Math.log(Math.tan(p[1] * DEG) + 1 / Math.cos(p[1] * DEG)) / Math.PI) / 2 * n; return Math.abs(x - Math.round(x)) < 2e-3 || Math.abs(y - Math.round(y)) < 2e-3; };
function nvScanBridges() { // read bridges/tunnels in the loaded tiles, build 3D decks, match them against the route
  const m = NV.map; if (!m || !NV.vecSrc || !m.isStyleLoaded()) return;
  let feats = [];
  try { feats = m.querySourceFeatures(NV.vecSrc, { sourceLayer: 'transportation', filter: ['in', ['get', 'brunnel'], ['literal', ['bridge', 'tunnel']]] }); } catch (e) { return; }
  const c = m.getCenter(), cp = [c.lng, c.lat]; let added = 0;
  for (const f of feats) {
    const g = f.geometry; if (!g) continue; const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    const p = f.properties || {}, cls = p.class || 'minor'; if (cls === 'path' || cls === 'ferry') continue;
    for (const ln of lines) {
      if (ln.length < 2) continue; const key = p.brunnel[0] + ln[0][0].toFixed(6) + ln[0][1].toFixed(6) + ln[ln.length - 1][0].toFixed(6) + ln[ln.length - 1][1].toFixed(6);
      if (NV.bridges.has(key) || nHav(ln[0], cp) > 6000) continue;
      const cum = [0]; for (let i = 1; i < ln.length; i++) cum.push(cum[i - 1] + nHav(ln[i - 1], ln[i]));
      const len = cum[cum.length - 1]; if (len < 12) continue;
      const lay = Math.max(1, Math.abs(+p.layer || 1)), h = p.brunnel !== 'bridge' ? 0 : len < 45 && lay === 1 && !(cls === 'rail' || cls === 'transit') ? 2.4 : LAYER_H * lay; // short one-level bridges are soi / canal humps
      NV.bridges.set(key, { key, ln, cum, len, cls, kind: p.brunnel, rail: cls === 'rail' || cls === 'transit', h, w: BR_W[cls] || 7, hf: brHeightFn(len, h, onTileEdge(ln[0]), onTileEdge(ln[ln.length - 1])), oneway: +p.oneway === 1 });
      added++;
    }
  }
  if (!added) return;
  if (NV.R) nvMatchBridges();
  nvDrawBridges();
}
function brSample(b, step) { // points every `step` m along a bridge: [p, x, bearing]
  const out = []; let seg = 0;
  for (let x = 0; x <= b.len + 1e-6; x += step) {
    while (seg < b.cum.length - 2 && b.cum[seg + 1] < x) seg++;
    const a = b.ln[seg], c = b.ln[seg + 1], L = b.cum[seg + 1] - b.cum[seg], t = L ? (x - b.cum[seg]) / L : 0;
    out.push([[a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t], x, nBrg(a, c)]);
  }
  return out;
}
function nvMatchBridges() { // which bridges the route drives over, passes under, or passes beside without climbing
  const R = NV.R; R.bridgeOn = []; R.under = []; R.skip = []; R.tunOn = [];
  for (const b of NV.bridges.values()) {
    if (b.rail && b.kind === 'bridge') { // elevated rail: only matters as something we pass under
      for (let i = 0; i < b.ln.length - 1; i++) { const near = rNear(R, b.ln[i], 400); if (!near) continue; for (let j = Math.max(0, near.i - 30); j < Math.min(R.co.length - 1, near.i + 30); j++) { const t = segX(R.co[j], R.co[j + 1], b.ln[i], b.ln[i + 1]); if (t >= 0) R.under.push({ s: R.cum[j] + (R.cum[j + 1] - R.cum[j]) * t, rail: true }); } }
      continue;
    }
    const hits = [];
    for (const [p, x, bb] of brSample(b, 8)) { const n = rNear(R, p, 9); if (n && (angDiff(rBrgAt(R, n.s), bb) < 28 || angDiff(rBrgAt(R, n.s), (bb + 180) % 360) < 28)) hits.push({ s: n.s, x }); }
    // runs of consecutive hits = the route really drives on this way
    hits.sort((a, c) => a.s - c.s); let run = [];
    const flush = () => { if (run.length >= 4 && run[run.length - 1].s - run[0].s >= 25) { const pts = run.map(r => [r.s, b.kind === 'bridge' ? b.hf(r.x) : 0]); (b.kind === 'bridge' ? R.bridgeOn : R.tunOn).push({ s0: run[0].s, s1: run[run.length - 1].s, pts, cls: b.cls, h: b.h }); } run = []; };
    for (const hh of hits) { if (run.length && hh.s - run[run.length - 1].s > 20) flush(); run.push(hh); } flush();
    if (hits.length >= 4 || b.kind !== 'bridge') continue;
    // crossings: the route goes underneath this bridge
    for (let i = 0; i < b.ln.length - 1; i++) {
      const near = rNear(R, b.ln[i], 300) || rNear(R, b.ln[i + 1], 300); if (!near) continue;
      for (let j = Math.max(0, near.i - 25); j < Math.min(R.co.length - 1, near.i + 25); j++) { const t = segX(R.co[j], R.co[j + 1], b.ln[i], b.ln[i + 1]); if (t >= 0) { const s = R.cum[j] + (R.cum[j + 1] - R.cum[j]) * t, xb = b.cum[i]; if (b.h > 4 && b.hf(xb + nHav(b.ln[i], R.co[j])) > 4) R.under.push({ s }); } }
    }
    // a flyover that starts right beside the route in our direction, but we stay on the ground road
    for (const end of [0, 1]) {
      const p = end ? b.ln[b.ln.length - 1] : b.ln[0], n = rNear(R, p, 22); if (!n) continue;
      const inward = end ? nBrg(b.ln[b.ln.length - 1], b.ln[b.ln.length - 2]) : nBrg(b.ln[0], b.ln[1]), rb = rBrgAt(R, n.s);
      if (angDiff(inward, rb) > 30) continue; // the flyover's start, entered in the direction we drive
      const ahead = brSample(b, 40)[end ? Math.max(0, Math.floor(b.len / 40) - 2) : Math.min(2, Math.floor(b.len / 40))]; if (!ahead) continue;
      const rp = rPoint(R, n.s + 60).p, cross = Math.sin((nBrg(rp, ahead[0]) - rb) * DEG);
      R.skip.push({ s: n.s, side: cross > 0 ? 'ขวา' : 'ซ้าย' });
    }
  }
  const ded = (a, gap) => a.sort((x, y) => x.s - y.s).filter((x, i, arr) => !i || x.s - arr[i - 1].s > gap);
  R.under = ded(R.under, 60).filter(u => !R.bridgeOn.some(b => u.s >= b.s0 - 10 && u.s <= b.s1 + 10));
  R.skip = ded(R.skip, 150).filter(k => !R.bridgeOn.some(b => Math.abs(k.s - b.s0) < 120));
  R.bridgeOn = mergeBr(R.bridgeOn); R.tunOn = mergeBr(R.tunOn);
  nvDrawRoute(); nvFacts();
}
const mergeBr = a => { a.sort((x, y) => x.s0 - y.s0); const o = []; for (const b of a) { const l = o[o.length - 1]; if (l && b.s0 <= l.s1 + 5) { l.s1 = Math.max(l.s1, b.s1); l.pts = l.pts.concat(b.pts).sort((x, y) => x[0] - y[0]); l.h = Math.max(l.h, b.h); } else o.push(b); } return o; };
const brHAt = (b, s) => { const p = b.pts; if (s <= p[0][0]) return p[0][1]; for (let i = 1; i < p.length; i++) if (p[i][0] >= s) { const a = p[i - 1], c = p[i], t = c[0] - a[0] ? (s - a[0]) / (c[0] - a[0]) : 0; return a[1] + (c[1] - a[1]) * t; } return p[p.length - 1][1]; };
const routeElev = s => { const b = NV.R && NV.R.bridgeOn.find(v => s >= v.s0 && s <= v.s1); return b ? brHAt(b, s) : 0; };

function quad(a, b, w0, w1, br) { // polygon strip piece between a and b, from w0 to w1 metres right of the centre line
  const k = mPerLng(a[1]), dx = (b[0] - a[0]) * k, dy = (b[1] - a[1]) * mPerLat, L = Math.hypot(dx, dy) || 1, nx = dy / L, ny = -dx / L;
  const o = (p, w) => offLL(p, nx * w, ny * w); return [o(a, w0), o(b, w0), o(b, w1), o(a, w1), o(a, w0)];
}
const poly = (ring, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } });
function brPts(b, step) { // points along a bridge: every original vertex (so curves are kept) plus one every `step` m
  const xs = [...b.cum]; for (let x = step; x < b.len; x += step) xs.push(x); xs.sort((p, q) => p - q);
  const out = []; let seg = 0;
  for (const x of xs) {
    if (out.length && x - out[out.length - 1][1] < .6) continue;
    while (seg < b.cum.length - 2 && b.cum[seg + 1] < x) seg++;
    const a = b.ln[seg], c = b.ln[seg + 1], L = b.cum[seg + 1] - b.cum[seg], t = L ? Math.min(1, (x - b.cum[seg]) / L) : 0;
    out.push([[a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t], x]);
  }
  for (let i = 0; i < out.length; i++) { // bearing at each point = average of the pieces on both sides (mitred joins, no gaps on curves)
    const p0 = out[Math.max(0, i - 1)][0], p1 = out[Math.min(out.length - 1, i + 1)][0], bi = nBrg(p0, p1);
    const bA = i > 0 ? nBrg(out[i - 1][0], out[i][0]) : bi, turn = angDiff(bA, bi) * DEG;
    out[i][2] = bi; out[i][3] = 1 / Math.max(.7, Math.cos(turn));
  }
  return out;
}
function nvDrawBridges() {
  const m = NV.map; if (!m || !m.getSource('nv-deck')) return; const dark = nvDark(), deck = [], c = m.getCenter(), cp = [c.lng, c.lat];
  const C = dark ? { deck: '#59626f', rail: '#7d8794', pil: '#4a525d', top: '#30353d', trk: '#6d6a63', bal: '#4b4740', steel: '#aab2bd', w: '#d9d9d2', y: '#d6a62b' }
                 : { deck: '#cfd3d8', rail: '#eef0f2', pil: '#b4b9c1', top: '#6b727c', trk: '#e3ded4', bal: '#9c9385', steel: '#5d6670', w: '#fbfbf6', y: '#f2c230' };
  for (const b of NV.bridges.values()) {
    if (b.kind !== 'bridge') continue; const dist = nHav(b.ln[0], cp); if (dist > 6000) continue;
    if (!b.rail && b.realW == null) { const mid = brSample(b, Math.max(1, b.len / 2))[1] || brSample(b, 1)[0]; let L = 0; if (mid) for (const q of NV.osmBr) { if (nProj(mid[0], q.a, q.b).d < 8 && (angDiff(q.brg, mid[2]) < 25 || angDiff(q.brg, (mid[2] + 180) % 360) < 25)) { L = q.L; break; } } if (L) { b.realW = L * LANE_M + 1.6; b.realL = L; } }
    const near = dist < 1800, S = brPts(b, near ? 6 : 14), hw = (b.realW || b.w) / 2, col = b.rail ? C.trk : C.deck;
    const off = (i, w) => { const [p, , br, mf] = S[i]; return offLL(p, Math.cos(br * DEG) * w * mf, -Math.sin(br * DEG) * w * mf); };
    const strip = (i, w0, w1, props) => deck.push(poly([off(i, w0), off(i + 1, w0), off(i + 1, w1), off(i, w1), off(i, w0)], props));
    const nL = b.realL || Math.max(1, Math.round((2 * hw - 1.6) / LANE_M)), lw = (2 * hw - 1.6) / nL, two = !b.oneway && nL >= 2;
    let nextPil = 12;
    for (let i = 0; i < S.length - 1; i++) {
      const xm = (S[i][1] + S[i + 1][1]) / 2, hm = b.hf(xm);
      strip(i, -hw, hw, { c: col, b: Math.max(0, hm - 1.6), h: hm - .12 });
      if (!b.rail) {
        strip(i, -hw + .5, hw - .5, { c: C.top, b: hm - .12, h: hm }); // asphalt surface
        if (near && hm > .8) { // markings: white edges, dashed lane lines, yellow centre on two-way decks
          const mk = (w, col2) => strip(i, w - .08, w + .08, { c: col2, b: hm, h: hm + .03 });
          mk(-hw + .8, C.w); mk(hw - .8, two ? C.w : C.y);
          for (let j = 1; j < nL; j++) { const w = -hw + .8 + j * lw; if (two && j === nL / 2) mk(w, C.y); else if (Math.floor(xm / 6) % 2 === 0) mk(w, C.w); }
        }
      } else { strip(i, -hw + .7, hw - .7, { c: C.bal, b: hm - .12, h: hm + .1 }); if (near) for (const r of [-2.3, -.85, .85, 2.3]) strip(i, r - .1, r + .1, { c: C.steel, b: hm + .1, h: hm + .3 }); } // ballast + rails (two tracks)
      if (hm > 1.6) { strip(i, hw - .45, hw, { c: C.rail, b: hm, h: hm + 1 }); strip(i, -hw, -hw + .45, { c: C.rail, b: hm, h: hm + 1 }); }
      if (S[i][1] >= nextPil && hm > 3.2) { // a pillar every ~30 m, under the middle of the deck
        nextPil = S[i][1] + 30; const p = S[i][0], s2 = b.rail ? 1.1 : Math.min(1.2, hw * .18); deck.push(poly(quad(p, rPointAlong(p, S[i][2], 1.4), -s2 * (hw > 6 ? 2 : 1), s2 * (hw > 6 ? 2 : 1)), { c: C.pil, b: 0, h: hm - 1.6 }));
      }
    }
  }
  m.getSource('nv-deck').setData({ type: 'FeatureCollection', features: deck });
}
const rPointAlong = (p, brg, d) => offLL(p, Math.sin(brg * DEG) * d, Math.cos(brg * DEG) * d);

/* ---------- map ---------- */
const nvDark = () => { if (NV.mode === 'night') return true; if (NV.mode === 'day') return false; const h = (new Date().getUTCHours() + 7) % 24; return h >= 18 || h < 6; }; // auto: Thai clock, dark from 18:00 to 06:00
const NV_MODES = { auto: ['อัตโนมัติ (ตามเวลา)', '◐'], day: ['กลางวัน', '☀'], night: ['กลางคืน', '☾'] };
function nvModeBtn() { const b = $('navnight'); if (!b) return; const [t, ic] = NV_MODES[NV.mode]; b.textContent = ic; b.title = b.ariaLabel = 'โหมดแผนที่: ' + t; b.setAttribute('aria-pressed', String(NV.mode !== 'auto')); }
function nvApplyMode() { const d = nvDark(); $('nav').classList.toggle('night', d); if (!NV.map || !NV.ready) return; if (d !== NV.styleDark) { NV.styleDark = d; NV.map.setStyle(NV_STYLE(d), { diff: false }); } } // no diff: a diff keeps the style but drops our own road/lane layers without a style.load to add them back
const NV_STYLE = k => 'https://tiles.openfreemap.org/styles/' + (k ? 'fiord' : 'liberty');
const NV_FALLBACK = { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap' } }, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e7ebe8' } }, { id: 'osm', type: 'raster', source: 'osm' }] };
const nvEmpty = { type: 'FeatureCollection', features: [] };
async function nvEnsureMap() {
  if (NV.map) return true;
  $('navloading').hidden = false; $('navloadtxt').textContent = 'กำลังโหลดแผนที่ 3 มิติ…';
  const ok = window.maplibregl || await loadScript(ML.js); if (ok) loadCss(ML.css);
  if (!window.maplibregl) { $('navloading').hidden = true; nvMsg('โหลดแผนที่ 3 มิติไม่สำเร็จ ตรวจสอบอินเทอร์เน็ต แล้วลองใหม่', true); return false; }
  const c = map.getCenter(); NV.styleDark = nvDark();
  try {
    NV.map = new maplibregl.Map({ container: 'navmap', style: NV_STYLE(NV.styleDark), center: [c.lng, c.lat], zoom: Math.max(11, map.getZoom()), pitch: 50, maxPitch: 78, attributionControl: { compact: true }, fadeDuration: 0 });
  } catch (e) { $('navloading').hidden = true; nvMsg('เบราว์เซอร์นี้แสดงแผนที่ 3 มิติไม่ได้ (ไม่รองรับ WebGL)', true); return false; }
  let fell = false;
  NV.map.once('style.load', () => { NV.styleOk = true; });
  NV.map.on('error', e => { if (!NV.ready && !NV.styleOk && !fell && e && !e.sourceId && !e.tile && e.error && /style|Failed|fetch|404|NetworkError/i.test(String(e.error.message || e.error))) { fell = true; NV.map.setStyle(NV_FALLBACK); } });
  const wait = ms => new Promise(res => { NV.map.once('style.load', res); setTimeout(res, ms); });
  await wait(9000);
  if (!NV.styleOk && !fell) { fell = true; NV.map.setStyle(NV_FALLBACK); await wait(6000); }
  try { nvLayers(); } catch (e) { $('navloading').hidden = true; nvMsg('แสดงแผนที่ 3 มิติไม่สำเร็จ ลองใหม่อีกครั้ง', true); return false; }
  NV.ready = true; $('navloading').hidden = true; nv3Load();
  NV.map.on('style.load', () => { nvLayers(); nvDrawRoute(); nvDrawBridges(); nvDrawOsm(); }); // after a theme switch
  NV.map.on('idle', () => { const t = performance.now(); if (t - NV.lastIdle > 700) { NV.lastIdle = t; nvScanBridges(); } });
  NV.map.on('dragstart', e => { if (e.originalEvent && NV.on) nvFollow(false); });
  NV.map.on('rotatestart', e => { if (e.originalEvent && NV.on) nvFollow(false); });
  return true;
}
function nvLayers() {
  const m = NV.map, st = m.getStyle(); NV.vecSrc = Object.keys(st.sources).find(k => st.sources[k].type === 'vector') || null;
  const firstSym = (st.layers.find(l => l.type === 'symbol') || {}).id;
  for (const id of ['nv-onc', 'nv-onc-ar', 'nv-route', 'nv-done', 'nv-tun', 'nv-arrow', 'nv-arrowhead', 'nv-chev', 'nv-man', 'nv-deck', 'nv-ribbon', 'nv-car', 'nv-halo']) if (!m.getSource(id)) m.addSource(id, { type: 'geojson', data: nvEmpty });
  const w = (a, b) => ['interpolate', ['exponential', 1.6], ['zoom'], 10, a, 18, b];
  const add = (l, before) => { if (!m.getLayer(l.id)) m.addLayer(l, before); };
  if (NV.vecSrc) nvRoads(m, st, add, firstSym);
  if (!m.getSource('nv-osm')) m.addSource('nv-osm', { type: 'geojson', data: nvEmpty }); nvOsmLayers(m, add, firstSym);
  // oncoming lanes (two-way roads with real OSM lane counts): tinted red with arrows pointing at you — never a lane to use
  add({ id: 'nv-onc', type: 'fill', source: 'nv-onc', minzoom: 15, paint: { 'fill-color': '#ff4d3d', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16.5, nvDark() ? .16 : .13] } }, firstSym);
  add({ id: 'nv-onc-ar', type: 'fill', source: 'nv-onc-ar', minzoom: 16, paint: { 'fill-color': '#ffffff', 'fill-opacity': .6 } }, firstSym);
  add({ id: 'nv-done', type: 'line', source: 'nv-done', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9aa5b1', 'line-width': w(3, 9), 'line-opacity': .55 } }, firstSym);
  const kk = 1 / (78271.52 * Math.cos(m.getCenter().lat * DEG)), band = (mWide, minPx, plus) => ['interpolate', ['exponential', 2], ['zoom'], 10, minPx * .55 + plus, 15, minPx + plus, 17, Math.max(minPx, mWide * kk * 2 ** 17) + plus, 19, Math.max(minPx, mWide * kk * 2 ** 19) + plus, 22, mWide * kk * 2 ** 22 + plus];
  add({ id: 'nv-route-c', type: 'line', source: 'nv-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0B4FB3', 'line-width': band(2.9, 9, 3), 'line-opacity': .95 } }, firstSym);
  add({ id: 'nv-route-l', type: 'line', source: 'nv-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2B7FFF', 'line-width': band(2.9, 9, 0), 'line-opacity': .92 } }, firstSym);
  add({ id: 'nv-chev', type: 'fill', source: 'nv-chev', minzoom: 16, paint: { 'fill-color': '#ffffff', 'fill-opacity': .92 } }, firstSym);
  add({ id: 'nv-tun', type: 'line', source: 'nv-tun', layout: { 'line-cap': 'butt' }, paint: { 'line-color': '#0B2E66', 'line-width': w(4.5, 17), 'line-dasharray': [1.2, .8], 'line-opacity': .9 } }, firstSym);
  add({ id: 'nv-arrow', type: 'line', source: 'nv-arrow', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': w(2.5, 9) } }, firstSym);
  add({ id: 'nv-arrowhead', type: 'fill', source: 'nv-arrowhead', paint: { 'fill-color': '#fff' } }, firstSym);
  add({ id: 'nv-man', type: 'circle', source: 'nv-man', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2.5, 17, 6], 'circle-color': '#fff', 'circle-stroke-color': '#0B4FB3', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } }, firstSym);
  add({ id: 'nv-halo', type: 'circle', source: 'nv-halo', paint: { 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 12, 8, 20, 60], 'circle-color': '#2B7FFF', 'circle-opacity': .18, 'circle-stroke-color': '#2B7FFF', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': .5, 'circle-pitch-alignment': 'map' } });
  add({ id: 'nv-deck', type: 'fill-extrusion', source: 'nv-deck', minzoom: 14, paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 14.8, 1], 'fill-extrusion-vertical-gradient': true } });
  add({ id: 'nv-ribbon', type: 'fill-extrusion', source: 'nv-ribbon', paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 1 } });
  add({ id: 'nv-car', type: 'fill-extrusion', source: 'nv-car', paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': false } });
  try { m.setLight({ anchor: 'viewport', color: nvDark() ? '#b9c6ff' : '#ffffff', intensity: nvDark() ? .25 : .38, position: [1.3, 200, 40] }); } catch (e) {}
  try { m.setSky({ 'sky-color': nvDark() ? '#0d1b2a' : '#9cc7f2', 'horizon-color': nvDark() ? '#24344a' : '#e9f2fb', 'fog-color': nvDark() ? '#1a2432' : '#eef3f7', 'sky-horizon-blend': .6, 'horizon-fog-blend': .7, 'fog-ground-blend': .85, 'atmosphere-blend': .8 }); } catch (e) {}
  nvSat(); nv3Add();
  // a little more realism: lift the style's own 3D buildings slightly translucent so the route behind stays readable
  for (const l of st.layers) if (l.type === 'fill-extrusion' && !l.id.startsWith('nv-')) { try { m.setPaintProperty(l.id, 'fill-extrusion-opacity', .82); } catch (e) {} }
}
function nvDrawRoute() {
  const m = NV.map, R = NV.R; if (!m || !NV.ready || !m.getSource('nv-route')) return;
  const fc = a => ({ type: 'FeatureCollection', features: a });
  if (!R) { for (const id of ['nv-onc', 'nv-onc-ar', 'nv-route', 'nv-done', 'nv-tun', 'nv-ribbon', 'nv-man', 'nv-arrow', 'nv-arrowhead', 'nv-chev']) m.getSource(id).setData(nvEmpty); return; }
  const s0 = NV.on ? NV.dispS : 0, ground = [], skips = R.bridgeOn.map(b => [b.s0, b.s1]).concat((R.tunOn || []).map(b => [b.s0, b.s1])).sort((a, b) => a[0] - b[0]);
  if (NV.on) nvLaneLat(s0); else R.lat = null;
  let cur = s0; for (const [a, b] of skips) { if (b <= cur) continue; if (a > cur) ground.push(nvLaneLine(cur, a)); cur = Math.max(cur, b); } if (cur < R.len) ground.push(nvLaneLine(cur, R.len));
  m.getSource('nv-route').setData(fc(ground.filter(g => g.length > 1).map(g => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: g } }))));
  m.getSource('nv-done').setData(fc(s0 > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: rSlice(R, 0, s0) } }] : []));
  const tun = mergeIv(R.tunnels.concat((R.tunOn || []).map(b => [b.s0, b.s1]))).filter(v => v[1] > s0).map(v => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: rSlice(R, Math.max(v[0], s0), v[1]) } }));
  m.getSource('nv-tun').setData(fc(tun.filter(f => f.geometry.coordinates.length > 1)));
  // the route on a bridge: a blue band lying on the deck
  const rib = []; // band height = highest deck point nearby: the deck is built in steps, so it never pokes through the band
  for (const b of R.bridgeOn) { if (b.s1 < s0) continue; for (let s = Math.max(b.s0, s0); s < b.s1; s += 6) { const e = Math.min(b.s1, s + 6), a = rPoint(R, s).p, z = rPoint(R, e).p, h = Math.max(brHAt(b, s - 7), brHAt(b, s), brHAt(b, e), brHAt(b, e + 7)); rib.push(poly(quad(a, z, -2.6, 2.6), { c: '#2B7FFF', b: h + .05, h: h + .3 })); } }
  m.getSource('nv-ribbon').setData(fc(rib));
  // chevrons on the lane band ahead: the direction to follow, lane changes included
  const chev = []; if (NV.on) { const sc = Math.max(1, 2 ** (18.6 - m.getZoom())); for (let x = s0 + 14; x < Math.min(R.len - 5, s0 + 320); x += 16) { if (routeElev(x) > .5) continue; const p = nvLanePt(x), q = nvLanePt(x + 2), br = nBrg(p, q), L = .9 * sc, W = .75 * sc; chev.push(poly([rPointAlong(p, br, L), rPointAlong(p, br + 125, W * 1.6), p, rPointAlong(p, br - 125, W * 1.6), rPointAlong(p, br, L)], {})); } }
  m.getSource('nv-chev').setData(fc(chev));
  // oncoming half of the road ahead (our lanes are the left part: Thailand drives on the left)
  const onc = [], oar = [], side = (x, lat) => { const p = rPoint(R, x).p, b = rBrgAt(R, x) + 90; return offLL(p, Math.sin(b * DEG) * lat, Math.cos(b * DEG) * lat); };
  if (NV.on && R.tm !== 'walk') { // one seamless strip per stretch with the same lane split
    let run = null; const flush = () => { if (run && run.l.length > 1) onc.push(poly([...run.l, ...run.r.reverse(), run.l[0]], {})); run = null; };
    for (let x = Math.max(0, s0 - 20); x < Math.min(R.len - 8, s0 + 700); x += 8) {
      const i = nvLaneInfo(x); if (!i || i.L <= i.n || routeElev(x) > .5 || inIv(R.tunnels, x)) { flush(); continue; }
      const l0 = -i.L * LANE_M / 2 + i.n * LANE_M + .25, l1 = i.L * LANE_M / 2 - .2, key = i.L + '/' + i.n;
      if (!run || run.key !== key) { if (run) { run.l.push(side(x, run.l0)); run.r.push(side(x, run.l1)); } flush(); run = { key, l0, l1, l: [], r: [] }; }
      run.l.push(side(x, l0)); run.r.push(side(x, l1));
      if (Math.round(x / 8) % 5 === 0) for (let k = 0; k < i.L - i.n; k++) { const c = l0 + (k + .5) * LANE_M - .25; oar.push(poly([side(x, c), side(x + 2.6, c - 1), side(x + 2, c), side(x + 2.6, c + 1), side(x, c)], {})); }
    }
    flush();
  }
  m.getSource('nv-onc').setData(fc(onc)); m.getSource('nv-onc-ar').setData(fc(oar));
  m.getSource('nv-man').setData(fc(R.steps.filter(st => st.s > s0 + 5 && st.type !== 'depart').map(st => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: rPoint(R, st.s).p } }))));
  nvDrawArrow();
}
function nvDrawArrow() { // white turn arrow painted on the road at the next manoeuvre
  const m = NV.map, R = NV.R; if (!R || !m.getSource('nv-arrow')) return;
  const k = nvNextStep(), st = k >= 0 && R.steps[k], on = NV.on && st && st.type !== 'arrive' && st.s - NV.dispS < 350 && routeElev(st.s) < .5;
  if (!on) { m.getSource('nv-arrow').setData(nvEmpty); m.getSource('nv-arrowhead').setData(nvEmpty); return; }
  const line = rSlice(R, st.s - 28, st.s + 24); if (line.length < 2) return;
  const tip = line[line.length - 1], prev = rPoint(R, st.s + 16).p, br = nBrg(prev, tip), sc = 2 ** (17.5 - m.getZoom()), L = 7 * sc, W = 5 * sc;
  const head = [rPointAlong(tip, br, L * .9), rPointAlong(tip, br + 90, W), rPointAlong(tip, br - 90, W)];
  m.getSource('nv-arrow').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });
  m.getSource('nv-arrowhead').setData(poly([...head, head[0]], {}));
}
/* ---------- 3D vehicle: low-poly car / scooter / walker modelled in Blender (assets/models/*.glb), drawn with three.js.
   If three.js or a model cannot load, the flat chevron below is used instead. ---------- */
const NV3 = { st: 0, T: null, models: {}, cur: null };
async function nv3Load() {
  if (NV3.st) return; NV3.st = 1;
  try {
    const T = await import('three'), { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js'), ld = new GLTFLoader();
    const get = f => new Promise((res, rej) => ld.load('assets/models/' + f, g => res(g.scene), undefined, rej));
    const [car, moto, walk] = await Promise.all(['car.glb', 'moto.glb', 'walk.glb'].map(get));
    NV3.T = T; NV3.models = { car, moto, walk }; NV3.st = 2; nv3Add();
  } catch (e) { NV3.st = 3; }
}
function nv3Add() {
  const m = NV.map; if (NV3.st !== 2 || !m || !NV.ready || m.getLayer('nv-car3d')) return; const T = NV3.T;
  m.addLayer({ id: 'nv-car3d', type: 'custom', renderingMode: '3d',
    onAdd(map, gl) {
      this.cam = new T.Camera(); this.scene = new T.Scene();
      this.hemi = new T.HemisphereLight(0xffffff, 0x8a8f99, 2.4); this.sun = new T.DirectionalLight(0xffffff, 2); this.sun.position.set(-3, 8, 5); this.scene.add(this.hemi, this.sun);
      this.objs = {}; for (const k in NV3.models) { const o = NV3.models[k].clone(); o.visible = false; this.scene.add(o); this.objs[k] = o; }
      this.r = new T.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true }); this.r.autoClear = false;
    },
    render(gl, mx) {
      const c = NV3.cur; for (const k in this.objs) this.objs[k].visible = !!c && k === c.k; if (!c) return;
      const mc = maplibregl.MercatorCoordinate.fromLngLat(c.p, c.elev), s = mc.meterInMercatorCoordinateUnits() * c.f;
      // glTF is Y-up and faces -Z; turn it upright on the map, facing north, then to the heading
      const M = new T.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new T.Vector3(s, -s, s)).multiply(new T.Matrix4().makeRotationX(Math.PI / 2)).multiply(new T.Matrix4().makeRotationY(-c.brg * DEG));
      const d = nvDark(); this.hemi.intensity = d ? 1.5 : 2.4; this.sun.intensity = d ? .9 : 2;
      this.cam.projectionMatrix = new T.Matrix4().fromArray(mx).multiply(M); this.r.resetState(); this.r.render(this.scene, this.cam);
    } });
}
function nvDrawCar(p, brg, elev) {
  const m = NV.map; if (!m || !m.getSource('nv-car')) return;
  const mpp = 78271.52 * Math.cos(p[1] * DEG) / 2 ** m.getZoom(), f = Math.max(NV.R && NV.R.tm === 'walk' ? .6 : 1, (NV.R && NV.R.tm === 'walk' ? 40 : 64) * mpp / 6), rot = (x, y) => { const a = brg * DEG; return offLL(p, (x * Math.cos(a) + y * Math.sin(a)) * f, (-x * Math.sin(a) + y * Math.cos(a)) * f); };
  if (NV3.st === 2 && m.getLayer('nv-car3d')) { // 3D model, scaled up when zoomed out so it stays easy to see (Amap-style)
    const tm = (NV.R && NV.R.tm) || 'car', want = { car: [72, 4.6], moto: [52, 1.9], walk: [44, 1.7] }[tm];
    NV3.cur = { k: tm, p, brg, elev, f: Math.max(1, want[0] * mpp / want[1]) }; m.getSource('nv-car').setData(nvEmpty);
    m.getSource('nv-halo').setData(elev > .5 ? nvEmpty : { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }); return;
  }
  const P = pts => pts.map(([x, y]) => rot(x, y)), ring = pts => { const r = P(pts); r.push(r[0]); return r; };
  const outer = [[0, 3.1], [2.45, -2.7], [0, -1.35], [-2.45, -2.7]], inner = [[0, 2.35], [1.75, -1.95], [0, -.85], [-1.75, -1.95]];
  const car = [ // a raised navigation chevron: white rim, blue body, darker nose ridge — readable at any pitch, rides on bridge decks
    { type: 'Feature', properties: { c: '#ffffff', b: elev, h: elev + .9 * f }, geometry: { type: 'Polygon', coordinates: [ring(outer), ring(inner).reverse()] } },
    poly(ring(inner), { c: '#1A66E0', b: elev, h: elev + 1.25 * f }),
    poly(ring([[0, 2.35], [.55, .2], [0, -.85], [-.55, .2]]), { c: '#0B3E9E', b: elev, h: elev + 1.5 * f })];
  m.getSource('nv-car').setData({ type: 'FeatureCollection', features: car });
  m.getSource('nv-halo').setData(elev > .5 ? nvEmpty : { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } });
}

/* realistic streets: asphalt at real width, white edge lines, lane dividers, yellow centre line on two-way roads, every soi named.
   OpenStreetMap rarely says how many lanes a road has, so the lane count is estimated from the road type (and one-way or not). */
const LANE_M = 3.3;
function nvRoads(m, st, add, before) {
  /* Our own roads and railways for the plain (non-satellite) map, Amap-style:
     zoomed out it is a clean map (white streets, yellow/orange highways, never thinner than a few pixels so no road drops out);
     zoomed in it blends into real asphalt at real width, with footpaths, kerb lines, the yellow centre/median line and dashed lane lines.
     Roads are drawn in order of importance, each with its own markings, so at a junction the bigger road's surface covers the side street's lines.
     Railways look like railways: a dashed rail line on the map, a ballast bed with sleepers and two steel rails up close.
     Bridges are drawn flat on top until the 3D decks take over. */
  const src = NV.vecSrc, lat = m.getCenter().lat, k = 1 / (78271.52 * Math.cos(lat * DEG)), dk = nvDark(), Z = [12, 13, 14, 15, 16, 17, 18, 20, 22];
  const cls = ['get', 'class'], ow = ['!=', ['to-number', ['get', 'oneway'], 0], 0], ramp = ['==', ['to-number', ['get', 'ramp'], 0], 1];
  const lanes = ['case', ramp, 1, ['match', cls, 'motorway', ['case', ow, 3, 6], 'trunk', ['case', ow, 3, 6], 'primary', ['case', ow, 3, 4], 'secondary', ['case', ow, 2, 4], 'tertiary', 2, 'minor', ['case', ow, 1, 2], 'busway', 1, 'track', .8, 'service', 1, 1]];
  const width = ['+', ['*', lanes, LANE_M], 1];
  const walk = ['case', ['any', ramp, ['match', cls, ['motorway', 'service', 'track', 'busway'], true, false]], 0, ['match', cls, ['trunk', 'primary', 'secondary'], 2.2, 1.4]]; // footpath width each side
  const minPx = z => { const f = Math.max(0, Math.min(1, (z - 12) / 4)), g = (lo, hi) => +(lo + (hi - lo) * f).toFixed(2); // smallest on-screen widths, so the map reads like a map when zoomed out
    return ['case', ramp, g(1.6, 5), ['match', cls, 'motorway', g(3.5, 11), 'trunk', g(3.2, 10), 'primary', g(2.8, 9), 'secondary', g(2.2, 8), 'tertiary', g(1.6, 7), 'minor', g(1, 5.5), 'track', g(.6, 2.5), g(.6, 3.5)]]; };
  const wpx = (mExpr, plus = 0, mp = minPx) => ['interpolate', ['exponential', 2], ['zoom'], ...Z.flatMap(z => [z, ['+', ['max', ['*', mExpr, k * 2 ** z], mp(z)], plus]])];
  const mpx = (mExpr, plus = 0) => ['interpolate', ['exponential', 2], ['zoom'], 12, ['+', ['*', mExpr, k * 2 ** 12], plus], 22, ['+', ['*', mExpr, k * 2 ** 22], plus]];
  const rank = ['+', ['match', cls, 'motorway', 7, 'trunk', 6, 'primary', 5, 'secondary', 4, 'tertiary', 3, 'minor', 2, 1], ['case', ramp, -.5, 0]];
  const ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'busway', 'track'];
  const notJunk = ['!', ['match', ['get', 'service'], ['parking_aisle', 'drive-through'], true, false]];
  const brn = ['get', 'brunnel'], notBT = ['!', ['match', brn, ['tunnel', 'bridge'], true, false]];
  const ground = ['all', ['match', cls, ROADS, true, false], notJunk, notBT];
  const bridge = ['all', ['match', cls, ROADS, true, false], notJunk, ['==', brn, 'bridge']];
  const P = dk ? { mw: '#b07a2a', mwC: '#5e4216', tr: '#8f6a33', trC: '#4f3b1d', pr: '#55657f', prC: '#262f3d', mi: '#46536a', miC: '#28303d', sv: '#3a4455', tk: '#5a5040', tkC: '#3a3328', asp: '#30353d', aspC: '#4d525a', dirt: '#5b5142', walk: '#555a62', w: '#d9d9d2', y: '#d6a62b', txt: '#d5dbe4', halo: '#141a24',
                     rl: '#8c94a3', rlC: '#1b2129', bed: '#4b4740', tie: '#3a342c', steel: '#aab2bd' }
                 : { mw: '#f7c55f', mwC: '#d99a2b', tr: '#fbd47f', trC: '#ddaa4c', pr: '#ffffff', prC: '#b3bbc6', mi: '#ffffff', miC: '#c9ced6', sv: '#f4f5f7', tk: '#efe4cc', tkC: '#cdb98f', asp: '#6b727c', aspC: '#9aa0a8', dirt: '#b39d7c', walk: '#dedbd4', w: '#fbfbf6', y: '#f2c230', txt: '#38404c', halo: '#ffffff',
                     rl: '#7d838c', rlC: '#ffffff', bed: '#b8afa2', tie: '#7b6a57', steel: '#5d6670' };
  const fillMap = ['match', cls, 'motorway', P.mw, 'trunk', P.tr, ['primary', 'secondary'], P.pr, 'service', P.sv, 'track', P.tk, P.mi], caseMap = ['match', cls, 'motorway', P.mwC, 'trunk', P.trC, ['primary', 'secondary'], P.prC, 'track', P.tkC, P.miC];
  const aspMap = ['match', cls, 'track', P.dirt, P.asp];
  const blend = (a, b) => ['interpolate', ['linear'], ['zoom'], 15.4, a, 16.6, b]; // map look → asphalt look
  const fade = ['interpolate', ['linear'], ['zoom'], 12.6, 0, 13.4, 1];
  const lineL = (id, filter, paint, minzoom = 12.6, sort = rank, cap = 'round') => add({ id, type: 'line', source: src, 'source-layer': 'transportation', minzoom, filter, layout: { 'line-cap': cap, 'line-join': 'round', 'line-sort-key': sort }, paint }, before);
  const mark = ['interpolate', ['exponential', 2], ['zoom'], 16, 1, 19, 2.6], show = ['interpolate', ['linear'], ['zoom'], 15.8, 0, 16.6, 1];

  // --- railways on the ground (under the roads: level crossings show the road on top)
  const RAIL = ['rail', 'transit'], railG = ['all', ['match', cls, RAIL, true, false], notBT], railB = ['all', ['match', cls, RAIL, true, false], ['==', brn, 'bridge']];
  const railMin = z => +(1.2 + Math.max(0, Math.min(1, (z - 12) / 4)) * 2.3).toFixed(2), mapLook = ['interpolate', ['linear'], ['zoom'], 12.6, 0, 13.4, 1, 15.6, 1, 16.6, 0], close = ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16.6, 1];
  const railMap = (id, f, op) => { // map look: grey line with white dashes
    lineL(id + '-c', f, { 'line-color': P.rl, 'line-width': wpx(['literal', 0], 0, railMin), 'line-opacity': op }, 12.6, 0, 'butt');
    lineL(id + '-d', f, { 'line-color': P.rlC, 'line-width': wpx(['literal', 0], 0, z => railMin(z) * .45), 'line-dasharray': [2.2, 2.2], 'line-opacity': op }, 12.6, 0, 'butt'); };
  railMap('nv-rail', railG, mapLook);
  lineL('nv-rail-bed', railG, { 'line-color': P.bed, 'line-width': mpx(3.4), 'line-opacity': close }, 15.6, 0, 'butt');
  lineL('nv-rail-tie', railG, { 'line-color': P.tie, 'line-width': mpx(2.6), 'line-dasharray': [.12, .3], 'line-opacity': close }, 16, 0, 'butt');
  for (const sd of [-1, 1]) lineL('nv-rail-r' + (sd < 0 ? 'l' : 'r'), railG, { 'line-color': P.steel, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 16, .8, 19, 2.4], 'line-offset': mpx(sd * .72), 'line-opacity': close }, 16, 0, 'butt');

  // --- ground roads: footpaths under everything, then each class with its own markings, smallest first
  lineL('nv-road-edge', ground, { 'line-color': blend(caseMap, P.walk), 'line-width': wpx(['+', width, ['*', 2, walk]], 1.6), 'line-opacity': fade });
  const GROUPS = [['svc', ['service', 'busway', 'track'], 0], ['min', ['minor'], 0], ['ter', ['tertiary'], 1], ['sec', ['secondary'], 3], ['pri', ['primary'], 3], ['tru', ['trunk'], 5], ['mot', ['motorway'], 5]];
  for (const [g, cl, nLane] of GROUPS) {
    const f = ['all', ground, ['match', cls, cl, true, false]];
    lineL('nv-road-f-' + g, f, { 'line-color': blend(fillMap, aspMap), 'line-width': wpx(width), 'line-opacity': fade });
    if (g === 'svc') continue;
    // white edge lines on both kerbs (a line drawn with a gap the width of the road)
    lineL('nv-mk-kerb-' + g, f, { 'line-color': P.w, 'line-width': mark, 'line-gap-width': mpx(['-', width, 1.1]), 'line-opacity': show }, 15.8);
    // divided roads: Thailand drives on the left, so the median (right-hand) edge line is yellow
    if (['sec', 'pri', 'tru', 'mot'].includes(g)) lineL('nv-mk-med-' + g, ['all', f, ow, ['!', ramp]], { 'line-color': P.y, 'line-width': mark, 'line-offset': mpx(['-', ['/', width, 2], .55]), 'line-opacity': show }, 15.8);
    // yellow centre line on two-way roads: our lanes on its left, oncoming on its right
    lineL('nv-mk-ctr-' + g, ['all', f, ['!', ow]], { 'line-color': P.y, 'line-width': mark, 'line-opacity': show }, 15.8, rank, 'butt');
    // dashed white lane dividers: divider i sits i lanes from the left kerb (the middle one of a two-way road is the yellow line)
    for (let i = 1; i <= nLane; i++) {
      const half = ['/', lanes, 2];
      lineL('nv-mk-l' + i + '-' + g, ['all', f, ['>', lanes, i], ['any', ow, ['!=', i, half]]], { 'line-color': P.w, 'line-width': mark, 'line-dasharray': [3, 4], 'line-offset': mpx(['*', ['-', i, half], LANE_M]), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0, 16.8, .9] }, 16, rank, 'butt');
    }
  }
  // --- bridges, flat (the 3D decks replace them when zoomed in)
  const bsort = ['+', rank, ['*', 10, ['to-number', ['get', 'layer'], 1]]];
  lineL('nv-road-edge-br', bridge, { 'line-color': blend(caseMap, P.aspC), 'line-width': wpx(width, 2.4), 'line-opacity': fade }, 12.6, bsort);
  lineL('nv-road-br', bridge, { 'line-color': blend(fillMap, P.asp), 'line-width': wpx(width), 'line-opacity': fade }, 12.6, bsort);
  railMap('nv-rail-br', railB, ['interpolate', ['linear'], ['zoom'], 12.6, 0, 13.4, 1, 14.4, 1, 15, 0]);
  // road names: highways and main roads from far out, every soi when close
  const font = ((st.layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-font']) || {}).layout || {})['text-font'] || ['Noto Sans Regular'];
  for (const [n, z, c] of [['a', 12, ['motorway', 'trunk', 'primary']], ['b', 13, ['secondary']], ['c', 14, ['tertiary']], ['d', 15.5, ['minor', 'service', 'track']]])
    add({ id: 'nv-road-name' + n, type: 'symbol', source: src, 'source-layer': 'transportation_name', minzoom: z, filter: ['match', cls, c, true, false],
      layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:th'], ['get', 'name'], ['get', 'name:latin'], ['get', 'ref']], 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 11, 16, 13, 19, 15.5], 'text-max-angle': 30, 'symbol-spacing': 300, 'text-pitch-alignment': 'viewport', 'text-rotation-alignment': 'map', 'text-padding': 6 },
      paint: { 'text-color': dk ? P.txt : blend(P.txt, '#ffffff'), 'text-halo-color': dk ? P.halo : blend(P.halo, '#2c3037'), 'text-halo-width': 1.6 } });
  // the style's own road/rail lines and labels make way for ours (tunnels and footpaths stay)
  for (const l of st.layers) {
    if (l.id.startsWith('nv-')) continue;
    if (l.type === 'symbol' && l['source-layer'] === 'transportation_name') { try { m.setLayoutProperty(l.id, 'visibility', 'none'); } catch (e) {} }
    if (l.type === 'line' && l['source-layer'] === 'transportation' && !/tunnel|path|pier|ferry|aerial|cable/i.test(l.id)) { try { m.setLayerZoomRange(l.id, l.minzoom || 0, 13.4); } catch (e) {} }
  }
  NV.roadLat = lat;
}

/* real lane counts: the `lanes` tags of OpenStreetMap ways along the route, fetched from Overpass in 20 km pieces as you drive.
   Roads with a tag are drawn with exactly that many lanes (and the right split between directions); the banner uses the count too. */
NV.osm = new Map(); NV.osmBr = [];
function nvOsmLanes(w) {
  const t = w.tags || {}, L = parseInt(t.lanes, 10); if (!(L >= 1 && L <= 12)) return null;
  const hw = t.highway || '', ow = /^(yes|1|-1|true)$/.test(t.oneway || '') || /^motorway/.test(hw) || t.junction === 'roundabout' || /_link$/.test(hw) && t.oneway !== 'no';
  let fw = ow ? L : parseInt(t['lanes:forward'], 10); if (!ow && !(fw >= 0 && fw <= L)) { const bw = parseInt(t['lanes:backward'], 10); fw = bw >= 0 && bw <= L ? L - bw : Math.ceil(L / 2); }
  return { L, fw, ow };
}
async function nvLanesFetch(s0) {
  const R = NV.R; if (!R || NV.laneBusy || typeof overpass !== 'function') return; const s1 = Math.min(R.len, s0 + 20000); if ((R.laneTo || 0) >= s1 - 1) return;
  NV.laneBusy = true; const from = Math.max(R.laneTo || 0, s0 - 300), pts = [];
  for (let s = from; s < s1; s += 120) pts.push(rPoint(R, s).p); pts.push(rPoint(R, s1).p);
  const q = `[out:json][timeout:30];way(around:25,${pts.map(p => p[1].toFixed(5) + ',' + p[0].toFixed(5)).join(',')})["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street)(_link)?$"]["lanes"];out tags geom;`;
  let j = null; try { j = await overpass(q); } catch (e) {} NV.laneBusy = false;
  if (!j || NV.R !== R) return; R.laneTo = s1;
  for (const w of j.elements || []) {
    if (!w.geometry || NV.osm.has(w.id)) continue; const ln = nvOsmLanes(w); if (!ln) continue;
    const co = w.geometry.map(g => [g.lon, g.lat]), br = w.tags.bridge && w.tags.bridge !== 'no', tu = w.tags.tunnel && w.tags.tunnel !== 'no';
    NV.osm.set(w.id, { co, ...ln, br, tu, name: w.tags.name || '' });
    if (br) for (let i = 0; i < co.length - 1; i++) NV.osmBr.push({ a: co[i], b: co[i + 1], brg: nBrg(co[i], co[i + 1]), L: ln.L });
  }
  nvLaneIndex(R); nvDrawOsm(); if (NV.bridges.size) nvDrawBridges();
}
function nvLaneIndex(R) { // lane count of the road under the route every 25 m
  R.laneAt = R.laneAt || []; const segs = [];
  for (const w of NV.osm.values()) if (!w.tu) for (let i = 0; i < w.co.length - 1; i++) segs.push([w.co[i], w.co[i + 1], w]);
  for (let s = 0, k = 0; s <= (R.laneTo || 0); s += 25, k++) {
    if (R.laneAt[k]) continue; const p = rPoint(R, s).p, rb = rBrgAt(R, s); let best = null, bb = 0, bd = 9;
    for (const [a, b, w] of segs) { if (p[1] < Math.min(a[1], b[1]) - 3e-4 || p[1] > Math.max(a[1], b[1]) + 3e-4 || p[0] < Math.min(a[0], b[0]) - 3e-4 || p[0] > Math.max(a[0], b[0]) + 3e-4) continue; const r = nProj(p, a, b); if (r.d < bd) { const sb = nBrg(a, b); if (angDiff(sb, rb) < 30 || (!w.ow && angDiff(sb, (rb + 180) % 360) < 30)) { bd = r.d; best = w; bb = sb; } } }
    if (best) R.laneAt[k] = { n: best.ow ? best.L : (angDiff(bb, rb) < 90 ? best.fw : best.L - best.fw) || best.L, L: best.L }; // two-way: only the lanes in our direction
  }
}
const nvLaneInfo = s => { const R = NV.R; return R && R.laneAt ? R.laneAt[Math.round(s / 25)] || null : null; };
const nvLanesHere = s => { const i = nvLaneInfo(s); return i ? i.n : 0; };
function nvDrawOsm() {
  const m = NV.map; if (!m || !m.getSource('nv-osm')) return;
  m.getSource('nv-osm').setData({ type: 'FeatureCollection', features: [...NV.osm.values()].filter(w => !w.br && !w.tu).map(w => ({ type: 'Feature', properties: { L: w.L, fw: w.fw, ow: w.ow ? 1 : 0, W: w.L * LANE_M + 1 }, geometry: { type: 'LineString', coordinates: w.co } })) });
}
function nvOsmLayers(m, add, before) { // same look as the estimated roads, but lane count and direction split from the OSM tags
  const lat = m.getCenter().lat, k = 1 / (78271.52 * Math.cos(lat * DEG));
  const px = (e, a = 0) => ['interpolate', ['exponential', 2], ['zoom'], 12, ['+', ['*', e, k * 2 ** 12], a], 22, ['+', ['*', e, k * 2 ** 22], a]];
  const mark = ['interpolate', ['exponential', 2], ['zoom'], 16, 1, 19, 2.6], W = ['get', 'W'], dk = nvDark();
  const op = ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16.6, 1], wc = dk ? '#d9d9d2' : '#fbfbf6', yc = dk ? '#d6a62b' : '#f2c230';
  add({ id: 'nv-o-road', type: 'line', source: 'nv-osm', minzoom: 15.6, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': dk ? '#30353d' : '#6b727c', 'line-width': px(W), 'line-opacity': op } }, before);
  add({ id: 'nv-o-kerb', type: 'line', source: 'nv-osm', minzoom: 15.8, paint: { 'line-color': wc, 'line-width': mark, 'line-gap-width': px(['-', W, 1.1]) } }, before);
  add({ id: 'nv-o-med', type: 'line', source: 'nv-osm', minzoom: 15.8, filter: ['all', ['==', ['get', 'ow'], 1], ['>=', ['get', 'L'], 2]], paint: { 'line-color': yc, 'line-width': mark, 'line-offset': px(['-', ['/', W, 2], .55]) } }, before);
  for (let i = 1; i <= 8; i++) { // divider i: i lanes in from the left kerb of the way's direction; the forward/backward split is the yellow centre line
    const off = px(['-', ['*', i, LANE_M], ['/', ['-', W, 1], 2]]);
    add({ id: 'nv-o-y' + i, type: 'line', source: 'nv-osm', minzoom: 15.8, filter: ['all', ['==', ['get', 'ow'], 0], ['==', ['get', 'fw'], i], ['>', ['get', 'L'], i]], paint: { 'line-color': yc, 'line-width': mark, 'line-offset': off } }, before);
    add({ id: 'nv-o-w' + i, type: 'line', source: 'nv-osm', minzoom: 16, filter: ['all', ['>', ['get', 'L'], i], ['any', ['==', ['get', 'ow'], 1], ['!=', ['get', 'fw'], i]]], paint: { 'line-color': wc, 'line-width': mark, 'line-dasharray': [3, 4], 'line-offset': off, 'line-opacity': .9 } }, before);
  }
}

/* real surroundings: satellite photos under the street names, POIs and 3D buildings (hybrid), or the plain street map */
const NV_SAT = ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'];
function nvSat() {
  const m = NV.map; if (!m || !m.getStyle()) return; const ls = m.getStyle().layers;
  if (!NV.sat) { if (m.getLayer('nv-sat')) m.removeLayer('nv-sat'); }
  else if (!m.getLayer('nv-sat')) {
    if (!m.getSource('nv-sat')) m.addSource('nv-sat', { type: 'raster', tiles: NV_SAT, tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' });
    const before = (ls.find(l => (l.type === 'line' && /road|highway|transport|tunnel|bridge|street/i.test(l.id + (l['source-layer'] || ''))) || l.type === 'fill-extrusion' || l.type === 'symbol' || l.id.startsWith('nv-')) || {}).id;
    m.addLayer({ id: 'nv-sat', type: 'raster', source: 'nv-sat', paint: { 'raster-opacity': 1, 'raster-saturation': -.05, 'raster-contrast': .05, 'raster-fade-duration': 150 } }, before);
  }
  const o = NV.sat ? .55 : 1;
  for (const l of ls) if (/^nv-road-(edge|f-)/.test(l.id) && l.id !== 'nv-road-edge-br') m.setPaintProperty(l.id, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 12.6, 0, 13.4, o]);
  for (const id of ['nv-road-br', 'nv-road-edge-br']) if (m.getLayer(id)) m.setPaintProperty(id, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 12.6, 0, 13.4, o, 14.4, o, 15, 0]);
  for (const id of ['nv-o-road']) if (m.getLayer(id)) m.setPaintProperty(id, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16.6, NV.sat ? .55 : 1]);
  // on photos, minor road fills are drawn see-through so the real streets show; major roads and names stay
  for (const l of ls) if (l.type === 'line' && /minor|service|track|path/i.test(l.id)) { try { m.setPaintProperty(l.id, 'line-opacity', NV.sat ? .35 : 1); } catch (e) {} }
  const b = $('navsat'); if (b) { b.setAttribute('aria-pressed', String(!!NV.sat)); b.title = b.ariaLabel = NV.sat ? 'แผนที่ถนน' : 'ภาพดาวเทียม'; }
}

/* ---------- setup sheet ---------- */
function nvMsg(t, err) { const e = $('navmsg'); e.textContent = t || ''; e.className = 'navmsg' + (err ? ' err' : ''); }
function nvPicker(inp, ul, w) {
  let items = [];
  const draw = () => { ul.innerHTML = items.map((it, i) => itemRow(it, i, -1)).join(''); ul.hidden = !items.length; };
  inp.addEventListener('input', () => { NV[w] = null; const q = inp.value.trim(); if (!q) { items = w === 'from' ? [{ t: 'gps', name: 'ตำแหน่งของฉัน', sub: 'ใช้ GPS ของเครื่อง' }] : []; draw(); return; } searchAll(q, r => { items = (w === 'from' ? [{ t: 'gps', name: 'ตำแหน่งของฉัน', sub: 'ใช้ GPS ของเครื่อง' }] : []).concat(r); draw(); }, 4); });
  inp.addEventListener('focus', () => { if (w === 'from' && !inp.value) { items = [{ t: 'gps', name: 'ตำแหน่งของฉัน', sub: 'ใช้ GPS ของเครื่อง' }]; draw(); } });
  inp.addEventListener('blur', () => setTimeout(() => { ul.hidden = true; }, 180));
  ul.addEventListener('mousedown', e => e.preventDefault());
  ul.addEventListener('click', e => { const li = e.target.closest('li'); if (!li) return; const it = items[+li.dataset.i]; ul.hidden = true; inp.blur();
    if (it.t === 'gps') { NV[w] = null; inp.value = ''; } else { NV[w] = { name: it.name, lat: it.lat, lng: it.lng }; inp.value = it.name; }
    nvPlan(); });
}
ICON.gps = '◎';
function nvGPS() {
  return new Promise(res => { if (!navigator.geolocation) return res(null); navigator.geolocation.getCurrentPosition(p => res({ name: 'ตำแหน่งของฉัน', lat: p.coords.latitude, lng: p.coords.longitude, gps: true }), () => res(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 }); });
}
let nvSeq = 0;
async function nvPlan() {
  const seq = ++nvSeq; $('navroute').innerHTML = ''; $('navbtns').hidden = true; NV.R = null; nvDrawRoute();
  if (!NV.to) { nvMsg('เลือกปลายทาง แล้วระบบจะหาเส้นทางให้'); return; }
  nvMsg('กำลังหาเส้นทาง…');
  let from = NV.from; if (!from) { from = await nvGPS(); if (!from) { nvMsg('อ่านตำแหน่ง GPS ไม่ได้ — อนุญาตการเข้าถึงตำแหน่ง หรือพิมพ์ต้นทางเอง', true); return; } NV.gpsFrom = from; }
  if (!(await nvEnsureMap())) return;
  const rt = await nvFetchRoute(from, NV.to); if (seq !== nvSeq) return;
  if (!rt) { nvMsg('หาเส้นทางไม่สำเร็จ (เซิร์ฟเวอร์ OSRM ไม่ตอบ) ลองอีกครั้ง', true); return; }
  nvMsg(rt.loose ? 'หาเส้นทางเลี่ยงทางด่วน/มอเตอร์เวย์ไม่ได้ เส้นทางนี้อาจผ่านทางที่มอเตอร์ไซค์ห้ามขึ้น ระวังด้วย' : ''); NV.R = nvBuild(rt); NV.R.from = from; NV.bridges.size && nvMatchBridges();
  nvDrawRoute(); nvOverview(); nvDest(); nvSheet(); $('navbtns').hidden = false;
  setTimeout(nvScanBridges, 1500); nvLanesFetch(0);
}
function nvFacts() {
  const R = NV.R, e = $('nvfacts'); if (!R || !e) return; const f = [];
  const nx = R.steps.filter(s => !/depart|arrive|new name|continue/.test(s.type)).length;
  f.push(`<span>↱ ${nx} จุดเลี้ยว</span>`, `<span>✛ ${R.xs.filter(x => x.n >= 3).length} ทางแยก</span>`);
  if (R.bridgeOn.length) f.push(`<span>🌉 ขึ้นสะพาน ${R.bridgeOn.length}</span>`);
  if (R.under.length) f.push(`<span>⤵ ลอดใต้สะพาน ${R.under.length}</span>`);
  if (R.tunnels.length || (R.tunOn || []).length) f.push(`<span>🚇 อุโมงค์/ทางลอด ${mergeIv(R.tunnels.concat((R.tunOn || []).map(b => [b.s0, b.s1]))).length}</span>`);
  if (R.tolls.length) f.push(`<span>💳 ทางด่วน/เก็บเงิน</span>`);
  e.innerHTML = f.join('');
}
function nvSheet() {
  const R = NV.R, big = [...R.steps].filter(s => s.name).sort((a, b) => b.len - a.len).slice(0, 2).map(s => s.name);
  $('navroute').innerHTML = `<div class="nvsum"><span class="t">${fmtDur(R.dur)}</span><span class="d">${fmtD(R.len)} · ถึง ${nvClock(R.dur)} น.</span>${R.tm === 'moto' ? '<span class="via">🛵 เลี่ยงทางด่วนและมอเตอร์เวย์ (มอเตอร์ไซค์ห้ามขึ้น)</span>' : ''}${big.length ? `<span class="via">ผ่าน ${big.map(esc).join(' และ ')}</span>` : ''}</div>
    <div class="nvfacts" id="nvfacts"></div>
    <ol class="nvsteps">${R.steps.map((s, i) => `<li data-i="${i}">${arrowSVG(stepAng(s), 26, 2.4)}<span>${esc(s.text)}${s.ints.length > 2 ? `<em>ผ่าน ${s.ints.length - 1} ทางแยก</em>` : ''}</span><small>${s.len > 0 && s.type !== 'arrive' ? fmtD(s.len) : ''}</small></li>`).join('')}</ol>`;
  nvFacts();
}
function nvDest() {
  if (NV.destMk) NV.destMk.remove(); const e = document.createElement('div'); e.className = 'dpin'; e.innerHTML = '<span></span>'; e.style.cssText = 'width:30px;height:40px';
  NV.destMk = new maplibregl.Marker({ element: e, anchor: 'bottom' }).setLngLat([NV.to.lng, NV.to.lat]).addTo(NV.map);
}
function nvOverview(fromS) {
  const R = NV.R; if (!R || !NV.map) return; const b = new maplibregl.LngLatBounds(); rSlice(R, fromS || 0, R.len).forEach(p => b.extend(p));
  const mob = innerWidth < 900, pad = mob ? { top: 60, bottom: NV.on ? 140 : innerHeight * .62, left: 30, right: 30 } : { top: 60, bottom: 60, left: NV.on ? 60 : 470, right: 60 };
  NV.map.fitBounds(b, { padding: pad, pitch: NV.on ? 40 : 45, bearing: 0, duration: 900, maxZoom: 17 });
}

/* ---------- open / close ---------- */
async function openNav(pre) {
  pre = pre || {};
  $('nav').hidden = false; document.body.style.overflow = 'hidden'; nvMsg('');
  if (pre.to !== undefined) { NV.to = pre.to; $('navto').value = pre.to ? pre.to.name : ''; }
  if (pre.from !== undefined) { NV.from = pre.from; $('navfrom').value = pre.from ? pre.from.name : ''; }
  const ok = await nvEnsureMap(); if (!ok) return;
  nvApplyMode(); nvModeBtn(); nvTmBtns();
  NV.map.resize();
  if (NV.to && (!NV.R || pre.to !== undefined || pre.from !== undefined)) nvPlan(); else if (!NV.to) { nvMsg('เลือกปลายทาง แล้วระบบจะหาเส้นทางให้'); setTimeout(() => $('navto').focus(), 50); }
}
function closeNav() { nvStop(); $('nav').hidden = true; document.body.style.overflow = ''; }
function planEnds() { // the planner's choices, as navigation ends
  const pt = w => { const p = st[w + 'Pt'], id = st[w]; if (p) return p.kind === 'gps' ? null : { name: p.name, lat: p.lat, lng: p.lng }; if (id) { const q = placeLL(id); return { name: 'สถานี' + PLBY[id].th, lat: q.lat, lng: q.lng }; } return undefined; };
  const o = {}, t = pt('to'), f = pt('from'); if (t !== undefined) o.to = t; if (f !== undefined) o.from = f; else if (t !== undefined) o.from = null; return o;
}

/* ---------- driving ---------- */
function nvStart(sim) {
  const R = NV.R; if (!R) return;
  NV.on = true; NV.sim = sim; NV.paused = false; NV.s = 0; NV.dispS = 0; NV.off = 0; NV.said = new Set(); NV.lvl = {}; NV.bannerStep = -1; NV.follow = true; NV.kmh = 0; NV.pos = R.co[0]; NV.brg = rBrgAt(R, 0);
  $('nav').classList.add('driving'); $('navarrive').hidden = true; $('navdemo').hidden = !sim; $('navspd').textContent = NV.simSpd + '×'; $('navpause').textContent = '❚❚';
  $('navrec').hidden = true; nvMuteBtn();
  if (!sim) {
    if (!navigator.geolocation) { nvToast('เครื่องนี้อ่าน GPS ไม่ได้ จึงเปลี่ยนเป็นการจำลองขับ'); return nvStart(true); }
    NV.watch = navigator.geolocation.watchPosition(nvFix, err => nvToast(err.code === 1 ? 'ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง' : 'กำลังรอสัญญาณ GPS…'), { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    try { navigator.wakeLock && navigator.wakeLock.request('screen').then(l => { NV.wake = l; }).catch(() => {}); } catch (e) {}
  }
  nvSpeak('เริ่มนำทาง ' + R.steps[0].text);
  NV.map.easeTo({ center: R.co[0], zoom: 18.6, pitch: 64, bearing: NV.brg, padding: nvPad(), duration: 1200 });
  NV.last = performance.now(); cancelAnimationFrame(NV.raf); NV.raf = requestAnimationFrame(nvTick);
  nvDrawRoute(); nvBanner(true);
}
function nvStop() {
  NV3.cur = null; if (NV.map) NV.map.triggerRepaint();
  NV.on = false; cancelAnimationFrame(NV.raf); if (NV.watch != null) navigator.geolocation.clearWatch(NV.watch); NV.watch = null;
  try { NV.wake && NV.wake.release(); } catch (e) {} NV.wake = null; try { speechSynthesis.cancel(); } catch (e) {}
  $('nav').classList.remove('driving'); $('navctx').hidden = true; $('navdemo').hidden = true;
  if (NV.map && NV.map.getSource('nv-car')) { NV.map.getSource('nv-car').setData(nvEmpty); NV.map.getSource('nv-halo').setData(nvEmpty); }
  if (NV.R) { nvDrawRoute(); nvOverview(); }
}
const nvPad = () => { const h = NV.map ? NV.map.getContainer().clientHeight : innerHeight; return { top: Math.round(h * .42), bottom: 90, left: 0, right: 0 }; };
function nvFix(pos) {
  const R = NV.R; if (!R || !NV.on || NV.sim) return;
  const c = pos.coords, p = [c.longitude, c.latitude]; NV.kmh = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : NV.kmh; NV.fix = { p, acc: c.accuracy || 30, hd: c.heading };
  const sn = rSnap(R, p, NV.s > 0 ? NV.s : null, 120, 2500), tol = Math.max(35, Math.min(80, (c.accuracy || 20) * 1.3));
  if (sn.d <= tol) { NV.off = 0; NV.s = Math.max(NV.s - 30, sn.s); NV.offPos = null; }
  else { NV.off++; NV.offPos = p; if (NV.off >= 3 && !NV.rerouting) nvReroute(p); }
}
async function nvReroute(p) {
  NV.rerouting = true; nvToast('ออกนอกเส้นทาง กำลังหาเส้นทางใหม่…'); nvSpeak('กำลังคำนวณเส้นทางใหม่');
  const rt = await nvFetchRoute({ lat: p[1], lng: p[0] }, NV.to); NV.rerouting = false;
  if (!rt || !NV.on) return; NV.R = nvBuild(rt); NV.s = 0; NV.dispS = 0; NV.off = 0; NV.said = new Set(); NV.lvl = {}; NV.bannerStep = -1; nvMatchBridges(); nvLaneIndex(NV.R); nvDrawRoute(); nvBanner(true); nvLanesFetch(0);
}
function nvTick(t) {
  if (!NV.on) return; const R = NV.R, dt = Math.min(.25, (t - NV.last) / 1000); NV.last = t;
  if (NV.sim && !NV.paused) { // simulated driving: cruise, slow down for turns, faster on expressways
    const k = nvNextStep(), toTurn = k >= 0 ? R.steps[k].s - NV.s : 1e9, fast = inIv(R.tolls, NV.s), base = R.tm === 'walk' ? 5 : fast ? 85 : R.tm === 'moto' ? 42 : 48;
    const v = R.tm === 'walk' ? base : base * Math.max(.35, Math.min(1, toTurn / 160)); NV.kmh += (v - NV.kmh) * Math.min(1, dt * 1.5); NV.s = Math.min(R.len, NV.s + NV.kmh / 3.6 * dt * NV.simSpd);
  } else if (NV.sim) NV.kmh = 0;
  NV.dispS += (NV.s - NV.dispS) * Math.min(1, dt * (NV.sim ? 12 : 2.5));
  const onRoute = !NV.offPos, p = onRoute ? nvLanePt(NV.dispS) : NV.offPos, b = onRoute ? rBrgAt(R, NV.dispS) : (NV.fix && NV.fix.hd != null ? NV.fix.hd : NV.brg);
  NV.brg = lerpAng(NV.brg, b, Math.min(1, dt * 3)); NV.pos = p;
  const elev = onRoute ? routeElev(NV.dispS) : 0;
  nvDrawCar(p, NV.brg, elev);
  if (NV.follow) { const k = nvNextStep(), near = k >= 0 && R.steps[k].s - NV.s < 260 && R.steps[k].type !== 'arrive', z = R.tm === 'walk' ? 19.3 : 18.7 - Math.min(1, Math.max(0, (NV.kmh - 40) / 60)) * 1.1 + (near ? .5 : 0); NV.map.jumpTo({ center: p, bearing: NV.brg, pitch: 64, zoom: NV.map.getZoom() + (z - NV.map.getZoom()) * Math.min(1, dt * 1.5), padding: nvPad() }); }
  if (!NV.tr || t - NV.tr > 450) { NV.tr = t; nvDrawRoute(); nvBanner(); nvCtx(); nvHud(); if ((R.laneTo || 0) - NV.s < 5000) nvLanesFetch(NV.s); if (NV.mode === 'auto' && (!NV.modeT || t - NV.modeT > 60000)) { NV.modeT = t; nvApplyMode(); } }
  if (R.len - NV.s < 25) return nvArrive();
  NV.raf = requestAnimationFrame(nvTick);
}
function nvNextStep() { const R = NV.R; if (!R) return -1; for (let i = 0; i < R.steps.length; i++) if (R.steps[i].s > NV.s + 3 && R.steps[i].type !== 'depart') return i; return -1; }
/* ---------- lane-level guidance (the Amap idea: which lane, all the way) ----------
   For any point x on the route: which lane (counted from the left kerb) you should be in, out of how many.
   Sources, best first: OSRM turn-lane data at the next turn; the real lane count (OSM `lanes`) + the turn's side;
   flyovers to stay off; turn-lane data at junctions you go straight through; otherwise a sensible cruising lane. */
const pickLane = (V, mod) => { const sd = sideOf(mod); return sd === 'ซ้าย' ? V[0] : sd === 'ขวา' ? V[V.length - 1] : V[Math.floor((V.length - 1) / 2)]; };
function nvRecLane(x) {
  const R = NV.R; if (!R || R.tm === 'walk') return null; const info = nvLaneInfo(x);
  let st = null; for (const q of R.steps) if (q.s > x + 3 && q.type !== 'depart') { st = q; break; }
  const d = st ? st.s - x : 1e9, sd = st ? sideOf(st.mod) : '', turn = st && sd && (Math.abs(MODA[st.mod] ?? 0) >= 45 || /ramp|fork|end of road/.test(st.type));
  if (st && st.lanes && st.lanes.length && d < 550) { const V = st.lanes.map((l, i) => l.valid ? i : -1).filter(i => i >= 0); if (V.length) return { i: pickLane(V, st.mod), n: st.lanes.length, info, why: 'turn', st, d, V, lanes: st.lanes }; }
  if (!info) return null; const n = info.n;
  if (turn && d < 450 && n >= 2) { const i = sd === 'ซ้าย' ? 0 : n - 1; return { i, n, info, why: 'turn', st, d, V: [i] }; }
  const sk = R.skip.find(q => q.s > x - 10 && q.s - x < 300); if (sk && n >= 2) { const i = sk.side === 'ขวา' ? 0 : n - 1; return { i, n, info, why: 'skip', d: sk.s - x, V: [i] }; }
  const xi = R.xs.find(q => q.s > x && q.s - x < 260 && q.lanes && q.lanes.length); if (xi) { const V = xi.lanes.map((l, i) => l.valid ? i : -1).filter(i => i >= 0); if (V.length) return { i: V[Math.floor((V.length - 1) / 2)], n: xi.lanes.length, info, why: 'cross', d: xi.s - x, V, lanes: xi.lanes }; }
  return n >= 2 ? { i: R.tm === 'moto' ? 0 : Math.floor((n - 1) / 2), n, info, why: 'cruise', V: [...Array(n).keys()] } : null; // motorcycles keep to the left lane
}
function nvLatAt(rl) { // metres right of the route line to the centre of the recommended lane (Thailand: our lanes are the left part of a two-way road)
  if (!rl) return 0; const tot = rl.info ? rl.info.L - rl.info.n + rl.n : rl.n; return -tot * LANE_M / 2 + (rl.i + .5) * LANE_M;
}
function nvLaneLat(s0) { // smoothed lateral offsets every 10 m over the next 1.5 km: lane changes become gentle shifts
  const R = NV.R, a = Math.max(0, s0 - 60), b = Math.min(R.len, s0 + 1500), raw = [];
  for (let x = a; x <= b; x += 10) raw.push(routeElev(x) > .5 || inIv(R.tunnels, x) ? 0 : nvLatAt(nvRecLane(x)));
  let sm = raw; for (let pass = 0; pass < 2; pass++) sm = sm.map((_, i) => { let t = 0, c = 0; for (let j = Math.max(0, i - 4); j <= Math.min(sm.length - 1, i + 4); j++) { t += sm[j]; c++; } return t / c; });
  const n = sm.length; R.lat = { a, b, v: sm.map((v, i) => v * Math.min(1, (n - 1 - i) / 15)) }; // fade back to the centre line at the far end
}
const nvLat = s => { const L = NV.R && NV.R.lat; if (!L || s < L.a || s > L.b) return 0; const f = (s - L.a) / 10, i = Math.floor(f), t = f - i; return (L.v[i] || 0) * (1 - t) + (L.v[i + 1] ?? L.v[i] ?? 0) * t; };
function nvLanePt(s) { const R = NV.R, p = rPoint(R, s).p, d = nvLat(s); if (Math.abs(d) < .05) return p; const b = nBrg(rPoint(R, s - 5).p, rPoint(R, s + 5).p) + 90; return offLL(p, Math.sin(b * DEG) * d, Math.cos(b * DEG) * d); }
function nvLaneLine(a, b) { // route between a and b, drawn in the recommended lane where we know it
  const L = NV.R.lat; if (!L || b < L.a || a > L.b) return rSlice(NV.R, a, b);
  const out = a < L.a ? rSlice(NV.R, a, L.a) : []; for (let x = Math.max(a, L.a); x < Math.min(b, L.b); x += 6) out.push(nvLanePt(x)); out.push(nvLanePt(Math.min(b, L.b)));
  if (b > L.b) out.push(...rSlice(NV.R, L.b, b).slice(1)); return out;
}
function laneBar(lanes, want, rec, note, onc = 0) {
  const back = onc > 0 ? '<b class="ydiv" aria-hidden="true"></b>' + Array.from({ length: Math.min(4, onc) }, () => `<i class="onc" title="เลนสวนทาง">${arrowSVG(0, 28, 2.2, 'style="transform:rotate(180deg)"')}</i>`).join('') : '';
  return lanes.map((l, i) => { const inds = l.indications && l.indications.length ? l.indications : ['straight'];
    return `<i class="${l.valid ? 'on' : ''}${i === rec ? ' rec' : ''}">${inds.slice(0, 3).map((d, k) => arrowSVG(MODA[d] ?? 0, 28, l.valid && (MODA[d] ?? 0) === want ? 3 : 2.2, k ? 'style="position:absolute"' : '')).join('')}</i>`; }).join('') + back + (note ? `<span class="lnote">${note}</span>` : '');
}
function nvLanesHTML() { // the lane bar for the next turn or junction, with the lane to use marked
  const rl = nvRecLane(NV.s); if (!rl || rl.why === 'cruise' || rl.d > 900) return '';
  const want = rl.st ? MODA[rl.st.mod] ?? 0 : 0, onc = rl.info ? Math.max(0, rl.info.L - rl.info.n) : 0;
  if (rl.lanes) return laneBar(rl.lanes, want, rl.i, rl.why === 'cross' ? `ผ่านแยกข้างหน้า (อีก ${fmtD(rl.d)}) · ใช้เลน ${rl.i + 1} จากซ้าย` : '', onc);
  const ind = rl.why === 'turn' && rl.st ? rl.st.mod : 'straight';
  const lanes = Array.from({ length: rl.n }, (_, i) => ({ indications: [rl.V.includes(i) ? ind : 'straight'], valid: rl.V.includes(i) }));
  return laneBar(lanes, want, rl.i, onc ? `ฝั่งเรา ${rl.n} เลน · สวนทาง ${onc} เลน (OpenStreetMap)` : `ถนนนี้ ${rl.n} เลน (ข้อมูล OpenStreetMap)`, onc);
}
function nvLaneHint() { // one plain sentence: which lane, and why
  if (NV.R.tm === 'walk') return '';
  const rl = nvRecLane(NV.s);
  if (!rl) { // lane count unknown: still say which side to keep, like a co-driver would
    const k = nvNextStep(), st = k >= 0 && NV.R.steps[k]; if (!st || st.s - NV.s > 600 || st.type === 'arrive') return '';
    const sd = sideOf(st.mod), a = Math.abs(MODA[st.mod] ?? 0);
    if (/ramp|fork/.test(st.type) && sd) return `⇢ ชิดเลน${sd}ไว้ เพื่อ${st.type === 'off ramp' ? 'ลงทางออก' : st.type === 'on ramp' ? 'ขึ้นทางลาด' : 'แยก' + sd}`;
    return a >= 45 && sd ? `⇢ เตรียมเข้าเลน${sd}สุด` : '';
  }
  const pos = rl.n === 1 ? 'เลนเดียว' : rl.i === 0 ? 'เลนซ้ายสุด' : rl.i === rl.n - 1 ? 'เลนขวาสุด' : `เลนที่ ${rl.i + 1} จากซ้าย`;
  if (rl.why === 'turn') return `⇢ อยู่${pos} (จาก ${rl.n} เลน) เพื่อ${rl.st ? rl.st.text.split(' เข้า ')[0] : 'เลี้ยว'}`;
  if (rl.why === 'skip') return `⇢ อยู่${pos} ไม่ต้องขึ้นสะพาน`;
  if (rl.why === 'cross') return `⇢ ตรงไปผ่านแยก ใช้${pos}`;
  const onc = rl.info ? rl.info.L - rl.info.n : 0, rd = onc > 0 ? `ฝั่งเรา ${rl.n} เลน (ขวาของเส้นเหลืองเป็นเลนสวนทาง ${onc} เลน)` : `ถนนนี้ ${rl.n} เลน`;
  return rl.n >= 2 ? `${rd} · ${NV.R.tm === 'moto' ? 'มอเตอร์ไซค์ชิดซ้าย ใช้' : 'แนะนำ'}${pos}` : onc > 0 ? `${rd} · ห้ามแซงล้ำเส้นเหลือง` : '';
}
function nvBanner(force) {
  const R = NV.R, k = nvNextStep(); if (!R) return; const st = k >= 0 ? R.steps[k] : R.steps[R.steps.length - 1], dist = Math.max(0, st.s - NV.s);
  $('nbic').innerHTML = arrowSVG(stepAng(st), 58, 2.8);
  $('nbdist').innerHTML = fmtDParts(dist);
  const ahead = k > 0 ? R.steps[k - 1].ints.filter(x => x.s > NV.s + 10 && x.s < st.s - 10 && x.n >= 3).length : 0;
  $('nbtext').textContent = (ahead >= 1 && ahead <= 3 && dist < 700 ? `ผ่าน ${ahead} แยก แล้ว` : '') + st.text;
  const lh = nvLanesHTML(); if (force || lh !== NV.laneHTML) { $('nblanes').innerHTML = lh; NV.laneHTML = lh; }
  $('nblanehint').textContent = nvLaneHint();
  const nx = R.steps[k + 1]; $('nbnext').innerHTML = nx && k >= 0 && nx.s - st.s < 400 ? `จากนั้น ${arrowSVG(stepAng(nx), 22, 2.6)} <span>${esc(nx.text)}</span>` : '';
  NV.bannerStep = k;
  document.documentElement.style.setProperty('--bannerH', $('navban').offsetHeight + 'px');
  // voice prompts
  if (k >= 0) { // voice: once far ahead (long stretches only), once near, once at the turn
    const spd = Math.max(8, NV.kmh / 3.6), stretch = st.s - (R.steps[k - 1] || { s: 0 }).s;
    const lvl = dist <= Math.max(35, spd * 4) ? 3 : dist <= Math.max(250, spd * 14) ? 2 : dist <= 1000 && stretch > 1400 ? 1 : 0;
    if (lvl > (NV.lvl[k] || 0)) { NV.lvl[k] = lvl; nvSpeak(lvl === 3 ? st.text : 'อีก ' + fmtD(dist).replace('ม.', 'เมตร').replace('กม.', 'กิโลเมตร') + ' ' + st.text); }
  }
}
function nvCtx() { // bridges, underpasses, tunnels and flyovers we should not take
  if (performance.now() < (NV.toastUntil || 0)) return;
  const R = NV.R, s = NV.s, e = $('navctx'); const evs = [];
  for (const b of R.bridgeOn) { if (s >= b.s0 && s <= b.s1) evs.push({ d: 0, ic: '🌉', c: '#0F6E4A', t: 'กำลังวิ่งบนสะพาน', sub: 'อีก ' + fmtD(b.s1 - s) + ' ลงสะพาน' }); else if (b.s0 > s && b.s0 - s < 500) evs.push({ d: b.s0 - s, ic: '🌉', c: '#1A66E0', t: 'อีก ' + fmtD(b.s0 - s) + ' ขึ้นสะพาน', sub: 'อยู่เลนที่ขึ้นสะพาน ตามป้ายบอกทาง', say: 'ขึ้นสะพาน' }); }
  for (const u of R.under) if (u.s > s && u.s - s < 300) evs.push({ d: u.s - s, ic: '⤵', c: '#6B4FBB', t: u.rail ? 'ลอดใต้ทางรถไฟฟ้า' : 'ลอดใต้สะพาน', sub: 'อีก ' + fmtD(u.s - s) + ' · ไม่ต้องขึ้นสะพาน' });
  for (const k of R.skip) if (k.s > s - 20 && k.s - s < 450) evs.push({ d: k.s - s, ic: '⇣', c: '#C2410C', t: 'ไม่ต้องขึ้นสะพาน', sub: `ใช้ทางราบ ชิด${k.side === 'ขวา' ? 'ซ้าย' : 'ขวา'}ไว้ (สะพานอยู่ทาง${k.side})`, say: `ไม่ต้องขึ้นสะพาน ใช้ทางราบ ชิด${k.side === 'ขวา' ? 'ซ้าย' : 'ขวา'}ไว้` });
  for (const v of mergeIv(R.tunnels.concat((R.tunOn || []).map(b => [b.s0, b.s1])))) { if (s >= v[0] && s <= v[1]) evs.push({ d: 0, ic: '🚇', c: '#334155', t: 'อยู่ในอุโมงค์/ทางลอด', sub: 'สัญญาณ GPS อาจขาดช่วง' }); else if (v[0] > s && v[0] - s < 400) evs.push({ d: v[0] - s, ic: '🚇', c: '#334155', t: 'อีก ' + fmtD(v[0] - s) + ' ลงทางลอด/อุโมงค์', sub: 'ใช้เลนลงทางลอด', say: 'ลงทางลอด' }); }
  evs.sort((a, b) => a.d - b.d); const ev = evs[0];
  if (!ev) { e.hidden = true; return; }
  e.hidden = false; e.style.setProperty('--c', ev.c); e.innerHTML = `<i>${ev.ic}</i><span>${esc(ev.t)}<small>${esc(ev.sub)}</small></span>`;
  if (ev.say) { const id = 'ctx' + Math.round(s + ev.d); if (!NV.said.has(id) && ev.d < 320) { NV.said.add(id); nvSpeak(ev.say); } }
}
function nvHud() {
  const R = NV.R, k = nvNextStep(), left = R.len - NV.s; let sec = 0;
  if (k > 0) { const cur = R.steps[k - 1]; sec = cur.len ? cur.dur * Math.max(0, Math.min(1, (R.steps[k].s - NV.s) / cur.len)) : 0; for (let i = k; i < R.steps.length; i++) sec += R.steps[i].dur; } else sec = R.dur * left / R.len;
  $('navtime').textContent = fmtDur(sec); $('navinfo').textContent = `${fmtD(left)} · ถึง ${nvClock(sec)} น.`;
  $('navprog').style.width = (100 * NV.s / R.len).toFixed(1) + '%'; $('navkmh').textContent = Math.round(NV.kmh);
}
function nvArrive() {
  NV.on = false; cancelAnimationFrame(NV.raf); if (NV.watch != null) navigator.geolocation.clearWatch(NV.watch); NV.watch = null;
  nvSpeak('ถึงจุดหมายแล้ว'); $('navarrname').textContent = NV.to ? NV.to.name : ''; $('navarrive').hidden = false; $('navctx').hidden = true; $('navdemo').hidden = true;
}
function nvFollow(on) { NV.follow = on; $('navrec').hidden = on; if (on && NV.pos) NV.map.easeTo({ center: NV.pos, zoom: 18.6, pitch: 64, bearing: NV.brg, padding: nvPad(), duration: 700 }); }
let nvToastT = 0;
function nvToast(t) { const e = $('navctx'); e.hidden = false; e.style.setProperty('--c', '#334155'); e.innerHTML = `<i>ℹ</i><span>${esc(t)}</span>`; NV.toastUntil = performance.now() + 4000; clearTimeout(nvToastT); nvToastT = setTimeout(() => { if (!NV.on) e.hidden = true; }, 4000); }
let nvVoice = null;
function nvSpeak(t) {
  if (NV.muted || !window.speechSynthesis) return;
  try { if (!nvVoice) nvVoice = speechSynthesis.getVoices().find(v => /^th/i.test(v.lang)) || null; const u = new SpeechSynthesisUtterance(t); u.lang = 'th-TH'; if (nvVoice) u.voice = nvVoice; u.rate = 1.02; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
}
function nvMuteBtn() { $('navmute').textContent = NV.muted ? '🔇' : '🔊'; $('navmute').setAttribute('aria-pressed', String(NV.muted)); }

/* ---------- wiring ---------- */
nvPicker($('navfrom'), $('navfromList'), 'from'); nvPicker($('navto'), $('navtoList'), 'to');
$('navclose').onclick = closeNav;
$('navgo').onclick = () => nvStart(false);
$('navsim').onclick = () => nvStart(true);
$('navend').onclick = nvStop;
$('navdone').onclick = () => { $('navarrive').hidden = true; nvStop(); };
$('navover').onclick = () => { if (!NV.on) return nvOverview(); nvFollow(false); nvOverview(NV.s); };
$('navrec').onclick = () => nvFollow(true);
$('navnight').onclick = () => { NV.mode = { auto: 'day', day: 'night', night: 'auto' }[NV.mode]; try { localStorage.setItem('nav-night', NV.mode); } catch (e) {} nvModeBtn(); nvApplyMode(); nvToast('โหมดแผนที่: ' + NV_MODES[NV.mode][0]); };
function nvTmBtns() { document.querySelectorAll('#navtm [data-tm]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tm === NV.tm))); }
$('navtm').onclick = e => { const b = e.target.closest('[data-tm]'); if (!b || NV.on || b.dataset.tm === NV.tm) return; NV.tm = b.dataset.tm; try { localStorage.setItem('nav-tm', NV.tm); } catch (x) {} nvTmBtns(); if (NV.to) nvPlan(); };
nvModeBtn(); nvTmBtns();
$('navsat').onclick = () => { NV.sat = !NV.sat; try { localStorage.setItem('nav-sat', NV.sat ? '1' : '0'); } catch (e) {} nvSat(); };
$('navmute').onclick = () => { NV.muted = !NV.muted; try { localStorage.setItem('nav-mute', NV.muted ? '1' : '0'); } catch (e) {} if (NV.muted) try { speechSynthesis.cancel(); } catch (e) {} nvMuteBtn(); };
$('navspd').onclick = () => { NV.simSpd = { 1: 2, 2: 4, 4: 8, 8: 1 }[NV.simSpd]; $('navspd').textContent = NV.simSpd + '×'; };
$('navpause').onclick = () => { NV.paused = !NV.paused; $('navpause').textContent = NV.paused ? '▶' : '❚❚'; };
$('navlist').onclick = () => { // show the remaining turn list in the setup sheet over the map
  nvFollow(false); $('nav').classList.remove('driving'); $('navsetup').scrollTop = 0;
  const back = document.createElement('button'); back.className = 'btn primary big'; back.textContent = '← กลับไปนำทาง'; back.type = 'button'; back.style.width = '100%';
  back.onclick = () => { back.remove(); $('navbtns').hidden = false; $('nav').classList.add('driving'); nvFollow(true); };
  $('navbtns').hidden = true; $('navsetup').appendChild(back);
};
$('navroute').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (!li || !NV.R) return; const s = NV.R.steps[+li.dataset.i].s; NV.map.easeTo({ center: rPoint(NV.R, s).p, zoom: 17.5, pitch: 60, bearing: rBrgAt(NV.R, s), duration: 900 }); });
$('navbtn').onclick = () => openNav(planEnds());
$('tabNav').onclick = () => openNav(planEnds());
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('nav').hidden && !NV.on) closeNav(); });
addEventListener('resize', () => { if (NV.map && !$('nav').hidden) NV.map.resize(); });
/* planner shortcuts: "my location" as origin, drive instead, quick actions in the empty state */
function useMyLocation() {
  if (!navigator.geolocation) return;
  $('from').value = 'กำลังอ่านตำแหน่ง…';
  navigator.geolocation.getCurrentPosition(p => setEnd('from', { pt: { kind: 'gps', name: 'ตำแหน่งปัจจุบัน', lat: p.coords.latitude, lng: p.coords.longitude } }, false),
    () => { $('from').value = ''; $('from').placeholder = 'อ่านตำแหน่งไม่ได้ — พิมพ์ต้นทางเอง'; }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}
$('locbtn').onclick = useMyLocation;
$('results').addEventListener('click', e => {
  const q = e.target.closest('[data-quick]'); if (q) { if (q.dataset.quick === 'gps') { useMyLocation(); $('to').focus(); } else openNav(planEnds()); }
  if (e.target.closest('[data-drive]')) openNav(planEnds());
});
if (!TILES) { $('navbtn').hidden = true; $('tabNav').hidden = true; document.body.classList.add('nonav'); }
