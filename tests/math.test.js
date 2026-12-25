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

/* ===================== Actuated control (Stage 9) ===================== */

// Stage 9 example settings: the defaults, run by an actuated controller.
// Minimum greens: 10 s for through phases, 5 s for left phases.
// Maximum greens: the Green column (30 s N–S, 25 s E–W). Passage time 3 s.
function actuatedSettings(demand = {}, leftTurns = {}) {
  const s = stage8Settings(demand, leftTurns);
  s.control = 'actuated';
  s.passageTime = 3;
  for (const p of [2, 4, 6, 8]) s.timing[p].minGreen = 10;
  for (const p of [1, 3, 5, 7]) s.timing[p].minGreen = 5;
  return s;
}

// A simulation with no random traffic, so vehicles can be placed by hand.
function emptyActuatedSim(demand = {}, leftTurns = {}) {
  const s = actuatedSettings(demand, leftTurns);
  for (const id of ['N', 'S', 'E', 'W']) { s.demand[id].L = 0; s.demand[id].T = 0; s.demand[id].R = 0; }
  const sim = Traffic.createSimulation(s);
  let nextId = 7000;
  const place = (id, laneIndex, move, arrive) => {
    const v = { id: nextId++, arrive, depart: null, move, lane: laneIndex };
    sim.approaches.find((a) => a.approach.id === id).lanes[laneIndex].vehicles.push(v);
    return v;
  };
  const run = (until) => { for (let time = 0.5; time <= until; time += 0.5) Traffic.advance(sim, time); };
  const greens = (p) => sim.ctrl.history.filter((h) => h.interval === 'green' && h.phase === p);
  return { sim, place, run, greens };
}

test('Actuated formulas: gap-out, extension, queue, expected green', (t) => {
  // q = 0.2 veh/s, PT = 3 s:
  //   P(gap > PT) = e^(−0.2 × 3) = e^(−0.6) = 0.54881
  //   E[ext] = (e^0.6 − 1) / 0.2 = (1.82212 − 1) / 0.2 = 4.1106 s
  //   no traffic: E[ext] = PT = 3 s
  t.close('P(gap > PT)', Actuated.gapOutProbability(0.2, 3), 0.54881, 0.00001);
  t.close('E[ext]', Actuated.expectedExtension(0.2, 3), 4.1106, 0.0001);
  t.close('E[ext] with no traffic', Actuated.expectedExtension(0, 3), 3, 1e-12);
  // Queue: v = 500, s = 1900, r = 40 s → g_s = 500 × 40 / (1900 − 500) = 14.286 s
  t.close('g_s', Actuated.queueServiceTime(500, 1900, 40), 14.286, 0.001);
  // Expected green: q = 500/3600 = 0.13889 → E[ext] = (e^0.41667 − 1) / 0.13889 = 3.7217 s
  //   G = l1 + g_s + E[ext] = 2 + 14.286 + 3.722 = 20.007 s (between 10 and 30)
  const base = { v: 500, s: 1900, r: 40, q: 500 / 3600, PT: 3, l1: 2, Gmin: 10, Gmax: 30 };
  const g = Actuated.phaseGreen(base);
  t.close('E[ext] at 500 veh/h', g.ext, 3.7217, 0.0001);
  t.close('Expected green', g.G, 20.007, 0.001);
  t.equal('Not limited', g.limit, null);
  // Same with G_max = 15 → maxes out at 15
  const gmax = Actuated.phaseGreen({ ...base, Gmax: 15 });
  t.close('Max-out', gmax.G, 15, 1e-12);
  t.equal('Limited by max', gmax.limit, 'max');
  // Light traffic, v = 50: g_s = 50 × 40 / 1850 = 1.081; E[ext] = (e^0.041667 − 1) / 0.013889 = 3.063
  //   raw = 2 + 1.081 + 3.063 = 6.144 → raised to G_min = 10
  const gmin = Actuated.phaseGreen({ ...base, v: 50, q: 50 / 3600 });
  t.close('Light traffic raw green', gmin.raw, 6.144, 0.001);
  t.equal('Limited by min', gmin.limit, 'min');
});

test('HCM incremental-delay factor k for actuated control', (t) => {
  // k_min = 0.11 for a 3.0 s unit extension; 0.095 halfway between 2.5 (0.08) and 3.0 (0.11)
  // X = 0.4 → k = k_min = 0.11
  // X = 0.75 → k = (1 − 2 × 0.11)(0.75 − 0.5) + 0.11 = 0.78 × 0.25 + 0.11 = 0.305
  // X = 1.2 → k = 0.5 (same as fixed-time)
  t.close('k_min(3.0)', Performance.actuatedKmin(3), 0.11, 1e-12);
  t.close('k_min(2.75)', Performance.actuatedKmin(2.75), 0.095, 1e-12);
  t.close('k at X = 0.4', Performance.actuatedK(0.4, 3), 0.11, 1e-12);
  t.close('k at X = 0.75', Performance.actuatedK(0.75, 3), 0.305, 1e-12);
  t.close('k at X = 1.2', Performance.actuatedK(1.2, 3), 0.5, 1e-12);
  // Example: c = 1000, X = 0.75, T = 0.25:
  //   d2 = 900 × 0.25 × [(−0.25) + √(0.0625 + 8 × 0.305 × 0.75 / 250)] = 225 × [−0.25 + √0.06982] = 225 × 0.014236 = 3.203 s
  //   (with k = 0.5 it would be 225 × [−0.25 + √0.0745] = 5.164 s)
  t.close('d2 with actuated k', Performance.incrementalDelay(0.75, 1000, { k: 0.305 }), 3.203, 0.001);
});

test('Expected actuated greens: the cycle settles where every green fits its own red', (t) => {
  // Defaults: one through lane per approach, all lefts permitted, G_min 10, G_max 30/25, PT 3.
  // Repeating the formulas converges to G2 = G6 = 14.068, G4 = G8 = 11.370 s,
  // C = (14.068 + 6) + (11.370 + 6) = 37.438 s. Check that this really is consistent:
  //   N (φ2): g = 14.068, r = 37.438 − 14.068 = 23.370
  //     g_s = 500 × 23.370 / 1400 = 8.346; E[ext] = 3.722 → G = 2 + 8.346 + 3.722 = 14.068 ✓
  //   S (φ6): g_s = 450 × 23.370 / 1450 = 7.253; E[ext] = (e^0.375 − 1)/0.125 = 3.640 → 12.893,
  //     shorter than ring 1, so φ6 rests in green until the barrier (14.068)
  //   E (φ4): r = 37.438 − 11.370 = 26.068; g_s = 300 × 26.068 / 1600 = 4.888;
  //     E[ext] = (e^0.25 − 1)/0.08333 = 3.408 → 10.296 (ring 2 is longer)
  //   W (φ8): g_s = 350 × 26.068 / 1550 = 5.886; E[ext] = 3.483 → G = 11.370 ✓
  const r = Actuated.estimate(actuatedSettings());
  t.close('C', r.C, 37.438, 0.001);
  t.close('G2', r.timing[2].green, 14.068, 0.001);
  t.close('G8', r.timing[8].green, 11.370, 0.001);
  t.close('φ2 red', r.phases[2].r, 23.370, 0.001);
  t.close('φ2 g_s', r.phases[2].g_s, 8.346, 0.001);
  t.close('φ6 own green before resting', r.phases[6].raw, 12.893, 0.001);
  t.close('φ4 own green before resting', r.phases[4].raw, 10.296, 0.001);
  t.close('φ6 shown green (rests until the barrier)', r.plan.phases[6].green, 14.068, 0.001);
});

