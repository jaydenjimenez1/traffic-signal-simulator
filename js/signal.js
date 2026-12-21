/*
 * signal.js — the signal timing "brain".
 *
 * This file only does math. It never touches the screen, so it can be tested
 * on its own.
 *
 * STAGE 8: A NEMA RING-AND-BARRIER CONTROLLER
 * Each movement that can get its own green is a numbered PHASE. US
 * controllers use the "NEMA" numbering, with 8 phases in two RINGS:
 *
 *   Ring 1:  φ1 NB left   φ2 SB through  ‖  φ3 EB left   φ4 WB through
 *   Ring 2:  φ5 SB left   φ6 NB through  ‖  φ7 WB left   φ8 EB through
 *                         barrier 1      ‖     barrier 2
 *
 * The two rings run at the same time, one phase from each ring. Any phase
 * in ring 1 is compatible with any phase in ring 2 on the same side of the
 * BARRIER (they never cross each other's path), so e.g. φ1 + φ6 lets all
 * northbound traffic go together. Both rings must reach the barrier together
 * before the other street gets the right of way.
 *
 * Left phases (1, 3, 5, 7) only run when that left turn is PROTECTED. A left
 * phase can LEAD (go before its ring's through phase) or LAG (go after it).
 * When a left turn is merely permitted, its phase is skipped and the left
 * turn moves on the through green, yielding to oncoming traffic.
 *
 * Each phase has three intervals:
 *   Green  (G)  — vehicles may go
 *   Yellow (Y)  — warning: the green is ending
 *   All-red(AR) — this phase shows red before the next one starts
 */
