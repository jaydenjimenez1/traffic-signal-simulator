/*
 * app.js — connects everything: reads your inputs, runs the clock,
 * moves the traffic model forward, and asks draw.js to paint each frame.
 */
(function () {
  // ---------- Settings you control (inputs on the page write into these) ----------
  const settings = {
    // NEMA phase times (Stage 8). Left-turn phases 1, 3, 5, 7 only run when
    // that left turn is protected; see signal.js for the ring-and-barrier layout.
    timing: {
      // green = fixed-time green, or the MAXIMUM green when actuated (Stage 9)
      // minGreen = minimum green, used only by actuated control
      1: { green: 8, minGreen: 5, yellow: 3, allRed: 1 },  2: { green: 30, minGreen: 10, yellow: 4, allRed: 2 },
      3: { green: 8, minGreen: 5, yellow: 3, allRed: 1 },  4: { green: 25, minGreen: 10, yellow: 4, allRed: 2 },
      5: { green: 8, minGreen: 5, yellow: 3, allRed: 1 },  6: { green: 30, minGreen: 10, yellow: 4, allRed: 2 },
      7: { green: 8, minGreen: 5, yellow: 3, allRed: 1 },  8: { green: 25, minGreen: 10, yellow: 4, allRed: 2 },
    },
    control: 'actuated', // 'fixed' or 'actuated' (Stage 9)
    rest: true,          // sensors: stay green until someone else is waiting (Stage 19)
    passageTime: 3,     // PT, s (actuated)
    // How each approach's left turn is controlled: 'permitted', 'protected'
    // or 'protperm' (protected + permitted); lag = arrow after the through green.
    leftTurns: {
      N: { mode: 'protperm', lag: false },
      S: { mode: 'protperm', lag: false },
      E: { mode: 'permitted', lag: false },
      W: { mode: 'permitted', lag: false },
    },
    // Lanes per approach and volumes per movement, veh/h (Stage 7)
    demand: {
      N: { lanes: 3, L: 100, T: 450, R: 80 },
      S: { lanes: 3, L: 80, T: 420, R: 70 },
      E: { lanes: 2, L: 60, T: 250, R: 50 },
      W: { lanes: 1, L: 40, T: 280, R: 50 },
    },
    // Pedestrians (Stage 10): WALK time, walking speed for timing, ped/h per crosswalk
    peds: { walk: 7, speed: 3.5, volume: { N: 60, E: 40, S: 60, W: 40 } },
    // Speed limits (mph) and grade (%) for the ITE yellow and all-red (Stage 10)
    ite: { speedNS: 35, speedEW: 30, grade: 0 },
    satFlow: 1900,      // base saturation flow s0, veh/h/lane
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

  // ---------- Plain names (Stage 14) ----------
  // Engineers call a movement "φ1 NB left" and a lane group "W LTR". The page
  // shows plain names instead; the code names stay inside <span class="sym">,
  // which only shows when "Show the math" is on.
  const SIDE = { N: 'North', E: 'East', S: 'South', W: 'West' };
  const GROUP_WORDS = { L: 'left-turn lane', TR: 'straight and right lanes', LTR: 'only lane' };
  const GROUP_SHORT = { L: 'Left turn', TR: 'Straight + right', LTR: 'All (one lane)' };
  // 1 → "South side · left turn"
  function plainPhase(p) {
    const ph = Signal.PHASES[p];
    return `${SIDE[ph.approach]} side · ${ph.move === 'L' ? 'left turn' : 'straight'}`;
  }
  function phaseName(p) {
    return `${plainPhase(p)}<span class="sym"> (φ${p})</span>`;
  }
  // "W LTR" → "West side only lane"
  function plainGroup(code) {
    const [a, g] = code.split(' ');
    return `${SIDE[a] || a} side ${GROUP_WORDS[g] || g}`;
  }
  function groupHtml(code) {
    return code === '–' ? code : `${plainGroup(code)}<span class="sym"> (${code})</span>`;
  }
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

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
    canvas3d.width = canvas.width;
    canvas3d.height = canvas.height;
  }
  const canvas3d = el('scene3d');
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  // ---------- 3D view or flat view ----------
  // In 3D, draw3d.js paints the scene on the canvas behind, and the usual
  // canvas in front only shows the labels. scene3d.js handles the switch and
  // the dragging; the choice is remembered.
  const view3d = Scene3D.addControls({
    wrap: el('simView'), front: canvas, back: canvas3d, camera: Draw3D.camera,
    init: () => Draw3D.init(canvas3d),
    onChange: (on) => canvas.setAttribute('aria-label', `${on ? '3D' : 'Top-down'} view of a four-way intersection with a signal on each approach`),
  });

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
    if (input.dataset.local !== undefined) return; // a page option, not a model setting

    // Put the value where it belongs, based on the input's data-* attributes.
    if (input.dataset.phase !== undefined) {
      settings.timing[Number(input.dataset.phase)][input.dataset.field] = value;
      if (input.dataset.field === 'green') keepMyTiming();
    } else if (input.dataset.approach !== undefined) {
      baseDemand[input.dataset.approach][input.dataset.move] = value / trafficLevel; // keep the slider in step
      applyDemand();
      day.plan = null; // the clock's plans depend on the traffic: work them out again
    } else if (input.dataset.setting !== undefined) {
      settings[input.dataset.setting] = value;
    } else if (input.dataset.pedsetting !== undefined) {
      settings.peds[input.dataset.pedsetting] = value;
    } else if (input.dataset.pedvolume !== undefined) {
      settings.peds.volume[input.dataset.pedvolume] = value;
      Peds.volumeChanged(state.sim, input.dataset.pedvolume);
    } else if (input.dataset.ite !== undefined) {
      settings.ite[input.dataset.ite] = value;
    }
    settingsChanged();
    markSuggestionStale();
  }

  // Everything that must refresh when the settings change.
  function settingsChanged() {
    Traffic.resetStats(state.sim); // stats should describe the new settings only
    analyze();
    renderLayoutLabels();
    renderLeftControls();
    renderDiagram();
    renderFormulas();
    renderPerformance();
    renderPedTables();
    renderLevelNote();
    throughputChanged();
  }

  function inputName(input) {
    if (input.dataset.field) {
      const names = { green: Traffic.isActuated(settings) ? 'Maximum green' : 'Green', minGreen: 'Minimum green', yellow: 'Yellow', allRed: 'All-red' };
      return `${names[input.dataset.field]} time`;
    }
    if (input.dataset.approach) return `${input.dataset.approach} ${Lanes.MOVE_NAMES[input.dataset.move].toLowerCase()} volume`;
    if (input.dataset.pedvolume) return `${input.dataset.pedvolume} crosswalk volume`;
    if (input.dataset.pedsetting) return { walk: 'Walk time', speed: 'Walking speed' }[input.dataset.pedsetting];
    if (input.dataset.ite) return { speedNS: 'N–S speed limit', speedEW: 'E–W speed limit', grade: 'Grade' }[input.dataset.ite];
    const names = { satFlow: 'Base saturation flow', startupLost: 'Start-up lost time', yellowUsed: 'Yellow used', passageTime: 'Passage time' };
    return names[input.dataset.setting];
  }

  document.querySelectorAll('main input[type="number"]')
    .forEach((input) => input.addEventListener('input', onNumberInput));

  // ---------- Lane counts ----------
  // Changing the lanes changes the road itself, so the simulation restarts.
  document.querySelectorAll('select[data-lanes]').forEach((select) => {
    select.addEventListener('change', () => {
      settings.demand[select.dataset.lanes].lanes = Number(select.value);
      baseDemand[select.dataset.lanes].lanes = Number(select.value);
      day.plan = null;
      restartSimulation();
      settingsChanged();
      markSuggestionStale();
    });
  });

  // ---------- Left-turn treatment (Stage 8) ----------
  document.querySelectorAll('select[data-leftmode]').forEach((select) => {
    select.addEventListener('change', () => {
      settings.leftTurns[select.dataset.leftmode].mode = select.value;
      settingsChanged();
      markSuggestionStale();
    });
  });
  document.querySelectorAll('select[data-leftlag]').forEach((select) => {
    select.addEventListener('change', () => {
      settings.leftTurns[select.dataset.leftlag].lag = select.value === 'lag';
      settingsChanged();
      markSuggestionStale();
    });
  });

  // Keep the left-turn selects and the phase table in step with the settings:
  // a 1-lane approach can only have a permitted left, and phases that don't
  // run are dimmed.
  function renderLeftControls() {
    const plan = analysis.plan;
    const notes = [];
    for (const a of Signal.APPROACHES) {
      const modeSel = document.querySelector(`select[data-leftmode="${a.id}"]`);
      const lagSel = document.querySelector(`select[data-leftlag="${a.id}"]`);
      const oneLane = settings.demand[a.id].lanes < 2;
      const mode = Signal.leftMode(settings, a.id);
      modeSel.disabled = oneLane;
      modeSel.value = mode;
      lagSel.disabled = mode === 'permitted';
      lagSel.value = settings.leftTurns[a.id].lag ? 'lag' : 'lead';
      if (oneLane && settings.leftTurns[a.id].mode !== 'permitted') notes.push(`The ${SIDE[a.id].toLowerCase()} side has only one lane, so its left turns wait for a gap.`);
      const L = analysis.approaches.find((x) => x.id === a.id).left;
      if (mode !== 'protected' && !L.sneakOK) notes.push(`${SIDE[a.id]} side: the oncoming traffic keeps its green longer here, so left-turners can't finish on the yellow (that would be a dangerous “yellow trap”).`);
    }
    el('leftNote').textContent = notes.join(' ');
    for (const tr of document.querySelectorAll('tr[data-row-phase]')) {
      tr.classList.toggle('off', !plan.order.includes(Number(tr.dataset.rowPhase)));
    }
  }

  // ---------- Fixed-time or actuated (Stage 9) ----------
  // Switching the kind of control restarts the simulation.
  el('controlMode').addEventListener('change', () => {
    settings.control = el('controlMode').value;
    document.body.classList.toggle('actuated', Traffic.isActuated(settings));
    el('suggestBtn').disabled = Traffic.isActuated(settings); // Webster is for fixed-time
    day.plan = null;
    updateDayPlan(true); // the simulation restarts anyway, so switch at once
    restartSimulation();
    settingsChanged();
    markSuggestionStale();
  });
  el('compareControlBtn').addEventListener('click', () => {
    // With the clock's plans on, the timer gets its own best plan for this time of
    // day, not the sensor light's longest greens.
    const timer = JSON.parse(JSON.stringify(settings.timing));
    if (day.on && day.plans) {
      const greens = Daytime.planGreens({ ...settings, control: 'fixed' }, typedDemand(), Daytime.periodAt(day.hour));
      for (const p of Object.keys(greens)) timer[p].green = greens[p];
    }
    const fixed = evaluatePlan(timer, 'fixed');
    const act = evaluatePlan(settings.timing, 'actuated');
    renderComparison(fixed, act, 'controlCompare', 'fixed → actuated');
  });

  function restartSimulation() {
    state.t = 0;
    state.sim = Traffic.createSimulation(settings);
    Draw.clearVehicles();
  }

  function renderLayoutLabels() {
    for (const a of Signal.APPROACHES) el('layout' + a.id).textContent = Lanes.layoutLabel(settings.demand[a.id].lanes);
  }

  // ---------- Playback buttons ----------
  playPauseBtn.addEventListener('click', () => {
    state.running = !state.running;
    playPauseBtn.textContent = state.running ? 'Pause' : 'Play';
  });
  resetBtn.addEventListener('click', () => {
    restartSimulation();
    renderPerformance();
  });
  speedSelect.addEventListener('change', () => { state.speed = Number(speedSelect.value); });

  // ---------- Timing diagram (built from plain <div>s) ----------
  // Top: the ring-and-barrier diagram, one bar per ring, with a block per
  // phase. Below: what drivers on each approach see over one cycle, found by
  // asking Signal.indications at every moment something changes.
  function renderDiagram() {
    const plan = analysis.plan;
    const C = plan.C;
    const pct = (x) => (x / C) * 100;

    let html = '<div class="ring-diagram math-only">';
    for (const ring of [1, 2]) {
      html += `<div class="row"><div class="row-label">Ring ${ring}</div><div class="bar">`;
      for (const b of plan.barriers) {
        for (const p of b.rings[ring - 1]) {
          const ph = plan.phases[p];
          const S = ph.green + ph.yellow + ph.allRed;
          html += `<div class="ring-block ${ph.move}" data-ring-phase="${p}" style="width:${pct(S)}%" title="φ${p} ${ph.label}: ${fmt(S)} s">` +
                  `<b>φ${p}</b>${pct(S) > 9 ? `<span>${ph.label}</span>` : ''}</div>`;
        }
      }
      if (ring === 2) html += `<div class="barrier-line" style="left:${pct(plan.barriers[1].start)}%"></div>`;
      html += '</div></div>';
    }
    html += '</div>';

    // Moments where any indication can change
    const cuts = new Set([0, C]);
    for (const p of plan.order) {
      const ph = plan.phases[p];
      [ph.start, ph.start + ph.green, ph.start + ph.green + ph.yellow, ph.start + ph.green + ph.yellow + ph.allRed].forEach((x) => cuts.add(x));
    }
    const times = [...cuts].sort((x, y) => x - y);
    const strip = (look) => {
      const segs = [];
      for (let k = 0; k < times.length - 1; k++) {
        const len = times[k + 1] - times[k];
        if (len <= 1e-9) continue;
        const color = look((times[k] + times[k + 1]) / 2);
        const last = segs[segs.length - 1];
        if (last && last.color === color) last.seconds += len;
        else segs.push({ color, seconds: len });
      }
      return segs.map((seg) => `<div class="seg ${seg.color}" style="width:${pct(seg.seconds)}%">${pct(seg.seconds) > 7 ? fmt(seg.seconds) : ''}</div>`).join('');
    };
    for (const a of Signal.APPROACHES) {
      const mv = plan.movements[a.id];
      html += `<div class="row"><div class="row-label small">${SIDE[a.id]}<span>straight${mv.leftMode === 'permitted' ? ' + left' : ''}</span></div><div class="bar">` +
              strip((t) => Signal.indications(plan, a.id, t).ball) + '</div></div>';
      if (mv.leftMode !== 'permitted') {
        html += `<div class="row"><div class="row-label small">${SIDE[a.id]}<span>left arrow</span></div><div class="bar">` +
                strip((t) => { const x = Signal.indications(plan, a.id, t).arrow; return x === 'flash' ? 'flash' : x; }) + '</div></div>';
      }
    }
    html += `<div class="axis"><span>0 s</span><span>${fmt(C)} s<span class="sym"> = C</span></span></div>`;
    html += '<div class="cursor-track"><div class="cursor" id="cursor"></div></div>';
    diagram.innerHTML = html;
  }

  // ---------- Traffic level slider (Stage 10b) ----------
  // The volumes you typed are the 100% level. The slider multiplies all of them.
  let trafficLevel = 1;
  const baseDemand = JSON.parse(JSON.stringify(settings.demand));
  const levelSlider = el('trafficLevel');
  levelSlider.addEventListener('input', () => {
    trafficLevel = Number(levelSlider.value) / 100;
    el('trafficLevelOut').textContent = `${levelSlider.value}%`;
    const typed = typedDemand();
    for (const id of Object.keys(typed)) {
      for (const m of ['L', 'T', 'R']) {
        const input = document.querySelector(`input[data-approach="${id}"][data-move="${m}"]`);
        input.value = typed[id][m];
        input.classList.remove('invalid');
      }
    }
    applyDemand();
    day.plan = null;
    settingsChanged();
    markSuggestionStale();
  });

  // The volumes in the table: what you typed × the slider.
  function typedDemand() {
    const out = {};
    for (const id of Object.keys(baseDemand)) {
      out[id] = { lanes: baseDemand[id].lanes };
      for (const m of ['L', 'T', 'R']) out[id][m] = Math.round(baseDemand[id][m] * trafficLevel);
    }
    return out;
  }

  // Put the right volumes on the road: the table's, or with the day clock on,
  // the share of them that belongs to this time of day.
  function applyDemand() {
    const typed = typedDemand();
    const now = day.on ? Daytime.demandAt(typed, day.hour) : typed;
    for (const id of Object.keys(now)) {
      for (const m of ['L', 'T', 'R']) {
        if (settings.demand[id][m] === now[id][m]) continue;
        settings.demand[id][m] = now[id][m];
        Traffic.volumeChanged(state.sim, id, m);
      }
    }
  }

  // ---------- Time of day (Stage 19) ----------
  // The day clock runs faster than the cars, or a day would take 24 hours.
  // `rate` = seconds of the day per second of traffic.
  const day = {
    on: true, hour: 7.5, rate: 60,
    plans: true,      // the clock picks the light's timing
    plan: null,       // the plan running now: a period from Daytime.PERIODS
    waiting: null,    // a plan waiting for a safe moment to take over (plain timer)
    mine: null,       // your own greens, to go back to
    step: -1,         // which quarter hour the volumes belong to
  };

  // Run by the animation loop with the traffic seconds that just passed.
  function runDay(simDt) {
    if (!day.on) return;
    day.hour = (day.hour + (simDt * day.rate) / 3600) % 24;
    if (Math.floor(day.hour * 4) !== day.step) dayMoved();
    else if (day.waiting) updateDayPlan(false);
  }

  // A new quarter hour, or you moved the slider: new volumes, maybe a new plan.
  function dayMoved() {
    day.step = Math.floor(day.hour * 4);
    applyDemand();
    if (updateDayPlan(false)) return; // that refreshed everything
    analyze();
    renderFormulas();
    renderLevelNote();
    renderPedTables();
    markSuggestionStale();
  }

  /*
   * Start the plan for this time of day, if it isn't running yet. Sensors only
   * read their limits when a green starts or ends, so they can change any time.
   * A plain timer could jump from green to red, so it waits until the old and
   * the new plan show exactly the same lights. Returns true if it switched.
   */
  function updateDayPlan(now) {
    if (!day.on || !day.plans) return false;
    const period = Daytime.periodAt(day.hour);
    if (day.plan === period) { day.waiting = null; return false; }
    if (!day.mine) day.mine = greensOf(settings.timing);
    if (!day.waiting || day.waiting.period !== period || day.plan === null) {
      day.waiting = { period, greens: Daytime.planGreens(settings, typedDemand(), period) };
    }
    if (!now && day.plan && !Traffic.isActuated(settings) && !sameLights(day.waiting.greens)) return false;
    const greens = day.waiting.greens;
    day.plan = period;
    day.waiting = null;
    setGreens(greens);
    return true;
  }

  // Would the light look just the same right now under these greens?
  function sameLights(greens) {
    const timing = JSON.parse(JSON.stringify(settings.timing));
    for (const p of Object.keys(greens)) timing[p].green = greens[p];
    const s2 = { ...settings, timing };
    const other = { ...state.sim, settings: s2, plan: Signal.buildPlan(s2) };
    const a = Traffic.signalView(state.sim, state.t), b = Traffic.signalView(other, state.t);
    const look = (v) => JSON.stringify([v.indications, v.peds, v.rings.map((r) => [r.phase, r.interval])]);
    return look(a) === look(b) && b.rings.every((r) => r.interval === 'green' && r.remaining > 5);
  }

  // You set a green yourself: the clock stops changing the timing.
  function keepMyTiming() {
    day.plans = false;
    day.plan = day.waiting = day.mine = null;
    el('dayPlans').checked = false;
    renderDay();
  }
  function backToMyTiming() {
    const mine = day.mine;
    day.plan = day.waiting = day.mine = null;
    if (mine) setGreens(mine);
  }

  el('dayOn').addEventListener('change', () => {
    day.on = el('dayOn').checked;
    el('dayBody').hidden = el('dayDemandNote').hidden = !day.on;
    if (!day.on) backToMyTiming();
    applyDemand();
    updateDayPlan(false);
    settingsChanged();
    renderDay();
  });
  el('dayPlans').addEventListener('change', () => {
    day.plans = el('dayPlans').checked;
    if (day.plans) updateDayPlan(false); else backToMyTiming();
    renderDay();
  });
  el('dayRate').addEventListener('change', () => { day.rate = Number(el('dayRate').value); });
  function goToHour(hour) {
    day.hour = hour;
    dayMoved();
    Traffic.resetStats(state.sim); // the old numbers belong to another time of day
    renderPerformance();
    renderDay();
  }
  el('dayHour').addEventListener('input', () => goToHour(Number(el('dayHour').value)));
  for (const b of document.querySelectorAll('[data-hour]')) b.addEventListener('click', () => goToHour(Number(b.dataset.hour)));

  // The clock, the chart of the whole day, and which plan is running
  const perHour = (n) => Math.round(n).toLocaleString('en-US');
  function renderDay() {
    if (!day.on) return;
    const period = Daytime.periodAt(day.hour);
    el('dayClock').textContent = Daytime.clock(day.hour);
    el('dayNow').textContent = `${period.name} · ${perHour(Daytime.total(settings.demand))} cars an hour`;
    if (document.activeElement !== el('dayHour') || day.rate) el('dayHour').value = day.hour;
    el('dayHour').setAttribute('aria-valuetext', Daytime.clock(day.hour));
    renderDayChart();

    const act = Traffic.isActuated(settings);
    let note;
    if (!day.plans) note = 'The light keeps the timing you set below, all day long.';
    else {
      const p = day.plan || period;
      note = `Running the <b>${p.name}</b> plan (${Daytime.clock(p.from)} to ${Daytime.clock(p.to)}): ${act ? 'at most ' : ''}${settings.timing[2].green} s of green for the north–south street and ${act ? 'at most ' : ''}${settings.timing[4].green} s for the east–west street.`;
      if (day.waiting) note += ` The <b>${day.waiting.period.name}</b> plan takes over as soon as it can without cutting a green short.`;
    }
    if (el('dayPlanNote').innerHTML !== note) el('dayPlanNote').innerHTML = note;
  }

  const DAY_W = 480, DAY_H = 92, DAY_TOP = 8, DAY_BASE = 72;
  let dayTotals = [], dayKey = '';
  function renderDayChart() {
    const typed = typedDemand();
    const key = JSON.stringify(typed);
    if (key !== dayKey) { // the curve only changes when the volumes do
      dayKey = key;
      dayTotals = [];
      for (let q = 0; q <= 96; q++) dayTotals.push(Daytime.total(Daytime.demandAt(typed, q / 4)));
      const top = Math.max(1, ...dayTotals);
      const pts = dayTotals.map((v, q) => `${(q / 96) * DAY_W},${(DAY_BASE - (v / top) * (DAY_BASE - DAY_TOP)).toFixed(1)}`);
      el('dayChart').innerHTML = `<svg viewBox="0 0 ${DAY_W} ${DAY_H}" role="img" aria-label="Cars per hour through the day: quiet at night, with a morning and an evening rush hour">
        ${Daytime.PERIODS.flatMap((p) => [p.from]).map((h) => `<line x1="${h * 20}" x2="${h * 20}" y1="${DAY_TOP}" y2="${DAY_BASE}" class="plan-line"/>`).join('')}
        <polygon points="0,${DAY_BASE} ${pts.join(' ')} ${DAY_W},${DAY_BASE}" class="area"/><polyline points="${pts.join(' ')}" class="line"/>
        <line x1="0" x2="${DAY_W}" y1="${DAY_BASE}" y2="${DAY_BASE}" class="base"/>
        ${[[0, '12 AM', 'start'], [6, '6 AM', 'middle'], [12, 'Noon', 'middle'], [18, '6 PM', 'middle'], [24, '12 AM', 'end']].map(([h, text, a]) => `<text x="${h * 20}" y="88" text-anchor="${a}">${text}</text>`).join('')}
        <line id="dayCursor" y1="2" y2="${DAY_BASE}" class="now"/><circle id="dayDot" r="5" class="dot"/></svg><div class="tp-tip" id="dayTip" hidden></div>`;
    }
    const x = day.hour * 20, top = Math.max(1, ...dayTotals);
    const v = Daytime.total(Daytime.demandAt(typed, day.hour));
    el('dayCursor').setAttribute('x1', x);
    el('dayCursor').setAttribute('x2', x);
    el('dayDot').setAttribute('cx', x);
    el('dayDot').setAttribute('cy', DAY_BASE - (v / top) * (DAY_BASE - DAY_TOP));
  }
  const chartHour = (event) => {
    const box = el('dayChart').getBoundingClientRect();
    return Math.min(23.75, Math.max(0, Math.round(((event.clientX - box.left) / box.width) * 96) / 4));
  };
  el('dayChart').addEventListener('click', (event) => goToHour(chartHour(event)));
  el('dayChart').addEventListener('pointermove', (event) => {
    const h = chartHour(event), tip = el('dayTip');
    tip.hidden = false;
    tip.innerHTML = `${Daytime.clock(h)} · <b>${perHour(dayTotals[h * 4])}</b> cars an hour`;
    const w = el('dayChart').clientWidth;
    tip.style.left = `${Math.min(w - tip.offsetWidth, Math.max(0, (h / 24) * w - tip.offsetWidth / 2))}px`;
  });
  el('dayChart').addEventListener('pointerleave', () => { el('dayTip').hidden = true; });

  el('restOn').addEventListener('change', () => {
    settings.rest = el('restOn').checked;
    restartSimulation();
    settingsChanged();
  });

  // One plain sentence under the picture: what the light is waiting for.
  function renderNowLine(view) {
    const streets = { 1: 'north–south', 2: 'east–west' };
    const mine = streets[view.barrier], other = streets[3 - view.barrier];
    const greens = view.rings.filter((r) => r.interval === 'green');
    const queue = (id) => Traffic.queueLength(state.sim.approaches.find((a) => a.approach.id === id), state.t);
    const next = ['N', 'E', 'S', 'W'].filter((id) => view.indications[id].ball === 'red' && view.toGreen[id] && queue(id) > 0)
      .sort((a, b) => view.toGreen[a] - view.toGreen[b])[0];
    let text;
    if (!greens.length) text = `The light is changing. ${next ? `The ${SIDE[next].toLowerCase()} side goes next.` : ''}`;
    else if (!view.actuated) {
      text = next ? `Plain timer: the ${SIDE[next].toLowerCase()} side has to wait ${Math.ceil(view.toGreen[next])} s, even if nobody is on the ${mine} street.`
        : `Plain timer: the ${mine} street has the green, whether or not anyone is there.`;
    } else if (view.rest && !(view.callAt <= state.t)) text = `Nobody else is waiting, so the ${mine} street stays green.`;
    else {
      const gap = Math.max(...greens.filter((r) => !r.ready).map((r) => Math.max(r.gapLeft, r.minLeft)), 0);
      text = next ? `The sensor sees a car on the ${SIDE[next].toLowerCase()} side. It gets green in under ${Math.ceil(view.toGreen[next])} s, sooner if the ${mine} street goes quiet${gap > 0 ? ` (${Math.ceil(gap)} s to go)` : ''}.`
        : view.rest && ['N', 'E', 'S', 'W'].some((id) => view.peds[id] === 'dw' && Peds.hasCall(state.sim, id, state.t)) ? `Someone pushed the walk button. They can cross once the ${mine} street stops.`
        : `The light goes back to the ${other} street as soon as the ${mine} street goes quiet.`;
    }
    if (el('nowLine').textContent !== text) el('nowLine').textContent = text;
  }

  function renderLevelNote() {
    if (Traffic.isActuated(settings)) {
      el('levelNote').textContent = 'Turns all the traffic below up or down at once (100% = the numbers as you typed them).';
      return;
    }
    const ev = Throughput.evaluate(settings, settings.timing);
    const pct = Math.round(100 * trafficLevel * ev.m);
    el('levelNote').innerHTML = `Turns all the traffic below up or down at once (100% = the numbers as you typed them). ` +
      `Your timing can keep up until about <b>${pct}%</b>. Past that, more cars reach the ${ev.worst === '–' ? 'light' : plainGroup(ev.worst)} than its green can let through` +
      `<span class="math-only"> (${ev.worst} reaches v/c = 1)</span>.`;
  }

  // ---------- Most cars per hour (Stage 10b) ----------
  let throughputResult = null;

  el('throughputBtn').addEventListener('click', () => { runThroughput(); });

  // Re-run when an input changes, if the results are showing (it's quick).
  function throughputChanged() {
    el('tpMeasure').innerHTML = '';
    el('tpStatus').textContent = '';
    if (throughputResult && !Traffic.isActuated(settings)) runThroughput();
  }

  function runThroughput() {
    const maxC = Number(el('maxCycle').value) || 150;
    const o = Throughput.optimize(settings, maxC);
    if (!o) return;
    const mine = Throughput.evaluate(settings, settings.timing);
    const wb = Webster.suggest(settings, { maxCycle: maxC });
    const webster = Throughput.evaluate(settings, wb.finalTiming);
    throughputResult = {
      o, maxC,
      options: [
        { key: 'mine', name: 'Your timing', timing: settings.timing, ev: mine },
        { key: 'webster', name: 'Least waiting', timing: wb.finalTiming, ev: webster },
        o.enough ? { key: 'enough', name: 'Shortest round that keeps up', timing: o.enough.timing, ev: o.enough } : null,
        { key: 'best', name: 'Most cars per hour', timing: o.best.timing, ev: o.best },
      ].filter(Boolean),
    };
    el('throughputOutput').hidden = false; // show first, so the charts can measure their width
    renderThroughput();
  }

  function renderThroughput() {
    const { o, options, maxC } = throughputResult;
    const pctOf = (m) => `${Math.round(100 * trafficLevel * m)}%`;
    let html = `<thead><tr><th>Timing</th><th>One round</th><th>Lanes that fill up first</th><th class="math-only">v/c max</th><th>Most cars/h</th>
      <th>Traffic level it can handle</th><th>Wait now<span class="math-only"> · HCM</span></th><th>Grade</th><th></th></tr></thead><tbody>`;
    options.forEach((x, i) => {
      const e = x.ev;
      html += `<tr><td>${x.name}</td><td>${fmt(e.C)} s</td><td>${groupHtml(e.worst)}</td><td class="math-only">${e.Xmax.toFixed(2)}</td>
        <td><b>${Math.round(e.throughput)}</b> cars/h</td><td>${pctOf(e.m)}</td>
        <td>${Number.isFinite(e.delay) ? e.delay.toFixed(1) + ' s' : '–'}</td><td>${losBadge(e.los)}</td>
        <td>${x.key === 'mine' ? '' : `<button class="btn small" type="button" data-tp-apply="${i}">Use this</button>`}</td></tr>`;
    });
    el('tpTable').innerHTML = html + '</tbody>';
    const best = o.best;
    const wd = options[1].ev.delay;
    const tradeoff = best.delay > wd + 0.05
      ? `The catch: with today’s traffic, drivers wait about ${best.delay.toFixed(1)} s on average, against ${wd.toFixed(1)} s with the least-delay timing, because each red is longer.`
      : `Here it also gives a shorter wait than the least-delay timing (${best.delay.toFixed(1)} vs ${wd.toFixed(1)} s), because that formula assumes every lane keeps up, and at this traffic level some don’t.`;
    el('tpNote').innerHTML = `Right now <b>${Math.round(o.V)} cars/h</b> arrive in total. With one round of the light lasting up to ${fmt(maxC)} s, the most cars get through
      with a <b>${fmt(best.C)} s</b> round<span class="math-only"> (C = ${fmt(best.C)} s)</span>: ${Math.round(best.throughput)} cars/h, enough until the traffic level reaches about ${pctOf(best.m)}. ${tradeoff}` +
      (o.enough ? '' : ` <b>No timing up to ${fmt(maxC)} s keeps every lane from filling up</b> at this traffic level<span class="math-only"> (v/c ≤ ${o.targetX.toFixed(2)})</span>.`) +
      (o.Y >= 1 ? ' <b>This is more traffic than any timing can handle.</b><span class="math-only"> (Y ≥ 1)</span>' : '');
    let all = `<thead><tr><th>Cycle</th><th>Busiest</th><th>v/c max</th><th>Most cars/h</th><th>Formula m · V</th><th>Delay · HCM</th></tr></thead><tbody>`;
    for (const r of o.rows) {
      all += `<tr><td>${fmt(r.C)} s</td><td>${r.worst}</td><td>${r.Xmax.toFixed(3)}</td><td>${Math.round(r.throughput)}</td>
        <td>${Math.round(r.formulaM * r.V)}</td><td>${Number.isFinite(r.delay) ? r.delay.toFixed(1) + ' s' : '–'}</td></tr>`;
    }
    el('tpAll').innerHTML = all + '</tbody>';
    renderThroughputCharts();
    renderThroughputFormulas();
  }

  el('tpTable').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-tp-apply]');
    if (!btn || !throughputResult) return;
    const x = throughputResult.options[Number(btn.dataset.tpApply)];
    const name = x.name;
    keepMyTiming();
    setGreens(greensOf(x.timing)); // runs settingsChanged → re-runs this card
    markSuggestionStale();
    el('tpStatus').textContent = `Applied “${name}”. The live simulation is now running it, and its stats have restarted.`;
  });

  el('tpMeasureBtn').addEventListener('click', () => {
    if (!throughputResult) return;
    el('tpStatus').textContent = 'Running…';
    setTimeout(() => {
      let html = `<thead><tr><th>Timing</th><th>One round</th><th>Cars arriving</th><th>Cars that crossed</th><th>Still waiting at the end</th>
        <th>Lanes left waiting after most greens</th></tr></thead><tbody>`;
      for (const x of throughputResult.options) {
        const m = Throughput.measure(settings, x.timing, 1);
        html += `<tr><td>${x.name}</td><td>${fmt(m.C)} s</td><td>${Math.round(m.demandVph)} cars/h</td><td><b>${m.served}</b> cars/h</td>
          <td>${m.waiting} cars</td><td>${m.failing.length ? `<span class="worse">${m.failing.map(groupHtml).join(', ')}</span>` : '<span class="better">none</span>'}</td></tr>`;
      }
      el('tpMeasure').innerHTML = html + '</tbody>';
      el('tpStatus').textContent = 'A timing that keeps up lets through about as many cars as arrive and leaves a short line. One that can’t leaves a line that keeps growing.';
    }, 30);
  });

  /*
   * Two small charts over the same cycle-length axis: the most cars per hour
   * (top) and the HCM delay at today's traffic (bottom). One y-axis each.
   * Hover or touch to read the values at any cycle.
   */
  // Dot colors for the marked timings (blue, orange, aqua: a color-blind-safe order; gray for yours)
  const TP_COLORS = { best: '#4a96ec', webster: '#e0692f', enough: '#1fa77a', mine: '#a9bdc8' };

  function renderThroughputCharts() {
    const { o, options } = throughputResult;
    const rows = o.rows.filter((r) => Number.isFinite(r.throughput) && Number.isFinite(r.delay));
    if (rows.length < 2) { el('tpCharts').innerHTML = ''; return; }
    // Draw at the chart's real width so the text stays readable on a phone.
    const W = Math.round(Math.max(300, Math.min(720, el('tpCharts').clientWidth || 640)));
    const H = W < 480 ? 170 : 150, padL = 46, padR = 12, padT = 18, padB = 24;
    const xs = rows.map((r) => r.C);
    const xMin = Math.min(...xs), xMax = Math.max(...xs);
    const X = (c) => padL + ((c - xMin) / (xMax - xMin)) * (W - padL - padR);
    const marks = options.filter((x) => x.key !== 'mine' || (x.ev.C >= xMin && x.ev.C <= xMax));
    const nice = (lo, hi) => {
      const span = hi - lo || 1, step = Math.pow(10, Math.floor(Math.log10(span / 4)));
      const s = [1, 2, 5, 10].map((k) => k * step).find((k) => span / k <= 5);
      return { lo: Math.floor(lo / s) * s, hi: Math.ceil(hi / s) * s, step: s };
    };
    const panel = (title, key, unit, digits) => {
      // The axis covers the line and every marked timing, so no dot is cut off.
      const vals = rows.map((r) => r[key]).concat(marks.map((x) => (key === 'throughput' ? x.ev.throughput : x.ev.delay)).filter(Number.isFinite));
      const ax = nice(Math.min(...vals), Math.max(...vals));
      const Y = (v) => padT + (1 - (v - ax.lo) / (ax.hi - ax.lo)) * (H - padT - padB);
      let g = '';
      for (let v = ax.lo; v <= ax.hi + 1e-9; v += ax.step) {
        g += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}"/>` +
             `<text class="axis-text" x="${padL - 6}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`;
      }
      const xStep = (xMax - xMin) > 100 ? 20 : 10;
      for (let c = Math.ceil(xMin / xStep) * xStep; c <= xMax; c += xStep) {
        g += `<text class="axis-text" x="${X(c)}" y="${H - 6}" text-anchor="middle">${c}</text>`;
      }
      const path = rows.map((r, i) => `${i ? 'L' : 'M'}${X(r.C).toFixed(1)},${Y(r[key]).toFixed(1)}`).join('');
      let m = '';
      for (const x of marks) {
        const v = key === 'throughput' ? x.ev.throughput : x.ev.delay;
        if (!Number.isFinite(v)) continue;
        m += `<circle class="marker" cx="${X(x.ev.C)}" cy="${Y(v)}" r="5" fill="${TP_COLORS[x.key]}"/>`;
      }
      return `<div class="tp-chart" data-key="${key}"><h4>${title}</h4>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title} against cycle length">${g}
          <path class="line" d="${path}"/>${m}
          <line class="crosshair" x1="0" x2="0" y1="${padT}" y2="${H - padB}" visibility="hidden"/>
          <rect x="${padL}" y="${padT}" width="${W - padL - padR}" height="${H - padT - padB}" fill="transparent"/>
        </svg></div>`;
    };
    const legend = '<div class="tp-legend">' + marks.map((x) =>
      `<span><i style="background:${TP_COLORS[x.key]}"></i>${x.name} (${fmt(x.ev.C)} s)</span>`).join('') + '</div>';
    el('tpCharts').innerHTML = legend +
      panel('Most cars per hour', 'throughput') +
      panel('Average wait per car with today’s traffic (s)', 'delay') +
      '<div class="axis-text" style="text-align:center;font-size:0.8rem;color:var(--muted)">One full round of the light (s)</div>' +
      '<div class="tp-tip" hidden></div>';
    const tip = el('tpCharts').querySelector('.tp-tip');
    for (const chart of el('tpCharts').querySelectorAll('.tp-chart')) {
      const svg = chart.querySelector('svg');
      const move = (event) => {
        const box = svg.getBoundingClientRect();
        const vx = ((event.clientX - box.left) / box.width) * W;
        let r = rows[0];
        for (const q of rows) if (Math.abs(X(q.C) - vx) < Math.abs(X(r.C) - vx)) r = q;
        for (const line of el('tpCharts').querySelectorAll('.crosshair')) {
          line.setAttribute('x1', X(r.C)); line.setAttribute('x2', X(r.C)); line.setAttribute('visibility', 'visible');
        }
        tip.hidden = false;
        tip.innerHTML = `One round: <b>${fmt(r.C)} s</b><br>Most cars: <b>${Math.round(r.throughput)}</b> cars/h<br>Wait: <b>${r.delay.toFixed(1)}</b> s<br>Fills first: ${groupHtml(r.worst)}`;
        const host = el('tpCharts').getBoundingClientRect();
        const px = box.left - host.left + (X(r.C) / W) * box.width;
        tip.style.left = `${Math.min(Math.max(px + 10, 0), host.width - tip.offsetWidth)}px`;
        tip.style.top = `${box.top - host.top + 10}px`;
      };
      const leave = () => {
        tip.hidden = true;
        for (const line of el('tpCharts').querySelectorAll('.crosshair')) line.setAttribute('visibility', 'hidden');
      };
      svg.addEventListener('pointermove', move);
      svg.addEventListener('pointerdown', move);
      svg.addEventListener('pointerleave', leave);
    }
  }

  function renderThroughputFormulas() {
    if (!throughputResult) {
      el('fXc').textContent = 'Click “Find the most cars per hour” to fill these in.';
      el('fM').textContent = '';
      el('fCx').textContent = '';
      return;
    }
    const { o } = throughputResult;
    const Y = o.Y, L = o.L, V = o.V, C = o.best.C;
    const Xc = (Y * C) / (C - L);
    const m = Throughput.capacityMultiplier(Y, L, C);
    el('fXc').innerHTML = `Y = ${Y.toFixed(3)}, L = ${fmt(L)} s. At C = ${fmt(C)} s: X<sub>c</sub> = ${Y.toFixed(3)} × ${fmt(C)} / (${fmt(C)} − ${fmt(L)}) = <b>${Xc.toFixed(3)}</b>`;
    el('fM').innerHTML = `m = (1 − ${fmt(L)} / ${fmt(C)}) / ${Y.toFixed(3)} = <b>${m.toFixed(3)}</b> → V<sub>max</sub> = ${m.toFixed(3)} × ${Math.round(V)} = <b>${Math.round(m * V)} veh/h</b>` +
      `<br>Busiest lane group's real v/c at that timing: ${o.best.Xmax.toFixed(3)} → 1 / ${o.best.Xmax.toFixed(3)} × ${Math.round(V)} = <b>${Math.round(o.best.throughput)} veh/h</b>` +
      (Y < 1 ? `<br>Upper limit, any cycle: 1 / ${Y.toFixed(3)} = <b>${Throughput.maxMultiplier(Y).toFixed(3)}</b> → ${Math.round(V / Y)} veh/h` : '');
    const cx = Throughput.cycleForX(Y, L, o.targetX);
    el('fCx').innerHTML = Number.isFinite(cx)
      ? `X = ${o.targetX.toFixed(2)}: C = ${fmt(L)} × ${o.targetX.toFixed(2)} / (${o.targetX.toFixed(2)} − ${Y.toFixed(3)}) = <b>${cx.toFixed(1)} s</b>` +
        (o.enough ? ` (with whole-second greens, pedestrian minimums and real lane groups, the shortest that works here is ${fmt(o.enough.C)} s)` : '')
      : `Y = ${Y.toFixed(3)} ≥ ${o.targetX.toFixed(2)}: no cycle length keeps v/c that low.`;
  }

  // ---------- Pedestrians and change intervals (Stage 10) ----------
  const CW_NAME = { N: 'North', E: 'East', S: 'South', W: 'West' };

  // Put the timing object's numbers back into the timing table's inputs.
  function syncTimingInputs() {
    for (const input of document.querySelectorAll('input[data-phase]')) {
      input.value = settings.timing[input.dataset.phase][input.dataset.field];
      input.classList.remove('invalid');
    }
  }

  function renderPedTables() {
    const plan = analysis.plan;
    const ped = Peds.pedTiming(settings, actEstimate ? actEstimate.timing : settings.timing, plan);
    const act = Traffic.isActuated(settings);
    let html = `<thead><tr><th>Crosswalk</th><th>Walks with</th><th class="math-only">d</th><th class="math-only">PCT</th><th class="math-only">FDW</th>
      <th>Green it needs<span class="sym"> G<sub>ped</sub></span></th>
      <th>${act ? 'Longest green<span class="sym"> G<sub>max</sub></span>' : 'Green now'}</th><th>Check</th></tr></thead><tbody>`;
    for (const c of Object.values(ped)) {
      const G = act ? settings.timing[c.phase].green : c.G;
      const ok = act || G >= c.Gped - 1e-9;
      const check = act ? (G >= c.Gped - 1e-9 ? '<span class="better">OK</span>' : '<span class="warn-text">green runs longer when someone pushes the button</span>')
        : (ok ? '<span class="better">OK</span>' : `<span class="worse">too short by ${(c.Gped - G).toFixed(1)} s</span>`);
      html += `<tr><td>${CW_NAME[c.id]}</td><td>${phaseName(c.phase)}</td><td class="math-only">${c.d} ft</td>
        <td class="math-only">${c.PCT.toFixed(1)} s</td><td class="math-only">${c.FDW.toFixed(1)} s</td><td>${c.Gped.toFixed(1)} s</td><td>${fmt(G)} s</td><td>${check}</td></tr>`;
    }
    el('pedTimingTable').innerHTML = html + '</tbody>';
    el('pedGreensBtn').disabled = act || Object.values(ped).every((c) => c.G >= c.Gped - 1e-9);

    const ite = Peds.iteChange(settings);
    let h2 = `<thead><tr><th>Who goes</th><th>Speed limit</th><th>Yellow · recommended</th><th>All-red · recommended</th><th>Yellow · yours</th><th>All-red · yours</th></tr></thead><tbody>`;
    for (const p of plan.order) {
      const r = ite[p], t = settings.timing[p];
      const mark = (mine, ite) => (mine < ite - 1e-9 ? `<span class="worse">${fmt(mine)} s</span>` : `${fmt(mine)} s`);
      h2 += `<tr><td>${phaseName(p)}</td><td>${r.speed} mph</td><td>${r.Y.toFixed(1)} s</td><td>${r.AR.toFixed(1)} s</td>
        <td>${mark(t.yellow, r.Y)}</td><td>${mark(t.allRed, r.AR)}</td></tr>`;
    }
    el('iteTable').innerHTML = h2 + '</tbody>';
    renderPedFormulas(ped, ite);
  }

  function renderPedFormulas(ped, ite) {
    const plan = analysis.plan;
    const ns = ite[2], ew = ite[4];
    const g = settings.ite.grade / 100;
    const yLine = (r) => `${r.street} (${r.speed} mph): V = 1.467 × ${r.speed} = ${r.V.toFixed(2)} ft/s; Y = 1 + ${r.V.toFixed(2)} / (20 + 2 × ${g.toFixed(3)} × 32.2) = ${r.Yraw.toFixed(3)} → <b>${r.Y.toFixed(1)} s</b>`;
    el('fYellow').innerHTML = yLine(ns) + '<br>' + yLine(ew);
    const arLine = (r) => `${r.street}: W = 14 + ${r.cross} = ${r.W} ft; AR = (${r.W} + 20) / ${r.V.toFixed(2)} = ${r.ARraw.toFixed(3)} → <b>${r.AR.toFixed(1)} s</b>`;
    el('fAllRed').innerHTML = arLine(ns) + '<br>' + arLine(ew);
    const P = settings.peds;
    el('fPCT').innerHTML = Object.values(ped).map((c) => `${CW_NAME[c.id]}: PCT = ${c.d} / ${fmt(P.speed)} = <b>${c.PCT.toFixed(2)} s</b>`).join('<br>');
    el('fGped').innerHTML = Object.values(ped).map((c) =>
      `${CW_NAME[c.id]} (φ${c.phase}, Y + AR = ${fmt(c.change)}): buffer = ${fmt(c.buffer)}; FDW = ${c.PCT.toFixed(2)} − ${fmt(c.buffer)} = ${c.FDW.toFixed(2)}; ` +
      `G<sub>ped</sub> = ${fmt(P.walk)} + ${c.FDW.toFixed(2)}${c.change < 3 ? ` + ${(3 - c.change).toFixed(1)}` : ''} = <b>${c.Gped.toFixed(2)} s</b>`).join('<br>');
    const C = plan.C;
    const dp = Peds.pedDelay(C, P.walk);
    el('fPedDelay').innerHTML = `C = ${fmt(C)} s${actEstimate ? ' (expected actuated cycle)' : ''}: d<sub>p</sub> = (${fmt(C)} − ${fmt(P.walk)})² / (2 × ${fmt(C)}) = <b>${dp.toFixed(1)} s</b> (LOS ${Peds.pedLOS(dp)})`;
  }

  function renderPedResults() {
    const sim = state.sim;
    if (!sim.peds) return;
    const dp = Peds.pedDelay(analysis.plan.C, settings.peds.walk);
    let html = `<thead><tr><th>Crosswalk</th><th>Volume</th><th>Crossed</th><th>Delay · sim</th><th>Delay · HCM</th><th>LOS (sim)</th>
      <th>Waiting now</th><th>Most waiting</th></tr></thead><tbody>`;
    for (const c of Peds.CROSSWALKS) {
      const cw = sim.peds.crosswalks[c.id];
      const st = cw.stats;
      const d = st.served ? st.totalDelay / st.served : NaN;
      const waiting = cw.people.filter((p) => p.start === null && p.arrive <= sim.time).length;
      html += `<tr><td>${CW_NAME[c.id]}</td><td>${fmt(settings.peds.volume[c.id])} ped/h</td><td>${st.served}</td>
        <td>${Number.isFinite(d) ? d.toFixed(1) + ' s' : '–'}</td><td>${settings.peds.volume[c.id] > 0 ? dp.toFixed(1) + ' s' : '–'}</td>
        <td>${losBadge(Peds.pedLOS(d))}</td><td>${waiting}</td><td>${st.maxWaiting}</td></tr>`;
    }
    el('pedResults').innerHTML = html + '</tbody>';
  }

  el('pedGreensBtn').addEventListener('click', () => {
    const ped = Peds.pedTiming(settings, settings.timing, analysis.plan);
    const changed = [];
    for (const c of Object.values(ped)) {
      if (c.G < c.Gped - 1e-9) {
        // Raise the green (without the barrier extension) enough that the displayed green fits G_ped.
        const extra = Math.ceil(c.Gped - c.G - 1e-9);
        if (day.plans) keepMyTiming();
        settings.timing[c.phase].green += extra;
        changed.push(`${plainPhase(c.phase)} → ${fmt(settings.timing[c.phase].green)} s`);
      }
    }
    syncTimingInputs();
    settingsChanged();
    markSuggestionStale();
    el('pedStatus').textContent = changed.length ? `Longer greens: ${changed.join(', ')}.` : 'Every green is already long enough for people to cross.';
  });

  let previousChange = null; // yellow / all-red before "Use ITE", for "Restore"
  el('iteBtn').addEventListener('click', () => {
    const ite = Peds.iteChange(settings);
    previousChange = {};
    for (let p = 1; p <= 8; p++) {
      previousChange[p] = { yellow: settings.timing[p].yellow, allRed: settings.timing[p].allRed };
      settings.timing[p].yellow = ite[p].Y;
      settings.timing[p].allRed = ite[p].AR;
    }
    syncTimingInputs();
    settingsChanged();
    markSuggestionStale();
    el('iteRestoreBtn').hidden = false;
    el('iteStatus').textContent = 'Done: the timing table now uses the recommended yellow and all-red times.';
  });
  el('iteRestoreBtn').addEventListener('click', () => {
    if (!previousChange) return;
    for (const p of Object.keys(previousChange)) Object.assign(settings.timing[p], previousChange[p]);
    previousChange = null;
    syncTimingInputs();
    settingsChanged();
    markSuggestionStale();
    el('iteRestoreBtn').hidden = true;
    el('iteStatus').textContent = 'Your yellow and all-red restored.';
  });

  // ---------- Actuated control (Stage 9) ----------
  // What the controller actually did: the last few minutes of greens, ring by ring.
  function renderHistory() {
    const ctrl = state.sim.ctrl;
    const SPAN = 180; // seconds shown
    const t1 = state.t, t0 = Math.max(0, t1 - SPAN);
    const pct = (x) => (x / SPAN) * 100;
    let html = '';
    for (const ring of [1, 2]) {
      html += `<div class="row"><div class="row-label">Ring ${ring}</div><div class="bar history">`;
      let cursor = t0;
      for (const h of ctrl.history) {
        if (h.ring !== ring) continue;
        const a = Math.max(h.start, t0), b = Math.min(h.end === null ? t1 : h.end, t1);
        if (b <= a) continue;
        if (a > cursor + 1e-6) html += `<div class="seg red" style="width:${pct(a - cursor)}%"></div>`;
        const len = b - a;
        const cls = h.interval === 'green' ? `green ${Signal.PHASES[h.phase].move}` : h.interval === 'yellow' ? 'yellow' : 'red';
        html += `<div class="seg ${cls}" style="width:${pct(len)}%" title="φ${h.phase} ${h.interval} ${(h.end === null ? t1 : h.end) - h.start > 0 ? ((h.end === null ? t1 : h.end) - h.start).toFixed(1) : ''} s">${h.interval === 'green' && pct(len) > 6 ? `φ${h.phase}` : ''}</div>`;
        cursor = b;
      }
      html += '</div></div>';
    }
    html += `<div class="axis"><span>${Math.round(t1 - t0)} s ago</span><span>now</span></div>`;
    el('history').innerHTML = html;
  }

  function renderActuatedStats() {
    const ctrl = state.sim.ctrl;
    if (!ctrl || !actEstimate) return;
    let html = `<thead><tr><th>Who goes</th><th>Greens</th><th>Average green</th><th>Expected green</th>
      <th>Ended: cars stopped coming</th><th>Ended: hit the longest green</th><th>Skipped: nobody waiting</th><th>Button pushes</th></tr></thead><tbody>`;
    for (const p of analysis.plan.order) {
      const st = ctrl.stats.phases[p];
      const ex = actEstimate.phases[p];
      html += `<tr><td>${phaseName(p)}</td><td>${st.runs}</td>
        <td>${st.runs ? (st.green / st.runs).toFixed(1) + ' s' : '–'}</td>
        <td>${analysis.plan.phases[p].green.toFixed(1)} s</td>
        <td>${st.gapOuts}</td><td>${st.maxOuts}</td><td>${st.skips}</td><td>${Peds.crosswalkOfPhase(p) ? `${st.pedCalls}${st.pedHolds ? ` (${st.pedHolds} made the green longer)` : ''}` : '–'}</td></tr>`;
    }
    el('actStats').innerHTML = html + '</tbody>';
    const st = ctrl.stats;
    el('actCycle').textContent = st.cycles
      ? `One full round of the light has taken ${(st.cycleTotal / st.cycles).toFixed(1)} s on average over ${st.cycles} round${st.cycles === 1 ? '' : 's'} (${actEstimate.C.toFixed(1)} s expected).${settings.rest ? ' In quiet hours it takes longer than expected, because the light waits for someone to show up.' : ''}`
      : `One full round of the light should take about ${actEstimate.C.toFixed(1)} s. The measured average appears after the first round.`;
  }

  function renderActuatedFormulas() {
    if (!actEstimate) return;
    const e = actEstimate;
    const PT = settings.passageTime;
    const rows = analysis.plan.order.map((p) => e.phases[p]);
    const name = (r) => `φ${r.phase} ${r.label}`;
    el('fIter').textContent = `${e.iterations} rounds here`;
    el('fGapProb').innerHTML = rows.map((r) =>
      `${name(r)}: q = ${fmt(r.qVph)} / 3600 = ${(r.qVph / 3600).toFixed(4)} → P = e<sup>−${(r.qVph / 3600).toFixed(4)} × ${fmt(PT)}</sup> = <b>${Actuated.gapOutProbability(r.qVph / 3600, PT).toFixed(3)}</b>`).join('<br>');
    el('fActQueue').innerHTML = rows.map((r) =>
      `${name(r)} (${r.group}): r = ${r.C.toFixed(2)} − ${(r.C - r.r).toFixed(2)} = ${r.r.toFixed(2)}; g<sub>s</sub> = ${fmt(r.v)} × ${r.r.toFixed(2)} / (${r.s.toFixed(0)} − ${fmt(r.v)}) = <b>${r.g_s.toFixed(2)} s</b>`).join('<br>');
    el('fExt').innerHTML = rows.map((r) => r.q > 0
      ? `${name(r)}: (e<sup>${r.q.toFixed(4)} × ${fmt(PT)}</sup> − 1) / ${r.q.toFixed(4)} = <b>${r.ext.toFixed(2)} s</b>`
      : `${name(r)}: no traffic → E[ext] = PT = <b>${fmt(PT)} s</b>`).join('<br>');
    el('fActGreen').innerHTML = rows.map((r) => {
      const t = settings.timing[r.phase];
      const lim = r.limit === 'max' ? ` → G<sub>max</sub> = <b>${fmt(t.green)} s</b> (max-out)` : r.limit === 'min' ? ` → G<sub>min</sub> = <b>${fmt(t.minGreen)} s</b>` : '';
      const shown = e.plan.phases[r.phase].green;
      const rest = shown > r.G + 0.05 ? ` <span class="note">rests in green until the other ring is done: ${shown.toFixed(2)} s</span>` : '';
      const pedLine = r.ped
        ? `<br>&nbsp;&nbsp;pedestrians: P = 1 − e<sup>−${fmt(r.ped.vPed)} × ${r.r.toFixed(2)} / 3600</sup> = ${r.ped.P.toFixed(3)} → G<sub>e</sub> = ${r.ped.P.toFixed(3)} × max(${r.ped.Gbase.toFixed(2)}, ${r.ped.Gped.toFixed(2)}) + ${(1 - r.ped.P).toFixed(3)} × ${r.ped.Gbase.toFixed(2)} = <b>${r.G.toFixed(2)} s</b>`
        : '';
      return `${name(r)}: ${fmt(settings.startupLost)} + ${r.g_s.toFixed(2)} + ${r.ext.toFixed(2)} = ${r.limit || r.ped ? r.raw.toFixed(2) + ' s' : `<b>${r.raw.toFixed(2)} s</b>`}${lim}${rest}${pedLine}`;
    }).join('<br>') + `<br>Expected cycle: C = <b>${e.C.toFixed(2)} s</b>`;
    const kmin = Performance.actuatedKmin(PT);
    const kLines = [];
    for (const ap of analysis.approaches) for (const r of ap.groups) {
      kLines.push(`${ap.id} ${r.id}: X = ${r.X.toFixed(2)} → k = <b>${r.k.toFixed(3)}</b>`);
    }
    el('fK').innerHTML = `PT = ${fmt(PT)} s → k<sub>min</sub> = <b>${kmin.toFixed(3)}</b><br>` + kLines.join('<br>');
  }

  // Show whole numbers without ".0"; otherwise round to `digits` decimals.
  function fmt(x, digits = 1) {
    return Number.isInteger(x) ? String(x) : x.toFixed(digits);
  }

  // ---------- "The math" sections, with your numbers plugged in ----------
  function renderFormulas() {
    const plan = analysis.plan;
    const C = plan.C;
    const ph = (p) => plan.phases[p];
    // Actuated: the expected (average) greens from "The math: actuated control"
    const tm = actEstimate ? actEstimate.timing : settings.timing;
    const S = (p) => tm[p].green + tm[p].yellow + tm[p].allRed;

    // Part 1: signal timing (ring-and-barrier)
    el('fPhases').innerHTML = plan.order
      .map((p) => { const t = tm[p]; return `S<sub>${p}</sub> = ${fmt(t.green)} + ${fmt(t.yellow)} + ${fmt(t.allRed)} = <b>${fmt(S(p))} s</b> <span class="note">${ph(p).label}</span>`; })
      .join('<br>');
    el('fCycle').innerHTML = plan.barriers.map((b) => {
      const ringText = b.rings.map((seq, r) => `ring ${r + 1}: ${seq.map((p) => fmt(S(p))).join(' + ')} = ${fmt(b.ringSums[r])}`).join(', ');
      return `Barrier ${b.num}: max(${ringText}) = <b>${fmt(b.length)} s</b>`;
    }).join('<br>') + `<br>C = ${plan.barriers.map((b) => fmt(b.length)).join(' + ')} = <b>${fmt(C)} s</b>`;
    const ext = plan.order.filter((p) => ph(p).extension > 0);
    el('fExtension').innerHTML = ext.length
      ? ext.map((p) => `φ${p} ${ph(p).label}: ${fmt(tm[p].green)} + ${fmt(ph(p).extension)} = <b>${fmt(ph(p).green)} s</b> of green`).join('<br>')
      : 'Both rings are the same length in each barrier, so no phase is extended.';
    el('fChange').innerHTML = plan.order
      .map((p) => `CI<sub>${p}</sub> = ${fmt(ph(p).yellow)} + ${fmt(ph(p).allRed)} = <b>${fmt(ph(p).yellow + ph(p).allRed)} s</b>`)
      .join('<br>');
    el('fCycles').innerHTML = `N<sub>c</sub> = 3600 / ${fmt(C)} = <b>${(3600 / C).toFixed(1)} cycles/h</b>`;

    // Part 2: arrivals and discharge (per movement)
    const ids = Signal.APPROACHES.map((a) => a.id);
    const dm = settings.demand;
    const total = (id) => dm[id].L + dm[id].T + dm[id].R;
    el('fLambda').innerHTML = ids
      .map((id) => `${id}: ` + Lanes.MOVES.map((m) => `λ<sub>${m}</sub> = ${fmt(dm[id][m])}/3600 = <b>${(dm[id][m] / 3600).toFixed(3)}</b>`).join(', ') + ' veh/s')
      .join('<br>');
    el('fGap').innerHTML = ids
      .map((id) => `${id}: ` + Lanes.MOVES.map((m) => `${m} <b>${dm[id][m] > 0 ? (3600 / dm[id][m]).toFixed(1) + ' s' : '∞'}</b>`).join(' · '))
      .join('<br>');

    // Poisson example on the North through movement over a 10-second window
    const lt = (dm.N.T / 3600) * 10;
    const poisson = (n) => (Math.pow(lt, n) * Math.exp(-lt)) / factorial(n);
    el('fPoisson').innerHTML =
      `Example, N through, t = 10 s: λt = ${lt.toFixed(2)}<br>` +
      [0, 1, 2, 3].map((n) => `P(${n}) = <b>${poisson(n).toFixed(3)}</b>`).join(' · ');

    el('fArrCycle').innerHTML = ids
      .map((id) => `${id}: n<sub>a</sub> = ${fmt(total(id))} × ${fmt(C)} / 3600 = <b>${(total(id) * C / 3600).toFixed(1)} veh</b>`)
      .join('<br>');

    const h = Traffic.saturationHeadway(settings.satFlow);
    el('fHeadway').innerHTML = `h = 3600 / ${fmt(settings.satFlow)} = <b>${h.toFixed(2)} s</b><br>` +
      `h<sub>R</sub> = ${Lanes.E_R} × ${h.toFixed(2)} = <b>${(Lanes.E_R * h).toFixed(2)} s</b><br>` +
      `h<sub>L,prot</sub> = ${Lanes.E_LP} × ${h.toFixed(2)} = <b>${(Lanes.E_LP * h).toFixed(2)} s</b> (green arrow)<br>` +
      `h<sub>L</sub> = t<sub>f</sub> = <b>${fmt(Lanes.FOLLOW_UP)} s</b> (permitted left)`;

    el('fEffGreen').innerHTML = plan.order.map((p) => {
      const x = ph(p);
      const note = x.e < settings.yellowUsed ? ' <span class="note">(e capped at Y)</span>' : '';
      return `g<sub>${p}</sub> = ${fmt(x.green)} − ${fmt(settings.startupLost)} + ${fmt(x.e)} = <b>${fmt(x.g)} s</b>${note}`;
    }).join('<br>');

    renderActuatedFormulas();

    el('fServed').innerHTML = plan.order.map((p) => {
      const x = ph(p);
      const hh = x.move === 'L' ? Lanes.E_LP * h : h;
      return `φ${p} ${x.label}: n<sub>s</sub> = ${fmt(x.g)} / ${hh.toFixed(2)} = <b>${(x.g / hh).toFixed(1)} veh</b>`;
    }).join('<br>');

    el('fDischarge').innerHTML =
      `Example, 5th vehicle in line:<br>t<sub>5</sub> = t<sub>G</sub> + ${fmt(settings.startupLost)} + 4 × ${h.toFixed(2)} = ` +
      `<b>t<sub>G</sub> + ${(settings.startupLost + 4 * h).toFixed(1)} s</b>`;

    renderLaneFormulas();
    renderPerformanceFormulas();
  }

  // ---------- Stage 7 formulas: lanes, turns and lane groups ----------
  // HCM analysis. Actuated: first estimate the average greens, then analyze
  // as if those were fixed greens (with the actuated k in the delay).
  let analysis = null, actEstimate = null;
  function analyze() {
    actEstimate = Traffic.isActuated(settings) ? Actuated.estimate(settings) : null;
    analysis = Lanes.analyzeIntersection(actEstimate ? actEstimate.settings : settings);
  }
  analyze();
  const groupName = (ap, g) => `${ap.id} ${g.id}`;

  function renderLaneFormulas() {
    const s0 = settings.satFlow;
    const lines = { layout: [], shares: [], rt: [], lu: [], opp: [], gs: [], sp: [], cl: [], shared: [], sat: [] };
    for (const ap of analysis.approaches) {
      const d = settings.demand[ap.id];
      const C = ap.C, g = ap.g, L = ap.left, o = ap.opp;
      const gL = L.g; // left-turn effective green (arrow + permitted)
      lines.layout.push(`${ap.id}: ${d.lanes} lane${d.lanes > 1 ? 's' : ''} = ${Lanes.layoutLabel(d.lanes)} → groups <b>${ap.groups.map((x) => `${x.id} (${x.lanes.length})`).join(', ')}</b>`);
      for (const grp of ap.groups) {
        const f = grp.factors;
        const name = groupName(ap, grp);
        if (grp.id === 'TR') {
          lines.shares.push(`${name}: P<sub>R</sub> = ${fmt(d.R)} / ${fmt(grp.v)} = <b>${f.P_R.toFixed(3)}</b>`);
          lines.rt.push(`${name}: 1 / (1 + ${f.P_R.toFixed(3)} × ${(Lanes.E_R - 1).toFixed(2)}) = <b>${f.f_RT.toFixed(3)}</b>`);
          lines.lu.push(`${name}: N = ${f.N} → HCM default <b>${f.f_LU.toFixed(3)}</b>`);
          lines.sat.push(`${name}: ${fmt(s0)} × ${f.N} × ${f.f_LU.toFixed(3)} × ${f.f_RT.toFixed(3)} = <b>${grp.s.toFixed(0)} veh/h</b>`);
        } else if (grp.id === 'LTR') {
          lines.shares.push(`${name}: P<sub>L</sub> = ${fmt(d.L)} / ${fmt(grp.v)} = <b>${f.P_L.toFixed(3)}</b>, P<sub>R</sub> = <b>${f.P_R.toFixed(3)}</b>`);
          lines.rt.push(`${name}: 1 / (1 + ${f.P_R.toFixed(3)} × ${(Lanes.E_R - 1).toFixed(2)}) = <b>${f.f_RT.toFixed(3)}</b>`);
          lines.lu.push(`${name}: N = 1 → <b>1.000</b>`);
          lines.shared.push(`${name}: E<sub>L</sub> = ${fmt(s0)} / (${L.c.toFixed(0)} × ${fmt(C)} / ${fmt(gL)}) = ${fmt(s0)} / ${ap.s_L.toFixed(0)} = <b>${f.E_L.toFixed(2)}</b><br>` +
            `&nbsp; f<sub>LT</sub> = 1 / (1 + ${f.P_L.toFixed(3)} × ${(f.E_L - 1).toFixed(2)}) = <b>${f.f_LT.toFixed(3)}</b>`);
          lines.sat.push(`${name}: ${fmt(s0)} × 1 × 1 × ${f.f_LT.toFixed(3)} × ${f.f_RT.toFixed(3)} = <b>${grp.s.toFixed(0)} veh/h</b>`);
        } else {
          lines.sat.push(`${name}: ${L.c.toFixed(0)} × ${fmt(C)} / ${fmt(gL)} = <b>${grp.s.toFixed(0)} veh/h</b>`);
        }
      }
      const oppId = Lanes.OPPOSITE[ap.id];
      lines.opp.push(`${ap.id} lefts face ${oppId}: v<sub>o</sub> = ${fmt(settings.demand[oppId].T)} + ${fmt(settings.demand[oppId].R)} = <b>${fmt(o.v_o)}</b>; ` +
        `s<sub>o</sub> = ${fmt(s0)} × ${o.n} × ${o.f_LU.toFixed(3)} × ${o.f_RT.toFixed(3)} = <b>${o.s_o.toFixed(0)}</b>`);
      const modeName = { permitted: 'permitted', protected: 'protected', protperm: 'protected + permitted' }[L.mode];
      if (L.mode === 'protected') {
        lines.gs.push(`${ap.id}: protected only, never yields`);
        lines.sp.push(`${ap.id}: protected only, never yields`);
      } else {
        const oppG = analysis.plan.phases[Signal.approachById(Lanes.OPPOSITE[ap.id]).throughPhase].g;
        lines.gs.push(o.v_o >= o.s_o
          ? `${ap.id}: v<sub>o</sub> ≥ s<sub>o</sub> → the oncoming queue never clears: <b>g<sub>s</sub> = g<sub>o</sub> = ${fmt(oppG)} s</b>`
          : `${ap.id}: ${fmt(o.v_o)} × (${fmt(C)} − ${fmt(oppG)}) / (${o.s_o.toFixed(0)} − ${fmt(o.v_o)}) = <b>${L.g_s.toFixed(1)} s</b>${L.g_s >= oppG ? ' (capped at g<sub>o</sub>)' : ''}`);
        const q = o.v_o / 3600;
        lines.sp.push(o.v_o > 0
          ? `${ap.id}: ${fmt(o.v_o)} × e<sup>−${(q * Lanes.CRITICAL_GAP).toFixed(3)}</sup> / (1 − e<sup>−${(q * Lanes.FOLLOW_UP).toFixed(3)}</sup>) = <b>${L.s_p.toFixed(0)} veh/h</b>`
          : `${ap.id}: no oncoming traffic → 3600 / t<sub>f</sub> = <b>${L.s_p.toFixed(0)} veh/h</b>`);
      }
      const parts = [];
      if (L.mode !== 'permitted') parts.push(`arrow ${L.s_prot.toFixed(0)} × ${fmt(L.g_prot)} / ${fmt(C)} = ${L.c_prot.toFixed(0)}`);
      if (L.mode !== 'protected') {
        parts.push(`gaps ${L.s_p.toFixed(0)} × ${L.g_u.toFixed(1)} / ${fmt(C)} = ${L.cGap.toFixed(0)}`);
        if (L.g_f > 0) parts.push(`free ${(3600 / Lanes.FOLLOW_UP).toFixed(0)} × ${L.g_f.toFixed(1)} / ${fmt(C)} = ${L.cFree.toFixed(0)}`);
        parts.push(!L.endsPermitted ? 'sneakers 0 (the arrow follows; waiting cars go on it)'
          : L.sneakOK ? `sneakers ${Lanes.SNEAKERS} × 3600 / ${fmt(C)} = ${L.cSneak.toFixed(0)}` : 'sneakers 0 (oncoming green runs longer)');
      }
      const timeLine = L.mode === 'protected' ? '' :
        `&nbsp; permitted green g<sub>perm</sub> = ${L.g_perm.toFixed(1)} s → gaps g<sub>u</sub> = ${L.g_u.toFixed(1)} s, oncoming red g<sub>f</sub> = ${L.g_f.toFixed(1)} s<br>`;
      lines.cl.push(`${ap.id} (${modeName}):<br>${timeLine}&nbsp; ${parts.join(' + ')} → <b>c<sub>L</sub> = ${L.c.toFixed(0)} veh/h</b>`);
    }
    el('fLayout').innerHTML = lines.layout.join('<br>');
    el('fShares').innerHTML = lines.shares.join('<br>');
    el('fRT').innerHTML = `E<sub>R</sub> = ${Lanes.E_R}:<br>` + lines.rt.join('<br>');
    el('fLU').innerHTML = lines.lu.join('<br>') + '<br><span class="note">The live performance cards show f<sub>LU</sub> measured from the simulated lane volumes.</span>';
    el('fOpp').innerHTML = lines.opp.join('<br>');
    el('fGs').innerHTML = lines.gs.join('<br>');
    el('fSp').innerHTML = `t<sub>c</sub> = ${Lanes.CRITICAL_GAP} s, t<sub>f</sub> = ${Lanes.FOLLOW_UP} s:<br>` + lines.sp.join('<br>');
    el('fCL').innerHTML = `s<sub>prot</sub> = ${fmt(s0)} / ${Lanes.E_LP} = ${(s0 / Lanes.E_LP).toFixed(0)} veh/h, n<sub>sn</sub> = ${Lanes.SNEAKERS}:<br>` + lines.cl.join('<br>');
    el('fShared').innerHTML = lines.shared.length ? lines.shared.join('<br>') : 'No approach has a single shared lane right now (set Lanes = 1 to see this).';
    el('fSatAdj').innerHTML = lines.sat.join('<br>');
  }

  // ---------- Part 3 formulas: capacity, v/c, delay (per lane group) ----------
  function renderPerformanceFormulas() {
    const C = analysis.plan.C;
    const { T, k, I } = Performance.DEFAULTS;
    const lines = { cap: [], vc: [], d1: [], d2: [], d: [] };

    for (const ap of analysis.approaches) {
      for (const r of ap.groups) {
        const g = r.g; // left-turn lanes have their own effective green
        const name = groupName(ap, r);
        lines.cap.push(`${name}: c = ${r.s.toFixed(0)} × ${fmt(g)} / ${fmt(C)} = <b>${r.c.toFixed(0)} veh/h</b>`);
        lines.vc.push(`${name}: X = ${fmt(r.v)} / ${r.c.toFixed(0)} = <b>${r.X.toFixed(2)}</b>`);
        lines.d1.push(`${name}: 0.5 × ${fmt(C)} × (1 − ${(g / C).toFixed(3)})² / (1 − ${Math.min(1, r.X).toFixed(2)} × ${(g / C).toFixed(3)}) = <b>${r.d1.toFixed(1)} s</b>`);
        lines.d2.push(`${name}: X = ${r.X.toFixed(2)}, c = ${r.c.toFixed(0)}${actEstimate ? `, k = ${r.k.toFixed(3)}` : ''} → <b>${r.d2.toFixed(1)} s</b>`);
        lines.d.push(`${name}: ${r.d1.toFixed(1)} × 1 + ${r.d2.toFixed(1)} + 0 = <b>${r.d.toFixed(1)} s</b> (LOS ${r.los})`);
      }
    }
    el('fCapacity').innerHTML = lines.cap.join('<br>');
    el('fVC').innerHTML = lines.vc.join('<br>');
    el('fD1').innerHTML = lines.d1.join('<br>');
    el('fD2').innerHTML = (actEstimate ? `Using T = ${T} h, I = ${I}, and the actuated k (see “The math: actuated control”):<br>` : `Using T = ${T} h, k = ${k}, I = ${I}:<br>`) + lines.d2.join('<br>');
    el('fD').innerHTML = 'Using PF = 1, d<sub>3</sub> = 0:<br>' + lines.d.join('<br>');

    const apLines = analysis.approaches.map((ap) => Number.isFinite(ap.delay)
      ? `${ap.id}: (${ap.groups.filter((x) => x.v > 0).map((x) => `${x.d.toFixed(1)}×${fmt(x.v)}`).join(' + ')}) / ${fmt(ap.volume)} = <b>${ap.delay.toFixed(1)} s</b> (LOS ${ap.los})`
      : `${ap.id}: no traffic`);
    const dI = analysis.delay;
    el('fDI').innerHTML = apLines.join('<br>') + '<br>' + (Number.isFinite(dI)
      ? `Intersection: <b>${dI.toFixed(1)} s</b> (LOS ${analysis.los})`
      : 'No traffic.');
  }

  // ---------- Live performance panel ----------
  function losBadge(los, big) {
    const cls = los === '–' ? 'los-none' : `los-${los}`;
    return `<span class="los ${big ? 'big' : ''} ${cls}">${los}</span>`;
  }

  function renderPerformance() {
    const sim = state.sim;
    const C = sim.plan.C;
    const hours = (sim.time - sim.statsStart) / 3600;
    let html = '';
    let simDelaySum = 0, simServed = 0;

    for (const ap of sim.approaches) {
      const a = ap.approach;
      const an = analysis.approaches.find((x) => x.id === a.id);
      let apDelay = 0, apServed = 0, maxX = 0;
      let worst = null; // most important message among this approach's lane groups
      let rows = '';

      ap.groups.forEach((grp, gi) => {
        const st = grp.stats;
        const r = an.groups[gi];
        const queue = Traffic.groupQueue(ap, grp, sim.time);
        const simDelay = st.served > 0 ? st.totalDelay / st.served : NaN;
        apDelay += st.totalDelay; apServed += st.served; maxX = Math.max(maxX, r.X);

        let flag;
        if (st.cycles >= 3 && st.failures === st.cycles) flag = { rank: 5, cls: 'bad', text: `${capital(plainGroup(`${a.id} ${grp.id}`))}: cars are left waiting after every green, so the line never clears` };
        else if (r.X > 1) flag = { rank: 4, cls: 'bad', text: `${capital(plainGroup(`${a.id} ${grp.id}`))}: more cars arrive than the green can let through` };
        else if (st.lastFailed) flag = { rank: 3, cls: 'bad', text: `${capital(plainGroup(`${a.id} ${grp.id}`))}: the last green ended with ${st.lastLeftOver} car${st.lastLeftOver === 1 ? '' : 's'} still waiting` };
        else if (st.failures > 0) flag = { rank: 2, cls: 'warn', text: `${capital(plainGroup(`${a.id} ${grp.id}`))}: now and then a green ends with cars still waiting (${st.failures} so far)` };
        else if (st.cycles > 0) flag = { rank: 1, cls: 'ok', text: 'Every green lets the whole line through' };
        else flag = { rank: 0, cls: 'warn', text: 'Waiting for the first green to finish…' };
        if (!worst || flag.rank > worst.rank) worst = flag;

        rows += `<tr class="${flag.cls === 'bad' ? 'fail' : ''}">
          <td><b>${GROUP_SHORT[grp.id] || grp.id}</b><span class="sym"> ${grp.id}</span></td>
          <td class="opt math-only">${fmt(r.v)} · ${r.c.toFixed(0)}</td>
          <td class="math-only">${r.X.toFixed(2)}</td>
          <td>${Number.isFinite(simDelay) ? simDelay.toFixed(1) + ' s' : '–'}</td>
          <td class="math-only">${r.d.toFixed(1)} s</td>
          <td>${losBadge(Performance.levelOfService(simDelay, r.X))}</td>
          <td>${queue} · ${st.maxQueue}</td>
          <td>${st.failures}/${st.cycles}</td>
        </tr>`;
      });

      simDelaySum += apDelay; simServed += apServed;
      const apSim = apServed > 0 ? apDelay / apServed : NaN;

      // Measured lane volumes and lane utilization of the TR group
      let laneUse = '';
      if (hours > 0.02) {
        const perLane = ap.lanes.map((l) => l.served / hours);
        laneUse = `Measured lane volumes: ${ap.lanes.map((l, i) => `${l.moves.join('')} <b>${perLane[i].toFixed(0)}</b>`).join(' · ')} veh/h`;
        const tr = ap.groups.find((g) => g.id === 'TR');
        if (tr && tr.lanes.length > 1) {
          const vols = tr.lanes.map((i) => perLane[i]);
          const vg = vols.reduce((x, y) => x + y, 0), vmax = Math.max(...vols);
          if (vmax > 0) laneUse += ` · TR f<sub>LU</sub> = ${vg.toFixed(0)} / (${tr.lanes.length} × ${vmax.toFixed(0)}) = <b>${(vg / (tr.lanes.length * vmax)).toFixed(3)}</b> (HCM ${Lanes.laneUtilization(tr.lanes.length).toFixed(3)})`;
        }
      }

      html += `
        <article class="approach-card ${worst.cls === 'bad' ? 'failing' : ''}">
          <header>
            <h3>${SIDE[a.id]} side<span>${ap.lanes.length} lane${ap.lanes.length === 1 ? '' : 's'}<span class="sym"> ${Lanes.layoutLabel(ap.lanes.length)}</span> · wait ${Number.isFinite(apSim) ? apSim.toFixed(1) + ' s' : '–'}<span class="math-only"> · HCM ${Number.isFinite(an.delay) ? an.delay.toFixed(1) + ' s' : '–'}</span></span></h3>
            ${losBadge(Performance.levelOfService(apSim, maxX), true)}
          </header>
          <div class="table-scroll">
            <table class="group-table">
              <thead><tr><th>Lanes</th><th class="opt math-only">v · c<br>veh/h</th><th class="math-only">v/c</th><th>Wait</th><th class="math-only">Wait<br>HCM</th><th>Grade</th><th>Line<br>now · max</th><th>Missed<br>greens</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <p class="lane-use math-only">${laneUse || 'Measured lane volumes appear after about a minute of simulated time.'}</p>
          <div class="flag ${worst.cls}">${worst.text}</div>
        </article>`;
    }
    el('perfGrid').innerHTML = html;

    const simI = simServed > 0 ? simDelaySum / simServed : NaN;
    const hcmI = analysis.delay;
    el('intersectionSummary').innerHTML = `
      ${losBadge(Performance.levelOfService(simI), true)}
      <div class="label">Whole intersection<br>
        Average wait <b>${Number.isFinite(simI) ? simI.toFixed(1) + ' s' : '–'}</b><span class="math-only"> ·
        HCM <b>${Number.isFinite(hcmI) ? hcmI.toFixed(1) + ' s' : '–'}</b> (${Performance.levelOfService(hcmI)})</span>
      </div>`;

    const minutes = (sim.time - sim.statsStart) / 60;
    el('perfSince').textContent =
      `Counted over ${minutes.toFixed(1)} min of pretend time (about ${Math.floor((sim.time - sim.statsStart) / (sim.ctrl ? analysis.plan.C : C))} rounds of the light) since the last change. The longer it runs, the steadier the numbers.`;
  }

  // ---------- Stage 4: Webster's method ----------
  let suggestion = null;       // result of Webster.suggest()
  let previousGreens = null;   // green times before "Apply", for "Restore"
  const websterStatus = el('websterStatus');

  el('suggestBtn').addEventListener('click', () => {
    if (Traffic.isActuated(settings)) return; // Webster is for fixed-time signals
    suggestion = Webster.suggest(settings);
    renderWebsterSteps(suggestion);
    renderComparison(evaluatePlan(settings.timing, 'fixed'), evaluatePlan(suggestion.finalTiming, 'fixed'), 'compareTable', 'before → after');
    el('websterOutput').hidden = false;
    el('applyBtn').disabled = false;
    websterStatus.textContent = '';
    websterStatus.className = 'status-text';
  });

  el('applyBtn').addEventListener('click', () => {
    if (!suggestion) return;
    previousGreens = greensOf(settings.timing);
    keepMyTiming();
    setGreens(greensOf(suggestion.finalTiming));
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

  // { 1: G1, 2: G2, ... } from a timing object
  function greensOf(timing) {
    const out = {};
    for (const p of Object.keys(timing)) out[p] = timing[p].green;
    return out;
  }

  // Write new green times into the settings AND the input boxes.
  function setGreens(greens) {
    for (const p of Object.keys(greens)) {
      settings.timing[p].green = greens[p];
      const input = document.querySelector(`input[data-phase="${p}"][data-field="green"]`);
      input.value = greens[p];
      input.classList.remove('invalid');
    }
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
   * evaluatePlan(timing): measure a timing plan, both with the HCM formulas
   * and with a separate "headless" simulation (no drawing) of 10 min warm-up
   * + 1 h. Every plan uses the same seed, so it faces the same random
   * traffic ("common random numbers"). Differences then come from the
   * timing, not from luck.
   */
  function evaluatePlan(timing, control) {
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const planSettings = { ...settings, control, timing: copy(timing), leftTurns: copy(settings.leftTurns), demand: copy(settings.demand) };
    const sim = Traffic.createSimulation(planSettings);
    const WARMUP = 600, RUN = 3600;
    for (let t = 1; t <= WARMUP; t++) Traffic.advance(sim, t);
    Traffic.resetStats(sim); // ignore the warm-up, when the intersection starts empty
    for (let t = WARMUP + 1; t <= WARMUP + RUN; t++) Traffic.advance(sim, t);

    const est = control === 'actuated' ? Actuated.estimate(planSettings) : null;
    const an = Lanes.analyzeIntersection(est ? est.settings : planSettings);
    // Actuated: the measured average cycle
    const C = sim.ctrl ? Math.round(sim.ctrl.stats.cycleTotal / Math.max(1, sim.ctrl.stats.cycles)) : an.plan.C;
    let delaySum = 0, served = 0;
    const rows = [];
    sim.approaches.forEach((ap, ai) => {
      ap.groups.forEach((grp, gi) => {
        const hcm = an.approaches[ai].groups[gi];
        const st = grp.stats;
        delaySum += st.totalDelay;
        served += st.served;
        rows.push({
          id: `${ap.approach.id} ${grp.id}`,
          X: hcm.X,
          hcmDelay: hcm.d,
          hcmLos: hcm.los,
          simDelay: st.served > 0 ? st.totalDelay / st.served : NaN,
          failPct: st.cycles > 0 ? (100 * st.failures) / st.cycles : 0,
          maxQueue: st.maxQueue,
          volume: hcm.v,
        });
      });
    });
    return {
      C, rows,
      total: {
        hcmDelay: an.delay,
        hcmLos: an.los,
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

  function renderComparison(before, after, tableId, what) {
    let html = `<thead><tr><th>Lanes</th><th class="math-only">v/c (X)</th><th class="math-only">Delay · HCM</th><th class="math-only">LOS</th>
      <th>Average wait</th><th>Greens that left cars waiting</th><th>Longest line</th></tr></thead><tbody>`;
    before.rows.forEach((b, i) => {
      const a = after.rows[i];
      html += `<tr><td>${groupHtml(b.id)}</td>
        <td class="math-only">${change(b.X, a.X, 2)}</td>
        <td class="math-only">${change(b.hcmDelay, a.hcmDelay, 1, ' s')}</td>
        <td class="math-only">${losBadge(b.hcmLos)} → ${losBadge(a.hcmLos)}</td>
        <td>${change(b.simDelay, a.simDelay, 1, ' s')}</td>
        <td>${change(b.failPct, a.failPct, 0, '%')}</td>
        <td>${change(b.maxQueue, a.maxQueue, 0, ' cars')}</td></tr>`;
    });
    html += `<tr class="total"><td>Whole intersection (one round: ${before.C} → ${after.C} s${what === 'fixed → actuated' ? ', sensors: measured average' : ''})</td><td class="math-only"></td>
      <td class="math-only">${change(before.total.hcmDelay, after.total.hcmDelay, 1, ' s')}</td>
      <td class="math-only">${losBadge(before.total.hcmLos)} → ${losBadge(after.total.hcmLos)}</td>
      <td>${change(before.total.simDelay, after.total.simDelay, 1, ' s')}</td><td></td><td></td></tr></tbody>`;
    el(tableId).innerHTML = html;
  }

  function renderWebsterSteps(r) {
    const l1 = settings.startupLost;
    const steps = [];
    const crit = (p) => r.criticalPhases.includes(p);
    const line = (p, text) => `<span class="${crit(p) ? 'crit' : ''}">${text}${crit(p) ? ' ← critical' : ''}</span>`;

    steps.push({
      title: 'Flow ratio of each phase',
      formula: 'y = v / s &nbsp;(largest lane group in the phase)',
      body: r.order.map((p) => {
        const x = r.phase[p];
        const others = x.options.length > 1 ? ` <span class="note">(${x.options.filter((o) => o !== x.options.find((q) => q.group === x.group)).map((o) => `${o.group} ${o.y.toFixed(3)}`).join(', ')})</span>` : '';
        const need = x.protperm ? ` <span class="note">(only the lefts the permitted part can't take: v = max(0, ${fmt(x.vL)} − ${x.c_perm.toFixed(0)}) = ${x.volume.toFixed(0)})</span>` : '';
        return `φ${p} ${x.label}: ${x.group} ${x.volume.toFixed(0)} / ${x.satFlow.toFixed(0)} = <b>${x.y.toFixed(3)}</b>${need}${others}`;
      }).join('<br>') + '<br>s is each lane group’s adjusted saturation flow (see “lanes, turns and lane groups”). ' +
        'A green arrow uses s<sub>prot</sub> = s<sub>0</sub> / E<sub>LP</sub>. Permitted-left s depends on the timing, so it uses your current timing.',
    });

    steps.push({
      title: 'Critical ring in each barrier',
      formula: 'Y<sub>ring</sub> = Σ y of the ring’s phases in that barrier; the larger one is critical',
      body: r.barriers.map((b) => b.rings.map((ring, k) =>
        `Barrier ${b.num}, ring ${ring.ring}: ${ring.phases.map((p) => `y<sub>${p}</sub>`).join(' + ')} = ` +
        (ring.phases.length > 1 ? `${ring.phases.map((p) => r.phase[p].y.toFixed(3)).join(' + ')} = ` : '') +
        `<b>${ring.Y.toFixed(3)}</b>${k === b.critical ? ' ← critical' : ''}`
      ).join('<br>')).join('<br>') + '<br>Both rings must reach the barrier together, so the busier ring sets each barrier’s length.',
    });

    steps.push({
      title: 'Sum of critical flow ratios',
      formula: 'Y = Σ y of the critical phases',
      body: `Y = ${r.criticalPhases.map((p) => r.phase[p].y.toFixed(3)).join(' + ')} = <b>${r.Y.toFixed(3)}</b><br>` +
            'The share of the cycle the critical movements need at saturation flow. Y must be below 1.',
    });

    steps.push({
      title: 'Lost time on the critical path',
      formula: 't<sub>L,i</sub> = l<sub>1</sub> + (Y<sub>i</sub> + AR<sub>i</sub> − e), &nbsp; L = Σ t<sub>L</sub> of the critical phases',
      body: r.criticalPhases.map((p) => {
        const tm = settings.timing[p];
        const e = Traffic.yellowUsed(tm, settings);
        return `φ${p}: ${fmt(l1)} + (${fmt(tm.yellow)} + ${fmt(tm.allRed)} − ${fmt(e)}) = ${fmt(r.phase[p].tL)} s`;
      }).join('<br>') + `<br>L = ${r.criticalPhases.map((p) => fmt(r.phase[p].tL)).join(' + ')} = <b>${fmt(r.L)} s</b>`,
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
      title: 'Split C − L between the critical phases',
      formula: 'g<sub>i</sub> = (y<sub>i</sub> / Y) · (C − L)',
      body: `C − L = ${r.cycle} − ${fmt(r.L)} = ${fmt(r.cycle - r.L)} s<br>` + r.criticalPhases.map((p) =>
        `g<sub>${p}</sub> = (${r.phase[p].y.toFixed(3)} / ${r.Y.toFixed(3)}) × ${fmt(r.cycle - r.L)} = <b>${r.phase[p].g.toFixed(1)} s</b>`
      ).join('<br>'),
    });

    steps.push({
      title: 'The other ring fills the same barrier',
      formula: 'barrier = Σ (g + t<sub>L</sub>) of the critical ring; &nbsp; other ring: g<sub>i</sub> = (y<sub>i</sub> / Y<sub>ring</sub>) · (barrier − L<sub>ring</sub>)',
      body: r.barriers.map((b) => {
        const cr = b.rings[b.critical], other = b.rings[1 - b.critical];
        return `Barrier ${b.num} = ${cr.phases.map((p) => `${r.phase[p].g.toFixed(1)} + ${fmt(r.phase[p].tL)}`).join(' + ')} = ${b.length.toFixed(1)} s → ring ${other.ring}: ` +
          other.phases.map((p) => `g<sub>${p}</sub> = <b>${r.phase[p].g.toFixed(1)} s</b>`).join(', ') +
          ` <span class="note">(${b.length.toFixed(1)} − ${fmt(other.L)} = ${other.available.toFixed(1)} s shared)</span>`;
      }).join('<br>'),
    });

    steps.push({
      title: 'Displayed green time',
      formula: 'G<sub>i</sub> = g<sub>i</sub> + l<sub>1</sub> − e',
      body: r.order.map((p) => {
        const e = Traffic.yellowUsed(settings.timing[p], settings);
        return `G<sub>${p}</sub> = ${r.phase[p].g.toFixed(1)} + ${fmt(l1)} − ${fmt(e)} = ${r.phase[p].rawG.toFixed(1)} → <b>${r.phase[p].G} s</b>`;
      }).join('<br>') + '<br>This undoes g = G − l<sub>1</sub> + e from Stage 2, rounded to whole seconds.',
    });

    steps.push({
      cls: 'result',
      title: 'Suggested greens',
      formula: 'X<sub>c</sub> = Y · C / (C − L)',
      body: r.order.map((p) => { const tm = r.finalTiming[p]; return `${phaseName(p)}: green <b>${tm.green} s</b><span class="math-only"> (G = ${tm.green}, Y = ${fmt(tm.yellow)}, AR = ${fmt(tm.allRed)})</span>`; }).join('<br>') +
            `<br>One full round of the light: <b>${r.finalCycle} s</b><span class="math-only"> = C <span class="note">(rounding each green can move it a little from ${r.cycle} s)</span></span>` +
            `<span class="math-only"><br>X<sub>c</sub> = ${r.Y.toFixed(3)} × ${r.finalCycle} / (${r.finalCycle} − ${fmt(r.L)}) = <b>${r.Xc.toFixed(2)}</b>` +
            '<br>The critical lane groups end up with about the same v/c.</span>',
    });

    el('websterSteps').innerHTML = steps.map((st) => `
      <li class="${st.cls || ''}">
        <h4>${st.title}</h4>
        <p class="formula">${st.formula}</p>
        <p class="plugged">${st.body}</p>
      </li>`).join('');
    el('websterNotes').innerHTML = r.notes.map((n) => `<p class="notes">${n
      .replace(/^Y ≥ 1: demand is more than any cycle can serve\./, 'There is more traffic than any timing can handle.<span class="math-only"> (Y ≥ 1)</span>')
      .replace(/φ(\d)/g, (_, p) => phaseName(Number(p)))}</p>`).join('');
  }

  function factorial(n) {
    return n <= 1 ? 1 : n * factorial(n - 1);
  }

  // ---------- Live readouts ----------
  const intervalNames = { green: 'Green', yellow: 'Yellow', allRed: 'All-red' };
  function updateStatus(s) {
    el('stBarrier').textContent = `${s.barrier} (${s.barrier === 1 ? 'N–S' : 'E–W'})`;
    el('stCycle').textContent = s.actuated ? `${s.timeInCycle.toFixed(1)} s (actuated)` : `${s.timeInCycle.toFixed(1)} / ${fmt(s.C)} s`;
    s.rings.forEach((r, k) => {
      let detail;
      if (!s.actuated || r.interval !== 'green') detail = Number.isFinite(r.remaining) ? `${r.remaining.toFixed(1)} s left` : '';
      else if (r.ready) detail = `green ${r.elapsed.toFixed(1)} s · done, waiting at the barrier`;
      else if (r.minLeft > 0) detail = `green ${r.elapsed.toFixed(1)} s · min ${r.minLeft.toFixed(1)} s left`;
      else detail = `green ${r.elapsed.toFixed(1)} s · gap timer ${r.gapLeft.toFixed(1)} · max in ${r.maxLeft.toFixed(1)} s`;
      el(`stRing${k + 1}`).innerHTML = `<span class="pill ${r.interval}">${intervalNames[r.interval]}</span>φ${r.phase} ${Signal.phaseLabel(r.phase)} · ${detail}`;
    });

    const cursor = document.getElementById('cursor');
    if (cursor && !s.actuated) cursor.style.left = `${(s.timeInCycle / s.C) * 100}%`;
    for (const b of diagram.querySelectorAll('.ring-block')) {
      b.classList.toggle('now', s.rings.some((r) => r.phase === Number(b.dataset.ringPhase)));
    }
  }

  // ---------- "Try this" demos (try-this.js) ----------
  const START = JSON.parse(JSON.stringify(settings)); // the settings the page opens with

  // Put every input and setting back to how the page opens, so a demo always
  // starts from the same place. `changes` = what this demo does differently.
  function startFresh(changes) {
    for (const input of document.querySelectorAll('.controls-card input, .controls-card select, .day-card input, .day-card select, [data-pedsetting], [data-pedvolume], [data-ite]')) {
      if (input.type === 'checkbox') input.checked = input.defaultChecked;
      else if (input.tagName === 'SELECT') input.value = ([...input.options].find((o) => o.defaultSelected) || input.options[0]).value;
      else input.value = input.defaultValue;
      input.classList.remove('invalid');
    }
    document.querySelectorAll('main .error').forEach((e) => { e.hidden = true; });
    Object.assign(settings, JSON.parse(JSON.stringify(START)), { control: changes.control });
    Object.assign(baseDemand, JSON.parse(JSON.stringify(START.demand)));
    trafficLevel = 1;
    el('trafficLevelOut').textContent = '100%';
    Object.assign(day, { on: true, plan: null, waiting: null, mine: null, hour: changes.hour, plans: changes.plans, rate: changes.rate });
    day.step = Math.floor(day.hour * 4);
    el('dayBody').hidden = el('dayDemandNote').hidden = false;
    el('dayPlans').checked = day.plans;
    el('dayRate').value = day.rate;
    state.speed = changes.speed;
    speedSelect.value = state.speed;
    state.running = true;
    playPauseBtn.textContent = 'Pause';
    restartSimulation(); // the number of lanes may have changed, so rebuild the road first
    applyDemand();
    if (changes.greens) setGreens(changes.greens);
    updateDayPlan(true);
    showControl();
    // Let some traffic build up first, so there is something to see right away
    for (let t = 1; t <= changes.warmup; t++) Traffic.advance(state.sim, t);
    state.t = changes.warmup;
    renderDay();
  }
  // Show the kind of light in settings.control, on an empty road
  function showControl() {
    el('controlMode').value = settings.control;
    document.body.classList.toggle('actuated', Traffic.isActuated(settings));
    el('suggestBtn').disabled = Traffic.isActuated(settings);
    restartSimulation();
    settingsChanged();
    markSuggestionStale();
  }
  const waitOf = (timing, control) => Math.round(evaluatePlan(timing, control).total.simDelay);

  const demos = {
    rush() {
      // Too much green for the wide north–south street, too little for the other one
      startFresh({ control: 'fixed', plans: false, hour: 17, rate: 0, speed: 5, warmup: 1500, greens: { 2: 60, 6: 60, 4: 20, 8: 20 } });
      const before = waitOf(settings.timing, 'fixed');
      const line = (a) => Traffic.queueLength(a, state.t);
      const longest = state.sim.approaches.reduce((x, y) => (line(y) > line(x) ? y : x));
      return {
        text: `<b>It's 5 PM and the timing is bad.</b> The north–south street gets 60 s of green and the east–west street gets only 20 s. ` +
          `Look at the line on the ${SIDE[longest.approach.id].toLowerCase()} side: ${line(longest)} cars. Drivers wait <b>${before} s</b> on average.`,
        next: {
          label: 'Fix the timing',
          run() {
            const better = Webster.suggest(settings).finalTiming;
            setGreens(greensOf(better));
            return {
              text: `<b>Same cars, better timing.</b> The average wait drops from ${before} s to <b>${waitOf(settings.timing, 'fixed')} s</b>. The greens now match the traffic: ` +
                `${settings.timing[2].green} s for north–south and ${settings.timing[4].green} s for east–west. Give the line a minute to clear.`,
            };
          },
        },
      };
    },
    night() {
      startFresh({ control: 'fixed', plans: false, hour: 3, rate: 0, speed: 2, warmup: 60 });
      const before = waitOf(settings.timing, 'fixed');
      return {
        text: `<b>It's 3 AM and the light is a plain timer.</b> It can't see cars, so drivers sit at a red with nobody else around. They wait <b>${before} s</b> on average.`,
        next: {
          label: 'Add sensors',
          run() {
            const after = waitOf(settings.timing, 'actuated');
            settings.control = 'actuated';
            showControl();
            return { text: `<b>Now sensors in the road see each car.</b> The light changes soon after someone shows up. The average wait drops from ${before} s to <b>${after} s</b>. Watch for the blue glow when a car is on a sensor.` };
          },
        },
      };
    },
    normal() {
      startFresh({ control: 'actuated', plans: true, hour: 7.5, rate: 60, speed: 1, warmup: 0 });
      return { text: 'Everything is back to how the page opened: a sensor light running through the day from 7:30 AM.' };
    },
  };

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
    runDay(simDt);
    Traffic.advance(state.sim, state.t);
    Draw.updateVehicles(state.sim, simDt);

    const view = Traffic.signalView(state.sim, state.t);
    view.night = day.on ? Daytime.darkness(day.hour) : 0;
    el('simView').style.setProperty('--night', view.night.toFixed(2)); // the sky (style.css)
    if (view3d.on()) Draw3D.render(ctx, scale, view, state.sim);
    else Draw.render(ctx, scale, view, state.sim);
    updateStatus(view);

    // Rebuilding the performance cards 60 times a second is wasteful;
    // 4 times a second is plenty for reading the numbers.
    if (timestamp - lastPerfUpdate > 250) {
      renderPerformance();
      renderPedResults();
      renderNowLine(view);
      renderDay();
      if (state.sim.ctrl) { renderHistory(); renderActuatedStats(); }
      lastPerfUpdate = timestamp;
    }

    requestAnimationFrame(frame);
  }

  // Start the day: this time's traffic and plan
  el('suggestBtn').disabled = Traffic.isActuated(settings);
  applyDemand();
  day.step = Math.floor(day.hour * 4);
  updateDayPlan(true);
  restartSimulation();
  analyze();
  renderDay();
  renderLayoutLabels();
  renderLeftControls();
  renderDiagram();
  renderFormulas();
  renderPerformance();
  renderPedTables();
  renderLevelNote();
  renderThroughputFormulas();
  TryThis.setup(demos);
  requestAnimationFrame(frame);
})();