test('Simulation: a green gaps out after PT with no vehicle', (t) => {
  // 5 N through vehicles wait at t = 0. φ2 opens at 0; they cross at
  //   2, 3.895, 5.789, 7.684, 9.579 (1.8947 s apart).
  // Last actuation 9.579 → gap-out at max(G_min = 10, 9.579 + 3) = 12.579.
  // φ6 (S, empty) reaches its minimum at 10 and rests until φ2 is done.
  // Barrier at 12.579 → E–W greens start after 4 + 2 = 6 s: 18.579.
  // Nobody comes on E–W except one car at 20 → it crosses at 18.579 + 2 = 20.579.
  // E–W gap out at their minimum: 18.579 + 10 = 28.579 (20.579 + 3 is earlier).
  // Next N–S green: 28.579 + 6 = 34.579.
  const { place, run, greens } = emptyActuatedSim();
  const vs = [0, 0.01, 0.02, 0.03, 0.04].map((a) => place('N', 0, 'T', a));
  const e = place('E', 0, 'T', 20);
  run(60);
  t.close('5th vehicle', vs[4].depart, 9.579, 0.001);
  t.close('φ2 gaps out', greens(2)[0].end, 12.579, 0.001);
  t.close('φ6 ends with φ2 (barrier)', greens(6)[0].end, 12.579, 0.001);
  t.close('φ4 starts', greens(4)[0].start, 18.579, 0.001);
  t.close('East car crosses', e.depart, 20.579, 0.001);
  t.close('φ4 ends at its minimum', greens(4)[0].end, 28.579, 0.001);
  t.close('Next φ2', greens(2)[1].start, 34.579, 0.001);
});

test('Simulation: a green maxes out at G_max', (t) => {
  // 20 N vehicles at t = 0. They keep crossing every 1.8947 s, so φ2 never gaps out:
  // it maxes out at G_max = 30. Effective green ends at 30 + 2 = 32, so the 16th
  // vehicle (2 + 15 × 1.8947 = 30.421) is the last one; the 17th waits.
  // E–W: empty → 10 s minimum, 36 → 46; next φ2 at 46 + 6 = 52 → the 17th crosses at 54.
  const { sim, place, run, greens } = emptyActuatedSim();
  const q = [];
  for (let k = 0; k < 20; k++) q.push(place('N', 0, 'T', 0.01 * k));
  run(60);
  t.close('φ2 ends at the max', greens(2)[0].end, 30, 1e-9);
  t.close('16th vehicle', q[15].depart, 30.421, 0.001);
  t.close('17th vehicle, next green', q[16].depart, 54, 1e-9);
  t.equal('Counted as a max-out', sim.ctrl.stats.phases[2].maxOuts, 1);
});

test('Simulation: a left phase with nobody waiting is skipped', (t) => {
  // N left protected, leading (φ5 before φ6). Nobody is waiting at t = 0, so φ5 is
  // skipped and φ6 starts at 0. Empty intersection: every green runs its 10 s minimum.
  // Cycle: N–S 0–10, E–W 16–26, next N–S at 32.
  // A left-turner arrives at 5 (too late for this cycle). At 32 φ5 runs: 5 s minimum,
  // 32–37; the car crosses at 32 + 2 = 34. φ6 follows after 3 + 1 = 4 s: 41.
  const { sim, place, run, greens } = emptyActuatedSim({ N: { lanes: 2, L: 0, T: 0, R: 0 } }, { N: { mode: 'protected', lag: false } });
  const left = place('N', 0, 'L', 5);
  run(70);
  t.close('First φ6 starts at once', greens(6)[0].start, 0, 1e-9);
  t.close('φ5 runs in the next cycle', greens(5)[0].start, 32, 1e-9);
  t.close('Left-turner crosses', left.depart, 34, 1e-9);
  t.close('φ5 ends at its minimum', greens(5)[0].end, 37, 1e-9);
  t.close('φ6 after φ5', greens(6)[1].start, 41, 1e-9);
  t.ok('φ5 was skipped at least once', sim.ctrl.stats.phases[5].skips >= 1);
});

/* ===================== Pedestrians and change intervals (Stage 10) ===================== */

// Three lanes north and south (north–south street 6 × 12 = 72 ft wide),
// one lane east and west (east–west street 2 × 12 = 24 ft), no traffic.
// Walk 7 s, walking speed 3.5 ft/s. Speeds: N–S 35 mph, E–W 30 mph.
function stage10Settings(control = 'fixed') {
  const s = stage8Settings({ N: { lanes: 3, L: 0, T: 0, R: 0 }, S: { lanes: 3, L: 0, T: 0, R: 0 },
    E: { lanes: 1, L: 0, T: 0, R: 0 }, W: { lanes: 1, L: 0, T: 0, R: 0 } });
  s.peds = { walk: 7, speed: 3.5, volume: { N: 0, E: 0, S: 0, W: 0 } };
  s.ite = { speedNS: 35, speedEW: 30, grade: 0 };
  if (control === 'actuated') {
    s.control = 'actuated';
    s.passageTime = 3;
    for (const p of [2, 4, 6, 8]) s.timing[p].minGreen = 10;
    for (const p of [1, 3, 5, 7]) s.timing[p].minGreen = 5;
  }
  return s;
}

function placePed(sim, id, arrive) {
  const p = { id: 9000 + arrive * 10, arrive, start: null, dir: 1 };
  sim.peds.crosswalks[id].people.push(p);
  return p;
}

