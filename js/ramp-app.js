/*
 * ramp-app.js — the Ramp Metering page (Stage 11).
 *
 * Reads the inputs, runs the model twice (your meter and no meter), and shows:
 * an animation of the freeway, a comparison table, three charts over time,
 * two speed heatmaps, and every formula with your numbers plugged in.
 * The math itself lives in ramp.js.
 */
(function () {
  const el = (id) => document.getElementById(id);
  const fmt = (x, d = 0) => (Number.isFinite(x) ? x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
  const clock = (min) => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, '0')}`;

  // Colors: blue and orange are the first two color-blind-safe series colors.
  const COLOR = { mine: '#4a96ec', none: '#e0692f', ref: '#8fa6b3', text: '#e9f4f8', muted: '#8fa6b3' };
  // Speed scale, one hue: dark = free flow, light = stopped, so a jam glows.
  const SPEED_STEPS = ['#cfeaff', '#93cdfb', '#57a9f2', '#3186d8', '#2467ae', '#1c4c82', '#173a61'];

  let params = { ...Ramp.DEFAULTS };
  let runs = null;              // { mine, none }
  let view = { min: 0, playing: true, scenario: 'mine', speed: 60 };

  // ---------- Inputs ----------
  const inputs = [...document.querySelectorAll('input[data-p]')];
  const errorBox = document.querySelector('.error');

  function readInputs() {
    const bad = [];
    for (const input of inputs) {
      const v = Number(input.value);
      const ok = input.value !== '' && Number.isFinite(v) && v >= Number(input.min) && v <= Number(input.max);
      input.classList.toggle('invalid', !ok);
      if (!ok) bad.push(`${input.closest('label').firstChild.textContent.trim()} must be ${input.min}–${input.max}`);
      else params[input.dataset.p] = v;
    }
    params.mainLanes = Math.round(params.mainLanes);
    params.rampLanes = Math.round(params.rampLanes);
    params.meter = el('meter').value;
    params.toll = el('toll').value;
    if (params.toll === 'booths') params.rampLanes = 2; // one cash lane, one E-PASS lane
    params.override = el('override').checked;
    errorBox.hidden = !bad.length;
    errorBox.textContent = bad.join('. ');
    return !bad.length;
  }

  function showMeterFields() {
    const m = el('meter').value;
    document.querySelectorAll('.toll-booths').forEach((e) => { e.hidden = el('toll').value !== 'booths'; });
    document.querySelectorAll('.toll-other').forEach((e) => { e.hidden = el('toll').value === 'booths'; });
    document.querySelectorAll('.meter-fixed').forEach((e) => { e.hidden = m !== 'fixed'; });
    document.querySelectorAll('.meter-resp').forEach((e) => { e.hidden = m !== 'responsive'; });
    document.querySelectorAll('.meter-any').forEach((e) => { e.hidden = m === 'none'; });
  }

  let pending = null;
  function changed() {
    showMeterFields();
    clearTimeout(pending);
    pending = setTimeout(() => { if (readInputs()) run(); }, 150); // wait for typing to pause
  }
  inputs.forEach((i) => i.addEventListener('input', changed));
  el('toll').addEventListener('change', changed);
  el('meter').addEventListener('change', changed);
  el('override').addEventListener('change', changed);

  el('dcBtn').addEventListener('click', () => {
    readInputs();
    const dc = Ramp.demandCapacityRate(params);
    document.querySelector('input[data-p="rate"]').value = Math.round(dc.rate);
    el('dcText').innerHTML = `The freeway fits ${fmt(Ramp.diagram(params).Q)} cars/h and already has ${fmt(Ramp.throughFlow(params))}, ` +
      `so ${dc.raw !== dc.rate ? `the room is ${fmt(dc.raw)}, kept within the meter's limits: <b>${fmt(dc.rate)} cars/h</b>` : `the room is <b>${fmt(dc.raw)} cars/h</b>`}.`;
    changed();
  });

  // ---------- Run both scenarios ----------
  function run() {
    runs = { mine: Ramp.simulate(params), none: Ramp.simulate({ ...params, meter: 'none' }) };
    renderResults();
    renderCharts();
    renderHeatmaps();
    renderMath();
    renderMeterNote();
    renderTollNote();
    renderExitNote();
    resetParticles();
  }

  // ---------- Comparison table ----------
  function renderResults() {
    const a = runs.mine.totals, b = runs.none.totals;
    const store = runs.mine.store;
    const bd = (t) => (t.breakdownMin === null ? 'none' : `at ${clock(t.breakdownMin)}, ${fmt(t.brokenMin)} min`);
    // [label, mine, none, value for comparing (lower is better unless `higher`), higher]
    const rows = [
      ['Cars past the merge in the peak hour', `${fmt(a.peakOut)} cars/h`, `${fmt(b.peakOut)} cars/h`, a.peakOut, b.peakOut, true],
      ...(params.exitPct > 0 ? [['Cars that got off at the exit in the peak hour', `${fmt(a.peakExit)} cars/h`, `${fmt(b.peakExit)} cars/h`, a.peakExit, b.peakExit, true]] : []),
      ['Time lost, everyone', `${fmt(a.totalDelay, 1)} h`, `${fmt(b.totalDelay, 1)} h`, a.totalDelay, b.totalDelay],
      ['… on the freeway', `${fmt(a.mainDelay, 1)} h`, `${fmt(b.mainDelay, 1)} h`, a.mainDelay, b.mainDelay],
      ['… on the ramp', `${fmt(a.rampDelay, 1)} h`, `${fmt(b.rampDelay, 1)} h`, a.rampDelay, b.rampDelay],
      ['Merge jammed', bd(a), bd(b), a.brokenMin, b.brokenMin],
      ['Longest jam on the freeway', `${fmt(a.maxBackMi, 1)} mi`, `${fmt(b.maxBackMi, 1)} mi`, a.maxBackMi, b.maxBackMi],
      ['Most cars waiting on the ramp', `${fmt(a.maxQueue)} of ${fmt(store)} cars`, `${fmt(b.maxQueue)} cars`, a.maxQueue, b.maxQueue],
      ...(params.toll === 'booths' ? [
        ['Longest wait, cash lane', `${fmt(a.cashWaitMin, 1)} min`, `${fmt(b.cashWaitMin, 1)} min`, a.cashWaitMin, b.cashWaitMin],
        ['Longest wait, E-PASS lane', `${fmt(a.epassWaitMin, 1)} min`, `${fmt(b.epassWaitMin, 1)} min`, a.epassWaitMin, b.epassWaitMin],
      ] : [['Longest ramp wait', `${fmt(a.maxWaitMin, 1)} min`, `${fmt(b.maxWaitMin, 1)} min`, a.maxWaitMin, b.maxWaitMin]]),
      ['Ramp line backed onto the street', `${fmt(a.spillMin)} min`, `${fmt(b.spillMin)} min`, a.spillMin, b.spillMin],
      ['Override on', params.meter === 'none' ? '–' : `${fmt(a.overrideMin)} min`, '–', 0, 0],
    ];
    let html = '<thead><tr><th></th><th>Your meter</th><th>No meter</th></tr></thead><tbody>';
    for (const [label, x, y, vx, vy, higher] of rows) {
      const tol = Math.max(0.5, Math.abs(vy) * 0.005);
      const better = higher ? vx > vy + tol : vx < vy - tol;
      const worse = higher ? vx < vy - tol : vx > vy + tol;
      html += `<tr><td>${label}</td><td class="${better ? 'better' : worse ? 'worse' : ''}">${x}</td><td>${y}</td></tr>`;
    }
    el('results').innerHTML = html + '</tbody>';
    el('resultNote').innerHTML = summary(a, b);
  }

  function summary(a, b) {
    const p = params, main = Ramp.throughFlow(p); // freeway cars that reach the ramp
    const served = Ramp.tollServed(p, p.ramp);
    if (b.breakdownMin === null && p.ramp > served) {
      return `<b>The toll plaza is acting like a meter.</b> It can only serve ${fmt(served)} of the ${fmt(p.ramp)} ramp cars per hour, so even with no meter
        ${fmt(main)} + ${fmt(served)} = ${fmt(main + served)} cars/h reach the merge, and it never breaks down. The price is the line at the plaza:
        up to ${fmt(b.maxWaitMin, 1)} min${p.toll === 'booths' ? ` for cash drivers and ${fmt(b.epassWaitMin, 1)} min for E-PASS drivers` : ''} with no meter.`;
    }
    if (b.breakdownMin === null) {
      return `Without a meter, the merge never breaks down: mainline + ramp at the peak is ${fmt(main + p.ramp)} cars/h, within its capacity of
        ${fmt(Ramp.diagram(p).Q)} cars/h. A meter here only makes ramp drivers wait. Turn up the demand to see when it starts to matter.`;
    }
    if (p.meter === 'none') return `With no meter, the merge breaks down at ${clock(b.breakdownMin)}. Choose a meter to compare.`;
    if (a.breakdownMin === null) {
      return `<b>Your meter keeps the merge from breaking down.</b> The freeway keeps moving ${fmt(a.peakOut)} cars per hour past the merge instead of
        ${fmt(b.peakOut)}, and the time lost falls from ${fmt(b.totalDelay)} to ${fmt(a.totalDelay)} hours. The price: ramp drivers wait up to
        ${fmt(a.maxWaitMin, 1)} min${a.spillMin > 0 ? `, and the ramp queue spills onto the street for ${fmt(a.spillMin)} min` : ''}.`;
    }
    const why = a.overrideMin > 0
      ? 'the ramp queue reached the override level, so the meter let extra cars in to protect the street, and the merge went over capacity'
      : 'the mainline plus the metered cars were more than the merge can carry';
    return `<b>The merge still breaks down</b> at ${clock(a.breakdownMin)} with your meter: ${why}. Time lost is ${fmt(a.totalDelay)} hours against
      ${fmt(b.totalDelay)} with no meter.`;
  }

  // How the plaza and the merge lane are doing, in plain words
  function rampFlowNow(p) { // cars per hour that get onto the freeway in the busiest hour
    const lim = Ramp.rateLimits(p), Q = Ramp.diagram(p).Q;
    const meter = p.meter === 'none' ? Infinity : p.meter === 'fixed' ? p.rate : Ramp.responsiveRate(Q, p.margin, Ramp.throughFlow(p), lim);
    return Math.min(meter, Ramp.tollServed(p, p.ramp));
  }
  function renderExitNote() {
    const p = params, off = (p.upstream * p.exitPct) / 100, main = Ramp.throughFlow(p), Q = Ramp.diagram(p).Q;
    const room = Q - main, want = Ramp.tollServed(p, p.ramp);
    el('exitNote').innerHTML = !p.exitPct ? 'No exit: every freeway car drives on to the merge.'
      : off > Ramp.EXIT_CAP ? `<b>The exit is too small.</b> ${fmt(off)} cars/h want off and its one lane carries ${fmt(Ramp.EXIT_CAP)}, so the freeway backs up before it.`
      : `<b>${fmt(off)}</b> of ${fmt(p.upstream)} cars/h get off, so <b>${fmt(main)}</b> drive on. That leaves room for ${fmt(Math.max(0, room))} ramp cars, and ${fmt(want)} come through the plaza: ` +
        (want <= room ? 'they all fit.' : '<b>too many, so the merge jams</b> unless a meter holds some back.');
  }

  function renderTollNote() {
    const p = params, c = Ramp.tollCapacity(p).cap, vC = (p.ramp * p.cashPct) / 100, vE = p.ramp - vC;
    const meterOn = p.meter !== 'none';
    el('tollNote').innerHTML = p.toll === 'none' ? 'No toll: cars drive straight up the ramp.'
      : p.toll === 'booths'
      ? `<b>Cash lane:</b> ${fmt(vC)} cars/h want it and it serves 350, ` +
        (vC <= Ramp.CASH_CAP ? 'so it keeps up. Each car still stops about 10 s.' : 'so <b>a line builds</b>. Each car stops about 10 s to pay.') +
        `<br><b>E-PASS lane:</b> ${fmt(vE)} cars/h want it and it serves 1,200, ` +
        (vE > Ramp.EPASS_CAP ? 'so <b>a line builds here too</b>.' : meterOn ? 'so the toll never slows it. The ramp meter can still stop it.' : 'so cars roll straight through, past any cash line.')
      : `This plaza can serve <b>${fmt(c)} cars/h</b>, and ${fmt(p.ramp)} arrive in the busiest hour: ` +
        (p.ramp <= c ? 'it keeps up.' : '<b>it can\'t keep up, so a line builds at the plaza.</b>');
    const q = Ramp.mergeQuality(p, Ramp.throughFlow(p), rampFlowNow(p));
    el('mergeNote').innerHTML = !q ? '' : q.over
      ? 'Merge comfort grade: <b>F</b>. More cars than the freeway can carry, and a longer merge lane can\'t fix that.'
      : `Merge comfort grade: <b>${q.los}</b> (A is best) with a ${fmt(p.accelFt)} ft merge lane. A longer lane gives drivers more room to find a gap.`;
  }

  function renderMeterNote() {
    const p = params, d = Ramp.diagram(p), lim = Ramp.rateLimits(p);
    if (p.meter === 'none') { el('meterNote').textContent = 'Every ramp car merges as soon as it arrives.'; return; }
    if (p.meter === 'responsive') {
      el('meterNote').innerHTML = `Every 20 s: r = ${fmt(p.margin, 1)}% × ${fmt(d.Q)} − q<sub>up</sub>, between ${fmt(lim.min)} and ${fmt(lim.max)} cars/h.`;
      return;
    }
    const served = Ramp.tollServed(p, p.ramp), on = served < p.ramp ? Math.min(p.rate, served) : p.rate; // the plaza may be slower than the meter
    const total = Ramp.throughFlow(p) + on;
    const out = p.rate < lim.min || p.rate > lim.max ? ` <span class="warn-text">A ${p.rampLanes}-lane meter can only run ${fmt(lim.min)}–${fmt(lim.max)} cars/h.</span>` : '';
    el('meterNote').innerHTML = `In the busiest hour, ${fmt(Ramp.throughFlow(p))} freeway cars + ${fmt(on)} let on = ${fmt(total)} cars/h, and the freeway fits ${fmt(d.Q)}` +
      (total <= d.Q ? ': it fits.' : ': <b>too many, so the merge will jam.</b>') +
      `<span class="math-only"> (${fmt(total)} ${total <= d.Q ? '≤' : '>'} Q = ${fmt(d.Q)})</span>` + out;
  }

  // ---------- Charts over time (one y-axis each, shared time axis) ----------
  const CHARTS = [
    { key: 'out', title: 'Cars per hour leaving the merge', unit: 'cars/h', digits: 0,
      refs: (r) => [{ v: r.diagram.Q, label: `most it can carry ${fmt(r.diagram.Q)}` }, { v: r.diagram.Qdrop, label: `once jammed ${fmt(r.diagram.Qdrop)}` }] },
    { key: 'queue', title: 'Cars waiting on the ramp', unit: 'cars', digits: 0,
      refs: (r) => [{ v: r.store, label: `ramp full ${fmt(r.store)}` }] },
    { key: 'backMi', title: 'Length of the jam on the freeway', unit: 'mi', digits: 1, refs: () => [] },
  ];

  function niceAxis(lo, hi) {
    const span = hi - lo || 1;
    const raw = span / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => span / k <= 5);
    return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
  }

  function renderCharts() {
    el('chartLegend').innerHTML =
      `<span><i style="background:${COLOR.mine}"></i>Your meter</span><span><i style="background:${COLOR.none}"></i>No meter</span>` +
      `<span><i class="dash"></i>Reference</span>`;
    const W = Math.round(Math.max(300, Math.min(1060, el('charts').clientWidth || 640)));
    const narrow = W < 520;
    const H = narrow ? 150 : 140, padL = 48, padR = narrow ? 10 : 150, padT = 10, padB = 22;
    const X = (t) => padL + (t / 150) * (W - padL - padR);
    let html = '';
    for (const c of CHARTS) {
      const a = runs.mine.series, b = runs.none.series;
      const refs = c.refs(runs.mine);
      const vals = a.map((s) => s[c.key]).concat(b.map((s) => s[c.key]), refs.map((r) => r.v));
      const ax = niceAxis(0, Math.max(1, ...vals));
      const Y = (v) => padT + (1 - (v - ax.lo) / (ax.hi - ax.lo)) * (H - padT - padB);
      let g = '';
      for (let v = ax.lo; v <= ax.hi + 1e-9; v += ax.step) {
        g += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}"/>` +
          `<text class="axis-text" x="${padL - 6}" y="${Y(v) + 4}" text-anchor="end">${fmt(v, ax.step < 1 ? 1 : 0)}</text>`;
      }
      for (let t = 0; t <= 150; t += 30) g += `<text class="axis-text" x="${X(t)}" y="${H - 5}" text-anchor="middle">${t}</text>`;
      g += `<rect class="peak-band" x="${X(45)}" y="${padT}" width="${X(105) - X(45)}" height="${H - padT - padB}"/>`;
      let lastLabelY = -Infinity;
      for (const r of [...refs].sort((u, v) => v.v - u.v)) {          // top to bottom
        g += `<line class="ref" x1="${padL}" x2="${W - padR}" y1="${Y(r.v)}" y2="${Y(r.v)}"/>`;
        const ly = Math.max(Y(r.v) + 4, lastLabelY + 13);               // keep labels from overlapping
        lastLabelY = ly;
        if (!narrow) g += `<text class="axis-text" x="${W - padR + 6}" y="${ly}">${r.label}</text>`;
      }
      const path = (s) => s.map((row, i) => `${i ? 'L' : 'M'}${X(row.t).toFixed(1)},${Y(row[c.key]).toFixed(1)}`).join('');
      html += `<div class="tp-chart" data-key="${c.key}"><h4>${c.title} <span class="unit">(${c.unit})</span></h4>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${c.title} over the 2.5-hour run, your meter and no meter">${g}
          <path class="line" style="stroke:${COLOR.none}" d="${path(b)}"/>
          <path class="line" style="stroke:${COLOR.mine}" d="${path(a)}"/>
          <line class="crosshair" x1="0" x2="0" y1="${padT}" y2="${H - padB}" visibility="hidden"/>
          <line class="now" x1="${X(view.min)}" x2="${X(view.min)}" y1="${padT}" y2="${H - padB}"/>
          <rect x="${padL}" y="${padT}" width="${W - padL - padR}" height="${H - padT - padB}" fill="transparent"/>
        </svg>${narrow && refs.length ? `<p class="note">Dashed: ${refs.map((r) => r.label).join(' · ')}</p>` : ''}</div>`;
    }
    html += '<div class="axis-text x-title">Minutes from the start · shaded = peak hour · tap or click to jump the animation there</div>';
    el('charts').innerHTML = html;

    const tip = el('chartTip');
    const host = el('charts').parentElement;
    const at = (event, svg) => {
      const box = svg.getBoundingClientRect();
      const vx = ((event.clientX - box.left) / box.width) * W;
      const t = Math.max(0, Math.min(150, ((vx - padL) / (W - padL - padR)) * 150));
      const i = Math.max(0, Math.min(runs.mine.series.length - 1, Math.round(t) - 1));
      return { i, box };
    };
    for (const svg of el('charts').querySelectorAll('svg')) {
      svg.addEventListener('pointermove', (event) => {
        const { i, box } = at(event, svg);
        const a = runs.mine.series[i], b = runs.none.series[i];
        for (const line of el('charts').querySelectorAll('.crosshair')) {
          line.setAttribute('x1', X(a.t)); line.setAttribute('x2', X(a.t)); line.setAttribute('visibility', 'visible');
        }
        tip.hidden = false;
        tip.innerHTML = `<b>${clock(a.t)}</b><br>` +
          `<span class="dot" style="background:${COLOR.mine}"></span>Your meter: ${fmt(a.out)} cars/h · ramp ${fmt(a.queue)} cars · queue ${fmt(a.backMi, 1)} mi<br>` +
          `<span class="dot" style="background:${COLOR.none}"></span>No meter: ${fmt(b.out)} cars/h · ramp ${fmt(b.queue)} cars · queue ${fmt(b.backMi, 1)} mi`;
        const hb = host.getBoundingClientRect();
        const px = box.left - hb.left + (X(a.t) / W) * box.width;
        tip.style.left = `${Math.min(Math.max(px + 12, 0), hb.width - tip.offsetWidth - 4)}px`;
        tip.style.top = `${box.top - hb.top + 4}px`;
      });
      svg.addEventListener('pointerleave', () => {
        tip.hidden = true;
        for (const line of el('charts').querySelectorAll('.crosshair')) line.setAttribute('visibility', 'hidden');
      });
      svg.addEventListener('click', (event) => { jumpTo(runs.mine.series[at(event, svg).i].t); });
    }
  }

  function moveNowLines() {
    for (const svg of el('charts').querySelectorAll('svg')) {
      const W = svg.viewBox.baseVal.width, narrow = W < 520, padL = 48, padR = narrow ? 10 : 150;
      const x = padL + (view.min / 150) * (W - padL - padR);
      const line = svg.querySelector('.now');
      line.setAttribute('x1', x); line.setAttribute('x2', x);
    }
    for (const c of el('heatmaps').querySelectorAll('.heat-now')) c.style.left = `${(view.min / 150) * 100}%`;
  }

  // ---------- Speed heatmaps (time across, distance up) ----------
  function speedColor(v, vf) {
    const f = Math.max(0, Math.min(1, v / vf));
    return SPEED_STEPS[Math.min(SPEED_STEPS.length - 1, Math.floor(f * SPEED_STEPS.length))];
  }

  function renderHeatmaps() {
    const r0 = runs.mine;
    el('heatmaps').innerHTML = ['mine', 'none'].map((k) => `<figure class="heat">
        <figcaption><i style="background:${COLOR[k]}"></i>${k === 'mine' ? 'Your meter' : 'No meter'}</figcaption>
        <div class="heat-box"><canvas data-heat="${k}" role="img" aria-label="Speed along the freeway over time, ${k === 'mine' ? 'your meter' : 'no meter'}"></canvas>
          <div class="heat-now"></div></div>
        <div class="heat-axis"><span>0</span><span>Minutes →</span><span>150</span></div>
      </figure>`).join('') +
      `<p class="note">Bottom edge: ${fmt(r0.nUp * r0.dx, 1)} mi before the merge · dashed line: the merge ·${r0.exit > 0 ? ` dotted line: the exit, ${fmt((r0.merge - r0.exit) * r0.dx, 1)} mi before it ·` : ''} top edge: ${fmt(r0.nDown * r0.dx, 1)} mi after it.</p>`;
    for (const canvas of el('heatmaps').querySelectorAll('canvas')) {
      const r = runs[canvas.dataset.heat];
      const cols = r.cells.length, rows = r.cells[0].speed.length;
      canvas.width = cols; canvas.height = rows;
      const ctx = canvas.getContext('2d');
      for (let c = 0; c < cols; c++) {
        for (let i = 0; i < rows; i++) {
          ctx.fillStyle = speedColor(r.cells[c].speed[i], r.params.ffs);
          ctx.fillRect(c, rows - 1 - i, 1, 1);
        }
      }
      ctx.strokeStyle = '#ffffff'; ctx.setLineDash([3, 3]); ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(0, rows - r.merge - 0.5); ctx.lineTo(cols, rows - r.merge - 0.5); ctx.stroke();
      if (r.exit > 0) { ctx.strokeStyle = '#5fe08f'; ctx.setLineDash([1, 3]); ctx.beginPath(); ctx.moveTo(0, rows - r.exit - 0.5); ctx.lineTo(cols, rows - r.exit - 0.5); ctx.stroke(); }
      const tip = el('chartTip'), host = el('charts').parentElement;
      canvas.addEventListener('pointermove', (event) => {
        const box = canvas.getBoundingClientRect();
        const c = Math.max(0, Math.min(cols - 1, Math.floor(((event.clientX - box.left) / box.width) * cols)));
        const i = Math.max(0, Math.min(rows - 1, rows - 1 - Math.floor(((event.clientY - box.top) / box.height) * rows)));
        const mi = (i - r.merge) * r.dx;
        tip.hidden = false;
        tip.innerHTML = `<b>${clock(r.cells[c].t)}</b> · ${mi < 0 ? `${fmt(-mi, 2)} mi before` : `${fmt(mi, 2)} mi after`} the merge<br>Speed <b>${fmt(r.cells[c].speed[i])} mph</b>`;
        const hb = host.getBoundingClientRect();
        tip.style.left = `${Math.min(Math.max(event.clientX - hb.left + 12, 0), hb.width - tip.offsetWidth - 4)}px`;
        tip.style.top = `${event.clientY - hb.top + 12}px`;
      });
      canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
      canvas.addEventListener('click', (event) => {
        const box = canvas.getBoundingClientRect();
        jumpTo(((event.clientX - box.left) / box.width) * 150);
      });
    }
    el('legendHi').textContent = `${fmt(params.ffs)} mph`;
  }

  // ---------- Formulas with your numbers ----------
  function renderMath() {
    const p = params, d = Ramp.diagram(p), lim = Ramp.rateLimits(p), store = Ramp.storage(p), main = Ramp.throughFlow(p);
    el('mCap').innerHTML = `c = 2200 + 10 × (${fmt(p.ffs)} − 50) = <b>${fmt(d.c)} veh/h/lane</b> → Q = ${fmt(p.mainLanes)} × ${fmt(d.c)} = <b>${fmt(d.Q)} veh/h</b>`;
    el('mFD').innerHTML = `k<sub>c</sub> = ${fmt(d.Q)} / ${fmt(p.ffs)} = <b>${fmt(d.kc, 1)} veh/mi</b> · k<sub>j</sub> = ${fmt(p.mainLanes)} × ${fmt(p.jamDensity)} = <b>${fmt(d.kj)} veh/mi</b>` +
      `<br>w = ${fmt(d.Q)} / (${fmt(d.kj)} − ${fmt(d.kc, 1)}) = <b>${fmt(d.w, 2)} mph</b>`;
    el('mDrop').innerHTML = `Q<sub>drop</sub> = (1 − ${fmt(p.capDrop / 100, 2)}) × ${fmt(d.Q)} = <b>${fmt(d.Qdrop)} veh/h</b>`;
    const off = (p.upstream * p.exitPct) / 100, short = p.exitPct > 0 && Math.abs(main + off - p.upstream) > 0.5;
    el('mExit').innerHTML = !p.exitPct ? `No exit: v<sub>thru</sub> = v<sub>up</sub> = <b>${fmt(main)} veh/h</b>`
      : `v<sub>exit</sub> = ${fmt(p.exitPct / 100, 2)} × ${fmt(p.upstream)} = <b>${fmt(off)} veh/h</b> · v<sub>thru</sub> = (1 − ${fmt(p.exitPct / 100, 2)}) × ${fmt(p.upstream)} = <b>${fmt(p.upstream - off)} veh/h</b>` +
        (short ? `<br>That's more than the freeway (${fmt(d.Q)}) or the exit (${fmt(Ramp.EXIT_CAP)}) can carry, so only <b>${fmt(main)} veh/h</b> reach the on-ramp.` : '') +
        `<br>The exit is 0.8 + 1.4 × ${fmt(p.storageFt)} / 5280 = <b>${fmt(Ramp.exitDistance(p), 2)} mi</b> before the merge, rounded up to a whole cell`;
    const toll = Ramp.tollCapacity(p), cash = p.cashPct / 100, served = Ramp.tollServed(p, p.ramp);
    const vC = p.ramp * cash, vE = p.ramp - vC;
    el('mToll').innerHTML = p.toll === 'none' ? `No toll: the ramp itself can carry about 2,000 × ${fmt(p.rampLanes)} = <b>${fmt(toll.cap)} veh/h</b>`
      : p.toll === 'electronic' ? `c<sub>toll</sub> = 1800 × ${fmt(p.rampLanes)} = <b>${fmt(toll.cap)} veh/h</b>`
      : `cash: ${fmt(cash, 2)} × ${fmt(p.ramp)} = ${fmt(vC)} → min(${fmt(vC)}, 350) = <b>${fmt(Math.min(vC, toll.cash))}</b>` +
        `<br>E-PASS: ${fmt(1 - cash, 2)} × ${fmt(p.ramp)} = ${fmt(vE)} → min(${fmt(vE)}, 1200) = <b>${fmt(Math.min(vE, toll.epass))}</b>` +
        `<br>v<sub>toll</sub> = <b>${fmt(served)} veh/h</b> get through · each cash car stops 3600 / 350 = <b>10.3 s</b>`;
    const vR = rampFlowNow(p), mq = Ramp.mergeQuality(p, main, vR);
    el('mMerge').innerHTML = !mq ? 'The HCM formula covers 2 to 4 freeway lanes, so there is no result for 5.'
      : `P<sub>FM</sub> = ${fmt(mq.pfm, 4)} → v<sub>12</sub> = <b>${fmt(mq.v12)} veh/h</b>${Math.abs(mq.v12 - mq.pfm * main) > 0.5 ? ' (adjusted, because the outer lanes can\'t hold the rest)' : ''}` +
        `<br>D = 5.475 + 0.00734 × ${fmt(vR)} + 0.0078 × ${fmt(mq.v12)} − 0.00627 × ${fmt(p.accelFt)} = <b>${fmt(mq.density, 1)} veh/mi/lane</b> → grade <b>${mq.los}</b>` +
        (mq.over ? ` (${fmt(main)} + ${fmt(vR)} is over ${fmt(d.Q)})` : '');
    const vOn = served, total = main + vOn;
    el('mDemand').innerHTML = `${fmt(main)} + ${fmt(vOn)} = <b>${fmt(total)} veh/h</b> ${total > d.Q ? '&gt;' : '≤'} ${fmt(d.Q)}: ` +
      (total > d.Q ? '<b>yes, without a meter it breaks down</b> in the peak.' : 'no, it fits without a meter.');
    const dc = Ramp.demandCapacityRate(p);
    el('mRate').innerHTML = `r = ${fmt(d.Q)} − ${fmt(main)} = ${fmt(dc.raw)}` +
      (dc.raw !== dc.rate ? ` → limited to <b>${fmt(dc.rate)} veh/h</b> (${fmt(lim.min)}–${fmt(lim.max)})` : ` = <b>${fmt(dc.rate)} veh/h</b>`);
    const rMeter = p.meter === 'fixed' ? p.rate : p.meter === 'responsive' ? Ramp.responsiveRate(d.Q, p.margin, main, lim) : dc.rate;
    const r = served < p.ramp ? Math.min(rMeter, served) : rMeter;
    const rName = r < rMeter ? 'the toll plaza as the limit' : p.meter === 'fixed' ? 'your rate' : p.meter === 'responsive' ? 'the responsive rate at the peak' : 'the demand–capacity rate';
    el('mCycle').innerHTML = `With ${rName}, r = ${fmt(r)}: cycle = 3600 × ${fmt(p.rampLanes)} / ${fmt(r)} = <b>${fmt((3600 * p.rampLanes) / r, 1)} s</b> per car in each lane`;
    el('mStore').innerHTML = `N<sub>store</sub> = ${fmt(p.storageFt)} × ${fmt(p.rampLanes)} / 25 = <b>${fmt(store)} cars</b>`;
    // With a cash lane and no meter, the line to work out is the cash line.
    const cashOnly = p.toll === 'booths' && p.meter === 'none';
    const vLine = cashOnly ? vC : p.ramp, rLine = cashOnly ? toll.cash : r, room = cashOnly ? store / 2 : store;
    const q = Ramp.rampQueue(vLine, rLine, 1, room);
    el('mQueue').innerHTML = (cashOnly ? 'Cash lane (no meter): ' : '') + (q.excess <= 0
      ? `excess = ${fmt(vLine)} − ${fmt(rLine)} = ${fmt(q.excess)} ≤ 0: no queue builds.`
      : `excess = ${fmt(vLine)} − ${fmt(rLine)} = <b>${fmt(q.excess)} veh/h</b> → queue ≈ <b>${fmt(q.queue)} cars</b> after the peak hour` +
        `<br>fills ${fmt(room)} in ${fmt(room)} / ${fmt(q.excess)} h = <b>${fmt(q.fillMin)} min</b>${q.fillMin < 60 ? ' (before the peak ends: spillback)' : ''}` +
        `<br>wait ≈ ${fmt(q.queue)} / ${fmt(rLine)} h = <b>${fmt(q.waitMin, 1)} min</b>${p.toll === 'booths' && !cashOnly ? ' averaged over both lanes' : ''}` +
        `<br><span class="note">The simulation also counts the 15-minute rise and fall, so its queue is a little longer.</span>`);
    const share = p.rampLanes / (p.mainLanes + p.rampLanes);
    el('mShare').innerHTML = `p = ${fmt(p.rampLanes)} / (${fmt(p.mainLanes)} + ${fmt(p.rampLanes)}) = <b>${fmt(share, 2)}</b>`;
    const b = Ramp.breakdown(p);
    el('mShock').innerHTML = !b
      ? 'No breakdown with these volumes, so no queue on the freeway.'
      : `Inside the queue, mainline flow q<sub>2</sub> = ${fmt(d.Qdrop)} − ${fmt(b.ramp)} = ${fmt(b.qMain)} veh/h at k<sub>2</sub> = ${fmt(d.kj)} − ${fmt(b.qMain)} / ${fmt(d.w, 2)} = ${fmt(b.kQueue, 1)} veh/mi` +
        `<br>Arriving: q<sub>1</sub> = ${fmt(b.main)} veh/h at k<sub>1</sub> = ${fmt(b.main)} / ${fmt(p.ffs)} = ${fmt(b.kUp, 1)} veh/mi` +
        `<br>u = (${fmt(b.qMain)} − ${fmt(b.main)}) / (${fmt(b.kQueue, 1)} − ${fmt(b.kUp, 1)}) = <b>−${fmt(Math.abs(b.u), 2)} mph</b> (minus = upstream): with no meter, the back of the queue moves ` +
        `${fmt(Math.abs(b.u), 1)} miles upstream every hour of the peak${p.exitPct ? ', until it reaches the exit' : ''}`;
  }

  // ---------- Animation ----------
  const canvas = el('freeway');
  const canvas3d = el('freeway3d');
  let in3d = false;           // set by the 3D / flat switch at the bottom of this file
  const ctx = canvas.getContext('2d');
  let geo = null;
  let particles = [];         // { lane, x (mi from the left edge) } — each dot stands for CARS_PER_DOT cars
  let rampParticles = 0;      // fraction of a dot waiting to leave the meter
  const CARS_PER_DOT = 4;
  let spawnCarry = 0;

  function layout() {
    const w = canvas.clientWidth, h = Math.round(w * (in3d ? (w < 520 ? 0.95 : 0.7) : (w < 520 ? 0.72 : 0.5)));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    canvas3d.width = canvas.width; canvas3d.height = canvas.height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = runs.mine;
    const lenMi = (r.nUp + r.nDown) * r.dx;
    const left = 10, right = w - 10;
    const laneW = Math.max(10, Math.min(18, w / 36));
    const roadTop = Math.round(h * 0.2);
    geo = {
      w, h, left, right, lenMi, laneW, roadTop, roadBottom: roadTop + laneW * params.mainLanes,
      pxPerMi: (right - left) / lenMi,
      mergeX: left + r.merge * r.dx * ((right - left) / lenMi),
      exitX: r.exit > 0 ? left + r.exit * r.dx * ((right - left) / lenMi) : null,
    };
  }

  function rowAt(run, min) {
    const i = Math.max(0, Math.min(run.cells.length - 1, Math.round((min * 60) / Ramp.CELL_S) - 1));
    return run.cells[i];
  }

  function resetParticles() {
    if (!runs) return;
    layout();
    const run = runs[view.scenario];
    const row = rowAt(run, view.min);
    particles = [];
    // Place dots to match the density in each cell
    for (let c = 0; c < row.density.length; c++) {
      const carsPerLane = (row.density[c] * run.dx) / params.mainLanes / CARS_PER_DOT;
      for (let lane = 0; lane < params.mainLanes; lane++) {
        const n = Math.floor(carsPerLane + Math.random());
        for (let j = 0; j < n; j++) addParticle(run, lane, (c + Math.random()) * run.dx);
      }
    }
    spawnCarry = 0; rampParticles = 0;
    draw();
  }

  // Before the exit, some of the dots are cars that will get off. They keep to the right lane.
  function addParticle(run, lane, x) {
    const off = run.exit > 0 && x < run.exit * run.dx && Math.random() < params.exitPct / 100;
    particles.push(off ? { lane: params.mainLanes - 1, x, exit: true, down: 0 } : { lane, x });
  }

  function stepParticles(dtMin) {
    const run = runs[view.scenario];
    const row = rowAt(run, view.min);
    const hrs = dtMin / 60;
    const nCells = row.speed.length;
    for (const q of particles) {
      const c = Math.min(nCells - 1, Math.floor(q.x / run.dx));
      if (q.exit && q.x >= run.exit * run.dx) q.down += (hrs * 30) / 0.3; // down the exit ramp at about 30 mph
      else q.x += row.speed[c] * hrs;
    }
    particles = particles.filter((q) => q.x < geo.lenMi && !(q.down >= 1));
    // New mainline cars arrive at the left edge at the flow entering the first cell
    const series = run.series[Math.max(0, Math.min(run.series.length - 1, Math.round(view.min) - 1))];
    const inflow = row.speed[0] * row.density[0]; // veh/h into the map, from the first cell
    spawnCarry += (inflow * hrs) / CARS_PER_DOT;
    while (spawnCarry >= 1) {
      spawnCarry -= 1;
      addParticle(run, Math.floor(Math.random() * params.mainLanes), Math.random() * row.speed[0] * hrs);
    }
    // Cars leaving the meter join the right-hand lane at the merge
    rampParticles += (row.rampFlow * hrs) / CARS_PER_DOT;
    while (rampParticles >= 1) {
      rampParticles -= 1;
      particles.push({ lane: params.mainLanes - 1, x: run.merge * run.dx, ramp: true, slip: 0.1 + Math.random() * 0.5 }); // slip: how far along the merge lane it moves over
    }
    return series;
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // Text on a light box, so it stays readable over the road
  function boxedText(text, x, y, align = 'left', bold = false) {
    ctx.font = `${bold ? '600 ' : ''}11px system-ui, sans-serif`;
    const w = ctx.measureText(text).width;
    const x0 = align === 'right' ? x - w : x;
    ctx.fillStyle = 'rgba(9,18,26,0.88)';
    roundRect(x0 - 4, y - 11, w + 8, 15, 4); ctx.fill();
    ctx.fillStyle = '#e9f4f8'; ctx.textAlign = 'left';
    ctx.fillText(text, x0, y);
  }

  function draw() {
    if (!runs || !geo) return;
    const run = runs[view.scenario];
    const row = rowAt(run, view.min);
    if (in3d) draw3d(run, row); else drawFlat(run, row);
    describe(run, row);
  }

  function draw3d(run, row) {
    const g = geo;
    Ramp3D.render(run, { canvas: canvas3d, ctx, w: g.w, h: g.h, t: view.min * 60, row, speedColor: (s) => speedColor(s, params.ffs) });
    const label = (what, text, bold) => {
      const at = Ramp3D.labelSpot(what, g.w, g.h);
      if (!at.visible) return;
      ctx.font = `${bold ? '600 ' : ''}11px system-ui, sans-serif`;
      const half = ctx.measureText(text).width / 2;
      boxedText(text, Math.max(8, Math.min(g.w - 2 * half - 8, at.x - half)), at.y, 'left', bold);
    };
    label('merge', 'Merge', true);
    label('exit', 'Exit', true);
    label('meter', lineText(run, row));
    if (row.spill > 0) label('street', `⚠ Queue on the street: ${fmt(row.spill)} cars`, true);
    banner(row, g.h - 30);
  }

  // The dark box: time, which meter, and how the merge is doing
  function banner(row, y) {
    const p = params;
    const label = view.scenario === 'mine' ? (p.meter === 'none' ? 'No meter' : p.meter === 'fixed' ? 'Fixed-rate meter' : 'Responsive meter') : 'No meter';
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    const status = row.broken ? 'Merge broken down' : 'Merge flowing';
    const text = `${clock(view.min)} · ${label} · ${status}`;
    const tw = ctx.measureText(text).width + 16;
    ctx.fillStyle = 'rgba(15,23,42,0.85)'; roundRect(geo.w - tw - 8, y, tw, 22, 6); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(text, geo.w - tw, y + 15);
  }

  const lineText = (run, row) => (params.toll === 'booths'
    ? `Waiting: ${fmt(row.epass)} E-PASS · ${fmt(row.cash)} cash`
    : `${params.toll === 'none' ? 'Ramp line' : 'Line at the toll plaza'}: ${fmt(row.queue)} of ${fmt(run.store)} cars`);
  const cycleOf = (row) => (3600 * params.rampLanes) / Math.max(1, row.rate); // seconds per green in each lane

  function drawFlat(run, row) {
    const g = geo, p = params;
    ctx.clearRect(0, 0, g.w, g.h);
    ctx.fillStyle = '#12303a'; ctx.fillRect(0, 0, g.w, g.h);

    // Ramp: a road from the lower left up to the merge, with a meter at the top
    const rampLen = Math.min(g.mergeX - g.left - 20, g.w * 0.42, g.exitX === null ? Infinity : g.mergeX - g.exitX - g.w * 0.13);
    const rampW = g.laneW * p.rampLanes;
    const streetY = g.h - 28;
    const rx0 = g.mergeX - rampLen, ry0 = streetY;            // bottom of the ramp (at the street)
    const rx1 = g.mergeX, ry1 = g.roadBottom + g.laneW / 2;   // top of the ramp (at the merge)
    const ang = Math.atan2(ry1 - ry0, rx1 - rx0);
    const rampPx = Math.hypot(rx1 - rx0, ry1 - ry0);
    // Street along the bottom
    ctx.fillStyle = '#40525e'; ctx.fillRect(0, streetY - 6, g.w, 24);
    ctx.fillStyle = '#c0d1da'; ctx.font = '11px system-ui, sans-serif'; ctx.fillText('City street', 6, streetY + 12);
    // Ramp road
    ctx.save(); ctx.translate(rx0, ry0); ctx.rotate(ang);
    ctx.fillStyle = '#40525e'; ctx.fillRect(0, -rampW / 2, rampPx, rampW);
    // The toll plaza: the road widens on the right to fit the cash booth
    const meterAt = p.toll === 'none' ? rampPx - 14 : rampPx * 0.68;
    const extraW = p.toll === 'booths' ? g.laneW * 0.6 : 0;
    if (extraW) {
      ctx.beginPath(); ctx.moveTo(meterAt - 46, rampW / 2); ctx.lineTo(meterAt - 20, rampW / 2 + extraW);
      ctx.lineTo(meterAt + 12, rampW / 2 + extraW); ctx.lineTo(meterAt + 42, rampW / 2); ctx.closePath(); ctx.fill();
    }
    // Queue: fill from the meter (near the top) back toward the street
    const lines = p.toll === 'booths'
      ? [{ cars: row.epass, top: -rampW / 2, lanes: 1 }, { cars: row.cash, top: 0, lanes: 1 }]   // E-PASS on the left, cash on the right
      : [{ cars: row.queue, top: -rampW / 2, lanes: p.rampLanes }];
    for (const line of lines) {
      if (line.cars <= 0.5) continue;
      const frac = Math.min(1, line.cars / run.laneStore), perLane = run.laneStore / line.lanes, step = meterAt / perLane;
      ctx.fillStyle = '#cfeaff';
      ctx.fillRect(meterAt - frac * meterAt, line.top + 1, frac * meterAt, g.laneW * line.lanes - 2);
      // dashes for individual cars where they fit
      ctx.fillStyle = 'rgba(7,14,21,0.6)';
      for (let lane = 0; lane < line.lanes; lane++) {
        for (let j = 0; j < Math.min(line.cars / line.lanes, perLane) && step >= 3; j++) {
          ctx.fillRect(meterAt - (j + 1) * step + 0.5, line.top + lane * g.laneW + 2, Math.max(1, step - 1.5), g.laneW - 4);
        }
      }
    }
    if (p.toll !== 'none') {                                  // the roof (or gantry) across the lanes, and the booths
      if (extraW) { ctx.fillStyle = '#facc15'; ctx.fillRect(meterAt - 12, 0, 13, 4); } // the booth, between the lanes
      ctx.fillStyle = '#4fdfee'; ctx.fillRect(meterAt + 2, -rampW / 2 - 3, 3, rampW + extraW + 6);
    }
    ctx.restore();
    // Spillback onto the street
    if (row.spill > 0) {
      const extra = Math.min(g.w * 0.4, (row.spill / run.laneStore) * rampLen);
      ctx.fillStyle = '#dc3c3d';
      ctx.fillRect(rx0 - extra, streetY - 4, extra, 10);
      boxedText(`⚠ Queue on the street: ${fmt(row.spill)} cars`, Math.max(6, rx0 - extra), streetY - 12, 'left', true);
    }
    // Meter signal head
    const mx = rx0 + Math.cos(ang) * meterAt, my = ry0 + Math.sin(ang) * meterAt;
    const sx = mx + 10, sy = my - 4;
    ctx.fillStyle = '#070c11'; roundRect(sx, sy - 18, 12, 26, 3); ctx.fill();
    const meterOn = p.meter !== 'none' && view.scenario === 'mine';
    const cycleS = cycleOf(row);
    const greenNow = meterOn && row.queue > 0.5 ? ((view.min * 60) % cycleS) < Math.min(2, cycleS / 2) : meterOn;
    ctx.fillStyle = meterOn && !greenNow ? '#ef4444' : '#3a3f47'; ctx.beginPath(); ctx.arc(sx + 6, sy - 11, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = meterOn && greenNow ? '#22c55e' : '#3a3f47'; ctx.beginPath(); ctx.arc(sx + 6, sy + 1, 4, 0, Math.PI * 2); ctx.fill();

    // The exit: a lane beside the freeway, then a ramp down to the street
    const ex = g.exitX, exLane = ex - 24, exY = g.roadBottom + g.laneW / 2, exEnd = ex + g.w * 0.085;
    if (ex !== null) {
      ctx.fillStyle = ctx.strokeStyle = '#40525e';
      ctx.beginPath(); ctx.moveTo(exLane - 14, g.roadBottom); ctx.lineTo(exLane, g.roadBottom + g.laneW); ctx.lineTo(ex, g.roadBottom + g.laneW); ctx.lineTo(ex, g.roadBottom); ctx.closePath(); ctx.fill();
      ctx.lineWidth = g.laneW; ctx.beginPath(); ctx.moveTo(ex - 2, exY); ctx.quadraticCurveTo(exEnd, exY, exEnd, streetY); ctx.stroke();
    }

    // The merge lane beside the freeway: full width for L_A, then a 300 ft taper
    const laneEnd = g.mergeX + (p.accelFt / 5280) * g.pxPerMi, taperEnd = laneEnd + (300 / 5280) * g.pxPerMi;
    ctx.fillStyle = '#40525e'; ctx.beginPath();
    ctx.moveTo(g.mergeX - 6, g.roadBottom); ctx.lineTo(g.mergeX - 6, g.roadBottom + g.laneW); ctx.lineTo(laneEnd, g.roadBottom + g.laneW);
    ctx.lineTo(taperEnd, g.roadBottom); ctx.closePath(); ctx.fill();

    // Freeway, shaded by speed in each cell
    const nCells = row.speed.length;
    for (let c = 0; c < nCells; c++) {
      const x0 = g.left + c * run.dx * g.pxPerMi;
      ctx.fillStyle = speedColor(row.speed[c], p.ffs);
      ctx.fillRect(x0, g.roadTop, run.dx * g.pxPerMi + 0.6, g.roadBottom - g.roadTop);
    }
    // Lane lines
    ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1; ctx.setLineDash([6, 6]);
    for (let l = 1; l < p.mainLanes; l++) {
      const y = g.roadTop + l * g.laneW;
      ctx.beginPath(); ctx.moveTo(g.left, y); ctx.lineTo(g.right, y); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
    ctx.strokeRect(g.left, g.roadTop, g.right - g.left, g.roadBottom - g.roadTop);
    // Cars (each dot = several cars)
    for (const q of particles) {
      const x = g.left + q.x * g.pxPerMi;
      if (q.exit) {                                             // green: into the exit lane, then down the ramp
        const u = q.down, v = 1 - u, into = Math.min(1, Math.max(0, (x - exLane + 8) / 16));
        const ax = u > 0 ? v * v * ex + 2 * v * u * exEnd + u * u * exEnd : x;
        const ay = u > 0 ? v * v * exY + 2 * v * u * exY + u * u * streetY : g.roadTop + (q.lane + 0.5 + into) * g.laneW;
        ctx.fillStyle = '#5fe08f'; ctx.fillRect(ax - 2, ay - 1.5, 4, 3);
        continue;
      }
      const along = q.ramp ? (x - g.mergeX) / (laneEnd - g.mergeX) : 1; // ramp cars start in the merge lane, then move over
      const over = q.ramp ? 1 - Math.min(1, Math.max(0, (along - q.slip) / 0.35)) : 0;
      const y = g.roadTop + (q.lane + 0.5 + over) * g.laneW;
      const c = Math.min(nCells - 1, Math.floor(q.x / run.dx));
      ctx.fillStyle = q.ramp ? '#facc15' : row.speed[c] < p.ffs * 0.5 ? '#070e15' : '#ffffff';
      ctx.fillRect(x - 2, y - 1.5, 4, 3);
    }
    // Labels
    ctx.fillStyle = '#e9f4f8'; ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillText('Freeway →', g.left, g.roadTop - 8);
    ctx.textAlign = 'center';
    ctx.fillText('Merge', g.mergeX, g.roadTop - 8);
    if (g.exitX !== null) ctx.fillText('Exit', g.exitX, g.roadTop - 8);
    ctx.textAlign = 'left';
    ctx.strokeStyle = '#e9f4f8'; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(g.mergeX, g.roadTop - 4); ctx.lineTo(g.mergeX, g.roadBottom + 4); ctx.stroke(); ctx.setLineDash([]);
    banner(row, 6);
    ctx.fillStyle = '#e9f4f8'; ctx.font = '11px system-ui, sans-serif';
    boxedText(lineText(run, row), Math.min(g.w - 8, mx + 110), my + 34 + extraW, 'right'); // below the plaza

  }

  // Text under the picture
  function describe(run, row) {
    const p = params;
    const rateText = view.scenario === 'mine' && p.meter !== 'none'
      ? `meter lets on ${fmt(row.rate)} cars/h (one car per lane every ${fmt(cycleOf(row), 1)} s)${row.override ? ', override on' : ''}`
      : params.toll === 'none' ? 'no meter' : params.toll === 'booths' ? 'no meter' : `no meter, the toll plaza can serve ${fmt(row.rate)} cars/h`;
    const mergeSpeed = row.speed[run.merge];
    el('liveText').textContent = `Minute ${fmt(view.min)}: merge speed ${fmt(mergeSpeed)} mph, ${params.toll === 'booths' ? `${fmt(row.cash)} cars waiting for the cash lane and ${fmt(row.epass)} for E-PASS` : `${fmt(row.queue)} cars waiting on the ramp`}, ${rateText}.` +
      (run.exit > 0 ? ` ${fmt(params.exitPct)}% of freeway cars take the exit.` : '') +
      (row.origin > 1 ? ` The freeway queue runs past the left edge (${fmt(row.origin)} more cars).` : '') +
      ` Each ${in3d ? 'car shown' : 'dot'} stands for about ${CARS_PER_DOT} cars.`;
  }

  let last = null;
  function frame(now) {
    if (last === null) last = now;
    const dtReal = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (view.playing && runs) {
      const dtMin = (dtReal * view.speed) / 60;
      view.min += dtMin;
      if (view.min >= 150) { view.min = 0; resetParticles(); }
      else if (!in3d) stepParticles(dtMin);
      el('clock').value = view.min;
      el('clockOut').textContent = clock(view.min);
      moveNowLines();
      draw();
    }
    requestAnimationFrame(frame);
  }

  function jumpTo(min) {
    view.min = Math.max(0, Math.min(149.5, min));
    el('clock').value = view.min;
    el('clockOut').textContent = clock(view.min);
    moveNowLines();
    resetParticles();
  }

  el('playPause').addEventListener('click', () => {
    view.playing = !view.playing;
    el('playPause').textContent = view.playing ? 'Pause' : 'Play';
  });
  el('restart').addEventListener('click', () => jumpTo(0));
  el('clock').addEventListener('input', () => jumpTo(Number(el('clock').value)));
  el('scenario').addEventListener('change', () => { view.scenario = el('scenario').value; resetParticles(); });
  el('speed').addEventListener('change', () => { view.speed = Number(el('speed').value); });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (runs) { renderCharts(); resetParticles(); } }, 150);
  });

  // ---------- 3D view or flat view ----------
  // scene3d.js handles the switch, dragging and zooming; ramp3d.js draws.
  Scene3D.addControls({
    wrap: el('freewayView'), front: canvas, back: canvas3d, camera: Ramp3D.camera,
    init: () => Ramp3D.init(canvas3d),
    onChange: (on, justMoved) => {
      in3d = on;
      if (!runs) return; // the first run draws everything
      if (justMoved) draw(); else resetParticles();
    },
  });
  el('cameraMode').addEventListener('change', () => { Ramp3D.setMode(el('cameraMode').value); draw(); });
  el('slideLeft').addEventListener('click', () => { Ramp3D.slide(-1); draw(); });
  el('slideRight').addEventListener('click', () => { Ramp3D.slide(1); draw(); });
  el('viewReset').addEventListener('click', () => { Ramp3D.resetView(); draw(); });

  // ---------- "Try this" demos (try-this.js) ----------
  // Change some inputs and run the model right away. `fresh` puts every other
  // input back to how the page opens; without it, the rest stays as it is.
  function setUp({ fresh, toll, meter, cashPct, exitPct, camera, at, speed }) {
    if (fresh) {
      for (const i of inputs) i.value = i.defaultValue;
      el('override').checked = true;
      el('dcText').textContent = '';
      el('scenario').value = view.scenario = 'mine';
    }
    if (cashPct !== undefined) document.querySelector('input[data-p="cashPct"]').value = cashPct;
    if (exitPct !== undefined) document.querySelector('input[data-p="exitPct"]').value = exitPct;
    el('toll').value = toll;
    el('meter').value = meter;
    if (camera) { el('cameraMode').value = camera; Ramp3D.setMode(camera); }
    el('speed').value = view.speed = speed;
    view.playing = true;
    el('playPause').textContent = 'Pause';
    clearTimeout(pending);
    showMeterFields();
    readInputs();
    run();
    jumpTo(at);
  }

  function jamStep(lead) { // no cash, no meter: too many cars reach the merge at once
    const jam = runs.mine.totals;
    return {
      text: `${lead} ${fmt(Ramp.throughFlow(params))} freeway cars and ${fmt(params.ramp)} ramp cars want through each hour, more than the freeway can carry. ` +
        `The merge jams at ${clock(jam.breakdownMin)}, and everyone together loses <b>${fmt(jam.totalDelay)} hours</b>.`,
      next: {
        label: 'Turn on the ramp meter',
        run() {
          setUp({ toll: 'electronic', meter: 'responsive', camera: 'merge', at: 55, speed: 30 });
          const t = runs.mine.totals;
          return {
            text: `<b>The meter lets ramp cars on one at a time.</b> The merge ${t.breakdownMin === null ? 'never jams' : `jams at ${clock(t.breakdownMin)}`}, and the time lost drops from ${fmt(jam.totalDelay)} hours ` +
              `to <b>${fmt(t.totalDelay)}</b>. The price: ramp drivers wait up to ${fmt(t.maxWaitMin)} min.`,
          };
        },
      },
    };
  }

  const demos = {
    cash() {
      setUp({ fresh: true, toll: 'booths', meter: 'none', cashPct: 60, camera: 'meter', at: 70, speed: 10 });
      const t = runs.mine.totals;
      return {
        text: `<b>60% of drivers pay cash.</b> Each one stops about 10 s, so the yellow cars back up and wait as long as <b>${fmt(t.cashWaitMin)} min</b>. ` +
          `The purple E-PASS cars wait ${t.epassWaitMin < 0.5 ? '<b>0 min</b>' : `up to ${fmt(t.epassWaitMin)} min`} and roll right past.`,
        next: {
          label: 'Get rid of cash',
          run() {
            setUp({ toll: 'electronic', meter: 'none', camera: 'merge', at: 55, speed: 30 });
            return jamStep('<b>The toll line is gone, but now the freeway jams.</b> The slow cash lane was holding cars back.');
          },
        },
      };
    },
    jam() {
      setUp({ fresh: true, toll: 'electronic', meter: 'none', camera: 'merge', at: 55, speed: 30 });
      return jamStep('<b>Too many cars at once.</b>');
    },
    exit() {
      setUp({ fresh: true, toll: 'booths', meter: 'none', camera: 'exit', at: 57, speed: 10 });
      const few = runs.mine.totals, was = params.exitPct;
      return {
        text: `<b>${fmt(was)}% of freeway cars take the exit.</b> They're the green ones. That isn't quite enough to make room for the ramp cars farther on: the merge jams at ${clock(few.breakdownMin)}, ` +
          `and the jam backs up past the exit, so people who only want to get off are stuck in it too. Everyone loses <b>${fmt(few.totalDelay)} hours</b>.`,
        next: {
          label: 'Send 15% to the exit',
          run() {
            setUp({ toll: 'booths', meter: 'none', exitPct: 15, camera: 'exit', at: 57, speed: 10 });
            const t = runs.mine.totals;
            return {
              text: `<b>A few more cars get off, and the jam ${t.breakdownMin === null ? 'never starts' : `starts at ${clock(t.breakdownMin)}`}.</b> Only ${fmt(Ramp.throughFlow(params))} cars an hour reach the ramp now, so everyone fits. ` +
                `The time lost drops from ${fmt(few.totalDelay)} hours to <b>${fmt(t.totalDelay)}</b>.`,
            };
          },
        },
      };
    },
    normal() {
      setUp({ fresh: true, toll: 'booths', meter: 'none', camera: 'merge', at: 0, speed: 60 });
      return { text: 'Everything is back to how the page opened: one cash lane, one E-PASS lane and no ramp meter.' };
    },
  };

  // ---------- Start ----------
  showMeterFields();
  readInputs();
  run();
  TryThis.setup(demos);
  requestAnimationFrame(frame);
})();
