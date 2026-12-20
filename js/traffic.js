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
 * A left-turner on a plain green is PERMITTED: it waits until the next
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
   * nextDischargeTime: the earliest moment at or after `time` when a vehicle
   * on this phase is allowed to cross the stop line, which is the next moment
   * inside an effective green window.
   *
   * In every cycle, phase i's window is
   *   opens:  cycle start + phase start + l1
   *   closes: cycle start + phase start + G + e
   */
  function nextDischargeTime(settings, phaseIndex, time) {
    const phases = settings.phases;
    const C = Signal.cycleLength(phases);
    const phase = phases[phaseIndex];
    const start = Signal.phaseStart(phases, phaseIndex);
    const opens = start + settings.startupLost;
    const closes = start + phase.green + yellowUsed(phase, settings);

    let cycleStart = Math.floor(time / C) * C;
    for (let k = 0; k < 3; k++) {
      const windowOpen = cycleStart + opens;
      const windowClose = cycleStart + closes;
      if (time < windowOpen) return windowOpen;   // wait for the window
      if (time < windowClose) return time;        // window is open now
      cycleStart += C;                            // missed it: try next cycle
    }
    return Infinity; // unreachable with valid inputs
  }

  /*
   * greenWindowAfter: the first effective-green window for this phase that
   * closes after `time`. Returns { open, close, end } in seconds, where `end`
   * is when the whole phase (green + yellow + all-red) is over.
   * With edge = 'end' it returns the first window whose phase ENDS after `time`.
   */
  function greenWindowAfter(settings, phaseIndex, time, edge = 'close') {
    const phases = settings.phases;
    const C = Signal.cycleLength(phases);
    const phase = phases[phaseIndex];
    const start = Signal.phaseStart(phases, phaseIndex);
    const opens = start + settings.startupLost;
    const closes = start + phase.green + yellowUsed(phase, settings);
    const ends = start + Signal.phaseDuration(phase);

    let cycleStart = Math.floor(time / C) * C - C; // begin one cycle back to be safe
    for (let k = 0; k < 4; k++) {
      const w = { open: cycleStart + opens, close: cycleStart + closes, end: cycleStart + ends };
      if ((edge === 'end' ? w.end : w.close) > time) return w;
      cycleStart += C;
    }
    return { open: Infinity, close: Infinity, end: Infinity }; // unreachable with valid inputs
  }


  // Seconds between this vehicle and the one ahead of it in its lane.
  function headwayFor(move, settings) {
    const h = saturationHeadway(settings.satFlow);
    if (move === 'R') return Lanes.E_R * h;  // slows down to turn
    if (move === 'L') return Lanes.FOLLOW_UP; // permitted left: t_f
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
   *   phases,        // the signal timing (shared with app.js, so edits apply live)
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
    const sim = { time: 0, statsStart: 0, settings, nextId: 1, approaches: [] };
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
          window: greenWindowAfter(settings, approach.phaseIndex, 0),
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
    }
    return sim;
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
  function resetStats(sim) {
    sim.statsStart = sim.time;
    for (const ap of sim.approaches) {
      for (const lane of ap.lanes) lane.served = 0;
      for (const g of ap.groups) {
        g.stats = emptyStats();
        g.window = greenWindowAfter(sim.settings, ap.approach.phaseIndex, sim.time);
      }
    }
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
  function straightCandidate(s, ap, lane, v) {
    const earliest = Math.max(v.arrive, lane.lastDeparture + headwayFor(v.move, s));
    return { time: nextDischargeTime(s, ap.approach.phaseIndex, earliest) };
  }

  // The next moment an oncoming through/right vehicle will cross.
  // (A lane whose front vehicle is turning left doesn't oppose: opposing
  // left-turners pass in front of each other.)
  function nextConflict(s, opp) {
    let m = Infinity;
    for (const lane of opp.lanes) {
      const head = headOf(lane);
      if (!head || head.move === 'L') continue;
      m = Math.min(m, straightCandidate(s, opp, lane, head).time);
    }
    return m;
  }

  const EPS = 1e-6;

  /*
   * Permitted left. Returns { time } when the turn is possible, or
   * { time, provisional: true } meaning "not before this oncoming vehicle
   * has gone; ask again after it". The event loop always handles the
   * oncoming vehicle first, because its time is smaller.
   */
  function leftCandidate(s, ap, lane, v) {
    const p = ap.approach.phaseIndex;
    let earliest = Math.max(v.arrive, lane.lastDeparture + headwayFor('L', s), ap.opposite.lastConflictDeparture);
    for (let k = 0; k < 4; k++) {
      const w = greenWindowAfter(s, p, earliest, 'end');
      const tau = Math.max(earliest, w.open);
      if (tau < w.close) {
        // Effective green: need a gap of t_c before the next oncoming vehicle.
        // Oncoming traffic stops when the green ends, so later vehicles don't count.
        const m = nextConflict(s, ap.opposite);
        if (m < Math.min(tau + Lanes.CRITICAL_GAP, w.close)) {
          return { time: Math.max(m, tau) + EPS, provisional: true };
        }
        return { time: tau };
      }
      // End of the green: a left-turner that was already waiting may "sneak"
      // through while the oncoming flow has stopped (at most 2 per lane per cycle).
      const sneaksUsed = lane.sneakWindow === w.open ? lane.sneaked : 0;
      if (v.arrive < w.close && sneaksUsed < Lanes.SNEAKERS && tau < w.end) {
        return { time: tau, sneak: w.open };
      }
      earliest = w.end; // try the next cycle
    }
    return { time: Infinity };
  }

  function candidateFor(s, ap, lane, v) {
    return v.move === 'L' ? leftCandidate(s, ap, lane, v) : straightCandidate(s, ap, lane, v);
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
    while (true) {
      let best = null;
      for (const ap of sim.approaches) {
        for (const lane of ap.lanes) {
          const v = headOf(lane);
          if (!v) continue;
          const c = candidateFor(s, ap, lane, v);
          if (best === null || c.time < best.c.time) best = { c, ap, lane, v };
        }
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
    }

    // 3) Check every phase that ended by now for cycle failure, per lane group.
    for (const ap of sim.approaches) {
      for (const g of ap.groups) {
        while (g.window.end <= newTime) {
          checkGreenWindow(ap, g, g.window);
          g.window = greenWindowAfter(s, ap.approach.phaseIndex, g.window.close);
        }
      }
      // 4) Forget vehicles that left a while ago (they've driven off screen),
      //    but keep any that the next cycle-failure check still needs.
      for (const lane of ap.lanes) {
        const open = lane.group.window.open;
        lane.vehicles = lane.vehicles.filter((v) =>
          v.depart === null || v.depart >= open || newTime - v.depart < 30);
      }
    }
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

  return {
    makeRandom, arrivalRatePerSecond, randomGap, saturationHeadway, yellowUsed,
    effectiveGreen, nextDischargeTime, greenWindowAfter, headwayFor, lookaheadFor,
    createSimulation, volumeChanged, resetStats, advance, laneQueue, groupQueue, queueLength,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Traffic;
