/*
 * math.test.js — checks every formula against values calculated by hand.
 *
 * Each test shows its hand calculation in a comment. Expected values are
 * rounded, so most checks use a small tolerance (e.g. ± 0.01).
 *
 * The "default" example is the simulator's starting setup:
 *   N–S through phases (φ2, φ6): G = 30, Y = 4, AR = 2
 *   E–W through phases (φ4, φ8): G = 25, Y = 4, AR = 2
 *   All left turns permitted, so the left-turn phases (φ1, φ3, φ5, φ7) are skipped
 *   and the signal works like the old two-phase signal: C = 36 + 31 = 67 s.
 *   s = 1900 veh/h/lane, l1 = 2 s, e = 2 s
 *   Volumes: N 500, S 450, E 300, W 350 veh/h, one through lane each (no turns)
 */
const { test } = TestRunner;

function defaultSettings() {
  return {
    // NEMA phases: 1, 5 = N–S lefts; 2, 6 = N–S throughs; 3, 7 = E–W lefts; 4, 8 = E–W throughs
    timing: {
      1: { green: 10, yellow: 3, allRed: 1 }, 2: { green: 30, yellow: 4, allRed: 2 },
      3: { green: 10, yellow: 3, allRed: 1 }, 4: { green: 25, yellow: 4, allRed: 2 },
      5: { green: 10, yellow: 3, allRed: 1 }, 6: { green: 30, yellow: 4, allRed: 2 },
      7: { green: 10, yellow: 3, allRed: 1 }, 8: { green: 25, yellow: 4, allRed: 2 },
    },
    leftTurns: {
      N: { mode: 'permitted', lag: false }, S: { mode: 'permitted', lag: false },
      E: { mode: 'permitted', lag: false }, W: { mode: 'permitted', lag: false },
    },
    // One through-only lane per approach, exactly the Stage 1–6 setup.
    demand: {
      N: { lanes: 1, L: 0, T: 500, R: 0 },
      S: { lanes: 1, L: 0, T: 450, R: 0 },
      E: { lanes: 1, L: 0, T: 300, R: 0 },
      W: { lanes: 1, L: 0, T: 350, R: 0 },
    },
    satFlow: 1900,
    startupLost: 2,
    yellowUsed: 2,
    lookahead: 5,
    seed: 1,
  };
}

/* ======================= Signal timing (Stage 1) ======================= */

test('Cycle length: C = Σ (G + Y + AR)', (t) => {
  // S = G + Y + AR:  N–S 30 + 4 + 2 = 36 s;  E–W 25 + 4 + 2 = 31 s;  C = 36 + 31 = 67 s
  const s = defaultSettings();
  t.equal('φ2 duration', Signal.phaseDuration(s.timing[2]), 36);
  t.equal('φ4 duration', Signal.phaseDuration(s.timing[4]), 31);
  t.equal('Sum of a list of phases', Signal.cycleLength([s.timing[2], s.timing[4]]), 67);
  const plan = Signal.buildPlan(s);
  t.equal('Cycle length C from the plan', plan.C, 67);
  t.equal('Barrier 2 (E–W) starts at', plan.barriers[1].start, 36);
  t.equal('Phases that run', plan.order.join(','), '2,6,4,8');
});

test('Signal state at chosen moments', (t) => {
  // N–S: green 0–30, yellow 30–34, all-red 34–36. E–W: green 36–61, yellow 61–65, all-red 65–67.
  const plan = Signal.buildPlan(defaultSettings());
  const ring1 = (time) => Signal.stateAt(plan, time).rings[0];
  t.equal('t = 0 → φ2', ring1(0).phase, 2);
  t.equal('t = 0 → green', ring1(0).interval, 'green');
  t.equal('t = 30 → yellow', ring1(30).interval, 'yellow');
  t.close('t = 30 → 4 s of yellow left', ring1(30).remaining, 4, 1e-9);
  t.equal('t = 35 → all-red', ring1(35).interval, 'allRed');
  t.equal('t = 36 → φ4', ring1(36).phase, 4);
  t.equal('t = 36 → green', ring1(36).interval, 'green');
  // 100 s is 100 − 67 = 33 s into the second cycle → φ2 yellow, 34 − 33 = 1 s left
  t.equal('t = 100 → yellow', ring1(100).interval, 'yellow');
  t.close('t = 100 → 1 s left', ring1(100).remaining, 1, 1e-9);
  // What drivers see while N–S is green
  t.equal('North sees green', Signal.indications(plan, 'N', 5).ball, 'green');
  t.equal('East sees red', Signal.indications(plan, 'E', 5).ball, 'red');
  t.equal('Permitted left → no arrow', Signal.indications(plan, 'N', 5).arrow, null);
});

/* ================= Arrivals and discharge (Stage 2) ================= */

test('Saturation headway and effective green', (t) => {
  // h = 3600 / 1900 = 1.8947 s/veh
  // g1 = G − l1 + e = 30 − 2 + 2 = 30 s;  g2 = 25 − 2 + 2 = 25 s
  const s = defaultSettings();
  t.close('h = 3600 / 1900', Traffic.saturationHeadway(1900), 1.8947, 0.0001);
  t.close('g1 = 30 − 2 + 2', Traffic.effectiveGreen(s.timing[2], s), 30, 1e-9);
  t.close('g2 = 25 − 2 + 2', Traffic.effectiveGreen(s.timing[4], s), 25, 1e-9);
  t.close('Same g in the timing plan', Signal.buildPlan(s).phases[4].g, 25, 1e-9);
  // e can't be longer than the yellow: Y = 3, e = 4 → e is capped at 3 → g = 30 − 2 + 3 = 31
  const capped = { ...s, yellowUsed: 4 };
  t.close('e capped at Y: g = 30 − 2 + 3', Traffic.effectiveGreen({ green: 30, yellow: 3, allRed: 2 }, capped), 31, 1e-9);
});