test('ITE yellow and all-red', (t) => {
  // 35 mph: V = 35 × 1.467 = 51.345 ft/s
  //   Y = 1 + 51.345 / (2 × 10) = 3.567 → rounded up to 3.6 s
  //   φ2 crosses the 24 ft E–W street: W = 14 + 24 = 38 ft
  //   AR = (38 + 20) / 51.345 = 1.130 → 1.2 s
  // 30 mph: V = 44.01 ft/s → Y = 1 + 44.01 / 20 = 3.2005 → 3.3 s
  //   φ4 crosses the 72 ft N–S street: W = 14 + 72 = 86 ft → AR = 106 / 44.01 = 2.409 → 2.5 s
  // 35 mph on a 3% upgrade: Y = 1 + 51.345 / (20 + 2 × 0.03 × 32.2) = 1 + 51.345 / 21.932 = 3.341 → 3.4 s
  const r = Peds.iteChange(stage10Settings());
  t.close('V at 35 mph', r[2].V, 51.345, 1e-9);
  t.close('Y raw, 35 mph', r[2].Yraw, 3.567, 0.001);
  t.close('Y, 35 mph', r[2].Y, 3.6, 1e-9);
  t.equal('W for φ2', r[2].W, 38);
  t.close('AR raw, φ2', r[2].ARraw, 1.130, 0.001);
  t.close('AR, φ2', r[2].AR, 1.2, 1e-9);
  t.close('Y, 30 mph', r[4].Y, 3.3, 1e-9);
  t.equal('W for φ4', r[4].W, 86);
  t.close('AR raw, φ4', r[4].ARraw, 2.409, 0.001);
  t.close('AR, φ4', r[4].AR, 2.5, 1e-9);
  t.close('Left phase uses its approach (φ1 = φ2)', r[1].Y, 3.6, 1e-9);
  t.close('Y on a 3% upgrade', Peds.yellowTime(35, 3).raw, 3.341, 0.001);
  t.close('Rounded up', Peds.yellowTime(35, 3).Y, 3.4, 1e-9);
  t.close('Yellow at least 3 s', Peds.yellowTime(15, 0).Y, 3, 1e-9);
});

test('Pedestrian clearance and minimum green', (t) => {
  // North crosswalk crosses the 72 ft N–S street, served by φ4 (Y + AR = 4 + 2 = 6 s):
  //   PCT = 72 / 3.5 = 20.571 s; buffer = max(3, 6) = 6 s
  //   FDW = 20.571 − 6 = 14.571 s;  G_ped = 7 + 14.571 = 21.571 s ≤ G = 25 ✓
  // West crosswalk crosses the 24 ft E–W street, served by φ2:
  //   PCT = 24 / 3.5 = 6.857; FDW = 0.857; G_ped = 7.857 s
  // With Y + AR = 2 + 0.5 = 2.5 s (less than 3): buffer = 3,
  //   FDW = 20.571 − 3 = 17.571, G_ped = 7 + 17.571 + (3 − 2.5) = 25.071 s > 25 ✗
  const s = stage10Settings();
  const r = Peds.pedTiming(s);
  t.equal('N crosswalk served by φ4', r.N.phase, 4);
  t.equal('N crossing distance', r.N.d, 72);
  t.close('PCT', r.N.PCT, 20.571, 0.001);
  t.close('FDW', r.N.FDW, 14.571, 0.001);
  t.close('G_ped', r.N.Gped, 21.571, 0.001);
  t.ok('25 s green is long enough', r.N.ok);
  t.close('W crosswalk G_ped', r.W.Gped, 7.857, 0.001);
  s.timing[4].yellow = 2; s.timing[4].allRed = 0.5;
  const r2 = Peds.pedTiming(s);
  t.close('Buffer at least 3 s', r2.N.buffer, 3, 1e-9);
  t.close('G_ped with a short change interval', r2.N.Gped, 25.071, 0.001);
  t.ok('Now 25 s is too short', !r2.N.ok);
});

test('Expected actuated green with pedestrian calls', (t) => {
  // v_ped = 60 ped/h, red r = 30 s: P = 1 − e^(−60 × 30 / 3600) = 1 − e^(−0.5) = 0.39347
  // G = 14 s, G_ped = 21.571 s: G_e = 0.39347 × 21.571 + 0.60653 × 14 = 8.4876 + 8.4914 = 16.979 s
  // If G is already longer than G_ped, pedestrians change nothing: G_e = G.
  const r = Actuated.pedCallGreen(14, 21.571, 60, 30);
  t.close('P(call)', r.P, 0.39347, 0.00001);
  t.close('G_e', r.G, 16.979, 0.001);
  t.close('Long green unchanged', Actuated.pedCallGreen(25, 21.571, 60, 30).G, 25, 1e-12);
});

test('Pedestrian delay (HCM) and LOS', (t) => {
  // d_p = (C − g_walk)² / (2C): C = 67, Walk = 7 → 60² / 134 = 26.866 s → LOS C (20–30)
  t.close('d_p', Peds.pedDelay(67, 7), 26.866, 0.001);
  t.equal('LOS', Peds.pedLOS(26.866), 'C');
  t.equal('LOS A below 10 s', Peds.pedLOS(9.9), 'A');
  t.equal('LOS F above 60 s', Peds.pedLOS(61), 'F');
});

test('Simulation: fixed-time WALK every cycle', (t) => {
  // C = (30 + 4 + 2) + (25 + 4 + 2) = 67 s. φ2 green starts at 0, φ4 at 36.
  // West crosswalk (φ2): WALK 0–7. A person arriving at 3 walks at once (delay 0);
  //   one arriving at 10 waits for the next WALK at 67 (delay 57).
  // North crosswalk (φ4): WALK 36–43, flashing DON'T WALK 43–57.571 (14.571 s), then DON'T WALK.
  //   A person arriving at 0 starts at 36.
  const sim = Traffic.createSimulation(stage10Settings());
  const a = placePed(sim, 'W', 3), b = placePed(sim, 'W', 10), c = placePed(sim, 'N', 0);
  for (let time = 0.5; time <= 80; time += 0.5) Traffic.advance(sim, time);
  t.close('Arrives during WALK', a.start, 3, 1e-9);
  t.close('Arrives after WALK, waits a cycle', b.start, 67, 1e-9);
  t.close('North crosswalk', c.start, 36, 1e-9);
  t.equal('WALK at 40', Peds.signalAt(sim, 'N', 40), 'walk');
  t.equal('Flashing at 50', Peds.signalAt(sim, 'N', 50), 'fdw');
  t.equal('Steady at 58', Peds.signalAt(sim, 'N', 58), 'dw');
  t.close('Average delay', sim.peds.crosswalks.W.stats.totalDelay / sim.peds.crosswalks.W.stats.served, 28.5, 1e-9);
});

