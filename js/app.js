/*
 * app.js — connects everything: reads your inputs, runs the clock,
 * moves the traffic model forward, and asks draw.js to paint each frame.
 */
(function () {
  // ---------- Settings you control (inputs on the page write into these) ----------
  const settings = {
    phases: [
      { label: 'N–S', green: 30, yellow: 4, allRed: 2 },
      { label: 'E–W', green: 25, yellow: 4, allRed: 2 },
    ],
    volumes: { N: 500, S: 450, E: 300, W: 350 }, // veh/h
    satFlow: 1900,      // s, veh/h/lane
    startupLost: 2,     // l1, s
    yellowUsed: 2,      // e, s
    lookahead: Draw.TRAVEL_TIME,
    seed: 2026,         // same seed = same "random" traffic every reset
  };

  // ---------- Things that change while it runs ----------
  const state = {
    t: 0,          // simulation clock, seconds
    running: true, // false while paused
    speed: 1,      // 1 = real time, 2 = twice as fast, ...
    sim: Traffic.createSimulation(settings),
  };

  // ---------- Grab the page elements we need ----------
  const canvas = document.getElementById('intersection');
  const ctx = canvas.getContext('2d');
  const playPauseBtn = document.getElementById('playPause');
  const resetBtn = document.getElementById('reset');
  const speedSelect = document.getElementById('speed');
  const diagram = document.getElementById('diagram');
  const el = (id) => document.getElementById(id);

  // ---------- Make the canvas sharp at any screen size ----------
  // The canvas has a size on screen (CSS pixels) and a separate number of
  // actual pixels it draws. On "retina" screens there are 2+ real pixels per
  // CSS pixel, so we multiply by devicePixelRatio to avoid a blurry image.
  let scale = 1;
  function resizeCanvas() {
    const cssWidth = canvas.getBoundingClientRect().width;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssWidth * dpr);
    scale = canvas.width / Draw.SIZE;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  // ---------- Number inputs (timing, volumes, discharge settings) ----------
  // Every input is checked against its min and max. A bad value is
  // highlighted and ignored; the model keeps the last good value.
  function onNumberInput(event) {
    const input = event.target;
    const card = input.closest('.card');
    const errorBox = card.querySelector('.error');
    const value = parseFloat(input.value);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);

    if (Number.isNaN(value) || value < min || value > max) {
      input.classList.add('invalid');
      errorBox.textContent = `${inputName(input)} must be between ${min} and ${max}.`;
      errorBox.hidden = false;
      return;
    }
    input.classList.remove('invalid');
    if (!card.querySelector('input.invalid')) errorBox.hidden = true;

    // Put the value where it belongs, based on the input's data-* attributes.
    if (input.dataset.phase !== undefined) {
      settings.phases[Number(input.dataset.phase)][input.dataset.field] = value;
    } else if (input.dataset.approach !== undefined) {
      settings.volumes[input.dataset.approach] = value;
      Traffic.volumeChanged(state.sim, input.dataset.approach);
    } else if (input.dataset.setting !== undefined) {
      settings[input.dataset.setting] = value;
    }
    settingsChanged();
    markSuggestionStale();
  }

  // Everything that must refresh when the settings change.
  function settingsChanged() {
    Traffic.resetStats(state.sim); // stats should describe the new settings only
    renderDiagram();
    renderFormulas();
    renderPerformance();
  }

  function inputName(input) {
    if (input.dataset.field) {
      const names = { green: 'Green', yellow: 'Yellow', allRed: 'All-red' };
      return `${names[input.dataset.field]} time`;
    }
    if (input.dataset.approach) return `${input.dataset.approach} volume`;
    const names = { satFlow: 'Saturation flow', startupLost: 'Start-up lost time', yellowUsed: 'Yellow used' };
    return names[input.dataset.setting];
  }

  document.querySelectorAll('main input[type="number"]')
    .forEach((input) => input.addEventListener('input', onNumberInput));

  // ---------- Playback buttons ----------
  playPauseBtn.addEventListener('click', () => {
    state.running = !state.running;
    playPauseBtn.textContent = state.running ? 'Pause' : 'Play';
  });
  resetBtn.addEventListener('click', () => {
    state.t = 0;
    state.sim = Traffic.createSimulation(settings);
    Draw.clearVehicles();
    renderPerformance();
  });
  speedSelect.addEventListener('change', () => { state.speed = Number(speedSelect.value); });

  // ---------- Timing diagram (built from plain <div>s) ----------
  // One row per phase. Each row is a strip of colored blocks whose widths
  // are proportional to how long each color shows during the cycle.
  function segmentsForPhase(phaseIndex) {
    const segments = [];
    const add = (color, seconds) => {
      if (seconds <= 0) return;
      const last = segments[segments.length - 1];
      if (last && last.color === color) last.seconds += seconds; // merge reds
      else segments.push({ color, seconds });
    };
    settings.phases.forEach((phase, j) => {
      if (j === phaseIndex) {
        add('green', phase.green);
        add('yellow', phase.yellow);
        add('red', phase.allRed);
      } else {
        add('red', Signal.phaseDuration(phase));
      }
    });
    return segments;
  }

  function renderDiagram() {
    const C = Signal.cycleLength(settings.phases);
    let html = '';
    settings.phases.forEach((phase, i) => {
      html += `<div class="row"><div class="row-label">Phase ${i + 1}<span>${phase.label}</span></div><div class="bar">`;
      for (const seg of segmentsForPhase(i)) {
        const pct = (seg.seconds / C) * 100;
        html += `<div class="seg ${seg.color}" style="width:${pct}%">` +
                `${pct > 7 ? fmt(seg.seconds) : ''}</div>`;
      }
      html += '</div></div>';
    });
    html += `<div class="axis"><span>0 s</span><span>C = ${fmt(C)} s</span></div>`;
    html += '<div class="cursor-track"><div class="cursor" id="cursor"></div></div>';
    diagram.innerHTML = html;
  }

  // Show whole numbers without ".0"; otherwise round to `digits` decimals.
  function fmt(x, digits = 1) {
    return Number.isInteger(x) ? String(x) : x.toFixed(digits);
  }

  // ---------- "The math" sections, with your numbers plugged in ----------
  function renderFormulas() {
    const p = settings.phases;
    const S = p.map(Signal.phaseDuration);
    const C = Signal.cycleLength(p);

    // Part 1: signal timing
    el('fPhases').innerHTML = p
      .map((ph, i) => `S<sub>${i + 1}</sub> = ${fmt(ph.green)} + ${fmt(ph.yellow)} + ${fmt(ph.allRed)} = <b>${fmt(S[i])} s</b>`)
      .join('<br>');
    el('fCycle').innerHTML = `C = ${S.map((x) => fmt(x)).join(' + ')} = <b>${fmt(C)} s</b>`;
    el('fChange').innerHTML = p
      .map((ph, i) => `CI<sub>${i + 1}</sub> = ${fmt(ph.yellow)} + ${fmt(ph.allRed)} = <b>${fmt(ph.yellow + ph.allRed)} s</b>`)
      .join('<br>');
    el('fCycles').innerHTML = `N<sub>c</sub> = 3600 / ${fmt(C)} = <b>${(3600 / C).toFixed(1)} cycles/h</b>`;

    // Part 2: arrivals and discharge
    const ids = Signal.APPROACHES.map((a) => a.id);
    const v = settings.volumes;
    el('fLambda').innerHTML = ids
      .map((id) => `${id}: λ = ${fmt(v[id])} / 3600 = <b>${(v[id] / 3600).toFixed(3)} veh/s</b>`)
      .join('<br>');
    el('fGap').innerHTML = ids
      .map((id) => `${id}: mean gap = 3600 / ${fmt(v[id])} = <b>${v[id] > 0 ? (3600 / v[id]).toFixed(1) + ' s' : '∞ (no traffic)'}</b>`)
      .join('<br>');

    // Poisson example on the North approach over a 10-second window
    const lt = (v.N / 3600) * 10;
    const poisson = (n) => (Math.pow(lt, n) * Math.exp(-lt)) / factorial(n);
    el('fPoisson').innerHTML =
      `Example, N approach, t = 10 s: λt = ${lt.toFixed(2)}<br>` +
      [0, 1, 2, 3].map((n) => `P(${n}) = <b>${poisson(n).toFixed(3)}</b>`).join(' · ');

    el('fArrCycle').innerHTML = ids
      .map((id) => `${id}: n<sub>a</sub> = ${fmt(v[id])} × ${fmt(C)} / 3600 = <b>${(v[id] * C / 3600).toFixed(1)} veh</b>`)
      .join('<br>');

    const h = Traffic.saturationHeadway(settings.satFlow);
    el('fHeadway').innerHTML = `h = 3600 / ${fmt(settings.satFlow)} = <b>${h.toFixed(2)} s/veh</b>`;

    el('fEffGreen').innerHTML = p.map((ph, i) => {
      const e = Traffic.yellowUsed(ph, settings);
      const note = e < settings.yellowUsed ? ' <span class="note">(e capped at Y)</span>' : '';
      return `g<sub>${i + 1}</sub> = ${fmt(ph.green)} − ${fmt(settings.startupLost)} + ${fmt(e)} = <b>${fmt(Traffic.effectiveGreen(ph, settings))} s</b>${note}`;
    }).join('<br>');

    el('fServed').innerHTML = p.map((ph, i) => {
      const g = Traffic.effectiveGreen(ph, settings);
      return `Phase ${i + 1}: n<sub>s</sub> = ${fmt(g)} / ${h.toFixed(2)} = <b>${(g / h).toFixed(1)} veh</b>`;
    }).join('<br>');

    el('fDischarge').innerHTML =
      `Example, 5th vehicle in line:<br>t<sub>5</sub> = t<sub>G</sub> + ${fmt(settings.startupLost)} + 4 × ${h.toFixed(2)} = ` +
      `<b>t<sub>G</sub> + ${(settings.startupLost + 4 * h).toFixed(1)} s</b>`;

    renderPerformanceFormulas();
  }

  // ---------- Part 3 formulas: capacity, v/c, delay ----------
  // HCM analysis for one approach, using the current settings.
  function hcmFor(approach) {
    const phase = settings.phases[approach.phaseIndex];
    return Performance.analyzeApproach({
      volume: settings.volumes[approach.id],
      satFlow: settings.satFlow,
      effectiveGreen: Traffic.effectiveGreen(phase, settings),
      cycleLength: Signal.cycleLength(settings.phases),
    });
  }

  function renderPerformanceFormulas() {
    const C = Signal.cycleLength(settings.phases);
    const s = settings.satFlow;
    const { T, k, I } = Performance.DEFAULTS;
    const lines = { cap: [], vc: [], d1: [], d2: [], d: [] };

    for (const a of Signal.APPROACHES) {
      const g = Traffic.effectiveGreen(settings.phases[a.phaseIndex], settings);
      const v = settings.volumes[a.id];
      const r = hcmFor(a);
      lines.cap.push(`${a.id}: c = ${fmt(s)} × ${fmt(g)} / ${fmt(C)} = <b>${r.c.toFixed(0)} veh/h</b>`);
      lines.vc.push(`${a.id}: X = ${fmt(v)} / ${r.c.toFixed(0)} = <b>${r.X.toFixed(2)}</b>`);
      lines.d1.push(`${a.id}: 0.5 × ${fmt(C)} × (1 − ${(g / C).toFixed(3)})² / (1 − ${Math.min(1, r.X).toFixed(2)} × ${(g / C).toFixed(3)}) = <b>${r.d1.toFixed(1)} s</b>`);
      lines.d2.push(`${a.id}: X = ${r.X.toFixed(2)}, c = ${r.c.toFixed(0)} → <b>${r.d2.toFixed(1)} s</b>`);
      lines.d.push(`${a.id}: ${r.d1.toFixed(1)} × 1 + ${r.d2.toFixed(1)} + 0 = <b>${r.d.toFixed(1)} s</b> (LOS ${r.los})`);
    }
    el('fCapacity').innerHTML = lines.cap.join('<br>');
    el('fVC').innerHTML = lines.vc.join('<br>');
    el('fD1').innerHTML = lines.d1.join('<br>');
    el('fD2').innerHTML = `Using T = ${T} h, k = ${k}, I = ${I}:<br>` + lines.d2.join('<br>');
    el('fD').innerHTML = 'Using PF = 1, d<sub>3</sub> = 0:<br>' + lines.d.join('<br>');

    const items = Signal.APPROACHES.map((a) => ({ delay: hcmFor(a).d, volume: settings.volumes[a.id] }));
    const dI = Performance.weightedDelay(items);
    const num = items.filter((x) => x.volume > 0).map((x) => `${x.delay.toFixed(1)}×${fmt(x.volume)}`).join(' + ');
    const den = items.filter((x) => x.volume > 0).map((x) => fmt(x.volume)).join(' + ');
    el('fDI').innerHTML = Number.isFinite(dI)
      ? `HCM: (${num}) / (${den}) = <b>${dI.toFixed(1)} s</b> (LOS ${Performance.levelOfService(dI)})`
      : 'No traffic.';
  }

  // ---------- Live performance panel ----------
  function losBadge(los, big) {
    const cls = los === '–' ? 'los-none' : `los-${los}`;
    return `<span class="los ${big ? 'big' : ''} ${cls}">${los}</span>`;
  }

  function renderPerformance() {
    const sim = state.sim;
    const C = Signal.cycleLength(settings.phases);
    let html = '';
    let simDelaySum = 0, simServed = 0;
    const hcmItems = [];

    for (const ap of sim.approaches) {
      const a = ap.approach;
      const st = ap.stats;
      const r = hcmFor(a);
      const queue = Traffic.queueLength(ap, sim.time);
      const simDelay = st.served > 0 ? st.totalDelay / st.served : NaN;
      const simLos = Performance.levelOfService(simDelay, r.X);
      simDelaySum += st.totalDelay;
      simServed += st.served;
      hcmItems.push({ delay: r.d, volume: settings.volumes[a.id] });

      // Pick the most important message for this approach.
      let flag;
      if (st.cycles >= 3 && st.failures === st.cycles) {
        flag = { cls: 'bad', text: 'Cycle failure: the queue never fully clears' };
      } else if (r.X > 1) {
        flag = { cls: 'bad', text: 'Over capacity: demand exceeds what the green can serve' };
      } else if (st.lastFailed) {
        flag = { cls: 'bad', text: `Cycle failure last green: ${st.lastLeftOver} vehicle${st.lastLeftOver === 1 ? '' : 's'} left waiting` };
      } else if (st.failures > 0) {
        flag = { cls: 'warn', text: `Occasional cycle failures (${st.failures} so far)` };
      } else if (st.cycles > 0) {
        flag = { cls: 'ok', text: 'Queue clears every cycle' };
      } else {
        flag = { cls: 'warn', text: 'Waiting for the first green to finish…' };
      }

      html += `
        <article class="approach-card ${flag.cls === 'bad' ? 'failing' : ''}">
          <header>
            <h3>${a.id} approach<span>${a.travel}</span></h3>
            ${losBadge(simLos, true)}
          </header>
          <dl class="metrics">
            <dt>Queue now</dt><dd>${queue} veh</dd>
            <dt>Max queue</dt><dd>${st.maxQueue} veh</dd>
            <dt>Delay · sim</dt><dd>${Number.isFinite(simDelay) ? simDelay.toFixed(1) + ' s' : '–'}</dd>
            <dt>Delay · HCM</dt><dd>${r.d.toFixed(1)} s (${r.los})</dd>
            <dt>Capacity c</dt><dd>${r.c.toFixed(0)} veh/h</dd>
            <dt>v/c (X)</dt><dd>${r.X.toFixed(2)}</dd>
            <dt>Cycle failures</dt><dd>${st.failures} / ${st.cycles}</dd>
          </dl>
          <div class="flag ${flag.cls}">${flag.text}</div>
        </article>`;
    }
    el('perfGrid').innerHTML = html;

    const simI = simServed > 0 ? simDelaySum / simServed : NaN;
    const hcmI = Performance.weightedDelay(hcmItems);
    el('intersectionSummary').innerHTML = `
      ${losBadge(Performance.levelOfService(simI), true)}
      <div class="label">Whole intersection<br>
        Sim <b>${Number.isFinite(simI) ? simI.toFixed(1) + ' s' : '–'}</b> ·
        HCM <b>${Number.isFinite(hcmI) ? hcmI.toFixed(1) + ' s' : '–'}</b> (${Performance.levelOfService(hcmI)})
      </div>`;

    const minutes = (sim.time - sim.statsStart) / 60;
    el('perfSince').textContent =
      `Measured over ${minutes.toFixed(1)} min of simulated time (about ${Math.floor((sim.time - sim.statsStart) / C)} cycles) since your last change. Longer runs give steadier numbers.`;
  }

  // ---------- Stage 4: Webster's method ----------
  let suggestion = null;       // result of Webster.suggest()
  let previousGreens = null;   // green times before "Apply", for "Restore"
  const websterStatus = el('websterStatus');

  el('suggestBtn').addEventListener('click', () => {
    suggestion = Webster.suggest(settings);
    renderWebsterSteps(suggestion);
    renderComparison(evaluatePlan(settings.phases), evaluatePlan(suggestion.finalPhases), suggestion);
    el('websterOutput').hidden = false;
    el('applyBtn').disabled = false;
    websterStatus.textContent = '';
    websterStatus.className = 'status-text';
  });

  el('applyBtn').addEventListener('click', () => {
    if (!suggestion) return;
    previousGreens = settings.phases.map((p) => p.green);
    setGreens(suggestion.finalPhases.map((p) => p.green));
    el('applyBtn').disabled = true;
    el('restoreBtn').hidden = false;
    websterStatus.className = 'status-text';
    websterStatus.textContent = 'Applied. The live simulation is now running the new timing, and its stats have restarted.';
  });

  el('restoreBtn').addEventListener('click', () => {
    if (!previousGreens) return;
    setGreens(previousGreens);
    previousGreens = null;
    el('restoreBtn').hidden = true;
    el('applyBtn').disabled = false;
    websterStatus.className = 'status-text';
    websterStatus.textContent = 'Previous timing restored.';
  });

  // Write new green times into the settings AND the input boxes.
  function setGreens(greens) {
    greens.forEach((G, i) => {
      settings.phases[i].green = G;
      const input = document.querySelector(`input[data-phase="${i}"][data-field="green"]`);
      input.value = G;
      input.classList.remove('invalid');
    });
    settingsChanged();
  }

  // If you edit an input after asking for a suggestion, it no longer matches.
  function markSuggestionStale() {
    if (!suggestion) return;
    el('applyBtn').disabled = true;
    websterStatus.className = 'status-text stale';
    websterStatus.textContent = 'Inputs changed since this suggestion. Click “Suggest timing” again.';
  }

  /*
   * evaluatePlan(phases): measure a timing plan, both with the HCM formulas
   * and with a separate "headless" simulation (no drawing) of 10 min warm-up
   * + 1 h. Every plan uses the same seed, so it faces the same random
   * traffic ("common random numbers"). Differences then come from the
   * timing, not from luck.
   */
  function evaluatePlan(phases) {
    const planSettings = { ...settings, phases: phases.map((p) => ({ ...p })), volumes: { ...settings.volumes } };
    const sim = Traffic.createSimulation(planSettings);
    const WARMUP = 600, RUN = 3600;
    for (let t = 1; t <= WARMUP; t++) Traffic.advance(sim, t);
    Traffic.resetStats(sim); // ignore the warm-up, when the intersection starts empty
    for (let t = WARMUP + 1; t <= WARMUP + RUN; t++) Traffic.advance(sim, t);

    const C = Signal.cycleLength(planSettings.phases);
    let delaySum = 0, served = 0;
    const rows = sim.approaches.map((ap) => {
      const a = ap.approach;
      const st = ap.stats;
      const hcm = Performance.analyzeApproach({
        volume: planSettings.volumes[a.id],
        satFlow: planSettings.satFlow,
        effectiveGreen: Traffic.effectiveGreen(planSettings.phases[a.phaseIndex], planSettings),
        cycleLength: C,
      });
      delaySum += st.totalDelay;
      served += st.served;
      return {
        id: a.id,
        X: hcm.X,
        hcmDelay: hcm.d,
        hcmLos: hcm.los,
        simDelay: st.served > 0 ? st.totalDelay / st.served : NaN,
        failPct: st.cycles > 0 ? (100 * st.failures) / st.cycles : 0,
        maxQueue: st.maxQueue,
        volume: planSettings.volumes[a.id],
      };
    });
    const hcmI = Performance.weightedDelay(rows.map((r) => ({ delay: r.hcmDelay, volume: r.volume })));
    return {
      C, rows,
      total: {
        hcmDelay: hcmI,
        hcmLos: Performance.levelOfService(hcmI),
        simDelay: served > 0 ? delaySum / served : NaN,
      },
    };
  }

  // "before → after", colored green if lower (better), red if higher.
  function change(before, after, digits = 1, suffix = '') {
    const show = (x) => (Number.isFinite(x) ? x.toFixed(digits) + suffix : '–');
    let cls = '';
    if (Number.isFinite(before) && Number.isFinite(after)) {
      const tolerance = Math.pow(10, -digits) / 2; // ignore differences that round away
      if (after < before - tolerance) cls = 'better';
      else if (after > before + tolerance) cls = 'worse';
    }
    return `<span class="was">${show(before)}</span> → <span class="${cls}">${show(after)}</span>`;
  }

  function renderComparison(before, after) {
    let html = `<thead><tr><th>Approach</th><th>v/c (X)</th><th>Delay · HCM</th><th>LOS</th>
      <th>Delay · sim</th><th>Cycle failures</th><th>Max queue</th></tr></thead><tbody>`;
    before.rows.forEach((b, i) => {
      const a = after.rows[i];
      html += `<tr><td>${b.id}</td>
        <td>${change(b.X, a.X, 2)}</td>
        <td>${change(b.hcmDelay, a.hcmDelay, 1, ' s')}</td>
        <td>${losBadge(b.hcmLos)} → ${losBadge(a.hcmLos)}</td>
        <td>${change(b.simDelay, a.simDelay, 1, ' s')}</td>
        <td>${change(b.failPct, a.failPct, 0, '%')}</td>
        <td>${change(b.maxQueue, a.maxQueue, 0, ' veh')}</td></tr>`;
    });
    html += `<tr class="total"><td>Intersection (C ${before.C} → ${after.C} s)</td><td></td>
      <td>${change(before.total.hcmDelay, after.total.hcmDelay, 1, ' s')}</td>
      <td>${losBadge(before.total.hcmLos)} → ${losBadge(after.total.hcmLos)}</td>
      <td>${change(before.total.simDelay, after.total.simDelay, 1, ' s')}</td><td></td><td></td></tr></tbody>`;
    el('compareTable').innerHTML = html;
  }

  function renderWebsterSteps(r) {
    const s = settings.satFlow;
    const l1 = settings.startupLost;
    const phases = settings.phases;
    const critIds = r.critical.map((a) => a.id);
    const steps = [];

    steps.push({
      title: 'Flow ratio of each approach',
      formula: 'y = v / s',
      body: r.approaches.map((a) => {
        const isCrit = critIds.includes(a.id);
        return `<span class="${isCrit ? 'crit' : ''}">${a.id}: ${fmt(a.volume)} / ${fmt(s)} = ${a.y.toFixed(3)}${isCrit ? ' ← critical' : ''}</span>`;
      }).join('<br>') + '<br>The critical approach of each phase is the one with the highest y; it needs the most green.',
    });

    steps.push({
      title: 'Sum of critical flow ratios',
      formula: 'Y = Σ y<sub>i</sub>',
      body: `Y = ${r.critical.map((a) => a.y.toFixed(3)).join(' + ')} = <b>${r.Y.toFixed(3)}</b><br>` +
            'The share of the cycle the critical movements need at saturation flow. Y must be below 1.',
    });

    steps.push({
      title: 'Lost time',
      formula: 't<sub>L,i</sub> = l<sub>1</sub> + (Y<sub>i</sub> + AR<sub>i</sub> − e), &nbsp; L = Σ t<sub>L,i</sub>',
      body: phases.map((p, i) => {
        const e = Traffic.yellowUsed(p, settings);
        return `Phase ${i + 1}: ${fmt(l1)} + (${fmt(p.yellow)} + ${fmt(p.allRed)} − ${fmt(e)}) = ${fmt(r.lostTimes[i])} s`;
      }).join('<br>') + `<br>L = ${r.lostTimes.map((x) => fmt(x)).join(' + ')} = <b>${fmt(r.L)} s</b>`,
    });

    steps.push({
      title: 'Optimum cycle length',
      formula: 'C<sub>o</sub> = (1.5 L + 5) / (1 − Y)',
      body: Number.isFinite(r.rawCycle)
        ? `C<sub>o</sub> = (1.5 × ${fmt(r.L)} + 5) / (1 − ${r.Y.toFixed(3)}) = ${r.rawCycle.toFixed(1)} s<br>` +
          `Rounded up to the next ${Webster.DEFAULT_OPTIONS.roundTo} s: <b>C = ${r.cycle} s</b>`
        : `Y ≥ 1, so the formula has no answer. Using <b>C = ${r.cycle} s</b>.`,
    });

    steps.push({
      title: 'Effective green to share',
      formula: 'C − L',
      body: `${r.cycle} − ${fmt(r.L)} = <b>${fmt(r.cycle - r.L)} s</b>`,
    });

    steps.push({
      title: 'Split by critical flow ratio',
      formula: 'g<sub>i</sub> = (y<sub>i</sub> / Y) · (C − L)',
      body: r.critical.map((a, i) =>
        `g<sub>${i + 1}</sub> = (${a.y.toFixed(3)} / ${r.Y.toFixed(3)}) × ${fmt(r.cycle - r.L)} = ${r.effectiveGreens[i].toFixed(1)} s`
      ).join('<br>'),
    });

    steps.push({
      title: 'Displayed green time',
      formula: 'G<sub>i</sub> = g<sub>i</sub> + l<sub>1</sub> − e',
      body: r.greens.map((g, i) => {
        const e = Traffic.yellowUsed(phases[i], settings);
        return `G<sub>${i + 1}</sub> = ${r.effectiveGreens[i].toFixed(1)} + ${fmt(l1)} − ${fmt(e)} = ${g.raw.toFixed(1)} → <b>${g.G} s</b>`;
      }).join('<br>') + '<br>This undoes g = G − l<sub>1</sub> + e from Stage 2, rounded to whole seconds.',
    });

    steps.push({
      cls: 'result',
      title: 'Result',
      formula: 'X<sub>c</sub> = Y · C / (C − L)',
      body: r.finalPhases.map((p, i) => `Phase ${i + 1} (${p.label}): G = ${p.green}, Y = ${fmt(p.yellow)}, AR = ${fmt(p.allRed)}`).join('<br>') +
            `<br>Cycle C = <b>${r.finalCycle} s</b>` +
            `<br>X<sub>c</sub> = ${r.Y.toFixed(3)} × ${r.finalCycle} / (${r.finalCycle} − ${fmt(r.L)}) = <b>${r.Xc.toFixed(2)}</b>` +
            '<br>Both critical approaches end up with about the same v/c.',
    });

    el('websterSteps').innerHTML = steps.map((st) => `
      <li class="${st.cls || ''}">
        <h4>${st.title}</h4>
        <p class="formula">${st.formula}</p>
        <p class="plugged">${st.body}</p>
      </li>`).join('');
    el('websterNotes').innerHTML = r.notes.map((n) => `<p class="notes">${n}</p>`).join('');
  }

  function factorial(n) {
    return n <= 1 ? 1 : n * factorial(n - 1);
  }

  // ---------- Live readouts ----------
  const intervalNames = { green: 'Green', yellow: 'Yellow', allRed: 'All-red' };
  function updateStatus(s) {
    el('stPhase').textContent = `Phase ${s.phaseIndex + 1} (${settings.phases[s.phaseIndex].label})`;
    el('stInterval').textContent = intervalNames[s.interval];
    el('stInterval').className = `pill ${s.interval}`;
    el('stRemaining').textContent = `${s.remaining.toFixed(1)} s`;
    el('stCycle').textContent = `${s.timeInCycle.toFixed(1)} / ${fmt(s.cycleLength)} s`;

    const cursor = document.getElementById('cursor');
    if (cursor) cursor.style.left = `${(s.timeInCycle / s.cycleLength) * 100}%`;

    for (const ap of state.sim.approaches) {
      const id = ap.approach.id;
      const queue = Traffic.queueLength(ap, state.sim.time);
      el('q' + id).textContent = queue;
      el('a' + id).textContent = ap.stats.served + queue; // arrived = served + still waiting
      el('d' + id).textContent = ap.stats.served;
    }
  }

  // ---------- The animation loop ----------
  // requestAnimationFrame calls `frame` right before the browser repaints,
  // usually 60 times per second. Each time, we advance the clock by however
  // much real time passed (dt), times the speed setting.
  let lastTimestamp = null;
  let lastPerfUpdate = -Infinity;
  function frame(timestamp) {
    if (lastTimestamp === null) lastTimestamp = timestamp;
    // Cap dt so switching browser tabs doesn't cause a huge jump.
    const dt = Math.min((timestamp - lastTimestamp) / 1000, 0.1);
    lastTimestamp = timestamp;

    const simDt = state.running ? dt * state.speed : 0;
    state.t += simDt;
    Traffic.advance(state.sim, state.t);
    Draw.updateVehicles(state.sim, simDt);

    const signalState = Signal.stateAt(state.t, settings.phases);
    Draw.render(ctx, scale, settings.phases, signalState, state.sim);
    updateStatus(signalState);

    // Rebuilding the performance cards 60 times a second is wasteful;
    // 4 times a second is plenty for reading the numbers.
    if (timestamp - lastPerfUpdate > 250) {
      renderPerformance();
      lastPerfUpdate = timestamp;
    }

    requestAnimationFrame(frame);
  }

  renderDiagram();
  renderFormulas();
  renderPerformance();
  requestAnimationFrame(frame);
})();
