/*
 * actuated.js — Stage 9: actuated signal control.
 *
 * A fixed-time signal shows the same greens every cycle, busy or not. An
 * ACTUATED controller uses vehicle detectors (here: at the stop line) and
 * changes each green to fit the traffic that shows up:
 *
 *   Minimum green (G_min): every green lasts at least this long.
 *   Passage time (PT):     each vehicle crossing the detector keeps the green
 *                          going for PT more seconds (the "gap timer").
 *   GAP-OUT:               no vehicle for PT seconds → the green ends early.
 *   Maximum green (G_max): the green ends here even if cars keep coming (MAX-OUT).
 *   Skip:                  a left-turn phase with nobody waiting doesn't run.
 *   Recall:                through phases run every cycle (at least G_min),
 *                          even with nobody waiting ("minimum recall").
 *
 * REST IN GREEN (Stage 19, settings.rest = true): how most real sensor lights
 * work. The busier street keeps its green for as long as nobody else is
 * waiting. The first car (or push button) at a red is a CALL. It starts a
 * countdown: the green ends as soon as no car crosses for PT seconds, and at
 * the latest G_max seconds after the call.
 *
 * Rings and barriers work as in Stage 8. When the last phase of a ring is
 * done, it stays green ("rests") until the other ring is done too, then both
 * cross the barrier together.
 *
 * This file has two parts:
 *   1. Formulas that ESTIMATE the average green of each phase (used for the
 *      HCM numbers and shown in "The math: actuated control").
 *   2. The CONTROLLER that runs inside the simulation, cycle by cycle.
 */