test('Simulation: actuated pedestrian call holds the green', (t) => {
  // No traffic: φ2/φ6 run their 10 s minimum, change 6 s → barrier 2 at 16.
  // Someone waiting at the north crosswalk (φ4) since t = 1 → WALK at 16 (delay 15),
  // and φ4 stays green for G_ped = 21.571 s: until 37.571 (its minimum alone would end it at 26).
  // Someone arriving at 20 (during WALK) goes at once.
  // Someone arriving at 24 (after WALK) waits for the next φ4: 37.571 + 6 = 43.571 (N–S),
  //   43.571 + 10 + 6 = 59.571 → WALK at 59.571.
  // The south crosswalk (φ8) has no call: no WALK there, φ8 rests in green until φ4 ends.
  const sim = Traffic.createSimulation(stage10Settings('actuated'));
  const a = placePed(sim, 'N', 1), b = placePed(sim, 'N', 20), c = placePed(sim, 'N', 24);
  for (let time = 0.5; time <= 80; time += 0.5) Traffic.advance(sim, time);
  const g4 = sim.ctrl.history.filter((h) => h.interval === 'green' && h.phase === 4);
  t.close('WALK at the start of φ4', a.start, 16, 1e-9);
  t.close('φ4 held for pedestrians', g4[0].end, 37.571, 0.001);
  t.close('Arrives during WALK', b.start, 20, 1e-9);
  t.close('Next WALK', c.start, 59.571, 0.001);
  t.equal('No WALK at the south crosswalk', Peds.signalAt(sim, 'S', 17), 'dw');
  t.equal('Pedestrian calls served by φ4', sim.ctrl.stats.phases[4].pedCalls, 2);
});

/* ===================== Most cars per hour (Stage 10b) ===================== */

test('Throughput formulas: capacity multiple and cycle for a target v/c', (t) => {
  // Defaults (two phases, one lane each): Y = 500/1900 + 350/1900 = 0.26316 + 0.18421 = 0.44737, L = 6 + 6 = 12 s
  // C = 90: m = (1 − 12/90) / 0.44737 = 0.86667 / 0.44737 = 1.93725 → 1.93725 × 1600 = 3099.6 veh/h
  // Longest possible cycle: m → 1 / 0.44737 = 2.23529
  // Shortest cycle for X = 0.90: C = 12 × 0.9 / (0.9 − 0.44737) = 10.8 / 0.45263 = 23.86 s
  const Y = 850 / 1900, L = 12;
  t.close('m at C = 90', Throughput.capacityMultiplier(Y, L, 90), 1.93725, 0.00001);
  t.close('Cars per hour at C = 90', 1600 * Throughput.capacityMultiplier(Y, L, 90), 3099.6, 0.1);
  t.close('Upper limit 1 / Y', Throughput.maxMultiplier(Y), 2.23529, 0.00001);
  t.close('Cycle for X = 0.90', Throughput.cycleForX(Y, L, 0.9), 23.86, 0.01);
  t.equal('No cycle if X ≤ Y', Throughput.cycleForX(Y, L, 0.4), Infinity);
});

test('Throughput of a timing plan at a chosen cycle', (t) => {
  // Webster split at C = 90: C − L = 78 s of effective green
  //   φ2: 78 × 0.26316 / 0.44737 = 45.88 → G = 46;  φ8: 78 × 0.18421 / 0.44737 = 32.12 → G = 32
  //   φ6 fills barrier 1 (46), φ4 fills barrier 2 (32). C = 46 + 6 + 32 + 6 = 90 s
  // Busiest lane group: W, c = 1900 × 32 / 90 = 675.6, X = 350 / 675.6 = 0.51809
  //   m = 1 / 0.51809 = 1.93016 → 1600 × 1.93016 = 3088.3 veh/h
  //   (a little below 3099.6 because the greens are rounded to whole seconds)
  const s = defaultSettings();
  const w = Throughput.timingForCycle(s, 90);
  t.equal('φ2 green', w.finalTiming[2].green, 46);
  t.equal('φ8 green', w.finalTiming[8].green, 32);
  const ev = Throughput.evaluate(s, w.finalTiming);
  t.equal('Cycle', ev.C, 90);
  t.equal('Busiest lane group', ev.worst, 'W LTR');
  t.close('X max', ev.Xmax, 0.51809, 0.00001);
  t.close('Cars per hour at capacity', ev.throughput, 3088.3, 0.1);
});

test('Most cars per hour: the longest allowed cycle, at the cost of delay', (t) => {
  // Up to 150 s, the most cars per hour is at 150 s:
  //   C − L = 138: φ2 138 × 0.58824 = 81.18 → 81; φ8 138 × 0.41176 = 56.82 → 57; C = 81 + 6 + 57 + 6 = 150
  //   N: c = 1900 × 81 / 150 = 1026, X = 500 / 1026 = 0.48733 (busiest)
  //   m = 2.05200 → 1600 × 2.05200 = 3283.2 veh/h
  // Delay at today's traffic is higher than at 90 s (it grows with the cycle).
  const s = defaultSettings();
  const o = Throughput.optimize(s, 150);
  t.equal('Best cycle', o.best.C, 150);
  t.equal('Busiest lane group', o.best.worst, 'N LTR');
  t.close('Cars per hour', o.best.throughput, 3283.2, 0.1);
  t.ok('More delay than at 90 s', o.best.delay > Throughput.evaluate(s, Throughput.timingForCycle(s, 90).finalTiming).delay);
  t.equal('Shortest cycle tried is enough for X ≤ 0.90', o.enough.C, 40);
});

/* ===================== Ramp metering (Stage 11) ===================== */
// These use the all-electronic toll, where every ramp car waits in one line.

test('Freeway capacity and the flow–density diagram', (t) => {
  // HCM: c = 2200 + 10 (FFS − 50) = 2200 + 10 × 15 = 2350 pc/h/ln at 65 mph (max 2400)
  // 3 lanes: Q = 3 × 2350 = 7050 veh/h; k_c = 7050 / 65 = 108.46 veh/mi
  // k_j = 3 × 190 = 570 veh/mi; w = 7050 / (570 − 108.46) = 7050 / 461.54 = 15.275 mph
  // 10% capacity drop: 0.9 × 7050 = 6345 veh/h
  t.equal('Lane capacity at 65 mph', Ramp.laneCapacity(65), 2350);
  t.equal('Lane capacity capped at 2400', Ramp.laneCapacity(75), 2400);
  const d = Ramp.diagram(Ramp.DEFAULTS);
  t.equal('Q', d.Q, 7050);
  t.close('Critical density', d.kc, 108.4615, 0.0001);
  t.equal('Jam density', d.kj, 570);
  t.close('Backward wave speed', d.w, 15.275, 0.001);
  t.equal('Discharge after breakdown', d.Qdrop, 6345);
});

