/*
 * signal.js — the signal timing "brain".
 *
 * This file only does math. It never touches the screen. Keeping the math
 * separate from the drawing means we can test it on its own later (Stage 5).
 *
 * A fixed-time signal repeats the same pattern over and over. One full
 * pattern is called a CYCLE. Each cycle is split into PHASES; in each phase
 * one set of movements gets the right of way. Each phase has three intervals:
 *
 *   Green  (G)  — vehicles may go
 *   Yellow (Y)  — warning: the green is ending
 *   All-red(AR) — every approach is red, to clear the intersection
 *                 before the next phase starts
 */
const Signal = (function () {
  // The order the intervals happen in within every phase.
  const INTERVALS = ['green', 'yellow', 'allRed'];

  // The four approaches. An "approach" is named for the side of the
  // intersection the cars come FROM. Cars on the North approach drive
  // south (southbound). phaseIndex says which phase gives them green.
  const APPROACHES = [
    { id: 'N', name: 'North approach', travel: 'Southbound', phaseIndex: 0 },
    { id: 'S', name: 'South approach', travel: 'Northbound', phaseIndex: 0 },
    { id: 'E', name: 'East approach',  travel: 'Westbound',  phaseIndex: 1 },
    { id: 'W', name: 'West approach',  travel: 'Eastbound',  phaseIndex: 1 },
  ];

  // Time for one phase: S_i = G_i + Y_i + AR_i
  function phaseDuration(phase) {
    return phase.green + phase.yellow + phase.allRed;
  }

  // Cycle length: C = sum of every phase's duration
  function cycleLength(phases) {
    let total = 0;
    for (const phase of phases) total += phaseDuration(phase);
    return total;
  }

  // When does phase i begin, measured from the start of the cycle?
  // (It's the total duration of all the phases before it.)
  function phaseStart(phases, phaseIndex) {
    let start = 0;
    for (let i = 0; i < phaseIndex; i++) start += phaseDuration(phases[i]);
    return start;
  }

  /*
   * stateAt(t, phases) answers: "At time t seconds, what is the signal doing?"
   *
   * Because the pattern repeats, we first find where we are inside the
   * current cycle (t modulo C). Then we walk through the phases and their
   * intervals, subtracting each one's length, until we find the one that
   * contains our moment.
   */
  function stateAt(t, phases) {
    const C = cycleLength(phases);
    const timeInCycle = ((t % C) + C) % C; // always between 0 and C
    let remainingTime = timeInCycle;

    for (let i = 0; i < phases.length; i++) {
      for (const interval of INTERVALS) {
        const length = phases[i][interval];
        if (remainingTime < length) {
          return {
            phaseIndex: i,
            interval: interval,             // 'green' | 'yellow' | 'allRed'
            elapsed: remainingTime,          // seconds into this interval
            remaining: length - remainingTime, // seconds left in it
            timeInCycle: timeInCycle,
            cycleLength: C,
          };
        }
        remainingTime -= length;
      }
    }
    // Only reachable through tiny rounding errors at the very end of a cycle:
    // treat it as the first instant of the next cycle.
    return stateAt(0, phases);
  }

  // What color does a driver on a given approach see right now?
  // Only the active phase can show green or yellow; everyone else is red.
  function indicationFor(approach, state) {
    if (approach.phaseIndex !== state.phaseIndex) return 'red';
    if (state.interval === 'green') return 'green';
    if (state.interval === 'yellow') return 'yellow';
    return 'red'; // all-red interval
  }

  return { INTERVALS, APPROACHES, phaseDuration, cycleLength, phaseStart, stateAt, indicationFor };
})();

// Lets Node.js load this file for automated tests in Stage 5.
// In the browser, `module` doesn't exist, so this line is skipped.
if (typeof module !== 'undefined' && module.exports) module.exports = Signal;