test('Arrival rate and Poisson probability', (t) => {
  // λ = 500 / 3600 = 0.1389 veh/s;  mean gap = 3600 / 500 = 7.2 s
  // P(0 arrivals in 10 s) = e^(−λt) = e^(−1.3889) = 0.2494
  const lambda = Traffic.arrivalRatePerSecond(500);
  t.close('λ = 500 / 3600', lambda, 0.1389, 0.0001);
  t.close('Mean gap 1/λ', 1 / lambda, 7.2, 1e-9);
  t.close('P(0 in 10 s) = e^(−λt)', Math.exp(-lambda * 10), 0.2494, 0.0001);
  t.equal('Zero volume → next arrival never', Traffic.randomGap(0, Math.random), Infinity);
});

test('Random arrivals average out to the set volume', (t) => {
  // 500 veh/h for 20 h → expect 10,000 arrivals. For a Poisson count the
  // standard deviation is √10000 = 100, so ±3 % (300) is a very safe range.
  // The seed is fixed, so this test gives the same result every run.
  const random = Traffic.makeRandom(42);
  let time = 0, count = 0;
  while (true) {
    time += Traffic.randomGap(500, random);
    if (time > 20 * 3600) break;
    count++;
  }
  t.ok(`${count} arrivals within 10,000 ± 300`, Math.abs(count - 10000) <= 300);
  const r1 = Traffic.makeRandom(7), r2 = Traffic.makeRandom(7);
  t.equal('Same seed → same numbers', r1(), r2());
});

test('Effective-green window: when a vehicle may cross', (t) => {
  // E–W green starts at 36 → window opens 36 + l1 = 38, closes 36 + 25 + e = 63.
  const plan = Signal.buildPlan(defaultSettings());
  const ns = plan.movements.N.T, ew = plan.movements.E.T, C = plan.C;
  t.equal('N–S window opens at 0 + 2', Traffic.nextDischargeTime(ns, C, 0), 2);
  t.equal('E–W, asked at 10 → waits until 38', Traffic.nextDischargeTime(ew, C, 10), 38);
  t.equal('E–W, asked at 50 → may go now', Traffic.nextDischargeTime(ew, C, 50), 50);
  t.equal('E–W, asked at 63 → next cycle 67 + 38', Traffic.nextDischargeTime(ew, C, 63), 105);
});

test('Queue discharge: t_n = t_G + l1 + (n − 1)·h', (t) => {
  // 20 vehicles wait on East (phase 2) before its green at t_G = 36.
  //   1st crosses at 36 + 2 = 38.000
  //   2nd at 38 + 1.8947 = 39.895
  //   14th at 38 + 13 × 1.8947 = 62.632  (still before the window closes at 63)
  //   15th would be 64.526 > 63, so it waits for the next window: 67 + 38 = 105
  // Vehicles served in one green = 14 (≈ s·g/3600 = 1900 × 25 / 3600 = 13.2, rounded up
  // because the first one goes right at the start of the window).
  // Delay of the 1st vehicle (arrived at 5.0) = 38 − 5 = 33 s.
  const s = defaultSettings();
  for (const id of ['N', 'S', 'E', 'W']) s.demand[id].T = 0;
  const sim = Traffic.createSimulation(s);
  const east = sim.approaches.find((a) => a.approach.id === 'E');
  const lane = east.lanes[0];
  for (let k = 0; k < 20; k++) lane.vehicles.push({ id: 1000 + k, arrive: 5 + 0.1 * k, depart: null, move: 'T', lane: 0 });
  const departures = [];
  for (let time = 1; time <= 135; time++) { // past the end of the 2nd phase 2 at 67 + 67 = 134
    Traffic.advance(sim, time);
    for (const v of lane.vehicles) if (v.depart !== null && !departures[v.id - 1000]) departures[v.id - 1000] = v.depart;
  }
  t.close('1st vehicle crosses', departures[0], 38, 1e-9);
  t.close('2nd vehicle crosses', departures[1], 39.895, 0.001);
  t.close('14th vehicle crosses', departures[13], 62.632, 0.001);
  t.close('15th vehicle waits for next green', departures[14], 105, 1e-9);
  t.close('Delay of 1st vehicle', departures[0] - 5, 33, 1e-9);
  // 14 crossed in the first green, 6 were left over → that green is a cycle failure.
  // In the second green the remaining 6 all cross → no failure.
  const stats = east.groups[0].stats;
  t.equal('Greens checked', stats.cycles, 2);
  t.equal('Cycle failures', stats.failures, 1);
  t.equal('Max queue at start of green', stats.maxQueue, 20);
});

/* ======================= Performance (Stage 3) ======================= */

test('Capacity, v/c and HCM delay: simulator default (N approach)', (t) => {
  // v = 500, s = 1900, g = 30, C = 67
  // c  = 1900 × 30 / 67 = 850.75 veh/h
  // X  = 500 / 850.75 = 0.5877
  // d1 = 0.5 × 67 × (1 − 0.4478)² / (1 − 0.5877 × 0.4478) = 10.217 / 0.7368 = 13.865 s
  // d2 = 900 × 0.25 × [(−0.4123) + √(0.1700 + 8 × 0.5 × 1 × 0.5877 / (850.75 × 0.25))] = 2.969 s
  // d  = 13.865 + 2.969 = 16.83 s → LOS B (10 < d ≤ 20)
  const r = Performance.analyzeApproach({ volume: 500, satFlow: 1900, effectiveGreen: 30, cycleLength: 67 });
  t.close('Capacity c', r.c, 850.75, 0.01);
  t.close('v/c ratio X', r.X, 0.5877, 0.0001);
  t.close('Uniform delay d1', r.d1, 13.865, 0.001);
  t.close('Incremental delay d2', r.d2, 2.969, 0.001);
  t.close('Control delay d', r.d, 16.834, 0.001);
  t.equal('LOS', r.los, 'B');
});

test('HCM delay: busier example (v/c near 0.9)', (t) => {
  // v = 700, s = 1800, g = 40, C = 90
  // c  = 1800 × 40 / 90 = 800 veh/h;  X = 700 / 800 = 0.875;  g/C = 0.4444
  // d1 = 0.5 × 90 × (0.5556)² / (1 − 0.875 × 0.4444) = 13.889 / 0.6111 = 22.727 s
  // d2 = 225 × [−0.125 + √(0.015625 + 3.5 / 200)] = 225 × (−0.125 + 0.18200) = 12.826 s
  // d  = 35.553 s → LOS D (35 < d ≤ 55)
  const r = Performance.analyzeApproach({ volume: 700, satFlow: 1800, effectiveGreen: 40, cycleLength: 90 });
  t.close('Capacity c', r.c, 800, 1e-9);
  t.close('v/c ratio X', r.X, 0.875, 1e-9);
  t.close('Uniform delay d1', r.d1, 22.727, 0.001);
  t.close('Incremental delay d2', r.d2, 12.826, 0.001);
  t.close('Control delay d', r.d, 35.553, 0.001);
  t.equal('LOS', r.los, 'D');
});