test('Ramp storage, meter rate and the input–output queue', (t) => {
  // Storage: 2000 ft × 2 lanes / 25 ft = 160 cars
  // Demand–capacity rate: r = 7050 − 6300 = 750 veh/h (limits 2 × 240 = 480 to 2 × 900 = 1800)
  // Queue in the peak hour: excess = 800 − 750 = 50 veh/h → 50 cars; fills 160 in 160 / 50 = 3.2 h = 192 min
  // Wait ≈ 50 / 750 h = 4 min
  // Responsive meter: r = 0.99 × 7050 − 6300 = 6979.5 − 6300 = 679.5 veh/h
  const p = Ramp.DEFAULTS;
  t.equal('Storage', Ramp.storage(p), 160);
  const r = Ramp.demandCapacityRate(p);
  t.equal('Meter rate', r.rate, 750);
  t.equal('Slowest rate', r.min, 480);
  t.equal('Fastest rate', r.max, 1800);
  t.equal('Rate never below the minimum', Ramp.demandCapacityRate({ ...p, upstream: 6900 }).rate, 480);
  const q = Ramp.rampQueue(800, 750, 1, 160);
  t.equal('Excess', q.excess, 50);
  t.equal('Queue after 1 h', q.queue, 50);
  t.close('Time to fill', q.fillMin, 192, 1e-9);
  t.close('Wait', q.waitMin, 4, 1e-9);
  t.close('Responsive rate', Ramp.responsiveRate(7050, 99, 6300, r), 679.5, 1e-9);
});

test('Merge and shockwave', (t) => {
  // Ramp share p = 2 / (3 + 2) = 0.4. Mainline 6300 + ramp 850 = 7150 > R = 7050:
  //   ramp = mid(850, 7050 − 6300 = 750, 0.4 × 7050 = 2820) = 850 (it needs less than its share)
  //   main = mid(6300, 7050 − 850 = 6200, 0.6 × 7050 = 4230) = 6200
  // After breakdown (ramp 850): mainline in the queue q = 6345 − 850 = 5495 veh/h
  //   k = 570 − 5495 / 15.275 = 210.262 veh/mi; arriving k = 6300 / 65 = 96.923 veh/mi
  //   u = (5495 − 6300) / (210.262 − 96.923) = −805 / 113.339 = −7.103 mph (the back moves upstream)
  const mg = Ramp.merge(6300, 850, 7050, 0.4);
  t.equal('Ramp flow', mg.ramp, 850);
  t.equal('Mainline flow', mg.main, 6200);
  const mg2 = Ramp.merge(7000, 2000, 7050, 0.4);
  t.equal('Both full: mainline gets the rest', mg2.main, 5050);
  const b = Ramp.breakdown({ ...Ramp.DEFAULTS, toll: 'electronic', ramp: 850 });
  t.equal('Mainline flow in the queue', b.qMain, 5495);
  t.close('Queue density', b.kQueue, 210.262, 0.001);
  t.close('Shockwave speed', b.u, -7.103, 0.001);
  t.equal('No breakdown if demand fits', Ramp.breakdown({ ...Ramp.DEFAULTS, toll: 'electronic', ramp: 700 }), null);
});

test('Ramp simulation: no meter breaks down, the fixed meter does not', (t) => {
  // Demand rises from 70% to 100% between minutes 30 and 45. With no meter it passes
  // Q = 7050 when 7100 f = 7050, f = 0.99296: t = 30 + 15 × (0.99296 − 0.7) / 0.3 = 44.6 min.
  // After that the merge discharges about 6345 veh/h.
  const none = Ramp.simulate({ toll: 'electronic', meter: 'none' }).totals;
  t.ok('Breaks down between 44 and 48 min', none.breakdownMin > 44 && none.breakdownMin < 48);
  t.close('Peak-hour discharge ≈ 6345', none.peakOut, 6345, 60);
  // Fixed meter at 750: the ramp is above 750 when 800 f > 750, f > 0.9375,
  // from 30 + 15 × 0.2375 / 0.3 = 41.875 min. The excess rises to 50 veh/h over 3.125 min:
  //   0.5 × 50 × 3.125 / 60 = 1.302 cars; the peak hour adds 50; the fall adds 1.302 → 52.60 cars
  //   longest wait ≈ 52.6 / 750 h = 4.21 min
  const r = Ramp.simulate({ toll: 'electronic', meter: 'fixed', rate: 750 });
  const f = r.totals;
  t.equal('No breakdown', f.breakdownMin, null);
  t.close('Peak-hour discharge ≈ 7050', f.peakOut, 7050, 10);
  t.close('Longest ramp queue', f.maxQueue, 52.60, 0.1);
  t.close('Longest wait', f.maxWaitMin, 4.21, 0.15);
  t.ok('Less total delay than no meter', f.totalDelay < none.totalDelay / 5);
  t.close('No cars lost', f.arrived - f.departed - f.left, 0, 1e-6);
});

test('Ramp simulation: spillback and the queue override', (t) => {
  // Ramp 1000 veh/h with r = 750: excess 250 veh/h fills 160 cars in 160 / 250 h = 38 min.
  // Without the override the queue spills onto the street; with it, the meter lets more in.
  const off = Ramp.simulate({ toll: 'electronic', meter: 'fixed', rate: 750, ramp: 1000, override: false }).totals;
  t.ok('Spills back without the override', off.spillMin > 30);
  const on = Ramp.simulate({ toll: 'electronic', meter: 'fixed', rate: 750, ramp: 1000, override: true }).totals;
  t.equal('No spillback with the override', on.spillMin, 0);
  t.ok('Queue held at about 90% of storage', on.maxQueue < 0.9 * 160 + 1);
  t.ok('But the extra cars break down the merge', on.breakdownMin !== null);
});

/* ===================== Toll plaza and merge lane (Stages 21 and 22) ===================== */

test('Toll plaza: cars per hour each lane serves', (t) => {
  // Ramp 800, 45% cash: cash 360 → only 350 get through; E-PASS 440 (of 1200) → 790 in all.
  // 60% cash: 480 → 350, plus 320 → 670. All-electronic: 2 × 1800 = 3600.
  const p = Ramp.DEFAULTS;
  t.close('45% cash', Ramp.tollServed(p, 800), 790, 1e-9);
  t.close('60% cash', Ramp.tollServed({ ...p, cashPct: 60 }, 800), 670, 1e-9);
  t.close('Nobody pays cash, too many E-PASS cars', Ramp.tollServed({ ...p, cashPct: 0 }, 1500), 1200, 1e-9);
  t.equal('All-electronic', Ramp.tollCapacity({ ...p, toll: 'electronic' }).cap, 3600);
  t.equal('No toll', Ramp.tollCapacity({ ...p, toll: 'none' }).cap, 4000);
});

