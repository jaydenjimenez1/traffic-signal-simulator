/*
 * traffic.js — the traffic model: vehicles arriving, queuing, and leaving.
 *
 * Like signal.js, this file is pure math with no drawing, so it can be tested
 * on its own. draw.js reads this model's vehicles to animate them.
 *
 * MODEL IN ONE PARAGRAPH
 * Each approach is one lane of through traffic. Vehicles reach the stop line
 * at random times (a Poisson process). If they can't go, they wait in line,
 * first come, first served. Vehicles can cross the stop line only during the
 * "effective green": it starts l1 seconds after the green comes on (start-up
 * lost time) and ends e seconds into the yellow (drivers keep going on early
 * yellow). Within it, queued vehicles cross one every h = 3600/s seconds,
 * where s is the saturation flow rate.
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
   * closes after `time`. Returns { open, close } in seconds.
   */
  function greenWindowAfter(settings, phaseIndex, time) {
    const phases = settings.phases;
    const C = Signal.cycleLength(phases);
    const phase = phases[phaseIndex];
    const start = Signal.phaseStart(phases, phaseIndex);
    const opens = start + settings.startupLost;
    const closes = start + phase.green + yellowUsed(phase, settings);

    let cycleStart = Math.floor(time / C) * C - C; // begin one cycle back to be safe
    for (let k = 0; k < 4; k++) {
      if (cycleStart + closes > time) return { open: cycleStart + opens, close: cycleStart + closes };
      cycleStart += C;
    }
    return { open: Infinity, close: Infinity }; // unreachable with valid inputs
  }

  // Fresh performance counters for one approach.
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
   *   volumes,       // { N: 500, S: 450, ... } arrival rate per approach, veh/h
   *   satFlow,       // saturation flow rate s, veh/h/lane
   *   startupLost,   // start-up lost time l1, s
   *   yellowUsed,    // extension of effective green into the yellow e, s
   *   lookahead,     // s: create vehicles this far ahead so they can be drawn driving in
   *   seed,          // random seed
   * }
   */
  function createSimulation(settings) {
    const sim = { time: 0, statsStart: 0, settings, nextId: 1, approaches: [] };
    Signal.APPROACHES.forEach((approach, index) => {
      // Each approach gets its own random stream. Changing one approach's
      // volume then doesn't reshuffle the traffic on the others.
      const random = makeRandom(settings.seed + 1000 * (index + 1));
      sim.approaches.push({
        approach,
        random,
        vehicles: [],              // in arrival order (first in, first out)
        nextArrival: randomGap(settings.volumes[approach.id], random),
        lastDeparture: -Infinity,
        window: greenWindowAfter(settings, approach.phaseIndex, 0), // next green to check
        stats: emptyStats(),
      });
    });
    return sim;
  }

  // Call when an approach's volume changes. Because Poisson arrivals are
  // "memoryless", we can simply draw a fresh gap from the point up to which
  // arrivals have already been generated.
  function volumeChanged(sim, approachId) {
    const ap = sim.approaches.find((a) => a.approach.id === approachId);
    const horizon = sim.time + sim.settings.lookahead;
    ap.nextArrival = horizon + randomGap(sim.settings.volumes[approachId], ap.random);
  }

  // Start measuring again from now (called whenever an input changes, so the
  // stats always describe the current settings). Vehicles stay where they are.
  function resetStats(sim) {
    sim.statsStart = sim.time;
    for (const ap of sim.approaches) {
      ap.stats = emptyStats();
      ap.window = greenWindowAfter(sim.settings, ap.approach.phaseIndex, sim.time);
    }
  }

  /*
   * checkGreenWindow: runs once at the end of each effective green.
   *
   * CYCLE FAILURE: some vehicle that was already waiting when the
   * effective green began is STILL waiting when it ends, so it has to sit
   * through another red. That is a sign the approach can't keep up.
   */
  function checkGreenWindow(ap, w) {
    let waitingAtStart = 0;
    let leftOver = 0;
    for (const v of ap.vehicles) {
      if (v.arrive > w.open) break; // arrived after the green began (list is in arrival order)
      const waitingAtOpen = v.depart === null || v.depart >= w.open;
      if (!waitingAtOpen) continue;
      waitingAtStart++;
      if (v.depart === null || v.depart >= w.close) leftOver++;
    }
    const st = ap.stats;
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
    const h = saturationHeadway(s.satFlow);

    for (const ap of sim.approaches) {
      // 1) Create vehicles that will reach the stop line within the lookahead.
      while (ap.nextArrival <= newTime + s.lookahead) {
        ap.vehicles.push({ id: sim.nextId++, arrive: ap.nextArrival, depart: null });
        ap.nextArrival += randomGap(s.volumes[ap.approach.id], ap.random);
      }

      // 2) Let vehicles cross, first in first out. A vehicle can go no earlier
      //    than (a) when it reaches the stop line, (b) one saturation headway
      //    after the vehicle in front of it, and (c) the next effective green.
      for (const v of ap.vehicles) {
        if (v.depart !== null) continue;
        const earliest = Math.max(v.arrive, ap.lastDeparture + h);
        const departTime = nextDischargeTime(s, ap.approach.phaseIndex, earliest);
        if (departTime > newTime) break; // it can't go yet, so nobody behind it can
        v.depart = departTime;
        ap.lastDeparture = departTime;
        ap.stats.served++;
        ap.stats.totalDelay += departTime - v.arrive; // delay = time spent waiting
      }

      // 3) Check every effective green that ended by now for cycle failure.
      while (ap.window.close <= newTime) {
        checkGreenWindow(ap, ap.window);
        ap.window = greenWindowAfter(s, ap.approach.phaseIndex, ap.window.close);
      }

      // 4) Forget vehicles that left a while ago (they've driven off screen),
      //    but keep any that the next cycle-failure check still needs.
      ap.vehicles = ap.vehicles.filter((v) =>
        v.depart === null || v.depart >= ap.window.open || newTime - v.depart < 30);
    }
    sim.time = newTime;
  }

  // Queue = vehicles that have reached the stop line but not yet crossed it.
  function queueLength(ap, time) {
    let n = 0;
    for (const v of ap.vehicles) if (v.depart === null && v.arrive <= time) n++;
    return n;
  }

  return {
    makeRandom, arrivalRatePerSecond, randomGap, saturationHeadway, yellowUsed,
    effectiveGreen, nextDischargeTime, greenWindowAfter, createSimulation, volumeChanged,
    resetStats, advance, queueLength,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Traffic;
