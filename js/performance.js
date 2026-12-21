/*
 * performance.js — the standard formulas for judging how well a signalized
 * approach works. Pure math, no drawing, so it can be tested on its own.
 *
 * The delay formulas follow the Highway Capacity Manual (HCM) method for a
 * pretimed (fixed-time) signal with random arrivals, so:
 *   PF = 1   (progression factor: arrivals are random, not in platoons)
 *   d3 = 0   (initial-queue delay: we assume no leftover queue at the start)
 *   k  = 0.5 (incremental delay factor for pretimed control; Stage 9 adds
 *            the smaller actuated-control k, see actuatedK)
 *   I  = 1   (upstream filtering factor for an isolated intersection)
 *   T  = 0.25 h (a 15-minute analysis period)
 */
const Performance = (function () {
  const DEFAULTS = { T: 0.25, k: 0.5, I: 1 };

  // Level-of-service thresholds for signalized intersections (HCM),
  // in seconds of control delay per vehicle. Anything above 80 s is F.
  const LOS_THRESHOLDS = [
    { los: 'A', maxDelay: 10 },
    { los: 'B', maxDelay: 20 },
    { los: 'C', maxDelay: 35 },
    { los: 'D', maxDelay: 55 },
    { los: 'E', maxDelay: 80 },
  ];

  // Capacity: c = s · g / C   (veh/h)
  // The lane could move s veh/h if it had green all the time. It only gets
  // the fraction g/C of the time, so its capacity is that fraction of s.
  function capacity(satFlow, effectiveGreen, cycleLength) {
    return (satFlow * effectiveGreen) / cycleLength;
  }

  // Volume-to-capacity ratio: X = v / c
  function vcRatio(volume, cap) {
    if (cap <= 0) return Infinity;
    return volume / cap;
  }

  // Uniform delay (Webster's first term), assuming perfectly even arrivals:
  //   d1 = 0.5 · C · (1 − g/C)² / (1 − min(1, X) · g/C)
  function uniformDelay(cycleLength, effectiveGreen, X) {
    const greenRatio = effectiveGreen / cycleLength;
    return (0.5 * cycleLength * Math.pow(1 - greenRatio, 2)) /
           (1 - Math.min(1, X) * greenRatio);
  }

  // Incremental delay: extra delay from random arrivals and, when X > 1,
  // from the queue growing over the analysis period T:
  //   d2 = 900 · T · [ (X − 1) + √( (X − 1)² + 8·k·I·X / (c·T) ) ]
  function incrementalDelay(X, cap, opts = DEFAULTS) {
    const { T, k, I } = { ...DEFAULTS, ...opts };
    if (cap <= 0) return Infinity;
    return 900 * T * ((X - 1) + Math.sqrt(Math.pow(X - 1, 2) + (8 * k * I * X) / (cap * T)));
  }

  /*
   * Stage 9: k for ACTUATED control (HCM 2000). An actuated green stretches
   * when a random surge of cars arrives, so random arrivals add less delay
   * than at a fixed-time signal (k = 0.5). k depends on the passage time
   * ("unit extension", UE) and on X:
   *   k = k_min                         for X ≤ 0.5
   *   k = (1 − 2 k_min)(X − 0.5) + k_min   for 0.5 < X < 1
   *   k = 0.5                           for X ≥ 1
   * k_min = 0.04, 0.08, 0.11, 0.13, 0.15, 0.19, 0.23 for UE = 2.0, 2.5, … 5.0 s
   * (between the listed values we interpolate; outside them we use the end values).
   */
  const K_MIN_TABLE = [[2.0, 0.04], [2.5, 0.08], [3.0, 0.11], [3.5, 0.13], [4.0, 0.15], [4.5, 0.19], [5.0, 0.23]];
  function actuatedKmin(UE) {
    const t = K_MIN_TABLE;
    if (UE <= t[0][0]) return t[0][1];
    for (let i = 1; i < t.length; i++) {
      if (UE <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (UE - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
    }
    return t[t.length - 1][1];
  }
  function actuatedK(X, UE) {
    const kmin = actuatedKmin(UE);
    if (X <= 0.5) return kmin;
    if (X >= 1) return 0.5;
    return (1 - 2 * kmin) * (X - 0.5) + kmin;
  }

  // Everything for one approach in one call.
  // Control delay d = d1 · PF + d2 + d3, with PF = 1 and d3 = 0 here.
  // passageTime: give it for actuated control, so k comes from actuatedK.
  function analyzeApproach({ volume, satFlow, effectiveGreen, cycleLength, passageTime = null }) {
    const c = capacity(satFlow, effectiveGreen, cycleLength);
    const X = vcRatio(volume, c);
    const d1 = uniformDelay(cycleLength, effectiveGreen, X);
    const k = passageTime === null ? DEFAULTS.k : actuatedK(X, passageTime);
    const d2 = incrementalDelay(X, c, { k });
    const d = d1 + d2;
    return { c, X, d1, d2, d, k, los: levelOfService(d, X) };
  }

  // LOS letter from control delay. HCM (6th edition) also assigns F to any
  // lane group with v/c > 1.0, whatever the delay.
  function levelOfService(delay, X = 0) {
    if (!Number.isFinite(delay)) return '–';
    if (X > 1) return 'F';
    for (const t of LOS_THRESHOLDS) if (delay <= t.maxDelay) return t.los;
    return 'F';
  }

  // Volume-weighted average: Σ(d_i · v_i) / Σ v_i
  function weightedDelay(items) {
    let num = 0, den = 0;
    for (const { delay, volume } of items) {
      if (volume > 0 && Number.isFinite(delay)) { num += delay * volume; den += volume; }
    }
    return den > 0 ? num / den : NaN;
  }

  return {
    DEFAULTS, LOS_THRESHOLDS, capacity, vcRatio, uniformDelay, incrementalDelay, actuatedKmin, actuatedK,
    analyzeApproach, levelOfService, weightedDelay,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Performance;