test('HCM delay: over capacity (v/c > 1)', (t) => {
  // v = 900, same signal: X = 900 / 800 = 1.125
  // d1 uses min(1, X) = 1: 13.889 / (1 − 0.4444) = 25.000 s
  // d2 = 225 × [0.125 + √(0.015625 + 4.5 / 200)] = 225 × (0.125 + 0.19526) = 72.058 s
  // d  = 97.058 s → LOS F
  const r = Performance.analyzeApproach({ volume: 900, satFlow: 1800, effectiveGreen: 40, cycleLength: 90 });
  t.close('v/c ratio X', r.X, 1.125, 1e-9);
  t.close('Uniform delay d1 (X capped at 1)', r.d1, 25, 0.001);
  t.close('Incremental delay d2', r.d2, 72.058, 0.001);
  t.close('Control delay d', r.d, 97.058, 0.001);
  t.equal('LOS', r.los, 'F');
});

test('HCM delay: no traffic', (t) => {
  // v = 0 → X = 0 → d2 = 225 × [−1 + √1] = 0; d1 = 0.5 × 67 × (1 − 30/67)² = 10.216 s
  const r = Performance.analyzeApproach({ volume: 0, satFlow: 1900, effectiveGreen: 30, cycleLength: 67 });
  t.close('Incremental delay d2', r.d2, 0, 1e-9);
  t.close('Uniform delay d1', r.d1, 10.216, 0.001);
});

test('Level of service thresholds', (t) => {
  const los = Performance.levelOfService;
  t.equal('10.0 s → A', los(10), 'A');
  t.equal('10.01 s → B', los(10.01), 'B');
  t.equal('20.0 s → B', los(20), 'B');
  t.equal('35.0 s → C', los(35), 'C');
  t.equal('55.0 s → D', los(55), 'D');
  t.equal('80.0 s → E', los(80), 'E');
  t.equal('80.01 s → F', los(80.01), 'F');
  t.equal('5 s but v/c = 1.01 → F', los(5, 1.01), 'F');
});

test('Intersection delay is volume-weighted', (t) => {
  // (10 × 100 + 20 × 300) / (100 + 300) = 7000 / 400 = 17.5 s
  const d = Performance.weightedDelay([{ delay: 10, volume: 100 }, { delay: 20, volume: 300 }]);
  t.close('Weighted delay', d, 17.5, 1e-9);
});

/* ======================= Webster (Stage 4) ======================= */

test('Webster building blocks: textbook example', (t) => {
  // Critical y = 0.30 and 0.25 → Y = 0.55; L = 10 s
  // C_o = (1.5 × 10 + 5) / (1 − 0.55) = 20 / 0.45 = 44.44 s
  // C − L with C = 45: 35 s → g1 = 0.30/0.55 × 35 = 19.09 s, g2 = 0.25/0.55 × 35 = 15.91 s
  t.close('Optimum cycle C_o', Webster.optimalCycle(10, 0.55), 44.444, 0.001);
  const g = Webster.splitGreens(45 - 10, [0.30, 0.25]);
  t.close('g1', g[0], 19.091, 0.001);
  t.close('g2', g[1], 15.909, 0.001);
  t.close('Greens use all of C − L', g[0] + g[1], 35, 1e-9);
  t.equal('Y ≥ 1 → no finite cycle', Webster.optimalCycle(10, 1.05), Infinity);
});

test('Webster lost time per phase', (t) => {
  // t_L = l1 + (Y + AR − e) = 2 + (4 + 2 − 2) = 6 s
  t.close('Default phase', Webster.phaseLostTime({ yellow: 4, allRed: 2 }, 2, 2), 6, 1e-9);
  // Y = 3, AR = 1, e = 4 → e capped at 3 → 2 + (3 + 1 − 3) = 3 s
  t.close('e capped at Y', Webster.phaseLostTime({ yellow: 3, allRed: 1 }, 2, 4), 3, 1e-9);
});

test('Webster suggestion for the simulator default', (t) => {
  // y: N 500/1900 = 0.2632, S 0.2368, E 0.1579, W 350/1900 = 0.1842
  // Barrier 1: ring 1 φ2 (N) 0.2632 > ring 2 φ6 (S) 0.2368 → N is critical
  // Barrier 2: ring 1 φ4 (E) 0.1579 < ring 2 φ8 (W) 0.1842 → W is critical
  // Y = 0.2632 + 0.1842 = 850/1900 = 0.4474;  L = 6 + 6 = 12 s
  // C_o = (1.5 × 12 + 5) / (1 − 0.4474) = 23 / 0.5526 = 41.62 s → round up to 45 s
  // C − L = 33 s;  g2 = 0.2632/0.4474 × 33 = 19.41 s;  g8 = 0.1842/0.4474 × 33 = 13.59 s
  // The other ring gets the same barrier time: g6 = 19.41, g4 = 13.59
  // G = g + l1 − e = g → 19 s and 14 s;  final C = (19+4+2) + (14+4+2) = 45 s
  // X_c = 0.4474 × 45 / 33 = 0.610
  const r = Webster.suggest(defaultSettings());
  t.equal('Critical phases', r.criticalPhases.join(','), '2,8');
  t.equal('Critical lane group, barrier 1', r.phase[2].group, 'N LTR');
  t.equal('Critical lane group, barrier 2', r.phase[8].group, 'W LTR');
  t.close('Y', r.Y, 0.4474, 0.0001);
  t.close('L', r.L, 12, 1e-9);
  t.close('C_o before rounding', r.rawCycle, 41.62, 0.01);
  t.equal('C rounded up to 5 s', r.cycle, 45);
  t.close('g2', r.phase[2].g, 19.41, 0.01);
  t.close('g8', r.phase[8].g, 13.59, 0.01);
  t.close('g6 (same barrier as φ2)', r.phase[6].g, 19.41, 0.01);
  t.equal('G2', r.phase[2].G, 19);
  t.equal('G4', r.phase[4].G, 14);
  t.equal('Final cycle', r.finalCycle, 45);
  t.close('Critical v/c X_c', r.Xc, 0.610, 0.001);
});

