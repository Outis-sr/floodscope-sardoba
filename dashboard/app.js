/* FloodScope Sardoba dashboard. Display only: every number shown here was computed
   by run_pipeline.py in EPSG:32642 and is read from data/data.js. */
(function () {
  'use strict';
  const D = window.FLOODSCOPE;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const fmt = (v, d = 0) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

  // One colour, one meaning (map, legend, lists and charts all read from here).
  const C = { high: '#00e5ff', medium: '#2979ff', low: '#ffc107', perm: '#14286e', permLn: '#6f8cff', road: '#ff5a3c',
    crop: '#beff3c', built: '#ff40a0', ctx: '#ffffff', ink: '#04122e' };
  const CAT = {
    correctly_detected_flooding: { label: 'Water in both map and reference', short: 'Agree: water', lg: 'water in both', color: '#00b386', sym: '✓' },
    false_positive: { label: 'Map says water, reference says dry', short: 'False alarm', lg: 'false alarm', color: '#ff8a4c', sym: '✕' },
    missed_flooding: { label: 'Reference says water, map missed it', short: 'Missed', lg: 'missed water', color: '#f0e442', sym: '!' },
    correctly_non_flooded: { label: 'Dry in both map and reference', short: 'Agree: dry', lg: 'dry in both', color: '#aab4c5', sym: '–' },
    uncertain_case: { label: 'Reference itself is unsure', short: 'Reference unsure', lg: 'reference unsure', color: '#cc79a7', sym: '?' },
  };
  const MODE_TIERS = { conservative: ['high'], baseline: ['high', 'medium'], liberal: ['high', 'medium', 'uncertain'] };
  const MODE_NOTE = {
    conservative: 'Lower bound: only where both radar channels dropped to open-water levels.',
    baseline: 'Reported result: high and medium confidence. Water that was already there is excluded.',
    liberal: 'Upper bound: also counts weak evidence. Not the reported result.',
  };
  const tag = (k, t) => `<b>${k}</b><span>${t}</span>`;
  const POST_TAG = { post: tag('After', '5 May 2020 &middot; 01:30 UTC'),
    change: tag('Change', 'Red = signal dropped<br>Cyan = signal rose'),
    sat: tag('Satellite', 'Esri World Imagery<br>Recent, not from May 2020'),
    osm: tag('Streets', 'Current street map<br>Newer than the flood') };
  const BASE_NAME = { post: 'Radar', change: 'Change', sat: 'Satellite', osm: 'Streets' };
  const RM = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const FADE_MS = RM ? 0 : 200;
  // The full-area view keeps the analysis area clear of the tags (top) and of the legend and the tour (bottom).
  const FIT = { padding: { top: 56, bottom: 170, left: 24, right: 24 } };
  const fit = () => { const lg = $('#legend'); const w = $('#mapwrap');
    // Simple view: keep the area clear of the summary cards (left) and of the legend (right)
    if (view === 'simple') { const wide = w.clientWidth > 1100; const sl = $('#s-legend'); return { padding: { top: 60, bottom: 44, left: wide ? 336 : 24, right: wide ? Math.max(276, (sl ? sl.offsetWidth : 0) + 24) : 24 } }; }
    const b = lg && lg.offsetHeight ? w.clientHeight - lg.offsetTop + 8 : 170;
    return { padding: { top: 56, bottom: Math.max(64, Math.min(b, Math.round(w.clientHeight * 0.3))), left: 24, right: 24 } }; };
  let mode = 'baseline';
  let base = 'post';
  let curTab = 'priority';
  let valAuto = false;   // check points were switched on by opening the evidence tab, not by the user
  // Two views of the same data: Simple (default) and Expert (?view=expert). The choice lives in the URL.
  const QS = new URLSearchParams(location.search);
  let view = (QS.get('view') || (/view=(\w+)/.exec(location.hash) || [])[1]) === 'expert' ? 'expert' : 'simple';
  document.body.classList.add('v-' + view);
  let sBase = 'light';      // Simple view background: light | sat | radar
  let introOn = false;      // the fly-in is running
  const simple = () => view === 'simple';
  // Role views (Simple only): each role restyles and filters the same layers and the same numbers. Nothing new is computed.
  const ROLES = ['everyone', 'rescue', 'road', 'farm', 'resident', 'water', 'analyst'];
  const ROLE_ALIAS = { 'rescue team': 'rescue', 'road manager': 'road', roads: 'road', 'farming office': 'farm', farming: 'farm', 'water authority': 'water' };
  const roleKey = (v) => { const k = String(v == null ? '' : v).toLowerCase().trim(); const r = ROLE_ALIAS[k] || k; return ROLES.includes(r) ? r : 'everyone'; };
  let role = roleKey(QS.get('role'));
  document.body.classList.add('role-' + role);
  const ROLE_TYPES = { road: ['road', 'mixed'], farm: ['cropland', 'mixed'], resident: [], water: [] };   // asset_type values that count as a road place / a cropland place
  const ROLE_FLOOD = { rescue: 0.72, road: 0.5, farm: 0.55 };   // the water fill steps back so the role's own layer reads first
  let countryOn = false;   // Uzbekistan overview: six reservoir markers on the satellite base
  const roleHas = (p) => !simple() || (!countryOn && (!ROLE_TYPES[role] || ROLE_TYPES[role].includes(p.asset_type)));
  const sFloodOp = () => SPAL[sBase].op * wOp * (ROLE_FLOOD[role] || 1);
  let cropTop = false; let roadKey = ''; let nameKey = null; let placeKey = null;
  const W_PAL = { f: '#FF7A00', ln: '#7A3300' };   // Water authority: the new water in a colour that contrasts with the blue reservoir
  const PL_SZ = (a, b, c, d, e, f) => ['interpolate', ['linear'], ['zoom'], 8, ['match', ['get', 'class'], 'city', a, 'town', b, c], 16, ['match', ['get', 'class'], 'city', d, 'town', e, f]];
  const S_TIER = ['case', ['boolean', ['get', 'bridge'], false], ['==', ['get', 'bm'], 'baseline'], ['in', ['get', 'confidence'], ['literal', ['high', 'medium']]]];
  const S_RUN = ['any', ['>=', ['zoom'], 14], ['>=', ['coalesce', ['get', 'run_b'], 999], 25]];
  const S_ROAD_F = { d: ['all', ['get', 'is_drivable'], S_TIER, S_RUN], r: ['all', S_TIER, S_RUN] };
  const S_RED = '#D81B1B'; const DRV = ['get', 'is_drivable'];
  const RN_MAJOR = ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]];
  const RN_ALL = ['any', RN_MAJOR, ['all', ['>=', ['zoom'], 12.5], ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track']]]]];
  const INTRO_FIRST = view === 'simple' && QS.get('intro') !== '0' && !RM && !QS.get('place') && !QS.get('ll');   // fly-in on the first load
  if (INTRO_FIRST) { document.body.classList.add('intro'); setTimeout(() => { if (!introOn) document.body.classList.remove('intro'); }, 9000); }
  const effBase = () => (simple() ? (introOn ? 'sat' : { light: 'light', sat: 'sat', radar: 'post' }[sBase]) : base);

  const bounds = (() => {
    const c = D.corners; return [[c[3][0], c[3][1]], [c[1][0], c[1][1]]];
  })();
  const img = (file) => ({ type: 'image', url: 'data/' + file, coordinates: D.corners });
  const OFM_URL = 'https://tiles.openfreemap.org/planet';
  const blank = { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', transition: { duration: FADE_MS, delay: 0 }, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#05080f' } }] };

  const map = new maplibregl.Map({ container: 'map', style: blank, bounds, fitBoundsOptions: FIT, dragRotate: false, pitchWithRotate: false, attributionControl: false, minZoom: 8.5, maxZoom: 17.5 });
  const pre = new maplibregl.Map({ container: 'map-pre', style: blank, bounds, fitBoundsOptions: FIT, interactive: false, maxPitch: 70, attributionControl: false, minZoom: 8.5, maxZoom: 17.5 });
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.touchZoomRotate.disableRotation();
  const sync = () => !simple() && pre.jumpTo({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
  map.on('move', sync);
  const ZI = (...st) => ['interpolate', ['linear'], ['zoom'], ...st];
  const SAR_OP = ZI(14.5, 1, 16, 0.55);
  const SAR_CON = ZI(14, 0, 15.5, 0.25);   // a little more contrast when zoomed in, same on the before and the after image
  const FILL_OP = ZI(12, 0.8, 12.5, 0.78, 13.5, 0);   // PNG masks fade out where vector polygons take over
  const isRadar = () => base === 'post' || base === 'change';
  // Water layer opacity (legend slider): a multiplier on the flood fills, so the zoom ramps and the Change rule stay as they are
  let wOp = 1;
  const wm = (op) => (wOp === 1 ? op : typeof op === 'number' ? op * wOp : op.map((v, i) => (i >= 4 && i % 2 === 0 ? v * wOp : v)));

  // ---- status chips: loading, needs internet, short messages -------------------
  const chips = {}; let toastT;
  function chip(k, text) {
    if ((chips[k] || null) === (text || null)) return;
    if (text) chips[k] = text; else delete chips[k];
    $('#status').innerHTML = ['load', 'toast'].filter((x) => chips[x]).map((x) => `<div class="chip-s ${x}">${esc(chips[x])}</div>`).join('');
    if (k === 'load') zSync();
  }
  // ---- Zarra's pose: wave (greeting, idle), scan (explaining, finding, loading), celebrate (something finished) ----
  const Z_SRC = (k) => `assets/zarra/zarra_${k}_192.webp`; const Z_ALT = 'Zarra, the guide';
  ['wave', 'scan', 'celebrate'].forEach((k) => { const i = new Image(); i.src = Z_SRC(k); });
  let zPose = 'wave'; let zMood = 'idle'; let zBrief = false; let zCel = 0;
  function zSet(k) {
    if (k === zPose) return; zPose = k;
    const fig = document.querySelector('#sardo-btn .z-fig'); if (!fig) return;
    const cur = fig.querySelector('img.z-full.on'); const nxt = fig.querySelector('img.z-full:not(.on)'); if (!cur || !nxt) return;
    nxt.src = Z_SRC(k); nxt.alt = Z_ALT; cur.alt = ''; nxt.classList.add('on'); cur.classList.remove('on');   // 180 ms cross-fade in CSS
    fig.classList.remove('pop'); void fig.offsetWidth; fig.classList.add('pop'); fig.dataset.pose = k;
  }
  const zRest = () => (zBrief ? 'scan' : zMood === 'idle' ? (chips.load && !countryOn ? 'scan' : 'wave') : zMood);
  function zSync() { if (!zCel) zSet(zRest()); }
  function zContext(k) { zMood = k; clearTimeout(zCel); zCel = 0; zSync(); }
  function zCelebrate() { clearTimeout(zCel); zSet('celebrate'); zCel = setTimeout(() => { zCel = 0; zSet(zRest()); }, 2500); }
  function toast(text) { chip('toast', null); chip('toast', text); clearTimeout(toastT); toastT = setTimeout(() => chip('toast', null), 6000); }

  // ---- online sources: detect failure, say so, fall back to Radar ------------
  const net = { ofm: null, sat: null }; const seen = { ofm: false, sat: false }; let satErr = 0;
  function setNet(k, ok) {
    if (net[k] === ok) return; net[k] = ok;
    const bk = k === 'sat' ? 'sat' : 'osm'; const b = document.querySelector(`#base button[data-base="${bk}"]`);
    if (!b.dataset.t) b.dataset.t = b.title;
    b.disabled = !ok;
    b.title = ok ? b.dataset.t : `${BASE_NAME[bk]} needs internet: the map server could not be reached. Radar and Change work offline.`;
    if (k === 'ofm') {
      const cb = document.querySelector('#layers input[data-layer="labels"]');
      if (cb) cb.closest('label').title = ok ? '' : 'No internet: the main place names come from a list stored with the dashboard. Road names need internet.';
    }
    if (!ok && base === bk) { setBase('post'); if (!simple()) toast(`${BASE_NAME[bk]} needs internet. Showing Radar instead.`); }
    // Simple view: same rule. The light map and the satellite photo need internet; Radar always works.
    const sk = k === 'sat' ? 'sat' : 'light'; const sb = document.querySelector(`#sbase button[data-sbase="${sk}"]`);
    if (!sb.dataset.t) sb.dataset.t = sb.title;
    sb.disabled = !ok; sb.title = ok ? sb.dataset.t : 'Needs internet: the map server could not be reached. Radar works offline.';
    if (k === 'sat' && introState === 1) { if (ok) introGo(); else endIntro(true); }
    if (!ok && sBase === sk) { sBase = 'radar'; showBase(); if (simple()) toast(`${sk === 'sat' ? 'Satellite' : 'The light map'} needs internet. Showing Radar instead.`); }
    const off = [net.sat === false && 'Satellite', net.ofm === false && 'Streets'].filter(Boolean);
    $('#net-note').innerHTML = off.length ? `<img class="z-note" src="${Z_SRC('scan')}" alt="" width="64" height="64" loading="lazy" decoding="async"><span>${off.join(' and ')} ${off.length > 1 ? 'need' : 'needs'} internet.</span>` : '';
    applyLayers(); updLoading();
  }
  function probe() {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    fetch(OFM_URL, { signal: ctl.signal, cache: 'no-store' }).then((r) => setNet('ofm', r.ok)).catch(() => { if (!seen.ofm) setNet('ofm', false); }).finally(() => clearTimeout(t));
    const im = new Image(); im.onload = () => setNet('sat', true); im.onerror = () => { if (!seen.sat) setNet('sat', false); };
    im.src = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/11?t=' + Date.now();
  }
  // Tile, glyph and source fetch errors are expected without internet: handled here, never thrown to the console.
  const onMapErr = (e) => {
    const id = e && e.sourceId;
    if (id === 'ofm' && !seen.ofm) setNet('ofm', false);
    if (id === 'sat' && !seen.sat && ++satErr >= 2) setNet('sat', false);
  };
  map.on('error', onMapErr); pre.on('error', onMapErr);
  map.on('sourcedata', (e) => { if (e.tile && (e.sourceId === 'ofm' || e.sourceId === 'sat') && !seen[e.sourceId]) { seen[e.sourceId] = true; setNet(e.sourceId, true); } });
  window.addEventListener('offline', () => { seen.ofm = seen.sat = false; setNet('ofm', false); setNet('sat', false); });
  window.addEventListener('online', () => { satErr = 0;
    [map, pre].forEach((m) => { try { const s = m.getSource('ofm'); if (s && s.setUrl) s.setUrl(OFM_URL); } catch (err) { /* retried on next probe */ } });
    probe(); });
  function updLoading() {
    const eb = effBase(); const s = eb === 'sat' ? 'sat' : eb === 'osm' || eb === 'light' ? 'ofm' : null;
    let busy = false;
    if (s && net[s] !== false && map.getSource(s)) busy = !map.isSourceLoaded(s);
    chip('load', busy && !introOn ? (s === 'sat' ? 'Loading imagery…' : eb === 'light' ? 'Loading map…' : 'Loading street map…') : null);
  }
  ['sourcedataloading', 'sourcedata', 'idle'].forEach((ev) => map.on(ev, updLoading));

  // zoom-dependent sizing for HTML markers, the radar-pixel chip and the zoom-dependent legend rows
  let zCtx = false; let zVec = false; let zKey = '';
  const onZoom = () => {
    const z = map.getZoom();
    const ms = z < 11.5 ? Math.max(0.78, 1 - (11.5 - z) * 0.11) : Math.min(1.4, 1 + Math.max(0, z - 12) * 0.08);
    $('#mapwrap').style.setProperty('--ms', ms.toFixed(2));
    $('#mapwrap').classList.toggle('far', z < 10.2); $('#mapwrap').classList.toggle('vfar', z < 9.6);
    $('#res-chip').style.display = z >= 14 && isRadar() ? '' : 'none';
    const k = (z >= 13 ? 'v' : '') + (z >= 14 ? 'c' : '');
    if (k !== zKey) { zKey = k; zVec = z >= 13; zCtx = z >= 14; renderLegend(); }
  };
  map.on('zoom', onZoom);

  // ---- layers ------------------------------------------------------------
  const sw = (cls, style) => `<span class="sw ${cls}"${style ? ` style="${style}"` : ''}></span>`;
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  // swatch = outline + translucent fill, the way the layer is drawn
  const fsw = (col, a, ln) => sw('', `background:${rgba(col, a)};box-shadow:inset 0 0 0 1.5px ${rgba(col, ln == null ? 1 : ln)}`);
  const SW = {
    flood: '<span class="sw flood"><i></i><i></i></span>', low: sw('hatch'), perm: sw('perm'),
    road: sw('line', `--c:${C.road}`), track: sw('line thin', `--c:${C.road}`), ctxroad: sw('line thin', `--c:${C.ctx}`),
    prio: `<span class="sw dots"><i style="background:${C.high}"></i><i style="background:${C.medium}"></i><i style="background:${C.low}"></i></span>`,
    labels: '<span class="sw txt">Aa</span>', crop: sw('cropdots'), built: sw('', `background:${rgba(C.built, 0.45)}`),
    val: `<i class="vsym" style="background:${CAT.correctly_detected_flooding.color}">✓</i>`, dev: sw('pt', 'background:#fff'),
    aoi: sw('dash'), ctx: sw('ctx'), later: sw('dash later'),
  };
  const LAYERS = [
    { id: 'flood', name: 'New water (by confidence)', sw: SW.flood, on: true },
    { id: 'low', name: 'Weak evidence (not counted)', sw: SW.low, on: true },
    { id: 'perm', name: 'Water that was already there', sw: SW.perm, on: true },
    { id: 'roadsx', name: 'Roads in the water', sw: SW.road, on: true },
    { id: 'prio', name: 'Places to check first', sw: SW.prio, on: true },
    { id: 'labels', name: 'Place and road names', sw: SW.labels, on: true },
    { id: 'crop', name: 'Cropland in the water', sw: SW.crop, on: false, more: true },
    { id: 'built', name: 'Built-up areas', sw: SW.built, on: false, more: true },
    { id: 'roads', name: 'Other mapped roads', sw: SW.ctxroad, on: false, more: true },
    { id: 'val', name: '36 check points', sw: SW.val, on: false, more: true },
    { id: 'dev', name: '10 development points', sw: SW.dev, on: false, more: true },
  ];
  const state = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));
  // Simple view shows its own few layers (s-*); of the Expert layers only the pins and the place names stay.
  const SIMPLE_ON = Object.assign(Object.fromEntries(LAYERS.map((l) => [l.id, false])), { prio: true, labels: true });
  const S_ROAD = '#14171f'; const S_PERM = '#1E88E5';
  const SPAL = { light: { f: '#1040D8', ln: '#061A5C', op: 0.86, aoi: '#6b7482' }, sat: { f: '#00E5FF', ln: '#F2FEFF', op: 0.66, aoi: '#ffffff' }, radar: { f: '#00E5FF', ln: '#F2FEFF', op: 0.7, aoi: '#ffffff' } };
  let palKey = '';
  function applySimple() {
    const on = simple() && !introOn; const wat = role === 'water'; const p = wat ? { ...SPAL[sBase], ...W_PAL } : SPAL[sBase]; const pk = sBase + (wat ? 'w' : '');
    document.body.style.setProperty('--s-flood', p.f); document.body.style.setProperty('--s-flood-ln', p.ln);
    const wk = on && wat; vis('w-perm-ln', wk); vis('w-way-case', wk && net.ofm !== false); vis('w-way', wk && net.ofm !== false);
    if (on && map.getLayer('s-flood') && palKey !== pk) { palKey = pk;
      map.setPaintProperty('s-flood', 'fill-color', p.f); map.setPaintProperty('s-aoi', 'line-color', p.aoi);
      if (map.getLayer('s-flood-ln')) map.setPaintProperty('s-flood-ln', 'line-color', p.ln); }
    vis('s-perm', on); vis('s-flood', on, on ? sFloodOp() : undefined); vis('s-flood-ln', on);
    vis('s-road-case', on); vis('s-road', on); vis('s-aoi', on);
    // Road manager: the mapped network in neutral grey by class, every stretch inside the water in red with a white casing
    const rd = on && role === 'road'; vis('r-ctx-case', rd); vis('r-ctx', rd);
    const rk = role === 'road' ? 'r' : 'd';
    if (map.getLayer('s-road') && roadKey !== rk) { roadKey = rk; const r = rk === 'r';
      map.setFilter('s-road', S_ROAD_F[rk]); map.setFilter('s-road-case', S_ROAD_F[rk]);
      map.setPaintProperty('s-road', 'line-color', r ? S_RED : S_ROAD);
      map.setPaintProperty('s-road-case', 'line-width', r ? ZI(9, ['case', DRV, 4.8, 2.4], 11, ['case', DRV, 6.4, 3], 17, ['case', DRV, 15, 7]) : ZI(9, 3.6, 11, 5, 17, 13));
      map.setPaintProperty('s-road', 'line-width', r ? ZI(9, ['case', DRV, 2.8, 1.1], 11, ['case', DRV, 3.8, 1.4], 17, ['case', DRV, 10, 3.6]) : ZI(9, 1.8, 11, 2.8, 17, 8.5)); }
  }
  // Outer edge of the new water only: borders shared by two confidence levels are dropped, so Simple shows one area.
  function ensureOutline() {
    const V = window.FLOODSCOPE_VEC; if (!V || !V.tiers || map.getSource('fvo') || !map.getLayer('s-flood')) return;
    const seen = new Map(); const sc = V.scale;
    const walk = (fn) => ['medium', 'high'].forEach((t) => (V.tiers[t] || []).forEach((poly) => poly.forEach((r) => { let x = 0, y = 0, px = 0, py = 0; fn(null);
      for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; if (i) { const a = px + ',' + py, b = x + ',' + y; fn(a < b ? a + '|' + b : b + '|' + a, px, py, x, y); } px = x; py = y; } })));
    walk((k) => { if (k) seen.set(k, (seen.get(k) || 0) + 1); });
    const lines = []; let run = null;
    walk((k, px, py, x, y) => { if (k && seen.get(k) === 1) { if (!run) { run = [[px / sc, py / sc]]; lines.push(run); } run.push([x / sc, y / sc]); } else run = null; });
    map.addSource('fvo', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } } });
    map.addLayer({ id: 's-flood-ln', type: 'line', source: 'fvo', layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': SPAL.light.ln, 'line-width': ZI(9, 0.9, 12, 1.5, 17, 2.6) } }, 's-aoi');
    palKey = ''; applySimple();
  }
  const markers = [];
  const valMarkers = [];

  // Layers fade in and out (200 ms) instead of jump-cutting. A hidden layer rests at opacity 0 with visibility none.
  const OPP = { raster: ['raster-opacity'], fill: ['fill-opacity'], line: ['line-opacity'], background: ['background-opacity'], circle: ['circle-opacity', 'circle-stroke-opacity'] };
  const fadeReg = new Map();
  function setVis(m, id, on, op) {
    const lyr = m.getLayer(id); if (!lyr) return;
    const props = OPP[lyr.type];
    if (!props) { m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); return; }
    const key = (m === map ? 'a:' : 'b:') + id; let r = fadeReg.get(key);
    if (!r) {
      r = { on: m.getLayoutProperty(id, 'visibility') !== 'none', val: props.map((q) => { const v = m.getPaintProperty(id, q); return v == null ? 1 : v; }) };
      fadeReg.set(key, r);
      if (!r.on) props.forEach((q) => m.setPaintProperty(id, q, 0));
    }
    const newOp = op != null && JSON.stringify(op) !== JSON.stringify(r.val[0]);
    if (newOp) r.val[0] = op;
    if (on) {
      clearTimeout(r.t);
      if (!r.on) m.setLayoutProperty(id, 'visibility', 'visible');
      if (!r.on || newOp) props.forEach((q, i) => m.setPaintProperty(id, q, r.val[i]));
    } else if (r.on) {
      props.forEach((q) => m.setPaintProperty(id, q, 0));
      r.t = setTimeout(() => { if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', 'none'); }, FADE_MS + 60);
    }
    r.on = on;
  }
  const vis = (id, on, op) => setVis(map, id, on, op);
  const visP = (id, on, op) => setVis(pre, id, on, op);
  const showLow = () => state.low || (state.flood && mode === 'liberal');

  function applyLayers() {
    // Simple view: the Expert layers rest (state is kept untouched) and the s-* layers take over, see applySimple()
    const sv = simple(); const st = sv ? SIMPLE_ON : state; const md = sv ? 'baseline' : mode;
    const t = MODE_TIERS[md]; const med = st.flood && t.includes('medium'); const low = !sv && showLow(); const ch = !sv && base === 'change';
    // On the Change background the red/cyan evidence must stay visible: outlines only, no fill.
    const png = wm(ch ? PNG_CH : FILL_OP); const fo = ch ? 0 : wm(FV_FILL);
    vis('flood_high', st.flood, png); vis('flood_medium', med, png); vis('flood_low', low, png);
    vis('fv-high', st.flood, fo); vis('fv-high-ln', st.flood);
    vis('fv-medium', med, fo); vis('fv-medium-ln', med);
    vis('fv-low', low, ch ? 0 : wm(LOW_FILL)); vis('fv-low-case', low); vis('fv-low-ln', low);
    visP('fv-later-high', st.flood); visP('fv-later-medium', med);
    ['perm', 'perm-fill', 'perm-ln'].forEach((id) => { vis(id, st.perm); visP(id, state.perm); });
    const farm = sv && role === 'farm'; const cropOn = sv ? farm && !introOn : st.crop;   // Farming office: the cropland pattern, drawn above the water
    if (cropOn && !map.getLayer('crop-fill')) loadCrop();
    if (map.getLayer('crop-fill') && cropTop !== farm) { cropTop = farm; map.moveLayer('crop-fill', farm ? 's-aoi' : ['fv-low-case', 'fv-medium-ln', 'aoi'].find((id) => map.getLayer(id))); }
    if (map.getLayer('crop-fill')) map.setFilter('crop-fill', ['in', ['get', 't'], ['literal', t.map((x) => (x === 'uncertain' ? 'low' : x))]]);
    vis('crop-fill', cropOn); vis('built', st.built);
    vis('roads-case', st.roads); vis('roads', st.roads);
    vis('roadsx', st.roadsx); vis('roadsx-case', st.roadsx); vis('roadsx-glow', st.roadsx);
    vis('dev', st.dev); vis('aoi', !sv);
    const lab = st.labels && net.ofm !== false && !introOn; const dark = sv && effBase() === 'light';   // dark names on the light map
    vis('labels', lab && !dark); visP('labels', lab);
    const rdn = sv && role === 'road';   // Road manager: road names on, minor roads included when zoomed in
    ['labels-road', 'labels-road2'].forEach((id) => { vis(id, lab && (sv ? rdn && !dark : isRadar())); visP(id, lab); });
    if (map.getLayer('sl-roadname') && nameKey !== rdn) { nameKey = rdn; map.setLayerZoomRange('sl-roadname', rdn ? 9 : 11, 24);
      map.setFilter('sl-roadname', rdn ? RN_ALL : RN_MAJOR); map.setPaintProperty('sl-roadname', 'text-color', rdn ? '#1f2733' : '#566072'); }
    const bigN = sv && role === 'resident';   // Resident: village and town names large
    if (map.getLayer('sl-place') && placeKey !== bigN) { placeKey = bigN; const sz = bigN ? PL_SZ(22, 20, 17, 28, 26, 22) : PL_SZ(15, 13, 12, 20, 18, 15);
      ['sl-place', 'labels'].forEach((id) => map.setLayoutProperty(id, 'text-size', sz)); map.setPaintProperty('sl-place', 'text-halo-width', bigN ? 2.4 : 1.6); map.setPaintProperty('sl-place', 'text-color', bigN ? '#0b1220' : '#1f2733'); }
    vis('vb-roadname', lab && !sv && !isRadar());
    vis('sl-place', lab && dark); vis('sl-roadname', lab && dark);
    localNames(st.labels && net.ofm === false);
    ['mk-collide'].forEach((id) => { vis(id, st.prio); visP(id, st.prio); });
    ['vm-collide'].forEach((id) => { vis(id, st.val); visP(id, st.val); });
    markers.forEach((m, i) => m.getElement().classList.toggle('hid', !st.prio || !roleHas(prio[i])));
    valMarkers.forEach((m) => m.getElement().classList.toggle('hid', !st.val));
    applySimple();
    if (map.getLayer('roadsx')) {
      // display only: below z14 isolated crumbs under 25 m are hidden, so a road reads as stretches, not beads
      // (gap connectors are made per estimate, because each estimate shows a different set of pieces)
      const rk = { conservative: 'run_c', baseline: 'run_b', liberal: 'run_l' }[md];
      const f = ['all', ['case', ['boolean', ['get', 'bridge'], false], ['==', ['get', 'bm'], md], ['in', ['get', 'confidence'], ['literal', t]]],
        ['any', ['>=', ['zoom'], 14], ['>=', ['coalesce', ['get', rk], 999], 25]]];
      map.setFilter('roadsx', f); map.setFilter('roadsx-case', f); map.setFilter('roadsx-glow', ['all', ['get', 'is_drivable'], f]);
    }
    $$('#layers input, #layers-more input').forEach((c) => { c.checked = state[c.dataset.layer]; });
    renderLegend();
  }

  // The legend lists exactly what is drawn right now (layer toggles, estimate, background, zoom and comparison).
  function renderLegend() {
    const t = MODE_TIERS[mode]; const ch = base === 'change'; const row = (s, x) => `<div class="lg">${s}<span>${x}</span></div>`; let h = '';
    const a = ch ? (zVec ? 0 : 0.15) : zCtx ? 0.42 : 0.7; const ln = ch && !zVec ? 0.4 : 1;
    if (state.flood) { h += row(fsw(C.high, a, ln), 'New water, high confidence'); if (t.includes('medium')) h += row(fsw(C.medium, a, ln), 'New water, medium confidence'); }
    if (showLow()) h += row(ch ? fsw(C.low, a, ln) : SW.low, mode === 'liberal' ? 'Weak evidence (counted here)' : 'Weak evidence (not counted)');
    if (state.perm) h += row(SW.perm, 'Water already there (excluded)');
    if (state.crop) h += row(SW.crop, 'Cropland in the water');
    if (state.roadsx) h += row(SW.road, 'Drivable road in the water') + row(SW.track, 'Track or service way in water');
    if (state.built) h += row(SW.built, 'Built-up area');
    if (state.roads) h += row(SW.ctxroad, 'Other mapped roads');
    if (state.prio) h += row(SW.prio, 'Place to check (number = rank)');
    if (state.dev) h += row(SW.dev, 'Development point');
    if (state.val) h += curTab === 'validation' ? row(SW.val, 'Check point (key in right panel)')
      : Object.values(CAT).map((c) => row(`<i class="vsym" style="background:${c.color}">${c.sym}</i>`, 'Check point: ' + c.lg)).join('');
    h += row(SW.aoi, 'Analysis area boundary');
    if (state.flood && zVec && $('#swipe').checked && isRadar()) h += row(SW.later, 'Where water appears later');
    if (zCtx && isRadar() && net.ofm !== false) h += row(SW.ctx, 'Buildings, roads (OpenStreetMap)');
    if (ch) h += row(sw('', 'background:#d8504a'), 'Red: radar signal dropped') + row(sw('', 'background:#57c7cf'), 'Cyan: radar signal rose');
    $('#legend-body').innerHTML = h;
  }
  let lgT; $('#mapwrap').classList.add('lg-open');
  $('#legend-toggle').addEventListener('click', () => setLegend($('#legend').classList.contains('closed') || $('#legend').classList.contains('closing')));
  function setLegend(open) {
    const lg = $('#legend'); clearTimeout(lgT); $('#legend-toggle').setAttribute('aria-expanded', String(open));
    if (open) { lg.classList.remove('closed'); void lg.offsetHeight; lg.classList.remove('closing'); }
    else { lg.classList.add('closing'); lgT = setTimeout(() => lg.classList.add('closed'), FADE_MS); }
    $('#mapwrap').classList.toggle('lg-open', open);
  }
  // zoom buttons and scale bar ride on top of the legend, whatever its height
  if (window.ResizeObserver) new ResizeObserver(() => $('#mapwrap').style.setProperty('--lgh', $('#legend').offsetHeight + 'px')).observe($('#legend'));

  // compact flood vectors: rings are integer deltas (degrees * scale), see floodscope/webexport.py
  function decodeTier(vec, tier) {
    const s = vec.scale; const feats = [];
    ((vec.tiers || {})[tier] || []).forEach((poly) => {
      const rings = poly.map((r) => { const out = new Array(r.length / 2); let x = 0, y = 0;
        for (let i = 0, j = 0; i < r.length; i += 2, j++) { x += r[i]; y += r[i + 1]; out[j] = [x / s, y / s]; }
        return out; });
      feats.push({ type: 'Feature', properties: { t: tier }, geometry: { type: 'Polygon', coordinates: rings } });
    });
    return feats;
  }
  let fvCache;
  const fvData = () => { const V = window.FLOODSCOPE_VEC;
    if (fvCache === undefined) fvCache = V && V.tiers ? { type: 'FeatureCollection', features: decodeTier(V, 'medium').concat(decodeTier(V, 'high')) } : null;
    return fvCache; };
  const FV_FILL = ZI(12.5, 0, 13.5, 0.7, 15, 0.42);
  const LOW_FILL = ZI(12.5, 0, 13.5, 0.95);
  const PNG_CH = ZI(12.5, 0.15, 13.5, 0);
  const FV_LN_OP = ZI(12.5, 0, 13.5, 0.95);
  const FV_LN_W = ZI(13, 0.8, 17, 1.8);

  function hatchImage() {
    const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d');
    x.fillStyle = 'rgba(255,193,7,.16)'; x.fillRect(0, 0, 16, 16);
    [['rgba(20,14,0,.85)', 5], ['#ffc107', 2.6]].forEach(([col, w]) => { x.strokeStyle = col; x.lineWidth = w;
      for (let o = -16; o <= 48; o += 8) { x.beginPath(); x.moveTo(o, -2); x.lineTo(o - 20, 18); x.stroke(); } });
    return x.getImageData(0, 0, 16, 16);
  }
  function dotsImage() {   // cropland: lime dots with a dark rim; dots, so it never reads as the amber diagonal hatch
    const c = document.createElement('canvas'); c.width = c.height = 24; const x = c.getContext('2d');
    [[6, 6], [18, 18]].forEach(([cx, cy]) => { x.beginPath(); x.arc(cx, cy, 5.2, 0, 7); x.fillStyle = 'rgba(8,16,0,.9)'; x.fill();
      x.beginPath(); x.arc(cx, cy, 3.6, 0, 7); x.fillStyle = C.crop; x.fill(); });
    return x.getImageData(0, 0, 24, 24);
  }
  let cropReq = false;
  function loadCrop() {   // cropland polygons (2 MB) are fetched the first time the layer is switched on
    if (window.FLOODSCOPE_CROP) { addCrop(); return; }
    if (cropReq) return; cropReq = true;
    const s = document.createElement('script'); s.src = 'data/cropland_vectors.js'; s.onload = addCrop;
    s.onerror = () => { cropReq = false; toast('The cropland layer could not be loaded.'); }; document.body.appendChild(s);
  }
  function addCrop() {
    const V = window.FLOODSCOPE_CROP; if (!V || map.getSource('cropv') || !map.getLayer('aoi')) return;
    map.addSource('cropv', { type: 'geojson', data: { type: 'FeatureCollection', features: ['high', 'medium', 'low'].reduce((a, tn) => a.concat(decodeTier(V, tn)), []) } });
    const before = ['fv-low-case', 'fv-medium-ln', 'aoi'].find((id) => map.getLayer(id));
    map.addLayer({ id: 'crop-fill', type: 'fill', source: 'cropv', layout: { visibility: 'none' }, paint: { 'fill-pattern': 'dots-crop', 'fill-opacity': 1 } }, before);
    vis('crop-fill', false);
    setTimeout(applyLayers, 40);
  }

  // place and road names from OpenFreeMap vector tiles (OpenStreetMap data, no API key); same layers on both maps,
  // so names continue across the before/after divider. Markers reserve their space, so names move aside.
  const txt = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(5,8,15,.92)', 'text-halo-width': 1.6 };
  const nm = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
  function addNames(m) {
    // road names sit beside the line (never on the red exposed stretch) and repeat every 300 px
    const rd = (id, cls, mz) => m.addLayer({ id, type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: mz,
      filter: ['in', ['get', 'class'], ['literal', cls]],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 300, 'text-field': ['coalesce', ['get', 'ref'], nm], 'text-font': ['Noto Sans Regular'], 'text-size': ZI(11, 12, 17, 14),
        'text-offset': [0, 1.1], 'text-max-angle': 40, 'text-padding': 4 },
      paint: { ...txt, 'text-color': '#e3e9f5' } });
    rd('labels-road', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], 11);
    rd('labels-road2', ['minor', 'service', 'track'], 14);
    m.addLayer({ id: 'labels', type: 'symbol', source: 'ofm', 'source-layer': 'place',
      filter: ['all', ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'suburb']]], ['within', D.aoi]],
      layout: { 'text-field': nm, 'text-font': ['Noto Sans Bold'], 'text-size': ZI(8, ['match', ['get', 'class'], 'city', 15, 'town', 13, 12], 16, ['match', ['get', 'class'], 'city', 20, 'town', 18, 15]),
        'text-variable-anchor': ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'], 'text-radial-offset': 0.5, 'text-justify': 'auto', 'text-padding': 6, 'text-max-width': 8 }, paint: txt });
  }
  function addCollide(m) {
    m.addImage('blank', { width: 4, height: 4, data: new Uint8Array(64) });
    m.addSource('mkc', { type: 'geojson', data: D.priority });
    m.addSource('vmc', { type: 'geojson', data: D.validation });
    const lay = (size) => ({ 'icon-image': 'blank', 'icon-size': size, 'icon-allow-overlap': true, 'icon-padding': 2 });
    m.addLayer({ id: 'mk-collide', type: 'symbol', source: 'mkc', layout: lay(ZI(12, 9, 17, 12)) });
    m.addLayer({ id: 'vm-collide', type: 'symbol', source: 'vmc', layout: { ...lay(ZI(12, 6.5, 17, 9)), visibility: 'none' } });
  }
  function addContext(m, before, op) {   // buildings and roads for the radar views when zoomed in (stronger on the before image)
    m.addLayer({ id: 'ov-bld', type: 'fill', source: 'ofm', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': '#ffffff', 'fill-opacity': op, 'fill-outline-color': 'rgba(255,255,255,.5)' } }, before);
    m.addLayer({ id: 'ov-road', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 14,
      filter: ['!', ['in', ['get', 'class'], ['literal', ['path', 'rail', 'transit', 'ferry']]]], paint: { 'line-color': '#ffffff', 'line-opacity': op, 'line-width': ZI(14, 0.8, 17.5, 4) } }, before);
  }
  function addPerm(m) {
    m.addSource('perm', img('permanent_water.png'));
    m.addLayer({ id: 'perm', type: 'raster', source: 'perm', paint: { 'raster-opacity': D.perm ? ZI(12.5, 0.9, 13.5, 0) : 0.9, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } });
    if (!D.perm) return;
    m.addSource('permv', { type: 'geojson', data: D.perm });
    m.addLayer({ id: 'perm-fill', type: 'fill', source: 'permv', minzoom: 12.5, paint: { 'fill-color': C.perm, 'fill-opacity': ZI(12.5, 0, 13.5, 0.88) } });
    m.addLayer({ id: 'perm-ln', type: 'line', source: 'permv', layout: { 'line-join': 'round' }, paint: { 'line-color': C.permLn, 'line-opacity': 0.95, 'line-width': ZI(9, 0.5, 13, 1, 17, 1.8) } });
  }
  const AOI_PAINT = { 'line-color': '#fff', 'line-width': 1.5, 'line-dasharray': [3, 2] };

  function addLowVectors() {
    const V = window.FLOODSCOPE_VEC_LOW; if (!V || map.getSource('fvecl')) return;
    map.addSource('fvecl', { type: 'geojson', data: { type: 'FeatureCollection', features: decodeTier(V, 'low') } });
    const b1 = map.getLayer('fv-medium') ? 'fv-medium' : undefined; const b2 = map.getLayer('fv-medium-ln') ? 'fv-medium-ln' : undefined;
    map.addLayer({ id: 'fv-low', type: 'fill', source: 'fvecl', minzoom: 12.5, paint: { 'fill-pattern': 'hatch-low', 'fill-opacity': ZI(12.5, 0, 13.5, 0.95) } }, b1);
    map.addLayer({ id: 'fv-low-case', type: 'line', source: 'fvecl', minzoom: 12.5, layout: { 'line-join': 'round' }, paint: { 'line-color': '#1a1300', 'line-opacity': ZI(12.5, 0, 13.5, 0.85), 'line-width': ZI(13, 2.2, 17, 4) } }, b2);
    map.addLayer({ id: 'fv-low-ln', type: 'line', source: 'fvecl', minzoom: 12.5, layout: { 'line-join': 'round' }, paint: { 'line-color': C.low, 'line-opacity': FV_LN_OP, 'line-width': FV_LN_W } }, b2);
    applyLayers();
  }

  function mkEl(cls, label, title, onPick) {
    const el = document.createElement('div'); el.className = cls; el.title = title; el.tabIndex = 0;
    el.setAttribute('role', 'button'); el.setAttribute('aria-label', label);
    el.addEventListener('click', (e) => { e.stopPropagation(); onPick(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onPick(); } });
    return el;
  }

  // markers and popups sit above BOTH maps, so the before/after divider never cuts them
  const mkLayer = $('#mk-layer');
  // Main place names stored with the dashboard (OpenStreetMap). Used only when the online name layer cannot be reached.
  const PLACES = [['Sardoba', 68.4111, 40.5434, 1], ['Shodlik', 68.5078, 40.5013, 1], ["Cho'lquvar", 68.3871, 40.393, 1], ['Nurlijol', 68.4236, 40.609], ['Gulzor', 68.269, 40.4323],
    ['Nayman', 68.458, 40.5432], ['Barlos', 68.4999, 40.472], ['Uchtom', 68.4295, 40.4336], ['Andijon', 68.2416, 40.6109], ["Navro'z", 68.359, 40.5917], ["G'alaba", 68.3137, 40.4954],
    ['Ittifoq', 68.4593, 40.5103], ["Farg'ona", 68.3291, 40.5806], ['Baliqchi', 68.5379, 40.56], ['Navbahor', 68.4802, 40.4126], ['Yangiariq', 68.4269, 40.4947], ['Mardonqishloq', 68.3956, 40.5697],
    ['Yangiqishloq', 68.2605, 40.3543]];
  let placeEls = null;
  function localNames(on) {
    if (on && !placeEls) placeEls = PLACES.map(([name, lon, lat, town]) => { const el = document.createElement('div'); el.className = 'pl hid' + (town ? ' town' : ''); el.textContent = name;
      new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map); mkLayer.appendChild(el); return el; });
    if (placeEls) requestAnimationFrame(() => placeEls.forEach((el) => el.classList.toggle('hid', !on)));
  }
  map.on('load', () => {
    map.addImage('hatch-low', hatchImage());
    map.addImage('dots-crop', dotsImage(), { pixelRatio: 2 });
    map.addSource('post', img('sar_post_vv.jpg'));
    map.addSource('change', img('sar_change_rgb.jpg'));
    // dark vector street map from OpenFreeMap (OpenMapTiles schema, OpenStreetMap data, no API key)
    map.addSource('ofm', { type: 'vector', url: OFM_URL });
    const vbIds = [];
    const addVb = (l) => { l.layout = Object.assign({ visibility: 'none' }, l.layout || {}); if (l.type !== 'background') l.source = 'ofm'; else delete l.source; map.addLayer(l); vbIds.push(l.id); };
    addVb({ id: 'vb-bg', type: 'background', source: undefined, paint: { 'background-color': '#0b111c' } });
    addVb({ id: 'vb-landuse', type: 'fill', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['park', 'cemetery', 'pitch', 'playground', 'garden', 'grass', 'recreation_ground']]], paint: { 'fill-color': '#0f1d1b' } });
    addVb({ id: 'vb-landres', type: 'fill', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood']]], paint: { 'fill-color': '#101826' } });
    addVb({ id: 'vb-water', type: 'fill', 'source-layer': 'water', paint: { 'fill-color': '#0a2342' } });
    addVb({ id: 'vb-waterway', type: 'line', 'source-layer': 'waterway', paint: { 'line-color': '#0a2342', 'line-width': ZI(8, 0.4, 14, 1.6, 17.5, 5) } });
    addVb({ id: 'vb-bld', type: 'fill', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': '#1b2538', 'fill-outline-color': '#2c3a54' } });
    const RC = [['track', 13, 0.3, 0.8, 3.5], ['service', 14, 0.3, 1, 5], ['minor', 12, 0.4, 2, 10], ['tertiary', 10, 0.5, 2.6, 13],
      ['secondary', 9, 0.7, 3.2, 15], ['primary', 8, 0.9, 4, 18], ['trunk', 8, 1, 4.5, 20], ['motorway', 7, 1.2, 5, 22]];
    const ROADCOL = { motorway: '#66789a', trunk: '#5b6c8c', primary: '#516080', secondary: '#46546f', tertiary: '#3e4b64', minor: '#36425a', service: '#2e394e', track: '#4a4638' };
    RC.forEach(([c, mz, w0, w1, w2]) => {
      const f = ['==', ['get', 'class'], c]; const lay = { 'line-cap': 'round', 'line-join': 'round' };
      addVb({ id: 'vb-rc-' + c, type: 'line', 'source-layer': 'transportation', minzoom: mz, filter: f, layout: lay,
        paint: { 'line-color': '#04070d', 'line-width': ZI(10, w0 + 0.6, 14, w1 + 1.4, 17.5, w2 + 3) } });
    });
    RC.forEach(([c, mz, w0, w1, w2]) => {
      addVb({ id: 'vb-rf-' + c, type: 'line', 'source-layer': 'transportation', minzoom: mz, filter: ['==', ['get', 'class'], c], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ROADCOL[c], 'line-width': ZI(10, w0, 14, w1, 17.5, w2), ...(c === 'track' ? { 'line-dasharray': [2, 1.5] } : {}) } });
    });
    // Simple view: clean light map from the same vector source (light grey land, white roads, pale blue water)
    const slIds = [];
    const addSl = (l) => { l.layout = Object.assign({ visibility: 'none' }, l.layout || {}); if (l.type !== 'background') l.source = 'ofm'; map.addLayer(l); slIds.push(l.id); };
    addSl({ id: 'sl-bg', type: 'background', paint: { 'background-color': '#eceef1' } });
    addSl({ id: 'sl-landres', type: 'fill', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood']]], paint: { 'fill-color': '#e2e5ea' } });
    addSl({ id: 'sl-park', type: 'fill', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['park', 'cemetery', 'pitch', 'playground', 'garden', 'grass', 'recreation_ground']]], paint: { 'fill-color': '#dfe8dd' } });
    addSl({ id: 'sl-water', type: 'fill', 'source-layer': 'water', paint: { 'fill-color': '#cfe0ee' } });
    addSl({ id: 'sl-waterway', type: 'line', 'source-layer': 'waterway', paint: { 'line-color': '#cfe0ee', 'line-width': ZI(8, 0.5, 14, 1.8, 17.5, 5) } });
    addSl({ id: 'sl-bld', type: 'fill', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': '#d9dce2', 'fill-outline-color': '#c6cad2' } });
    RC.forEach(([c, mz, w0, w1, w2]) => addSl({ id: 'sl-rc-' + c, type: 'line', 'source-layer': 'transportation', minzoom: mz, filter: ['==', ['get', 'class'], c], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#c9ced6', 'line-width': ZI(10, w0 + 0.8, 14, w1 + 1.6, 17.5, w2 + 3) } }));
    RC.forEach(([c, mz, w0, w1, w2]) => addSl({ id: 'sl-rf-' + c, type: 'line', 'source-layer': 'transportation', minzoom: mz, filter: ['==', ['get', 'class'], c], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ZI(10, w0, 14, w1, 17.5, w2) } }));
    window.__slIds = slIds;
    // Esri World Imagery has real tiles down to z17 here (z18 returns the "not yet available" placeholder)
    map.addSource('sat', { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, minzoom: 0, maxzoom: 17 });
    map.addLayer({ id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } });
    map.addLayer({ id: 'post', type: 'raster', source: 'post', paint: { 'raster-fade-duration': 0, 'raster-opacity': SAR_OP, 'raster-contrast': SAR_CON } });
    map.addLayer({ id: 'change', type: 'raster', source: 'change', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0, 'raster-opacity': SAR_OP } });
    addPerm(map);
    [['flood_low', 'flood_low.png'], ['flood_medium', 'flood_medium.png'], ['flood_high', 'flood_high.png']].forEach(([id, f]) => {
      map.addSource(id, img(f));
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': FILL_OP, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } });
    });
    map.addSource('built', img('builtup.png'));
    map.addLayer({ id: 'built', type: 'raster', source: 'built', paint: { 'raster-opacity': 0.45, 'raster-resampling': 'linear', 'raster-fade-duration': 0 } });
    addContext(map, 'perm', 0.22);
    window.__vbIds = vbIds; window.__ovIds = ['ov-bld', 'ov-road'];
    // vector flood extent (sharp when zoomed in); the PNG masks fade out between z12.5 and z13.5.
    // Tiers are a gap-free coverage: neighbours share exactly the same border.
    map.addSource('aoi', { type: 'geojson', data: D.aoi });
    map.addSource('roads', { type: 'geojson', data: D.roads_context });
    map.addSource('roadsx', { type: 'geojson', data: D.roads_exposed });
    const V = window.FLOODSCOPE_VEC;
    if (fvData()) {
      map.addSource('fvec', { type: 'geojson', data: fvData() });
      [['medium', C.medium], ['high', C.high]].forEach(([tn, col]) =>
        map.addLayer({ id: 'fv-' + tn, type: 'fill', source: 'fvec', filter: ['==', ['get', 't'], tn], minzoom: 12.5, paint: { 'fill-color': col, 'fill-opacity': FV_FILL, 'fill-antialias': false } }));
      [['medium', C.medium], ['high', C.high]].forEach(([tn, col]) =>
        map.addLayer({ id: 'fv-' + tn + '-ln', type: 'line', source: 'fvec', filter: ['==', ['get', 't'], tn], minzoom: 12.5, layout: { 'line-join': 'round' }, paint: { 'line-color': col, 'line-opacity': FV_LN_OP, 'line-width': FV_LN_W } }));
      if (window.FLOODSCOPE_VEC_LOW) addLowVectors();
      else if (V.low_url) { const s = document.createElement('script'); s.src = V.low_url; s.onload = addLowVectors; s.onerror = () => {}; document.body.appendChild(s); }
    }
    map.addLayer({ id: 'aoi', type: 'line', source: 'aoi', paint: AOI_PAINT });
    // Simple view: the reported new water as ONE area, and the water that was already there in a clear blue
    if (D.perm) map.addLayer({ id: 's-perm', type: 'fill', source: 'permv', layout: { visibility: 'none' }, paint: { 'fill-color': S_PERM, 'fill-opacity': 0.95 } });
    if (fvData()) map.addLayer({ id: 's-flood', type: 'fill', source: 'fvec', layout: { visibility: 'none' }, paint: { 'fill-color': SPAL.light.f, 'fill-opacity': SPAL.light.op, 'fill-antialias': false } });
    map.addLayer({ id: 's-aoi', type: 'line', source: 'aoi', layout: { visibility: 'none' }, paint: { 'line-color': SPAL.light.aoi, 'line-width': 1.2, 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'roads-case', type: 'line', source: 'roads', layout: { 'line-join': 'round' }, paint: { 'line-color': '#05080f', 'line-opacity': 0.85, 'line-width': ZI(10, 2.6, 17, 4.6) } });
    map.addLayer({ id: 'roads', type: 'line', source: 'roads', layout: { 'line-join': 'round' }, paint: { 'line-color': C.ctx, 'line-opacity': 0.95, 'line-width': ZI(10, 1, 17, 2) } });
    const rl = { 'line-cap': 'butt', 'line-join': 'round' };
    map.addLayer({ id: 'roadsx-glow', type: 'line', source: 'roadsx', filter: ['get', 'is_drivable'], layout: rl, paint: { 'line-color': C.road, 'line-width': ZI(11, 10, 17, 24), 'line-blur': ZI(11, 8, 17, 14), 'line-opacity': 0.45 } });
    map.addLayer({ id: 'roadsx-case', type: 'line', source: 'roadsx', layout: rl, paint: { 'line-color': '#1a0500', 'line-width': ZI(11, ['case', ['get', 'is_drivable'], 4.5, 2.4], 17, ['case', ['get', 'is_drivable'], 12, 5]) } });
    map.addLayer({ id: 'roadsx', type: 'line', source: 'roadsx', layout: rl, paint: { 'line-color': C.road, 'line-width': ZI(11, ['case', ['get', 'is_drivable'], 2.6, 1], 17, ['case', ['get', 'is_drivable'], 8, 2.6]) } });
    // Simple view: drivable roads inside the reported water, one colour with a white casing (reads on every background)
    const sRoad = S_ROAD_F.d;
    const RW = (a, b, c, d) => ['match', ['get', 'highway'], ['trunk', 'primary', 'trunk_link', 'primary_link'], a, ['secondary', 'tertiary', 'secondary_link'], b, ['unclassified', 'residential', 'living_street'], c, d];
    const rcf = ['!', ['in', ['get', 'highway'], ['literal', ['footway', 'path', 'construction']]]];
    const rcl = { 'line-join': 'round', 'line-cap': 'round', visibility: 'none' };
    if (D.perm) map.addLayer({ id: 'w-perm-ln', type: 'line', source: 'permv', layout: rcl, paint: { 'line-color': '#0B3D91', 'line-width': ZI(9, 1.6, 13, 2.6, 17, 4) } });
    map.addLayer({ id: 'w-way-case', type: 'line', source: 'ofm', 'source-layer': 'waterway', layout: rcl, paint: { 'line-color': '#ffffff', 'line-width': ZI(8, 2.4, 12, 4.4, 16, 9) } });
    map.addLayer({ id: 'w-way', type: 'line', source: 'ofm', 'source-layer': 'waterway', layout: rcl, paint: { 'line-color': '#1565C0', 'line-width': ZI(8, 1.2, 12, 2.4, 16, 6) } });
    map.addLayer({ id: 'r-ctx-case', type: 'line', source: 'roads', filter: rcf, layout: rcl, paint: { 'line-color': '#ffffff', 'line-width': ZI(9, RW(3.8, 2.8, 1.7, 1.2), 13, RW(8.5, 6.4, 4.2, 2.6), 17, RW(19, 15, 11, 6)) } });
    map.addLayer({ id: 'r-ctx', type: 'line', source: 'roads', filter: rcf, layout: rcl, paint: { 'line-color': RW('#59616e', '#69717e', '#848c99', '#9aa1ac'), 'line-width': ZI(9, RW(2.4, 1.6, 0.8, 0.5), 13, RW(6, 4.2, 2.4, 1.2), 17, RW(15, 11, 7.5, 3.6)) } });
    map.addLayer({ id: 's-road-case', type: 'line', source: 'roadsx', filter: sRoad, layout: { ...rl, visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-width': ZI(9, 3.6, 11, 5, 17, 13) } });
    map.addLayer({ id: 's-road', type: 'line', source: 'roadsx', filter: sRoad, layout: { ...rl, visibility: 'none' }, paint: { 'line-color': S_ROAD, 'line-width': ZI(9, 1.8, 11, 2.8, 17, 8.5) } });

    addNames(map);
    const dtxt = { 'text-color': '#1f2733', 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.6 };
    map.addLayer({ id: 'sl-roadname', type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: 11, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]],
      layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 350, 'text-field': ['coalesce', ['get', 'ref'], nm], 'text-font': ['Noto Sans Regular'], 'text-size': ZI(11, 12, 17, 14), 'text-offset': [0, 1.1], 'text-max-angle': 40, 'text-padding': 4 },
      paint: { ...dtxt, 'text-color': '#566072' } });
    map.addLayer({ id: 'sl-place', type: 'symbol', source: 'ofm', 'source-layer': 'place',
      filter: ['all', ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'suburb']]], ['within', D.aoi]],
      layout: { visibility: 'none', 'text-field': nm, 'text-font': ['Noto Sans Bold'], 'text-size': ZI(8, ['match', ['get', 'class'], 'city', 15, 'town', 13, 12], 16, ['match', ['get', 'class'], 'city', 20, 'town', 18, 15]),
        'text-variable-anchor': ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'], 'text-radial-offset': 0.5, 'text-justify': 'auto', 'text-padding': 6, 'text-max-width': 8 }, paint: dtxt });
    map.addLayer({ id: 'vb-roadname', type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: 12,
      layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 300, 'text-offset': [0, 1.1], 'text-field': nm, 'text-font': ['Noto Sans Regular'], 'text-size': ZI(12, 12, 17, 13) }, paint: { ...txt, 'text-color': '#dfe6f3' } });
    map.addLayer({ id: 'vb-waterlabel', type: 'symbol', source: 'ofm', 'source-layer': 'water_name', layout: { visibility: 'none', 'text-field': nm, 'text-font': ['Noto Sans Regular'], 'text-size': 12 }, paint: { ...txt, 'text-color': '#9cc0ff' } });
    vbIds.push('vb-waterlabel');
    addCollide(map);
    map.addSource('dev', { type: 'geojson', data: D.dev });
    map.addLayer({ id: 'dev', type: 'circle', source: 'dev', layout: { visibility: 'none' }, paint: { 'circle-radius': 7, 'circle-color': '#ffffff', 'circle-stroke-color': C.ink, 'circle-stroke-width': 2 } });
    D.validation.features.forEach((f) => {
      const p = f.properties; const c = CAT[p.category];
      const el = mkEl('vm', `Check point ${p.point_id}: ${c.label}`, p.point_id + ': ' + c.label, () => selectValidation(p.point_id, false));
      el.style.background = c.color; el.textContent = c.sym;
      valMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map)); mkLayer.appendChild(el);
    });
    D.priority.features.forEach((f) => {
      const p = f.properties;
      const el = mkEl('mk ' + p.confidence + (p.priority_rank <= 3 ? ' top g1' : p.priority_rank <= 8 ? ' g2' : ' g3'), `Place to check, rank ${p.priority_rank}: ${prioTitle(p)}`, `Rank ${p.priority_rank}: ${prioTitle(p)}`,
        () => (simple() ? openPlace(p.location_id, true) : selectPriority(p.location_id, false)));
      el.textContent = p.priority_rank; el.style.setProperty('--z', String(40 - p.priority_rank));
      markers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map)); mkLayer.appendChild(el);
    });

    map.on('click', 'dev', (e) => { const p = e.features[0].properties;
      popupAt([p.lon, p.lat], pp('Development point', esc(p.point_id), `Reference: ${esc(lbl(p.suggested_label))}<br>Our map: ${esc(lbl(p.model_output))}<br>Radar signal change: <span class="nw">${sg(p.d_vv_db)} dB</span>`, 'Used to set up the method, never to check it.'), null, 14); });
    const roadPop = (e) => { const f = e.features.find((x) => !x.properties.bridge); if (!f) return; const p = f.properties;
      const name = [p.ref, p.name].filter((x) => x && x !== 'null').map(esc).join(', ');
      popupAt(e.lngLat, pp(p.is_drivable ? 'Drivable road' : 'Track or service way (not counted as drivable)', `${esc(cap(p.highway))} road${name ? ': ' + name : ''}`,
        `${fmt(p.exposed_km, 2)} km of this piece is inside the mapped water (${esc(p.confidence)} confidence).`, 'Potentially exposed. Not a confirmed closure.'),
      roadDir(e.lngLat.lng, e.lngLat.lat, 60), 14); };
    map.on('click', 'roadsx', roadPop);
    map.on('click', 's-road', (e) => { if (simple() && role === 'road') roadPop(e); });
    map.on('click', 'sl-place', (e) => { if (!simple() || role !== 'resident' || countryOn) return; const f = e.features[0]; const c = f.geometry.coordinates;
      villageInfo(f.properties['name:latin'] || f.properties.name, c[0], c[1]); });
    ['dev', 'roadsx'].forEach((l) => { map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer')); map.on('mouseleave', l, () => (map.getCanvas().style.cursor = '')); });
    if (window.FLOODSCOPE_CROP) addCrop();
    setBase(base);
    onZoom();
    applyLayers();
    probe();
    if (simple()) { setTimeout(ensureOutline, 60); if (INTRO_FIRST && !startIntro()) { document.body.classList.remove('intro'); zarraGreeted = true; tourShow('hi'); } }
  });

  pre.on('load', () => {
    pre.addSource('pre', img('sar_pre_vv.jpg'));
    pre.addLayer({ id: 'pre', type: 'raster', source: 'pre', paint: { 'raster-fade-duration': 0, 'raster-opacity': SAR_OP, 'raster-contrast': SAR_CON } });
    pre.addSource('ofm', { type: 'vector', url: OFM_URL });
    addPerm(pre);
    addContext(pre, 'perm', 0.45);
    // the later flood outline, so the before image has something to read against when zoomed in;
    // added once the main map has settled, so it never delays the first picture
    const addLater = () => { if (!fvData() || pre.getSource('fvec')) return;
      pre.addSource('fvec', { type: 'geojson', data: fvData() });
      ['medium', 'high'].forEach((tn) => pre.addLayer({ id: 'fv-later-' + tn, type: 'line', source: 'fvec', filter: ['==', ['get', 't'], tn], minzoom: 12.5, layout: { 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-opacity': ZI(12.5, 0, 13.5, 0.7), 'line-width': ZI(13, 1, 17, 1.6), 'line-dasharray': [2, 2] } }, 'aoi'));
      applyLayers(); };
    if (map.loaded()) setTimeout(addLater, 0); else map.once('idle', addLater);
    pre.addSource('aoi', { type: 'geojson', data: D.aoi });
    pre.addLayer({ id: 'aoi', type: 'line', source: 'aoi', paint: AOI_PAINT });
    addNames(pre);
    addCollide(pre);
    sync();
    applyLayers();
  });

  // ---- popups: placed beside the feature, never on top of it -------------------
  let pop;
  const pp = (kicker, title, body, note) => `<div class="pp"><div class="pp-k">${kicker}</div><div class="pp-t">${title}</div>${body ? `<div class="pp-b">${body}</div>` : ''}${note ? `<div class="pp-n">${note}</div>` : ''}</div>`;
  const swipeOn = () => $('#swipe').checked && isRadar();
  const wrap = $('#mapwrap'); const divider = $('#divider'); let frac = 0.5;
  // zoom buttons and scale bar move up into the map frame, so place markers can never sit on top of them
  (() => { const cc = map.getContainer().querySelector('.maplibregl-control-container'); if (cc) wrap.appendChild(cc); })();
  function flyOpts(lon, lat, zoom) { const w = wrap.clientWidth; const on = swipeOn();
    return { center: [lon, lat], zoom, speed: 1.4, curve: 1.35, offset: [on ? Math.max(0, (frac - 0.5) * w + 0.13 * w) : 0, 0] }; }
  // direction (screen x right, y down) of the exposed road nearest to a point, or null
  function roadDir(lon, lat, maxM) {
    const k = Math.cos(lat * Math.PI / 180); let best = Infinity, dir = null; let bestD = Infinity, dirD = null; let drv = false;
    const seg = (a, b) => { const ax = (a[0] - lon) * k, ay = a[1] - lat, dx = (b[0] - a[0]) * k, dy = b[1] - a[1]; const L = dx * dx + dy * dy; if (!L) return;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)); const px = ax + t * dx, py = ay + t * dy; const d = px * px + py * py;
      const n = Math.sqrt(L);
      if (d < best) { best = d; dir = [dx / n, -dy / n]; }
      if (drv && d < bestD) { bestD = d; dirD = [dx / n, -dy / n]; } };
    D.roads_exposed.features.forEach((f) => { const g = f.geometry; if (!g || f.properties.bridge) return; drv = !!f.properties.is_drivable;
      const ls = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      ls.forEach((c) => { for (let i = 1; i < c.length; i++) seg(c[i - 1], c[i]); }); });
    if (dirD && Math.sqrt(bestD) * 111320 <= maxM) return dirD;   // the drivable road is what the popup talks about
    return Math.sqrt(best) * 111320 <= maxM ? dir : null;
  }
  const ANCH = [['bottom', 0, -1], ['left', 1, 0], ['right', -1, 0], ['top', 0, 1], ['bottom-left', 0.71, -0.71], ['bottom-right', -0.71, -0.71], ['top-left', 0.71, 0.71], ['top-right', -0.71, 0.71]];
  function pickAnchor(dir, pt, R) {
    const w = wrap.clientWidth, h = wrap.clientHeight, PW = 290, PH = 170;
    let best = 'bottom', bs = -1e9;
    ANCH.forEach(([name, vx, vy], i) => {
      let s = dir ? 1 - Math.abs(dir[0] * vx + dir[1] * vy) : (i === 0 ? 1 : 0.5);
      const x0 = vx > 0 ? pt.x + R : vx < 0 ? pt.x - R - PW : pt.x - PW / 2;
      const y0 = vy > 0 ? pt.y + R : vy < 0 ? pt.y - R - PH : pt.y - PH / 2;
      if (x0 < 8) s -= 2; if (x0 + PW > w - 8) s -= 2; if (y0 < 50) s -= 2; if (y0 + PH > h - 60) s -= 2; else if (y0 + PH > $('#legend').offsetTop - 8) s -= 0.6;
      s -= i * 0.001;
      if (s > bs) { bs = s; best = name; }
    });
    return best;
  }
  function popupAt(lngLat, html, dir, R, pt) {
    if (pop) pop.remove();
    const r = R || 16; const d = r * 0.71;
    const offset = { bottom: [0, -r], top: [0, r], left: [r, 0], right: [-r, 0], 'bottom-left': [d, -d], 'bottom-right': [-d, -d], 'top-left': [d, d], 'top-right': [-d, d] };
    const anchor = pickAnchor(dir, pt || map.project(lngLat), r + 8);
    pop = new maplibregl.Popup({ offset, anchor, maxWidth: '280px', focusAfterOpen: false }).setLngLat(lngLat).setHTML(html).addTo(map);
    wrap.appendChild(pop.getElement());
  }

  // ---- swipe -------------------------------------------------------------
  function setSwipe(f) {
    frac = Math.max(0, Math.min(1, f));
    const on = swipeOn(); const x = on ? frac : 0; const W = wrap.clientWidth;
    divider.style.left = (x * 100) + '%'; divider.style.display = on ? '' : 'none';
    divider.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
    divider.setAttribute('aria-valuetext', `${Math.round(frac * 100)}% of the map shows the radar image before the breach`);
    $('#map-pre').style.clipPath = `inset(0 ${(1 - x) * 100}% 0 0)`;
    // tags are pinned to the outer top corners; a tag steps aside before the divider can reach it
    const tp = $('#tag-pre'); const tq = $('#tag-post'); tp.style.display = ''; tq.style.display = '';
    const rq = W - tq.offsetLeft;   // distance from the right edge of the map to the left edge of the After tag
    tp.style.display = on && x * W > tp.offsetLeft + tp.offsetWidth + 14 ? '' : 'none';
    tq.style.display = !on || (1 - x) * W > rq + 14 ? '' : 'none';
    const hint = !isRadar() ? 'Works on the Radar and Change backgrounds only.' : $('#swipe').checked ? 'Drag the handle on the map, or use the arrow keys.' : 'Off. The map shows the view after the breach only.';
    $('#swipe-hint').textContent = hint; $('#swipe-row').title = hint;
  }
  let drag = false;
  divider.addEventListener('pointerdown', (e) => { drag = true; divider.setPointerCapture(e.pointerId); cancelAnimationFrame(swipeAnim); });
  divider.addEventListener('pointermove', (e) => { if (drag) { const r = wrap.getBoundingClientRect(); setSwipe((e.clientX - r.left) / r.width); } });
  divider.addEventListener('pointerup', () => { drag = false; });
  divider.addEventListener('pointercancel', () => { drag = false; });
  divider.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.02; let f = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') f = frac - step; else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') f = frac + step;
    else if (e.key === 'Home') f = 0; else if (e.key === 'End') f = 1;
    if (f !== null) { e.preventDefault(); cancelAnimationFrame(swipeAnim); setSwipe(f); }
  });
  $('#swipe').addEventListener('change', () => { setSwipe(frac); renderLegend(); });
  window.addEventListener('resize', () => setSwipe(frac));

  // ---- left panel --------------------------------------------------------
  function renderMode() {
    const m = D.metrics[mode]; const lo = D.metrics.conservative; const hi = D.metrics.liberal; const rep = D.metrics.baseline;
    const set = (k, key, d, long) => { $('#k-' + k).textContent = fmt(m[key], d);
      $('#r-' + k).textContent = mode === 'baseline' ? (long ? `range ${fmt(lo[key], d)} to ${fmt(hi[key], d)}` : `${fmt(lo[key], d)} – ${fmt(hi[key], d)}`) : `reported ${fmt(rep[key], d)}`;
      $('#r-' + k).title = mode === 'baseline' ? 'Lower bound to upper bound' : 'The reported estimate'; };
    set('flood', 'flood_ha', 0, true); set('crop', 'cropland_ha', 0); set('driv', 'drivable_km', 1); set('all', 'all_roads_km', 1);
    $('#mode-note').textContent = MODE_NOTE[mode];
    const rows = D.roads_by_class[mode].filter((r) => r.mapped_km > 0);
    let h = '<tr><th>Road type</th><th>km in water</th><th>km mapped</th><th>%</th></tr>'; let sd = 0, sa = 0;
    rows.forEach((r) => { sa += r.exposed_km; if (r.is_drivable) sd += r.exposed_km;
      h += `<tr class="${r.is_drivable ? '' : 'nd'}"><td>${esc(r.highway)}${r.is_drivable ? '' : ' *'}</td><td>${fmt(r.exposed_km, 2)}</td><td>${fmt(r.mapped_km, 1)}</td><td>${fmt(r.exposed_share_pct, 1)}</td></tr>`; });
    h += `<tr class="sum"><td>Drivable total</td><td>${fmt(sd, 2)}</td><td></td><td></td></tr><tr class="sum"><td>All types</td><td>${fmt(sa, 2)}</td><td></td><td></td></tr>`;
    $('#roads-table').innerHTML = h + '<caption class="hint">* not counted as drivable. Road types follow OpenStreetMap. Only the length inside the water is counted, not the whole road.</caption>';
    $$('#mode button').forEach((b) => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    applyLayers();
  }
  $$('#mode button').forEach((b) => b.addEventListener('click', () => { clearTimeout(modeTimer); modeTimer = null; mode = b.dataset.mode; renderMode(); }));

  function setBase(k) {
    if ((k === 'sat' && net.sat === false) || (k === 'osm' && net.ofm === false)) { toast(`${BASE_NAME[k]} needs internet. Showing Radar instead.`); k = 'post'; }
    $$('#base button').forEach((x) => { const on = x.dataset.base === k; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    base = k;
    showBase();
    $('#swipe').disabled = !isRadar();
    $('#swipe-row').classList.toggle('off', !isRadar());
    setSwipe(frac);
    applyLayers();
    onZoom();
    $('#tag-post').innerHTML = POST_TAG[k];
    updLoading();
  }
  // the background that is really drawn: the Expert choice, or the Simple choice (light | sat | radar)
  function showBase() {
    const k = effBase(); if (!map.getLayer('post')) return;
    vis('post', k === 'post'); vis('change', k === 'change'); vis('sat', k === 'sat');
    (window.__vbIds || []).forEach((id) => vis(id, k === 'osm'));
    (window.__slIds || []).forEach((id) => vis(id, k === 'light'));
    (window.__ovIds || []).forEach((id) => vis(id, !simple() && isRadar()));
    $$('#sbase button').forEach((x) => { const on = x.dataset.sbase === sBase; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
  }
  function setSBase(k) {
    if ((k === 'sat' && net.sat === false) || (k === 'light' && net.ofm === false)) { toast(`${k === 'sat' ? 'Satellite' : 'The light map'} needs internet. Showing Radar instead.`); k = 'radar'; }
    sBase = k; showBase(); applyLayers(); updLoading();
  }
  $$('#sbase button').forEach((b) => b.addEventListener('click', () => setSBase(b.dataset.sbase)));
  $$('#base button').forEach((b) => b.addEventListener('click', () => setBase(b.dataset.base)));
  $('#tag-post').innerHTML = POST_TAG.post;

  const chk = (l) => `<label class="chk"><input type="checkbox" data-layer="${l.id}" ${l.on ? 'checked' : ''}>${l.sw}<span>${esc(l.name)}</span></label>`;
  $('#layers').innerHTML = LAYERS.filter((l) => !l.more).map(chk).join('');
  $('#layers-more').innerHTML = LAYERS.filter((l) => l.more).map(chk).join('');
  $$('#layers input, #layers-more input').forEach((c) => c.addEventListener('change', () => { state[c.dataset.layer] = c.checked; if (c.dataset.layer === 'val') valAuto = false; applyLayers(); }));

  const P = D.provenance; const T = P.thresholds;
  $('#prov').innerHTML = [
    ['Sensor', 'Copernicus Sentinel-1A radar satellite, 10 m pixels'],
    ['Before', '23 Apr 2020, 01:30 UTC'], ['After', '5 May 2020, 01:30 UTC (breach: 1 May)'],
    ['Measured', 'inside the ' + fmt(P.pilot_area_ha) + ' ha analysis area, on a metric map grid'],
    ['Status', 'Preliminary, from radar. Not checked in the field.'],
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#prov-tech').innerHTML = `C-band radar, two polarisations (VV and VH). Areas and lengths are computed in ${esc(P.analysis_crs)} (UTM zone 42N).`;
  const sg = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + fmt(Math.abs(x), 1);
  const lbl = (s) => String(s).replace(/_/g, '-');
  const haF = (v) => fmt(v, v < 10 ? 1 : 0);
  const nw = (num, unit) => `<span class="nw">${num}&nbsp;${unit}</span>`;

  // ---- priority ----------------------------------------------------------
  const prio = D.priority.features.map((f) => f.properties);
  function prioTitle(p) {
    const parts = String(p.priority_reason).split('; '); const unc = p.confidence === 'uncertain';
    const head = parts[unc && parts.length > 1 ? 1 : 0];
    return cap(head.replace(' inside the mapped flood footprint', ' in the water').replace(' inside the mapped uncertain zone', ' in the weak-evidence zone').replace(' within 200 m of the uncertain zone', ' near the weak-evidence zone').replace(/ \(not counted in flood totals\)/, ''));
  }
  const BAR = [['road', 0.35, 'score_road'], ['crop', 0.30, 'score_cropland'], ['built', 0.25, 'score_settlement'], ['weak', 0.10, 'score_audit']];
  const card = (p) => {
    const unc = p.confidence === 'uncertain'; const bits = []; const rows = [];
    if (unc && p.uncertain_tier_ha >= 1) bits.push(`${nw(fmt(p.uncertain_tier_ha), 'ha')} weak evidence`);
    if (!unc && p.exposed_all_roads_km > 0) bits.push(`${nw(fmt(p.exposed_all_roads_km, 1), 'km')} roads`);
    if (!unc && p.flooded_cropland_ha >= 1) bits.push(`${nw(fmt(p.flooded_cropland_ha), 'ha')} cropland`);
    if (!unc && p.builtup_near_flood_ha >= 0.1) bits.push(`${nw(fmt(p.builtup_near_flood_ha, 1), 'ha')} built-up nearby`);
    // three tidy rows: road, cropland, settlement (plus the weak-evidence area where that is the reason)
    if (unc) rows.push(['Weak evidence', `${nw(haF(p.uncertain_tier_ha), 'ha')} with weak radar evidence, not counted in the totals`]);
    const other = p.exposed_all_roads_km - p.exposed_drivable_km;
    rows.push(['Road', p.exposed_all_roads_km > 0 ? (p.exposed_drivable_km > 0 ? `${nw(fmt(p.exposed_drivable_km, 2), 'km')}: all drivable roads inside the water in this ${nw('1', 'km')} square` : `No drivable road inside the water in this ${nw('1', 'km')} square`)
      + (other >= 0.005 ? `, plus ${nw(fmt(other, 2), 'km')} of tracks and service ways` : '') : `No mapped road inside the water in this ${nw('1', 'km')} square`]);
    rows.push(['Cropland', p.flooded_cropland_ha >= 0.05 ? `${nw(haF(p.flooded_cropland_ha), 'ha')} of cropland in the mapped water` : 'No cropland in the mapped water']);
    rows.push(['Settlement', p.builtup_near_flood_ha >= 0.05 ? `${nw(fmt(p.builtup_near_flood_ha, 1), 'ha')} of built-up land within ${nw('200', 'm')} of the water` : 'No built-up land within ' + nw('200', 'm') + ' of the water']);
    const conf = unc ? 'Needs a field check' : cap(p.confidence) + ' confidence';
    return `<div class="card${p.priority_rank <= 3 ? ' top' : ''}" data-id="${p.location_id}" tabindex="0" role="button" aria-pressed="false" aria-label="Rank ${p.priority_rank}: ${esc(prioTitle(p))}">
      <span class="rank ${p.confidence}">${p.priority_rank}</span>
      <div class="body"><div class="head">${esc(prioTitle(p))}</div>
      <div class="meta"><span class="nw"><i class="cd ${p.confidence}"></i><b>${conf}</b></span>${bits.map((b) => `<span class="nw">${b}</span>`).join('')}</div>
      <div class="bars" title="Share of the score from road, cropland, settlement and weak evidence">${BAR.map(([c, w, k]) => (w * p[k] > 0.004 ? `<span class="b-${c}" style="width:${w * p[k] * 100}%"></span>` : '')).join('')}</div>
      <div class="why"><dl class="facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="foot"><span class="nw">${p.location_id}</span><span class="nw">score ${fmt(p.priority_score, 2)}</span><span class="nw">${p.lat.toFixed(5)}&nbsp;N, ${p.lon.toFixed(5)}&nbsp;E</span></div>
      <div class="foot">Potentially exposed. Not confirmed damage or closure.</div></div></div></div>`;
  };
  (() => {
    const top = prio.filter((p) => p.priority_rank <= 3); const unc = prio.filter((p) => p.priority_rank > 3 && p.confidence === 'uncertain');
    const rest = prio.filter((p) => p.priority_rank > 3 && p.confidence !== 'uncertain');
    const grp = (t, n, list) => (list.length ? `<div class="grp">${t}<span>${n}</span></div>` + list.map(card).join('') : '');
    $('#prio-list').innerHTML = grp('Check first', 'highest scores', top) + grp('Then', `ranks ${rest.length ? rest[0].priority_rank + ' to ' + rest[rest.length - 1].priority_rank : ''}`, rest)
      + grp('Weak evidence', 'a field visit would settle it', unc);
  })();
  const onKey = (fn) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } };
  $$('#prio-list .card').forEach((c) => { c.addEventListener('click', () => selectPriority(c.dataset.id, true)); c.addEventListener('keydown', onKey(() => selectPriority(c.dataset.id, true))); });

  function markSel(kind, id) {   // one selection at a time, across both lists and both marker sets
    $$('#prio-list .card').forEach((c) => { const s = kind === 'prio' && c.dataset.id === id; c.classList.toggle('sel', s); c.setAttribute('aria-pressed', String(s)); });
    $$('#val-list .row').forEach((r) => { const s = kind === 'val' && r.dataset.id === id; r.classList.toggle('sel', s); r.setAttribute('aria-pressed', String(s)); });
    markers.forEach((m, i) => m.getElement().classList.toggle('sel', kind === 'prio' && prio[i].location_id === id));
    valMarkers.forEach((m, i) => m.getElement().classList.toggle('sel', kind === 'val' && vals[i].point_id === id));
  }

  function selectPriority(id, fly) {
    const p = prio.find((x) => x.location_id === id); if (!p) return;
    if (simple()) { openPlace(id, true); return; }   // Simple view: the place opens in the side drawer
    clearTransient();
    showTab('priority');
    if (!state.prio) { state.prio = true; applyLayers(); }
    markSel('prio', id);
    const cardEl = document.querySelector(`#prio-list .card[data-id="${id}"]`); if (cardEl) cardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    let pt;
    if (fly) { const o = flyOpts(p.lon, p.lat, 13.6); map.flyTo(o); pt = { x: wrap.clientWidth / 2 + o.offset[0], y: wrap.clientHeight / 2 }; }
    popupAt([p.lon, p.lat], pp(`Place to check &middot; rank ${p.priority_rank} of ${prio.length}`, esc(prioTitle(p)),
      `${p.confidence === 'uncertain' ? 'Weak radar evidence: needs a field check' : cap(p.confidence) + ' confidence'} &middot; ${esc(p.location_id)}`,
      'Potentially exposed. Not confirmed damage or closure.'), roadDir(p.lon, p.lat, 500), 26, pt);
  }

  // ---- validation --------------------------------------------------------
  const vals = D.validation.features.map((f) => f.properties);
  const vc = D.validation_counts; const total = Object.values(vc).reduce((a, b) => a + b, 0);
  const vsym = (c) => `<i class="vsym" style="background:${c.color}">${c.sym}</i>`;
  $('#val-counts').innerHTML = `<div class="verdict"><b>${total} points checked</b>Every result is shown.
    <span>${vc.correctly_detected_flooding} water agreed, ${vc.correctly_non_flooded} dry agreed, ${vc.missed_flooding} missed, ${vc.false_positive} false alarm, ${vc.uncertain_case} where the reference itself is unsure.</span></div>`
    + '<div class="counts">' + Object.entries(CAT).map(([k, c]) => `<div title="${esc(c.label)}"><b>${vsym(c)}${vc[k]}</b><span>${c.short}</span></div>`).join('')
    + `</div><p class="hint">All ${total} points are reported in 5 separate groups: ${Object.keys(CAT).map((k) => vc[k]).join(' + ')} = ${total}.</p>`;
  $('#val-list').innerHTML = '<div class="grp">All check points<span>radar signal change</span></div>' + vals.map((v) => `<div class="row" data-id="${v.point_id}" tabindex="0" role="button" aria-pressed="false">${vsym(CAT[v.category])}<b>${v.point_id}</b><span class="dim">${CAT[v.category].short}</span><span class="r" title="Change in the radar signal between the two images, in decibels (main channel)">${sg(v.d_vv_db)} dB</span></div>`).join('');
  $$('#val-list .row').forEach((r) => { r.addEventListener('click', () => selectValidation(r.dataset.id, true)); r.addEventListener('keydown', onKey(() => selectValidation(r.dataset.id, true))); });
  const VAL_EMPTY = '<div class="empty">Select a point in the list or on the map to see its radar evidence.</div>';
  $('#val-detail').innerHTML = VAL_EMPTY;
  const LANDCOVER = { 10: 'tree cover', 20: 'shrubland', 30: 'grassland', 40: 'cropland', 50: 'built-up', 60: 'bare or sparse vegetation', 80: 'permanent water', 90: 'wetland' };

  function dbChart(v) {
    const W = 320, H = 192, L = 34, R = 8, top = 16, bot = 50, lo = -28, hi = 0;
    const y = (d) => top + (H - top - bot) * (hi - Math.max(lo, Math.min(hi, d))) / (hi - lo);
    const bars = [['before', v.vv_pre_db, '#7f8ba3'], ['after', v.vv_post_db, '#eef2fa'], ['before', v.vh_pre_db, '#7f8ba3'], ['after', v.vh_post_db, '#eef2fa']];
    const bw = (W - L - R) / bars.length; const bx = (i) => L + i * bw + 10; const cx = (i) => bx(i) + (bw - 20) / 2;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Radar signal before and after, in decibels, for both channels" font-family="inherit">`;
    for (let d = 0; d >= lo; d -= 7) s += `<line x1="${L}" x2="${W - R}" y1="${y(d)}" y2="${y(d)}" stroke="#26324a"/><text x="${L - 6}" y="${y(d) + 4}" fill="#97a3ba" font-size="13" text-anchor="end">${d}</text>`;
    bars.forEach(([, d, c], i) => { s += `<rect x="${bx(i)}" y="${y(hi)}" width="${bw - 20}" height="${y(d) - y(hi)}" fill="${c}" rx="2"/>`; });
    // open-water level: drawn before the values, which sit on their own background, so it never strikes through a number
    const yt = y(T.vv_post_open_water_db);
    s += `<line x1="${L}" x2="${L + 2 * bw}" y1="${yt}" y2="${yt}" stroke="#161f31" stroke-width="4"/><line x1="${L}" x2="${L + 2 * bw}" y1="${yt}" y2="${yt}" stroke="#b3a6ff" stroke-width="1.5" stroke-dasharray="5 4"/>`;
    bars.forEach(([n, d], i) => { const ly = Math.min(y(d) + 5, H - bot - 21);
      s += `<rect x="${cx(i) - 23}" y="${ly}" width="46" height="19" rx="4" fill="#0f1624" stroke="#34425f"/><text x="${cx(i)}" y="${ly + 14}" fill="#eef2fa" font-size="13" font-weight="600" text-anchor="middle">${sg(d)}</text>`
        + `<text x="${cx(i)}" y="${H - bot + 17}" fill="#97a3ba" font-size="13" text-anchor="middle">${n}</text>`; });
    [['Main channel', 0], ['Second channel', 2]].forEach(([n, i]) => { const x0 = bx(i), x1 = bx(i + 1) + bw - 20;
      s += `<line x1="${x0}" x2="${x1}" y1="${H - bot + 25}" y2="${H - bot + 25}" stroke="#34425f"/><text x="${(x0 + x1) / 2}" y="${H - 7}" fill="#c5cedf" font-size="13" text-anchor="middle">${n}</text>`; });
    return s + '<text x="0" y="11" fill="#97a3ba" font-size="13">dB</text></svg>';
  }

  function selectValidation(id, fly) {
    const v = vals.find((x) => x.point_id === id); if (!v) return;
    if (simple()) setView('expert', false);   // check points are Expert detail
    clearTransient();
    showTab('validation'); const c = CAT[v.category];
    markSel('val', id);
    const tierTxt = { high: 'high confidence', medium: 'medium confidence', uncertain: 'weak evidence, not counted', none: 'not mapped as water' }[v.map_tier] || v.map_tier;
    const lc = LANDCOVER[v.worldcover_class];
    $('#val-detail').innerHTML = `<div class="box"><h4>${vsym(c)}${v.point_id}<span>${c.label}</span></h4>
      <dl class="kv"><dt>Optical reference, 4 May</dt><dd><b>${esc(lbl(v.suggested_label))}</b></dd>
      <dt>Our radar map, 5 May</dt><dd><b>${esc(lbl(v.model_output))}</b> <span class="pill ${v.confidence === 'n/a' ? 'na' : v.confidence}">${esc(tierTxt)}</span></dd>
      <dt>Radar signal change</dt><dd><span class="nw"><b>${sg(v.d_vv_db)} dB</b> main channel,</span> <span class="nw"><b>${sg(v.d_vh_db)} dB</b> second channel</span></dd>
      ${lc ? `<dt>Land cover</dt><dd>${cap(lc)}</dd>` : ''}</dl>
      ${dbChart(v)}
      <div class="note">Radar signal before (grey) and after (white). New water makes it drop by more than 3 dB. Dashed line: the level of open water on the main channel.</div>
      <p><b>Likely explanation.</b> ${esc((String(v.notes).replace(/^.*?: /, '')).replace(/^./, (ch) => ch.toUpperCase()))}</p>
      <details class="tech"><summary>Technical detail</summary><p>Main channel = VV polarisation, second channel = VH. Open-water level for VV after the breach: ${T.vv_post_open_water_db} dB.
      Optical water index (MNDWI) ${fmt(v.s2_pre_mndwi, 2)} &rarr; ${fmt(v.s2_post_mndwi, 2)}. Land cover: ESA WorldCover class ${v.worldcover_class}.</p></details></div>`;
    $('#tab-validation').scrollTop = 0;
    let pt;
    if (fly) { const o = flyOpts(v.lon, v.lat, 14); map.flyTo(o); pt = { x: wrap.clientWidth / 2 + o.offset[0], y: wrap.clientHeight / 2 }; }
    popupAt([v.lon, v.lat], pp(`Check point &middot; ${esc(v.point_id)}`, c.label, `Radar signal change: <span class="nw">${sg(v.d_vv_db)} dB</span>`, 'Full evidence is in the panel on the right.'), null, 20, pt);
  }

  // ---- method + export ---------------------------------------------------
  const tech = (t) => `<details class="tech"><summary>Technical detail</summary><p>${t}</p></details>`;
  $('#method').innerHTML = `
    <h4>How the new water was found</h4>
    <ol>
      <li><b>Clean the radar images.</b> Radar images are grainy. The grain is smoothed first, so that single pixels do not decide the result.
        ${tech(`Lee speckle filter, ${T.lee_window_px}x${T.lee_window_px} pixel window, in linear power, on all four Sentinel-1A bands (VV and VH polarisation, before and after).`)}</li>
      <li><b>Look for places that turned dark.</b> Smooth open water reflects the radar pulse away from the satellite, so new water looks dark. Only a <b>drop</b> in the signal counts.
        ${tech('Change <code>d = after - before</code> in decibels, for each polarisation (dVV, dVH). The rule is directional: an absolute difference is not used.')}</li>
      <li><b>Leave out water that was already there.</b> Canals, ponds and the reservoir are removed. The edge of the drained reservoir got <b>brighter</b>, not darker, so it cannot be counted as flooding.
        ${tech('<code>permanent_water_mask == 1</code> is excluded (EC JRC Global Surface Water). The reservoir drawdown margin has a positive change and fails the directional rule.')}</li>
      <li><b>Grade the evidence in three levels</b> instead of one yes or no answer.
        <ul><li><span class="pill high">High confidence</span> both radar channels dropped and the surface is as dark as open water.</li>
        <li><span class="pill medium">Medium confidence</span> one channel dropped and the surface is dark.</li>
        <li><span class="pill uncertain">Weak evidence</span> a drop that is weak, or on a surface that is not dark. Shown on the map, never counted in the totals.</li></ul>
        ${tech(`High: dVV &lt; ${T.d_vv_strong_db} dB and dVH &lt; ${T.d_vh_strong_db} dB and VV after &lt; ${T.vv_post_open_water_db} dB. Medium: one polarisation dropped and the surface is dark by an Otsu split of the after image (VV &lt; ${T.vv_post_dark_otsu_db} dB or VH &lt; ${T.vh_post_dark_otsu_db} dB). Weak evidence: the remaining decreases.`)}</li>
      <li><b>Tidy up.</b> Very small specks are removed and small holes inside the water are filled.
        ${tech(`Patches below ${T.min_patch_ha} ha removed, enclosed holes up to ${T.max_hole_ha} ha filled.`)}</li>
      <li><b>Measure what the water touches.</b> Cropland is counted by area. Roads are counted only for the length that lies inside the water.
        ${tech(`All areas and lengths are computed in ${esc(P.analysis_crs)} (UTM zone 42N). Cropland: pixel count of ESA WorldCover 2020 class 40 inside the flood mask. Roads: OpenStreetMap lines clipped to the flood footprint. Places to check are scored on a grid of 1 km cells.`)}</li>
    </ol>
    <h4>How the settings were chosen</h4>
    <p>From how radar behaves over water, from the images themselves, and from <b>10 development points</b> only. The 36 check points were looked at once, after every setting was fixed.</p>
    ${tech('Thresholds come from SAR backscatter physics, label-free Otsu statistics of the after scene, and the 10 development points. No threshold was adjusted on the 36 check points.')}
    <h4>Known limits</h4>
    <ul>
      <li>The 36 check points describe that sample, not the accuracy of the whole map.</li>
      <li>The optical reference is from 4 May and the radar image from 5 May: water may have spread or drained in that day.</li>
      <li>5 May is four days after the breach, not necessarily the largest extent everywhere.</li>
      <li>Water can be missed under standing crops, next to buildings and where wind roughens the surface.</li>
      <li>Freshly irrigated or smoothed wet fields can be mistaken for flood water.</li>
      <li>The road map is newer than May 2020, so road figures are indicative.</li>
      <li>No terrain model is used. The plain is flat, so radar shadow is not expected.</li>
      <li>On the map, water outlines are smoothed and gaps under 60 m between exposed road pieces are joined, so the picture is easier to read. Numbers always come from the unsmoothed analysis.</li>
    </ul>
    ${tech('Misses are expected under emergent vegetation and from double bounce near buildings. No DEM or HAND (height above nearest drainage) filter is applied.')}
    <h4>Checking in the field</h4>
    <p>The download includes a checklist for field teams: one photo and one satellite position for each place to check.</p>
    ${tech('Uzbekistan is outside the EGNOS footprint. The field pack asks inspectors to record a Galileo HAS-corrected, OSNMA-authenticated position with every photo.')}`;

  const dl = ([f, d]) => `<a class="dl" href="../outputs/${f}" download>${d}<small>${f}</small></a>`;
  $('#exports').innerHTML = '<h3>For the response team</h3>' + [
    ['priority_locations.csv', 'The 15 places to check, with coordinates'],
    ['field_verification_pack_galileo.geojson', 'Field checklist with satellite positioning'],
    ['summary_metrics.csv', 'The four headline numbers and the 36 check points'],
  ].map(dl).join('') + '<h3>Map layers for GIS software</h3>' + [
    ['new_flood_extent.gpkg', 'New water polygons with confidence'],
    ['exposed_roads.gpkg', 'Road pieces in the water'],
    ['exposed_cropland.tif', 'Cropland in the water (raster)'],
  ].map(dl).join('') + '<h3>Tables and run record</h3>' + [
    ['exposed_roads_by_class.csv', 'Road km by road type'],
    ['validation_results.csv', 'All 36 check points, one row each'],
    ['priority_locations.geojson', 'The 15 places as GeoJSON'],
    ['sensitivity_metrics.csv', 'Lower bound, reported and upper bound'],
    ['run_provenance.json', 'Images, settings and all parameters'],
  ].map(dl).join('');

  // ---- tabs + toolbar ----------------------------------------------------
  function showTab(t, keepLayers) {
    $$('.tabs button').forEach((b) => { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    $$('.tab').forEach((x) => x.classList.toggle('on', x.id === 'tab-' + t));
    const changed = curTab !== t; curTab = t;
    if (t === 'validation' && !state.val && !keepLayers) { state.val = true; valAuto = true; applyLayers(); }  // points appear when you ask about trust
    else if (t !== 'validation' && valAuto) { valAuto = false; state.val = false; if (pop && $('#val-list .row.sel')) { pop.remove(); pop = null; } applyLayers(); }  // and leave with the tab
    else if (changed) renderLegend();
  }
  $$('.tabs button').forEach((b, i, all) => {
    b.addEventListener('click', () => showTab(b.dataset.tab));
    b.addEventListener('keydown', (e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
      e.preventDefault(); const n = all[(i + d + all.length) % all.length]; showTab(n.dataset.tab); n.focus(); });
  });
  showTab('priority');

  // ---- one place that clears transient things; Reset restores the full initial state ------
  let swipeAnim; let modeTimer = null;
  function clearTransient() {   // popups, running animations and timers
    if (pop) { pop.remove(); pop = null; }
    cancelAnimationFrame(swipeAnim);
    if (modeTimer) { clearTimeout(modeTimer); modeTimer = null; if (mode !== 'baseline') { mode = 'baseline'; renderMode(); } }
  }
  function clearSelection() {
    clearTransient();
    markSel(null, null);
    $('#val-detail').innerHTML = VAL_EMPTY;
    $('#export-msg').textContent = '';
    $$('#steps button').forEach((x) => { x.classList.remove('on'); x.removeAttribute('aria-current'); });
  }
  $('#btn-home').addEventListener('click', () => {
    clearSelection();
    chip('toast', null);
    mode = 'baseline'; valAuto = false; setTip(false);
    LAYERS.forEach((l) => { state[l.id] = l.on; });
    $('#swipe').checked = true; frac = 0.5;
    endIntro(true); tourShow('off'); closeHow(); closeDrawer(true); sBase = net.ofm === false ? 'radar' : 'light';
    setBase('post');
    renderMode();
    showTab('priority', true);
    $$('details').forEach((d) => { d.open = false; });
    setLegend(true);
    ['#left', '#tab-priority', '#tab-validation', '#tab-method', '#tab-export'].forEach((s) => { $(s).scrollTop = 0; });
    map.stop();
    map.fitBounds(bounds, fit());
  });

  // ---- one-click export + guided five-step flow -----------------------------
  function exportCsv() {
    const cols = ['location_id', 'lat', 'lon', 'asset_type', 'priority_rank', 'priority_reason', 'confidence', 'notes'];
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const NL = String.fromCharCode(10);
    const csv = cols.join(',') + NL + prio.map((p) => cols.map((c) => q(p[c])).join(',')).join(NL) + NL;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'priority_locations.csv'; document.body.appendChild(a); a.click(); a.remove();
    $('#export-msg').textContent = `Saved ${prio.length} places with latitude and longitude. Same file as outputs/priority_locations.csv.`;
  }
  $('#btn-export').addEventListener('click', exportCsv);

  const STEPS = {
    1: () => { markSel(null, null); showTab('priority', true); if (!isRadar()) setBase('post'); $('#swipe').checked = true; setSwipe(0.5); map.fitBounds(bounds, fit());
      const t0 = performance.now();
      const tick = (t) => { const k = Math.min(1, (t - t0) / 3600); setSwipe(0.5 + 0.32 * Math.sin(k * 2 * Math.PI)); if (k < 1) swipeAnim = requestAnimationFrame(tick); };
      swipeAnim = requestAnimationFrame(tick); },
    2: () => { markSel(null, null); let i = 0; const seq = ['conservative', 'liberal', 'baseline'];
      const next = () => { mode = seq[i++]; modeTimer = i < seq.length ? setTimeout(next, 1400) : null; renderMode(); }; next(); },
    3: () => selectPriority(prio[0].location_id, true),
    4: () => { const fp = vals.find((v) => v.category === 'false_positive') || vals[0]; selectValidation(fp.point_id, true); },
    5: () => { markSel(null, null); showTab('priority', true); exportCsv(); $('#tab-priority').scrollTop = 0; },
  };
  $$('#steps button').forEach((b) => b.addEventListener('click', () => {
    clearTransient();
    $$('#steps button').forEach((x) => { x.classList.toggle('on', x === b); if (x === b) x.setAttribute('aria-current', 'step'); else x.removeAttribute('aria-current'); });
    STEPS[b.dataset.step]();
  }));

  // the "what does this mean" note opens inline, below the row, so it never covers the numbers it explains
  function setTip(open) { $('#cap-tip').classList.toggle('open', open); $('#cap-info').setAttribute('aria-expanded', String(open)); }
  $('#cap-info').addEventListener('click', () => setTip(!$('#cap-tip').classList.contains('open')));

  // ======================= Simple view ==========================================
  // Same data as the Expert panels (window.FLOODSCOPE), fewer words. Nothing here changes a number.
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dt = (s) => { const a = String(s).split('-'); return `${+a[2]} ${MON[+a[1] - 1]} ${a[0]}`; };
  const PRE_D = dt(P.pre_date); const POST_D = dt(P.post_date);
  const MB = D.metrics.baseline; const MLO = D.metrics.conservative; const MHI = D.metrics.liberal;
  $('#s-k-flood').textContent = fmt(MB.flood_ha); $('#s-k-crop').textContent = fmt(MB.cropland_ha);
  $('#s-k-driv').textContent = fmt(MB.drivable_km, 1); $('#s-k-prio').textContent = String(prio.length);
  const grpOf = (r) => (r <= 3 ? 1 : r <= 8 ? 2 : 3);
  const GNAME = { 1: 'Check first', 2: 'Check next', 3: 'Check after that' };
  const CONF = { high: ['High confidence', 'both radar signals dropped clearly.'], medium: ['Medium confidence', 'one radar signal dropped clearly.'],
    uncertain: ['Low confidence', 'the radar signal dropped only a little. Needs a field check.'] };
  // plain title and one-sentence reason for a place, from the same fields the Expert card uses
  function sInfo(p) {
    const m = /([\d.]+) km of (\w+) road(?: \(([^,)]+))?/.exec(p.priority_reason) || []; const cls = m[2];
    const major = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(cls);
    const road = major ? `${cls} road${m[3] ? ' ' + m[3] : ''}` : cls === 'residential' ? 'residential street' : cls === 'service' ? 'service road' : cls ? 'local road' : '';
    const crop = p.flooded_cropland_ha; const built = p.builtup_near_flood_ha; let title; let why;
    if (p.confidence === 'uncertain') {
      title = major ? `Possible water near ${road}` : /built-up/.test(p.priority_reason) ? 'Possible water near a settlement' : 'Possible water on farmland';
      why = `The radar shows only a weak sign of water over ${haF(p.uncertain_tier_ha)} ha here, so it is not counted as flooded until someone checks.`;
    } else if (!road) {
      title = 'Cropland in the water'; why = `The mapped water covers ${haF(crop)} ha of cropland here.`;
    } else {
      title = cap(road) + (!major && crop >= 20 ? ' and cropland' : '') + ' in the water';
      why = `The mapped water covers ${fmt(+m[1], 2)} km of this road` + (crop >= 1 ? ` and ${haF(crop)} ha of cropland` : '') + (built >= 0.1 ? `, with ${fmt(built, 1)} ha of built-up land within 200 m` : '') + '.';
    }
    return { title, why };
  }
  const coordTxt = (p) => `${p.lat.toFixed(5)} N, ${p.lon.toFixed(5)} E`;

  // ---- side drawer: the list of places, or one place -----------------------------
  const drawer = $('#s-drawer'); const dBody = $('#s-drawer-body'); let placeId = null; let lastFocus = null;
  const selPin = (id) => markers.forEach((m, i) => m.getElement().classList.toggle('sel', !!id && prio[i].location_id === id));
  function openDrawer(html) {
    if (!drawer.classList.contains('open')) lastFocus = document.activeElement;
    dBody.innerHTML = html; dBody.scrollTop = 0;
    drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); document.body.classList.add('drawer-open');
    $('#s-close').focus({ preventScroll: true });
  }
  function closeDrawer(noFocus) {
    if (!drawer.classList.contains('open')) return;
    drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); document.body.classList.remove('drawer-open');
    $('#s-card-list').setAttribute('aria-expanded', 'false');
    if (simple()) selPin(null);
    placeId = null;
    if (!noFocus && lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }
  function openList() {
    placeId = null; selPin(null);
    const list = prio.filter(roleHas); const all = list.length === prio.length;
    openDrawer(`<h2 class="s-h">Places to check first</h2><p class="s-p">${all ? `${prio.length} places, ranked by what the mapped water touches: roads, cropland and homes.` : `${list.length} of the ${prio.length} ranked places involve ${role === 'road' ? 'a road' : 'cropland'}.`} Choose one to go there.</p>`
      + [1, 2, 3].map((g) => { const rows = list.filter((p) => grpOf(p.priority_rank) === g); return rows.length ? `<div class="s-grp">${GNAME[g]}</div>` + rows.map((p) =>
        `<button type="button" class="s-row" data-place="${p.location_id}"><span class="s-pin g${g}">${p.priority_rank}</span><span>${esc(sInfo(p).title)}</span></button>`).join('') : ''; }).join(''));
    $('#s-card-list').setAttribute('aria-expanded', 'true');
  }
  function openPlace(id, fly) {
    const p = prio.find((x) => x.location_id === id); if (!p) return;
    if (!simple()) { selectPriority(id, fly); return; }
    endIntro(true);
    if (!roleHas(p)) setRole('everyone', true);   // a place outside the role's filter (search, shared link): show every pin again
    const i = sInfo(p); const g = grpOf(p.priority_rank); const c = CONF[p.confidence] || CONF.medium;
    const fact = (ic, v, t) => `<li><i aria-hidden="true">${ic}</i><b>${v}</b><span>${t}</span></li>`;
    openDrawer(`<button type="button" class="s-link s-back" data-act="list">&lsaquo; All ${prio.filter(roleHas).length} places</button>
      <div class="s-rank"><span class="s-pin big g${g}">${p.priority_rank}</span><span><b>${GNAME[g]}</b>Place ${p.priority_rank} of ${prio.length}</span></div>
      <h2 class="s-h">${esc(i.title)}</h2>
      <p class="s-p">${esc(i.why)}</p>
      <ul class="s-facts">${fact('&#9644;', fmt(p.exposed_drivable_km, 2) + ' km', 'all drivable roads inside the water in this 1 km square')}${fact('&#9638;', haF(p.flooded_cropland_ha) + ' ha', 'of cropland in the water')}${fact('&#8962;', fmt(p.builtup_near_flood_ha, 1) + ' ha', 'of built-up land within 200 m')}</ul>
      <div class="s-conf ${p.confidence}"><b>${c[0]}:</b> ${c[1]}</div>
      <dl class="s-meta"><dt>Coordinates</dt><dd><span>${coordTxt(p)}</span><button type="button" class="s-copy" data-act="copy" data-copy="${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}">Copy</button></dd>
      <dt>Images</dt><dd>Before: ${PRE_D} &middot; After: ${POST_D}</dd></dl>
      <button type="button" class="primary" data-act="expert">See the radar evidence (Expert view)</button>
      <p class="s-foot">Potentially exposed is not confirmed damage or closure.</p>`);
    placeId = id; selPin(id); $('#s-card-list').setAttribute('aria-expanded', 'false');
    if (fly !== false) map.flyTo({ center: [p.lon, p.lat], zoom: 13.2, speed: 1.2, curve: 1.4, offset: [wrap.clientWidth > 900 ? -30 : 0, 0] });
  }
  function copyText(text, done) {
    const ok = () => done(true);
    const old = () => { try { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); const r = document.execCommand('copy'); ta.remove(); done(r); } catch (err) { done(false); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, old); else old();
  }
  dBody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.place) openPlace(b.dataset.place, true);
    else if (b.dataset.act === 'list') openList();
    else if (b.dataset.act === 'copy') copyText(b.dataset.copy, (r) => { b.textContent = r ? 'Copied' : 'Select and copy'; setTimeout(() => { b.textContent = 'Copy'; }, 1600); });
    else if (b.dataset.act === 'expert') setView('expert');
    else if (b.dataset.act === 'flood') exitCountry(false);
    else if (b.dataset.act === 'next') country(ctryAt % CTRY.length + 1);
  });
  $('#s-close').addEventListener('click', () => closeDrawer());
  $('#s-card-list').addEventListener('click', () => { if (drawer.classList.contains('open') && !placeId) closeDrawer(); else openList(); });

  // ---- "How do we know?" -------------------------------------------------------
  function closeHow() { $('#s-how').hidden = true; $('#s-how-btn').setAttribute('aria-expanded', 'false'); }
  $('#s-how-btn').addEventListener('click', (e) => { e.stopPropagation(); const open = $('#s-how').hidden; $('#s-how').hidden = !open; $('#s-how-btn').setAttribute('aria-expanded', String(open)); });
  $('#s-how-expert').addEventListener('click', () => setView('expert', false));
  document.addEventListener('click', (e) => { if (!$('#s-how').hidden && !e.target.closest('#s-how')) closeHow(); });

  // ---- view switch -------------------------------------------------------------
  function setView(v, carry) {
    v = v === 'expert' ? 'expert' : 'simple';
    const syncBtn = () => $$('#view button').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    if (v === view) { syncBtn(); return; }
    if (countryOn) exitCountry(true);
    const sel = carry === false ? null : (typeof carry === 'string' ? carry : placeId);   // a place open in Simple stays selected in Expert
    endIntro(true); stopPulse(); tourShow('off'); closeHow(); closeDrawer(true); clearSelection(); chip('toast', null);
    view = v; document.body.classList.toggle('v-simple', v === 'simple'); document.body.classList.toggle('v-expert', v === 'expert');
    syncBtn();
    try { const u = new URL(location.href); u.searchParams.set('view', v); history.replaceState(null, '', u); } catch (err) { /* file:// or sandboxed: the switch still works */ }
    map.resize(); pre.resize();
    showBase(); setSwipe(frac); applyLayers(); onZoom(); updLoading();
    if (v === 'simple') ensureOutline(); else sync();
    if (v === 'expert' && sel) selectPriority(sel, true);
    else { map.stop(); map.fitBounds(bounds, { ...fit(), duration: 0 }); }
    if (v === 'expert') sync();
  }
  $$('#view button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $$('#view button').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });

  // ---- short pulses that point at a layer (guide only) ---------------------------
  let pulseT = []; let pulseRest = [];
  function stopPulse() { pulseT.forEach(clearTimeout); pulseT = [];
    if (simple() && !introOn) pulseRest.forEach(([id, prop, rest]) => { if (map.getLayer(id)) map.setPaintProperty(id, prop, rest()); });
    pulseRest = []; $('#s-cards').classList.remove('hl'); }
  function pulse(id, prop, hot, rest, n) {
    if (!map.getLayer(id) || RM) return; pulseRest.push([id, prop, rest]);
    for (let i = 0; i < n * 2; i++) pulseT.push(setTimeout(() => { if (simple() && !introOn && map.getLayer(id)) map.setPaintProperty(id, prop, i % 2 ? rest() : hot); }, 300 + i * 480));
  }
  const goHome = () => { map.stop(); map.fitBounds(bounds, { ...fit(), duration: RM ? 0 : 900 }); };

  // ---- Zarra, the guide: a scripted four-step tour (fixed text and live numbers) --------------
  const bubble = $('#sardo-bubble'); let tourAt = 'off';
  const VC = D.validation_counts; const vOk = VC.correctly_detected_flooding + VC.correctly_non_flooded; const vBad = VC.false_positive + VC.missed_flooding;
  const vAll = Object.values(VC).reduce((a, b) => a + b, 0);
  const TOUR = [
    ['Where is the water?', `The blue area is land that was dry on ${PRE_D.replace(/ \d{4}$/, '')} and under water on ${POST_D.replace(/ \d{4}$/, '')}.`,
      () => { closeDrawer(true); goHome(); pulse('s-flood', 'fill-opacity', 0.22, sFloodOp, 3); }],
    ['What does the water touch?', `About ${fmt(MB.flood_ha)} hectares, including ${fmt(MB.cropland_ha)} hectares of farmland and ${fmt(MB.drivable_km, 1)} km of roads people drive on.`,
      () => { closeDrawer(true); goHome(); $('#s-cards').classList.add('hl'); pulse('s-road-case', 'line-color', '#FFEB3B', () => '#ffffff', 4); }],
    ['Where should teams go first?', `We ranked ${prio.length} places. Red pins first: this one is a main road inside the water.`,
      () => openPlace(prio[0].location_id, true)],
    ['How sure are we?', `We checked ${vAll} points against a second satellite: ${vOk} matched, ${vBad} did not, ${VC.uncertain_case} were unclear. Experts can see every detail in Expert view.`,
      () => { closeDrawer(true); goHome(); }],
  ];
  // ---- Ask Zarra: six fixed questions, answered with fixed sentences and the live numbers (no model, no network) ----
  const NUMW = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const noYear = (d) => d.replace(/ \d{4}$/, '');
  const MONF = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dtF = (s) => { const a = String(s).split('-'); return `${+a[2]} ${MONF[+a[1] - 1]} ${a[0]}`; };
  const PRE_F = dtF(P.pre_date); const POST_F = dtF(P.post_date);
  const top1 = prio.find((p) => p.priority_rank === 1) || prio[0];
  const toExpert = (fn) => { setView('expert', false); fn(); };
  const QA = [
    { q: 'How big is the flood?', kw: { big: 2, size: 2, area: 2, hectare: 2, large: 2, extent: 2, pitch: 2, much: 1, flood: 1 },
      a: () => `About ${fmt(MB.flood_ha)} hectares of land that was dry on ${noYear(PRE_F)} was under water on ${noYear(POST_F)}. That is roughly ${fmt(Math.round(MB.flood_ha / 0.714 / 1000) * 1000)} football pitches. The honest range is ${fmt(Math.min(MLO.flood_ha, MHI.flood_ha))} to ${fmt(Math.max(MLO.flood_ha, MHI.flood_ha))} hectares.`,
      act: () => TOUR[0][2]() },
    { q: 'What does the water touch?', kw: { touch: 2, road: 2, crop: 2, farm: 2, expos: 2, damage: 2, affect: 2, what: 1, water: 1 },
      a: () => `${fmt(MB.cropland_ha)} hectares of farmland and ${fmt(MB.drivable_km, 1)} km of roads people drive on are inside the mapped water. That means potentially exposed, not confirmed damage.`,
      act: () => { closeDrawer(true); const c = $('#s-cards'); void c.offsetWidth; c.classList.add('hl'); } },
    { q: 'Where should teams go first?', kw: { first: 2, priorit: 2, team: 2, start: 2, pin: 2, urgent: 2, go: 1, where: 1 },
      a: () => { const i = sInfo(top1); return `Start with the red pins. Number 1 is ${i.title}: ${i.why}`; },
      act: () => openPlace(top1.location_id, true) },
    { q: 'How do you know it is water?', kw: { radar: 2, know: 2, dark: 2, detect: 2, method: 2, how: 1, satellite: 1, work: 1 },
      a: () => 'Radar bounces off rough ground but slides off smooth water, so water looks dark. We compare a picture from before the breach with one from after. Only places that turned dark count.',
      btn: ['x4', 'Show me the two pictures'] },
    { q: 'Can I trust this map?', kw: { trust: 2, sure: 2, accur: 2, check: 2, correct: 2, reliab: 2, valid: 2, confiden: 2, wrong: 2, error: 2 },
      a: () => `We checked ${vAll} places against a second satellite: ${vOk} matched, ${vBad} did not, ${VC.uncertain_case} were too unclear to judge. It is a map of where to look, not a final verdict. Teams should confirm on the ground.`,
      btn: ['x5', 'See every check point'] },
    { q: 'When were the pictures taken?', kw: { when: 2, date: 2, taken: 2, old: 2, recent: 2, time: 1, day: 1 },
      a: () => { const d = Math.round((Date.parse(P.post_date) - Date.parse(P.breach_date)) / 864e5);
        return `Before: ${PRE_F}. After: ${POST_F}, ${NUMW[d] || d} day${d === 1 ? '' : 's'} after the dam broke on ${noYear(dtF(P.breach_date))}. Water may have moved since.`; } },
  ];
  const ASK_X = { x4: () => toExpert(() => { if (!isRadar()) setBase('post'); $('#swipe').checked = true; setSwipe(0.5); renderLegend(); }),
    x5: () => toExpert(() => showTab('validation')) };
  const NO_MATCH = 'I can answer the questions above. For anything else, open Expert view.';
  // typed question -> 1..6 by keyword score, or 0. Short keywords must match a whole word, longer ones the start of a word.
  function matchQ(text) {
    const words = String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); let best = 0; let bestS = 1;
    QA.forEach((x, i) => { let sc = 0; Object.keys(x.kw).forEach((k) => { if (words.some((w) => (k.length <= 3 ? w === k : w.startsWith(k)))) sc += x.kw[k]; });
      if (sc > bestS) { bestS = sc; best = i + 1; } });
    return best;
  }
  const ROLE_HI = { rescue: 'Rescue view: red pins first. Tap a pin for the reason and coordinates.',
    resident: 'Resident view: find your village to see how near the mapped water is.',
    water: 'Water view: blue is the reservoir, the plume is the new water spreading from it.',
    road: 'Road view: red stretches are inside the mapped water. That is potentially exposed, not a confirmed closure.',
    farm: 'Farm view: dotted green is cropland inside the mapped water.',
    analyst: 'Analyst view: all evidence, ranges and check points are in the Expert view.' };
  const G_AV = '<img class="g-av" src="assets/zarra/zarra_head_192.webp" alt="" width="28" height="28" loading="lazy" decoding="async">';
  const G_HEAD = '<div class="g-k"><span class="g-id">' + G_AV + 'Guide</span><button type="button" class="g-min" data-g="off" aria-label="Minimise the guide" title="Minimise (Esc)">&times;</button></div>';
  const G_FOOT = '<p class="g-foot">Answers come from the map data</p>';
  const askList = (lead, msg) => `${G_HEAD}${lead ? `<p class="g-lead">${lead}</p>` : ''}<h2 class="g-t g-ask">Ask me</h2>
      <div class="g-chips">${QA.map((x, i) => `<button type="button" class="g-chip" data-g="a${i + 1}">${x.q}</button>`).join('')}<button type="button" class="g-chip alt" data-g="1">Take the 4-step tour</button><button type="button" class="g-chip alt" data-g="brief">Write the briefing</button></div>
      <form class="g-form" novalidate><input type="text" id="g-q" placeholder="Or type a question" aria-label="Or type a question" maxlength="120" autocomplete="off" spellcheck="false"><button type="submit" class="tb-btn">Ask</button></form>
      <p class="g-msg" role="status">${msg ? esc(msg) : ''}</p>${G_FOOT}`;
  function tourShow(at, msg) {
    stopPulse(); tourAt = at; let h = ''; const am = /^a([1-6])$/.exec(String(at)); const qa = am ? QA[am[1] - 1] : null;
    if (at === 'hi') h = askList(ROLE_HI[role] || "Hi, I'm Zarra, your guide to this flood map.", msg);
    else if (at === 'end') h = askList('That is the whole map.', msg);
    else if (at === 'ask') h = askList(ROLE_HI[role] || '', msg);
    else if (qa) h = `${G_HEAD}<h2 class="g-t g-q">${qa.q}</h2><p class="g-p">${esc(qa.a())}</p>
      <div class="g-btns">${qa.btn ? `<button type="button" class="primary" data-g="${qa.btn[0]}">${qa.btn[1]}</button>` : ''}<button type="button" class="s-link g-back" data-g="ask">&lsaquo; Back to questions</button></div>${G_FOOT}`;
    else if (at !== 'off') { const s = TOUR[at - 1];
      h = `<div class="g-k"><span class="g-id">${G_AV}Guide &middot; step ${at} of ${TOUR.length}</span><span class="g-dots" aria-hidden="true">${TOUR.map((x, i) => `<i class="${i + 1 === at ? 'on' : ''}"></i>`).join('')}</span></div>
      <h2 class="g-t">${s[0]}</h2><p class="g-p">${esc(s[1])}</p>
      <div class="g-btns"><button type="button" class="tb-btn" data-g="${at - 1 || 'hi'}">Back</button><button type="button" class="primary" data-g="${at < TOUR.length ? at + 1 : 'end'}">${at < TOUR.length ? 'Next' : 'Done'}</button><button type="button" class="tb-btn g-x" data-g="off">Close</button></div>`; }
    bubble.innerHTML = h; bubble.hidden = at === 'off'; $('#sardo-btn').setAttribute('aria-expanded', String(at !== 'off'));
    bubble.classList.toggle('wide', typeof at !== 'number' && at !== 'off');
    // pose: greeting, idle and the "I can answer the questions above" fallback wave; a step, an answer or the question list scan; the end of the tour celebrates
    if (at === 'end') { zMood = 'wave'; zCelebrate(); } else zContext(at === 'off' ? 'idle' : at === 'hi' || (at === 'ask' && msg) ? 'wave' : 'scan');
    if (typeof at === 'number') TOUR[at - 1][2](); else if (qa && qa.act) qa.act();
  }
  const bubbleFocus = () => { const nb = bubble.querySelector('.primary, .g-back, .g-chip'); if (nb) nb.focus({ preventScroll: true }); };
  bubble.addEventListener('click', (e) => { const b = e.target.closest('button[data-g]'); if (!b) return; const g = b.dataset.g;
    if (g === 'brief') { tourShow('off'); openBrief(); } else if (ASK_X[g]) ASK_X[g]();
    else if (g === 'off') { tourShow('off'); $('#sardo-btn').focus({ preventScroll: true }); }
    else { tourShow(/^\d$/.test(g) ? +g : g); bubbleFocus(); } });
  bubble.addEventListener('submit', (e) => { e.preventDefault(); const q = ($('#g-q') || {}).value || ''; if (!q.trim()) return;
    const n = matchQ(q);
    if (n) { tourShow('a' + n); bubbleFocus(); } else { tourShow('ask', NO_MATCH); const i = $('#g-q'); i.value = q; i.focus({ preventScroll: true }); i.select(); } });
  $('#sardo-btn').addEventListener('click', () => { const list = tourAt === 'hi' || tourAt === 'end' || tourAt === 'ask'; tourShow(list ? 'off' : 'ask'); });
  function ask(n) {   // for the video recorder: 1-6 opens that answer and runs its action, 0 shows the question list
    n = Math.round(+n) || 0;
    if (!simple()) setView('simple', false);
    endIntro(true); tourShow(n >= 1 && n <= QA.length ? 'a' + n : 'ask');
  }
  function tour(n) {   // for the video recorder: 1-4 jumps to a step, 0 closes
    n = Math.round(+n) || 0;
    if (n < 1 || n > TOUR.length) { tourShow('off'); return; }
    if (!simple()) setView('simple', false);
    endIntro(true); tourShow(n);
  }

  // ---- briefing: a plain-language brief built from the map data only (no network, fixed sentences) ------
  function briefData() {
    const rg = (k, d, u) => `${fmt(MB[k], d)} ${u}`; const rng = (k, d, u) => `range ${fmt(MLO[k], d)} to ${fmt(MHI[k], d)} ${u}`;
    const nums = [[rg('flood_ha', 0, 'ha'), 'likely newly flooded', rng('flood_ha', 0, 'ha')], [rg('cropland_ha', 0, 'ha'), 'of cropland potentially exposed', rng('cropland_ha', 0, 'ha')],
      [rg('drivable_km', 1, 'km'), 'of drivable roads potentially exposed', rng('drivable_km', 1, 'km')], [String(prio.length), 'places to check first', 'ranked by roads, cropland and built-up land touched by the water']];
    const top = prio.slice(0, 5).map((p) => ({ r: p.priority_rank, t: sInfo(p).title, c: coordTxt(p), w: sInfo(p).why }));
    const title = 'FloodScope Sardoba: situation brief';
    const date = `Sardoba dam breach, Uzbekistan, ${dt(P.breach_date)}. Based on satellite radar images of ${PRE_D} (before) and ${POST_D} (after).`;
    const gen = 'Generated automatically from the map data. Preliminary, from radar. Not checked in the field.';
    const not = `Potentially exposed is not confirmed damage or road closure. The water may have moved since ${POST_D}: the image shows one moment, a few days after the breach. The road map is newer than the flood, so road figures are indicative.`;
    const chk = `We checked ${vAll} points against a second satellite: ${vOk} matched, ${vBad} did not, ${VC.uncertain_case} were unclear. This describes those ${vAll} points only, not the whole map.`;
    const NL = String.fromCharCode(10);
    const text = [title.toUpperCase(), date, gen, '', 'THE FOUR NUMBERS (reported estimate)', ...nums.map((n) => `- ${n[0]} ${n[1]} (${n[2]})`), '',
      'CHECK FIRST', ...top.map((x) => `${x.r}. ${x.t}. ${x.c}. ${x.w}`), '', 'WHAT THIS DOES NOT TELL YOU', not, '', 'HOW IT WAS CHECKED', chk, ''].join(NL);
    const html = `<h2 id="brief-h">${title}</h2><p class="b-date">${esc(date)}</p><p class="b-gen">${gen}</p>
      <h3>The four numbers</h3><ul class="b-nums">${nums.map((n) => `<li><b>${n[0]}</b><span>${n[1]}<em>${n[2]}</em></span></li>`).join('')}</ul>
      <h3>Check first</h3><ol class="b-top">${top.map((x) => `<li><b>${esc(x.t)}</b><span class="nw">${x.c}</span><span>${esc(x.w)}</span></li>`).join('')}</ol>
      <h3>What this does not tell you</h3><p>${esc(not)}</p>
      <h3>How it was checked</h3><p>${esc(chk)}</p>`;
    return { text, html };
  }
  let briefFocus = null; let briefTxt = '';
  function openBrief() {
    const b = briefData(); briefTxt = b.text; zBrief = true; clearTimeout(zCel); zCel = 0; zSync(); $('#brief-body').innerHTML = b.html; $('#brief-msg').textContent = '';
    if ($('#brief').hidden) briefFocus = document.activeElement;
    $('#brief').hidden = false; $('#brief-body').scrollTop = 0; $('#brief-close').focus({ preventScroll: true });
  }
  function closeBrief() { if ($('#brief').hidden) return; $('#brief').hidden = true; zBrief = false; zSync(); if (briefFocus && briefFocus.isConnected) briefFocus.focus({ preventScroll: true }); briefFocus = null; }
  $('#btn-brief').addEventListener('click', openBrief);
  $('#brief-close').addEventListener('click', closeBrief);
  $('#brief').addEventListener('click', (e) => { if (e.target.id === 'brief') closeBrief(); });
  $('#brief-copy').addEventListener('click', () => copyText(briefTxt, (r) => { $('#brief-msg').textContent = r ? 'Copied to the clipboard.' : 'Could not copy. Use Download instead.'; if (r) zCelebrate(); }));
  $('#brief-dl').addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([briefTxt], { type: 'text/plain' }));
    a.download = 'floodscope_sardoba_brief.txt'; document.body.appendChild(a); a.click(); a.remove(); $('#brief-msg').textContent = 'Saved floodscope_sardoba_brief.txt.'; zCelebrate(); });
  $('#brief-box').addEventListener('keydown', (e) => {   // keep Tab inside the dialog
    if (e.key !== 'Tab') return; const f = Array.from($('#brief-box').querySelectorAll('button')); const first = f[0]; const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } });

  document.addEventListener('keydown', (e) => {   // Esc closes the top-most thing
    if (e.key !== 'Escape' || introOn) return;
    if (!$('#brief').hidden) closeBrief(); else if (!$('#s-how').hidden) { closeHow(); $('#s-how-btn').focus(); }
    else if (tourAt !== 'off') { tourShow('off'); $('#sardo-btn').focus({ preventScroll: true }); } else if (drawer.classList.contains('open')) closeDrawer();
  });

  // ---- fly-in: from the whole country down to the analysis area (Simple view, first load) -----
  const MINZ = map.getMinZoom(); let introState = 0; let introT = [];   // 1 = waiting for the satellite tiles, 2 = flying
  const skipIntro = () => endIntro(true);
  function startIntro() {
    if (!simple() || net.sat === false || introOn) return false;
    stopPulse(); tourShow('off'); closeHow(); closeDrawer(true);
    introOn = true; introState = 1; document.body.classList.add('intro');
    map.stop(); map.setMinZoom(3); map.jumpTo({ center: [64.6, 41.4], zoom: 4.5 });
    showBase(); applyLayers(); updLoading();
    window.addEventListener('pointerdown', skipIntro, true); window.addEventListener('keydown', skipIntro, true);
    if (net.sat === true) introGo(); else introT.push(setTimeout(() => { if (introState === 1) endIntro(true); }, 5000));
    return true;
  }
  function introGo() {
    if (introState !== 1) return; introState = 2;
    introT.push(setTimeout(() => { const c = map.cameraForBounds(bounds, fit()); if (!c) { endIntro(true); return; }
      map.flyTo({ center: c.center, zoom: c.zoom, duration: 3000, curve: 1.5, essential: true });
      introT.push(setTimeout(() => endIntro(false), 3100)); }, 1300));
  }
  function endIntro(jump) {
    if (!introOn) return;
    introT.forEach(clearTimeout); introT = []; introState = 0; introOn = false;
    window.removeEventListener('pointerdown', skipIntro, true); window.removeEventListener('keydown', skipIntro, true);
    document.body.classList.remove('intro');
    map.stop(); if (jump) map.fitBounds(bounds, { ...fit(), duration: 0 });
    map.setMinZoom(MINZ);
    showBase(); applyLayers(); updLoading(); ensureOutline();
    if (tourAt === 'off' && simple() && !zarraGreeted) { zarraGreeted = true; introT.push(setTimeout(() => { if (simple() && tourAt === 'off' && !introOn) tourShow('hi'); }, 700)); }
  }
  let zarraGreeted = false;
  if (simple() && !INTRO_FIRST) { zarraGreeted = true; tourShow('hi'); }
  const intro = () => { if (!simple()) setView('simple', false); endIntro(true); return startIntro(); };

  // ---- role views: "I am a ..." (Simple). Cards, legend, pins and Zarra's line follow the role; every figure is read from the data. ----
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const clsName = (h) => cap(String(h).replace(/_/g, ' '));
  const LG_DEF = $('#s-lg-rows').innerHTML;
  function roleCards() {
    const out = []; const u = (x) => (x ? `<u>${x}</u>` : '');
    if (countryOn) return `<div class="s-card c-flood"><b class="sm">Uzbekistan: ${CTRY.length} reservoirs</b>${CTRY.filter((c) => c[3]).length} analysed (Sardoba). ${CTRY.filter((c) => !c[3]).length} not analysed yet.</div>
      <button type="button" class="primary" data-ract="next">Next reservoir &rsaquo;</button><button type="button" class="tb-btn" data-ract="flood">Back to the Sardoba flood map</button>`;
    const dates = () => out.push(`<div class="s-card c-grey"><b class="sm">Before ${noYear(PRE_D)} &middot; After ${POST_D}</b>the two radar images that are compared</div>`);
    const cardS = (cls, big, unit, text) => `<div class="s-card ${cls}"><b>${big}${u(unit)}</b>${text}</div>`;
    const cardB = (cls, act, big, unit, text, more, attr) => `<button type="button" class="s-card ${cls}" data-ract="${act}"${attr || ''}><b>${big}${u(unit)}</b>${text}${more ? `<i aria-hidden="true">${more} &rsaquo;</i>` : ''}</button>`;
    const nPl = prio.filter(roleHas).length;
    const listCard = (text) => cardB('c-prio', 'list', String(nPl), '', text, 'Show the list', ' aria-controls="s-drawer" title="Open the list of places"');
    const driv = () => { if (isNum(MB.drivable_km)) out.push(cardS(role === 'road' ? 'c-red' : 'c-road', fmt(MB.drivable_km, 1), 'km', 'of drivable roads potentially exposed')); };
    if (role === 'rescue') {
      out.push(listCard('places to check first'));
      if (top1) out.push(`<button type="button" class="s-card c-prio" data-ract="top" title="Open this place"><b class="sm">${esc(sInfo(top1).title)}</b>check first: place ${top1.priority_rank} of ${prio.length}</button>`);
      if (prio.length && prio.every((p) => isNum(p.builtup_near_flood_ha))) out.push(cardS('c-built', fmt(prio.reduce((a, p) => a + p.builtup_near_flood_ha, 0), 1), 'ha', `of built-up land within 200 m of the water, at the ${prio.length} places`));
      driv();
    } else if (role === 'road') {
      driv();
      if (isNum(MB.all_roads_km)) out.push(cardS('c-grey', fmt(MB.all_roads_km, 1), 'km', 'of all mapped roads potentially exposed, tracks and service ways included'));
      const rows = (D.roads_by_class.baseline || []).filter((r) => isNum(r.exposed_km) && r.exposed_km > 0).sort((a, b) => b.exposed_km - a.exposed_km);
      if (rows.length) { const t = rows[0];
        out.push(cardB('c-red', 'classes', fmt(t.exposed_km, 1), 'km', `on the road class with the most km inside the water: <strong>${esc(clsName(t.highway))}</strong>${t.is_drivable ? '' : ' (not counted as drivable)'}`, 'By road class', ' aria-expanded="false" aria-controls="s-rclass"'));
        out.push(`<div id="s-rclass" hidden><h3>By road class</h3><ol>${rows.slice(0, 5).map((r) => `<li><span>${esc(clsName(r.highway))}${r.is_drivable ? '' : ' *'}</span><b>${fmt(r.exposed_km, 1)} km</b></li>`).join('')}</ol>
          <p>Km inside the mapped water, reported estimate. * not counted as drivable. Potentially exposed, not a confirmed closure.</p></div>`); }
      out.push(listCard('places to check that involve a road'));
    } else if (role === 'farm') {
      if (isNum(MB.cropland_ha)) out.push(cardS('c-crop', fmt(MB.cropland_ha), 'ha', `of cropland potentially exposed${isNum(MLO.cropland_ha) && isNum(MHI.cropland_ha) ? `<em>range ${fmt(MLO.cropland_ha)} to ${fmt(MHI.cropland_ha)} ha</em>` : ''}`));
      if (isNum(MB.cropland_ha) && isNum(MB.flood_ha) && MB.flood_ha > 0) out.push(cardS('c-crop', fmt(MB.cropland_ha / MB.flood_ha * 100), '%', 'of the newly flooded area is cropland'));
      out.push(listCard('places to check that involve cropland'));
      if (isNum(MB.flood_ha)) out.push(cardS('c-flood', fmt(MB.flood_ha), 'ha', 'likely newly flooded, in total'));
    } else if (role === 'resident') {
      if (isNum(MB.flood_ha)) out.push(cardS('c-flood', fmt(MB.flood_ha), 'ha', 'likely newly flooded'));
      dates();
      out.push('<button type="button" class="s-card c-prio" data-ract="find"><b class="sm">Is my village near the water?</b>Type its name in the search box, or tap its name on the map.</button>');
    } else if (role === 'water') {
      if (isNum(MB.flood_ha)) out.push(cardS('c-plume', fmt(MB.flood_ha), 'ha', `likely newly flooded${isNum(MLO.flood_ha) && isNum(MHI.flood_ha) ? `<em>range ${fmt(MLO.flood_ha)} to ${fmt(MHI.flood_ha)} ha</em>` : ''}`));
      out.push('<div class="s-card c-flood"><b class="sm">Reservoir and permanent water: excluded from the count</b></div>');
      dates();
      out.push('<button type="button" class="s-card c-plume" data-ract="plume" title="Go to the edge of the largest new-water patch nearest the reservoir"><b class="sm">Where the plume starts</b>The edge of the largest new-water patch nearest the reservoir.<em>The breach point is not derived from these images.</em></button>');
    } else if (role === 'analyst') {
      out.push('<div class="s-card c-flood"><b class="sm">All evidence, ranges and check points</b>are in the Expert view.</div><button type="button" class="primary" data-ract="expert">Open the Expert view</button>');
    }
    return out.join('');
  }
  function roleLegend() {
    const r = (s, t) => `<div class="lg"><span class="sw ${s}"></span><span>${t}</span></div>`;
    if (countryOn) return r('cm-sw ok', 'Analysed: open the flood map') + r('cm-sw', 'Not analysed yet');
    if (role === 'everyone' || role === 'analyst') return LG_DEF;
    if (role === 'resident') return r('s-flood', 'New water') + r('s-perm', 'Water that was already there') + r('s-road', 'Road in the water');
    if (role === 'water') return r('s-perm w-perm', 'Reservoir and water that was already there') + r('s-flood', 'New water (the plume)') + r('s-way', 'Canal or waterway') + r('s-road', 'Road in the water');
    const flood = r('s-flood', 'New water') + r('s-perm', 'Water that was already there');
    const pins = (t) => `<div class="lg"><span class="sw s-pins"><i></i><i></i><i></i></span><span>${t}</span></div>`;
    if (role === 'road') return r('s-road', 'Road inside the mapped water (check before use)') + r('s-ctxroad', 'Road outside the mapped water') + flood + pins('Place to check that involves a road');
    if (role === 'farm') return r('cropdots s-crop', 'Cropland inside the mapped water') + flood + r('s-road', 'Road in the water') + pins('Place to check that involves cropland');
    return pins('Place to check <em>(red first, then orange, yellow)</em>') + flood + r('s-road', 'Road in the water');
  }
  function renderRole() {
    $$('#role button[data-role]').forEach((b) => { const on = !countryOn && b.dataset.role === role; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('#btn-country').classList.toggle('on', countryOn); $('#btn-country').setAttribute('aria-pressed', String(countryOn));
    $('#s-rcards').innerHTML = roleCards(); $('#s-lg-rows').innerHTML = roleLegend();
  }
  function setRole(name, quiet) {
    const r = roleKey(name);
    if (!simple()) setView('simple', false);
    if (countryOn) exitCountry(!!quiet);
    if (r !== role) { document.body.classList.remove('role-' + role); role = r; document.body.classList.add('role-' + r); }
    renderRole();
    if (!quiet) { endIntro(true); clearTransient(); closeDrawer(true); }
    applyLayers();
    if (!quiet) { tourShow('hi'); if (!posDirty) { map.stop(); map.fitBounds(bounds, { ...fit(), duration: RM ? 0 : 500 }); } syncSoon(); }
    return role;
  }
  $$('#role button[data-role]').forEach((b) => b.addEventListener('click', () => setRole(b.dataset.role)));
  $('#s-rcards').addEventListener('click', (e) => { const b = e.target.closest('button[data-ract]'); if (!b) return; const a = b.dataset.ract;
    if (a === 'list') { if (drawer.classList.contains('open') && !placeId) closeDrawer(); else openList(); }
    else if (a === 'top') openPlace(top1.location_id, true);
    else if (a === 'classes') { const el = $('#s-rclass'); el.hidden = !el.hidden; b.setAttribute('aria-expanded', String(!el.hidden)); }
    else if (a === 'expert') setView('expert', false);
    else if (a === 'find') { findIn.focus(); findIn.select(); }
    else if (a === 'plume') { const pt = plumeStart(); if (pt) { posDirty = true; map.flyTo({ center: pt, zoom: 13, speed: 1.2, curve: 1.4 }); } }
    else if (a === 'next') country(ctryAt % CTRY.length + 1);
    else if (a === 'flood') exitCountry(false); });

  // ---- geometry helpers for the Resident and Water authority views (display geometry already loaded, nothing new is analysed) ----
  const outerRings = (g) => { if (!g) return []; if (g.type === 'FeatureCollection') return g.features.reduce((a, f) => a.concat(outerRings(f)), []);
    if (g.type === 'Feature') return outerRings(g.geometry); if (g.type === 'Polygon') return [g.coordinates[0]]; if (g.type === 'MultiPolygon') return g.coordinates.map((p) => p[0]); return []; };
  const biggest = (rings) => { let best = null; let ba = 0; rings.forEach((r) => { const a = ringArea(r); if (a > ba) { ba = a; best = r; } }); return best; };
  let resRing; const reservoir = () => { if (resRing === undefined) resRing = biggest(outerRings(D.perm)) || null; return resRing; };
  // straight-line distance in metres from a point to the nearest vertex of the mapped new water (0 = inside it), or null
  function nearWater(lon, lat) {
    const fc = fvData(); if (!fc) return null; if (floodAt(lon, lat, MODE_TIERS.baseline)) return 0;
    const k = Math.cos(lat * RAD); let best = Infinity;
    fc.features.forEach((f) => f.geometry.coordinates.forEach((r) => { for (let i = 0; i < r.length; i++) { const dx = (r[i][0] - lon) * k; const dy = r[i][1] - lat; const d = dx * dx + dy * dy; if (d < best) best = d; } }));
    return isFinite(best) ? Math.sqrt(best) * RAD * R_EARTH : null;
  }
  function villageInfo(name, lon, lat) {
    const d = nearWater(lon, lat); const r = d == null ? null : Math.round(d / 100) * 100;
    const big = d == null ? '' : d === 0 ? 'Inside' : r < 100 ? 'Under 100 m' : `About ${fmt(r)} m`;
    const txt = d === 0 ? 'the village label point is inside the mapped water' : 'straight-line distance from the village label point to the nearest mapped water';
    openDrawer(`<div class="s-rank"><span><b>Village or town</b>${lat.toFixed(4)} N, ${lon.toFixed(4)} E</span></div><h2 class="s-h">${esc(name)}</h2>
      ${d == null ? '' : `<ul class="s-facts"><li><i aria-hidden="true">&#8962;</i><b>${big}</b><span>${txt}</span></li></ul>`}
      <p class="s-p">This map shows where water was on ${POST_D}. Follow instructions from the emergency services.</p>
      <p class="s-foot">Measured to the nearest point of the mapped water outline, rounded to 100 m. Preliminary, from radar. Not checked in the field.</p>`);
    placeId = null; selPin(null);
  }
  // the vertex of the largest new-water patch that is nearest the reservoir (not a breach point)
  let plumePt;
  function plumeStart() {
    if (plumePt !== undefined) return plumePt; plumePt = null;
    const fc = fvData(); const res = reservoir(); if (!fc || !res) return null;
    const big = biggest(fc.features.map((f) => f.geometry.coordinates[0])); if (!big) return null;
    const thin = (r) => { const st = Math.max(1, Math.ceil(r.length / 1500)); return r.filter((c, i) => i % st === 0); };
    const A = thin(big); const B = thin(res); const k = Math.cos(A[0][1] * RAD); let best = Infinity;
    A.forEach((a) => B.forEach((b) => { const dx = (a[0] - b[0]) * k; const dy = a[1] - b[1]; const d = dx * dx + dy * dy; if (d < best) { best = d; plumePt = [a[0], a[1]]; } }));
    return plumePt;
  }

  // ---- Uzbekistan overview: six reservoirs, one analysed. No flood number is shown for a reservoir that is not analysed. ----
  const CTRY = [['Charvak', 41.608, 70.064], ['Tuyabuguz (Tashkent Sea)', 40.973, 69.318], ['Sardoba', 40.32, 68.19, 1], ['Kattakurgan', 39.802, 66.248], ['Tuyamuyun', 41.168, 61.442], ['Andijan', 40.759, 73.127]];   // label points, checked on the satellite base at zoom 10
  const UZ_BOUNDS = [[55.9, 37.1], [73.3, 45.7]];
  let ctryEls = null; let ctryAt = 0; let ctryBase = null;
  const ctryMark = () => { if (ctryEls) ctryEls.forEach((el, i) => { el.classList.toggle('hid', !countryOn); el.classList.toggle('sel', countryOn && ctryAt === i + 1); }); };
  function country(n) {   // 0 = the whole country, 1-6 = fly to that reservoir (about 3 s)
    n = Math.round(+n) || 0;
    if (!simple()) setView('simple', false);
    endIntro(true);
    if (!countryOn) {
      countryOn = true; ctryBase = sBase; document.body.classList.add('country');
      stopPulse(); tourShow('off'); closeHow(); closeDrawer(true); clearTransient(); map.stop(); map.setMinZoom(3);
      if (net.sat !== false) sBase = 'sat';   // without satellite tiles the markers sit on the light map
      if (!ctryEls) { const res = reservoir();
        if (res) { let x0 = 180, x1 = -180, y0 = 90, y1 = -90; res.forEach((c) => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); });
          const sd = CTRY.find((c) => c[3]); sd[1] = (y0 + y1) / 2; sd[2] = (x0 + x1) / 2; }
        ctryEls = CTRY.map(([name, lat, lon, ok], i) => { const label = ok ? `${name}. Analysed: open the flood map` : `${name}. Not analysed yet`;
          const el = mkEl('cm hid' + (ok ? ' ok' : ''), label, label, () => (ok ? exitCountry(false) : country(i + 1)));
          el.innerHTML = `<b>${esc(name)}</b><small>${ok ? 'Analysed: open the flood map' : 'Not analysed yet'}</small>`;
          new maplibregl.Marker({ element: el, anchor: 'left', offset: [-13, 0] }).setLngLat([lon, lat]).addTo(map); mkLayer.appendChild(el); return el; }); }
      showBase(); renderRole(); applyLayers(); updLoading();
    }
    ctryAt = n >= 1 && n <= CTRY.length ? n : 0; requestAnimationFrame(ctryMark);
    if (!ctryAt) { closeDrawer(true); map.fitBounds(UZ_BOUNDS, { ...fit(), duration: RM ? 0 : 2500, essential: true }); return 0; }
    const c = CTRY[ctryAt - 1];
    map.flyTo({ center: [c[2], c[1]], zoom: 10, duration: RM ? 0 : 3000, curve: 1.4, essential: true });
    const nxt = '<button type="button" class="primary" data-act="next">Next reservoir &rsaquo;</button>'; const back = (t, cls) => `<button type="button" class="${cls}" data-act="flood">${t}</button>`;
    openDrawer(`<div class="s-rank"><span class="cm-dot${c[3] ? ' ok' : ''}"></span><span><b>${c[3] ? 'Analysed' : 'Not analysed yet'}</b>Reservoir ${ctryAt} of ${CTRY.length}</span></div><h2 class="s-h">${esc(c[0])}</h2>`
      + (c[3] ? `<p class="s-p">Analysed: open the flood map.</p>${back('Open the flood map', 'primary')}<p class="s-foot"></p>${nxt.replace('primary', 'tb-btn')}`
        : `<p class="s-p">${esc(c[0])}. The same one-command method works here once a before/after radar pair is loaded.</p>${nxt}<p class="s-foot">No flood figure is shown here: this reservoir has not been analysed.</p>${back('Back to the Sardoba flood map', 's-link')}`));
    placeId = null;
    return ctryAt;
  }
  function exitCountry(instant) {
    if (!countryOn) return;
    countryOn = false; ctryAt = 0; document.body.classList.remove('country'); ctryMark(); closeDrawer(true);
    sBase = ctryBase && ctryBase !== 'sat' ? ctryBase : 'light'; if (sBase === 'light' && net.ofm === false) sBase = 'radar';
    showBase(); renderRole(); applyLayers(); updLoading(); map.stop();
    const c = instant || RM ? null : map.cameraForBounds(bounds, fit());
    if (!c) { map.setMinZoom(MINZ); map.fitBounds(bounds, { ...fit(), duration: 0 }); return; }
    map.flyTo({ center: c.center, zoom: c.zoom, duration: 2500, curve: 1.5, essential: true });
    map.once('moveend', () => { if (!countryOn) map.setMinZoom(MINZ); });
  }
  $('#btn-country').addEventListener('click', () => { if (countryOn) exitCountry(false); else country(0); });
  $('#btn-home').addEventListener('click', () => { if (countryOn) { exitCountry(true); } });
  renderRole();

  setSwipe(0.5);
  renderMode();
  map.fitBounds(bounds, { ...fit(), duration: 0 });

  // ======================= additions: dates chip, share link, place search, water opacity, coordinates, hover, snapshot ==========
  // Additive only: nothing above depends on this block, except wOp / wm (water layer opacity).
  // ---- 1. dates chip (Simple): which two images are compared; opens the before/after comparison -----
  $('#s-d-pre').textContent = PRE_D; $('#s-d-post').textContent = POST_D;
  $('#s-dates').addEventListener('click', () => { setView('expert', false); if (!isRadar()) setBase('post'); $('#swipe').checked = true; setSwipe(0.5); renderLegend(); });

  // ---- 2. share link: the state lives in the URL (view, base, mode, place, ll, z) ---------------------
  let posDirty = false; let gestureAt = 0; let urlT;
  const curPlace = () => (simple() ? placeId : ((document.querySelector('#prio-list .card.sel') || {}).dataset || {}).id) || null;
  function stateUrl() {
    const u = new URL(location.href); const q = u.searchParams; const b = simple() ? sBase : base;
    const put = (k, v) => { if (v) q.set(k, v); else q.delete(k); };
    q.set('view', view);
    put('base', b !== (simple() ? 'light' : 'post') && b); put('mode', mode !== 'baseline' && mode); put('place', curPlace()); put('role', role !== 'everyone' && role);
    const c = map.getCenter();
    put('ll', posDirty && `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`); put('z', posDirty && map.getZoom().toFixed(2));
    return u;
  }
  function syncUrl() { clearTimeout(urlT); if (introOn) return; try { history.replaceState(null, '', stateUrl()); } catch (err) { /* file:// or sandboxed: sharing still copies the full link */ } }
  const syncSoon = () => { clearTimeout(urlT); urlT = setTimeout(syncUrl, 250); };
  const snapPos = () => wrap.classList.toggle('snap-low', $('#res-chip').style.display !== 'none');   // the camera steps below the radar-pixel chip
  ['click', 'change', 'keyup'].forEach((ev) => document.addEventListener(ev, () => { syncSoon(); setTimeout(snapPos, 0); }, true));
  // a map position is shared only after the user has moved the map (registered before the fly-in's own listeners, so a skipped fly-in does not count)
  ['pointerdown', 'wheel', 'keydown'].forEach((ev) => window.addEventListener(ev, (e) => { if (!introOn && e.target === map.getCanvas()) gestureAt = Date.now(); }, { capture: true, passive: true }));
  map.on('moveend', (e) => { if (!introOn && (e.originalEvent || Date.now() - gestureAt < 1500)) posDirty = true; syncSoon(); });
  map.on('zoom', snapPos);
  const shareBtn = $('#btn-share'); let shareT;
  shareBtn.addEventListener('click', () => { syncUrl(); let href = location.href; try { href = stateUrl().href; } catch (err) { /* keep location.href */ }
    copyText(href, (ok) => { shareBtn.textContent = ok ? 'Link copied' : 'Could not copy'; shareBtn.classList.toggle('ok', !!ok); if (ok) zCelebrate();
      clearTimeout(shareT); shareT = setTimeout(() => { shareBtn.textContent = 'Copy link'; shareBtn.classList.remove('ok'); }, 2000); }); });
  // restore (view and intro are read at the top of the file)
  (() => {
    const qm = QS.get('mode'); if (MODE_TIERS[qm] && qm !== mode) { mode = qm; renderMode(); }
    const qb = QS.get('base'); if (simple() ? SPAL[qb] : BASE_NAME[qb]) { if (simple()) sBase = qb; else base = qb; }   // applied by setBase() when the map has loaded
    const ll = (QS.get('ll') || '').split(',').map(Number); const z = parseFloat(QS.get('z'));
    const hasPos = ll.length === 2 && ll.every(isFinite) && Math.abs(ll[0]) <= 85 && Math.abs(ll[1]) <= 180 && isFinite(z);
    if (hasPos) { map.jumpTo({ center: [ll[1], ll[0]], zoom: Math.max(MINZ, Math.min(17.5, z)) }); posDirty = true; }
    const qp = QS.get('place');
    if (qp && prio.some((p) => p.location_id === qp)) map.once('load', () => setTimeout(() => { if (simple()) openPlace(qp, !hasPos); else selectPriority(qp, !hasPos); }, 0));
  })();

  // ---- 3. place search: the 15 places to check and the stored village names. Local only, no network. -----
  const findIn = $('#find-in'); const findList = $('#find-list'); let findRes = []; let findAt = -1;
  const norm = (s) => String(s).toLowerCase().replace(/['‘’ʻʼ`]/g, '').replace(/\s+/g, ' ').trim();
  const FIND = prio.map((p) => ({ p, hay: norm([p.location_id, 'rank ' + p.priority_rank, 'place ' + p.priority_rank, prioTitle(p), sInfo(p).title, p.priority_reason, p.asset_type || ''].join(' | ')) }))
    .concat(PLACES.map(([name, lon, lat, town]) => ({ name, lon, lat, town, hay: norm(name) })));
  function findShow(open) { findList.hidden = !open; findIn.setAttribute('aria-expanded', String(open)); if (!open) findIn.removeAttribute('aria-activedescendant'); }
  function findMark() { Array.from(findList.children).forEach((el, i) => { el.classList.toggle('on', i === findAt); el.setAttribute('aria-selected', String(i === findAt)); });
    if (findAt >= 0) findIn.setAttribute('aria-activedescendant', 'find-o' + findAt); }
  function findRender() {
    const q = norm(findIn.value); if (!q) { findRes = []; findAt = -1; findShow(false); return; }
    findRes = FIND.map((r, i) => ({ r, i, s: r.hay.startsWith(q) ? 0 : r.hay.includes(' ' + q) ? 1 : r.hay.includes(q) ? 2 : 9 })).filter((x) => x.s < 9)
      .sort((a, b) => a.s - b.s || a.i - b.i).slice(0, 6).map((x) => x.r);
    findAt = findRes.length ? 0 : -1;
    findList.innerHTML = findRes.length ? findRes.map((r, i) => { const p = r.p;
      const badge = p ? (simple() ? `<span class="s-pin g${grpOf(p.priority_rank)}">${p.priority_rank}</span>` : `<span class="rank ${p.confidence}">${p.priority_rank}</span>`) : '<span class="find-v" aria-hidden="true"></span>';
      return `<div class="find-o" role="option" id="find-o${i}" data-i="${i}" aria-selected="false">${badge}<span><b>${esc(p ? (simple() ? sInfo(p).title : prioTitle(p)) : r.name)}</b><small>${p ? `Place to check &middot; rank ${p.priority_rank} &middot; ${esc(p.location_id)}` : r.town ? 'Town' : 'Village'}</small></span></div>`; }).join('')
      : '<div class="find-none">No place found. Try a village name or a road number.</div>';
    findShow(true); findMark();
  }
  function findPick(r) {
    if (!r) return; findShow(false); findIn.value = r.p ? (simple() ? sInfo(r.p).title : prioTitle(r.p)) : r.name;
    endIntro(true); if (countryOn) exitCountry(true);
    if (r.p) { findIn.blur(); selectPriority(r.p.location_id, true); return; }
    clearTransient(); posDirty = true; findIn.blur();
    map.flyTo(simple() ? { center: [r.lon, r.lat], zoom: 13, speed: 1.2, curve: 1.4 } : flyOpts(r.lon, r.lat, 13));
    if (simple() && role === 'resident') villageInfo(r.name, r.lon, r.lat);
  }
  findIn.addEventListener('input', findRender);
  findIn.addEventListener('focus', () => { if (findIn.value) findRender(); });
  findIn.addEventListener('blur', () => setTimeout(() => findShow(false), 120));
  findIn.addEventListener('keydown', (e) => {
    const open = !findList.hidden;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open) { findRender(); return; } if (!findRes.length) return;
      findAt = (findAt + (e.key === 'ArrowDown' ? 1 : -1) + findRes.length) % findRes.length; findMark(); }
    else if (e.key === 'Enter') { if (open && findAt >= 0) { e.preventDefault(); findPick(findRes[findAt]); } }
    else if (e.key === 'Escape') { if (open) { e.stopPropagation(); findShow(false); } else if (findIn.value) { e.stopPropagation(); findIn.value = ''; } }
  });
  findList.addEventListener('mousedown', (e) => { e.preventDefault(); const o = e.target.closest('.find-o'); if (o) findPick(findRes[+o.dataset.i]); });

  // ---- 4. water layer opacity: one value, two sliders (Simple legend, Expert layer list) ---------------
  const wops = $$('.wop input');
  function setWop(pct) {
    const v = Math.max(30, Math.min(100, Math.round(+pct) || 100)); wOp = v / 100;
    wops.forEach((i) => { i.value = String(v); i.setAttribute('aria-valuetext', v + ' percent'); i.parentNode.querySelector('output').textContent = v + '%'; });
    applyLayers();
  }
  wops.forEach((i) => i.addEventListener('input', () => setWop(i.value)));
  $('#btn-home').addEventListener('click', () => { if (wOp !== 1) setWop(100); posDirty = false; findIn.value = ''; findShow(false); syncSoon(); });

  // ---- 5 + 6. cursor coordinates beside the scale bar, and a hover note on the new water (mouse only) -----
  const FINE = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  const R_EARTH = 6371008.8; const RAD = Math.PI / 180;
  const ringArea = (r) => { let s = 0; for (let i = 0, n = r.length; i < n; i++) { const a = r[i]; const b = r[(i + 1) % n]; s += (b[0] - a[0]) * RAD * (2 + Math.sin(a[1] * RAD) + Math.sin(b[1] * RAD)); } return Math.abs(s * R_EARTH * R_EARTH / 2); };
  const inRing = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i]; const b = r[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  let hovBox = null; const hovHa = new Map();
  function floodAt(lng, lat, tiers) {   // the new-water polygon under a point, with its area in hectares (spherical, display geometry)
    const fc = fvData(); if (!fc) return null;
    if (!hovBox) hovBox = fc.features.map((f) => { let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
      f.geometry.coordinates[0].forEach((c) => { if (c[0] < x0) x0 = c[0]; if (c[0] > x1) x1 = c[0]; if (c[1] < y0) y0 = c[1]; if (c[1] > y1) y1 = c[1]; }); return [x0, y0, x1, y1]; });
    for (let i = fc.features.length - 1; i >= 0; i--) {
      const b = hovBox[i]; if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
      const f = fc.features[i]; if (!tiers.includes(f.properties.t)) continue;
      const g = f.geometry.coordinates; if (!inRing(lng, lat, g[0]) || g.slice(1).some((h) => inRing(lng, lat, h))) continue;
      if (!hovHa.has(i)) hovHa.set(i, (ringArea(g[0]) - g.slice(1).reduce((a, h) => a + ringArea(h), 0)) / 1e4);
      return { t: f.properties.t, ha: hovHa.get(i) };
    }
    return null;
  }
  const brc = wrap.querySelector(':scope > .maplibregl-control-container .maplibregl-ctrl-bottom-right');   // the main map's controls (moved into the frame above)
  if (FINE && brc) {
    const coordEl = document.createElement('div'); coordEl.id = 'coords'; coordEl.setAttribute('aria-hidden', 'true'); brc.appendChild(coordEl);
    const tipEl = document.createElement('div'); tipEl.id = 'hov-tip'; tipEl.setAttribute('aria-hidden', 'true'); wrap.appendChild(tipEl);
    let hovT;
    const coordPos = () => { const sc = brc.querySelector('.maplibregl-ctrl-scale'); if (sc) coordEl.style.right = Math.round(brc.getBoundingClientRect().right - sc.getBoundingClientRect().left + 6) + 'px'; };
    const hideHov = () => { clearTimeout(hovT); tipEl.classList.remove('on'); };
    wrap.addEventListener('mousemove', (e) => {
      if (e.target !== map.getCanvas() || introOn) { coordEl.classList.remove('on'); hideHov(); return; }
      const r = wrap.getBoundingClientRect(); const x = e.clientX - r.left; const y = e.clientY - r.top; const ll = map.unproject([x, y]);
      coordEl.textContent = `${Math.abs(ll.lat).toFixed(4)} ${ll.lat >= 0 ? 'N' : 'S'}, ${Math.abs(ll.lng).toFixed(4)} ${ll.lng >= 0 ? 'E' : 'W'}`;
      coordPos(); coordEl.classList.add('on');
      hideHov();
      if (e.buttons || map.getZoom() < 12 || map.isMoving()) return;
      hovT = setTimeout(() => {
        const sv = simple(); if (!sv && (!state.flood || (swipeOn() && x < frac * wrap.clientWidth))) return;
        const hit = floodAt(ll.lng, ll.lat, sv ? MODE_TIERS.baseline : MODE_TIERS[mode]); if (!hit) return;
        tipEl.textContent = sv ? `New water · ${hit.ha >= 1 ? 'about ' + fmt(hit.ha) + ' ha' : 'under 1 ha'}`
          : `New water · ${hit.t} confidence · patch ${hit.ha >= 0.1 ? fmt(hit.ha, 1) + ' ha' : 'under 0.1 ha'}`;
        tipEl.classList.add('on');
        const tw = tipEl.offsetWidth; const th = tipEl.offsetHeight;
        tipEl.style.left = Math.max(8, Math.min(x + 14, wrap.clientWidth - tw - 8)) + 'px';
        tipEl.style.top = (y + 18 + th > wrap.clientHeight - 8 ? y - th - 10 : y + 18) + 'px';
      }, 140);
    });
    wrap.addEventListener('mouseleave', () => { coordEl.classList.remove('on'); hideHov(); });
    map.on('movestart', hideHov);
    map.on('moveend', () => { if (coordEl.classList.contains('on')) coordPos(); });
  }

  // ---- 7. snapshot: the current map view as a PNG with a caption strip (read in the same frame it is drawn) -----
  function snapshot() {
    return new Promise((done) => {
      endIntro(true);
      map.once('render', () => {
        try {
          const src = map.getCanvas(); const W = src.width; const H = src.height; const k = W / (src.clientWidth || W); const sh = Math.round(40 * k);
          const c = document.createElement('canvas'); c.width = W; c.height = H + sh; const x = c.getContext('2d'); const sv = simple();
          x.fillStyle = sv ? '#eceef1' : '#05080f'; x.fillRect(0, 0, W, H); x.drawImage(src, 0, 0);
          const font = (w, px) => `${w} ${Math.round(px * k)}px "Segoe UI",system-ui,Arial,sans-serif`;
          if (sv || state.prio) prio.slice().reverse().forEach((p) => { if (!roleHas(p)) return;   // the pins are HTML, so they are redrawn here
            const pt = map.project([p.lon, p.lat]); if (pt.x < -20 || pt.y < -20 || pt.x > W / k + 20 || pt.y > H / k + 20) return;
            const g = grpOf(p.priority_rank); const col = sv ? ['#D32F2F', '#F57C00', '#FBC02D'][g - 1] : C[p.confidence === 'uncertain' ? 'low' : p.confidence] || C.medium;
            x.beginPath(); x.arc(pt.x * k, pt.y * k, 13 * k, 0, 2 * Math.PI); x.fillStyle = col; x.fill(); x.lineWidth = 2 * k; x.strokeStyle = '#ffffff'; x.stroke();
            x.fillStyle = sv && g === 1 ? '#ffffff' : C.ink; x.font = font(800, 13); x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(p.priority_rank), pt.x * k, pt.y * k + k);
          });
          x.fillStyle = '#0f1624'; x.fillRect(0, H, W, sh); x.textBaseline = 'middle'; const my = H + sh / 2 + k; const pad = 14 * k;
          x.textAlign = 'left'; x.font = font(700, 14); x.fillStyle = '#ffffff'; x.fillText('FloodScope Sardoba', pad, my);
          const x1 = pad + x.measureText('FloodScope Sardoba').width + 16 * k;
          x.font = font(400, 13); x.fillStyle = '#c5cedf'; const note = 'potentially exposed, to be verified'; const nw2 = x.measureText(note).width;
          x.fillText(`Sentinel-1 radar, ${PRE_D.replace(/ \d{4}$/, '')} / ${POST_D}`, x1, my, Math.max(40, W - x1 - nw2 - 2 * pad));
          x.textAlign = 'right'; x.fillStyle = '#97a3ba'; x.fillText(note, W - pad, my);
          c.toBlob((b) => { if (!b) { toast('The snapshot could not be made.'); done(0); return; }
            const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'floodscope_sardoba_map.png'; document.body.appendChild(a); a.click(); a.remove();
            toast('Saved floodscope_sardoba_map.png'); zCelebrate(); done(b.size); }, 'image/png');
        } catch (err) { toast('Snapshot works on the Radar background'); done(0); }
      });
      map.triggerRepaint();
    });
  }
  $('#btn-snap').addEventListener('click', snapshot);
  window.__floodscope = { map, pre, selectPriority, selectValidation, setView, tour, ask, briefing: openBrief, intro, snapshot, setRole, country };
})();

/* phones: the guide stays closed until the mascot is tapped */
(function(){
  var mq = window.matchMedia('(max-width:899px)'), btn = document.getElementById('sardo-btn'), bub = document.getElementById('sardo-bubble');
  if (!btn || !bub) return;
  btn.addEventListener('click', function(e){
    if (!mq.matches) return;
    e.stopImmediatePropagation(); e.preventDefault();
    if (document.body.classList.contains('m-guide')) { document.body.classList.remove('m-guide'); return; }
    document.body.classList.add('m-guide');
    if (bub.hidden && window.__floodscope && window.__floodscope.ask) window.__floodscope.ask(0);
  }, true);
  document.addEventListener('click', function(e){
    if (mq.matches && e.target.closest && e.target.closest('.g-min')) document.body.classList.remove('m-guide');
  }, true);
})();