const Actuated = (function () {
  /* ========================= 1. Formulas ========================= */

  // Chance that the gap between two random (Poisson) detector actuations is
  // longer than the passage time: P(gap > PT) = e^(−q·PT), q in veh/s.
  function gapOutProbability(q, PT) {
    return Math.exp(-q * PT);
  }

  /*
   * Expected time from when the queue has cleared until the green gaps out:
   *   E[ext] = (e^(q·PT) − 1) / q
   * Every gap shorter than PT restarts the gap timer; the green ends after the
   * first gap longer than PT. With no traffic (q → 0) this is just PT.
   */
  function expectedExtension(q, PT) {
    if (q <= 0) return PT;
    return (Math.exp(q * PT) - 1) / q;
  }

  /*
   * Time to serve the queue that built up during the red:
   *   g_s = v · r / (s − v)          (v, s in veh/h; r = red, s)
   * It's the same "queue clearing" formula used for oncoming traffic in Stage 7.
   */
  function queueServiceTime(v, s, r) {
    if (v <= 0) return 0;
    if (v >= s) return Infinity;
    return (v * r) / (s - v);
  }

  /*
   * Expected displayed green of one phase:
   *   G = l1 + g_s + E[ext],  kept between G_min and G_max
   * (start-up lost time, then the queue, then the extensions until a gap-out).
   */
  function phaseGreen({ v, s, r, q, PT, l1, Gmin, Gmax }) {
    const g_s = queueServiceTime(v, s, r);
    const ext = expectedExtension(q, PT);
    const raw = l1 + g_s + ext;
    let G = raw, limit = null;
    if (!(raw < Gmax)) { G = Gmax; limit = 'max'; }
    else if (raw < Gmin) { G = Gmin; limit = 'min'; }
    return { v, s, r, q, g_s, ext, raw, G, limit };
  }

  /*
   * Stage 10: expected green when pedestrians may push the button.
   *   P   = 1 − e^(−v_ped · r / 3600)   (someone arrived during the red)
   *   G_e = P · max(G, G_ped) + (1 − P) · G
   */
  function pedCallGreen(Gbase, Gped, vPed, r) {
    const P = 1 - Math.exp(-(vPed * r) / 3600);
    return { P, Gped, Gbase, G: P * Math.max(Gbase, Gped) + (1 - P) * Gbase };
  }

  // The lane group that needs the most green in phase p, and the flow that
  // actuates the phase's detectors.
  function phaseDemand(settings, analysis, p) {
    const ph = Signal.PHASES[p];
    const ap = analysis.approaches.find((a) => a.id === ph.approach);
    const d = settings.demand[ph.approach];
    if (ph.move === 'L') {
      // Green arrow: the left-turners that queued during the red, at s_prot.
      // With a flashing yellow arrow, the lefts the permitted green can serve
      // (c_perm) don't need the arrow: only the rest do (as in Webster's method).
      const v = ap.mode === 'protperm' ? Math.max(0, d.L - ap.left.c_perm) : d.L;
      return { group: `${ap.id} L`, v, s: ap.left.s_prot, qVph: v };
    }
    let best = null;
    for (const g of ap.groups) {
      if (g.id === 'L' && ap.mode !== 'permitted') continue; // has its own phase
      if (!best || g.v / g.s > best.v / best.s) best = { group: `${ap.id} ${g.id}`, v: g.v, s: g.s };
    }
    // Detectors of the through phase: through and right lanes, plus the left
    // lane when the left is permitted (then it has no phase of its own).
    best.qVph = d.T + d.R + (ap.mode === 'permitted' ? d.L : 0);
    return best;
  }

  /*
   * estimate(settings): average greens of an actuated signal.
   * The greens depend on the red (a longer red builds a longer queue), and the
   * red depends on the other greens. So we guess (start at the max greens),
   * work out every phase's green, rebuild the cycle, and repeat until the
   * numbers stop changing. Each round moves halfway to the new answer, which
   * keeps the guesses from bouncing back and forth.
   */
  function estimate(settings) {
    const PT = settings.passageTime;
    const l1 = settings.startupLost;
    const tm = JSON.parse(JSON.stringify(settings.timing));
    for (const p of Object.keys(tm)) tm[p].green = settings.timing[p].green; // start at G_max
    let rows = {}, plan = null, iterations = 0;
    for (iterations = 1; iterations <= 300; iterations++) {
      const s2 = { ...settings, timing: tm };
      plan = Signal.buildPlan(s2);
      const analysis = Lanes.analyzeIntersection(s2, plan);
      let change = 0;
      rows = {};
      for (const p of plan.order) {
        const dm = phaseDemand(settings, analysis, p);
        const r = plan.C - plan.phases[p].g;
        const row = phaseGreen({
          v: dm.v, s: dm.s, r, q: dm.qVph / 3600, PT, l1,
          Gmin: settings.timing[p].minGreen, Gmax: settings.timing[p].green,
        });
        rows[p] = { phase: p, label: plan.phases[p].label, group: dm.group, qVph: dm.qVph, C: plan.C, ...row };
        // Stage 10: someone who arrived at the crosswalk during the red pushes the
        // button, and the green is held to at least G_ped. Chance of a call
        // (Poisson): P = 1 − e^(−v_ped · r / 3600). Expected green:
        //   G_e = P · max(G, G_ped) + (1 − P) · G
        const cw = typeof Peds !== 'undefined' && settings.peds ? Peds.crosswalkOfPhase(p) : null;
        if (cw && settings.peds.volume[cw.id] > 0) {
          const pc = pedCallGreen(row.G, Peds.pedTiming(settings)[cw.id].Gped, settings.peds.volume[cw.id], r);
          rows[p].ped = { crosswalk: cw.id, vPed: settings.peds.volume[cw.id], ...pc };
          rows[p].G = pc.G;
        }
        const next = 0.5 * tm[p].green + 0.5 * rows[p].G;
        change = Math.max(change, Math.abs(next - tm[p].green));
        tm[p].green = next;
      }
      if (change < 1e-4) break;
    }
    const final = { ...settings, timing: tm };
    plan = Signal.buildPlan(final);
    return { settings: final, timing: tm, plan, C: plan.C, phases: rows, iterations };
  }

  /* ========================= 2. The controller ========================= */

  /*
   * createController(sim): runs inside the simulation. traffic.js asks it:
   *   windows[A].T / windows[A].L  — effective-green windows of approach A
   *     { open, close, end, protected, phase }. While a green is still on,
   *     close = end = Infinity: nobody knows yet when it will end.
   *   nextEventTime()  — the next moment the controller might change something
   *   step(t)          — make that change (end a green, start the next phase…)
   *   actuate(p, t)    — a vehicle crossed a detector of phase p at time t
   */
  const LEFT_CALL_DELAY = 15; // s, for a left-turner who may also turn in a gap
  function createController(sim) {
    const s = sim.settings;
    const ctrl = {
      barrier: 1,
      next: 2,              // the barrier after this one
      now: 0,               // the latest moment handled so far
      barrierStart: 0,
      cycleStart: 0,
      windows: {},
      pedWindows: { N: [], E: [], S: [], W: [] }, // WALK given to pedestrian calls (Stage 10)
      visit: [],            // windows opened during the current barrier
      history: [],          // { ring, phase, interval, start, end } for the diagram
      stats: null,
      rings: [1, 2].map((ring) => ({ ring, seq: [], idx: -1, phase: null, interval: 'done', start: 0 })),
    };
    for (const a of Signal.APPROACHES) ctrl.windows[a.id] = { T: [], L: [] };
    resetStats(ctrl);

    const approachSim = (id) => sim.approaches.find((x) => x.approach.id === id);

    // Is anyone waiting for phase p at time t? Through phases are on recall.
    function hasCall(p, t) {
      const ph = Signal.PHASES[p];
      if (ph.move === 'T') return true;
      const ap = approachSim(ph.approach);
      const lane = ap.lanes[0]; // the left-turn lane
      return lane.vehicles.some((v) => v.move === 'L' && v.depart === null && v.arrive <= t);
    }

    /* ---------- Rest in green (Stage 19) ---------- */

    // The busier street is the "main street": the light goes back to it when
    // the side street is done, and rests there.
    function mainBarrier() {
      const v = (ids) => ids.reduce((n, id) => n + s.demand[id].L + s.demand[id].T + s.demand[id].R, 0);
      return v(['N', 'S']) >= v(['E', 'W']) ? 1 : 2;
    }

    // When did someone start waiting for phase p? Infinity if nobody is.
    // (Cars already on their way have an arrival time a few seconds ahead.)
    function firstWaiting(p) {
      const ph = Signal.PHASES[p];
      const ap = approachSim(ph.approach);
      const mode = Signal.leftMode(s, ph.approach);
      const head = (lane) => { const v = lane.vehicles.find((x) => x.depart === null); return v ? v.arrive : Infinity; };
      // With a flashing yellow arrow a left-turner may still find a gap, so
      // their call only counts after a while (a "delay" detector).
      if (ph.move === 'L') return head(ap.lanes[0]) + (mode === 'protperm' ? LEFT_CALL_DELAY : 0);
      const lanes = mode === 'permitted' ? ap.lanes : ap.lanes.slice(1);
      const cw = typeof Peds !== 'undefined' && sim.peds ? Peds.crosswalkOfPhase(p) : null;
      return Math.min(cw ? Peds.firstCall(sim, cw.id) : Infinity, ...lanes.map(head));
    }

    const barrierCall = (b) => Math.min(...[1, 2].flatMap((ring) => Signal.ringSequence(s, ring, b).map(firstWaiting)));

    // The first call that the greens showing now can't serve.
    function conflictTime() {
      const other = 3 - ctrl.barrier;
      if (other === mainBarrier()) return ctrl.barrierStart; // the main street always wants its green back
      let c = barrierCall(other);
      for (const ring of ctrl.rings) {
        ring.seq.forEach((p, k) => {
          if (k < ring.idx || (k > ring.idx && Signal.PHASES[p].move === 'L')) c = Math.min(c, firstWaiting(p));
        });
      }
      return c;
    }

    const rests = (ring) => !!s.rest && Signal.PHASES[ring.phase].move === 'T';

    // The countdown: the latest moment this green can end.
    function latestEnd(ring) {
      if (!rests(ring)) return ring.maxEnd;
      const call = Math.max(conflictTime(), ring.greenStart);
      return Math.max(ring.minEnd, call + s.timing[ring.phase].green);
    }

    // Resting with nobody else waiting, and someone pushes the button for the
    // crosswalk beside this green: show WALK again without a red.
    function walkAgainTime(ring) {
      if (ring.interval !== 'green' || !rests(ring) || !sim.peds) return Infinity;
      const cw = Peds.crosswalkOfPhase(ring.phase);
      if (!cw) return Infinity;
      const t = Math.max(Peds.firstCall(sim, cw.id), ring.greenStart, ring.ped ? ring.ped.fdwEnd : 0);
      return t < conflictTime() ? t : Infinity;
    }

    function giveWalk(ring, t) {
      const cw = Peds.crosswalkOfPhase(ring.phase);
      const pt = Peds.pedTiming(s)[cw.id];
      const w = { open: t, close: t + s.peds.walk, fdwEnd: t + s.peds.walk + pt.FDW };
      ctrl.pedWindows[cw.id].push(w);
      ring.ped = w;
      ring.minEnd = Math.max(ring.minEnd, t + pt.Gped);
      ring.maxEnd = Math.max(ring.maxEnd, t + pt.Gped);
      ctrl.stats.phases[ring.phase].pedCalls++;
    }

    function startBarrier(t, b) {
      ctrl.barrier = b;
      ctrl.barrierStart = t;
      ctrl.visit = [];
      if (b === 1) {
        if (t > 0) { ctrl.stats.cycles++; ctrl.stats.cycleTotal += t - ctrl.cycleStart; }
        ctrl.cycleStart = t;
      }
      // Forget windows that ended long ago
      for (const id of Object.keys(ctrl.windows)) {
        for (const k of ['T', 'L']) ctrl.windows[id][k] = ctrl.windows[id][k].filter((w) => w.end > t - 400);
      }
      for (const id of Object.keys(ctrl.pedWindows)) ctrl.pedWindows[id] = ctrl.pedWindows[id].filter((w) => w.fdwEnd > t - 400);
      for (const ring of ctrl.rings) {
        ring.seq = Signal.ringSequence(s, ring.ring, b);
        const first = nextWithCall(ring, -1, t);
        startGreen(ring, first, t);
      }
    }

    // Next phase in this ring (after index i) that has a call. The through
    // phase always has one (recall), so a ring always has something to run.
    function nextWithCall(ring, i, t) {
      for (let k = i + 1; k < ring.seq.length; k++) {
        const p = ring.seq[k];
        if (hasCall(p, t)) return k;
        ctrl.stats.phases[p].skips++;
      }
      return null;
    }

    function startGreen(ring, idx, t) {
      const p = ring.seq[idx];
      const tm = s.timing[p];
      const ph = Signal.PHASES[p];
      Object.assign(ring, {
        idx, phase: p, interval: 'green', start: t, greenStart: t,
        minEnd: t + tm.minGreen, maxEnd: t + tm.green, lastAct: -Infinity,
        ready: false, reason: null, nextIdx: null, ped: null,
      });
      // Stage 10: someone pushed the button at this phase's crosswalk → give WALK
      // now, then flashing DON'T WALK. The green lasts at least G_ped, even past
      // the maximum green (pedestrian timing is never cut short).
      const cw = typeof Peds !== 'undefined' && sim.peds ? Peds.crosswalkOfPhase(p) : null;
      if (cw && Peds.hasCall(sim, cw.id, t)) giveWalk(ring, t);
      const w = { open: t + s.startupLost, close: Infinity, end: Infinity, protected: ph.move === 'L', phase: p };
      ring.window = w;
      const lists = ctrl.windows[ph.approach];
      if (ph.move === 'L') lists.L.push(w);
      else {
        lists.T.push(w);
        // A permitted (or flashing-yellow-arrow) left turns on the through green
        if (Signal.leftMode(s, ph.approach) !== 'protected') lists.L.push(w);
      }
      ctrl.visit.push({ approach: ph.approach, move: ph.move, w });
      ctrl.history.push({ ring: ring.ring, phase: p, interval: 'green', start: t, end: null });
    }

    // When will this ring's green gap out or max out, if nothing else crosses?
    function greenEndTime(ring) {
      const quiet = Math.max(ring.minEnd, ring.lastAct + s.passageTime);
      if (!rests(ring)) return Math.min(ring.maxEnd, quiet);
      return Math.min(latestEnd(ring), Math.max(quiet, conflictTime())); // no call: never
    }

    function ringEventTime(ring) {
      if (ring.interval === 'green') return ring.ready ? Infinity : greenEndTime(ring);
      if (ring.interval === 'yellow') return ring.start + s.timing[ring.phase].yellow;
      if (ring.interval === 'allRed') return ring.start + s.timing[ring.phase].allRed;
      return Infinity; // 'done': waiting at the barrier for the other ring
    }

    function nextEventTime() {
      let next = Math.min(...ctrl.rings.map(ringEventTime));
      if (s.rest) {
        next = Math.min(next, ...ctrl.rings.map(walkAgainTime));
        if (ctrl.rings.every((r) => r.interval === 'green' && r.ready)) next = Math.min(next, conflictTime());
        next = Math.max(next, sim.time, ctrl.now); // never in the past
      }
      return next;
    }

    function endHistory(ring, t) {
      for (let k = ctrl.history.length - 1; k >= 0; k--) {
        const h = ctrl.history[k];
        if (h.ring === ring.ring && h.end === null) { h.end = t; break; }
      }
    }

    // End the green: yellow starts now. The window's close and end become known.
    function terminate(ring, t) {
      const p = ring.phase;
      const tm = s.timing[p];
      const w = ring.window;
      w.close = t + Math.min(s.yellowUsed, tm.yellow);
      w.end = t + tm.yellow + tm.allRed;
      const st = ctrl.stats.phases[p];
      st.runs++;
      st.green += t - ring.greenStart;
      if (ring.reason === 'max') st.maxOuts++;
      else if (ring.reason === 'ped') st.pedHolds++;
      else st.gapOuts++;
      endHistory(ring, t);
      ring.interval = 'yellow';
      ring.start = t;
      ctrl.history.push({ ring: ring.ring, phase: p, interval: 'yellow', start: t, end: null });
    }

    // Both rings are ready: end both greens together and record each lane
    // group's service (for the cycle-failure check).
    function crossBarrier(t) {
      for (const ring of ctrl.rings) terminate(ring, t);
      for (const ap of sim.approaches) {
        for (const g of ap.groups) {
          const ws = ctrl.visit.filter((x) => x.approach === ap.approach.id &&
            (g.id === 'L' ? ctrl.windows[x.approach].L.includes(x.w) : x.move === 'T')).map((x) => x.w);
          if (!ws.length) continue;
          g.spans.push(Traffic.serviceSpan(ws));
        }
      }
    }

    function step(t) {
      ctrl.now = Math.max(ctrl.now, t);
      for (const ring of ctrl.rings) {
        if (s.rest && walkAgainTime(ring) <= t + 1e-9) giveWalk(ring, t);
        if (ringEventTime(ring) > t + 1e-9) continue;
        if (ring.interval === 'green') {
          // Max-out if the gap timer (or the minimum) would have run past the maximum.
          const latest = latestEnd(ring);
          ring.reason = Math.max(ring.minEnd, ring.lastAct + s.passageTime) >= latest - 1e-9 ? 'max' : 'gap';
          // Kept green past G_max only because pedestrians needed the time: 'ped'.
          if (ring.ped && !rests(ring) && t > ring.greenStart + s.timing[ring.phase].green + 1e-9) ring.reason = 'ped';
          if (ring.ped && rests(ring) && t > conflictTime() + s.timing[ring.phase].green + 1e-9) ring.reason = 'ped';
          const next = nextWithCall(ring, ring.idx, t);
          if (next !== null) { ring.nextIdx = next; terminate(ring, t); }
          else ring.ready = true; // last phase of the ring: rest in green
        } else if (ring.interval === 'yellow') {
          endHistory(ring, t);
          ring.interval = 'allRed';
          ring.start = t;
          ctrl.history.push({ ring: ring.ring, phase: ring.phase, interval: 'allRed', start: t, end: null });
        } else if (ring.interval === 'allRed') {
          endHistory(ring, t);
          if (ring.nextIdx !== null) startGreen(ring, ring.nextIdx, t);
          else { ring.interval = 'done'; ring.start = t; }
        }
      }
      if (ctrl.rings.every((r) => r.interval === 'green' && r.ready) && (!s.rest || conflictTime() <= t + 1e-9)) {
        // Resting: if only a left-turner on this same street is waiting, run this street again.
        const other = 3 - ctrl.barrier;
        ctrl.next = !s.rest || other === mainBarrier() || barrierCall(other) <= t + 1e-9 ? other : ctrl.barrier;
        crossBarrier(t);
      }
      if (ctrl.rings.every((r) => r.interval === 'done')) startBarrier(t, ctrl.next);
      // Keep the history short (about the last 10 minutes)
      if (ctrl.history.length > 400) ctrl.history.splice(0, ctrl.history.length - 300);
    }

    // A vehicle crossed the stop-line detector of phase p while it was green.
    function actuate(p, t) {
      const ring = ctrl.rings.find((r) => r.phase === p && r.interval === 'green');
      if (!ring) return;
      ctrl.now = Math.max(ctrl.now, t);
      ring.lastAct = Math.max(ring.lastAct, t);
      ctrl.stats.phases[p].actuations++;
    }

    /*
     * The longest side A could still have to wait for its (straight) green, in
     * seconds: every green ahead of it runs to its limit. Usually it comes
     * sooner. 0 = green now, null = nothing has started the countdown.
     */
    function longestWait(A, t) {
      const p = Number(Object.keys(Signal.PHASES).find((k) => Signal.PHASES[k].approach === A && Signal.PHASES[k].move === 'T'));
      const change = (q) => s.timing[q].yellow + s.timing[q].allRed;
      const full = (q) => s.timing[q].green + change(q);
      const waits = ctrl.rings.map((ring) => {
        if (ring.phase === p && ring.interval === 'green') return { hit: 0 };
        let left = 0;
        if (ring.interval === 'green') left = (ring.ready ? 0 : Math.max(0, latestEnd(ring) - t)) + change(ring.phase);
        else if (ring.interval === 'yellow') left = ring.start + change(ring.phase) - t;
        else if (ring.interval === 'allRed') left = ring.start + s.timing[ring.phase].allRed - t;
        // Phases still to come in this ring before the barrier
        const from = ring.interval === 'done' || ring.ready ? ring.seq.length : ring.interval === 'green' ? ring.idx + 1 : ring.nextIdx === null ? ring.seq.length : ring.nextIdx;
        for (let k = from; k < ring.seq.length; k++) {
          if (ring.seq[k] === p) return { hit: left };
          if (hasCall(ring.seq[k], t)) left += full(ring.seq[k]);
        }
        return { left };
      });
      const hit = waits.find((w) => w.hit !== undefined);
      let wait;
      if (hit) wait = hit.hit;
      else {
        wait = Math.max(...waits.map((w) => w.left));
        const ph = [1, 2].map((r) => Signal.ringSequence(s, r, 3 - ctrl.barrier)).find((seq) => seq.includes(p));
        if (!ph) return null; // its turn on this street has just passed
        for (const q of ph.slice(0, ph.indexOf(p))) if (hasCall(q, t)) wait += full(q);
      }
      return Number.isFinite(wait) ? wait : null;
    }

    // What each ring is showing right now (for the drawing and the status box).
    function view(t) {
      const intervalOf = (p) => {
        const r = ctrl.rings.find((x) => x.phase === p && x.interval !== 'done');
        return r ? r.interval : 'red';
      };
      const indications = {};
      for (const a of Signal.APPROACHES) indications[a.id] = Signal.indicationsFrom(Signal.leftMode(s, a.id), a.id, intervalOf);
      return {
        actuated: true,
        barrier: ctrl.barrier,
        timeInCycle: t - ctrl.cycleStart,
        rest: !!s.rest,
        callAt: s.rest ? conflictTime() : null, // when the countdown started (in the future or Infinity: it hasn't)
        toGreen: Object.fromEntries(Signal.APPROACHES.map((a) => [a.id, longestWait(a.id, t)])),
        rings: ctrl.rings.map((r) => {
          const tm = r.phase ? s.timing[r.phase] : null;
          const elapsed = t - r.start;
          const interval = r.interval === 'done' ? 'allRed' : r.interval;
          let remaining = NaN;
          if (r.interval === 'yellow') remaining = tm.yellow - elapsed;
          else if (r.interval === 'allRed') remaining = tm.allRed - elapsed;
          return {
            phase: r.phase, interval, elapsed, remaining, ready: r.ready,
            minLeft: r.interval === 'green' ? Math.max(0, r.minEnd - t) : 0,
            gapLeft: r.interval === 'green' ? Math.max(0, r.lastAct + s.passageTime - t) : 0,
            maxLeft: r.interval === 'green' ? Math.max(0, latestEnd(r) - t) : 0,
          };
        }),
        indications,
      };
    }

    Object.assign(ctrl, { nextEventTime, step, actuate, view, hasCall, resetStats: () => resetStats(ctrl) });
    startBarrier(0, 1);
    return ctrl;
  }

  function resetStats(ctrl) {
    ctrl.stats = { cycles: 0, cycleTotal: 0, phases: {} };
    for (let p = 1; p <= 8; p++) ctrl.stats.phases[p] = { runs: 0, green: 0, gapOuts: 0, maxOuts: 0, skips: 0, actuations: 0, pedCalls: 0, pedHolds: 0 };
  }

  return {
    gapOutProbability, expectedExtension, queueServiceTime, phaseGreen, pedCallGreen, phaseDemand, estimate,
    createController,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Actuated;
