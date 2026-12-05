/* FloodScope Sardoba dashboard. Display only: every number shown here was computed
   by run_pipeline.py in EPSG:32642 and is read from data/data.js. */
(function () {
  'use strict';
  const D = window.FLOODSCOPE;
  const $ = (s) => document.querySelector(s);
  const fmt = (v, d = 0) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const CAT = {
    correctly_detected_flooding: { label: 'Water in both map and reference', short: 'Agree: water', color: '#00b386', sym: '\u2713' },
    false_positive: { label: 'Map says water, reference says dry', short: 'False alarm', color: '#ff6a1f', sym: '\u2715' },
    missed_flooding: { label: 'Reference says water, map missed it', short: 'Missed', color: '#f0e442', sym: '!' },
    correctly_non_flooded: { label: 'Dry in both map and reference', short: 'Agree: dry', color: '#aab4c5', sym: '\u2013' },
    uncertain_case: { label: 'Reference itself is unsure', short: 'Ref. unsure', color: '#cc79a7', sym: '?' },
  };
  const MODE_TIERS = { conservative: ['high'], baseline: ['high', 'medium'], liberal: ['high', 'medium', 'uncertain'] };
  const MODE_NOTE = {
    conservative: 'Lower bound: only where both radar channels dropped to open-water levels (high confidence).',
    baseline: 'Reported result: high + medium confidence. Permanent water and the drained reservoir are excluded.',
    liberal: 'Upper bound: also counts areas with weak radar evidence. Not the reported result.',
  };
  const POST_TAG = { post: 'AFTER &middot; 5 May 2020, 01:30 UTC', change: 'CHANGE &middot; red = signal dropped (new water) &middot; cyan = rose',
    sat: 'Satellite photo &middot; Esri World Imagery &middot; recent, not from May 2020',
    osm: 'Street map &middot; current, newer than the flood' };
  let mode = 'baseline';

  const bounds = (() => {
    const c = D.corners; return [[c[3][0], c[3][1]], [c[1][0], c[1][1]]];
  })();
  const img = (file) => ({ type: 'image', url: 'data/' + file, coordinates: D.corners });
  const blank = { version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#05080f' } }] };

  const map = new maplibregl.Map({ container: 'map', style: blank, bounds, fitBoundsOptions: { padding: { top: 24, bottom: 62, left: 20, right: 20 } }, dragRotate: false, pitchWithRotate: false, attributionControl: false });
  const pre = new maplibregl.Map({ container: 'map-pre', style: blank, bounds, fitBoundsOptions: { padding: { top: 24, bottom: 62, left: 20, right: 20 } }, interactive: false, maxPitch: 70, attributionControl: false });
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.touchZoomRotate.disableRotation();
  const sync = () => pre.jumpTo({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
  map.on('move', sync);

  // ---- layers ------------------------------------------------------------
  const LAYERS = [
    { id: 'flood', name: 'New water (by confidence)', color: 'linear-gradient(90deg,#00e5ff 50%,#2979ff 50%)', on: true },
    { id: 'low', name: 'Weak evidence (not counted)', color: '#ffc107', on: true },
    { id: 'perm', name: 'Water that was already there', color: '#14286e', on: true },
    { id: 'roadsx', name: 'Roads inside the water', color: '#ff3d3d', on: true },
    { id: 'prio', name: 'Places to check first', color: '#ffffff', on: true },
    { id: 'labels', name: 'Place names (needs internet)', color: '#e6ebf5', on: true },
    { id: 'crop', name: 'Cropland inside the water', color: '#beff3c', on: false, more: true },
    { id: 'built', name: 'Built-up areas', color: '#ff40a0', on: false, more: true },
    { id: 'roads', name: 'All mapped roads', color: '#9aa4b5', on: false, more: true },
    { id: 'val', name: '36 check points', color: '#00b386', on: false, more: true },
    { id: 'dev', name: '10 tuning points', color: '#fb7185', on: false, more: true },
  ];
  const state = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));
  const markers = [];
  const valMarkers = [];

  function vis(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }

  function applyLayers() {
    const t = MODE_TIERS[mode];
    const showLow = state.low || (state.flood && mode === 'liberal');
    vis('flood_high', state.flood);
    vis('flood_medium', state.flood && t.includes('medium'));
    vis('flood_low', showLow);
    vis('perm', state.perm); vis('crop', state.crop); vis('built', state.built);
    vis('roads', state.roads); vis('roadsx', state.roadsx); vis('roadsx-case', state.roadsx); vis('roadsx-glow', state.roadsx);
    vis('dev', state.dev); vis('labels', state.labels); vis('labels-road', state.labels);
    markers.forEach((m) => { m.getElement().style.display = state.prio ? '' : 'none'; });
    valMarkers.forEach((m) => { m.getElement().style.display = state.val ? '' : 'none'; });
    if (map.getLayer('roadsx')) {
      const f = ['in', ['get', 'confidence'], ['literal', t]];
      map.setFilter('roadsx', f); map.setFilter('roadsx-case', f); map.setFilter('roadsx-glow', ['all', ['get', 'is_drivable'], f]);
    }
    // legend lists only what is on the map right now
    const L = [];
    if (state.flood) { L.push(['#00e5ff', 'New water, high confidence']); if (t.includes('medium')) L.push(['#2979ff', 'New water, medium confidence']); }
    if (showLow) L.push(['#ffc107', mode === 'liberal' ? 'Weak evidence (counted in upper bound)' : 'Weak evidence (not counted)']);
    if (state.perm) L.push(['#14286e', 'Water already there (excluded)']);
    if (state.roadsx) L.push(['#ff3d3d', 'Road inside the water (thin = track)']);
    if (state.crop) L.push(['#beff3c', 'Cropland inside the water']);
    if (state.built) L.push(['#ff40a0', 'Built-up area']);
    let h = L.map(([c, x]) => `<div><i style="background:${c}"></i>${x}</div>`).join('');
    if (state.prio) h += '<div><i class="dot" style="background:#fff;color:#111">1</i>Place to check, by rank</div>';
    if (state.val) h += Object.values(CAT).map((c) => `<div><i class="dot" style="background:${c.color}">${c.sym}</i>${c.label}</div>`).join('');
    $('#legend').innerHTML = h;
    document.querySelectorAll('#layers input, #layers-more input').forEach((c) => { c.checked = state[c.dataset.layer]; });
  }

  function circlePoly(lon, lat, r) {
    const pts = []; const dLat = r / 111320; const dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i <= 24; i++) { const a = (i / 24) * 2 * Math.PI; pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]); }
    return [pts];
  }

  map.on('load', () => {
    map.addSource('post', img('sar_post_vv.jpg'));
    map.addSource('change', img('sar_change_rgb.jpg'));
    map.addSource('osm', { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19 });
    map.addLayer({ id: 'osm', type: 'raster', source: 'osm', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.85, 'raster-brightness-max': 0.5, 'raster-contrast': 0.15 } });
    map.addSource('sat', { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18 });
    map.addLayer({ id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } });
    map.addLayer({ id: 'post', type: 'raster', source: 'post', paint: { 'raster-fade-duration': 0 } });
    map.addLayer({ id: 'change', type: 'raster', source: 'change', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 } });
    [['perm', 'permanent_water.png', 0.9], ['crop', 'exposed_cropland.png', 0.75], ['flood_low', 'flood_low.png', 0.8],
     ['flood_medium', 'flood_medium.png', 0.8], ['flood_high', 'flood_high.png', 0.85], ['built', 'builtup.png', 0.9]].forEach(([id, f, o]) => {
      map.addSource(id, img(f));
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': o, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } });
    });
    map.addSource('aoi', { type: 'geojson', data: D.aoi });
    map.addLayer({ id: 'aoi', type: 'line', source: 'aoi', paint: { 'line-color': '#fff', 'line-width': 1.5, 'line-dasharray': [3, 2] } });
    map.addSource('roads', { type: 'geojson', data: D.roads_context });
    map.addLayer({ id: 'roads', type: 'line', source: 'roads', paint: { 'line-color': '#9aa4b5', 'line-opacity': 0.7, 'line-width': ['case', ['get', 'is_drivable'], 1.1, 0.5] } });
    map.addSource('roadsx', { type: 'geojson', data: D.roads_exposed });
    map.addLayer({ id: 'roadsx-glow', type: 'line', source: 'roadsx', filter: ['get', 'is_drivable'], paint: { 'line-color': '#ff3d3d', 'line-width': 12, 'line-blur': 9, 'line-opacity': 0.55 } });
    map.addLayer({ id: 'roadsx-case', type: 'line', source: 'roadsx', paint: { 'line-color': '#1a0000', 'line-width': ['case', ['get', 'is_drivable'], 4.5, 2.5] } });
    map.addLayer({ id: 'roadsx', type: 'line', source: 'roadsx', paint: { 'line-color': ['case', ['get', 'is_drivable'], '#ff3d3d', '#ff9e6b'], 'line-width': ['case', ['get', 'is_drivable'], 2.6, 1.2] } });

    // place and road names from OpenFreeMap vector tiles (OpenStreetMap data, no API key), drawn above the water
    map.addSource('ofm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet' });
    const txt = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(5,8,15,.92)', 'text-halo-width': 1.6 };
    const nm = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
    map.addLayer({ id: 'labels-road', type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: 11,
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
      layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'ref'], nm], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { ...txt, 'text-color': '#ffd9d9' } });
    map.addLayer({ id: 'labels', type: 'symbol', source: 'ofm', 'source-layer': 'place',
      filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'suburb']]],
      layout: { 'text-field': nm, 'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'class'], 'city', 16, 'town', 14, 12], 'text-padding': 6 }, paint: txt });
    map.addSource('dev', { type: 'geojson', data: D.dev });
    map.addLayer({ id: 'dev', type: 'circle', source: 'dev', layout: { visibility: 'none' }, paint: { 'circle-radius': 6, 'circle-color': '#fb7185', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
    D.validation.features.forEach((f) => {
      const p = f.properties; const c = CAT[p.category]; const el = document.createElement('div');
      el.className = 'vm'; el.style.background = c.color; el.textContent = c.sym; el.title = p.point_id + ': ' + c.label;
      el.addEventListener('click', (e) => { e.stopPropagation(); selectValidation(p.point_id, false); });
      valMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    });
    D.priority.features.forEach((f) => {
      const p = f.properties; const el = document.createElement('div');
      el.className = 'mk ' + p.confidence; el.textContent = p.priority_rank; el.title = p.location_id;
      el.addEventListener('click', (e) => { e.stopPropagation(); selectPriority(p.location_id, false); });
      markers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    });

    map.on('click', 'dev', (e) => { const p = e.features[0].properties;
      popup([p.lon, p.lat], `<b>${esc(p.point_id)}</b> tuning point<br>label: ${esc(p.suggested_label)}<br>map: ${esc(p.model_output)} (${esc(p.map_tier)})<br>dVV ${p.d_vv_db} dB, dVH ${p.d_vh_db} dB`); });
    map.on('click', 'roadsx', (e) => { const p = e.features[0].properties;
      popup(e.lngLat, `<b>${esc(p.highway)}</b> ${esc(p.ref || '')} ${esc(p.name || '')}<br>${p.is_drivable ? 'Drivable road' : 'Track or service way (not counted as drivable)'}<br>${fmt(p.exposed_km, 2)} km of this piece is inside the mapped water (${esc(p.confidence)} confidence)<br><i>Potentially exposed. Not a confirmed closure.</i>`); });
    ['dev', 'roadsx'].forEach((l) => { map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer')); map.on('mouseleave', l, () => (map.getCanvas().style.cursor = '')); });
    applyLayers();
  });

  pre.on('load', () => {
    pre.addSource('pre', img('sar_pre_vv.jpg'));
    pre.addLayer({ id: 'pre', type: 'raster', source: 'pre', paint: { 'raster-fade-duration': 0 } });
    pre.addSource('aoi', { type: 'geojson', data: D.aoi });
    pre.addLayer({ id: 'aoi', type: 'line', source: 'aoi', paint: { 'line-color': '#fff', 'line-width': 1.5, 'line-dasharray': [3, 2] } });
    sync();
  });

  let pop;
  function flyOpts(lon, lat, zoom) { const w = wrap.clientWidth; const on = $('#swipe').checked;
    return { center: [lon, lat], zoom, speed: 1.4, offset: [on ? Math.max(0, (frac - 0.5) * w + 0.13 * w) : 0, 0] }; }
  function popup(lngLat, html) { if (pop) pop.remove(); pop = new maplibregl.Popup({ offset: 16, anchor: 'left', maxWidth: '260px' }).setLngLat(lngLat).setHTML(html).addTo(map); }

  // ---- swipe -------------------------------------------------------------
  const wrap = $('#mapwrap'); const divider = $('#divider'); let frac = 0.5;
  function setSwipe(f) {
    frac = Math.max(0, Math.min(1, f));
    const on = $('#swipe').checked; const x = on ? frac : 0;
    divider.style.left = (x * 100) + '%'; divider.style.display = on ? '' : 'none';
    $('#map-pre').style.clipPath = `inset(0 ${(1 - x) * 100}% 0 0)`;
    $('#tag-pre').style.display = on && x > 0.12 ? '' : 'none';
  }
  let drag = false;
  divider.addEventListener('pointerdown', (e) => { drag = true; divider.setPointerCapture(e.pointerId); });
  divider.addEventListener('pointermove', (e) => { if (drag) { const r = wrap.getBoundingClientRect(); setSwipe((e.clientX - r.left) / r.width); } });
  divider.addEventListener('pointerup', () => { drag = false; });
  $('#swipe').addEventListener('change', () => setSwipe(frac));
  setSwipe(0.5);

  // ---- left panel --------------------------------------------------------
  function renderMode() {
    const m = D.metrics[mode]; const lo = D.metrics.conservative; const hi = D.metrics.liberal;
    const set = (k, key, d) => { $('#k-' + k).textContent = fmt(m[key], d);
      $('#r-' + k).textContent = mode === 'baseline' ? `range ${fmt(lo[key], d)} to ${fmt(hi[key], d)}` : `reported: ${fmt(D.metrics.baseline[key], d)}`; };
    set('flood', 'flood_ha', 0); set('crop', 'cropland_ha', 0); set('driv', 'drivable_km', 1); set('all', 'all_roads_km', 1);
    $('#mode-note').textContent = MODE_NOTE[mode];
    const rows = D.roads_by_class[mode].filter((r) => r.mapped_km > 0);
    let h = '<tr><th>road class</th><th>km in water</th><th>km mapped</th><th>%</th></tr>'; let sd = 0, sa = 0;
    rows.forEach((r) => { sa += r.exposed_km; if (r.is_drivable) sd += r.exposed_km;
      h += `<tr class="${r.is_drivable ? '' : 'nd'}"><td>${esc(r.highway)}${r.is_drivable ? '' : ' *'}</td><td>${fmt(r.exposed_km, 2)}</td><td>${fmt(r.mapped_km, 1)}</td><td>${fmt(r.exposed_share_pct, 1)}</td></tr>`; });
    h += `<tr class="sum"><td>Drivable total</td><td>${fmt(sd, 2)}</td><td></td><td></td></tr><tr class="sum"><td>All classes</td><td>${fmt(sa, 2)}</td><td></td><td></td></tr>`;
    $('#roads-table').innerHTML = h + '<caption class="hint" style="caption-side:bottom;text-align:left">* not counted as drivable. Only the length inside the water is counted, not the whole road.</caption>';
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    applyLayers();
  }
  document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; renderMode(); }));

  function setBase(k) {
    document.querySelectorAll('#base button').forEach((x) => x.classList.toggle('on', x.dataset.base === k));
    vis('post', k === 'post'); vis('change', k === 'change'); vis('osm', k === 'osm'); vis('sat', k === 'sat');
    $('#tag-post').innerHTML = POST_TAG[k];
  }
  document.querySelectorAll('#base button').forEach((b) => b.addEventListener('click', () => setBase(b.dataset.base)));
  $('#tag-post').innerHTML = POST_TAG.post;

  const chk = (l) => `<label class="chk"><input type="checkbox" data-layer="${l.id}" ${l.on ? 'checked' : ''}><span class="sw" style="background:${l.color}"></span>${esc(l.name)}</label>`;
  $('#layers').innerHTML = LAYERS.filter((l) => !l.more).map(chk).join('');
  $('#layers-more').innerHTML = LAYERS.filter((l) => l.more).map(chk).join('');
  document.querySelectorAll('#layers input, #layers-more input').forEach((c) => c.addEventListener('change', () => { state[c.dataset.layer] = c.checked; applyLayers(); }));

  const P = D.provenance; const T = P.thresholds;
  $('#prov').innerHTML = [
    ['Sensor', 'Copernicus Sentinel-1A radar (C-band, VV + VH), 10 m'],
    ['Before', '23 Apr 2020, 01:30 UTC'], ['After', '5 May 2020, 01:30 UTC (breach: 1 May)'],
    ['Areas, lengths', 'computed in ' + P.analysis_crs + ' (UTM 42N), inside the ' + fmt(P.pilot_area_ha) + ' ha pilot boundary'],
    ['Status', 'Preliminary, radar-derived. Not field-verified.'],
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

  // ---- priority ----------------------------------------------------------
  const prio = D.priority.features.map((f) => f.properties);
  $('#prio-list').innerHTML = prio.map((p) => {
    const parts = [['#ff3d3d', 0.35 * p.score_road], ['#beff3c', 0.30 * p.score_cropland], ['#ff40a0', 0.25 * p.score_settlement], ['#ffc107', 0.10 * p.score_audit]];
    const unc = p.confidence === 'uncertain'; const chips = [];
    if (unc && p.uncertain_tier_ha >= 1) chips.push(`${fmt(p.uncertain_tier_ha)} ha weak evidence`);
    if (!unc && p.exposed_all_roads_km > 0) chips.push(`${fmt(p.exposed_all_roads_km, 1)} km roads`);
    if (!unc && p.flooded_cropland_ha >= 1) chips.push(`${fmt(p.flooded_cropland_ha)} ha cropland`);
    if (!unc && p.builtup_near_flood_ha >= 0.1) chips.push(`${fmt(p.builtup_near_flood_ha, 1)} ha built-up nearby`);
    const head = String(p.priority_reason).split('; ')[unc && String(p.priority_reason).split('; ').length > 1 ? 1 : 0];
    const h1 = head.replace(' inside the mapped flood footprint', ' in the water').replace(' inside the mapped uncertain zone', ' in the weak-evidence zone').replace(/ \(not counted in flood totals\)/, '');
    return `<div class="card" data-id="${p.location_id}"><div class="top"><span class="rank ${p.confidence}">${p.priority_rank}</span>
      <b class="head">${esc(h1.charAt(0).toUpperCase() + h1.slice(1))}</b></div>
      <div class="chips"><span class="pill ${p.confidence}">${unc ? 'needs field check' : p.confidence + ' confidence'}</span>${chips.map((c) => `<span class="chip">${c}</span>`).join('')}</div>
      <div class="bars" title="Share of the score from road / cropland / settlement / audit">${parts.map(([c, v]) => `<span style="width:${v * 100}%;background:${c}"></span>`).join('')}</div>
      <div class="why">${esc(p.priority_reason)}.<br><span class="dim">${p.location_id} &middot; score ${fmt(p.priority_score, 2)} &middot; ${p.lat.toFixed(5)} N, ${p.lon.toFixed(5)} E</span></div></div>`;
  }).join('');
  document.querySelectorAll('#prio-list .card').forEach((c) => c.addEventListener('click', () => selectPriority(c.dataset.id, true)));

  function selectPriority(id, fly) {
    const p = prio.find((x) => x.location_id === id); if (!p) return;
    showTab('priority');
    document.querySelectorAll('#prio-list .card').forEach((c) => { const s = c.dataset.id === id; c.classList.toggle('sel', s); if (s && !fly) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    if (fly) map.flyTo(flyOpts(p.lon, p.lat, 13.6));
    markers.forEach((m, i) => m.getElement().classList.toggle('sel', prio[i].location_id === id));
    popup([p.lon, p.lat], `<b>Check ${p.priority_rank} of ${prio.length}</b> &middot; ${p.location_id}<br>${esc(String(p.priority_reason).split('; ')[0].replace(' inside the mapped flood footprint', ' in the water'))}<br><i>Potentially exposed. Not confirmed damage or closure.</i>`);
  }

  // ---- validation --------------------------------------------------------
  const vals = D.validation.features.map((f) => f.properties);
  const vc = D.validation_counts; const total = Object.values(vc).reduce((a, b) => a + b, 0);
  const agree = vc.correctly_detected_flooding + vc.correctly_non_flooded; const clear = total - vc.uncertain_case;
  $('#val-counts').innerHTML = `<div class="verdict"><b>${agree} of ${clear}</b> points with a clear reference agree with the map.
    <span>${vc.missed_flooding} missed, ${vc.false_positive} false alarm, ${vc.uncertain_case} where the reference itself is unsure.</span></div>`
    + '<div class="counts">' + Object.entries(CAT).map(([k, c]) => `<div><b><i style="background:${c.color}">${c.sym}</i>${vc[k]}</b><span>${c.short}</span></div>`).join('')
    + `</div><p class="hint">All ${total} points are reported in 5 separate groups: ${Object.keys(CAT).map((k) => vc[k]).join(' + ')} = ${total}.</p>`;
  $('#val-list').innerHTML = vals.map((v) => `<div class="row" data-id="${v.point_id}"><i style="background:${CAT[v.category].color}">${CAT[v.category].sym}</i><b>${v.point_id}</b><span class="dim">${CAT[v.category].short}</span><span class="r" title="Change in VV radar signal, dB">${v.d_vv_db > 0 ? '+' : ''}${fmt(v.d_vv_db, 1)} dB</span></div>`).join('');
  document.querySelectorAll('#val-list .row').forEach((r) => r.addEventListener('click', () => selectValidation(r.dataset.id, true)));

  function dbChart(v) {
    const W = 330, H = 150, L = 34, R = 8, top = 12, bot = 26, lo = -28, hi = 0;
    const y = (d) => top + (H - top - bot) * (hi - Math.max(lo, Math.min(hi, d))) / (hi - lo);
    const bars = [['VV before', v.vv_pre_db, '#ffd166'], ['VV after', v.vv_post_db, '#00e5ff'], ['VH before', v.vh_pre_db, '#ffd166'], ['VH after', v.vh_post_db, '#00e5ff']];
    const bw = (W - L - R) / bars.length;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Backscatter before and after">`;
    for (let d = 0; d >= lo; d -= 7) s += `<line x1="${L}" x2="${W - R}" y1="${y(d)}" y2="${y(d)}" stroke="#243049"/><text x="${L - 5}" y="${y(d) + 3}" fill="#8b97ad" font-size="9" text-anchor="end">${d}</text>`;
    bars.forEach(([n, d, c], i) => { const x = L + i * bw + 8; const yy = y(d);
      s += `<rect x="${x}" y="${y(hi)}" width="${bw - 16}" height="${yy - y(hi)}" fill="${c}" opacity=".85" rx="2"/><text x="${x + (bw - 16) / 2}" y="${yy + 11}" fill="#e6ebf5" font-size="10" text-anchor="middle">${fmt(d, 1)}</text><text x="${x + (bw - 16) / 2}" y="${H - 6}" fill="#8b97ad" font-size="10" text-anchor="middle">${n}</text>`; });
    const yt = y(T.vv_post_open_water_db);
    s += `<line x1="${L}" x2="${L + 2 * bw}" y1="${yt}" y2="${yt}" stroke="#ef4444" stroke-dasharray="4 3"/>`;
    return s + '<text x="2" y="9" fill="#8b97ad" font-size="9">dB</text></svg>';
  }

  function selectValidation(id, fly) {
    const v = vals.find((x) => x.point_id === id); if (!v) return;
    showTab('validation'); const c = CAT[v.category];
    document.querySelectorAll('#val-list .row').forEach((r) => r.classList.toggle('sel', r.dataset.id === id));
    const sg = (x) => (x > 0 ? '+' : '') + fmt(x, 1);
    const tierTxt = { high: 'high confidence', medium: 'medium confidence', uncertain: 'weak evidence, not counted', none: 'not mapped as water' }[v.map_tier] || v.map_tier;
    $('#val-detail').innerHTML = `<div class="box"><h4>${v.point_id} <span style="color:${c.color}">${c.label}</span></h4>
      <div>Optical reference, 4 May: <b>${esc(String(v.suggested_label).replace('_', '-'))}</b><br>Our radar map, 5 May: <b>${esc(String(v.model_output).replace('_', '-'))}</b>
      <span class="pill ${v.confidence === 'n/a' ? 'na' : v.confidence}">${esc(tierTxt)}</span></div>
      <div class="dim" style="margin-top:8px">Radar signal before (yellow) and after (cyan). New water makes it drop by more than 3 dB. Dashed line: open-water level for VV (${T.vv_post_open_water_db} dB).</div>
      ${dbChart(v)}
      <div>Change: <b>VV ${sg(v.d_vv_db)} dB</b>, <b>VH ${sg(v.d_vh_db)} dB</b></div>
      <p style="margin:8px 0 0"><b>Likely explanation.</b> ${esc((String(v.notes).replace(/^.*?: /, '')).replace(/^./, (ch) => ch.toUpperCase()))}</p>
      <div class="dim" style="margin-top:6px;font-size:11.5px">Optical water index (MNDWI) ${fmt(v.s2_pre_mndwi, 2)} &rarr; ${fmt(v.s2_post_mndwi, 2)} &middot; land cover class ${v.worldcover_class}</div></div>`;
    $('#tab-validation').scrollTop = 0;
    if (fly) map.flyTo(flyOpts(v.lon, v.lat, 14));
    valMarkers.forEach((m, i) => m.getElement().classList.toggle('sel', vals[i].point_id === id));
  }

  // ---- method + export ---------------------------------------------------
  $('#method').innerHTML = `
    <h4>How the flood boundary was identified</h4>
    <ol>
      <li><b>Speckle filter.</b> Lee ${T.lee_window_px}x${T.lee_window_px} filter in linear power on all four Sentinel-1A bands (VV, VH, pre, post).</li>
      <li><b>Directional change.</b> <code>d = post - pre</code> in dB. Only a <b>decrease</b> counts. Smooth open water reflects the radar pulse away from the sensor, so new water turns dark.</li>
      <li><b>Permanent water removed.</b> <code>permanent_water_mask == 1</code> is excluded. The drained reservoir margin got <b>brighter</b>, so a directional rule cannot count it as flooding. An absolute difference would.</li>
      <li><b>Three confidence tiers</b> instead of one binary answer:
        <ul><li><span class="pill high">high</span> dVV &lt; ${T.d_vv_strong_db} and dVH &lt; ${T.d_vh_strong_db} and VV post &lt; ${T.vv_post_open_water_db} dB</li>
        <li><span class="pill medium">medium</span> one polarisation dropped and the surface is dark (Otsu split of the post scene: VV &lt; ${T.vv_post_dark_otsu_db} or VH &lt; ${T.vh_post_dark_otsu_db} dB)</li>
        <li><span class="pill uncertain">uncertain</span> weak or non-dark evidence. Shown, never counted in totals.</li></ul></li>
      <li><b>Clean-up.</b> Patches below ${T.min_patch_ha} ha removed, enclosed holes up to ${T.max_hole_ha} ha filled.</li>
      <li><b>Exposure in EPSG:32642.</b> Cropland by pixel count, roads by length <b>clipped</b> to the footprint.</li>
    </ol>
    <h4>How thresholds were chosen</h4>
    <p>From SAR physics, label-free Otsu statistics and the <b>10 development points only</b>. The 36 validation points were looked at once, after parameters were frozen.</p>
    <h4>Known limitations</h4>
    <ul>
      <li>36 points describe the sample, not area-wide accuracy.</li>
      <li>Optical reference is 4 May, SAR is 5 May: water may have spread or receded in that day.</li>
      <li>5 May is four days after the breach, not necessarily the peak extent everywhere.</li>
      <li>Missed flooding is likely under emergent crops and near buildings (double bounce) and on wind-roughened water.</li>
      <li>False detections are possible on flood-irrigated or freshly smoothed wet fields.</li>
      <li>OSM roads postdate May 2020, so road totals are indicative.</li>
      <li>No DEM or HAND filter is applied. The plain is flat, so radar shadow is not expected.</li>
    </ul>
    <h4>Field verification with Galileo</h4>
    <p>Uzbekistan is outside the EGNOS footprint. The exported field pack asks inspectors to record a Galileo HAS-corrected, OSNMA-authenticated position with every photo.</p>`;

  const dl = ([f, d]) => `<a class="dl" href="../outputs/${f}" download>${d}<small>${f}</small></a>`;
  $('#exports').innerHTML = '<h3>For the response team</h3>' + [
    ['priority_locations.csv', 'The 15 places to check, with coordinates'],
    ['field_verification_pack_galileo.geojson', 'Field checklist for Galileo HAS / OSNMA receivers'],
    ['summary_metrics.csv', 'The four headline numbers and the sample check'],
  ].map(dl).join('') + '<h3 class="gap">Map layers for GIS (EPSG:32642)</h3>' + [
    ['new_flood_extent.gpkg', 'New water polygons with confidence'],
    ['exposed_roads.gpkg', 'Road pieces inside the water'],
    ['exposed_cropland.tif', 'Cropland inside the water (raster)'],
  ].map(dl).join('') + '<h3 class="gap">Tables and audit trail</h3>' + [
    ['exposed_roads_by_class.csv', 'Road km by class'],
    ['validation_results.csv', 'All 36 check points, one row each'],
    ['priority_locations.geojson', 'The 15 places as GeoJSON'],
    ['sensitivity_metrics.csv', 'Lower bound, reported and upper bound'],
    ['run_provenance.json', 'Scenes, thresholds and all parameters'],
  ].map(dl).join('');

  // ---- tabs + toolbar ----------------------------------------------------
  function showTab(t) {
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x.id === 'tab-' + t));
    if (t === 'validation' && !state.val) { state.val = true; applyLayers(); }  // points appear when you ask about trust
  }
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#btn-home').addEventListener('click', () => {
    if (pop) pop.remove(); valMarkers.concat(markers).forEach((m) => m.getElement().classList.remove('sel')); mode = 'baseline'; setBase('post'); $('#swipe').checked = true; setSwipe(0.5);
    renderMode(); map.fitBounds(bounds, { padding: { top: 24, bottom: 62, left: 20, right: 20 } });
  });

  // ---- one-click export + guided five-step flow -----------------------------
  function exportCsv() {
    const cols = ['location_id', 'lat', 'lon', 'asset_type', 'priority_rank', 'priority_reason', 'confidence', 'notes'];
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const NL = String.fromCharCode(10);
    const csv = cols.join(',') + NL + prio.map((p) => cols.map((c) => q(p[c])).join(',')).join(NL) + NL;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'priority_locations.csv'; document.body.appendChild(a); a.click(); a.remove();
    $('#export-msg').textContent = `Saved ${prio.length} places with coordinates in EPSG:4326. Same file as outputs/priority_locations.csv.`;
  }
  $('#btn-export').addEventListener('click', exportCsv);

  let swipeAnim;
  const STEPS = {
    1: () => { showTab('priority'); if (pop) pop.remove(); $('#swipe').checked = true; map.fitBounds(bounds, { padding: { top: 24, bottom: 62, left: 20, right: 20 } });
      const t0 = performance.now(); cancelAnimationFrame(swipeAnim);
      const tick = (t) => { const k = Math.min(1, (t - t0) / 3600); setSwipe(0.5 + 0.32 * Math.sin(k * 2 * Math.PI)); if (k < 1) swipeAnim = requestAnimationFrame(tick); };
      swipeAnim = requestAnimationFrame(tick); },
    2: () => { let i = 0; const seq = ['conservative', 'liberal', 'baseline'];
      const next = () => { mode = seq[i++]; renderMode(); if (i < seq.length) setTimeout(next, 1400); }; next(); },
    3: () => selectPriority(prio[0].location_id, true),
    4: () => { const fp = vals.find((v) => v.category === 'false_positive') || vals[0]; selectValidation(fp.point_id, true); },
    5: () => { showTab('priority'); exportCsv(); },
  };
  document.querySelectorAll('#steps button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#steps button').forEach((x) => x.classList.toggle('on', x === b)); STEPS[b.dataset.step]();
  }));

  renderMode();
  window.__floodscope = { map, pre, selectPriority, selectValidation };
})();
