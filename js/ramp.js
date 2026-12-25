/*
 * ramp.js — Stage 11: a freeway on-ramp with a ramp meter.
 *
 * The freeway is cut into short pieces ("cells"). Every 4 seconds, each cell
 * passes cars to the next one: as many as it can SEND (it has cars, up to
 * capacity) but no more than the next cell can RECEIVE (it has room). This is
 * Daganzo's Cell Transmission Model (1994), a standard way to model freeway
 * queues forming and moving upstream.
 *
 * The on-ramp joins at the merge cell. If the mainline plus the ramp bring
 * more cars than the merge can carry, a queue forms on the freeway. Once
 * that happens, the merge moves fewer cars than its capacity (the "capacity
 * drop", about 5–15% in field data), so the queue grows even faster.
 *
 * A ramp meter (a signal on the ramp, one car per green) holds ramp traffic
 * back so the merge stays just below capacity. The freeway keeps flowing at
 * full capacity, and the waiting moves onto the ramp. If the ramp queue gets
 * too long, it backs up onto the city street (spillback), so the meter
 * releases more cars (queue override).
 *
 * Stage 21: a toll plaza on the ramp, and a long merge lane. The plaza can only
 * serve so many cars per hour, so it limits the ramp just like a meter does.
 * Cash and E-PASS each have their own lane and their own line (Stage 22).
 * The merge lane doesn't add capacity (the freeway past it is no wider), but it
 * makes the merge less crowded: see mergeQuality.
 *
 * Stage 24: an exit before the on-ramp. A share of the freeway cars leave there,
 * which makes room for the ramp cars. Cars can't pass a jam to reach the exit, so
 * a jam that backs up past it traps the drivers who only want to get off.
 *
 * No DOM here: the page (ramp-app.js) and the tests both use these functions.
 */
