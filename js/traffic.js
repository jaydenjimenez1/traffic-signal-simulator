/*
 * traffic.js — the traffic model: vehicles arriving, queuing, and leaving.
 *
 * Like signal.js, this file is pure math with no drawing, so it can be tested
 * on its own. draw.js reads this model's vehicles to animate them.
 *
 * MODEL IN ONE PARAGRAPH
 * Each approach has 1–4 lanes (see lanes.js for which movements each lane
 * allows). Left, through and right vehicles reach the stop line at random
 * times (a Poisson process per movement) and pick the allowed lane with the
 * shortest line. Each lane is its own first-come, first-served queue.
 * Vehicles can cross the stop line only during the "effective green": it
 * starts l1 seconds after the green comes on (start-up lost time) and ends
 * e seconds into the yellow. A through vehicle follows the one ahead by the
 * saturation headway h = 3600/s; a right-turner by E_R·h (it slows to turn).
 * A left-turner on a green ARROW (protected) follows the car ahead by
 * E_LP·h without yielding. A left-turner on a plain green is PERMITTED: it waits until the next
 * oncoming through/right vehicle is at least t_c seconds away, follows
 * another left-turner by t_f seconds, and up to 2 waiting left-turners
 * ("sneakers") clear at the end of the green, after the oncoming flow stops.
 *
 * Every vehicle's crossing time is calculated exactly, not rounded to animation
 * frames, so the results don't depend on how fast your computer is.
 */
