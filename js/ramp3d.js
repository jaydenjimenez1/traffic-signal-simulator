/*
 * ramp3d.js — the freeway and on-ramp in 3D.
 *
 * This only DRAWS. The model (ramp.js) treats traffic as a flow, not as single
 * cars, so this file turns the flow back into cars by COUNTING:
 *   N(x, t) = how many cars have passed point x by time t.
 * Car number 400 is always at the spot where the count is exactly 400. Where
 * the model says traffic is dense, the count changes quickly along the road,
 * so the cars come out close together. (Traffic engineers call this a
 * cumulative count curve, or Moskowitz function.)
 *
 * To keep it readable, each car drawn stands for 4 cars, and distances along
 * the road are squeezed.
 *
 * Cash cars pause at the booth, and E-PASS cars roll past in their own lane.
 * Then they speed up in the merge lane beside the freeway, and each one moves over at its own spot.
 *
 * COORDINATES: x = east (the way traffic drives), z = south, y = up. x = 0 is
 * the merge; z = 0 is the freeway's right-hand edge.
 */
const Ramp3D = (function () {
  const { Mesh, place, multiply, tree, pine, house, flatBuilding, CAR_LEN, MAST_Y, COLORS } = Scene3D;
  const CARS_EACH = 4;             // each car drawn stands for this many
  const LANE = 26, RAMP_LANE = 22, BOOTH_SHIFT = 10; // lane widths; the cash lane bends out this far around its booth
  const JAM_GAP = 22;              // drawn front to front at jam density (the model never packs cars quite that tight)
  const RAMP_GAP = 28;             // front to front in the ramp queue
  const RAMP_Z = 76, STREET_Z = 212, HALF_Z = 290;
  const METER_X = -330;            // the stop line: toll plaza and meter lights
  const TURN = 130;                // length of the curve from the street onto the ramp
  const RAMP_SPEED = 15;           // scene units per second on the ramp
  const MERGE_S = 22;              // seconds from the stop line to the merge
  // A cash car stops about 10 s (3600 / 350). Each car drawn stands for 4, so it stops 4 times as long.
  const PAY_S = (CARS_EACH * 3600) / Ramp.CASH_CAP;
  const EAST = -Math.PI / 2;
  const PAINT = ['#f4f4f2', '#c9ced4', '#8b949e', '#dfe3e6', '#a33a3a', '#4b5563'];
  const RAMP_PAINT = ['#facc15', '#f0b90b', '#ffd84d'];       // cash (or no toll)
  const EPASS_PAINT = ['#a88bff', '#9a7bf5', '#b9a2ff'];      // E-PASS, like the sign over its lane

  let engine = null, scene = null, framed = '', mode = 'merge';
  const camera = Scene3D.makeCamera({ yaw: 0.9, pitch: 0.5, distance: 900, maxZoom: 6 });

  function init(canvas) {
    engine = Scene3D.createEngine(canvas);
    scene = null;
    return !!engine;
  }

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const ease = (v) => { const u = clamp01(v); return u * u * (3 - 2 * u); };
  const noise = (i) => { const s = Math.sin(i * 12.9898) * 43758.5453; return s - Math.floor(s); }; // 0–1, the same every time

  // ---------- Sizes ----------
  function layout(run) {
    const p = run.params;
    const perMi = (JAM_GAP * p.jamDensity) / CARS_EACH;                       // scene units per mile
    const queueLen = (p.storageFt / Ramp.SPACING_FT / CARS_EACH) * RAMP_GAP;  // the ramp is as long as the line it can hold
    return {
      lanes: p.mainLanes, rampLanes: p.rampLanes,
      cell: run.dx * perMi, west: -run.nUp * run.dx * perMi, east: run.nDown * run.dx * perMi,
      rampStart: METER_X - queueLen,
      toll: p.toll === 'booths' ? 2 : p.toll === 'electronic' ? 1 : 0,
      booths: p.toll === 'booths' ? 1 : 0,
      accel: (p.accelFt / 5280) * perMi, taper: (300 / 5280) * perMi,         // the merge lane, then its taper
    };
  }
  const laneZ = (lay, lane) => -(lay.lanes - lane - 0.5) * LANE; // lane 0 is the left lane
  // The street has as many eastbound lanes as the ramp, so its line can back up onto it
  const streetCars = (lay) => STREET_Z + 3 + lay.rampLanes * 10;
  // How far the plaza has widened at x: 0 = normal ramp, 1 = room for the booth
  const flare = (x) => (x < METER_X ? ease((x - METER_X + 135) / 85) : 1 - ease((x - METER_X - 25) / 150));
  // Sideways position of a ramp lane, and of the cash lane at the booth
  const laneSide = (lay, lane) => (lane - (lay.rampLanes - 1) / 2) * RAMP_LANE;
  const cashSide = (lay) => laneSide(lay, 1) + BOOTH_SHIFT;    // the cash lane is on the right
  // The middle of the ramp cars' path: street → ramp → merge lane beside the freeway
  function pathZ(lay, x) {
    if (x < METER_X) return streetCars(lay) + (RAMP_Z - streetCars(lay)) * ease((x - lay.rampStart + TURN) / TURN);
    return RAMP_Z + (LANE / 2 - RAMP_Z) * ease((x - METER_X) / -METER_X);
  }

  // ---------- Turning the flow into numbered cars (once per run) ----------
  const ready = new WeakMap();
  function prepare(run) {
    if (ready.has(run)) return ready.get(run);
    const m = run.merge, nCells = run.nUp + run.nDown;
    // One row every 20 s: running counts at every cell boundary
    const first = { ...run.cells[0], cumMain: 0, cumRampIn: 0, cumRampOut: 0, cumEIn: 0, cumEOut: 0, cumCIn: 0, cumCOut: 0 };
    const rows = [first, ...run.cells].map((c) => {
      const up = new Array(m + 1), down = new Array(nCells + 1);
      up[m] = c.cumMain;                                       // passed the merge on the freeway
      for (let i = m - 1; i >= 0; i--) up[i] = up[i + 1] + c.density[i] * run.dx;
      down[m] = c.cumMain + c.cumRampOut;                      // the same, plus the ramp's cars
      for (let i = m; i < nCells; i++) down[i + 1] = down[i] - c.density[i] * run.dx;
      return { up, down, main: c.cumMain, out: c.cumRampOut, eIn: c.cumEIn, eOut: c.cumEOut, cIn: c.cumCIn, cOut: c.cumCOut };
    });
    const flow = { rows };
    // When does a running count reach n? (Counts only ever go up.)
    const whenFn = (key) => {
      let i = 0;
      return (n) => {
        while (i > 0 && rows[i][key] >= n) i--;
        while (i < rows.length - 1 && rows[i + 1][key] < n) i++;
        if (i >= rows.length - 1) return Infinity;
        const a = rows[i][key], b = rows[i + 1][key];
        return (i + clamp01(b > a ? (n - a) / (b - a) : 0)) * Ramp.CELL_S;
      };
    };
    const lanes = run.params.mainLanes, nR = run.params.rampLanes;
    const lastRow = rows[rows.length - 1];

    // Freeway cars, in order. They take the lanes in turn.
    const whenMain = whenFn('main');
    const mainCars = [], rightLane = [];
    const kFirst = Math.floor(rows[0].down[nCells] / CARS_EACH), kLast = Math.ceil(lastRow.up[0] / CARS_EACH);
    for (let k = kFirst; k <= kLast; k++) {
      const n = (k + (noise(k) - 0.5) * 0.16 * lanes) * CARS_EACH; // a little uneven, like real drivers
      const lane = ((k % lanes) + lanes) % lanes;
      const at = n <= 0 ? -1 : whenMain(n);
      const car = { k, n, lane, at, total: n <= 0 ? n : countAt(rows, at, 'main') + countAt(rows, at, 'out') };
      mainCars.push(car);
      if (lane === lanes - 1 && at >= 0) rightLane.push(at);
    }

    // Ramp cars. With a cash lane there are two separate lines; otherwise the lanes share one.
    const cashLane = run.params.toll === 'booths';
    const rampCars = [], gaps = new Map();
    const goes = Array.from({ length: nR }, () => []);          // the cars through each toll lane
    for (const cash of cashLane ? [false, true] : [false]) {
      const whenIn = whenFn(cash ? 'cIn' : 'eIn'), whenOut = whenFn(cash ? 'cOut' : 'eOut');
      const share = cashLane ? 1 : nR;                          // lanes this line uses
      for (let j = 1; j * CARS_EACH <= lastRow[cash ? 'cIn' : 'eIn']; j++) {
        const arrive = whenIn(j * CARS_EACH), out = whenOut(j * CARS_EACH);
        const car = { j, id: cash ? 5000 + j : j, cash, share, lane: cashLane ? Number(cash) : j % nR, arrive, out, merge: out };
        car.rolls = !cash && out - arrive < 5;                  // no line and no booth: it never stops
        car.line = arrive - MERGE_S - (cash ? PAY_S : 0);       // reaches the plaza (a cash car needs time to pay)
        rampCars.push(car);
        goes[car.lane].push(car);
      }
    }
    // Each one slips into a gap between two right-lane cars.
    let g = 0;
    for (const car of [...rampCars].sort((p, q) => p.out - q.out)) {
      while (g < rightLane.length && rightLane[g] <= car.out) g++;
      if (car.out === Infinity) continue;
      let pick = g;                                             // one car per gap, like a zipper: if it's taken, use the next
      while (pick < g + 3 && gaps.has(pick)) pick++;
      if (gaps.has(pick)) pick = g;                             // all taken (very heavy traffic): share one
      if (!gaps.has(pick)) gaps.set(pick, []);
      gaps.get(pick).push(car);
    }
    for (const [g, cars] of gaps) {
      const a = g > 0 ? rightLane[g - 1] : -Infinity, b = g < rightLane.length ? rightLane[g] : Infinity;
      cars.forEach((car, i) => {
        if (b - a < 30) car.merge = a + ((b - a) * (i + 1)) / (cars.length + 1);
        else car.merge = Math.min(b - 2, Math.max(a + 2, car.out));
      });
    }
    for (const car of rampCars) {
      car.total = car.merge < Infinity ? countAt(rows, car.merge, 'main') + countAt(rows, car.merge, 'out') : Infinity;
      car.go = car.out - MERGE_S;                              // leaves the line this early, to merge on time
    }
    // If a cash car and an E-PASS car would merge close together, the cash car
    // leaves the booth a little earlier or later so they don't meet on the curve.
    const byMerge = rampCars.filter((c) => c.merge < Infinity).sort((p, q) => p.merge - q.merge);
    for (let i = 1; i < byMerge.length; i++) {
      const a = byMerge[i - 1], b = byMerge[i], tight = 10 - (b.merge - a.merge);
      if (tight <= 0 || a.cash === b.cash) continue;
      if (a.cash) a.go -= tight; else b.go += tight;
    }
    Object.assign(flow, { mainCars, rampCars, goes });
    ready.set(run, flow);
    return flow;
  }
  function countAt(rows, t, key) {
    const u = Math.min(rows.length - 1, Math.max(0, t / Ramp.CELL_S)), i = Math.min(rows.length - 2, Math.floor(u));
    return rows[i][key] + (u - i) * (rows[i + 1][key] - rows[i][key]);
  }

  // ---------- Where every car is at time t ----------
  function listCars(run, lay, t, row) {
    const flow = prepare(run), { rows } = flow;
    const m = run.merge, nCells = run.nUp + run.nDown;
    const u = Math.min(rows.length - 1.001, Math.max(0, t / Ramp.CELL_S)), i0 = Math.floor(u), f = u - i0;
    const mix = (key, i) => rows[i0][key][i] + f * (rows[i0 + 1][key][i] - rows[i0][key][i]);
    // The spot where the count equals n: find the cell, then go part-way across it
    const find = (key, from, to, n) => {
      if (n > mix(key, from) || n < mix(key, to)) return null;
      let a = from, b = to;
      while (b - a > 1) { const c = (a + b) >> 1; if (mix(key, c) >= n) a = c; else b = c; }
      const na = mix(key, a), nb = mix(key, b);
      return { x: (a - m + (na > nb ? (na - n) / (na - nb) : 0)) * lay.cell, cell: a };
    };
    const out = [];
    for (const car of flow.mainCars) {
      const s = car.at > t ? find('up', 0, m, car.n) : find('down', m, nCells, car.total);
      if (s) out.push({ x: s.x, z: laneZ(lay, car.lane), lane: car.lane, cell: s.cell, id: car.k, heading: EAST });
      else if (car.at > t && car.n > mix('up', 0)) break;       // the rest haven't entered yet
    }
    // Ramp cars: approach, wait in line, then drive from the meter to the merge
    const queueAt = (car, time) => {                            // units behind the stop line
      const rowsAhead = (car.j - countAt(rows, time + MERGE_S, car.cash ? 'cOut' : 'eOut') / CARS_EACH) / car.share;
      if (rowsAhead <= 0) return 0;
      const whole = Math.floor(rowsAhead);
      return (whole + clamp01((rowsAhead - whole - 0.6) / 0.4)) * RAMP_GAP; // wait, then move up one place
    };
    for (const car of flow.rampCars) {
      const arrive = car.line;
      if (t >= car.merge) {
        const s = find('down', m, nCells, car.total);
        if (s) {                                                // in the merge lane first, then over into its gap
          const from = lay.accel * (0.08 + 0.4 * noise(car.j + 0.3)), len = Math.min(100, lay.accel * 0.5);
          const z = (x) => LANE / 2 - LANE * ease((x - from) / len);
          out.push({ x: s.x, z: z(s.x), lane: lay.lanes - 1, cell: s.cell, id: car.id, cash: car.cash, ramp: true, heading: Math.atan2(-1, (z(s.x + 3) - z(s.x - 3)) / 6) });
        }
        continue;
      }
      let x, side = laneSide(lay, car.lane), waiting = false;
      if (t >= car.go) {
        const part = clamp01((t - car.go) / (car.merge - car.go));
        x = METER_X * (1 - part * (car.rolls ? 1 : 0.7 + 0.3 * part)); // rolling, or speeding up from a stop
        side *= 1 - ease(part * 1.6);                           // two ramp lanes become one
      } else {
        const wait = t < arrive ? Math.max(queueAt(car, t), queueAt(car, arrive) + RAMP_SPEED * (arrive - t)) : queueAt(car, t);
        x = METER_X - wait;
        waiting = t >= arrive && !car.rolls;
        if (x < lay.west - 2 * CAR_LEN) continue;
        side *= 0.9 + 0.1 * clamp01((x - lay.rampStart + TURN) / TURN); // street lanes are a little narrower
      }
      const booth = (at) => (car.cash ? BOOTH_SHIFT * flare(at) : 0);
      const slope = (pathZ(lay, x + 3) + booth(x + 3) - pathZ(lay, x - 3) - booth(x - 3)) / 6;
      out.push({ x, z: pathZ(lay, x) + side + booth(x), cell: null, id: car.id, cash: car.cash, ramp: true, waiting, heading: Math.atan2(-1, slope) });
    }
    return out;
  }

  // The light over each toll lane. The cash lane's is red while a car pays. With
  // a meter, each lane's light turns green just as its next car goes.
  function laneLight(run, lane, t, row) {
    const cars = prepare(run).goes[lane] || [], cash = run.params.toll === 'booths' && lane === 1;
    const justWent = cars.some((c) => t > c.go - 1.5 && t < c.go + 5);
    if (cash) return !justWent && cars.some((c) => t > c.line && t < c.go) ? 'red' : 'green';
    if (run.params.meter === 'none') return run.params.toll === 'booths' ? 'green' : null;
    const line = run.params.toll === 'booths' ? row.epass : row.queue;
    return line < CARS_EACH || justWent ? 'green' : 'red';
  }

  // ---------- Things that never move ----------
  function buildStatic(lay) {
    const solid = new Mesh(), tall = new Mesh();
    const ASPHALT = '#1b252e', WHITE = '#d5eef4', YELLOW = '#f2c230';
    const { west, east } = lay, north = -lay.lanes * LANE;
    // The edge of the slice of town: dark, with a line of light around it
    for (const [y0, y1, color] of [[-16, -5.5, '#0b1a24'], [-5.5, -2.5, '*#4fdfee'], [-2.5, -0.4, '#0b1a24']]) {
      solid.box(west, y0, -HALF_Z, east, y1, HALF_Z, color);
    }
    const paint = (x0, z0, x1, z1, color, y) => solid.face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], color, [x0, -9, z0]);
    paint(west, -HALF_Z, east, HALF_Z, '#12313a', 0);

    // City street
    paint(west, STREET_Z - 24, east, STREET_Z + 5 + lay.rampLanes * 20, ASPHALT, 0.15);
    paint(west, STREET_Z - 2.6, east, STREET_Z - 0.8, YELLOW, 0.4);
    paint(west, STREET_Z + 0.8, east, STREET_Z + 2.6, YELLOW, 0.4);

    // The ramp: a strip that follows the ramp cars' path
    const wide = (lay.rampLanes * RAMP_LANE) / 2 + 3;
    const halfWidth = (x) => (x < METER_X ? wide : wide + (LANE / 2 - wide) * ease((x - METER_X) / 230));
    const boothWide = (x) => lay.booths * BOOTH_SHIFT * flare(x); // extra width on the right at the plaza
    const step = 10;
    for (let x = lay.rampStart - TURN; x < 0; x += step) {
      const x1 = Math.min(0, x + step), a = pathZ(lay, x), b = pathZ(lay, x1), wa = halfWidth(x), wb = halfWidth(x1), ea = boothWide(x), eb = boothWide(x1);
      const strip = (o0, o1, color, y) => solid.face([[x, y, a + o0(wa)], [x1, y, b + o0(wb)], [x1, y, b + o1(wb)], [x, y, a + o1(wa)]], color, [x, -9, a]);
      strip((w) => -w, (w) => w, ASPHALT, 0.2);
      const south = (n0, n1, color, y) => solid.face([[x, y, a + wa + ea + n0], [x1, y, b + wb + eb + n0], [x1, y, b + wb + eb + n1], [x, y, a + wa + ea + n1]], color, [x, -9, a]);
      if (ea || eb) solid.face([[x, 0.2, a + wa - 0.1], [x1, 0.2, b + wb - 0.1], [x1, 0.2, b + wb + eb], [x, 0.2, a + wa + ea]], ASPHALT, [x, -9, a]);
      if (x > lay.rampStart - 20 && x < -70) {
        strip((w) => -w, (w) => -w + 1.6, WHITE, 0.45);
        south(-1.6, 0, WHITE, 0.45);
      }
      if (lay.rampLanes === 2 && x > lay.rampStart && x < METER_X - 5 && Math.round((x - lay.rampStart) / step) % 2 === 0) strip(() => -0.8, () => 0.8, WHITE, 0.45);
    }
    paint(METER_X + 1, RAMP_Z - wide + 2, METER_X + 5, RAMP_Z + wide + boothWide(METER_X) - 2, WHITE, 0.5);

    // Freeway: shoulders, edge lines and lane lines. The lanes' color shows the speed.
    paint(west, north - 12, east, 10, '#26333d', 0.25);
    paint(west, north - 1, east, north + 1, YELLOW, 0.9);
    paint(west, -1, -70, 1, WHITE, 0.9);
    // The merge lane: a full lane beside the freeway, then a taper. Short dashes mean "move over here".
    const { accel, taper } = lay, end = accel + taper;
    const wedge = (z0, z1, color, y) => solid.face([[accel, y, z0], [accel, y, z1], [end, y, z1 - LANE], [end, y, z0 - LANE]], color, [accel, -9, z0]);
    paint(-2, 0, accel, LANE + 9, '#26333d', 0.22);
    wedge(0, LANE + 9, '#26333d', 0.22);
    paint(-2, 0, accel, LANE, ASPHALT, 0.3);
    solid.face([[accel, 0.3, 0], [accel, 0.3, LANE], [end, 0.3, 0]], ASPHALT, [accel, -9, 0]);
    paint(-2, LANE - 1, accel, LANE + 1, WHITE, 0.45);
    wedge(LANE - 1, LANE + 1, WHITE, 0.45);
    for (let x = 0; x < end - 8; x += 18) paint(x, -1.4, x + 8, 1.4, WHITE, 0.95);
    paint(end, -1, east, 1, WHITE, 0.9);
    for (let l = 1; l < lay.lanes; l++) for (let x = west; x < east; x += 40) paint(x, north + l * LANE - 0.9, Math.min(east, x + 16), north + l * LANE + 0.9, WHITE, 0.9);
    tall.box(west, 0.3, north - 15, east, 7, north - 12, '#4b6673'); // barrier

    // Toll plaza and meter lights, one signal per lane.
    // In this frame drivers head toward +z, with their right at −x.
    const frame = place(METER_X, 0, RAMP_Z, EAST);
    tall.m = frame;
    const sides = [];
    for (let l = 0; l < lay.rampLanes; l++) sides.push(lay.booths && l === 1 ? cashSide(lay) : laneSide(lay, l));
    const left = wide + 5, right = -(sides[sides.length - 1] + RAMP_LANE / 2 + 7);
    if (lay.toll === 2) {                                       // a roof over every lane, on posts, with booths under it
      tall.box(right, MAST_Y + 1, -36, left, MAST_Y + 5, 18, '#22394a');
      for (const z of [[-37, -36], [18, 19]]) tall.box(right, MAST_Y + 1.6, z[0], left, MAST_Y + 4.4, z[1], '*#4fdfee');
      for (const x of [right + 2, left - 2]) for (const z of [-30, 12]) tall.bar([x, 0, z], [x, MAST_Y + 1, z], 1.6, 1.6, '#8ba0ad', 8);
      {                                                         // the booth stands between the lanes, on the cash driver's left
        const x = -(cashSide(lay) - 15);
        solid.m = frame; solid.box(x - 3, 0.2, -46, x + 3, 1.8, 18, '#8fa6b3'); solid.m = null;
        tall.box(x - 2.6, 1.8, -20, x + 2.6, 7, -6, '#31566c');
        tall.box(x - 2.4, 7, -19.6, x + 2.4, 14, -6.4, '*#ffd98a');
        tall.box(x - 3, 14, -21, x + 3, 15.5, -5, '#22394a');
        tall.bar([x, 1.8, 12], [x, MAST_Y + 1, 12], 1.2, 1.2, '#8ba0ad', 8);
        tall.bar([x, 3, -45], [x, 9, -45], 1.8, 1.8, '#facc15', 8); // crash post at the front of the island
      }
      sides.forEach((s, i) => tall.box(-s - 7, MAST_Y + 6, -36, -s + 7, MAST_Y + 13, -34.5, i === 0 ? '*#8f6bff' : '*#f2b430')); // purple = E-PASS, amber = cash
    } else {                                                    // a plain pole and arm for the meter lights
      tall.bar([right, 0, 16], [right, MAST_Y - 5, 16], 1.5, 1.1, '#8ba0ad', 8);
      tall.bar([right, MAST_Y - 8, 16], [wide - 8, MAST_Y - 8, 16], 1.1, 0.8, '#8ba0ad', 8);
    }
    if (lay.toll === 1) {                                       // all-electronic: a gantry with a reader over each lane
      for (const x of [right, left]) tall.bar([x, 0, -40], [x, MAST_Y + 12, -40], 1.8, 1.8, '#8ba0ad', 8);
      tall.box(right, MAST_Y + 6, -43, left, MAST_Y + 12, -37, '#22394a');
      tall.box(right, MAST_Y + 8, -43.8, left, MAST_Y + 10, -43, '*#4fdfee');
      for (const s of sides) tall.box(-s - 5, MAST_Y + 2, -43, -s + 5, MAST_Y + 6, -37, '*#8f6bff');
    }
    const heads = sides.map((s) => {
      tall.box(-s - 4.4, MAST_Y - 21, 12, -s + 4.4, MAST_Y - 5, 15, COLORS.head);
      if (lay.toll === 2) tall.box(-s - 0.8, MAST_Y - 5, 13, -s + 0.8, MAST_Y + 1, 14, COLORS.head);
      return -s;
    });
    tall.m = null;

    // Scenery: a town beyond the freeway, trees by the ramp and the street
    const WALLS = ['#1d3444', '#243d4d', '#1a2e40', '#2a4353'], TRIMS = ['*#4fdfee', '*#8f9dff', '*#58b8f0'];
    const plant = (x, z, i) => {
      tall.m = place(x, 0, z, x, 0.9 + noise(i) * 0.5);
      if (noise(i + 5) < 0.3) pine(tall); else tree(tall, noise(i + 9) < 0.5 ? '#1f6f66' : '#246079', '#2b8a7c');
      tall.m = null;
    };
    const space = HALF_Z + north - 20;                          // room between the freeway and the north edge
    let i = 1;
    for (let x = west + 50; x < east - 50; x += 70 + noise(i) * 60, i++) {
      if (space > 60 && noise(i + 3) < 0.55) {
        const d = Math.min(46, space - 20);
        tall.m = place(x, 0, -HALF_Z + 8 + d / 2);
        if (noise(i + 4) < 0.4) house(tall, 54, d * 0.85);
        else flatBuilding(tall, 54 + noise(i + 6) * 30, d, [22, 34, 48][i % 3], WALLS[i % 4], TRIMS[i % 3]);
        tall.m = null;
      } else plant(x, -HALF_Z + 20 + noise(i + 2) * Math.max(0, space - 40), i);
    }
    for (let x = west + 30, j = 200; x < east - 20; x += 60 + noise(j) * 80, j++) {
      plant(x, HALF_Z - 17 + noise(j + 2) * 8, j);
      const z = 62 + noise(j + 7) * 100;
      const onRamp = x > lay.rampStart - TURN - 30 && x < 0;
      if (!onRamp && noise(j + 1) < 0.7) plant(x, z, j + 50);
    }
    return { solid, tall, heads, frame };
  }

  // ---------- Camera ----------
  function frameView(lay, aspect) {
    const tallPicture = aspect < 1.5;
    if (mode === 'whole') {
      camera.setHome({ yaw: tallPicture ? 0.8 : 0.35, pitch: 0.7, zoom: 1 });
      camera.reset();
      camera.fit([lay.west, lay.east], [-HALF_Z, HALF_Z], [-14, 50], aspect);
      return;
    }
    const meter = mode === 'meter';
    // From beyond the merge, looking back up the freeway, so a jam grows away from you
    camera.setHome(meter ? { yaw: -0.95, pitch: 0.42, zoom: 1 } : { yaw: 0.72, pitch: 0.55, zoom: 1 });
    camera.reset();
    camera.target = meter ? [METER_X - 10, 10, RAMP_Z + 5] : [-95, 0, 30];
    camera.distance = (meter ? 440 : 900) * (tallPicture ? 1.1 : 1);
    camera.shift[0] = camera.shift[1] = 0;
  }
  function setMode(name) { mode = name; framed = ''; }
  function slide(step) { if (scene) camera.slide(step, scene.lay.west, scene.lay.east); }
  function resetView() { framed = ''; }

  // ---------- Draw one complete frame ----------
  /*
   * options: canvas (WebGL canvas), ctx + w + h (label canvas, CSS pixels),
   * t (seconds), row (the model's state now), speedColor(mph).
   */
  function render(run, { canvas, ctx, w, h, t, row, speedColor }) {
    if (!engine || engine.lost()) return;
    const lay = layout(run);
    const key = Object.values(lay).map((v) => v.toFixed(1)).join();
    if (!scene || scene.key !== key) {
      if (scene) { engine.free(scene.solid); engine.free(scene.tall); }
      const s = buildStatic(lay);
      scene = { ...s, key, lay, solid: engine.upload(s.solid), tall: engine.upload(s.tall) };
      framed = '';
    }
    if (framed !== `${key}|${w}x${h}`) { frameView(lay, w / h); framed = `${key}|${w}x${h}`; }

    const { meshes } = engine;
    const flats = [], items = [];
    const north = -lay.lanes * LANE;
    row.speed.forEach((speed, c) => {
      flats.push({ mesh: meshes.flat, model: place(lay.west + c * lay.cell, 0.5, north, 0, lay.cell + 0.3, 1, -north), paint: speedColor(speed), glow: 1 });
    });
    // The line has outgrown the ramp: mark the part on the street in red
    if (row.spill > 0) {
      const end = lay.rampStart - TURN * 0.7;                   // where the cars turn off the street
      const back = Math.max(lay.west, lay.rampStart - (Math.max(row.cash - run.laneStore, row.epass - run.laneStore) / CARS_EACH / (lay.booths ? 1 : lay.rampLanes)) * RAMP_GAP);
      const cashOnly = lay.booths && row.epass <= run.laneStore;
      if (back < end) flats.push({ mesh: meshes.flat, model: place(back, 0.6, STREET_Z + 3 + (cashOnly ? 20 : 0), 0, end - back, 1, (cashOnly ? 1 : lay.rampLanes) * 20), paint: '#dc3c3d', glow: 1, alpha: 0.6 });
    }

    for (const c of listCars(run, lay, t, row)) {
      if (c.x < lay.west || c.x - CAR_LEN > lay.east) continue;
      const model = place(c.x, 0.4, c.z, c.heading);
      const paint = c.ramp ? (c.cash || !lay.toll ? RAMP_PAINT : EPASS_PAINT)[c.id % 3] : PAINT[Math.floor(noise(c.id + 0.5) * PAINT.length)];
      const slow = c.waiting || (c.cell !== null && row.speed[c.cell] < 0.6 * run.params.ffs);
      items.push({ mesh: noise(c.id + 0.7) < 0.3 ? meshes.suv : meshes.sedan, model, paint, shadow: true });
      items.push({ mesh: meshes.tail, model, paint: slow ? '#ff2d2d' : '#8f1d1d', glow: slow ? 1 : 0 });
    }
    scene.heads.forEach((hx, l) => {
      const on = laneLight(run, l, t, row);
      for (const [color, y] of [['red', -9], ['green', -17]]) {
        items.push({ mesh: meshes.lamp, model: multiply(scene.frame, place(hx, MAST_Y + y, 11.8, 0, 1.3)), paint: color === on ? COLORS[color] : '#3a4047', glow: color === on ? 1 : 0 });
      }
    });

    engine.render({ half: [(lay.east - lay.west) / 2, HALF_Z], middle: (lay.east + lay.west) / 2, camera: camera.update(canvas.width / canvas.height), solid: scene.solid, tall: scene.tall, flats, items });
    ctx.clearRect(0, 0, w, h);
  }

  // Where to put a label, in CSS pixels. what: 'merge' | 'meter' | 'street'
  function labelSpot(what, w, h) {
    const lay = scene.lay;
    const spot = { merge: [0, 30, -lay.lanes * LANE], meter: [METER_X, MAST_Y + 30, RAMP_Z + 10], street: [lay.rampStart - 40, 0, HALF_Z + 10] }[what];
    const p = camera.toScreen(...spot);
    return { x: p.x * w, y: p.y * h, visible: p.visible && p.x > 0.02 && p.x < 0.98 && p.y > 0.02 && p.y < 0.98 };
  }

  return { init, render, camera, setMode, slide, resetView, labelSpot, layout, listCars, CARS_EACH };
})();