test('Webster when demand is too high (Y ≥ 1)', (t) => {
  // N 1100/1900 = 0.579, E 900/1900 = 0.474 → Y = 1.053 ≥ 1 → use the 150 s maximum and warn
  const s = defaultSettings();
  s.demand.N.T = 1100; s.demand.S.T = 900; s.demand.E.T = 900; s.demand.W.T = 800;
  const r = Webster.suggest(s);
  t.close('Y', r.Y, 1.053, 0.001);
  t.equal('Cycle set to maximum', r.cycle, 150);
  t.ok('A warning is shown', r.notes.length > 0);
});

/* =================== Lanes, turns and lane groups (Stage 7) =================== */

// Stage 7 example settings: start from the default timing (C = 67 s, g1 = 30 s)
// and give each approach its own lanes and turning volumes.
function stage7Settings(demand) {
  const s = defaultSettings();
  s.demand = { ...s.demand, ...demand };
  return s;
}

test('Lane layout rule and lane groups', (t) => {
  // 1 lane: [LTR] one group · 2: [L | TR] · 3: [L | T | TR] · 4: [L | T | T | TR]
  t.equal('1 lane', Lanes.layoutLabel(1), 'LTR');
  t.equal('2 lanes', Lanes.layoutLabel(2), 'L | TR');
  t.equal('3 lanes', Lanes.layoutLabel(3), 'L | T | TR');
  t.equal('4 lanes', Lanes.layoutLabel(4), 'L | T | T | TR');
  t.equal('1 lane → 1 lane group', Lanes.layout(1).groups.length, 1);
  t.equal('4 lanes → 2 lane groups', Lanes.layout(4).groups.length, 2);
  t.equal('4 lanes: TR group has 3 lanes', Lanes.layout(4).groups[1].lanes.length, 3);
  t.equal('Through lanes, 1-lane approach', Lanes.throughLanes(1), 1);
  t.equal('Through lanes, 3-lane approach', Lanes.throughLanes(3), 2);
});

test('Right-turn factor and lane utilization', (t) => {
  // f_RT = 1 / (1 + P_R (E_R − 1)) with E_R = 1.18
  //   P_R = 0.2 → 1 / (1 + 0.2 × 0.18) = 1 / 1.036 = 0.96525
  //   P_R = 0   → 1;   P_R = 1 → 1 / 1.18 = 0.84746
  t.close('f_RT, 20 % right turns', Lanes.rightTurnFactor(0.2), 0.96525, 0.00001);
  t.close('f_RT, no right turns', Lanes.rightTurnFactor(0), 1, 1e-12);
  t.close('f_RT, all right turns', Lanes.rightTurnFactor(1), 0.84746, 0.00001);
  // HCM default f_LU: 1 lane 1.000, 2 lanes 0.952, 3 lanes 0.908
  t.close('f_LU, 2 lanes', Lanes.laneUtilization(2), 0.952, 1e-12);
  t.close('f_LU, 3 lanes', Lanes.laneUtilization(3), 0.908, 1e-12);
  // 2-lane group, 20 % right: s = 1900 × 2 × 0.952 × 0.96525 = 3491.9 veh/h
  t.close('Adjusted s, 2-lane TR group', 1900 * 2 * Lanes.laneUtilization(2) * Lanes.rightTurnFactor(0.2), 3491.9, 0.1);
});

test('Permitted left: gap-acceptance filtering rate s_p', (t) => {
  // v_o = 600 veh/h → q = 600 / 3600 = 0.16667 veh/s
  // e^(−q t_c) = e^(−0.16667 × 4.5) = e^(−0.75) = 0.47237
  // 1 − e^(−q t_f) = 1 − e^(−0.41667) = 1 − 0.65924 = 0.34076
  // s_p = 3600 × 0.16667 × 0.47237 / 0.34076 = 831.7 veh/h
  t.close('s_p with v_o = 600', Lanes.permittedLeftRate(600), 831.7, 0.1);
  // No oncoming traffic: one left-turner every t_f = 2.5 s → 3600 / 2.5 = 1440 veh/h
  t.close('s_p with v_o = 0', Lanes.permittedLeftRate(0), 1440, 1e-9);
  // Heavier oncoming traffic leaves fewer gaps
  t.ok('s_p falls as v_o rises', Lanes.permittedLeftRate(1000) < Lanes.permittedLeftRate(600));
});

test('Permitted left capacity c_L (one oncoming through lane)', (t) => {
  // v_o = 600, s_o = 1900, g = 30, C = 67
  // g_s = v_o (C − g) / (s_o − v_o) = 600 × 37 / 1300 = 17.077 s (oncoming queue clearing)
  // g_u = g − g_s = 12.923 s
  // gaps: s_p g_u / C = 831.73 × 12.923 / 67 = 160.43 veh/h
  // sneakers: 2 × 3600 / 67 = 107.46 veh/h
  // c_L = 160.43 + 107.46 = 267.89 veh/h
  const r = Lanes.permittedLeftCapacity({ v_o: 600, s_o: 1900, g: 30, C: 67 });
  t.close('g_s', r.g_s, 17.077, 0.001);
  t.close('g_u', r.g_u, 12.923, 0.001);
  t.close('Capacity from gaps', r.cGap, 160.43, 0.01);
  t.close('Capacity from sneakers', r.cSneak, 107.46, 0.01);
  t.close('c_L', r.c, 267.89, 0.01);
  // Oncoming flow at or above its saturation flow: no gaps all green, only sneakers
  const jam = Lanes.permittedLeftCapacity({ v_o: 2000, s_o: 1900, g: 30, C: 67 });
  t.close('Oversaturated oncoming: g_s = g', jam.g_s, 30, 1e-9);
  t.close('Oversaturated oncoming: only sneakers', jam.c, 107.46, 0.01);
});