const Traffic = (function () {
  /*
   * A seeded random-number generator ("mulberry32").
   * Math.random() gives different numbers on every run. A seeded generator
   * produces the same "random" sequence every time from the same seed. That
   * lets us replay exactly the same traffic, which is useful for comparing
   * timing plans fairly (Stage 4) and for testing (Stage 5).
   * Returns numbers in [0, 1).
   */
  function makeRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /*
   * Poisson arrivals: the number of arrivals in any period is random, but the
   * average rate is λ vehicles per second. A Poisson process has one handy
   * property: the gaps between arrivals follow an exponential distribution.
   * So to generate arrivals we only need to draw random gaps:
   *     gap = −ln(1 − U) / λ,   where U is a uniform random number in [0, 1)
   */
  function arrivalRatePerSecond(volumeVph) {
    return volumeVph / 3600;
  }
  function randomGap(volumeVph, random) {
    const lambda = arrivalRatePerSecond(volumeVph);
    if (lambda <= 0) return Infinity; // no traffic: next arrival is "never"
    return -Math.log(1 - random()) / lambda;
  }

  // Saturation headway: seconds between queued vehicles crossing the stop line.
  function saturationHeadway(satFlowVphpl) {
    return 3600 / satFlowVphpl;
  }

  // The part of the yellow that drivers actually use can't exceed the yellow.
  function yellowUsed(phase, settings) {
    return Math.min(settings.yellowUsed, phase.yellow);
  }

  // Effective green: g = G − l1 + e
  function effectiveGreen(phase, settings) {
    return phase.green - settings.startupLost + yellowUsed(phase, settings);
  }

  /*
   * Stage 8: every movement has one or more effective-green WINDOWS per
   * cycle, from Signal.buildPlan: { open, close, end } in seconds from the
   * start of the cycle. These helpers turn them into real times.
   */

  // The earliest moment at or after `time` that is inside one of the windows.
  function nextDischargeTime(windows, C, time) {
    let best = Infinity;
    const base = Math.floor(time / C) * C;
    for (let k = -1; k <= 2; k++) {
      for (const w of windows) {
        const open = base + k * C + w.open, close = base + k * C + w.close;
        if (close <= time) continue;
        const t = Math.max(time, open);
        if (t < close && t < best) best = t;
      }
    }
    return best;
  }

  // Real-time copies of the windows whose phase ends after `time`, in order.
  function windowsAfter(windows, C, time, count = 4) {
    const list = [];
    const base = Math.floor(time / C) * C;
    for (let k = -1; k <= 2; k++) {
      for (const w of windows) {
        const shift = base + k * C;
        if (w.end + shift > time) list.push({ ...w, open: w.open + shift, close: w.close + shift, end: w.end + shift });
      }
    }
    list.sort((x, y) => x.open - y.open);
    return list.slice(0, count);
  }

  // A lane group's service in one cycle: from its first window opening to
  // its last window ending (used to check for cycle failures).
  function serviceSpan(windows) {
    return {
      open: Math.min(...windows.map((w) => w.open)),
      close: Math.max(...windows.map((w) => w.close)),
      end: Math.max(...windows.map((w) => w.end)),
    };
  }

  // The first occurrence of a span whose green closes after `time`.
  function spanAfter(span, C, time) {
    let shift = Math.floor(time / C) * C - C;
    for (let k = 0; k < 4; k++) {
      if (span.close + shift > time) return { open: span.open + shift, close: span.close + shift, end: span.end + shift };
      shift += C;
    }
    return { open: Infinity, close: Infinity, end: Infinity };
  }

  // Seconds between this vehicle and the one ahead of it in its lane.
  function headwayFor(move, settings, isProtected = false) {
    const h = saturationHeadway(settings.satFlow);
    if (move === 'R') return Lanes.E_R * h;   // slows down to turn
    if (move === 'L') return isProtected ? Lanes.E_LP * h : Lanes.FOLLOW_UP; // green arrow : permitted t_f
    return h;
  }

  // Vehicles must be created at least t_c ahead, so a left-turner can "see"
  // whether an oncoming vehicle will arrive during its gap.
  function lookaheadFor(settings) {
    return Math.max(settings.lookahead, Lanes.CRITICAL_GAP + 0.5);
  }

  // Fresh performance counters for one lane group.
  function emptyStats() {
    return {
      served: 0,        // vehicles that crossed the stop line
      totalDelay: 0,    // sum of their delays, s
      cycles: 0,        // effective greens evaluated
      failures: 0,      // ...of which ended with a vehicle left over (cycle failure)
      lastFailed: false,
      lastLeftOver: 0,  // vehicles left over at the end of the most recent green
      maxQueue: 0,      // largest queue seen at the start of a green
    };
  }

  /*
   * createSimulation(settings)
   * settings = {
   *   timing,        // { 1: {green, yellow, allRed}, ... 8: ... } NEMA phase times
   *   leftTurns,     // { N: { mode: 'permitted'|'protected'|'protperm', lag: false }, ... }
   *   demand,        // { N: { lanes: 2, L: 80, T: 500, R: 60 }, ... } (volumes in veh/h)
   *   satFlow,       // base saturation flow rate s0, veh/h/lane
   *   startupLost,   // start-up lost time l1, s
   *   yellowUsed,    // extension of effective green into the yellow e, s
   *   lookahead,     // s: create vehicles this far ahead so they can be drawn driving in
   *   seed,          // random seed
   * }
   */
  const STREAM_ORDER = ['T', 'L', 'R']; // T first keeps Stage 1–6 seeds for through traffic

  function createSimulation(settings) {
    const sim = { time: 0, statsStart: 0, settings, nextId: 1, approaches: [], plan: Signal.buildPlan(settings) };
    Signal.APPROACHES.forEach((approach, index) => {
      const d = settings.demand[approach.id];
      const lay = Lanes.layout(d.lanes);
      const ap = {
        approach,
        layout: lay,
        lanes: lay.lanes.map((l, i) => ({
          index: i,
          moves: l.moves,
          vehicles: [],           // in arrival order (first in, first out)
          lastDeparture: -Infinity,
          sneakWindow: null,      // which green the sneaker count belongs to
          sneaked: 0,
          served: 0,              // vehicles served since the stats were reset
        })),
        groups: lay.groups.map((g) => ({
          id: g.id,
          moves: g.moves,
          lanes: g.lanes,
          window: null,      // fixed-time: the next service span to check for cycle failure
          spans: [],         // actuated: finished service spans still to check
          stats: emptyStats(),
        })),
        streams: {},
        lastConflictDeparture: -Infinity, // last through/right vehicle to cross (opposes lefts)
      };
      for (const g of ap.groups) for (const i of g.lanes) ap.lanes[i].group = g;
      // Each movement of each approach gets its own random stream, so
      // changing one volume doesn't reshuffle the other traffic.
      STREAM_ORDER.forEach((m, k) => {
        const random = makeRandom(settings.seed + 1000 * (index + 1) + 100 * k);
        ap.streams[m] = { random, next: randomGap(d[m], random) };
      });
      sim.approaches.push(ap);
    });
    for (const ap of sim.approaches) {
      ap.opposite = sim.approaches.find((o) => o.approach.id === Lanes.OPPOSITE[ap.approach.id]);
      for (const g of ap.groups) g.window = spanAfter(groupSpan(sim, ap, g), sim.plan.C, 0);
    }
    // Stage 10: pedestrians at the four crosswalks (if settings.peds is set).
    sim.peds = typeof Peds !== 'undefined' ? Peds.createPedSim(sim) : null;
    // Stage 9: an actuated controller decides the greens as the traffic comes.
    if (isActuated(settings)) sim.ctrl = Actuated.createController(sim);
    return sim;
  }

  function isActuated(settings) {
    return settings.control === 'actuated';
  }

  /*
   * Effective-green windows of an approach's through ('T') or left ('L')
   * movement that haven't ended by `time`, in order.
   * Fixed-time: worked out from the repeating timing plan.
   * Actuated: the windows the controller has opened so far. The current
   * green's close is Infinity until the controller ends it.
   */
  function windowsFor(sim, ap, kind, time) {
    if (sim.ctrl) return sim.ctrl.windows[ap.approach.id][kind].filter((w) => w.end > time);
    return windowsAfter(sim.plan.movements[ap.approach.id][kind], sim.plan.C, time);
  }

  // The earliest moment at or after `time` inside one of `windows`, and which window.
  function firstOpen(windows, time) {
    let best = { time: Infinity, w: null };
    for (const w of windows) {
      if (w.close <= time) continue;
      const t = Math.max(time, w.open);
      if (t < w.close && t < best.time) best = { time: t, w };
    }
    return best;
  }

  // Call when a movement's volume changes. Poisson arrivals are "memoryless",
  // so we simply draw a fresh gap from the point already generated up to.
  function volumeChanged(sim, approachId, move) {
    const ap = sim.approaches.find((a) => a.approach.id === approachId);
    const horizon = sim.time + lookaheadFor(sim.settings);
    const st = ap.streams[move];
    st.next = horizon + randomGap(sim.settings.demand[approachId][move], st.random);
  }

  // Start measuring again from now (called whenever an input changes, so the
  // stats always describe the current settings). Vehicles stay where they are.
  // The timing plan is rebuilt here too, so new phase times apply at once.
  function resetStats(sim) {
    sim.statsStart = sim.time;
    sim.plan = Signal.buildPlan(sim.settings);
    for (const ap of sim.approaches) {
      for (const lane of ap.lanes) lane.served = 0;
      for (const g of ap.groups) {
        g.stats = emptyStats();
        g.window = spanAfter(groupSpan(sim, ap, g), sim.plan.C, sim.time);
      }
    }
    if (sim.ctrl) sim.ctrl.resetStats();
    if (sim.peds) Peds.resetStats(sim);
  }

  // Windows a lane group is served in: left-turn windows for the left lane,
  // through windows otherwise (a shared lane moves on the through green).
  function groupWindows(sim, ap, group) {
    const mv = sim.plan.movements[ap.approach.id];
    return group.id === 'L' ? mv.L : mv.T;
  }
  function groupSpan(sim, ap, group) {
    return serviceSpan(groupWindows(sim, ap, group));
  }

  // ---------- Lanes ----------
  function waitingIn(lane) {
    let n = 0;
    for (const v of lane.vehicles) if (v.depart === null) n++;
    return n;
  }

  // Drivers pick the allowed lane with the fewest vehicles still to cross
  // (ties: the lane nearer the center, away from right-turners).
  function chooseLane(ap, move) {
    let best = null, bestCount = Infinity;
    for (const lane of ap.lanes) {
      if (!lane.moves.includes(move)) continue;
      const n = waitingIn(lane);
      if (n < bestCount) { best = lane; bestCount = n; }
    }
    return best;
  }

  function headOf(lane) {
    for (const v of lane.vehicles) if (v.depart === null) return v;
    return null;
  }

  // ---------- When can the vehicle at the front of a lane cross? ----------
  // Through and right: no earlier than its arrival, one headway after the
  // vehicle ahead, and inside an effective green.
  function straightCandidate(sim, ap, lane, v) {
    const earliest = Math.max(v.arrive, lane.lastDeparture + headwayFor(v.move, sim.settings));
    return firstOpen(windowsFor(sim, ap, 'T', earliest), earliest);
  }

  // The next moment an oncoming through/right vehicle will cross.
  // (A lane whose front vehicle is turning left doesn't oppose: opposing
  // left-turners pass in front of each other.)
  function nextConflict(sim, opp) {
    let m = Infinity;
    for (const lane of opp.lanes) {
      const head = headOf(lane);
      if (!head || head.move === 'L') continue;
      m = Math.min(m, straightCandidate(sim, opp, lane, head).time);
    }
    return m;
  }

  const EPS = 1e-6;

  /*
   * Left turn. Looks at the next few left-turn windows (green arrow and/or
   * permitted green) and returns the earliest possible crossing:
   *   { time } when the turn is possible, or
   *   { time, provisional: true } meaning "not before this oncoming vehicle
   *   has gone; ask again after it". The event loop always handles the
   *   oncoming vehicle first, because its time is smaller.
   */
  function leftCandidate(sim, ap, lane, v) {
    const s = sim.settings;
    const wins = windowsFor(sim, ap, 'L', Math.max(v.arrive, lane.lastDeparture));
    let best = { time: Infinity };
    const better = (c) => { if (c.time < best.time) best = c; };
    for (const w of wins) {
      if (w.protected) {
        // Green arrow: no need to yield. Follows the car ahead by E_LP · h.
        const earliest = Math.max(v.arrive, lane.lastDeparture + headwayFor('L', s, true));
        const tau = Math.max(earliest, w.open);
        if (tau < w.close) better({ time: tau, w });
        continue;
      }
      // Permitted: wait for a gap of t_c before the next oncoming vehicle.
      const earliest = Math.max(v.arrive, lane.lastDeparture + headwayFor('L', s), ap.opposite.lastConflictDeparture);
      const tau = Math.max(earliest, w.open);
      if (tau < w.close) {
        // nextConflict already respects the oncoming green, so a vehicle that
        // must wait for the next cycle is far away and doesn't block the turn.
        const m = nextConflict(sim, ap.opposite);
        if (m < tau + Lanes.CRITICAL_GAP) better({ time: Math.max(m, tau) + EPS, provisional: true });
        else better({ time: tau, w });
        continue;
      }
      // End of the permitted green: a left-turner that was already waiting may
      // "sneak" through while the oncoming flow has stopped (at most 2 per lane
      // per cycle). Only if the oncoming green has ended too: if it keeps
      // going (a lagging left on the other side), sneaking would turn across
      // moving traffic. Engineers call that the "yellow trap".
      const sneaksUsed = lane.sneakWindow === w.open ? lane.sneaked : 0;
      if (sneakAllowed(sim, ap, w) && v.arrive < w.close && sneaksUsed < Lanes.SNEAKERS && tau < w.end) {
        better({ time: tau, sneak: w.open, w });
      }
    }
    return best;
  }

  // Sneakers need the oncoming through green to end no later than this one:
  // no oncoming window may still be open after ours closes.
  function sneakAllowed(sim, ap, w) {
    for (const o of windowsFor(sim, ap.opposite, 'T', w.open - EPS)) {
      if (o.open < w.close + EPS && o.close > w.close + EPS) return false;
    }
    return true;
  }

  function candidateFor(sim, ap, lane, v) {
    return v.move === 'L' ? leftCandidate(sim, ap, lane, v) : straightCandidate(sim, ap, lane, v);
  }

  /*
   * For the animation only: when the front vehicle of a lane is expected to
   * cross the stop line, or null if that isn't known yet (red, or a left-turner
   * still waiting for a gap). It only reads the model, it changes nothing.
   */
  function nextCrossing(sim, ap, lane) {
    const v = headOf(lane);
    if (!v) return null;
    const c = candidateFor(sim, ap, lane, v);
    return c.provisional || !Number.isFinite(c.time) ? null : c.time;
  }

  /*
   * checkGreenWindow: runs once per phase, after the phase ends.
   *
   * CYCLE FAILURE: some vehicle that was already waiting when the
   * effective green began is STILL waiting when the phase ends, so it has
   * to sit through another red. That is a sign the lane group can't keep up.
   */
  function checkGreenWindow(ap, group, w) {
    let waitingAtStart = 0;
    let leftOver = 0;
    for (const i of group.lanes) {
      for (const v of ap.lanes[i].vehicles) {
        if (v.arrive > w.open) break; // arrived after the green began (list is in arrival order)
        const waitingAtOpen = v.depart === null || v.depart >= w.open;
        if (!waitingAtOpen) continue;
        waitingAtStart++;
        if (v.depart === null || v.depart >= w.end) leftOver++;
      }
    }
    const st = group.stats;
    st.cycles++;
    st.lastLeftOver = leftOver;
    st.lastFailed = leftOver > 0;
    if (leftOver > 0) st.failures++;
    st.maxQueue = Math.max(st.maxQueue, waitingAtStart);
  }

  /*
   * advance(sim, newTime): move the model forward to newTime.
   */
  function advance(sim, newTime) {
    const s = sim.settings;
    const horizon = newTime + lookaheadFor(s);
    // Pedestrians who reach the curb by newTime (an actuated controller may
    // need to know about them when it starts a green).
    if (sim.peds) Peds.generate(sim, newTime);

    // 1) Create vehicles that will reach the stop line before the horizon,
    //    in time order across the three movements, each in its chosen lane.
    for (const ap of sim.approaches) {
      const d = s.demand[ap.approach.id];
      while (true) {
        let m = null;
        for (const move of STREAM_ORDER) {
          if (ap.streams[move].next <= horizon && (m === null || ap.streams[move].next < ap.streams[m].next)) m = move;
        }
        if (m === null) break;
        const st = ap.streams[m];
        const lane = chooseLane(ap, m);
        lane.vehicles.push({ id: sim.nextId++, arrive: st.next, depart: null, move: m, lane: lane.index });
        st.next += randomGap(d[m], st.random);
      }
    }

    // 2) Let vehicles cross in time order. Each round, find the front vehicle
    //    (in any lane) that can cross soonest; if that's before newTime, it goes.
    //    Doing it in time order matters for left-turners, which react to
    //    oncoming vehicles in other lanes.
    //    With actuated control, the controller's own events (a green ending,
    //    the next phase starting) are mixed into the same time order.
    while (true) {
      let best = null;
      for (const ap of sim.approaches) {
        for (const lane of ap.lanes) {
          const v = headOf(lane);
          if (!v) continue;
          const c = candidateFor(sim, ap, lane, v);
          if (best === null || c.time < best.c.time) best = { c, ap, lane, v };
        }
      }
      if (sim.ctrl) {
        const evt = sim.ctrl.nextEventTime();
        if (evt <= newTime && (!best || best.c.time >= evt)) { sim.ctrl.step(evt); continue; }
      }
      if (!best || best.c.time > newTime || best.c.provisional) break;
      const { c, ap, lane, v } = best;
      v.depart = c.time;
      lane.lastDeparture = c.time;
      lane.served++;
      if (v.move !== 'L') ap.lastConflictDeparture = Math.max(ap.lastConflictDeparture, c.time);
      if (c.sneak !== undefined) {
        if (lane.sneakWindow !== c.sneak) { lane.sneakWindow = c.sneak; lane.sneaked = 0; }
        lane.sneaked++;
      }
      const st = lane.group.stats;
      st.served++;
      st.totalDelay += c.time - v.arrive; // delay = time spent waiting
      // Actuated: crossing the stop-line detector during a green extends it.
      // A left in a permitted window only counts when the left has no phase of its own.
      if (sim.ctrl && c.w && c.w.close === Infinity) {
        if (c.w.protected || v.move !== 'L' || Signal.leftMode(s, ap.approach.id) === 'permitted') sim.ctrl.actuate(c.w.phase, c.time);
      }
    }

    // 3) Check every phase that ended by now for cycle failure, per lane group.
    for (const ap of sim.approaches) {
      for (const g of ap.groups) {
        if (sim.ctrl) {
          while (g.spans.length && g.spans[0].end <= newTime) checkGreenWindow(ap, g, g.spans.shift());
        } else {
          while (g.window.end <= newTime) {
            checkGreenWindow(ap, g, g.window);
            g.window = spanAfter(groupSpan(sim, ap, g), sim.plan.C, g.window.close);
          }
        }
      }
      // 4) Forget vehicles that left a while ago (they've driven off screen),
      //    but keep any that the next cycle-failure check still needs.
      for (const lane of ap.lanes) {
        const open = sim.ctrl ? Math.min(lane.group.spans.length ? lane.group.spans[0].open : Infinity, Math.max(sim.ctrl.barrierStart - 200, newTime - 600)) // a resting green can last a long time
          : lane.group.window.open;
        lane.vehicles = lane.vehicles.filter((v) =>
          v.depart === null || v.depart >= open || newTime - v.depart < 30);
      }
    }
    // 5) Pedestrians step off the curb on WALK.
    if (sim.peds) Peds.advance(sim, newTime);
    sim.time = newTime;
  }

  // Queue = vehicles that have reached the stop line but not yet crossed it.
  function laneQueue(lane, time) {
    let n = 0;
    for (const v of lane.vehicles) if (v.depart === null && v.arrive <= time) n++;
    return n;
  }
  function groupQueue(ap, group, time) {
    return group.lanes.reduce((n, i) => n + laneQueue(ap.lanes[i], time), 0);
  }
  function queueLength(ap, time) {
    return ap.lanes.reduce((n, lane) => n + laneQueue(lane, time), 0);
  }

  /*
   * signalView(sim, t): what the signal is showing, for the drawing and the
   * status box, whichever kind of control is running.
   */
  function signalView(sim, t) {
    const view = signalViewVehicles(sim, t);
    view.peds = {};
    if (sim.peds) for (const c of Peds.CROSSWALKS) view.peds[c.id] = Peds.signalAt(sim, c.id, t);
    return view;
  }

  function signalViewVehicles(sim, t) {
    if (sim.ctrl) return sim.ctrl.view(t);
    const plan = sim.plan;
    const st = Signal.stateAt(plan, t);
    const indications = {};
    for (const a of Signal.APPROACHES) indications[a.id] = Signal.indications(plan, a.id, t);
    // Seconds until each side's straight green (0 = green now)
    const toGreen = {};
    for (const p of plan.order) {
      const ph = Signal.PHASES[p];
      if (ph.move !== 'T') continue;
      const into = (((st.timeInCycle - plan.phases[p].start) % plan.C) + plan.C) % plan.C;
      toGreen[ph.approach] = into < plan.phases[p].green ? 0 : plan.C - into;
    }
    return {
      toGreen,
      actuated: false, barrier: st.barrier, timeInCycle: st.timeInCycle, C: plan.C,
      rings: st.rings.map((r) => ({ ...r, elapsed: NaN })), indications,
    };
  }

  return {
    makeRandom, arrivalRatePerSecond, randomGap, saturationHeadway, yellowUsed,
    effectiveGreen, nextDischargeTime, windowsAfter, serviceSpan, spanAfter, headwayFor, lookaheadFor,
    createSimulation, volumeChanged, resetStats, advance, laneQueue, groupQueue, queueLength,
    isActuated, windowsFor, firstOpen, signalView, nextCrossing,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Traffic;
