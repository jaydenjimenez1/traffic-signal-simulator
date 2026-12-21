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
 * the critical phases in proportion to their flow ratios, which gives every
 * critical movement about the same v/c ratio.
 *
 * STAGE 8: RING-AND-BARRIER
 * With protected left turns there can be up to 4 phases per barrier (2 in
 * each ring). Each phase's flow ratio y is the largest y = v/s of the lane
 * groups it serves. In each barrier, the CRITICAL RING is the one whose
 * phases add up to the larger y: it decides how long the barrier must be.
 *   Y = sum over both barriers of the critical ring's y values
 *   L = lost time of the phases on that "critical path"
 * Critical phases share C − L in proportion to y. The other ring in each
 * barrier then shares the same barrier time in proportion to its own y.
 *
 * Flow ratios use the adjusted saturation flows from lanes.js:
 *   through phase: the largest of its TR (or LTR) group's y and, when the
 *                  left turn is permitted, the left lane's y
 *   left phase, protected only:   y = v_L / s_prot
 *   left phase, protected+permitted: only the left-turners the permitted
 *                  green can't handle need the arrow: y = max(0, v_L − c_perm) / s_prot
 * A permitted left's s depends on the timing itself, so it uses the timing
 * you have now.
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

  // Flow ratio: y = v / s  (the share of the lanes' capacity the demand needs)
  function flowRatio(volume, satFlow) {
    return satFlow > 0 ? volume / satFlow : 0;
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

  // Share effective green in proportion to flow ratios: g_i = (y_i / Y) · available
  function splitGreens(available, ys) {
    const Y = ys.reduce((a, b) => a + b, 0);
    if (Y === 0) return ys.map(() => available / ys.length); // no traffic: split evenly
    return ys.map((y) => (y / Y) * available);
  }

  // Flow ratio of every active phase, and which lane group sets it.
  function phaseFlowRatios(settings, analysis) {
    const plan = analysis.plan;
    const rows = {};
    for (const p of plan.order) {
      const ph = plan.phases[p];
      const ap = analysis.approaches.find((a) => a.id === ph.approach);
      const options = [];
      if (ph.move === 'T') {
        for (const g of ap.groups) {
          if (g.id === 'L' && ap.mode !== 'permitted') continue; // left has its own phase
          options.push({ group: `${ap.id} ${g.id}`, volume: g.v, satFlow: g.s, y: flowRatio(g.v, g.s) });
        }
      } else {
        const vL = settings.demand[ap.id].L;
        const L = ap.left;
        const need = ap.mode === 'protperm' ? Math.max(0, vL - L.c_perm) : vL;
        options.push({ group: `${ap.id} L`, volume: need, satFlow: L.s_prot, y: flowRatio(need, L.s_prot), protperm: ap.mode === 'protperm', c_perm: L.c_perm, vL });
      }
      const best = options.reduce((a, b) => (b.y > a.y ? b : a), options[0]);
      rows[p] = {
        phase: p, label: ph.label, ring: ph.ring, barrier: ph.barrier, options, ...best,
        tL: phaseLostTime(settings.timing[p], settings.startupLost, settings.yellowUsed),
      };
    }
    return rows;
  }

  /*
   * suggest(settings): the whole method, returning every intermediate value
   * so the page can show the working.
   */
  function suggest(settings, options = {}) {
    const opt = { ...DEFAULT_OPTIONS, ...options };
    const notes = [];
    const analysis = Lanes.analyzeIntersection(settings);
    const plan = analysis.plan;

    // Step 1: flow ratio of every phase
    const phase = phaseFlowRatios(settings, analysis);

    // Step 2: critical ring in each barrier
    const barriers = plan.barriers.map((b) => {
      const rings = b.rings.map((seq, r) => ({
        ring: r + 1,
        phases: seq,
        Y: seq.reduce((sum, p) => sum + phase[p].y, 0),
        L: seq.reduce((sum, p) => sum + phase[p].tL, 0),
      }));
      // Larger total y is critical; on a tie, the ring that loses more time.
      const crit = rings[0].Y > rings[1].Y || (rings[0].Y === rings[1].Y && rings[0].L >= rings[1].L) ? 0 : 1;
      return { num: b.num, rings, critical: crit };
    });
    const criticalPhases = barriers.flatMap((b) => b.rings[b.critical].phases);
    for (const p of criticalPhases) phase[p].critical = true;

    // Step 3: Y and L along the critical path
    const Y = barriers.reduce((sum, b) => sum + b.rings[b.critical].Y, 0);
    const L = barriers.reduce((sum, b) => sum + b.rings[b.critical].L, 0);

    // Step 4: optimum cycle, rounded up and kept within practical limits
    const rawCycle = optimalCycle(L, Y);
    let cycle = Math.ceil(rawCycle / opt.roundTo) * opt.roundTo;
    if (Y >= 1) {
      cycle = opt.maxCycle;
      notes.push(`Y ≥ 1: demand is more than any cycle can serve. Using the ${opt.maxCycle} s maximum; some movements will still fail.`);
    } else if (cycle > opt.maxCycle) {
      cycle = opt.maxCycle;
      notes.push(`Capped at the ${opt.maxCycle} s maximum cycle.`);
    } else if (cycle < opt.minCycle) {
      cycle = opt.minCycle;
      notes.push(`Raised to the ${opt.minCycle} s minimum practical cycle.`);
    }

    // Step 5: share C − L between the critical phases
    const critGreens = splitGreens(cycle - L, criticalPhases.map((p) => phase[p].y));
    criticalPhases.forEach((p, i) => { phase[p].g = critGreens[i]; });

    // Step 6: barrier lengths, and the other ring in each barrier
    for (const b of barriers) {
      const cr = b.rings[b.critical];
      b.length = cr.phases.reduce((sum, p) => sum + phase[p].g + phase[p].tL, 0);
      const other = b.rings[1 - b.critical];
      other.available = b.length - other.L;
      const gs = splitGreens(other.available, other.phases.map((p) => phase[p].y));
      other.phases.forEach((p, i) => { phase[p].g = gs[i]; });
    }

    // Step 7: displayed green G = g + l1 − e, rounded to whole seconds and kept within limits
    const finalTiming = JSON.parse(JSON.stringify(settings.timing));
    for (const p of plan.order) {
      const tm = settings.timing[p];
      const e = Math.min(settings.yellowUsed, tm.yellow);
      const raw = phase[p].g + settings.startupLost - e;
      let G = Math.round(raw);
      if (G < opt.minGreen) { G = opt.minGreen; notes.push(`φ${p} green raised to the ${opt.minGreen} s minimum.`); }
      if (G > opt.maxGreen) { G = opt.maxGreen; notes.push(`φ${p} green capped at ${opt.maxGreen} s.`); }
      phase[p].rawG = raw;
      phase[p].G = G;
      finalTiming[p].green = G;
    }
    // Stage 10: a green must also fit the pedestrian timing (WALK + flashing DON'T WALK).
    if (settings.peds && typeof Peds !== 'undefined') {
      for (const c of Object.values(Peds.pedTiming(settings, finalTiming))) {
        const need = Math.ceil(c.Gped - 1e-9);
        if (finalTiming[c.phase].green < need) {
          finalTiming[c.phase].green = need;
          phase[c.phase].G = need;
          notes.push(`φ${c.phase} green raised to ${need} s so people can finish crossing (G<sub>ped</sub> = ${c.Gped.toFixed(1)} s).`);
        }
      }
    }
    const finalCycle = Signal.buildPlan({ ...settings, timing: finalTiming }).C;

    // Step 8: critical v/c ratio for the whole intersection, X_c = Y · C / (C − L)
    const Xc = (Y * finalCycle) / (finalCycle - L);

    return {
      phase, order: plan.order, barriers, criticalPhases, Y, L, rawCycle, cycle,
      finalTiming, finalCycle, Xc, notes,
    };
  }

  return { DEFAULT_OPTIONS, flowRatio, phaseLostTime, optimalCycle, splitGreens, phaseFlowRatios, suggest };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Webster;
