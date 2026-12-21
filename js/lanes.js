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
  // One left turn on a green arrow (protected) uses as much green as 1.05
  // through cars (HCM value), so f_LT = 1 / 1.05 = 0.952 in a left-turn lane.
  const E_LP = 1.05;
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

  // Length of the overlap of two time intervals [a0, a1) and [b0, b1).
  function overlap(a0, a1, b0, b1) {
    return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  }

  /*
   * Left-turn capacity for any left-turn treatment (Stage 8), veh/h:
   *
   *   c_L = c_prot + c_perm
   *   c_prot = s_prot · g_prot / C,  with s_prot = s0 / E_LP   (green arrow)
   *   c_perm = s_p · g_u / C + (3600 / t_f) · g_f / C + n_sn · 3600 / C
   *
   * The permitted part only counts the permitted green that isn't already
   * covered by the arrow. Within it:
   *   g_u = time when oncoming cars flow but their queue has cleared (gaps),
   *   g_f = time when the oncoming traffic has a red (no one to yield to).
   * Time while the oncoming queue is still clearing gives nothing.
   * With both greens the same (Stage 7), g_u = g − g_s and g_f = 0.
   *
   * own:  { open, close } the left's permitted window (the through green)
   * prot: { open, close } or null, the green-arrow window
   * opp:  { open, close } the oncoming through green
   * All three are effective-green windows in seconds within the cycle.
   */
  function leftTurnCapacity({ mode, v_o, s_o, s0, C, own, prot, opp, sneakers = SNEAKERS }) {
    const r = { mode, s_prot: s0 / E_LP, g_prot: 0, c_prot: 0, g_perm: 0, s_p: 0, g_s: 0, t_clear: 0, g_u: 0, g_f: 0, cGap: 0, cFree: 0, cSneak: 0, c_perm: 0 };
    if (mode !== 'permitted') {
      r.g_prot = prot.close - prot.open;
      r.c_prot = (r.s_prot * r.g_prot) / C;
    }
    if (mode !== 'protected') {
      // Permitted pieces of the through green that the arrow doesn't cover
      const pieces = prot
        ? [[own.open, Math.min(own.close, prot.open)], [Math.max(own.open, prot.close), own.close]]
        : [[own.open, own.close]];
      const g_o = opp.close - opp.open;
      r.s_p = permittedLeftRate(v_o);
      r.g_s = opposingQueueTime(v_o, s_o, g_o, C);
      r.t_clear = opp.open + r.g_s;
      for (const [a, b] of pieces) {
        if (b <= a) continue;
        r.g_perm += b - a;
        r.g_u += overlap(a, b, r.t_clear, opp.close);
        r.g_f += (b - a) - overlap(a, b, opp.open, opp.close);
      }
      r.cGap = (r.s_p * r.g_u) / C;
      r.cFree = (permittedLeftRate(0) * r.g_f) / C;
      // Sneakers only when the oncoming green ends no later than ours (no "yellow trap").
      r.sneakOK = opp.close <= own.close + 1e-6;
      // ...and only when the permitted green ends with the yellow. With a lagging
      // arrow, the waiting left-turners simply go on the arrow (already counted).
      r.endsPermitted = pieces.some(([a, b]) => b > a && Math.abs(b - own.close) < 1e-6);
      r.cSneak = r.endsPermitted && r.sneakOK ? (sneakers * 3600) / C : 0;
      r.c_perm = r.cGap + r.cFree + r.cSneak;
    }
    r.g = r.g_prot + r.g_perm;  // total effective green for left turns
    r.c = r.c_prot + r.c_perm;
    return r;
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
   * analyzeApproach(settings, approachId, plan): every lane group's adjusted
   * saturation flow s, effective green g, capacity c = s·g/C, v/c, delay and
   * LOS, with all the intermediate values so the page can show the working.
   */
  function analyzeApproach(settings, approachId, plan = Signal.buildPlan(settings)) {
    const approach = Signal.approachById(approachId);
    const d = settings.demand[approachId];
    const C = plan.C;
    const thru = plan.phases[approach.throughPhase];
    const g = thru.g;                        // through effective green
    const s0 = settings.satFlow;
    const lay = layout(d.lanes);
    const oppId = OPPOSITE[approachId];
    const opp = opposingFlow(settings, oppId);
    const oppThru = plan.phases[Signal.approachById(oppId).throughPhase];
    const mode = plan.movements[approachId].leftMode;
    const left = leftTurnCapacity({
      mode, v_o: opp.v_o, s_o: opp.s_o, s0, C,
      own: thru.window,
      prot: mode === 'permitted' ? null : plan.phases[approach.leftPhase].window,
      opp: oppThru.window,
    });
    // Left-turn saturation flow that gives c_L when multiplied by g_L/C.
    const s_L = (left.c * C) / left.g;

    const groups = lay.groups.map((grp) => {
      let v, s, gg = g;
      const f = { N: grp.lanes.length };
      if (grp.id === 'L') {
        v = d.L;
        s = s_L;
        gg = left.g;
      } else if (grp.id === 'TR') {
        v = d.T + d.R;
        f.P_R = proportion(d.R, v);
        f.f_LU = laneUtilization(f.N);
        f.f_RT = rightTurnFactor(f.P_R);
        s = s0 * f.N * f.f_LU * f.f_RT;
      } else { // 'LTR': one shared lane, left turns permitted
        v = d.L + d.T + d.R;
        f.P_L = proportion(d.L, v);
        f.P_R = proportion(d.R, v);
        f.E_L = s0 / s_L;                    // one permitted left = E_L through cars
        f.f_LT = turnFactor(f.P_L, f.E_L);
        f.f_RT = rightTurnFactor(f.P_R);
        s = s0 * f.f_LT * f.f_RT;
      }
      const r = Performance.analyzeApproach({
        volume: v, satFlow: s, effectiveGreen: gg, cycleLength: C,
        passageTime: settings.control === 'actuated' ? settings.passageTime : null,
      });
      return { id: grp.id, lanes: grp.lanes, moves: grp.moves, v, s, g: gg, factors: f, ...r };
    });

    const delay = Performance.weightedDelay(groups.map((x) => ({ delay: x.d, volume: x.v })));
    const maxX = Math.max(...groups.map((x) => x.X));
    return {
      id: approachId, approach, layout: lay, g, C, mode, opp, left, s_L, groups,
      volume: d.L + d.T + d.R, delay, los: Performance.levelOfService(delay, maxX),
    };
  }

  function analyzeIntersection(settings, plan = Signal.buildPlan(settings)) {
    const approaches = Signal.APPROACHES.map((a) => analyzeApproach(settings, a.id, plan));
    const items = [];
    for (const ap of approaches) for (const grp of ap.groups) items.push({ delay: grp.d, volume: grp.v });
    const delay = Performance.weightedDelay(items);
    return { plan, approaches, delay, los: Performance.levelOfService(delay) };
  }

  return {
    MOVES, MOVE_NAMES, E_R, E_LP, CRITICAL_GAP, FOLLOW_UP, SNEAKERS, F_LU, OPPOSITE,
    layout, layoutLabel, throughLanes, laneUtilization, turnFactor, rightTurnFactor,
    permittedLeftRate, opposingQueueTime, permittedLeftCapacity, leftTurnCapacity, overlap, opposingFlow,
    analyzeApproach, analyzeIntersection,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Lanes;