test('Lane groups of a 3-lane approach (L | T | TR)', (t) => {
  // N: 3 lanes, L 100, T 500, R 100.  Oncoming S: 2 lanes (L | TR), T 550, R 50.
  // Opposing through group: v_o = 550 + 50 = 600; P_R,o = 50/600 = 0.08333
  //   f_RT,o = 1 / (1 + 0.08333 × 0.18) = 0.98522;  s_o = 1900 × 1 × 1 × 0.98522 = 1871.9
  // Left group: g_s = 600 × 37 / (1871.9 − 600) = 17.454 s;  g_u = 12.546 s
  //   c_L = 831.73 × 12.546 / 67 + 107.46 = 155.75 + 107.46 = 263.21 veh/h;  X = 100 / 263.21 = 0.380
  // TR group: 2 lanes, v = 600, P_R = 100/600 = 0.16667
  //   f_RT = 1 / (1 + 0.16667 × 0.18) = 0.97087;  f_LU = 0.952
  //   s = 1900 × 2 × 0.952 × 0.97087 = 3512.2 veh/h;  c = 3512.2 × 30 / 67 = 1572.6;  X = 0.3815
  const s = stage7Settings({ N: { lanes: 3, L: 100, T: 500, R: 100 }, S: { lanes: 2, L: 0, T: 550, R: 50 } });
  const r = Lanes.analyzeApproach(s, 'N');
  const [L, TR] = r.groups;
  t.equal('Groups', r.groups.map((g) => g.id).join(','), 'L,TR');
  t.close('Opposing flow v_o', r.opp.v_o, 600, 1e-9);
  t.close('Opposing saturation flow s_o', r.opp.s_o, 1871.9, 0.1);
  t.close('g_s', r.left.g_s, 17.454, 0.001);
  t.close('Left capacity c_L', L.c, 263.21, 0.01);
  t.close('Left v/c', L.X, 0.380, 0.001);
  t.close('TR f_RT', TR.factors.f_RT, 0.97087, 0.00001);
  t.close('TR saturation flow s', TR.s, 3512.2, 0.1);
  t.close('TR capacity c', TR.c, 1572.6, 0.1);
  t.close('TR v/c', TR.X, 0.3815, 0.0001);
});

test('Shared lane (LTR) with a permitted left', (t) => {
  // N: 1 lane, L 50, T 400, R 50.  Oncoming S: 1 lane, T 600 → v_o = 600, s_o = 1900.
  // c_L (as if the lefts had their own lane) = 267.89 veh/h (previous test)
  // Left-turn saturation flow s_L = c_L · C / g = 267.89 × 67 / 30 = 598.28 veh/h
  // E_L = s0 / s_L = 1900 / 598.28 = 3.1757 (one left uses the green of 3.18 through cars)
  // P_L = 50/500 = 0.1 → f_LT = 1 / (1 + 0.1 × 2.1757) = 0.82130
  // P_R = 0.1 → f_RT = 1 / (1 + 0.1 × 0.18) = 0.98232
  // s = 1900 × 0.82130 × 0.98232 = 1532.9 veh/h;  c = 1532.9 × 30 / 67 = 686.4;  X = 500 / 686.4 = 0.7285
  const s = stage7Settings({ N: { lanes: 1, L: 50, T: 400, R: 50 }, S: { lanes: 1, L: 0, T: 600, R: 0 } });
  const g = Lanes.analyzeApproach(s, 'N').groups[0];
  t.equal('One group, LTR', g.id, 'LTR');
  t.close('E_L', g.factors.E_L, 3.1757, 0.0001);
  t.close('f_LT', g.factors.f_LT, 0.82130, 0.00001);
  t.close('f_RT', g.factors.f_RT, 0.98232, 0.00001);
  t.close('Saturation flow s', g.s, 1532.9, 0.1);
  t.close('Capacity c', g.c, 686.4, 0.1);
  t.close('v/c', g.X, 0.7285, 0.0001);
});

// Helper: a simulation with no random traffic, so we can place vehicles by hand.
function emptySim(demand) {
  const s = stage7Settings(demand);
  for (const id of ['N', 'S', 'E', 'W']) { s.demand[id].L = 0; s.demand[id].T = 0; s.demand[id].R = 0; }
  const sim = Traffic.createSimulation(s);
  const ap = (id) => sim.approaches.find((a) => a.approach.id === id);
  let nextId = 5000;
  const place = (id, laneIndex, move, arrive) => {
    const v = { id: nextId++, arrive, depart: null, move, lane: laneIndex };
    ap(id).lanes[laneIndex].vehicles.push(v);
    return v;
  };
  const run = (until) => { for (let time = 0.5; time <= until; time += 0.5) Traffic.advance(sim, time); };
  return { sim, ap, place, run };
}

test('Simulation: a permitted left waits for a gap of t_c', (t) => {
  // Phase 1 effective green: opens 0 + 2 = 2, closes 30 + 2 = 32. h = 1.8947 s.
  // Oncoming (S) through vehicles reach the stop line at 1, 3 and 10.
  //   They cross at 2 (window opens), max(3, 2 + 1.8947) = 3.895, and 10.
  // A left-turner on the N approach (left-turn lane) arrives at 0.
  //   At 2: an oncoming vehicle crosses now → no gap. At 3.895: another crosses.
  //   After it, the next oncoming vehicle is 10 − 3.895 = 6.1 s away ≥ t_c = 4.5,
  //   so the left-turner turns at 3.895.
  const { place, run } = emptySim({ N: { lanes: 2, L: 0, T: 0, R: 0 }, S: { lanes: 1, L: 0, T: 0, R: 0 } });
  const o1 = place('S', 0, 'T', 1), o2 = place('S', 0, 'T', 3), o3 = place('S', 0, 'T', 10);
  const left = place('N', 0, 'L', 0);
  run(40);
  t.close('1st oncoming crosses', o1.depart, 2, 1e-9);
  t.close('2nd oncoming crosses', o2.depart, 3.895, 0.001);
  t.close('3rd oncoming crosses', o3.depart, 10, 1e-9);
  t.close('Left turns in the 6.1 s gap', left.depart, 3.895, 0.001);
});

