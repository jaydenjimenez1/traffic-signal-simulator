/*
 * math.test.js — checks every formula against values calculated by hand.
 *
 * Each test shows its hand calculation in a comment. Expected values are
 * rounded, so most checks use a small tolerance (e.g. ± 0.01).
 *
 * The "default" example is the simulator's starting setup:
 *   Phase 1 (N–S): G = 30, Y = 4, AR = 2     Phase 2 (E–W): G = 25, Y = 4, AR = 2
 *   s = 1900 veh/h/lane, l1 = 2 s, e = 2 s
 *   Volumes: N 500, S 450, E 300, W 350 veh/h
 */
const { test } = TestRunner;

function defaultSettings() {
  return {
    phases: [
      { label: 'N–S', green: 30, yellow: 4, allRed: 2 },
      { label: 'E–W', green: 25, yellow: 4, allRed: 2 },
    ],
    volumes: { N: 500, S: 450, E: 300, W: 350 },
    satFlow: 1900,
    startupLost: 2,
    yellowUsed: 2,
    lookahead: 5,
    seed: 1,
  };
}

/* ======================= Signal timing (Stage 1) ======================= */

test('Cycle length: C = Σ (G + Y + AR)', (t) => {
  // S1 = 30 + 4 + 2 = 36 s;  S2 = 25 + 4 + 2 = 31 s;  C = 36 + 31 = 67 s
  const p = defaultSettings().phases;
  t.equal('Phase 1 duration S1', Signal.phaseDuration(p[0]), 36);
  t.equal('Phase 2 duration S2', Signal.phaseDuration(p[1]), 31);
  t.equal('Cycle length C', Signal.cycleLength(p), 67);
  t.equal('Phase 2 starts at', Signal.phaseStart(p, 1), 36);
});

test('Signal state at chosen moments', (t) => {
  // Phase 1: green 0–30, yellow 30–34, all-red 34–36. Phase 2: green 36–61, yellow 61–65, all-red 65–67.
  const p = defaultSettings().phases;
  const at = (time) => Signal.stateAt(time, p);
  t.equal('t = 0 → phase 1', at(0).phaseIndex, 0);
  t.equal('t = 0 → green', at(0).interval, 'green');
  t.equal('t = 30 → yellow', at(30).interval, 'yellow');
  t.close('t = 30 → 4 s of yellow left', at(30).remaining, 4, 1e-9);
  t.equal('t = 35 → all-red', at(35).interval, 'allRed');
  t.equal('t = 36 → phase 2', at(36).phaseIndex, 1);
  t.equal('t = 36 → green', at(36).interval, 'green');
  // 100 s is 100 − 67 = 33 s into the second cycle → phase 1 yellow, 34 − 33 = 1 s left
  t.equal('t = 100 → yellow', at(100).interval, 'yellow');
  t.close('t = 100 → 1 s left', at(100).remaining, 1, 1e-9);
  // Approach indications while phase 1 is green
  const s0 = at(5);
  t.equal('North sees green', Signal.indicationFor(Signal.APPROACHES[0], s0), 'green');
  t.equal('East sees red', Signal.indicationFor(Signal.APPROACHES[2], s0), 'red');
});

/* ================= Arrivals and discharge (Stage 2) ================= */

