/*
 * lanes.js — lanes, turning movements and lane groups (Stage 7).
 * Pure math, no drawing, so it can be tested on its own.
 *
 * WHAT CHANGED IN STAGE 7
 * Each approach now has 1–4 lanes and three movements: left (L), through (T)
 * and right (R). Turning vehicles are slower than through vehicles, and a
 * left turn on a plain green is PERMITTED: it must wait for a gap in the
 * oncoming traffic. This file works out how much each group of lanes can carry.
 *
 * LANE LAYOUT RULE (lanes counted from the center line outward)
 *   1 lane : one shared lane for everybody                 [LTR]
 *   2 lanes: a left-turn lane, then a shared through/right  [L | TR]
 *   3 lanes: left-turn lane, through, through/right         [L | T | TR]
 *   4 lanes: left-turn lane, through, through, through/right[L | T | T | TR]
 *
 * LANE GROUPS
 * The HCM analyzes lanes in "lane groups": lanes that share the same traffic
 * and the same signal. An exclusive left-turn lane is its own group (L).
 * The through and through/right lanes form a second group (TR). A single
 * shared lane is one group (LTR).
 */
const Lanes = (function () {
  const MOVES = ['L', 'T', 'R'];
  const MOVE_NAMES = { L: 'Left', T: 'Through', R: 'Right' };

  // One right turn uses as much green as 1.18 through cars (HCM value).
  const E_R = 1.18;
  // Permitted left turns (HCM gap-acceptance values for signals):
  const CRITICAL_GAP = 4.5;   // t_c: smallest gap in oncoming traffic a driver accepts, s
  const FOLLOW_UP = 2.5;      // t_f: time between left-turners using the same long gap, s
  const SNEAKERS = 2;         // left-turners per cycle that finish turning as the green ends

  // HCM default lane utilization factors for through / shared lane groups.
  // In a group of N lanes the busiest lane carries more than 1/N of the traffic.
  const F_LU = { 1: 1.0, 2: 0.952, 3: 0.908 };

  const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };

  // ---------- Layout: which movements each lane allows ----------
  function layout(numLanes) {
    if (numLanes <= 1) {
      return {
        hasPocket: false,
        lanes: [{ moves: ['L', 'T', 'R'] }],
        groups: [{ id: 'LTR', moves: ['L', 'T', 'R'], lanes: [0] }],
      };
    }
    const lanes = [{ moves: ['L'] }];
    const trLanes = [];
    for (let i = 1; i < numLanes; i++) {
      lanes.push({ moves: i === numLanes - 1 ? ['T', 'R'] : ['T'] });
      trLanes.push(i);
    }
    return {
      hasPocket: true,
      lanes,
      groups: [
        { id: 'L', moves: ['L'], lanes: [0] },
        { id: 'TR', moves: ['T', 'R'], lanes: trLanes },
      ],
    };
  }

  // Short text for a lane layout, e.g. "L | T | TR"
  function layoutLabel(numLanes) {
    return layout(numLanes).lanes.map((l) => l.moves.join('')).join(' | ');
  }

  // Number of lanes that carry through traffic.
  function throughLanes(numLanes) {
    return numLanes <= 1 ? 1 : numLanes - 1;
  }

  function laneUtilization(n) {
    return F_LU[n] !== undefined ? F_LU[n] : F_LU[3];
  }

  // ---------- Turning adjustment factors ----------
  // A turning vehicle counts as E through cars. If a fraction P of the group
  // turns, the group moves 1 / (1 + P(E − 1)) as many vehicles per hour.
  //   f_RT = 1 / (1 + P_R (E_R − 1))
  function turnFactor(P, E) {
    return 1 / (1 + P * (E - 1));
  }
  function rightTurnFactor(P_R) {
    return turnFactor(P_R, E_R);
  }

  // ---------- Permitted left turns: gap acceptance ----------
  /*
   * Rate at which left-turners can filter through oncoming traffic, veh/h:
   *   s_p = v_o · e^(−v_o t_c / 3600) / (1 − e^(−v_o t_f / 3600))
   * With random (Poisson) oncoming traffic at v_o veh/h, e^(−v_o t_c/3600)
   * is the chance a gap is at least t_c long. Long gaps let several
   * left-turners go, one every t_f seconds. With no oncoming traffic,
   * s_p = 3600 / t_f (one left-turner every t_f seconds).
   */
  function permittedLeftRate(v_o, t_c = CRITICAL_GAP, t_f = FOLLOW_UP) {
    if (v_o <= 0) return 3600 / t_f;
    const q = v_o / 3600;
    return (3600 * q * Math.exp(-q * t_c)) / (1 - Math.exp(-q * t_f));
  }

  /*
   * Time at the start of green while the oncoming QUEUE is still discharging.
   * Left-turners can't find gaps until it has cleared.
   * Queue at the start of green = v_o (C − g) / 3600 vehicles; it discharges
   * at s_o while more arrive at v_o, so it clears after
   *   g_s = v_o (C − g) / (s_o − v_o)        (never more than g)
   */
  function opposingQueueTime(v_o, s_o, g, C) {
    if (v_o <= 0) return 0;
    if (v_o >= s_o) return g;
    return Math.min(g, (v_o * (C - g)) / (s_o - v_o));
  }

  /*
   * Capacity of permitted left turns, veh/h:
   *   c_L = s_p (g − g_s) / C + n_sn · 3600 / C
   * filtering through gaps during the unsaturated part of the green, plus the
   * "sneakers" who wait inside the intersection and turn as the green ends.
   */
  function permittedLeftCapacity({ v_o, s_o, g, C, sneakers = SNEAKERS }) {
    const s_p = permittedLeftRate(v_o);
    const g_s = opposingQueueTime(v_o, s_o, g, C);
    const g_u = g - g_s;
    const cGap = (s_p * g_u) / C;
    const cSneak = (sneakers * 3600) / C;
    return { s_p, g_s, g_u, cGap, cSneak, c: cGap + cSneak };
  }

  // ---------- Whole-approach analysis (HCM style, per lane group) ----------
  function proportion(part, whole) {
    return whole > 0 ? part / whole : 0;
  }

  // Saturation flow of the oncoming through lanes (used for g_s):
  //   s_o = s0 · N_o · f_LU · f_RT
  function opposingFlow(settings, oppId) {
    const od = settings.demand[oppId];
    const n = throughLanes(od.lanes);
    const v_o = od.T + od.R;
    const P_R = proportion(od.R, v_o);
    const f_LU = laneUtilization(n);
    const f_RT = rightTurnFactor(P_R);
    return { v_o, n, P_R, f_LU, f_RT, s_o: settings.satFlow * n * f_LU * f_RT };
  }

  /*
   * analyzeApproach(settings, approachId): every lane group's adjusted
   * saturation flow s, capacity c = s·g/C, v/c, delay and LOS, with all the
   * intermediate values so the page can show the working.
   */
  function analyzeApproach(settings, approachId) {
    const approach = Signal.APPROACHES.find((a) => a.id === approachId);
    const d = settings.demand[approachId];
    const phase = settings.phases[approach.phaseIndex];
    const C = Signal.cycleLength(settings.phases);
    const g = Traffic.effectiveGreen(phase, settings);
    const s0 = settings.satFlow;
    const lay = layout(d.lanes);
    const opp = opposingFlow(settings, OPPOSITE[approachId]);
    const left = permittedLeftCapacity({ v_o: opp.v_o, s_o: opp.s_o, g, C });
    // Left-turn saturation flow that gives c_L when multiplied by g/C.
    const s_L = (left.c * C) / g;

    const groups = lay.groups.map((grp) => {
      let v, s;
      const f = { N: grp.lanes.length };
      if (grp.id === 'L') {
        v = d.L;
        s = s_L;
      } else if (grp.id === 'TR') {
        v = d.T + d.R;
        f.P_R = proportion(d.R, v);
        f.f_LU = laneUtilization(f.N);
        f.f_RT = rightTurnFactor(f.P_R);
        s = s0 * f.N * f.f_LU * f.f_RT;
      } else { // 'LTR': one shared lane
        v = d.L + d.T + d.R;
        f.P_L = proportion(d.L, v);
        f.P_R = proportion(d.R, v);
        f.E_L = s0 / s_L;                    // one permitted left = E_L through cars
        f.f_LT = turnFactor(f.P_L, f.E_L);
        f.f_RT = rightTurnFactor(f.P_R);
        s = s0 * f.f_LT * f.f_RT;
      }
      const r = Performance.analyzeApproach({ volume: v, satFlow: s, effectiveGreen: g, cycleLength: C });
      return { id: grp.id, lanes: grp.lanes, moves: grp.moves, v, s, factors: f, ...r };
    });

    const delay = Performance.weightedDelay(groups.map((x) => ({ delay: x.d, volume: x.v })));
    const maxX = Math.max(...groups.map((x) => x.X));
    return {
      id: approachId, approach, layout: lay, g, C, opp, left, s_L, groups,
      volume: d.L + d.T + d.R, delay, los: Performance.levelOfService(delay, maxX),
    };
  }

  function analyzeIntersection(settings) {
    const approaches = Signal.APPROACHES.map((a) => analyzeApproach(settings, a.id));
    const items = [];
    for (const ap of approaches) for (const grp of ap.groups) items.push({ delay: grp.d, volume: grp.v });
    const delay = Performance.weightedDelay(items);
    return { approaches, delay, los: Performance.levelOfService(delay) };
  }

  return {
    MOVES, MOVE_NAMES, E_R, CRITICAL_GAP, FOLLOW_UP, SNEAKERS, F_LU, OPPOSITE,
    layout, layoutLabel, throughLanes, laneUtilization, turnFactor, rightTurnFactor,
    permittedLeftRate, opposingQueueTime, permittedLeftCapacity, opposingFlow,
    analyzeApproach, analyzeIntersection,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Lanes;
