/*
 * webster.js — Webster's method for fixed-time signal timing.
 * Pure math, no drawing, so it can be tested on its own.
 *
 * F. V. Webster (1958) found the cycle length that roughly minimizes total
 * delay at an isolated fixed-time signal:
 *
 *     C_o = (1.5 · L + 5) / (1 − Y)
 *
 * where L is the total lost time per cycle and Y is the sum of the critical
 * flow ratios. The usable (effective) green time is then shared between
 * the phases in proportion to their critical flow ratios, which gives every
 * critical approach about the same v/c ratio.
 *
 * Stage 7: flow ratios are worked out per LANE GROUP (y = v / s with the
 * adjusted saturation flow s), and the critical one in each phase is the
 * lane group with the highest y. A permitted left's s depends on the timing
 * itself (how much of the green is free of oncoming queues), so its y is
 * based on the timing you have now.
 *
 * Only the GREEN times are changed. Yellow and all-red come from approach
 * speed and intersection width (a safety calculation), not from traffic volume.
 */
const Webster = (function () {
  const DEFAULT_OPTIONS = {
    roundTo: 5,      // round the cycle UP to a multiple of this, as is common practice
    minCycle: 40,    // practical limits for the cycle length, s
    maxCycle: 150,
    minGreen: 5,     // match the limits of the green inputs, s
    maxGreen: 120,
  };

  // Flow ratio: y = v / s  (the share of the lane's capacity the demand needs)
  function flowRatio(volume, satFlow) {
    return volume / satFlow;
  }

  // Lost time for a phase: t_L = l1 + l2, where l2 = Y + AR − e is the
  // clearance lost time (the part of yellow + all-red nobody uses).
  function phaseLostTime(phase, startupLost, yellowUsed) {
    const e = Math.min(yellowUsed, phase.yellow);
    return startupLost + (phase.yellow + phase.allRed - e);
  }

  // Webster's optimum cycle: C_o = (1.5 L + 5) / (1 − Y). No solution if Y ≥ 1.
  function optimalCycle(totalLostTime, sumCriticalY) {
    if (sumCriticalY >= 1) return Infinity;
    return (1.5 * totalLostTime + 5) / (1 - sumCriticalY);
  }

  // Share the effective green in proportion to critical flow ratios:
  //   g_i = (y_i / Y) · (C − L)
  function splitGreens(cycleLength, totalLostTime, criticalYs) {
    const Y = criticalYs.reduce((a, b) => a + b, 0);
    const available = cycleLength - totalLostTime;
    if (Y === 0) return criticalYs.map(() => available / criticalYs.length); // no traffic: split evenly
    return criticalYs.map((y) => (y / Y) * available);
  }

  /*
   * suggest(settings): the whole method, returning every intermediate value
   * so the page can show the working.
   */
  function suggest(settings, options = {}) {
    const opt = { ...DEFAULT_OPTIONS, ...options };
    const { phases, startupLost, yellowUsed } = settings;
    const notes = [];

    // Step 1: flow ratio of every lane group, y = v / s, using the adjusted
    // saturation flow s from lanes.js. The largest y in each phase is critical.
    const groups = [];
    for (const ap of Lanes.analyzeIntersection(settings).approaches) {
      for (const g of ap.groups) {
        groups.push({
          id: `${ap.id} ${g.id}`,
          approachId: ap.id,
          groupId: g.id,
          phaseIndex: ap.approach.phaseIndex,
          volume: g.v,
          satFlow: g.s,
          y: flowRatio(g.v, g.s),
        });
      }
    }
    const critical = phases.map((_, i) => {
      const inPhase = groups.filter((a) => a.phaseIndex === i);
      return inPhase.reduce((best, a) => (a.y > best.y ? a : best), inPhase[0]);
    });

    // Step 2: sum of critical flow ratios
    const Y = critical.reduce((sum, a) => sum + a.y, 0);

    // Step 3: lost time
    const lostTimes = phases.map((p) => phaseLostTime(p, startupLost, yellowUsed));
    const L = lostTimes.reduce((a, b) => a + b, 0);

    // Step 4: optimum cycle, rounded up and kept within practical limits
    const rawCycle = optimalCycle(L, Y);
    let cycle = Math.ceil(rawCycle / opt.roundTo) * opt.roundTo;
    if (Y >= 1) {
      cycle = opt.maxCycle;
      notes.push(`Y ≥ 1: demand is more than any cycle can serve. Using the ${opt.maxCycle} s maximum; some approaches will still fail.`);
    } else if (cycle > opt.maxCycle) {
      cycle = opt.maxCycle;
      notes.push(`Capped at the ${opt.maxCycle} s maximum cycle.`);
    } else if (cycle < opt.minCycle) {
      cycle = opt.minCycle;
      notes.push(`Raised to the ${opt.minCycle} s minimum practical cycle.`);
    }

    // Step 5 & 6: split the effective green
    const effectiveGreens = splitGreens(cycle, L, critical.map((a) => a.y));

    // Step 7: displayed green G = g + l1 − e, rounded to whole seconds and kept within limits
    const greens = effectiveGreens.map((g, i) => {
      const e = Math.min(yellowUsed, phases[i].yellow);
      const raw = g + startupLost - e;
      let G = Math.round(raw);
      if (G < opt.minGreen) { G = opt.minGreen; notes.push(`Phase ${i + 1} green raised to the ${opt.minGreen} s minimum.`); }
      if (G > opt.maxGreen) { G = opt.maxGreen; notes.push(`Phase ${i + 1} green capped at ${opt.maxGreen} s.`); }
      return { raw, G };
    });

    const finalPhases = phases.map((p, i) => ({ ...p, green: greens[i].G }));
    const finalCycle = Signal.cycleLength(finalPhases);

    // Step 8: critical v/c ratio for the whole intersection, X_c = Y · C / (C − L)
    const Xc = (Y * finalCycle) / (finalCycle - L);

    return {
      groups, critical, Y, lostTimes, L, rawCycle, cycle,
      effectiveGreens, greens, finalPhases, finalCycle, Xc, notes,
    };
  }

  return { DEFAULT_OPTIONS, flowRatio, phaseLostTime, optimalCycle, splitGreens, suggest };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Webster;