test('Saturation headway and effective green', (t) => {
  // h = 3600 / 1900 = 1.8947 s/veh
  // g1 = G − l1 + e = 30 − 2 + 2 = 30 s;  g2 = 25 − 2 + 2 = 25 s
  const s = defaultSettings();
  t.close('h = 3600 / 1900', Traffic.saturationHeadway(1900), 1.8947, 0.0001);
  t.close('g1 = 30 − 2 + 2', Traffic.effectiveGreen(s.phases[0], s), 30, 1e-9);
  t.close('g2 = 25 − 2 + 2', Traffic.effectiveGreen(s.phases[1], s), 25, 1e-9);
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
  // Phase 2 (E–W) green starts at 36 → window opens 36 + l1 = 38, closes 36 + 25 + e = 63.
  const s = defaultSettings();
  t.equal('Phase 1 window opens at 0 + 2', Traffic.nextDischargeTime(s, 0, 0), 2);
  t.equal('Phase 2, asked at 10 → waits until 38', Traffic.nextDischargeTime(s, 1, 10), 38);
  t.equal('Phase 2, asked at 50 → may go now', Traffic.nextDischargeTime(s, 1, 50), 50);
  t.equal('Phase 2, asked at 63 → next cycle 67 + 38', Traffic.nextDischargeTime(s, 1, 63), 105);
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
  const s = { ...defaultSettings(), volumes: { N: 0, S: 0, E: 0, W: 0 } };
  const sim = Traffic.createSimulation(s);
  const east = sim.approaches.find((a) => a.approach.id === 'E');
  for (let k = 0; k < 20; k++) east.vehicles.push({ id: 1000 + k, arrive: 5 + 0.1 * k, depart: null });
  const departures = [];
  for (let time = 1; time <= 135; time++) { // past the 2nd window's close at 67 + 63 = 130
    Traffic.advance(sim, time);
    for (const v of east.vehicles) if (v.depart !== null && !departures[v.id - 1000]) departures[v.id - 1000] = v.depart;
  }
  t.close('1st vehicle crosses', departures[0], 38, 1e-9);
  t.close('2nd vehicle crosses', departures[1], 39.895, 0.001);
  t.close('14th vehicle crosses', departures[13], 62.632, 0.001);
  t.close('15th vehicle waits for next green', departures[14], 105, 1e-9);
  t.close('Delay of 1st vehicle', departures[0] - 5, 33, 1e-9);
  // 14 crossed in the first green, 6 were left over → that green is a cycle failure.
  // In the second green the remaining 6 all cross → no failure.
  t.equal('Greens checked', east.stats.cycles, 2);
  t.equal('Cycle failures', east.stats.failures, 1);
  t.equal('Max queue at start of green', east.stats.maxQueue, 20);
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
  const g = Webster.splitGreens(45, 10, [0.30, 0.25]);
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
  // Critical: phase 1 → N (0.2632), phase 2 → W (0.1842);  Y = 850/1900 = 0.4474
  // L = 6 + 6 = 12 s
  // C_o = (1.5 × 12 + 5) / (1 − 0.4474) = 23 / 0.5526 = 41.62 s → round up to 45 s
  // C − L = 33 s;  g1 = 0.2632/0.4474 × 33 = 19.41 s;  g2 = 0.1842/0.4474 × 33 = 13.59 s
  // G = g + l1 − e = g → 19 s and 14 s;  final C = (19+4+2) + (14+4+2) = 45 s
  // X_c = 0.4474 × 45 / 33 = 0.610
  const r = Webster.suggest(defaultSettings());
  t.equal('Critical approach, phase 1', r.critical[0].id, 'N');
  t.equal('Critical approach, phase 2', r.critical[1].id, 'W');
  t.close('Y', r.Y, 0.4474, 0.0001);
  t.close('L', r.L, 12, 1e-9);
  t.close('C_o before rounding', r.rawCycle, 41.62, 0.01);
  t.equal('C rounded up to 5 s', r.cycle, 45);
  t.close('g1', r.effectiveGreens[0], 19.41, 0.01);
  t.close('g2', r.effectiveGreens[1], 13.59, 0.01);
  t.equal('G1', r.greens[0].G, 19);
  t.equal('G2', r.greens[1].G, 14);
  t.equal('Final cycle', r.finalCycle, 45);
  t.close('Critical v/c X_c', r.Xc, 0.610, 0.001);
});

test('Webster when demand is too high (Y ≥ 1)', (t) => {
  // N 1100/1900 = 0.579, E 900/1900 = 0.474 → Y = 1.053 ≥ 1 → use the 150 s maximum and warn
  const s = { ...defaultSettings(), volumes: { N: 1100, S: 900, E: 900, W: 800 } };
  const r = Webster.suggest(s);
  t.close('Y', r.Y, 1.053, 0.001);
  t.equal('Cycle set to maximum', r.cycle, 150);
  t.ok('A warning is shown', r.notes.length > 0);
});
