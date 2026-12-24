/*
 * corridor-app.js — the Corridor Coordination page (Stage 12).
 *
 * Reads the street and signal inputs, runs the simulation for your offsets
 * and for no coordination, and shows a top-down street animation, a
 * time-space diagram with green bands and car paths, a results table and
 * the formulas with your numbers. The math lives in corridor.js.
 */
(function () {
  const el = (id) => document.getElementById(id);
  const fmt = (x, d = 0) => (Number.isFinite(x) ? x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
  const COLOR = { EB: '#257de0', WB: '#f47230', green: '#22c55e', red: '#ef4444', text: '#191919', muted: '#666666' };
  const WINDOW_CYCLES = 3;

  // The page's settings: a copy of the defaults that the inputs change
  const p = JSON.parse(JSON.stringify(Corridor.DEFAULTS));
  let runs = null;   // { mine, zero }
  let view = { t: 0, playing: true, scenario: 'mine', speed: 5, t0: 0 };

  // ---------- Signal table ----------
  function renderSignalTable() {
    let html = `<thead><tr><th>Light</th><th>From previous<span class="unit">ft</span></th><th>Green <span class="sym">g</span><span class="unit">s</span></th>
      <th>Offset <span class="sym">θ</span><span class="unit">s</span></th></tr></thead><tbody>`;
    p.signals.forEach((s, i) => {
      html += `<tr><th scope="row">${i + 1}</th>
        <td>${i === 0 ? '<span class="note">west end</span>' : `<input type="number" data-sig="${i}" data-f="spacing" value="${s.spacing}" min="100" max="5000" step="50" aria-label="Signal ${i + 1} distance from signal ${i}, ft">`}</td>
        <td><input type="number" data-sig="${i}" data-f="green" value="${s.green}" min="5" max="175" step="1" aria-label="Signal ${i + 1} main-street green, s"></td>
        <td>${i === 0 ? '<span class="note">0</span>' : `<input type="number" data-sig="${i}" data-f="offset" value="${round1(s.offset)}" min="0" max="180" step="0.1" aria-label="Signal ${i + 1} offset, s">`}</td></tr>`;
    });
    el('signalTable').innerHTML = html + '</tbody>';
    el('addSignal').disabled = p.signals.length >= 6;
    el('removeSignal').disabled = p.signals.length <= 2;
  }
  const round1 = (v) => Math.round(v * 10) / 10;

  // ---------- Inputs ----------
  const errorBox = document.querySelector('.error');
  function readInputs() {
    const bad = [];
    const check = (input, label) => {
      const v = Number(input.value);
      let max = Number(input.max);
      if (input.dataset.f === 'green') max = Math.min(max, p.cycle - 5);
      if (input.dataset.f === 'offset') max = p.cycle;
      const ok = input.value !== '' && Number.isFinite(v) && v >= Number(input.min) && v <= max;
      input.classList.toggle('invalid', !ok);
      if (!ok) bad.push(`${label} must be ${input.min}–${fmt(max)}`);
      return ok ? v : null;
    };
    for (const input of document.querySelectorAll('input[data-p]')) {
      const v = check(input, input.closest('label').firstChild.textContent.trim());
      if (v !== null) p[input.dataset.p] = v;
    }
    for (const input of document.querySelectorAll('input[data-sig]')) {
      const i = Number(input.dataset.sig), f = input.dataset.f;
      const name = { spacing: 'distance', green: 'green', offset: 'offset' }[f];
      const v = check(input, `Light ${i + 1} ${name}`);
      if (v !== null) p.signals[i][f] = v;
    }
    errorBox.hidden = !bad.length;
    errorBox.textContent = bad.join('. ');
    return !bad.length;
  }

  let pending = null;
  function changed() {
    clearTimeout(pending);
    pending = setTimeout(() => { if (readInputs()) run(); }, 150);
  }
  document.addEventListener('input', (event) => {
    if (event.target.matches('input[data-p], input[data-sig]')) {
      el('offsetStatus').textContent = '';
      changed();
    }
  });

  el('addSignal').addEventListener('click', () => {
    readInputs();
    p.signals.push({ spacing: 1200, green: p.signals[p.signals.length - 1].green, offset: 0 });
    renderSignalTable(); changed();
  });
  el('removeSignal').addEventListener('click', () => {
    p.signals.pop();
    renderSignalTable(); changed();
  });

  for (const btn of document.querySelectorAll('[data-offsets]')) {
    btn.addEventListener('click', () => {
      if (!readInputs()) return;
      const kind = btn.dataset.offsets;
      const offs = kind === 'EB' ? Corridor.offsetsEB(p) : kind === 'WB' ? Corridor.offsetsWB(p)
        : kind === 'both' ? Corridor.optimizeBoth(p) : p.signals.map(() => 0);
      p.signals.forEach((s, i) => { s.offset = round1(offs[i]); });
      renderSignalTable();
      run();
      const eb = Corridor.bandwidth(p, 'EB').width, wb = Corridor.bandwidth(p, 'WB').width;
      el('offsetStatus').textContent = {
        EB: 'Each light turns green as long after light 1 as it takes to drive there, so eastbound cars hit green after green.',
        WB: 'Each light turns green just as westbound cars from the east end get there.',
        both: 'The page tried every offset, one light at a time, until the two green waves together were as wide as it could get them.',
        zero: 'Every light turns green at the same moment, so nobody gets a green wave.',
      }[kind] + ` Green wave: ${fmt(eb, 0)} s eastbound, ${fmt(wb, 0)} s westbound.`;
    });
  }

  // ---------- Run ----------
  function run() {
    const zeroP = { ...p, signals: p.signals.map((s) => ({ ...s, offset: 0 })) };
    runs = { mine: Corridor.simulate(p), zero: Corridor.simulate(zeroP) };
    view.t0 = Math.ceil(900 / p.cycle) * p.cycle;           // a window of whole cycles after the warm-up
    if (view.t < view.t0 || view.t > view.t0 + WINDOW_CYCLES * p.cycle) view.t = view.t0;
    renderResults();
    renderDiagram();
    renderMath();
    layoutStreet();
    drawStreet();
  }

  // ---------- Results ----------
  function renderResults() {
    const a = runs.mine, z = runs.zero;
    const zp = { ...p, signals: p.signals.map((s) => ({ ...s, offset: 0 })) };
    const bw = (q, dir) => Corridor.bandwidth(q, dir).width;
    const rows = [
      ['Green wave eastbound (how wide)', bw(p, 'EB'), bw(zp, 'EB'), (v) => `${fmt(v, 1)} s (${fmt((100 * v) / p.cycle)}%)`, true],
      ['Green wave westbound (how wide)', bw(p, 'WB'), bw(zp, 'WB'), (v) => `${fmt(v, 1)} s (${fmt((100 * v) / p.cycle)}%)`, true],
      ['Average wait eastbound', a.EB.delay, z.EB.delay, (v) => `${fmt(v, 1)} s/car`],
      ['Average wait westbound', a.WB.delay, z.WB.delay, (v) => `${fmt(v, 1)} s/car`],
      ['Stops per car eastbound', a.EB.stops, z.EB.stops, (v) => fmt(v, 2)],
      ['Stops per car westbound', a.WB.stops, z.WB.stops, (v) => fmt(v, 2)],
      ['Reaching a light on green, eastbound', a.EB.onGreen, z.EB.onGreen, (v) => `${fmt(100 * v)}%`, true],
      ['Reaching a light on green, westbound', a.WB.onGreen, z.WB.onGreen, (v) => `${fmt(100 * v)}%`, true],
      ['Total time lost, both directions', totalDelay(a), totalDelay(z), (v) => `${fmt(v, 1)} h`],
    ];
    let html = '<thead><tr><th></th><th>Your timing</th><th>All green at once</th></tr></thead><tbody>';
    for (const [label, x, y, f, higher] of rows) {
      const tol = Math.max(0.05, Math.abs(y) * 0.02);
      const better = higher ? x > y + tol : x < y - tol;
      const worse = higher ? x < y - tol : x > y + tol;
      html += `<tr${label.startsWith('Total') ? ' class="total"' : ''}><td>${label}</td><td class="${better ? 'better' : worse ? 'worse' : ''}">${f(x)}</td><td>${f(y)}</td></tr>`;
    }
    el('results').innerHTML = html + '</tbody>';

    const eb = bw(p, 'EB'), wb = bw(p, 'WB');
    const tdA = totalDelay(a), tdZ = totalDelay(z);
    let note = `With your timing, drivers lose <b>${fmt(tdA, 1)} hours</b> in total each hour, against ${fmt(tdZ, 1)} when every light turns green at once` +
      (tdA < tdZ ? ` (${fmt(100 * (1 - tdA / tdZ))}% less).` : '.');
    if (eb > 0 && wb === 0) note += ' Eastbound gets a green wave, but westbound gets none, so westbound cars stop over and over.';
    else if (wb > 0 && eb === 0) note += ' Westbound gets a green wave, but eastbound gets none.';
    else if (eb > 0 && wb > 0) note += ' Both directions get a green wave: neither is perfect, but neither is left out.';
    const minG = Math.min(...p.signals.map((s) => s.green));
    if (p.signals[0].green > minG + 0.5 && eb > 0) note += ` Light 1 stays green for ${fmt(p.signals[0].green)} s but a later light only for ${fmt(minG)} s, so the last cars in each group get caught by a red.`;
    el('resultNote').innerHTML = note;
  }
  const totalDelay = (r) => (r.EB.delay * r.EB.count + r.WB.delay * r.WB.count) / 3600;

  // ---------- Time-space diagram ----------
  let ts = null;
  function renderDiagram() {
    const run = runs[view.scenario];
    const q = run.params; // the timing being shown: yours, or all green at once
    const C = p.cycle, T0 = view.t0, T1 = T0 + WINDOW_CYCLES * C;
    const X = run.X, lead = run.lead;
    const W = Math.round(Math.max(320, Math.min(1060, el('tsWrap').clientWidth || 800)));
    const narrow = W < 560;
    const H = narrow ? 300 : 360, padL = narrow ? 56 : 74, padR = 10, padT = 10, padB = 26;
    const xLo = -lead * 0.6, xHi = X + lead * 0.6;
    const TX = (t) => padL + ((t - T0) / (T1 - T0)) * (W - padL - padR);
    const DY = (x) => padT + (1 - (x - xLo) / (xHi - xLo)) * (H - padT - padB);
    ts = { W, H, padL, padR, padT, padB, TX, DY, T0, T1 };
    let g = `<defs><clipPath id="plot"><rect x="${padL}" y="${padT}" width="${W - padL - padR}" height="${H - padT - padB}"/></clipPath></defs>`;
    // Time axis
    for (let k = 0; k <= WINDOW_CYCLES; k++) {
      const t = T0 + k * C;
      g += `<line class="grid" x1="${TX(t)}" x2="${TX(t)}" y1="${padT}" y2="${H - padB}"/>` +
        `<text class="axis-text" x="${TX(t)}" y="${H - 8}" text-anchor="middle">${fmt(t - T0)} s</text>`;
    }
    // Green bands
    if (el('showBands').checked) {
      for (const dir of ['EB', 'WB']) {
        const b = Corridor.bandwidth(q, dir);
        if (b.width <= 0) continue;
        for (let k = -2; k <= WINDOW_CYCLES + 2; k++) {
          const base = b.start + k * C + Math.floor(T0 / C) * C;
          const T = (x) => (dir === 'EB' ? x : X - x) / run.v;
          const pts = [[base + T(0), 0], [base + T(X), X], [base + b.width + T(X), X], [base + b.width + T(0), 0]];
          g += `<polygon class="band" clip-path="url(#plot)" fill="${COLOR[dir]}" points="${pts.map(([t, x]) => `${TX(t).toFixed(1)},${DY(x).toFixed(1)}`).join(' ')}"/>`;
        }
      }
    }
    // Car paths
    for (const dir of ['EB', 'WB']) {
      if (!el(dir === 'EB' ? 'showEB' : 'showWB').checked) continue;
      for (const car of run[dir].cars) {
        const pts = car.points;
        if (pts[pts.length - 1][0] < T0 || pts[0][0] > T1) continue;
        g += `<polyline class="path" clip-path="url(#plot)" stroke="${COLOR[dir]}" points="${pts.map(([t, x]) => `${TX(t).toFixed(1)},${DY(x).toFixed(1)}`).join(' ')}"/>`;
      }
    }
    // Signals: red bar with green slices
    run.x.forEach((x, j) => {
      const y = DY(x);
      g += `<rect x="${padL}" y="${y - 3.5}" width="${W - padL - padR}" height="7" fill="${COLOR.red}"/>`;
      const s = q.signals[j];
      for (let k = -1; k <= WINDOW_CYCLES + 1; k++) {
        const a = Math.floor(T0 / C) * C + s.offset + k * C;
        const x0 = Math.max(TX(T0), TX(a)), x1 = Math.min(TX(T1), TX(a + s.green));
        if (x1 > x0) g += `<rect x="${x0}" y="${y - 3.5}" width="${x1 - x0}" height="7" fill="${COLOR.green}"/>`;
      }
      g += `<text class="axis-text" x="${padL - 6}" y="${y + 4}" text-anchor="end">Light ${j + 1}</text>`;
      if (!narrow) g += `<text class="axis-text" x="${padL - 6}" y="${y + 16}" text-anchor="end">${fmt(x)} ft</text>`;
    });
    g += `<line class="now" id="tsNow" x1="${TX(view.t)}" x2="${TX(view.t)}" y1="${padT}" y2="${H - padB}"/>`;
    g += `<line class="crosshair" id="tsCross" x1="0" x2="0" y1="${padT}" y2="${H - padB}" visibility="hidden"/>`;
    g += `<rect id="tsHit" x="${padL}" y="${padT}" width="${W - padL - padR}" height="${H - padT - padB}" fill="transparent"/>`;
    el('tsWrap').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Time-space diagram: ${p.signals.length} signals over ${WINDOW_CYCLES} cycles, with eastbound and westbound car paths and green bands">${g}</svg>
      <div class="axis-text x-title">Time within the ${WINDOW_CYCLES} cycles shown · distance up = eastbound direction</div>`;
    el('tsLegend').innerHTML =
      `<span><i style="background:${COLOR.EB}"></i>Eastbound</span><span><i style="background:${COLOR.WB}"></i>Westbound</span>` +
      `<span><i class="box" style="background:${COLOR.green}"></i>Green</span><span><i class="box" style="background:${COLOR.red}"></i>Red</span>` +
      `<span><i class="box band-key"></i>Green band</span>`;

    const svg = el('tsWrap').querySelector('svg');
    const tip = el('tsTip'), host = el('tsWrap').parentElement;
    const timeAt = (event) => {
      const box = svg.getBoundingClientRect();
      const vx = ((event.clientX - box.left) / box.width) * W;
      return { t: Math.max(T0, Math.min(T1, T0 + ((vx - padL) / (W - padL - padR)) * (T1 - T0))), box };
    };
    svg.addEventListener('pointermove', (event) => {
      const { t, box } = timeAt(event);
      const cross = el('tsCross');
      cross.setAttribute('x1', TX(t)); cross.setAttribute('x2', TX(t)); cross.setAttribute('visibility', 'visible');
      const states = q.signals.map((s, j) => `${j + 1}: ${Corridor.isGreen(q, j, t) ? 'green' : 'red'}`).join(' · ');
      tip.hidden = false;
      tip.innerHTML = `<b>${fmt(t - T0)} s</b> into the window<br>${states}`;
      const hb = host.getBoundingClientRect();
      const px = box.left - hb.left + (TX(t) / W) * box.width;
      tip.style.left = `${Math.min(Math.max(px + 12, 0), hb.width - tip.offsetWidth - 4)}px`;
      tip.style.top = `${box.top - hb.top + 6}px`;
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; el('tsCross').setAttribute('visibility', 'hidden'); });
    svg.addEventListener('click', (event) => { view.t = timeAt(event).t; moveNow(); drawStreet(); });
  }
  ['showEB', 'showWB', 'showBands'].forEach((id) => el(id).addEventListener('change', () => { renderDiagram(); drawStreet(); }));

  function moveNow() {
    const line = el('tsNow');
    if (line && ts) { line.setAttribute('x1', ts.TX(view.t)); line.setAttribute('x2', ts.TX(view.t)); }
  }

  // ---------- Street view ----------
  const canvas = el('street');
  const canvas3d = el('street3d');
  const ctx = canvas.getContext('2d');
  let in3d = false; // set by the 3D / flat switch at the bottom of this file
  let geo = null;
  function layoutStreet() {
    const w = canvas.clientWidth, h = in3d ? (w < 560 ? 320 : 440) : (w < 560 ? 150 : 170);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    canvas3d.width = canvas.width; canvas3d.height = canvas.height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const run = runs.mine;
    const lo = -run.lead, hi = run.X + run.lead;
    geo = { w, h, lo, hi, px: (w - 20) / (hi - lo), left: 10, roadY: h / 2 - 22, laneH: 22 };
  }
  const SX = (x) => geo.left + (x - geo.lo) * geo.px;

  // Where is a car at time t? Between two points it moves in a straight line (or waits).
  function carAt(car, t) {
    const pts = car.points;
    if (t < pts[0][0] || t > pts[pts.length - 1][0]) return null;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ta, xa] = pts[i], [tb, xb] = pts[i + 1];
      if (t >= ta && t <= tb) {
        const waiting = xa === xb;
        return { x: tb > ta ? xa + ((t - ta) / (tb - ta)) * (xb - xa) : xa, waiting, since: ta };
      }
    }
    return null;
  }

  function drawStreet() {
    if (!runs || !geo) return;
    const run = runs[view.scenario];
    const pp = run.params;
    const g = geo;
    if (in3d) { drawStreet3d(run); return; }
    ctx.clearRect(0, 0, g.w, g.h);
    ctx.fillStyle = '#eef2e6'; ctx.fillRect(0, 0, g.w, g.h);
    // Road: WB lane on top, EB lane below (drivers keep right)
    ctx.fillStyle = '#9aa3ad'; ctx.fillRect(0, g.roadY, g.w, g.laneH * 2);
    ctx.strokeStyle = '#facc15'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, g.roadY + g.laneH); ctx.lineTo(g.w, g.roadY + g.laneH); ctx.stroke();
    // Cross streets and signal heads
    run.x.forEach((x, j) => {
      const sx = SX(x);
      ctx.fillStyle = '#b6bdc5'; ctx.fillRect(sx - 9, 0, 18, g.h);
      const green = Corridor.isGreen(pp, j, view.t);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(sx - 1, g.roadY, 2, g.laneH * 2); // stop line
      for (const [y, label] of [[g.roadY - 12, 'WB'], [g.roadY + g.laneH * 2 + 12, 'EB']]) {
        ctx.fillStyle = '#1f2937'; ctx.beginPath(); ctx.arc(sx, y, 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = green ? COLOR.green : COLOR.red; ctx.beginPath(); ctx.arc(sx, y, 4.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = COLOR.text; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`${j + 1}`, sx, g.h - 6);
    });
    ctx.textAlign = 'left';
    // Cars. Waiting cars line up behind the stop line in arrival order.
    const carLen = Math.max(7, 22 * g.px), gap = Math.max(9, 25 * g.px);
    for (const dir of ['EB', 'WB']) {
      const queues = new Map();
      const moving = [];
      for (const car of run[dir].cars) {
        const s = carAt(car, view.t);
        if (!s) continue;
        if (s.waiting) {
          if (!queues.has(s.x)) queues.set(s.x, []);
          queues.get(s.x).push(s);
        } else moving.push(s);
      }
      const y = dir === 'EB' ? g.roadY + g.laneH + 5 : g.roadY + 5;
      ctx.fillStyle = COLOR[dir];
      const dirSign = dir === 'EB' ? -1 : 1;  // queues grow backwards: west for EB, east for WB
      for (const [x, list] of queues) {
        list.sort((a, b) => a.since - b.since);
        list.forEach((s, k) => {
          const cx = SX(x) + dirSign * (gap * k + carLen / 2 + 3);
          ctx.fillRect(cx - carLen / 2, y, carLen, g.laneH - 10);
        });
      }
      for (const s of moving) ctx.fillRect(SX(s.x) - carLen / 2, y, carLen, g.laneH - 10);
    }
    // Labels
    ctx.fillStyle = COLOR.text; ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('← Westbound', 6, g.roadY - 24);
    ctx.textAlign = 'right'; ctx.fillText('Eastbound →', g.w - 6, g.roadY + g.laneH * 2 + 30); ctx.textAlign = 'left';
    drawClock(4);
  }

  // Which timing is showing, and how far into the picture we are
  function drawClock(y) {
    const label = view.scenario === 'mine' ? 'Your timing' : 'All green at once';
    const text = `${label} · ${fmt(view.t - view.t0)} s`;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    const tw = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(15,23,42,0.85)'; ctx.fillRect(geo.w - tw - 6, y, tw, 20);
    ctx.fillStyle = '#ffffff'; ctx.fillText(text, geo.w - tw + 1, y + 14);
  }

  function drawStreet3d(run) {
    const trip = Corridor3D.render(run, { canvas: canvas3d, ctx, w: geo.w, h: geo.h, t: view.t, showWaves: el('showBands').checked });
    drawClock(geo.h - 26);
    const info = el('followInfo');
    info.hidden = !trip;
    if (!trip) return;
    const html = `<b>${trip.dir === 'EB' ? 'Blue car, going east' : 'Orange car, going west'}</b><br>` +
      `Lights passed: ${trip.passed} of ${trip.lights}<br>Stops: <b>${trip.stops}</b> · waited ${fmt(trip.wait)} s`;
    if (info.innerHTML !== html) info.innerHTML = html;
  }

  let last = null;
  function frame(now) {
    if (last === null) last = now;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (view.playing && runs) {
      view.t += dt * view.speed;
      if (view.t > view.t0 + WINDOW_CYCLES * p.cycle) view.t = view.t0;
      moveNow();
      drawStreet();
    }
    requestAnimationFrame(frame);
  }

  el('playPause').addEventListener('click', () => {
    view.playing = !view.playing;
    el('playPause').textContent = view.playing ? 'Pause' : 'Play';
  });
  el('scenario').addEventListener('change', () => { view.scenario = el('scenario').value; renderDiagram(); drawStreet(); });
  el('speed').addEventListener('change', () => { view.speed = Number(el('speed').value); });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (runs) { layoutStreet(); renderDiagram(); drawStreet(); } }, 150);
  });

  // ---------- 3D view or flat view ----------
  // scene3d.js handles the switch, dragging and zooming; corridor3d.js draws.
  // When the page is paused nothing redraws by itself, so redraw on every change.
  Scene3D.addControls({
    wrap: el('streetView'), front: canvas, back: canvas3d, camera: Corridor3D.camera,
    init: () => Corridor3D.init(canvas3d),
    onChange: (on, justMoved) => {
      in3d = on;
      if (!runs) return; // the first run draws everything
      if (!justMoved) layoutStreet();
      drawStreet();
    },
  });
  el('cameraMode').addEventListener('change', () => {
    Corridor3D.setFollow(el('cameraMode').value || null);
    el('slideLeft').hidden = el('slideRight').hidden = el('cameraMode').value !== '';
    drawStreet();
  });
  el('slideLeft').addEventListener('click', () => { Corridor3D.slide(-1); drawStreet(); });
  el('slideRight').addEventListener('click', () => { Corridor3D.slide(1); drawStreet(); });
  el('viewReset').addEventListener('click', () => { Corridor3D.resetView(); drawStreet(); });

  // ---------- Formulas ----------
  function renderMath() {
    const x = Corridor.positions(p.signals);
    const v = p.speed * Corridor.MPH_TO_FPS;
    const t = x.map((xi) => Corridor.travelTime(xi, p.speed));
    const last = x.length - 1;
    el('mTravel').innerHTML = `v = 1.467 × ${fmt(p.speed)} = ${fmt(v, 2)} ft/s<br>` +
      x.slice(1).map((xi, k) => `signal ${k + 2}: ${fmt(xi)} / ${fmt(v, 2)} = <b>${fmt(t[k + 1], 1)} s</b>`).join('<br>');
    const eb = Corridor.offsetsEB(p), wb = Corridor.offsetsWB(p);
    el('mOffsets').innerHTML = `EB: ${eb.map((o) => fmt(o, 1)).join(', ')} s<br>WB: ${wb.map((o) => fmt(o, 1)).join(', ')} s<br>` +
      `e.g. signal ${last + 1} WB: −${fmt(t[last], 1)} mod ${fmt(p.cycle)} = <b>${fmt(wb[last], 1)} s</b>`;
    const bands = ['EB', 'WB'].map((dir) => [dir, Corridor.bandwidth(p, dir)]);
    el('mBand').innerHTML = bands.map(([dir, b]) => {
      const T = x.map((xi) => Corridor.travelTime(dir === 'EB' ? xi : x[last] - xi, p.speed));
      const parts = p.signals.map((s, j) => `[${fmt(b.starts[j], 1)}, ${fmt(b.starts[j] + s.green, 1)})`).join(' ');
      return `<b>${dir}</b>: s = (θ − T) mod ${fmt(p.cycle)}, e.g. signal 2: (${fmt(p.signals[1].offset, 1)} − ${fmt(T[1], 1)}) mod ${fmt(p.cycle)} = ${fmt(b.starts[1], 1)}` +
        `<br>windows ${parts} → <b>b = ${fmt(b.width, 1)} s</b>`;
    }).join('<br>');
    el('mEff').innerHTML = bands.map(([dir, b]) => `${dir}: ${fmt(b.width, 1)} / ${fmt(p.cycle)} = <b>${fmt(100 * b.efficiency)}%</b>`).join(' · ');
    const d = Corridor.alternateSpacing(p.speed, p.cycle);
    const spacings = p.signals.slice(1).map((s) => fmt(s.spacing)).join(', ');
    el('mAlt').innerHTML = `d = ${fmt(v, 2)} × ${fmt(p.cycle)} / 2 = <b>${fmt(d)} ft</b>. Your spacings: ${spacings} ft.` +
      `<br>A cycle that suits a spacing d: C = 2d / v, e.g. ${fmt(p.signals[1].spacing)} ft → ${fmt((2 * p.signals[1].spacing) / v)} s`;
    const h = 3600 / p.satFlow;
    el('mHead').innerHTML = `h = 3600 / ${fmt(p.satFlow)} = <b>${fmt(h, 2)} s</b>. Three waiting cars take about 3 × ${fmt(h, 2)} = ${fmt(3 * h, 1)} s to clear.`;
  }

  // ---------- Start: with the best offsets for both directions ----------
  Corridor.optimizeBoth(p).forEach((o, i) => { p.signals[i].offset = o; });
  renderSignalTable();
  readInputs();
  run();
  el('offsetStatus').textContent = 'Starting with the best offsets for both ways. Try the other buttons to compare.';
  requestAnimationFrame(frame);
})();
