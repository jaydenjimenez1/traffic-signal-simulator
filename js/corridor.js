/*
 * corridor.js — Stage 12: coordinating signals along a street.
 *
 * Several signals share one cycle length C. Each one turns green for the main
 * street at its own OFFSET θ (seconds after signal 1's green starts). If each
 * offset equals the travel time from signal 1, a group of cars (a platoon)
 * that leaves signal 1 on green reaches every later signal just as it turns
 * green: a "green wave".
 *
 * The catch is that the street has two directions. Offsets that make a green
 * wave eastbound usually break it westbound. The BANDWIDTH b in each direction
 * is the widest slice of time a car can enter and drive the whole street at
 * the progression speed without stopping. Good coordination makes the two
 * bandwidths together as large as possible.
 *
 * No DOM here: corridor-app.js draws the page, and the tests use these functions.
 */
const Corridor = (function () {
  const MPH_TO_FPS = 1.467;

  const DEFAULTS = {
    speed: 35,           // progression speed, mph
    cycle: 90,           // common cycle length, s
    satFlow: 1800,       // saturation flow per lane, veh/h (headway = 3600 / s)
    demandEB: 600,       // eastbound arrivals at signal 1, veh/h
    demandWB: 500,       // westbound arrivals at the last signal, veh/h
    seed: 12,
    signals: [           // spacing = distance from the previous signal, ft; green = main-street green, s
      { spacing: 0, green: 50, offset: 0 },
      { spacing: 1200, green: 45, offset: 0 },
      { spacing: 1500, green: 55, offset: 0 },
      { spacing: 1000, green: 50, offset: 0 },
    ],
  };

  const mod = (a, m) => ((a % m) + m) % m;

  // ---------- Geometry and travel times ----------

  // Distance of each signal from signal 1: x_i = Σ spacing, ft
  function positions(signals) {
    let x = 0;
    return signals.map((s, i) => (x += i === 0 ? 0 : s.spacing));
  }

  // Travel time over d feet at v mph: t = d / (1.467 v), s
  function travelTime(d, mph) {
    return d / (mph * MPH_TO_FPS);
  }

  // ---------- Offsets ----------

  // Eastbound green wave: θ_i = t_i mod C, the travel time from signal 1
  function offsetsEB(p) {
    const x = positions(p.signals);
    return x.map((xi) => mod(travelTime(xi, p.speed), p.cycle));
  }

  // Westbound green wave: θ_i = −t_i mod C (signal 1 stays at 0), so the
  // last signal's green comes first and each one to the west follows by the travel time.
  function offsetsWB(p) {
    const x = positions(p.signals);
    return x.map((xi) => mod(-travelTime(xi, p.speed), p.cycle));
  }

  // Spacing at which "alternate" timing (neighbours half a cycle apart) gives
  // a green wave both ways: the trip between neighbours takes C/2, so d = v C / 2.
  function alternateSpacing(mph, cycle) {
    return (mph * MPH_TO_FPS * cycle) / 2;
  }

  // ---------- Bandwidth ----------

  /*
   * bandwidth(p, dir): the widest band of time, in seconds per cycle, in which a
   * car can drive every signal at the progression speed without stopping.
   *
   * Picture riding with the platoon: subtract each signal's travel time from its
   * green start, s_j = (θ_j − T_j) mod C. Then a car on the band sees signal j
   * green from s_j to s_j + g_j. The band is where all those windows overlap.
   * It always starts at one of the s_j, so we try each.
   */
  function bandwidth(p, dir) {
    const x = positions(p.signals);
    const X = x[x.length - 1];
    const C = p.cycle;
    const starts = p.signals.map((s, j) => {
      const T = travelTime(dir === 'EB' ? x[j] : X - x[j], p.speed);
      return mod(s.offset - T, C);
    });
    let best = { width: 0, start: starts[0] };
    for (const b of starts) {
      let width = Infinity;
      p.signals.forEach((s, j) => {
        let u = mod(b - starts[j], C);
        if (u > C - 1e-9) u = 0;
        width = Math.min(width, u < s.green - 1e-9 ? s.green - u : 0);
      });
      if (width > best.width + 1e-9) best = { width, start: b };
    }
    return { ...best, efficiency: best.width / C, starts };
  }

  /*
   * optimizeBoth(p): offsets (1-second steps, signal 1 fixed at 0) that make
   * b_EB + b_WB as large as possible. It starts from several guesses and moves
   * one signal's offset at a time to its best value until nothing improves
   * ("coordinate search"). Ties go to the more even split between the directions.
   */
  function optimizeBoth(p) {
    const C = Math.round(p.cycle);
    const score = (offs) => {
      const q = { ...p, signals: p.signals.map((s, i) => ({ ...s, offset: offs[i] })) };
      const e = bandwidth(q, 'EB').width, w = bandwidth(q, 'WB').width;
      return e + w + 0.001 * Math.min(e, w);
    };
    const n = p.signals.length;
    const guesses = [
      offsetsEB(p).map(Math.round), offsetsWB(p).map(Math.round),
      new Array(n).fill(0), Array.from({ length: n }, (_, i) => (i % 2 ? Math.round(C / 2) : 0)),
    ].map((g) => g.map((v, i) => (i === 0 ? 0 : mod(v, C))));
    let best = null, bestScore = -Infinity;
    for (const start of guesses) {
      const offs = start.slice();
      let cur = score(offs), improved = true;
      while (improved) {
        improved = false;
        for (let i = 1; i < n; i++) {
          let bi = offs[i];
          for (let o = 0; o < C; o++) {
            offs[i] = o;
            const sc = score(offs);
            if (sc > cur + 1e-9) { cur = sc; bi = o; improved = true; }
          }
          offs[i] = bi;
        }
      }
      if (cur > bestScore + 1e-9) { bestScore = cur; best = offs.slice(); }
    }
    return best;
  }

  // ---------- Simulation ----------

  function makeRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Is signal j green for the main street at time t? Green from θ to θ + g in each cycle.
  function isGreen(p, j, t) {
    return mod(t - p.signals[j].offset, p.cycle) < p.signals[j].green - 1e-9;
  }

  // The first moment at or after t when signal j is green
  function nextGreen(p, j, t) {
    if (isGreen(p, j, t)) return t;
    const u = mod(t - p.signals[j].offset, p.cycle);
    return t + (p.cycle - u);
  }

  /*
   * simulate(p): random (Poisson) arrivals at the first signal in each direction,
   * then each car drives at the progression speed and, at each signal, waits
   * for green and for the car ahead to leave (one car per headway h = 3600 / s).
   * Waiting cars form a point queue at the stop line. Runs 10 min of warm-up and
   * then 1 h; returns delay, stops and trajectories for drawing.
   */
  function simulate(params) {
    const p = { ...DEFAULTS, ...params };
    const x = positions(p.signals);
    const X = x[x.length - 1];
    const n = p.signals.length;
    const h = 3600 / p.satFlow;
    const v = p.speed * MPH_TO_FPS;
    const WARM = 600, END = 600 + 3600;
    const LEAD = 400;                              // ft drawn before the first signal and after the last
    const out = {};
    ['EB', 'WB'].forEach((dir, k) => {
      const rate = dir === 'EB' ? p.demandEB : p.demandWB;
      const random = makeRandom(p.seed + 7919 * (k + 1));
      const order = dir === 'EB' ? [...Array(n).keys()] : [...Array(n).keys()].reverse();
      const lastDep = new Array(n).fill(-Infinity);
      const cars = [];
      let t = 0;
      if (rate > 0) {
        for (;;) {
          t += -Math.log(1 - random()) * (3600 / rate);
          if (t > END) break;
          let arrive = t;                           // reaches the first stop line
          const car = { enter: t, points: [], delay: 0, stops: 0, onGreen: 0, downstream: 0 };
          const sign = dir === 'EB' ? 1 : -1;
          const x0 = dir === 'EB' ? -LEAD : X + LEAD;
          car.points.push([t - LEAD / v, x0]);
          order.forEach((j, m) => {
            if (m > 0) {
              arrive = car.depart + Math.abs(x[j] - x[order[m - 1]]) / v;
              car.downstream++;
              if (isGreen(p, j, arrive)) car.onGreen++;
            }
            let dep = Math.max(arrive, lastDep[j] + h);
            dep = nextGreen(p, j, dep);
            lastDep[j] = dep;
            car.points.push([arrive, x[j]]);
            if (dep > arrive + 1e-9) car.points.push([dep, x[j]]);
            const wait = dep - arrive;
            car.delay += wait;
            if (wait > 2) car.stops++;              // waited more than 2 s: counts as a stop
            car.depart = dep;
          });
          car.points.push([car.depart + LEAD / v, dir === 'EB' ? X + LEAD : -LEAD]);
          car.sign = sign;
          cars.push(car);
        }
      }
      const counted = cars.filter((c) => c.enter >= WARM && c.enter < END);
      const N = counted.length || 1;
      const sum = (f) => counted.reduce((a, c) => a + f(c), 0);
      const downstream = sum((c) => c.downstream);
      out[dir] = {
        cars,
        count: counted.length,
        delay: sum((c) => c.delay) / N,
        stops: sum((c) => c.stops) / N,
        noStop: counted.filter((c) => c.stops === 0).length / N,
        onGreen: downstream ? sum((c) => c.onGreen) / downstream : 0,
        travel: sum((c) => c.depart - c.enter) / N,
        freeTravel: X / v,
      };
    });
    return { params: p, x, X, h, v, warm: WARM, end: END, lead: LEAD, ...out };
  }

  return {
    MPH_TO_FPS, DEFAULTS, positions, travelTime, offsetsEB, offsetsWB, alternateSpacing,
    bandwidth, optimizeBoth, isGreen, nextGreen, simulate,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Corridor;
