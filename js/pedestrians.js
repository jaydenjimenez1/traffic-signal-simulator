/*
 * pedestrians.js — Stage 10: pedestrians, and yellow / all-red from the ITE formulas.
 *
 * Part 1: CHANGE INTERVAL (ITE). How long yellow and all-red should be, from
 *   the approach speed and how wide the intersection is.
 * Part 2: PEDESTRIAN TIMING (MUTCD). WALK, flashing DON'T WALK, and the
 *   shortest green that still lets someone who starts at the end of WALK
 *   finish crossing.
 * Part 3: PEDESTRIANS IN THE SIMULATION. People arrive at random at each
 *   crosswalk, wait for WALK, and walk across.
 *
 * Units: feet, seconds, mph (converted to ft/s).
 */
const Peds = (function () {
  const LANE_FT = 12;      // lane width
  const SETBACK_FT = 14;   // stop line to the near edge of the cross street: 4 ft gap + 10 ft crosswalk
  const VEH_LEN_FT = 20;   // vehicle length L
  const PRT = 1.0;         // perception-reaction time t, s
  const DECEL = 10;        // comfortable deceleration a, ft/s²
  const GRAV = 32.2;       // g, ft/s²
  const MPH_TO_FPS = 1.467;
  const MIN_BUFFER = 3;    // MUTCD: at least 3 s of steady DON'T WALK before conflicting traffic moves
  const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };

  /*
   * Each crosswalk is served by the through phase whose right-turners drive
   * across it (they turn right into that leg). That through phase runs
   * parallel to the crosswalk, so the people and that traffic go together.
   *   North crosswalk (across the north leg): φ4 (WB through; WB rights turn north)
   *   South crosswalk: φ8 (EB)   East crosswalk: φ6 (NB)   West crosswalk: φ2 (SB)
   */
  const CROSSWALKS = [
    { id: 'N', phase: 4 }, { id: 'E', phase: 6 }, { id: 'S', phase: 8 }, { id: 'W', phase: 2 },
  ];
  const crosswalkOfPhase = (p) => CROSSWALKS.find((c) => c.phase === p) || null;

  // Round UP to the next 0.1 s (timing is set in tenths; rounding down would be too short).
  const roundUp = (x) => Math.ceil(x * 10 - 1e-9) / 10;

  /* ---------------- Part 1: ITE change interval ---------------- */

  // Yellow:  Y = t + V / (2a + 2Gg)    (V in ft/s; G = grade as a decimal, + uphill)
  // MUTCD: 3 to 6 s.
  function yellowTime(speedMph, gradePct = 0) {
    const V = speedMph * MPH_TO_FPS;
    const raw = PRT + V / (2 * DECEL + 2 * (gradePct / 100) * GRAV);
    return { V, raw, Y: Math.min(6, Math.max(3, roundUp(raw))) };
  }

  // All-red:  AR = (W + L) / V    W = stop line to the far side of the cross street.
  function allRedTime(speedMph, W) {
    const V = speedMph * MPH_TO_FPS;
    const raw = (W + VEH_LEN_FT) / V;
    return { V, W, raw, AR: roundUp(raw) };
  }

  // Width of a street at a crosswalk = all its lanes (in + out) × 12 ft.
  function roadWidth(settings, leg) {
    return (settings.demand[leg].lanes + settings.demand[OPPOSITE[leg]].lanes) * LANE_FT;
  }

  /*
   * iteChange(settings): suggested Y and AR for every phase. North–south
   * phases (1, 2, 5, 6) use the N–S speed limit and cross the E–W street;
   * east–west phases use the E–W speed and cross the N–S street. Left-turn
   * phases use the same values as their approach's through phase.
   */
  function iteChange(settings) {
    const ite = settings.ite;
    const out = {};
    for (let p = 1; p <= 8; p++) {
      const ns = ['N', 'S'].includes(Signal.PHASES[p].approach);
      const speed = ns ? ite.speedNS : ite.speedEW;
      const cross = roadWidth(settings, ns ? 'E' : 'N');
      const y = yellowTime(speed, ite.grade);
      const ar = allRedTime(speed, SETBACK_FT + cross);
      out[p] = { phase: p, street: ns ? 'N–S' : 'E–W', speed, V: y.V, Yraw: y.raw, Y: y.Y, cross, W: ar.W, ARraw: ar.raw, AR: ar.AR };
    }
    return out;
  }

  /* ---------------- Part 2: pedestrian timing ---------------- */

  /*
   * For each crosswalk:
   *   d    = width of the street crossed, ft
   *   PCT  = d / S_p                       (pedestrian clearance time; S_p = 3.5 ft/s)
   *   buffer = max(3, Y + AR)              (steady DON'T WALK before cross traffic moves)
   *   FDW  = max(0, PCT − buffer)          (flashing DON'T WALK, ends at the start of yellow)
   *   G_ped = Walk + FDW + max(0, 3 − (Y + AR))   (shortest green that fits it)
   * Someone who steps off at the last moment of WALK needs PCT seconds; they
   * get FDW + buffer = PCT, so they finish just as the cross street gets green.
   */
  function pedTiming(settings, timing = settings.timing, plan = null) {
    const P = settings.peds;
    const out = {};
    for (const c of CROSSWALKS) {
      const t = timing[c.phase];
      const d = roadWidth(settings, c.id);
      const PCT = d / P.speed;
      const change = t.yellow + t.allRed;
      const buffer = Math.max(MIN_BUFFER, change);
      const FDW = Math.max(0, PCT - buffer);
      const Gped = P.walk + FDW + Math.max(0, MIN_BUFFER - change);
      const G = plan ? plan.phases[c.phase].green : t.green; // displayed green (fixed-time includes any extension)
      out[c.id] = { id: c.id, phase: c.phase, d, PCT, change, buffer, FDW, Gped, G, ok: G >= Gped - 1e-9 };
    }
    return out;
  }

  /*
   * HCM pedestrian delay (random arrivals, WALK every cycle):
   *   d_p = (C − g_walk)² / (2C)
   * Someone arriving during WALK goes at once; anyone else waits for the next
   * WALK. Here g_walk = the WALK time (people only start on WALK).
   */
  function pedDelay(C, walk) {
    const r = Math.max(0, C - walk);
    return (r * r) / (2 * C);
  }

  // HCM 2000 pedestrian LOS at signals, by delay (s/ped).
  const PED_LOS = [{ los: 'A', max: 10 }, { los: 'B', max: 20 }, { los: 'C', max: 30 }, { los: 'D', max: 40 }, { los: 'E', max: 60 }];
  function pedLOS(d) {
    if (!Number.isFinite(d)) return '–';
    for (const x of PED_LOS) if (d < x.max) return x.los;
    return 'F';
  }

  /* ---------------- Part 3: pedestrians in the simulation ---------------- */

  function enabled(settings) {
    return !!settings.peds;
  }

  function createPedSim(sim) {
    const s = sim.settings;
    if (!enabled(s)) return null;
    const timing = pedTiming(s);
    const peds = { crosswalks: {}, nextId: 1 };
    CROSSWALKS.forEach((c, k) => {
      const random = Traffic.makeRandom(s.seed + 50000 + 101 * k);
      peds.crosswalks[c.id] = {
        id: c.id, phase: c.phase, random,
        next: Traffic.randomGap(s.peds.volume[c.id], random),
        crossTime: timing[c.id].d / s.peds.speed,
        people: [],
        stats: emptyStats(),
      };
    });
    return peds;
  }

  function emptyStats() {
    return { served: 0, totalDelay: 0, maxWaiting: 0 };
  }

  function resetStats(sim) {
    if (!sim.peds) return;
    const timing = pedTiming(sim.settings);
    for (const cw of Object.values(sim.peds.crosswalks)) {
      cw.stats = emptyStats();
      cw.crossTime = timing[cw.id].d / sim.settings.peds.speed;
    }
  }

  function volumeChanged(sim, id) {
    if (!sim.peds) return;
    const cw = sim.peds.crosswalks[id];
    cw.next = sim.time + Traffic.randomGap(sim.settings.peds.volume[id], cw.random);
  }

  // New arrivals up to `time` (people appear when they reach the curb).
  function generate(sim, time) {
    if (!sim.peds) return;
    for (const cw of Object.values(sim.peds.crosswalks)) {
      while (cw.next <= time) {
        cw.people.push({ id: sim.peds.nextId++, arrive: cw.next, start: null, dir: cw.random() < 0.5 ? 1 : -1 });
        cw.next += Traffic.randomGap(sim.settings.peds.volume[cw.id], cw.random);
      }
    }
  }

  /*
   * WALK windows of a crosswalk { open, close (end of WALK), fdwEnd }.
   * Fixed-time: WALK at the start of the phase's green every cycle.
   * Actuated: only when the controller served a pedestrian call.
   */
  function walkWindows(sim, cw, from) {
    if (sim.ctrl) return sim.ctrl.pedWindows[cw.id].filter((w) => w.fdwEnd > from || w.close > from);
    const plan = sim.plan;
    const ph = plan.phases[cw.phase];
    const t = pedTiming(sim.settings, sim.settings.timing, plan)[cw.id];
    const walk = Math.min(sim.settings.peds.walk, ph.green);
    const fdw = Math.min(walk + t.FDW, ph.green);
    const C = plan.C;
    const k0 = Math.floor((from - ph.start) / C) - 1;
    const out = [];
    for (let k = k0; k <= k0 + 3; k++) {
      const open = ph.start + k * C;
      out.push({ open, close: open + walk, fdwEnd: open + fdw });
    }
    return out.filter((w) => w.fdwEnd > from || w.close > from);
  }

  // Is someone waiting to cross (a push-button call) at time t?
  function hasCall(sim, id, t) {
    if (!sim.peds) return false;
    return sim.peds.crosswalks[id].people.some((p) => p.start === null && p.arrive <= t);
  }

  // When did the first person still waiting push the button? (Infinity: nobody)
  function firstCall(sim, id) {
    if (!sim.peds) return Infinity;
    return sim.peds.crosswalks[id].people.reduce((t, p) => (p.start === null ? Math.min(t, p.arrive) : t), Infinity);
  }

  // People step off the curb at the first WALK at or after they arrive.
  function advance(sim, newTime) {
    if (!sim.peds) return;
    for (const cw of Object.values(sim.peds.crosswalks)) {
      for (const p of cw.people) {
        if (p.start !== null || p.arrive > newTime) continue;
        for (const w of walkWindows(sim, cw, p.arrive)) {
          const t = Math.max(p.arrive, w.open);
          if (t < w.close) {
            if (t <= newTime) {
              p.start = t;
              cw.stats.served++;
              cw.stats.totalDelay += t - p.arrive;
            }
            break;
          }
        }
      }
      const waiting = cw.people.filter((p) => p.start === null && p.arrive <= newTime).length;
      cw.stats.maxWaiting = Math.max(cw.stats.maxWaiting, waiting);
      // Forget people who finished crossing a while ago.
      cw.people = cw.people.filter((p) => p.start === null || newTime - p.start < cw.crossTime + 5);
    }
  }

  // What the pedestrian signal of a crosswalk shows at t: 'walk', 'fdw' or 'dw'.
  function signalAt(sim, id, t) {
    if (!sim.peds) return null;
    const cw = sim.peds.crosswalks[id];
    for (const w of walkWindows(sim, cw, t)) {
      if (t >= w.open && t < w.close) return 'walk';
      if (t >= w.close && t < w.fdwEnd) return 'fdw';
    }
    return 'dw';
  }

  return {
    LANE_FT, SETBACK_FT, VEH_LEN_FT, PRT, DECEL, GRAV, MPH_TO_FPS, MIN_BUFFER, CROSSWALKS, crosswalkOfPhase,
    roundUp, yellowTime, allRedTime, roadWidth, iteChange, pedTiming, pedDelay, pedLOS,
    enabled, createPedSim, resetStats, volumeChanged, generate, hasCall, firstCall, advance, signalAt, walkWindows,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Peds;