test('Toll plaza: the cash line never holds up E-PASS', (t) => {
  // 60% cash, no meter: 6300 + 670 = 6970 ≤ 7050, so the merge never breaks down.
  // Cash line: 480 f > 350 when f > 0.72917, from 30 + 15 × 0.02917 / 0.3 = 31.458 min. The excess rises to
  // 130 veh/h over 13.542 min: 0.5 × 130 × 13.542 / 60 = 14.67 cars; peak hour 130; fall 14.67 → 159.34 cars
  // Longest cash wait ≈ 159.34 / 350 h = 27.3 min. E-PASS: 320 is far under 1200 → no line, no wait.
  const slow = { cashPct: 60, meter: 'none' };
  const s = Ramp.simulate(slow).totals;
  t.close('Longest cash line', s.maxCash, 159.34, 0.3);
  t.close('Longest cash wait', s.cashWaitMin, 27.3, 0.3);
  t.close('No E-PASS line', s.maxEpass, 0, 1e-6);
  t.equal('No E-PASS wait', s.epassWaitMin, 0);
  t.equal('No breakdown', s.breakdownMin, null);
  t.equal('Formula agrees: no breakdown', Ramp.breakdown({ ...Ramp.DEFAULTS, ...slow }), null);
  t.ok('The cash lane (80 cars) spills onto the street', s.spillMin > 0);
  t.close('No cars lost', s.arrived - s.departed - s.left, 0, 1e-6);
  // A meter stops both lanes. At 600/h for 800 cars, with 20% cash (160/h), each lane gets up to half (300):
  // cash gets its 160 and E-PASS the other 440 of its 640, so only E-PASS builds a line.
  const m = Ramp.simulate({ cashPct: 20, meter: 'fixed', rate: 600, override: false }).totals;
  t.close('Meter: cash keeps up', m.maxCash, 0, 1e-6);
  t.ok('Meter: E-PASS has to wait', m.maxEpass > 200);
  t.close('Meter: no cars lost', m.arrived - m.departed - m.left, 0, 1e-6);
});

test('Merge lane length: HCM merge density', (t) => {
  // 3 lanes, vF = 6300, vR = 750, L_A = 1200 ft: P_FM = 0.5775 + 0.000028 × 1200 = 0.6111
  //   v12 = 6300 × 0.6111 = 3849.93; lane 3 gets 2450.07 (under 2700 and under 1.5 × 1924.97: fine)
  //   D = 5.475 + 0.00734 × 750 + 0.0078 × 3849.93 − 0.00627 × 1200 = 5.475 + 5.505 + 30.0295 − 7.524 = 33.485 → D
  // L_A = 300 ft: P_FM = 0.5859, v12 = 3691.17, D = 5.475 + 5.505 + 28.7911 − 1.881 = 37.890 → E
  // 2 lanes: everyone is in lanes 1–2. vF = 3000, vR = 500, 1200 ft: D = 5.475 + 3.67 + 23.4 − 7.524 = 25.021 → C
  // 4 lanes, vF = 6000, vR = 800, 1200 ft: P_FM = 0.2178 − 0.1 + 13.38 / 45 = 0.415133; v12 = 2490.8
  //   outer lanes (6000 − 2490.8) / 2 = 1754.6 ≤ 1.5 × 1245.4: fine. D = 5.475 + 5.872 + 19.4282 − 7.524 = 23.251 → C
  const p = Ramp.DEFAULTS;
  const long = Ramp.mergeQuality(p, 6300, 750), short = Ramp.mergeQuality({ ...p, accelFt: 300 }, 6300, 750);
  t.close('v12', long.v12, 3849.93, 0.001);
  t.close('Density, 1200 ft', long.density, 33.485, 0.001);
  t.equal('Grade, 1200 ft', long.los, 'D');
  t.close('Density, 300 ft', short.density, 37.890, 0.001);
  t.equal('Grade, 300 ft', short.los, 'E');
  t.close('2 lanes', Ramp.mergeQuality({ ...p, mainLanes: 2 }, 3000, 500).density, 25.021, 0.001);
  t.close('4 lanes', Ramp.mergeQuality({ ...p, mainLanes: 4 }, 6000, 800).density, 23.251, 0.001);
  t.equal('Over capacity is F', Ramp.mergeQuality(p, 6300, 800).los, 'F');
  t.equal('5 lanes: not covered', Ramp.mergeQuality({ ...p, mainLanes: 5 }, 6300, 800), null);
});

/* ===================== Exit before the on-ramp (Stage 24) ===================== */

test('Exit: cars left on the freeway, and where the exit is', (t) => {
  // v_up = 7000, 10% exit: 700 get off, v_thru = 0.9 × 7000 = 6300. No exit: all 7000 stay.
  // 11,000 cars on 5 lanes (Q = 11,750) at 25%: 2750 want off but the ramp carries 2000,
  //   so only 2000 / 0.25 = 8000 cars get past the exit's spot: v_thru = 0.75 × 8000 = 6000
  // 8000 cars on 3 lanes: the freeway brings only Q = 7050: v_thru = 0.9 × 7050 = 6345
  // Distance: 0.8 + 1.4 × 2000 / 5280 = 1.3303 mi
  const p = { ...Ramp.DEFAULTS, upstream: 7000, exitPct: 10 };
  t.close('10% exit', Ramp.throughFlow(p), 6300, 1e-9);
  t.equal('No exit', Ramp.throughFlow({ ...p, exitPct: 0 }), 7000);
  t.close('Exit ramp full', Ramp.throughFlow({ ...p, mainLanes: 5, upstream: 11000, exitPct: 25 }), 6000, 1e-9);
  t.close('Freeway full', Ramp.throughFlow({ ...p, upstream: 8000 }), 6345, 1e-9);
  t.close('Distance to the merge', Ramp.exitDistance(p), 1.3303, 1e-4);
  t.close('Room for the ramp: 7050 − 6300', Ramp.demandCapacityRate(p).raw, 750, 1e-9);
});

