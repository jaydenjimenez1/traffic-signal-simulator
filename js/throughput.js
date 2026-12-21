/*
 * throughput.js — Stage 10b: how many cars per hour can the signal move?
 *
 * Webster's method picks the cycle with the LEAST DELAY for today's traffic.
 * This file asks a different question: how much traffic could the same
 * intersection carry, and which cycle carries the most?
 *
 * The key idea: every phase change wastes some time (start-up lost time plus
 * the unused part of yellow and all-red). That lost time L is the same every
 * cycle, so a longer cycle wastes a smaller SHARE of each hour, leaving more
 * green to move cars. With the green split in proportion to the flow ratios
 * (every critical lane group equally busy):
 *
 *   X_c = Y · C / (C − L)                      critical v/c ratio
 *   m   = 1 / X_c = (1 − L / C) / Y             how many times today's traffic it can carry
 *   V_max = m · V                               cars per hour at capacity
 *   as C → ∞:  m → 1 / Y                        the most any cycle could ever carry
 *   C for a target X:  C = L · X / (X − Y)      shortest cycle that keeps v/c at X
 *
 * The catch: longer cycles mean longer reds, so everyone waits longer.
 */
const Throughput = (function () {
  // m = (1 − L/C) / Y: traffic multiple the intersection carries at cycle C (X_c = 1)
  function capacityMultiplier(Y, L, C) {
    return (1 - L / C) / Y;
  }

  // The upper limit as the cycle gets very long: 1 / Y
  function maxMultiplier(Y) {
    return 1 / Y;
  }

  // Shortest cycle that keeps the critical v/c at X: C = L·X / (X − Y)
  function cycleForX(Y, L, X) {
    return X > Y ? (L * X) / (X - Y) : Infinity;
  }

  // Webster's green split (Steps 5–7) for a cycle length of exactly C seconds.
  function timingForCycle(settings, C) {
    return Webster.suggest(settings, { minCycle: C, maxCycle: C, roundTo: 1 });
  }

  /*
   * evaluate(settings, timing): the HCM numbers for one timing plan.
   * The busiest lane group (largest X) fills up first, so the whole
   * intersection can carry m = 1 / X_max times today's traffic.
   */
  function evaluate(settings, timing) {
    const an = Lanes.analyzeIntersection({ ...settings, timing });
    let V = 0, worst = null;
    for (const ap of an.approaches) {
      for (const g of ap.groups) {
        if (!(g.v > 0)) continue;
        V += g.v;
        if (!worst || g.X > worst.X) worst = { id: `${ap.id} ${g.id}`, X: g.X };
      }
    }
    const m = worst ? 1 / worst.X : Infinity;
    return { C: an.plan.C, V, Xmax: worst ? worst.X : 0, worst: worst ? worst.id : '–', m, throughput: V * m, delay: an.delay, los: an.los };
  }

  // Try every cycle from `from` to `to` seconds.
  // Cycles longer than `to` are left out. Pedestrian minimum greens can make
  // the real cycle longer than asked; each real cycle is listed once.
  function sweep(settings, from = 40, to = 180, step = 5) {
    const rows = [];
    for (let C = from; C <= to + 1e-9; C += step) {
      const w = timingForCycle(settings, C);
      const ev = evaluate(settings, w.finalTiming);
      if (ev.C > to + 1e-9 || rows.some((r) => Math.abs(r.C - ev.C) < 1e-9)) continue;
      rows.push({ target: C, timing: w.finalTiming, Y: w.Y, L: w.L, formulaM: capacityMultiplier(w.Y, w.L, ev.C), ...ev });
    }
    return rows;
  }

  /*
   * optimize(settings, maxCycle): the cycle (up to maxCycle) that carries
   * the most cars per hour, and the shortest cycle that still carries
   * today's traffic at v/c ≤ 0.90 (a common design target).
   */
  function optimize(settings, maxCycle = 150, targetX = 0.9) {
    const rows = sweep(settings, 40, Math.max(40, maxCycle), 5);
    if (!rows.length) return null;
    let best = rows[0];
    for (const r of rows) if (r.throughput > best.throughput + 1e-9) best = r;
    const enough = rows.find((r) => r.Xmax <= targetX) || null;
    return { rows, best, enough, targetX, Y: rows[0].Y, L: rows[0].L, V: rows[0].V };
  }

  /*
   * measure(settings, timing, level): run the simulation (no drawing) with
   * every volume multiplied by `level`: 10 min warm-up, then 1 h. Counts the
   * cars that arrived and that crossed in that hour, and how many are still
   * waiting at the end. A timing that keeps up crosses about as many as arrive;
   * one that can't leaves a growing queue.
   */
  function measure(settings, timing, level) {
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const demand = copy(settings.demand);
    for (const id of Object.keys(demand)) for (const m of ['L', 'T', 'R']) demand[id][m] *= level;
    const s = { ...settings, control: 'fixed', timing: copy(timing), leftTurns: copy(settings.leftTurns), demand };
    const sim = Traffic.createSimulation(s);
    for (let t = 1; t <= 600; t++) Traffic.advance(sim, t);
    Traffic.resetStats(sim);
    for (let t = 601; t <= 4200; t++) Traffic.advance(sim, t);
    let served = 0, waiting = 0, failing = [];
    for (const ap of sim.approaches) {
      waiting += Traffic.queueLength(ap, sim.time);
      for (const g of ap.groups) {
        served += g.stats.served;
        if (g.stats.cycles >= 3 && g.stats.failures / g.stats.cycles > 0.5) failing.push(`${ap.approach.id} ${g.id}`);
      }
    }
    let demandVph = 0;
    for (const id of Object.keys(demand)) demandVph += demand[id].L + demand[id].T + demand[id].R;
    return { served, waiting, demandVph, failing, C: sim.plan.C };
  }

  return { capacityMultiplier, maxMultiplier, cycleForX, timingForCycle, evaluate, sweep, optimize, measure };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Throughput;