test('Simulation: no gaps → lefts go at the end of green (sneakers)', (t) => {
  // 20 oncoming vehicles queue from t = 0. They cross at 2 + (k − 1) × 1.8947:
  // the 16th at 2 + 15 × 1.8947 = 30.421; the 17th would be 32.316 > 32 (green over).
  // Gaps of 1.89 s are all shorter than t_c = 4.5 s, so 4 waiting left-turners turn:
  //   1st at 30.421 (oncoming flow has stopped for this green)
  //   2nd at 30.421 + t_f = 32.921 (sneaker, during the yellow)
  //   3rd at 32.921 + 2.5 = 35.421 (sneaker; phase ends at 36)
  //   4th: only 2 sneakers per cycle → next cycle. The 4 remaining oncoming vehicles
  //        cross at 69, 70.89, 72.79, 74.684; then the 4th left turns at 74.684.
  const { ap, place, run } = emptySim({ N: { lanes: 2, L: 0, T: 0, R: 0 }, S: { lanes: 1, L: 0, T: 0, R: 0 } });
  for (let k = 0; k < 20; k++) place('S', 0, 'T', 0.01 * k);
  const lefts = [0, 0.1, 0.2, 0.3].map((a) => place('N', 0, 'L', a));
  run(80);
  t.close('1st left', lefts[0].depart, 30.421, 0.001);
  t.close('2nd left (sneaker)', lefts[1].depart, 32.921, 0.001);
  t.close('3rd left (sneaker)', lefts[2].depart, 35.421, 0.001);
  t.close('4th left waits a cycle', lefts[3].depart, 74.684, 0.001);
  // Cycle failure in the left group: 4 waiting at the start of green, 1 still waiting at its end
  const st = ap('N').groups[0].stats;
  t.equal('Left group cycle failures', st.failures, 1);
});

test('Simulation: lane choice, turns use the right lanes', (t) => {
  // N: 3 lanes (L | T | TR), L 100, T 800, R 100 for 2 h.
  // Right-turners must use lane 3 and left-turners lane 1. Through drivers pick
  // the shorter line, so the two through lanes should carry similar totals:
  // lane 2 gets more throughs because lane 3 also has the slower right-turners.
  const s = stage7Settings({ N: { lanes: 3, L: 100, T: 800, R: 100 } });
  const sim = Traffic.createSimulation(s);
  const n = sim.approaches[0];
  let wrongLane = 0;
  const served = [0, 0, 0];
  const seen = new Set();
  for (let time = 1; time <= 7200; time++) {
    Traffic.advance(sim, time);
    for (const lane of n.lanes) for (const v of lane.vehicles) {
      if (v.depart === null || seen.has(v.id)) continue;
      seen.add(v.id);
      served[lane.index]++;
      if ((v.move === 'R' && lane.index !== 2) || (v.move === 'L' && lane.index !== 0) || (v.move === 'T' && lane.index === 0)) wrongLane++;
    }
  }
  t.equal('Every vehicle in an allowed lane', wrongLane, 0);
  // Expected: lane 1 ≈ 200 (100 × 2 h). Lanes 2 + 3 ≈ 1800, split roughly evenly.
  t.ok(`Left lane served ${served[0]} ≈ 200`, Math.abs(served[0] - 200) < 60);
  const share = served[1] / (served[1] + served[2]);
  t.ok(`Lane 2 share of the TR group ${share.toFixed(3)} between 0.45 and 0.60`, share > 0.45 && share < 0.6);
});

test('Webster with lane groups', (t) => {
  // N: 3 lanes, T 1000 only → TR group: s = 1900 × 2 × 0.952 = 3617.6, y = 1000 / 3617.6 = 0.27643
  // S: 1 lane, T 450 → y = 0.23684 (smaller) → critical in phase 1 is N TR
  // Phase 2: W 350 / 1900 = 0.18421 (E 300 is smaller) → critical W LTR
  // Y = 0.27643 + 0.18421 = 0.46064;  L = 12 s
  // C_o = (1.5 × 12 + 5) / (1 − 0.46064) = 23 / 0.53936 = 42.64 → 45 s
  // g1 = 0.27643 / 0.46064 × 33 = 19.80 → G1 = 20;  g2 = 13.20 → G2 = 13
  // X_c = 0.46064 × 45 / 33 = 0.628
  const s = stage7Settings({ N: { lanes: 3, L: 0, T: 1000, R: 0 } });
  const r = Webster.suggest(s);
  t.equal('Critical lane group, barrier 1', r.phase[2].group, 'N TR');
  t.close('y of N TR', r.phase[2].y, 0.27643, 0.00001);
  t.equal('Critical lane group, barrier 2', r.phase[8].group, 'W LTR');
  t.close('Y', r.Y, 0.46064, 0.00001);
  t.close('C_o', r.rawCycle, 42.64, 0.01);
  t.equal('C', r.cycle, 45);
  t.equal('G2 (N–S)', r.phase[2].G, 20);
  t.equal('G8 (E–W)', r.phase[8].G, 13);
  t.close('X_c', r.Xc, 0.628, 0.001);
});

/* ============ Protected left turns, ring-and-barrier (Stage 8) ============ */

// Stage 8 example settings: defaults plus some approaches' demand and left-turn treatment.
function stage8Settings(demand, leftTurns = {}) {
  const s = stage7Settings(demand);
  for (const id of Object.keys(leftTurns)) s.leftTurns[id] = leftTurns[id];
  return s;
}