test('Exit: diverge rule', (t) => {
  // Plenty of room: 5000 arrive, 10% off: 4500 drive on, 500 exit
  // Jam ahead takes only 3600: total = 3600 / 0.9 = 4000, so 400 exit even though the exit ramp is empty
  // Exit ramp full: 25% of 9000 = 2250 > 2000: total = 2000 / 0.25 = 8000, so 6000 drive on
  const a = Ramp.diverge(5000, 7050, 0.1), b = Ramp.diverge(5000, 3600, 0.1), c = Ramp.diverge(9000, 11750, 0.25);
  t.close('Free: drive on', a.main, 4500, 1e-9);
  t.close('Free: exit', a.exit, 500, 1e-9);
  t.close('Jam ahead: drive on', b.main, 3600, 1e-9);
  t.close('Jam ahead: exiting cars are stuck too', b.exit, 400, 1e-9);
  t.close('Exit full: exit', c.exit, 2000, 1e-9);
  t.close('Exit full: drive on', c.main, 6000, 1e-9);
});

test('Exit: 15% getting off prevents the jam that 10% does not', (t) => {
  // All-electronic toll, no meter. 10%: 6300 + 800 = 7100 > 7050: jams. 15%: 5950 + 800 = 6750: fits.
  // With 15%, 0.15 × 7000 = 1050 cars get off in the peak hour and 6750 pass the merge.
  // With 10%, the jam reaches the exit, so fewer than 700 get off.
  const base = { toll: 'electronic', meter: 'none', upstream: 7000 };
  const few = Ramp.simulate({ ...base, exitPct: 10 }).totals, more = Ramp.simulate({ ...base, exitPct: 15 }).totals;
  t.ok('10%: jams', few.breakdownMin !== null);
  t.ok('10%: exiting drivers get stuck', few.peakExit < 690);
  t.equal('15%: never jams', more.breakdownMin, null);
  t.close('15%: cars that got off', more.peakExit, 1050, 1);
  t.close('15%: cars past the merge', more.peakOut, 6750, 5);
  t.close('No cars lost, 10%', few.arrived - few.departed - few.left, 0, 1e-6);
  t.close('No cars lost, 15%', more.arrived - more.departed - more.left, 0, 1e-6);
});

/* ===================== Corridor coordination (Stage 12) ===================== */

test('Corridor: travel times and green-wave offsets', (t) => {
  // v = 35 × 1.467 = 51.345 ft/s. Signals at 0, 1200, 2700, 3700 ft.
  // t = x / v: 1200 / 51.345 = 23.371 s, 2700 / 51.345 = 52.585 s, 3700 / 51.345 = 72.062 s
  // Eastbound offsets = t mod 90: 0, 23.371, 52.585, 72.062
  // Westbound offsets = −t mod 90: 0, 66.629, 37.415, 17.938
  // Alternate timing works both ways when d = v C / 2 = 51.345 × 90 / 2 = 2310.5 ft
  const p = Corridor.DEFAULTS;
  const x = Corridor.positions(p.signals);
  t.equal('Last signal at', x[3], 3700);
  t.close('Travel time to signal 2', Corridor.travelTime(1200, 35), 23.371, 0.001);
  const eb = Corridor.offsetsEB(p), wb = Corridor.offsetsWB(p);
  t.close('EB offset, signal 3', eb[2], 52.585, 0.001);
  t.close('EB offset, signal 4', eb[3], 72.062, 0.001);
  t.close('WB offset, signal 2', wb[1], 66.629, 0.001);
  t.close('WB offset, signal 4', wb[3], 17.938, 0.001);
  t.close('Spacing for alternate timing', Corridor.alternateSpacing(35, 90), 2310.5, 0.1);
});

test('Corridor: bandwidth by hand', (t) => {
  // Two signals 10 s apart (513.45 ft at 35 mph), C = 60, both greens 30 s.
  // Offset 10: EB windows start at 0 − 0 = 0 and 10 − 10 = 0 → they line up: b = 30.
  //   WB starts: signal 1: 0 − 10 = −10 → 50; signal 2: 10 − 0 = 10.
  //   Windows [50, 80) = [50, 60) + [0, 20) and [10, 40) overlap on [10, 20): b = 10.
  // Offset 0: EB starts 0 and −10 → 50: overlap [0, 20) → 20. WB: 50 and 0 → 20.
  const mk = (off) => ({ speed: 35, cycle: 60, signals: [{ spacing: 0, green: 30, offset: 0 }, { spacing: 10 * 35 * 1.467, green: 30, offset: off }] });
  t.close('Offset 10, EB', Corridor.bandwidth(mk(10), 'EB').width, 30, 1e-9);
  t.close('Offset 10, WB', Corridor.bandwidth(mk(10), 'WB').width, 10, 1e-9);
  t.close('Offset 0, EB', Corridor.bandwidth(mk(0), 'EB').width, 20, 1e-9);
  t.close('Offset 0, WB', Corridor.bandwidth(mk(0), 'WB').width, 20, 1e-9);
  // Default corridor with the eastbound offsets: every window starts together, so b = shortest green = 45 s (50% of C)
  const p = Corridor.DEFAULTS;
  const q = { ...p, signals: p.signals.map((s, i) => ({ ...s, offset: Corridor.offsetsEB(p)[i] })) };
  const b = Corridor.bandwidth(q, 'EB');
  t.close('Default EB wave', b.width, 45, 1e-6);
  t.close('Efficiency', b.efficiency, 0.5, 1e-6);
});

test('Corridor: best offsets for both directions', (t) => {
  // The search can't do worse than either one-way wave on b_EB + b_WB (each gives 45 + 0).
  const p = Corridor.DEFAULTS;
  const offs = Corridor.optimizeBoth(p);
  const q = { ...p, signals: p.signals.map((s, i) => ({ ...s, offset: offs[i] })) };
  const e = Corridor.bandwidth(q, 'EB').width, w = Corridor.bandwidth(q, 'WB').width;
  t.equal('Signal 1 stays at 0', offs[0], 0);
  t.ok('Sum of bandwidths at least 45 s', e + w >= 45 - 1e-9);
  t.ok('Both directions get a band', e > 0 && w > 0);
});