const Signal = (function () {
  const INTERVALS = ['green', 'yellow', 'allRed'];

  // The four approaches, named for the side cars come FROM (cars on the
  // North approach drive south). Each has a through phase and a left phase.
  const APPROACHES = [
    { id: 'N', name: 'North approach', travel: 'Southbound', short: 'SB', throughPhase: 2, leftPhase: 5 },
    { id: 'S', name: 'South approach', travel: 'Northbound', short: 'NB', throughPhase: 6, leftPhase: 1 },
    { id: 'E', name: 'East approach',  travel: 'Westbound',  short: 'WB', throughPhase: 4, leftPhase: 7 },
    { id: 'W', name: 'West approach',  travel: 'Eastbound',  short: 'EB', throughPhase: 8, leftPhase: 3 },
  ];

  // NEMA phase → ring, barrier, and which movement it serves.
  const PHASES = {
    1: { ring: 1, barrier: 1, approach: 'S', move: 'L' },
    2: { ring: 1, barrier: 1, approach: 'N', move: 'T' },
    3: { ring: 1, barrier: 2, approach: 'W', move: 'L' },
    4: { ring: 1, barrier: 2, approach: 'E', move: 'T' },
    5: { ring: 2, barrier: 1, approach: 'N', move: 'L' },
    6: { ring: 2, barrier: 1, approach: 'S', move: 'T' },
    7: { ring: 2, barrier: 2, approach: 'E', move: 'L' },
    8: { ring: 2, barrier: 2, approach: 'W', move: 'T' },
  };

  function approachById(id) {
    return APPROACHES.find((a) => a.id === id);
  }

  // "SB through", "NB left", ...
  function phaseLabel(p) {
    const ph = PHASES[p];
    return `${approachById(ph.approach).short} ${ph.move === 'L' ? 'left' : 'through'}`;
  }

  // Time for one phase: S = G + Y + AR
  function phaseDuration(phase) {
    return phase.green + phase.yellow + phase.allRed;
  }

  // Sum of the durations of a list of phases (one ring, or a simple sequence)
  function cycleLength(phases) {
    let total = 0;
    for (const phase of phases) total += phaseDuration(phase);
    return total;
  }

  // How an approach's left turn is controlled. A protected left needs its own
  // lane, so a single shared lane is always permitted.
  //   'permitted' — yields to oncoming traffic on the through green
  //   'protected' — only on its own green arrow
  //   'protperm'  — green arrow, then permitted (flashing yellow arrow)
  function leftMode(settings, id) {
    if (settings.demand[id].lanes < 2) return 'permitted';
    return settings.leftTurns[id].mode;
  }

  // Phase order in one ring, one barrier: [left, through] when the left leads,
  // [through, left] when it lags, [through] when the left is permitted.
  function ringSequence(settings, ring, barrier) {
    let t = null, l = null;
    for (const p of Object.keys(PHASES).map(Number)) {
      const ph = PHASES[p];
      if (ph.ring !== ring || ph.barrier !== barrier) continue;
      if (ph.move === 'T') t = p; else l = p;
    }
    const leftApproach = PHASES[l].approach;
    if (leftMode(settings, leftApproach) === 'permitted') return [t];
    return settings.leftTurns[leftApproach].lag ? [t, l] : [l, t];
  }

  /*
   * buildPlan(settings): turn the phase times into a cycle.
   *
   * For each barrier, each ring's phases run one after another. The barrier
   * lasts as long as the LONGER ring; in the shorter ring the through phase
   * stays green a little longer (an "extension") so both rings reach the
   * barrier together.
   *
   * It also works out, for every movement, its effective-green windows
   * within the cycle (seconds from the start of the cycle):
   *   open  = phase start + l1            (start-up lost time)
   *   close = phase start + G + e         (e = yellow used, at most Y)
   *   end   = phase start + G + Y + AR    (the phase is over)
   */
  function buildPlan(settings) {
    const l1 = settings.startupLost;
    const phases = {};
    const barriers = [];
    let t = 0;
    for (const b of [1, 2]) {
      const seqs = [ringSequence(settings, 1, b), ringSequence(settings, 2, b)];
      const sums = seqs.map((seq) => seq.reduce((sum, p) => sum + phaseDuration(settings.timing[p]), 0));
      const length = Math.max(...sums);
      seqs.forEach((seq, r) => {
        let cursor = t;
        for (const p of seq) {
          const tm = settings.timing[p];
          const extension = PHASES[p].move === 'T' ? length - sums[r] : 0;
          const green = tm.green + extension;
          const e = Math.min(settings.yellowUsed, tm.yellow);
          phases[p] = {
            num: p, ...PHASES[p], label: phaseLabel(p),
            start: cursor, setGreen: tm.green, extension, green, yellow: tm.yellow, allRed: tm.allRed,
            e, g: green - l1 + e, // effective green
            window: { open: cursor + l1, close: cursor + green + e, end: cursor + green + tm.yellow + tm.allRed },
          };
          cursor += green + tm.yellow + tm.allRed;
        }
      });
      barriers.push({ num: b, start: t, length, rings: seqs, ringSums: sums });
      t += length;
    }

    const movements = {};
    for (const a of APPROACHES) {
      const mode = leftMode(settings, a.id);
      const through = { ...phases[a.throughPhase].window, phase: a.throughPhase, protected: false };
      let L;
      if (mode === 'permitted') L = [through];
      else {
        const prot = { ...phases[a.leftPhase].window, phase: a.leftPhase, protected: true };
        L = mode === 'protected' ? [prot] : [prot, through].sort((x, y) => x.open - y.open);
      }
      movements[a.id] = { leftMode: mode, T: [through], L };
    }
    return { C: t, phases, barriers, movements, order: barriers.flatMap((b) => b.rings.flat()) };
  }

  // What is phase p showing at time t? { interval: 'green'|'yellow'|'allRed'|'red', remaining }
  function phaseStateAt(plan, p, t) {
    const C = plan.C;
    const tc = ((t % C) + C) % C;
    const ph = plan.phases[p];
    if (!ph) return { interval: 'red', remaining: Infinity };
    let rel = tc - ph.start;
    for (const interval of INTERVALS) {
      if (rel >= 0 && rel < ph[interval]) return { interval, remaining: ph[interval] - rel };
      rel -= ph[interval];
    }
    return { interval: 'red', remaining: NaN };
  }

  /*
   * stateAt(plan, t): what the controller is doing at time t — which phase
   * each ring is timing, in which interval, and which barrier we're in.
   */
  function stateAt(plan, t) {
    const C = plan.C;
    const timeInCycle = ((t % C) + C) % C;
    const barrier = plan.barriers.find((b) => timeInCycle >= b.start && timeInCycle < b.start + b.length) || plan.barriers[0];
    const rings = barrier.rings.map((seq) => {
      for (const p of seq) {
        const s = phaseStateAt(plan, p, t);
        if (s.interval !== 'red') return { phase: p, ...s };
      }
      return { phase: seq[seq.length - 1], interval: 'allRed', remaining: 0 };
    });
    return { timeInCycle, cycleLength: C, barrier: barrier.num, rings };
  }

  /*
   * indications(plan, approachId, t): what drivers on an approach see.
   *   ball  — the circular signal for through and right-turning traffic
   *   arrow — the left-turn arrow: null (permitted left, no arrow),
   *           'green', 'yellow', 'red', or 'flash' (flashing yellow arrow:
   *           left turns allowed after yielding to oncoming traffic)
   */
  function indications(plan, approachId, t) {
    return indicationsFrom(plan.movements[approachId].leftMode, approachId,
      (p) => phaseStateAt(plan, p, t).interval);
  }

  // Same rules for any controller: `intervalOf(p)` says what phase p is showing
  // ('green', 'yellow', 'allRed' or 'red'). The actuated controller uses this too.
  function indicationsFrom(mode, approachId, intervalOf) {
    const a = approachById(approachId);
    const tState = intervalOf(a.throughPhase);
    const ball = tState === 'green' ? 'green' : tState === 'yellow' ? 'yellow' : 'red';
    if (mode === 'permitted') return { ball, arrow: null };
    const lState = intervalOf(a.leftPhase);
    let arrow = lState === 'green' ? 'green' : lState === 'yellow' ? 'yellow' : 'red';
    if (mode === 'protperm' && arrow === 'red') {
      if (ball === 'green') arrow = 'flash';
      else if (ball === 'yellow') arrow = 'yellow';
    }
    return { ball, arrow };
  }

  return {
    INTERVALS, APPROACHES, PHASES, approachById, phaseLabel, phaseDuration, cycleLength,
    leftMode, ringSequence, buildPlan, phaseStateAt, stateAt, indications, indicationsFrom,
  };
})();

// Lets Node.js load this file for automated tests.
// In the browser, `module` doesn't exist, so this line is skipped.
if (typeof module !== 'undefined' && module.exports) module.exports = Signal;