test('Ring-and-barrier plan with a leading protected left', (t) => {
  // N left protected, leading (φ5 before φ6 in ring 2). Every other left permitted.
  //   Barrier 1, ring 1: φ2 alone          → 30 + 4 + 2 = 36 s
  //   Barrier 1, ring 2: φ5 then φ6        → (10 + 3 + 1) + (30 + 4 + 2) = 14 + 36 = 50 s
  //   Barrier 1 lasts 50 s (the longer ring) → φ2 green is extended by 50 − 36 = 14 s to 44 s
  //   Barrier 2: φ4 and φ8, 31 s each.  C = 50 + 31 = 81 s
  // φ5 runs 0–14 (green 0–10, yellow 10–13, all-red 13–14), φ6 starts at 14.
  const s = stage8Settings({ N: { lanes: 2, L: 0, T: 0, R: 0 } }, { N: { mode: 'protected', lag: false } });
  const plan = Signal.buildPlan(s);
  t.equal('Ring 2 order in barrier 1', plan.barriers[0].rings[1].join(','), '5,6');
  t.equal('Cycle length', plan.C, 81);
  t.equal('φ2 extension', plan.phases[2].extension, 14);
  t.equal('φ2 green with extension', plan.phases[2].green, 44);
  t.equal('φ6 starts', plan.phases[6].start, 14);
  // Effective green of the arrow: g = G − l1 + e = 10 − 2 + 2 = 10 s, window 2 → 12
  t.close('φ5 effective green', plan.phases[5].g, 10, 1e-9);
  t.equal('φ5 window closes', plan.phases[5].window.close, 12);
  // What drivers see
  const show = (id, time) => { const x = Signal.indications(plan, id, time); return `${x.ball}/${x.arrow}`; };
  t.equal('t = 5: N ball and arrow green', show('N', 5), 'green/green');
  t.equal('t = 11: N arrow yellow', show('N', 11), 'green/yellow');
  t.equal('t = 20: N arrow red (protected only)', show('N', 20), 'green/red');
  t.equal('t = 5: S still red', show('S', 5), 'red/null');
  t.equal('t = 20: S green', show('S', 20), 'green/null');
});

test('Protected left capacity: c = (s0 / E_LP) · g / C', (t) => {
  // s_prot = 1900 / 1.05 = 1809.52 veh/h;  g = 10 s;  C = 81 s
  // c = 1809.52 × 10 / 81 = 223.40 veh/h;  v = 200 → X = 200 / 223.40 = 0.8953
  const s = stage8Settings({ N: { lanes: 2, L: 200, T: 400, R: 0 }, S: { lanes: 1, L: 0, T: 600, R: 0 } },
    { N: { mode: 'protected', lag: false } });
  const r = Lanes.analyzeApproach(s, 'N');
  t.close('s_prot', r.left.s_prot, 1809.52, 0.01);
  t.close('Capacity', r.groups[0].c, 223.40, 0.01);
  t.close('v/c', r.groups[0].X, 0.8953, 0.0001);
  t.close('No permitted part', r.left.c_perm, 0, 1e-12);
});

test('Protected-permitted left: arrow + gaps + free time + sneakers', (t) => {
  // N: 2 lanes, L 200, T 400, protected-permitted, leading. S: 2 lanes, T 600.
  // Plan as before: C = 81; φ5 arrow window 2–12; N through (φ2) 2–46; oncoming S through (φ6) 16–46.
  // Arrow:   c_prot = 1809.52 × 10 / 81 = 223.40
  // Permitted green not covered by the arrow: 12 → 46 = 34 s
  //   12–16: oncoming has red → free turns at 3600 / t_f = 1440 veh/h for g_f = 4 s
  //   oncoming queue: v_o = 600, s_o = 1900, g_o = 30 → g_s = 600 × (81 − 30) / (1900 − 600) = 23.538 s
  //   so gaps only from 16 + 23.538 = 39.538 to 46: g_u = 6.462 s
  //   gaps:      831.73 × 6.462 / 81 = 66.35
  //   free:      1440 × 4 / 81      = 71.11
  //   sneakers:  2 × 3600 / 81      = 88.89  (oncoming green ends at 46, same as ours)
  // c_L = 223.40 + 66.35 + 71.11 + 88.89 = 449.75 veh/h;  X = 200 / 449.75 = 0.4447
  const s = stage8Settings({ N: { lanes: 2, L: 200, T: 400, R: 0 }, S: { lanes: 2, L: 0, T: 600, R: 0 } },
    { N: { mode: 'protperm', lag: false } });
  const r = Lanes.analyzeApproach(s, 'N');
  const L = r.left;
  t.close('g_perm', L.g_perm, 34, 1e-9);
  t.close('g_f (oncoming red)', L.g_f, 4, 1e-9);
  t.close('g_s', L.g_s, 23.538, 0.001);
  t.close('g_u', L.g_u, 6.462, 0.001);
  t.close('Arrow part', L.c_prot, 223.40, 0.01);
  t.close('Gap part', L.cGap, 66.35, 0.01);
  t.close('Free part', L.cFree, 71.11, 0.01);
  t.close('Sneakers', L.cSneak, 88.89, 0.01);
  t.close('c_L', r.groups[0].c, 449.75, 0.01);
  t.close('v/c', r.groups[0].X, 0.4447, 0.0001);
  // Flashing yellow arrow after the green arrow
  const plan = Signal.buildPlan(s);
  t.equal('t = 20: flashing yellow arrow', Signal.indications(plan, 'N', 20).arrow, 'flash');

  // Same, but the arrow LAGS: ring 2 runs φ6 (oncoming S) 0–36, then φ5 (N arrow) 36–50.
  //   oncoming effective green 2–32; N arrow 38–48; N through 2–46
  //   permitted part: 2 → 38 = 36 s;  oncoming red from 32 to 38 → g_f = 6 s
  //   gaps from 2 + 23.538 = 25.538 to 32 → g_u = 6.462 s
  //   no sneakers: when the permitted green ends, the arrow comes on and the waiting cars use it
  s.leftTurns.N.lag = true;
  const lag = Lanes.analyzeApproach(s, 'N').left;
  t.close('Lagging: g_perm', lag.g_perm, 36, 1e-9);
  t.close('Lagging: g_f', lag.g_f, 6, 1e-9);
  t.close('Lagging: g_u', lag.g_u, 6.462, 0.001);
  t.close('Lagging: no sneakers', lag.cSneak, 0, 1e-12);
});