test('Corridor simulation: a green wave stops cars only at the first signal', (t) => {
  // Two signals 1200 ft apart, C = 90, greens 45 s, 300 veh/h eastbound, offset = 23.371 s.
  // At signal 1 (HCM): d1 = 0.5 × 90 × (1 − 0.5)² / (1 − 0.333 × 0.5) = 11.25 / 0.8333 = 13.5 s
  //   d2 = 900 × 0.25 × [(0.333 − 1) + √((0.333 − 1)² + 8 × 0.5 × 0.5 × 0.333 / (900 × 0.25))] = 1.0 s → about 14.5 s
  // Stopped: red 45 s + queue clearance 3.75 × 2 / (1 − 300/1800) = 9 s → (45 + 9) / 90 = 0.60 of cars
  // At signal 2 every car arrives on green, so it adds nothing.
  const two = { speed: 35, cycle: 90, satFlow: 1800, demandEB: 300, demandWB: 0, seed: 12,
    signals: [{ spacing: 0, green: 45, offset: 0 }, { spacing: 1200, green: 45, offset: 23.371 }] };
  const s = Corridor.simulate(two).EB;
  t.equal('Every car reaches signal 2 on green', s.onGreen, 1);
  t.close('Delay ≈ 14.5 s', s.delay, 14.5, 1.5);
  t.close('Stops ≈ 0.60 per car', s.stops, 0.6, 0.06);
  const z = Corridor.simulate({ ...two, signals: two.signals.map((g) => ({ ...g, offset: 0 })) }).EB;
  t.ok('No coordination: more delay', z.delay > s.delay + 5);
  t.ok('No coordination: some cars meet red at signal 2', z.onGreen < 0.9);
});

/* ===================== Resting sensor light and time of day (Stage 19) ===================== */

test('Resting sensor light: stays green until a car at the red starts the countdown', (t) => {
  // Nobody around: N–S (φ2, φ6) keeps its green. An E car reaches the red at t = 40: the call.
  // N cars cross at 39, 41 and 43. The latest end is 40 + G_max = 70, but the gap comes first:
  //   43 + PT = 46. E–W green starts at 46 + 4 + 2 = 52; the E car crosses at 52 + 2 = 54.
  //   φ4 ends at its minimum, 52 + 10 = 62, and the light returns to N–S at 68 and rests.
  // At t = 42 the longest the E car could wait is (70 − 42) + 6 = 34 s.
  const { sim, place, run, greens } = emptyActuatedSim();
  sim.settings.rest = true;
  place('N', 0, 'T', 39);
  place('N', 0, 'T', 41);
  place('N', 0, 'T', 43);
  const e = place('E', 0, 'T', 40);
  run(42);
  t.close('Longest wait shown at t = 42', Traffic.signalView(sim, 42).toGreen.E, 34, 1e-9);
  for (let time = 42.5; time <= 300; time += 0.5) Traffic.advance(sim, time);
  t.close('φ2 ends 3 s after the last car', greens(2)[0].end, 46, 0.001);
  t.close('φ4 starts', greens(4)[0].start, 52, 0.001);
  t.close('E car crosses', e.depart, 54, 0.001);
  t.close('φ4 ends at its minimum', greens(4)[0].end, 62, 0.001);
  t.close('Back to N–S', greens(2)[1].start, 68, 0.001);
  t.equal('…which then rests in green', greens(2)[1].end, null);
  t.equal('Only one E–W green', greens(4).length, 1);
});

test('Resting sensor light: steady traffic can hold the green only until the countdown ends', (t) => {
  // N cars cross every 2 s (always closer than PT = 3 s). E car at t = 40 → φ2 ends at 40 + 30 = 70.
  const { sim, place, run, greens } = emptyActuatedSim();
  sim.settings.rest = true;
  for (let a = 5; a < 100; a += 2) place('N', 0, 'T', a);
  const e = place('E', 0, 'T', 40);
  run(90);
  t.close('φ2 ends at call + G_max', greens(2)[0].end, 70, 1e-9);
  t.close('E car crosses', e.depart, 78, 0.001);
  t.equal('Counted as a max-out', sim.ctrl.stats.phases[2].maxOuts, 1);
});

test('Resting sensor light: push buttons', (t) => {
  // Beside the resting green (E and W crosswalks, φ6 and φ2): WALK at once, no red needed.
  // Across the main street (N crosswalk, φ4): the button is a call. At t = 50, φ2 has been
  // quiet for long, so it ends right away: φ4 and WALK start at 50 + 6 = 56.
  const s = stage10Settings('actuated');
  s.passageTime = 3;
  s.rest = true;
  for (const p of [2, 4, 6, 8]) s.timing[p].minGreen = 10;
  for (const id of ['N', 'S', 'E', 'W']) s.peds.volume[id] = 0;
  const sim = Traffic.createSimulation(s);
  const push = (id, arrive) => { const p = { id: 1, arrive, start: null, dir: 1 }; sim.peds.crosswalks[id].people.push(p); return p; };
  const beside = push('W', 30), across = push('N', 50);
  for (let time = 0.5; time <= 80; time += 0.5) Traffic.advance(sim, time);
  t.close('Beside the green: walks at once', beside.start, 30, 1e-9);
  t.close('Across: walks after the change', across.start, 56, 1e-9);
});

test('Time of day: traffic, direction and plans', (t) => {
  // share(17) = 1.00; share(7.5) = (0.92 + 0.90) / 2 = 0.91
  // Direction at 8 AM: N and W 1 + 0.2 = 1.2, S and E 0.8; at 5 PM the other way round.
  //   At 7:30: 1 − 0.5 / 2 = 0.75 of the way → 1 + 0.2 × 0.75 = 1.15
  // N through 450 at 7:30: 450 × 0.91 × 1.15 = 470.9 → 471; S 420 × 0.91 × 0.85 = 324.9 → 325
  t.close('Share at 5 PM', Daytime.share(17), 1, 1e-12);
  t.close('Share at 7:30 AM', Daytime.share(7.5), 0.91, 1e-9);
  t.close('Midnight wraps', Daytime.share(23.5), (0.14 + 0.08) / 2, 1e-9);
  t.close('N at 8 AM', Daytime.direction('N', 8), 1.2, 1e-9);
  t.close('N at 5 PM', Daytime.direction('N', 17), 0.8, 1e-9);
  t.close('S at noon', Daytime.direction('S', 12), 1, 1e-9);
  const base = { N: { lanes: 3, L: 0, T: 450, R: 0 }, S: { lanes: 3, L: 0, T: 420, R: 0 } };
  t.equal('N through at 7:30', Daytime.demandAt(base, 7.5).N.T, 471);
  t.equal('S through at 7:30', Daytime.demandAt(base, 7.5).S.T, 325);
  t.equal('11 PM', Daytime.periodAt(23).id, 'night');
  t.equal('5:59 AM', Daytime.periodAt(5.99).id, 'night');
  t.equal('6 AM', Daytime.periodAt(6).id, 'am');
  t.equal('5:30 PM', Daytime.clock(17.5), '5:30 PM');
  t.equal('Midnight', Daytime.clock(0), '12:00 AM');
  // Busiest N volume inside the morning rush is at 8 AM: 450 × 0.90 × 1.2 = 486;
  // just before, at 7:45: 450 × 0.905 × 1.175 = 478.5
  t.equal('Design volume, morning', Daytime.designDemand(base, Daytime.periodAt(8)).N.T, 486);
});