const Ramp = (function () {
  const DT = 4;              // time step, s
  const SPACING_FT = 25;     // space per queued car on the ramp, ft
  const DETECTOR_MI = 0.5;   // responsive meter's mainline detector, miles upstream of the merge
  const UPDATE_S = 20;       // responsive meter recalculates every 20 s
  const CELL_S = 20;         // a snapshot of every cell for the animation and heatmaps, every 20 s
  const RAMP_LANE_CAP = 2000; // most an unmetered ramp lane can feed in, veh/h
  const METER_MIN = 240;     // slowest meter rate per ramp lane, veh/h (15 s cycle)
  const METER_MAX = 900;     // fastest meter rate per ramp lane, veh/h (4 s cycle)

  const CASH_CAP = 350;      // cars the cash lane serves, veh/h (each one stops about 10 s)
  const EPASS_CAP = 1200;    // E-PASS lane beside a booth, veh/h (cars roll through)
  const OPEN_CAP = 1800;     // lane under an all-electronic gantry (no booths), veh/h
  const EXIT_CAP = 2000;     // most a one-lane exit ramp carries, veh/h
  const S_FR = 45;           // speed on the ramp, mph (used by the 4-lane merge formula)

  const DEFAULTS = {
    mainLanes: 3,
    ffs: 65,              // free-flow speed, mph
    jamDensity: 190,      // veh/mi/ln
    capDrop: 10,          // % capacity lost once the merge breaks down
    upstream: 6300,       // mainline demand in the peak hour, veh/h
    ramp: 800,            // ramp demand in the peak hour, veh/h
    exitPct: 0,           // % of freeway cars that take the exit before the on-ramp (0 = no exit)
    shoulder: 70,         // demand before and after the peak, % of peak
    rampLanes: 2,
    storageFt: 2000,      // ramp length available for the queue, ft
    meter: 'fixed',       // 'none' | 'fixed' | 'responsive'
    rate: 750,            // fixed meter rate, veh/h (all ramp lanes)
    margin: 99,           // responsive meter aims for this % of the merge capacity
    toll: 'booths',       // 'none' | 'booths' (one cash lane + one E-PASS lane) | 'electronic' (a gantry, nobody stops)
    cashPct: 45,          // % of ramp drivers who pay cash
    accelFt: 1200,        // merge (acceleration) lane length, ft
    override: true,       // release cars when the ramp queue is nearly full
    overridePct: 90,      // queue override threshold, % of storage
  };

  // ---------- Formulas (each shown on the page) ----------

  // HCM basic freeway capacity: c = 2200 + 10 (FFS − 50), max 2400 pc/h/ln (FFS 55–75 mph)
  function laneCapacity(ffs) {
    return Math.min(2400, 2200 + 10 * (Math.max(55, Math.min(75, ffs)) - 50));
  }

  // Triangular flow–density diagram for N lanes:
  //   Q = N c, k_c = Q / v_f (critical density), k_j = N k_jam, w = Q / (k_j − k_c) (backward wave speed)
  function diagram(p) {
    const Q = p.mainLanes * laneCapacity(p.ffs);
    const kc = Q / p.ffs;
    const kj = p.mainLanes * p.jamDensity;
    const w = Q / (kj - kc);
    return { c: laneCapacity(p.ffs), Q, kc, kj, w, Qdrop: Q * (1 - p.capDrop / 100) };
  }

  // Cars the ramp can store: N = L · lanes / spacing
  function storage(p) {
    return (p.storageFt * p.rampLanes) / SPACING_FT;
  }

  // Most cars per hour each toll lane lets through, and the whole plaza
  function tollCapacity(p) {
    if (p.toll === 'none') return { cash: 0, epass: Infinity, cap: RAMP_LANE_CAP * p.rampLanes };
    if (p.toll === 'electronic') return { cash: 0, epass: OPEN_CAP * p.rampLanes, cap: OPEN_CAP * p.rampLanes };
    return { cash: CASH_CAP, epass: EPASS_CAP, cap: CASH_CAP + EPASS_CAP };
  }

  // Of v arriving cars per hour, how many get through the plaza:
  //   min(P_cash · v, 350) + min((1 − P_cash) · v, 1200)
  function tollServed(p, v) {
    const c = tollCapacity(p);
    if (p.toll !== 'booths') return Math.min(v, c.cap);
    const cash = (v * p.cashPct) / 100;
    return Math.min(cash, c.cash) + Math.min(v - cash, c.epass);
  }

  // How crowded the merge feels (HCM merge segments): density in the two right
  // lanes and the merge lane, from the freeway flow vF, ramp flow vR and lane length L_A.
  //   v12 = vF · P_FM          (freeway cars in the two right lanes)
  //   D = 5.475 + 0.00734 vR + 0.0078 v12 − 0.00627 L_A   (pc/mi/ln)
  // Covers 2 to 4 freeway lanes; returns null for 5.
  function mergeQuality(p, vF, vR) {
    const N = p.mainLanes, LA = p.accelFt;
    if (N > 4) return null;
    const pfm = N === 2 ? 1 : N === 3 ? 0.5775 + 0.000028 * LA : 0.2178 - 0.000125 * vR + (0.01115 * LA) / S_FR;
    let v12 = vF * pfm;
    if (N > 2) {                                 // HCM check: the outer lanes can't be unreasonably full
      const outer = N - 2, each = (vF - v12) / outer;
      if (each > 2700) v12 = vF - 2700 * outer;
      else if (each > 1.5 * (v12 / 2)) v12 = vF / (N === 3 ? 1.75 : 2.5);
    }
    const density = 5.475 + 0.00734 * vR + 0.0078 * v12 - 0.00627 * LA;
    const over = vF + vR > diagram(p).Q;
    const los = over ? 'F' : density <= 10 ? 'A' : density <= 20 ? 'B' : density <= 28 ? 'C' : density <= 35 ? 'D' : 'E';
    return { pfm, v12, density, los, over };
  }

  // Freeway cars left after the exit, in the peak hour: v_thru = (1 − P_exit) · v_up.
  // No more than the freeway can bring there or the exit ramp can take away.
  function throughFlow(p) {
    const share = p.exitPct / 100;
    return share > 0 ? (1 - share) * Math.min(p.upstream, diagram(p).Q, EXIT_CAP / share) : p.upstream;
  }
  // Where the exit is, in miles before the merge. A longer on-ramp starts
  // farther back, and the exit has to come before it.
  function exitDistance(p) {
    return 0.8 + (1.4 * p.storageFt) / 5280;
  }
  // Daganzo's diverge: cars leave in the order they came, so if either way is
  // full, everyone behind waits. S = what wants to go, R = room on the freeway ahead.
  function diverge(S, R, share) {
    const total = Math.min(S, R / (1 - share), share > 0 ? EXIT_CAP / share : Infinity);
    return { main: total * (1 - share), exit: total * share };
  }

  // Meter rate limits for the number of ramp lanes
  function rateLimits(p) {
    return { min: METER_MIN * p.rampLanes, max: METER_MAX * p.rampLanes };
  }

  // Demand–capacity metering: let in just what fits, r = Q − v_thru (within the limits)
  function demandCapacityRate(p) {
    const lim = rateLimits(p);
    const raw = diagram(p).Q - throughFlow(p);
    return { raw, rate: Math.max(lim.min, Math.min(lim.max, raw)), ...lim };
  }

  // Input–output ramp queue in the peak hour:
  //   excess = v_ramp − r; queue after T hours = excess · T; time to fill = N / excess; wait ≈ queue / r
  function rampQueue(vRamp, rate, hours, store) {
    const excess = vRamp - rate;
    const queue = Math.max(0, excess * hours);
    return {
      excess,
      queue,
      fillMin: excess > 0 ? (store / excess) * 60 : Infinity,
      waitMin: rate > 0 ? (queue / rate) * 60 : Infinity,
    };
  }

  // Responsive (demand–capacity) meter: r = (margin · Q) − q_up, within the limits,
  // where q_up is the mainline flow measured by a detector upstream of the merge.
  function responsiveRate(Q, marginPct, qUp, lim) {
    return Math.max(lim.min, Math.min(lim.max, (Q * marginPct) / 100 - qUp));
  }

  // Daganzo's merge: each side gets what it sends if it all fits; otherwise
  // the ramp's share is p = ramp lanes / (main lanes + ramp lanes), and a
  // side that needs less than its share gives the rest to the other.
  function mid(a, b, c) {
    return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  function merge(Sm, Sr, R, p) {
    if (Sm + Sr <= R) return { main: Sm, ramp: Sr };
    return { main: mid(Sm, R - Sr, (1 - p) * R), ramp: mid(Sr, R - Sm, p * R) };
  }

  // Shockwave speed between two traffic states: u = (q2 − q1) / (k2 − k1)
  function shockSpeed(q1, k1, q2, k2) {
    return (q2 - q1) / (k2 - k1);
  }

  // Unmetered breakdown: the queue's state and how fast its back moves upstream.
  function breakdown(p) {
    const d = diagram(p);
    const ramp = tollServed(p, p.ramp); // the toll plaza may hold some back
    const main = throughFlow(p);         // freeway cars that stay on past the exit
    const total = main + ramp;
    if (total <= d.Q) return null;
    const qMain = d.Qdrop - ramp;        // mainline flow inside the queue
    const kQueue = d.kj - qMain / d.w;      // congested density at that flow
    const kUp = main / p.ffs;         // arriving traffic, free-flowing
    return { total, main, ramp, qMain, kQueue, kUp, u: shockSpeed(main, kUp, qMain, kQueue) };
  }

  // Demand at time t (s): shoulder for 30 min, a 15-min rise, the peak hour,
  // a 15-min fall, then shoulder until 2.5 h.
  const RISE = 900, PEAK_START = 2700, PEAK_END = 6300, RUN_END = 9000;
  function demandFactor(p, t) {
    const lo = p.shoulder / 100;
    if (t < PEAK_START - RISE || t >= PEAK_END + RISE) return lo;
    if (t < PEAK_START) return lo + (1 - lo) * (t - (PEAK_START - RISE)) / RISE;
    if (t < PEAK_END) return 1;
    return 1 - (1 - lo) * (t - PEAK_END) / RISE;
  }

  // ---------- The simulation ----------

  /*
   * simulate(p): run 2.5 hours. The freeway is 2 miles of cells upstream of the
   * merge (more if the exit is farther back) and 0.5 mile downstream. Returns time series for the charts and totals.
   */
  function simulate(params) {
    const p = { ...DEFAULTS, ...params };
    if (p.toll === 'booths') p.rampLanes = 2;      // one cash lane, one E-PASS lane
    const d = diagram(p);
    const dx = (p.ffs * DT) / 3600;               // cell length, mi (a car at v_f crosses one cell per step)
    const share = p.exitPct / 100, exitCells = share > 0 ? Math.ceil(exitDistance(p) / dx) : 0;
    const nUp = Math.max(Math.round(2 / dx), share > 0 ? exitCells + Math.round(0.5 / dx) : 0), nDown = Math.max(2, Math.round(0.5 / dx));
    const nCells = nUp + nDown, m = nUp;           // cell m is the merge
    const e = share > 0 ? m - exitCells : -1;      // cars leave just before cell e (−1 = no exit)
    const n = new Array(nCells).fill(0);          // cars in each cell
    const lim = rateLimits(p);
    const store = storage(p);
    const pShare = p.rampLanes / (p.mainLanes + p.rampLanes);
    const det = Math.max(0, m - Math.round(DETECTOR_MI / dx)); // the detector sits at the entry to this cell
    const h = DT / 3600;
    const rampCap = Math.min(RAMP_LANE_CAP * p.rampLanes, tollCapacity(p).cap); // the toll plaza limits the ramp, meter or not

    // Start at the shoulder demand, free-flowing
    const k0 = (p.upstream * p.shoulder / 100) / p.ffs;
    const k1 = Math.min(d.kc, (p.upstream * (1 - share) + p.ramp) * p.shoulder / 100 / p.ffs);
    for (let i = 0; i < nCells; i++) n[i] = (i < m ? (i < e ? k0 : k0 * (1 - share)) : k1) * dx;

    let rate = p.meter === 'fixed' ? p.rate : p.meter === 'responsive' ? lim.max : rampCap;
    // Two lines on the ramp: E (E-PASS) and C (cash). Without a cash lane everyone is in E.
    const split = p.toll === 'booths', pCash = split ? p.cashPct / 100 : 0;
    const toll = tollCapacity(p), capE = split ? toll.epass : rampCap;
    const laneStore = split ? store / 2 : store;   // cars that fit in each line
    let qE = 0, qC = 0, cumEIn = 0, cumEOut = 0, cumCIn = 0, cumCOut = 0;
    let qRamp = 0, qOrigin = 0;
    let cumRampIn = 0, cumRampOut = 0, cumMain = 0, cumExit = 0; // running counts: ramp arrivals, ramp cars merged, freeway cars past the merge, cars that took the exit
    const eIn = [], eOut = [], cIn = [], cOut = []; // cumulative counts each step, for FIFO waits
    const series = [];                            // one row per minute
    const cells = [];                             // speeds per cell, one row per 20 s
    let minute = { out: 0, main: 0, rampFlow: 0, steps: 0 };
    let ttt = 0, vmtTime = 0, rampDelay = 0, originDelay = 0;
    let spillSteps = 0, maxQueue = 0, maxCash = 0, maxEpass = 0, overrideSteps = 0, peakOut = 0, peakExit = 0;
    let breakdownAt = null, maxBackMi = 0, broken = false, brokenSteps = 0;
    let sinceUpdate = 0, detSum = 0, detN = 0;
    let arrived = n.reduce((a, b) => a + b, 0), departed = 0;   // car counts, to check none are lost

    const speedOf = (k) => (k <= d.kc ? p.ffs : Math.max(0, (d.w * (d.kj - k)) / k));

    for (let step = 0; step * DT < RUN_END; step++) {
      const t = step * DT;
      const f = demandFactor(p, t);
      const vUp = p.upstream * f, vRamp = p.ramp * f;

      // What each cell can send and receive (veh/h)
      const S = new Array(nCells), R = new Array(nCells);
      for (let i = 0; i < nCells; i++) {
        const k = n[i] / dx;
        const cap = i === m && broken ? d.Qdrop : d.Q;  // capacity drop at the merge while it is broken down
        S[i] = Math.min(p.ffs * k, cap);
        R[i] = Math.max(0, Math.min(d.Q, d.w * (d.kj - k)));
      }

      // Ramp meter rate this step
      if (p.meter === 'responsive' && sinceUpdate >= UPDATE_S) {
        rate = responsiveRate(d.Q, p.margin, detSum / detN, lim); // average flow over the last 20 s
        sinceUpdate = 0; detSum = 0; detN = 0;
      }
      let meterRate = p.meter === 'none' ? rampCap : rate;
      // Queue override: once the queue reaches the threshold, let through the
      // cars arriving plus enough to bring it back to the threshold within a minute.
      const threshold = (p.overridePct / 100) * store;
      const fill = split ? 2 * Math.max(qE, qC) : qRamp;       // go by the longer line
      const overrideOn = p.meter !== 'none' && p.override && fill >= threshold;
      if (overrideOn) {
        meterRate = Math.min(lim.max, Math.max(meterRate, vRamp + (fill - threshold) * 60));
        overrideSteps++;
      }

      // Ramp sends what's waiting plus what arrives, up to the meter rate
      // Each line sends what it has, up to what its toll lane serves. If the meter
      // allows less, the two lanes take turns (half each; a lane that needs less gives up the rest).
      const vC = vRamp * pCash, vE = vRamp - vC;
      const go = merge(Math.min(qE / h + vE, capE), Math.min(qC / h + vC, split ? toll.cash : 0), Math.min(meterRate, rampCap), 0.5);
      const Sr = go.main + go.ramp;
      // Mainline origin sends its demand plus any queue waiting off the map
      const S0 = qOrigin / h + vUp;

      // Flows across each boundary (veh/h)
      const y = new Array(nCells + 1).fill(0);    // y[i] = into cell i; y[nCells] = out of the last cell
      y[0] = Math.min(S0, R[0]);
      for (let i = 1; i < nCells; i++) if (i !== m) y[i] = Math.min(S[i - 1], R[i]);
      // At the exit, y[e] is only the cars that stay on; the others leave from cell e − 1
      let yExit = 0;
      if (e > 0) { const dv = diverge(S[e - 1], R[e], share); y[e] = dv.main; yExit = dv.exit; }
      // Breakdown: more cars arrive at the merge than it can carry. It recovers
      // only when the queue at and just before the merge has cleared.
      if (!broken && S[m - 1] + Sr > d.Q + 1e-6) {
        broken = true;
        if (breakdownAt === null) breakdownAt = t;
      } else if (broken && n[m] / dx <= d.kc && n[m - 1] / dx <= d.kc) {
        broken = false;
      }
      if (broken) brokenSteps++;
      const mg = merge(S[m - 1], Sr, R[m], pShare);
      y[m] = mg.main;
      const yRamp = mg.ramp;
      const took = merge(go.main, go.ramp, yRamp, 0.5);           // which line those cars came from
      y[nCells] = S[nCells - 1];

      // Book-keeping before the update (time spent this step)
      const inSystem = n.reduce((a, b) => a + b, 0);
      ttt += (inSystem + qRamp + qOrigin) * h;
      rampDelay += qRamp * h;
      originDelay += qOrigin * h;
      for (let i = 1; i <= nCells; i++) vmtTime += (y[i] * h * dx) / p.ffs; // free-flow time for the miles driven
      vmtTime += (yExit * h * dx) / p.ffs;

      // Update cars in each cell and the two point queues
      for (let i = 0; i < nCells; i++) n[i] += (y[i] - (i + 1 === m ? y[m] : y[i + 1])) * h;
      n[m] += yRamp * h;
      if (e > 0) n[e - 1] -= yExit * h;
      qOrigin = Math.max(0, qOrigin + (vUp - y[0]) * h);
      qE = Math.max(0, qE + (vE - took.main) * h);
      qC = Math.max(0, qC + (vC - took.ramp) * h);
      qRamp = qE + qC;
      cumRampIn += vRamp * h; cumRampOut += yRamp * h; cumMain += y[m] * h; cumExit += yExit * h;
      arrived += (vUp + vRamp) * h; departed += (y[nCells] + yExit) * h;
      cumEIn += vE * h; cumEOut += took.main * h; cumCIn += vC * h; cumCOut += took.ramp * h;
      eIn.push(cumEIn); eOut.push(cumEOut); cIn.push(cumCIn); cOut.push(cumCOut);

      // The responsive meter's detector counts the mainline cars passing it
      const kMerge = n[m] / dx;
      if (p.meter === 'responsive') { detSum += y[det]; detN++; sinceUpdate += DT; }
      // Watch for breakdown, spillback and the back of the freeway queue
      const spill = Math.max(0, qE - laneStore) + Math.max(0, qC - laneStore); // cars that don't fit on the ramp
      if (spill > 0) spillSteps++;
      maxCash = Math.max(maxCash, qC); maxEpass = Math.max(maxEpass, qE);
      maxQueue = Math.max(maxQueue, qRamp);
      let back = 0;
      for (let i = m; i >= 0; i--) if (n[i] / dx > d.kc * 1.05) back = (m - i + 1) * dx;
      if (qOrigin > 0.5) back = nUp * dx + qOrigin / Math.max(n[0] / dx, d.kc); // queue runs past the map edge
      maxBackMi = Math.max(maxBackMi, back);
      if (t >= PEAK_START && t < PEAK_END) { peakOut += y[m + 1] * h; peakExit += yExit * h; }

      // Per-minute series
      minute.out += y[m + 1]; minute.main += y[m]; minute.rampFlow += yRamp; minute.steps++;
      if ((step + 1) % (60 / DT) === 0) {
        series.push({
          t: (t + DT) / 60,
          out: minute.out / minute.steps,
          main: minute.main / minute.steps,
          rampFlow: minute.rampFlow / minute.steps,
          queue: qRamp,
          rate: meterRate,
          override: overrideOn,
          broken,
          mergeSpeed: speedOf(kMerge),
          backMi: back,
          origin: qOrigin,
        });
        minute = { out: 0, main: 0, rampFlow: 0, steps: 0 };
      }
      if ((step + 1) % (CELL_S / DT) === 0) {
        cells.push({
          t: (t + DT) / 60, speed: n.map((x) => speedOf(x / dx)), density: n.map((x) => x / dx),
          queue: qRamp, rate: meterRate, override: overrideOn, broken, rampFlow: yRamp, origin: qOrigin,
          cash: qC, epass: qE, spill, cumEIn, cumEOut, cumCIn, cumCOut,
          cumMain, cumExit, cumRampIn, cumRampOut,           // the 3D view places its cars with these
        });
      }
    }

    // Longest ramp wait (first in, first out): for each car arriving at step i,
    // find when the cumulative departures reach its place in line.
    const longestWait = (come, leave) => {
      let longest = 0, j = 0;
      for (let i = 0; i < come.length; i++) {
        while (j < leave.length && leave[j] < come[i] - 1e-9) j++;
        if (j >= leave.length) break;
        longest = Math.max(longest, (j - i) * DT);
      }
      return longest;
    };
    const waitE = longestWait(eIn, eOut), waitC = longestWait(cIn, cOut), maxWait = Math.max(waitE, waitC);

    const totalDelay = Math.max(0, ttt - vmtTime);
    const left = n.reduce((a, b) => a + b, 0) + qRamp + qOrigin;
    return {
      params: p, diagram: d, dx, nUp, nDown, merge: m, exit: e, det, store, laneStore, pShare,
      series, cells,
      totals: {
        peakOut,                                 // cars past the merge in the peak hour
        peakExit,                                // cars that took the exit in the peak hour
        totalDelay,                              // veh·h, everyone (freeway + ramp + off-map)
        rampDelay,
        mainDelay: Math.max(0, totalDelay - rampDelay),
        maxQueue,
        maxWaitMin: maxWait / 60, cashWaitMin: waitC / 60, epassWaitMin: waitE / 60, maxCash, maxEpass,
        spillMin: (spillSteps * DT) / 60,
        overrideMin: (overrideSteps * DT) / 60,
        breakdownMin: breakdownAt === null ? null : breakdownAt / 60,
        brokenMin: (brokenSteps * DT) / 60,
        maxBackMi,
        endOrigin: qOrigin,
        arrived, departed, left,
      },
    };
  }

  return {
    DT, SPACING_FT, DETECTOR_MI, UPDATE_S, CELL_S, RAMP_LANE_CAP, CASH_CAP, EPASS_CAP, OPEN_CAP, EXIT_CAP, S_FR, METER_MIN, METER_MAX, DEFAULTS, RISE, PEAK_START, PEAK_END, RUN_END,
    laneCapacity, diagram, storage, tollCapacity, tollServed, mergeQuality, throughFlow, exitDistance, diverge, rateLimits, demandCapacityRate, rampQueue, responsiveRate,
    merge, shockSpeed, breakdown, demandFactor, simulate,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Ramp;