test('Simulation: protected lefts follow each other by E_LP · h', (t) => {
  // N left protected, leading: arrow window 2 → 12. Lots of oncoming traffic, which doesn't matter.
  // Headway = 1.05 × 1.8947 = 1.9895 s → lefts at 2, 3.989, 5.979, 7.968, 9.958, 11.947
  // The 7th would be at 13.937 > 12 → it waits for the next arrow: 81 + 2 = 83.
  const s = stage8Settings({ N: { lanes: 2, L: 0, T: 0, R: 0 } }, { N: { mode: 'protected', lag: false } });
  for (const id of ['N', 'S', 'E', 'W']) { s.demand[id].L = 0; s.demand[id].T = 0; s.demand[id].R = 0; }
  const sim = Traffic.createSimulation(s);
  const n = sim.approaches[0], south = sim.approaches[1];
  const lefts = [];
  for (let k = 0; k < 7; k++) { const v = { id: 100 + k, arrive: 0.01 * k, depart: null, move: 'L', lane: 0 }; n.lanes[0].vehicles.push(v); lefts.push(v); }
  for (let k = 0; k < 10; k++) south.lanes[0].vehicles.push({ id: 200 + k, arrive: 0.01 * k, depart: null, move: 'T', lane: 0 });
  for (let time = 0.5; time <= 90; time += 0.5) Traffic.advance(sim, time);
  const expected = [2, 3.989, 5.979, 7.968, 9.958, 11.947, 83];
  expected.forEach((x, k) => t.close(`Left ${k + 1}`, lefts[k].depart, x, 0.001));
});

test('Simulation: no sneaking while the oncoming green keeps going ("yellow trap")', (t) => {
  // N left protected and LAGGING: ring 2 runs φ6 (S through) 0–36, then φ5 (N arrow) 36–50.
  // N through (φ2) keeps its green until 44 (effective green to 46).
  // S has 1 lane, so its left turns are permitted. Its green ends at 32, but the
  // oncoming N traffic keeps moving until 46. Sneaking then would turn across
  // moving traffic, so the left-turner must wait.
  // 25 N through vehicles queue at 0: they cross every 1.8947 s from 2, the 24th at
  // 2 + 23 × 1.8947 = 45.58; the 25th waits for the next green at 81 + 2 = 83.
  // The S left-turner finds no 4.5 s gap during 2–32 and may not sneak, so it turns
  // at 83, right after the 25th N vehicle, when no more oncoming traffic is coming.
  const s = stage8Settings({ N: { lanes: 2, L: 0, T: 0, R: 0 }, S: { lanes: 1, L: 0, T: 0, R: 0 } },
    { N: { mode: 'protected', lag: true } });
  for (const id of ['E', 'W']) s.demand[id].T = 0;
  const sim = Traffic.createSimulation(s);
  const n = sim.approaches[0], south = sim.approaches[1];
  const oncoming = [];
  for (let k = 0; k < 25; k++) { const v = { id: 300 + k, arrive: 0.01 * k, depart: null, move: 'T', lane: 1 }; n.lanes[1].vehicles.push(v); oncoming.push(v); }
  const left = { id: 400, arrive: 0, depart: null, move: 'L', lane: 0 };
  south.lanes[0].vehicles.push(left);
  for (let time = 0.5; time <= 90; time += 0.5) Traffic.advance(sim, time);
  t.close('24th oncoming vehicle', oncoming[23].depart, 45.579, 0.001);
  t.close('Left waits for the next cycle', left.depart, 83, 0.001);
  // The formula agrees: no sneakers for S, because the oncoming green ends later (46 > 32)
  const r = Lanes.analyzeApproach(s, 'S');
  t.equal('Sneakers allowed?', r.left.sneakOK, false);
  t.close('Sneaker capacity', r.left.cSneak, 0, 1e-12);
});

test('Webster with a protected left (critical ring per barrier)', (t) => {
  // N: 2 lanes, L 200 protected (leading), T 400.  S: 1 lane, T 600.  E 300, W 350 (defaults).
  // Flow ratios: φ5 (N left) 200 / 1809.52 = 0.11053;  φ2 (N TR) 400 / 1900 = 0.21053
  //              φ6 (S) 600 / 1900 = 0.31579;  φ4 (E) 0.15789;  φ8 (W) 0.18421
  // Barrier 1: ring 1 = φ2 → Y 0.21053;  ring 2 = φ5 + φ6 → Y 0.42632 → ring 2 critical
  //   lost time: φ5 2 + (3 + 1 − 2) = 4 s,  φ6 6 s → 10 s
  // Barrier 2: ring 2 (φ8, 0.18421) critical, 6 s lost
  // Y = 0.42632 + 0.18421 = 0.61053;  L = 10 + 6 = 16 s
  // C_o = (1.5 × 16 + 5) / (1 − 0.61053) = 29 / 0.38947 = 74.46 → 75 s
  // C − L = 59:  g5 = 0.11053/0.61053 × 59 = 10.68;  g6 = 30.52;  g8 = 17.80
  // Barrier 1 = 10.68 + 4 + 30.52 + 6 = 51.20 s → ring 1: g2 = 51.20 − 6 = 45.20
  // G (= g here): G5 11, G6 31, G2 45, G8 18, G4 18
  // Final: barrier 1 = max(45 + 6, 15 + 37) = 52;  barrier 2 = 24;  C = 76
  // X_c = 0.61053 × 76 / (76 − 16) = 0.7733
  const s = stage8Settings({ N: { lanes: 2, L: 200, T: 400, R: 0 }, S: { lanes: 1, L: 0, T: 600, R: 0 } },
    { N: { mode: 'protected', lag: false } });
  const r = Webster.suggest(s);
  t.close('y5', r.phase[5].y, 0.11053, 0.00001);
  t.close('y6', r.phase[6].y, 0.31579, 0.00001);
  t.equal('Critical phases', r.criticalPhases.join(','), '5,6,8');
  t.close('Y', r.Y, 0.61053, 0.00001);
  t.close('L', r.L, 16, 1e-9);
  t.close('C_o', r.rawCycle, 74.46, 0.01);
  t.equal('C', r.cycle, 75);
  t.close('g5', r.phase[5].g, 10.68, 0.01);
  t.close('g2 (non-critical ring fills the barrier)', r.phase[2].g, 45.20, 0.01);
  t.equal('G5', r.phase[5].G, 11);
  t.equal('G6', r.phase[6].G, 31);
  t.equal('G2', r.phase[2].G, 45);
  t.equal('Final cycle', r.finalCycle, 76);
  t.close('X_c', r.Xc, 0.7733, 0.0001);
});
