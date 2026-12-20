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
    // Lanes per approach and volumes per movement, veh/h (Stage 7)
    demand: {
      N: { lanes: 3, L: 100, T: 450, R: 80 },
      S: { lanes: 3, L: 80, T: 420, R: 70 },
      E: { lanes: 2, L: 60, T: 250, R: 50 },
      W: { lanes: 1, L: 40, T: 280, R: 50 },
    },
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
      settings.demand[input.dataset.approach][input.dataset.move] = value;
      Traffic.volumeChanged(state.sim, input.dataset.approach, input.dataset.move);
    } else if (input.dataset.setting !== undefined) {
      settings[input.dataset.setting] = value;
    }
    settingsChanged();
    markSuggestionStale();
  }

  // Everything that must refresh when the settings change.
  function settingsChanged() {
    Traffic.resetStats(state.sim); // stats should describe the new settings only
    analysis = Lanes.analyzeIntersection(settings);
    renderLayoutLabels();
    renderDiagram();
    renderFormulas();
    renderPerformance();
  }

  function inputName(input) {
    if (input.dataset.field) {
      const names = { green: 'Green', yellow: 'Yellow', allRed: 'All-red' };
      return `${names[input.dataset.field]} time`;
    }
    if (input.dataset.approach) return `${input.dataset.approach} ${Lanes.MOVE_NAMES[input.dataset.move].toLowerCase()} volume`;
    const names = { satFlow: 'Base saturation flow', startupLost: 'Start-up lost time', yellowUsed: 'Yellow used' };
    return names[input.dataset.setting];
  }

  document.querySelectorAll('main input[type="number"]')
    .forEach((input) => input.addEventListener('input', onNumberInput));

  // ---------- Lane counts ----------
  // Changing the lanes changes the road itself, so the simulation restarts.
  document.querySelectorAll('select[data-lanes]').forEach((select) => {
    select.addEventListener('change', () => {
      settings.demand[select.dataset.lanes].lanes = Number(select.value);
      restartSimulation();
      settingsChanged();
      markSuggestionStale();
    });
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
      `h<sub>L</sub> = t<sub>f</sub> = <b>${fmt(Lanes.FOLLOW_UP)} s</b> (permitted left)`;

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

    renderLaneFormulas();
    renderPerformanceFormulas();
  }

  // ---------- Stage 7 formulas: lanes, turns and lane groups ----------
  let analysis = Lanes.analyzeIntersection(settings);
  const groupName = (ap, g) => `${ap.id} ${g.id}`;

  function renderLaneFormulas() {
    const s0 = settings.satFlow;
    const lines = { layout: [], shares: [], rt: [], lu: [], opp: [], gs: [], sp: [], cl: [], shared: [], sat: [] };
    for (const ap of analysis.approaches) {
      const d = settings.demand[ap.id];
      const C = ap.C, g = ap.g, L = ap.left, o = ap.opp;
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
          lines.shared.push(`${name}: E<sub>L</sub> = ${fmt(s0)} / (${L.c.toFixed(0)} × ${fmt(C)} / ${fmt(g)}) = ${fmt(s0)} / ${ap.s_L.toFixed(0)} = <b>${f.E_L.toFixed(2)}</b><br>` +
            `&nbsp; f<sub>LT</sub> = 1 / (1 + ${f.P_L.toFixed(3)} × ${(f.E_L - 1).toFixed(2)}) = <b>${f.f_LT.toFixed(3)}</b>`);
          lines.sat.push(`${name}: ${fmt(s0)} × 1 × 1 × ${f.f_LT.toFixed(3)} × ${f.f_RT.toFixed(3)} = <b>${grp.s.toFixed(0)} veh/h</b>`);
        } else {
          lines.sat.push(`${name}: ${L.c.toFixed(0)} × ${fmt(C)} / ${fmt(g)} = <b>${grp.s.toFixed(0)} veh/h</b>`);
        }
      }
      const oppId = Lanes.OPPOSITE[ap.id];
      lines.opp.push(`${ap.id} lefts face ${oppId}: v<sub>o</sub> = ${fmt(settings.demand[oppId].T)} + ${fmt(settings.demand[oppId].R)} = <b>${fmt(o.v_o)}</b>; ` +
        `s<sub>o</sub> = ${fmt(s0)} × ${o.n} × ${o.f_LU.toFixed(3)} × ${o.f_RT.toFixed(3)} = <b>${o.s_o.toFixed(0)}</b>`);
      lines.gs.push(o.v_o >= o.s_o
        ? `${ap.id}: v<sub>o</sub> ≥ s<sub>o</sub> → the oncoming queue never clears: <b>g<sub>s</sub> = g = ${fmt(g)} s</b>`
        : `${ap.id}: ${fmt(o.v_o)} × (${fmt(C)} − ${fmt(g)}) / (${o.s_o.toFixed(0)} − ${fmt(o.v_o)}) = <b>${L.g_s.toFixed(1)} s</b>${L.g_s >= g ? ' (capped at g)' : ''}`);
      const q = o.v_o / 3600;
      lines.sp.push(o.v_o > 0
        ? `${ap.id}: ${fmt(o.v_o)} × e<sup>−${(q * Lanes.CRITICAL_GAP).toFixed(3)}</sup> / (1 − e<sup>−${(q * Lanes.FOLLOW_UP).toFixed(3)}</sup>) = <b>${L.s_p.toFixed(0)} veh/h</b>`
        : `${ap.id}: no oncoming traffic → 3600 / t<sub>f</sub> = <b>${L.s_p.toFixed(0)} veh/h</b>`);
      lines.cl.push(`${ap.id}: ${L.s_p.toFixed(0)} × (${fmt(g)} − ${L.g_s.toFixed(1)}) / ${fmt(C)} + ${Lanes.SNEAKERS} × 3600 / ${fmt(C)} = ${L.cGap.toFixed(0)} + ${L.cSneak.toFixed(0)} = <b>${L.c.toFixed(0)} veh/h</b>`);
    }
    el('fLayout').innerHTML = lines.layout.join('<br>');
    el('fShares').innerHTML = lines.shares.join('<br>');
    el('fRT').innerHTML = `E<sub>R</sub> = ${Lanes.E_R}:<br>` + lines.rt.join('<br>');
    el('fLU').innerHTML = lines.lu.join('<br>') + '<br><span class="note">The live performance cards show f<sub>LU</sub> measured from the simulated lane volumes.</span>';
    el('fOpp').innerHTML = lines.opp.join('<br>');
    el('fGs').innerHTML = lines.gs.join('<br>');
    el('fSp').innerHTML = `t<sub>c</sub> = ${Lanes.CRITICAL_GAP} s, t<sub>f</sub> = ${Lanes.FOLLOW_UP} s:<br>` + lines.sp.join('<br>');
    el('fCL').innerHTML = `n<sub>sn</sub> = ${Lanes.SNEAKERS}:<br>` + lines.cl.join('<br>');
    el('fShared').innerHTML = lines.shared.length ? lines.shared.join('<br>') : 'No approach has a single shared lane right now (set Lanes = 1 to see this).';
    el('fSatAdj').innerHTML = lines.sat.join('<br>');
  }

  // ---------- Part 3 formulas: capacity, v/c, delay (per lane group) ----------
  function renderPerformanceFormulas() {
    const C = Signal.cycleLength(settings.phases);
    const { T, k, I } = Performance.DEFAULTS;
    const lines = { cap: [], vc: [], d1: [], d2: [], d: [] };

    for (const ap of analysis.approaches) {
      const g = ap.g;
      for (const r of ap.groups) {
        const name = groupName(ap, r);
        lines.cap.push(`${name}: c = ${r.s.toFixed(0)} × ${fmt(g)} / ${fmt(C)} = <b>${r.c.toFixed(0)} veh/h</b>`);
        lines.vc.push(`${name}: X = ${fmt(r.v)} / ${r.c.toFixed(0)} = <b>${r.X.toFixed(2)}</b>`);
        lines.d1.push(`${name}: 0.5 × ${fmt(C)} × (1 − ${(g / C).toFixed(3)})² / (1 − ${Math.min(1, r.X).toFixed(2)} × ${(g / C).toFixed(3)}) = <b>${r.d1.toFixed(1)} s</b>`);
        lines.d2.push(`${name}: X = ${r.X.toFixed(2)}, c = ${r.c.toFixed(0)} → <b>${r.d2.toFixed(1)} s</b>`);
        lines.d.push(`${name}: ${r.d1.toFixed(1)} × 1 + ${r.d2.toFixed(1)} + 0 = <b>${r.d.toFixed(1)} s</b> (LOS ${r.los})`);
      }
    }
    el('fCapacity').innerHTML = lines.cap.join('<br>');
    el('fVC').innerHTML = lines.vc.join('<br>');
    el('fD1').innerHTML = lines.d1.join('<br>');
    el('fD2').innerHTML = `Using T = ${T} h, k = ${k}, I = ${I}:<br>` + lines.d2.join('<br>');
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
    const C = Signal.cycleLength(settings.phases);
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
        if (st.cycles >= 3 && st.failures === st.cycles) flag = { rank: 5, cls: 'bad', text: `${a.id} ${grp.id}: cycle failure every green, the queue never clears` };
        else if (r.X > 1) flag = { rank: 4, cls: 'bad', text: `${a.id} ${grp.id}: over capacity, demand exceeds what the green can serve` };
        else if (st.lastFailed) flag = { rank: 3, cls: 'bad', text: `${a.id} ${grp.id}: cycle failure last green, ${st.lastLeftOver} vehicle${st.lastLeftOver === 1 ? '' : 's'} left waiting` };
        else if (st.failures > 0) flag = { rank: 2, cls: 'warn', text: `${a.id} ${grp.id}: occasional cycle failures (${st.failures} so far)` };
        else if (st.cycles > 0) flag = { rank: 1, cls: 'ok', text: 'Every lane group clears every cycle' };
        else flag = { rank: 0, cls: 'warn', text: 'Waiting for the first green to finish…' };
        if (!worst || flag.rank > worst.rank) worst = flag;

        rows += `<tr class="${flag.cls === 'bad' ? 'fail' : ''}">
          <td><b>${grp.id}</b></td>
          <td class="opt">${fmt(r.v)} · ${r.c.toFixed(0)}</td>
          <td>${r.X.toFixed(2)}</td>
          <td>${r.d.toFixed(1)} · ${Number.isFinite(simDelay) ? simDelay.toFixed(1) : '–'}</td>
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
            <h3>${a.id} approach<span>${a.travel} · ${Lanes.layoutLabel(ap.lanes.length)} · sim ${Number.isFinite(apSim) ? apSim.toFixed(1) + ' s' : '–'} · HCM ${Number.isFinite(an.delay) ? an.delay.toFixed(1) + ' s' : '–'}</span></h3>
            ${losBadge(Performance.levelOfService(apSim, maxX), true)}
          </header>
          <div class="table-scroll">
            <table class="group-table">
              <thead><tr><th>Group</th><th class="opt">v · c<br>veh/h</th><th>v/c</th><th>Delay s<br>HCM · sim</th><th>LOS</th><th>Queue<br>now · max</th><th>Cycle<br>fails</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <p class="lane-use">${laneUse || 'Measured lane volumes appear after about a minute of simulated time.'}</p>
          <div class="flag ${worst.cls}">${worst.text}</div>
        </article>`;
    }
    el('perfGrid').innerHTML = html;

    const simI = simServed > 0 ? simDelaySum / simServed : NaN;
    const hcmI = analysis.delay;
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
    const planSettings = { ...settings, phases: phases.map((p) => ({ ...p })), demand: JSON.parse(JSON.stringify(settings.demand)) };
    const sim = Traffic.createSimulation(planSettings);
    const WARMUP = 600, RUN = 3600;
    for (let t = 1; t <= WARMUP; t++) Traffic.advance(sim, t);
    Traffic.resetStats(sim); // ignore the warm-up, when the intersection starts empty
    for (let t = WARMUP + 1; t <= WARMUP + RUN; t++) Traffic.advance(sim, t);

    const C = Signal.cycleLength(planSettings.phases);
    const an = Lanes.analyzeIntersection(planSettings);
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

  function renderComparison(before, after) {
    let html = `<thead><tr><th>Lane group</th><th>v/c (X)</th><th>Delay · HCM</th><th>LOS</th>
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
    const l1 = settings.startupLost;
    const phases = settings.phases;
    const critIds = r.critical.map((a) => a.id);
    const steps = [];

    steps.push({
      title: 'Flow ratio of each lane group',
      formula: 'y = v / s',
      body: r.groups.map((a) => {
        const isCrit = critIds.includes(a.id);
        return `<span class="${isCrit ? 'crit' : ''}">${a.id}: ${fmt(a.volume)} / ${a.satFlow.toFixed(0)} = ${a.y.toFixed(3)}${isCrit ? ' ← critical' : ''}</span>`;
      }).join('<br>') + '<br>s is each lane group’s adjusted saturation flow (see “lanes, turns and lane groups”). ' +
        'The critical lane group of each phase has the highest y; it needs the most green. ' +
        'Left-turn s depends on the timing, so it uses your current timing.',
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
            '<br>Both critical lane groups end up with about the same v/c.',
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

  renderLayoutLabels();
  renderDiagram();
  renderFormulas();
  renderPerformance();
  requestAnimationFrame(frame);
})();
