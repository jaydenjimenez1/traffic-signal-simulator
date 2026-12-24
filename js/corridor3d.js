/*
 * corridor3d.js — the corridor street in 3D.
 *
 * Like draw3d.js, this only DRAWS: when each car reaches and leaves each
 * light comes from Corridor.simulate(). The 3D tools are in scene3d.js.
 *
 * THE STREET IS SQUEEZED. Lights are 1,000 ft or more apart but a car is
 * about 15 ft long, so at true scale the cars would be specks. Distances
 * along the street are shrunk; the cars and the street's width are not.
 *
 * COORDINATES: x = east, z = south, y = up, (0, 0, 0) in the middle of the street.
 */
const Corridor3D = (function () {
  const { Mesh, place, multiply, tree, pine, house, flatBuilding, CAR_LEN, CURB, GRASS, MAST_Y, COLORS } = Scene3D;
  const LANE = 30, WALK = 10;      // lane and sidewalk width
  const HALF_Z = 150;              // the scene reaches this far north and south
  const STOP = 58;                 // front bumpers stop this far before the middle of a cross street
  const CAR_GAP = 31;              // front to front, for waiting cars
  const SMOOTH = 1.5;              // seconds over which starts and stops are softened
  const CAR_COLORS = { EB: ['#257de0', '#4a96ec', '#1b62b5'], WB: ['#f47230', '#f98d52', '#d95c1c'] };
  const HEADING = { EB: -Math.PI / 2, WB: Math.PI / 2 };

  let engine = null, scene = null, key = '';
  const camera = Scene3D.makeCamera({ yaw: 0.3, pitch: 0.7, distance: 1500, maxZoom: 8 });
  let follow = null;               // { dir, index } of the car the camera rides along with

  function init(canvas) {
    engine = Scene3D.createEngine(canvas);
    key = '';
    scene = null;
    return !!engine;
  }

  // ---------- From feet along the street to the 3D scene ----------
  function layout(run) {
    const gaps = run.x.slice(1).map((x, i) => x - run.x[i]);
    // Scene units per foot: small enough to fit, but big enough that moving
    // cars don't touch and every block has room for its two stop lines.
    const perFoot = Math.max(35 / (run.h * run.v), 150 / Math.min(...gaps), 1400 / (run.X + 2 * run.lead));
    return { perFoot, halfX: (run.X / 2 + run.lead) * perFoot, lights: run.x.map((x) => (x - run.X / 2) * perFoot) };
  }
  // `d` = feet driven past the first light in the car's own direction
  function toX(run, lay, dir, d) {
    const x = (d - run.X / 2) * lay.perFoot - STOP;
    return dir === 'EB' ? x : -x;
  }

  // ---------- Where the cars are ----------
  // The model's own answer: drive at the speed limit, wait AT the stop line.
  function modelDistance(run, dir, car, t) {
    const pts = car.points, n = pts.length - 1;
    const D = (i) => (dir === 'EB' ? pts[i][1] : run.X - pts[i][1]);
    if (t <= pts[0][0]) return D(0) + run.v * (t - pts[0][0]);
    if (t >= pts[n][0]) return D(n) + run.v * (t - pts[n][0]);
    let i = 0;
    while (pts[i + 1][0] < t) i++;
    const [ta, tb] = [pts[i][0], pts[i + 1][0]];
    return tb > ta ? D(i) + ((t - ta) / (tb - ta)) * (D(i + 1) - D(i)) : D(i);
  }
  /*
   * The model stacks every waiting car on the stop line. To line them up, each
   * car copies the car ahead, a moment later and one car length back (this is
   * Newell's car-following rule). With this delay, each car still crosses the
   * line exactly when the model says.
   */
  function lineUp(run, lay, dir, i, t) {
    const cars = run[dir].cars;
    const gap = CAR_GAP / lay.perFoot;             // ft
    const delay = run.h - gap / run.v;             // s
    let d = modelDistance(run, dir, cars[i], t);
    for (let k = 1; k <= 60 && k <= i; k++) {
      const ahead = modelDistance(run, dir, cars[i - k], t - k * delay);
      if (ahead > run.X + run.lead) break;         // it has left the street, and so have all cars before it
      d = Math.min(d, ahead - k * gap);
    }
    return d;
  }
  // Average over the last moment, so cars slow down and speed up gently.
  function carState(run, lay, dir, i, t) {
    const N = 4, at = [];
    for (let k = 0; k <= N; k++) at.push(lineUp(run, lay, dir, i, t - SMOOTH * (1 - k / N)));
    const now = at[N] - at[N - 1], before = at[1] - at[0], full = (run.v * SMOOTH) / N;
    return { d: at.reduce((a, b) => a + b, 0) / (N + 1), braking: now < 0.05 * full || now < before - 0.05 * full };
  }
  function listCars(run, lay, t) {
    const out = [];
    const slack = (CAR_LEN + STOP + 2) / lay.perFoot + run.v * SMOOTH; // keep drawing until it's past the edge
    for (const dir of ['EB', 'WB']) {
      run[dir].cars.forEach((car, i) => {
        const pts = car.points;
        if (t < pts[0][0] - 1 || t > pts[pts.length - 1][0] + slack / run.v) return;
        out.push({ dir, i, car, ...carState(run, lay, dir, i, t) });
      });
    }
    return out;
  }

  // ---------- Following one car ----------
  // How the followed car is doing: stops and waiting so far, from the model.
  function tripSoFar(run, t) {
    const car = run[follow.dir].cars[follow.index];
    let stops = 0, wait = 0, passed = 0;
    const pts = car.points;
    for (let i = 1; i < pts.length; i++) {
      const [ta, xa] = pts[i - 1], [tb, xb] = pts[i];
      if (xa === xb && t > ta) { wait += Math.min(t, tb) - ta; if (tb - ta > 2) stops++; }
    }
    for (const x of run.x) if (pts.some((p, i) => p[1] === x && t > p[0] && (!pts[i + 1] || pts[i + 1][1] !== x))) passed++;
    return { dir: follow.dir, stops, wait, passed, lights: run.x.length };
  }
  // Ride with the next car that enters (or stay with the same one).
  function updateFollow(run, lay, t) {
    if (!follow) return;
    const cars = run[follow.dir].cars;
    const d = (i) => carState(run, lay, follow.dir, i, t).d; // where it's drawn, so a car far back in a queue isn't picked
    if (follow.index !== null && cars[follow.index]) {
      const now = d(follow.index);
      if (now > -run.lead && now < run.X + run.lead * 0.8) return;
    }
    follow.index = null;
    for (let i = 0; i < cars.length; i++) {
      const now = d(i);
      if (now < -run.lead) break;                           // cars are in order: the rest aren't here yet
      if (now < run.X * 0.25) { follow.index = i; break; }  // the first one near the start
    }
  }
  function setFollow(dir) {
    follow = dir ? { dir, index: null } : null;
    if (dir) {
      // Behind the car and a little to its side
      camera.setHome({ yaw: dir === 'EB' ? -Math.PI / 2 + 0.3 : Math.PI / 2 - 0.3, pitch: 0.36, zoom: 1 });
      camera.reset();
      camera.distance = 420;
      camera.shift[0] = camera.shift[1] = 0;
    } else {
      key = ''; // frame the whole street again
    }
  }

  // Back the camera up until the whole street fits in the picture.
  function frameStreet(lay, aspect) {
    camera.setHome({ yaw: aspect < 1.5 ? 0.75 : 0.28, pitch: aspect < 1.5 ? 0.75 : 0.62, zoom: 1 });
    camera.reset();
    camera.target = [0, 0, 0];
    camera.shift[0] = camera.shift[1] = 0;
    const corners = [];
    for (const x of [-lay.halfX, lay.halfX]) for (const z of [-HALF_Z, HALF_Z]) for (const y of [-14, 50]) corners.push([x, y, z]);
    let near = 200, far = 40000, box = null;
    const measure = (distance) => {
      camera.distance = distance;
      camera.update(aspect);
      const pts = corners.map((c) => camera.toScreen(...c));
      if (pts.some((p) => !p.visible)) return null;
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    };
    for (let i = 0; i < 24; i++) { // halve the search range until we have it
      const mid = (near + far) / 2;
      box = measure(mid);
      if (box && box.x1 - box.x0 < 0.97 && box.y1 - box.y0 < 0.86) far = mid; else near = mid;
    }
    box = measure(far);
    camera.shift[0] = 1 - (box.x0 + box.x1);       // then center it
    camera.shift[1] = box.y0 + box.y1 - 1;
  }

  // ---------- Things that never move ----------
  function randomFrom(seed) { // the same "random" town every time
    let a = Math.floor(seed) >>> 0;
    return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  }
  function buildStreet(lay) {
    const { halfX, lights } = lay;
    const solid = new Mesh(), tall = new Mesh();
    const ROAD = '#454b52', WHITE = '#f4f4f2', YELLOW = '#f2c230';
    solid.box(-halfX, -14, -HALF_Z, halfX, -0.4, HALF_Z, '#8d7a66');
    const paint = (x0, z0, x1, z1, color, y = 0.12) => solid.face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], color, [x0, -9, z0]);
    paint(-halfX, -HALF_Z, halfX, HALF_Z, ROAD, 0);

    // Blocks between the cross streets
    const edges = [-halfX, ...lights.flatMap((x) => [x - LANE, x + LANE]), halfX];
    for (let b = 0; b < edges.length; b += 2) {
      const a = edges[b], z = edges[b + 1];
      if (z <= a) continue;
      const first = b === 0, final = b === edges.length - 2;
      const ga = first ? a : a + WALK, gz = final ? z : z - WALK;
      for (const side of [-1, 1]) {
        const zz = (from) => [side * from, side * HALF_Z].sort((p, q) => p - q);
        const [s0, s1] = zz(LANE), [g0, g1] = zz(LANE + WALK);
        solid.box(a, -0.3, s0, z, CURB, s1, '#cfd2cb');
        if (gz > ga) solid.box(ga, -0.3, g0, gz, GRASS, g1, '#a9c78b');
        if (gz - ga > 60) town(tall, ga, gz, side);
      }
      // Center line and lane-edge markings, stopping short of the crosswalks
      const la = first ? a : a + (STOP - LANE) + 5, lz = final ? z : z - (STOP - LANE) - 5;
      if (lz > la) { paint(la, -3.4, lz, -1.4, YELLOW); paint(la, 1.4, lz, 3.4, YELLOW); }
    }

    const heads = [];
    lights.forEach((x) => {
      // Crosswalks: across the main street, then across the side street
      for (const s of [-1, 1]) {
        for (let k = -LANE + 4; k < LANE - 4; k += 11) {
          paint(x + s * 34, k, x + s * 50, k + 6, WHITE);
          paint(x + k, s * 34, x + k + 6, s * 50, WHITE);
        }
        // Side street: center line, and a stop line on the drivers' side
        for (const o of [-3.4, 1.4]) paint(x + o, s * 60, x + o + 2, s * HALF_Z, YELLOW);
        paint(s < 0 ? x - LANE : x, s * 53, s < 0 ? x : x + LANE, s * 58, WHITE);
      }
      // Signals hang from an arm on the far side, facing the waiting drivers
      const here = {};
      for (const dir of ['EB', 'WB']) {
        const frame = place(x, 0, 0, HEADING[dir]); // in this frame drivers head toward +z, with their right at −x
        tall.m = frame;
        const poleX = -LANE - WALK - 7, z = LANE + WALK + 8, headX = -LANE / 2;
        tall.bar([poleX, 0, z], [poleX, MAST_Y + 3, z], 1.5, 1.1, '#5d666f', 8);
        tall.bar([poleX, MAST_Y, z], [headX + 2, MAST_Y, z], 1.1, 0.7, '#5d666f', 8);
        tall.box(headX - 3.6, MAST_Y - 14, z - 3.4, headX + 3.6, MAST_Y + 5, z - 0.6, COLORS.head);
        tall.box(headX - 4.6, MAST_Y - 15, z - 0.6, headX + 4.6, MAST_Y + 6, z - 0.1, '#2b3036');
        tall.m = null;
        here[dir] = { frame, x: headX, z: z - 3.85 };
      }
      heads.push(here);
    });
    return { solid, tall, heads };
  }

  // Buildings and trees along one side of a block. The south side (nearer the
  // camera) stays low so it doesn't hide the street.
  function town(tall, a, z, side) {
    const random = randomFrom(Math.abs(a * 7 + z * 13) + (side > 0 ? 5 : 77));
    const WALLS = ['#d9b99b', '#e9e4d8', '#c9a58c', '#cfd6db', '#e0cda9'], TRIMS = ['#8a5a44', '#3d6b7d', '#5b6470', '#7a4b3a'];
    const pick = (list) => list[Math.floor(random() * list.length)];
    const plant = (x, zz, size) => {
      tall.m = place(x, GRASS, zz, x, size);
      if (random() < 0.3) pine(tall); else if (random() < 0.5) tree(tall, '#6fa455', '#7fb362'); else tree(tall, '#8fae4e', '#9dbb5a');
      tall.m = null;
    };
    let x = a + 26; // room for the signal pole at the corner
    while (x < z - 40) {
      const w = 50 + random() * 40, roll = random();
      const fits = x + w < z - 16;
      if (fits && (side < 0 ? roll < 0.75 : roll < 0.3)) {
        const d = 44 + random() * 16;
        tall.m = place(x + w / 2, GRASS, side * (HALF_Z - 12 - d / 2));
        if (side > 0 || roll < 0.2) house(tall, w * 0.8, d * 0.8);
        else flatBuilding(tall, w, d, pick([22, 34, 48, 62]), pick(WALLS), pick(TRIMS));
        tall.m = null;
        x += w + 16;
      } else {
        plant(x + 8, side * (75 + random() * 55), 0.9 + random() * 0.5);
        x += 34 + random() * 26;
      }
    }
  }

  // ---------- Draw one complete frame ----------
  /*
   * options: canvas (WebGL canvas), ctx + w + h (the label canvas in CSS pixels),
   * t (time), showWaves. Returns how the followed car is doing, or null.
   */
  function render(run, { canvas, ctx, w, h, t, showWaves }) {
    if (!engine || engine.lost()) return null;
    const lay = layout(run);
    const newKey = [lay.halfX, ...lay.lights].map((v) => v.toFixed(1)).join();
    if (!scene || scene.key !== newKey) {
      if (scene) { engine.free(scene.solid); engine.free(scene.tall); }
      const s = buildStreet(lay);
      scene = { key: newKey, heads: s.heads, solid: engine.upload(s.solid), tall: engine.upload(s.tall) };
    }
    const frameKey = `${newKey}|${w}x${h}`;
    if (!follow && key !== frameKey) { frameStreet(lay, w / h); key = frameKey; }

    const { meshes } = engine;
    const items = [], flats = [];

    // Green waves: strips of road that move at the speed limit. A car inside
    // one reaches every light on green.
    if (showWaves) {
      for (const dir of ['EB', 'WB']) {
        const b = Corridor.bandwidth(run.params, dir);
        if (b.width <= 0) continue;
        const C = run.params.cycle, from = -run.lead, to = run.X + run.lead + STOP / lay.perFoot;
        const age = t - SMOOTH / 2 - b.start;          // the drawn cars run half of SMOOTH behind the model
        for (let k = Math.floor((age - to / run.v) / C) - 1; k <= Math.ceil((age - from / run.v) / C); k++) {
          const d0 = Math.max(from, run.v * (age - k * C - b.width)), d1 = Math.min(to, run.v * (age - k * C));
          if (d1 <= d0) continue;
          const xs = [toX(run, lay, dir, d0), toX(run, lay, dir, d1)].sort((p, q) => p - q);
          flats.push({ mesh: meshes.flat, model: place(xs[0], 0.35, dir === 'EB' ? 4 : -LANE + 1, 0, xs[1] - xs[0], 1, LANE - 5), paint: CAR_COLORS[dir][0], glow: 1, alpha: 0.42 });
        }
      }
    }

    // Lights and their stop lines
    lay.lights.forEach((x, j) => {
      const green = Corridor.isGreen(run.params, j, t);
      const on = green ? 'green' : 'red';
      for (const dir of ['EB', 'WB']) {
        const head = scene.heads[j][dir];
        for (const [color, y] of [['red', 1.5], ['yellow', -4.5], ['green', -10.5]]) {
          items.push({ mesh: meshes.lamp, model: multiply(head.frame, place(head.x, MAST_Y + y, head.z)), paint: color === on ? COLORS[color] : '#3a4047', glow: color === on ? 1 : 0 });
        }
        flats.push({ mesh: meshes.flat, model: multiply(head.frame, place(-LANE, 0.5, -STOP + 1, 0, LANE - 4, 1, 5)), paint: COLORS[on], glow: 1 });
      }
    });

    // Cars
    updateFollow(run, lay, t);
    let rider = null;
    for (const c of listCars(run, lay, t)) {
      const x = toX(run, lay, c.dir, c.d), z = c.dir === 'EB' ? LANE / 2 + 1 : -LANE / 2 - 1;
      const model = place(x, 0, z, HEADING[c.dir]);
      const id = c.i * 7 + 3;
      items.push({ mesh: id % 4 === 1 ? meshes.suv : meshes.sedan, model, paint: CAR_COLORS[c.dir][c.i % 3], shadow: true });
      items.push({ mesh: meshes.tail, model, paint: c.braking ? '#ff2d2d' : '#8f1d1d', glow: c.braking ? 1 : 0 });
      if (follow && c.dir === follow.dir && c.i === follow.index) {
        rider = { x, z };
        items.push({ mesh: meshes.marker, model: multiply(model, place(0, 17, -CAR_LEN / 2)), paint: '#facc15', glow: 1 });
      }
    }
    if (rider) camera.target = [rider.x + (follow.dir === 'EB' ? 55 : -55), 8, rider.z]; // look a little ahead

    engine.render({ half: [lay.halfX, HALF_Z], camera: camera.update(canvas.width / canvas.height), solid: scene.solid, tall: scene.tall, flats, items });
    drawLabels(ctx, w, h, run, lay, t);
    return rider ? tripSoFar(run, t) : null;
  }

  // A numbered tag over each light, with a dot in the light's color
  function drawLabels(ctx, w, h, run, lay, t) {
    ctx.clearRect(0, 0, w, h);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '700 12px system-ui, sans-serif';
    lay.lights.forEach((x, j) => {
      const p = camera.toScreen(x, 62, 0);
      if (!p.visible) return;
      const px = p.x * w, py = p.y * h;
      ctx.fillStyle = 'rgba(15,23,42,0.88)';
      ctx.beginPath();
      ctx.arc(px - 7, py, 11, Math.PI / 2, Math.PI * 1.5);
      ctx.arc(px + 7, py, 11, -Math.PI / 2, Math.PI / 2);
      ctx.fill();
      ctx.fillStyle = Corridor.isGreen(run.params, j, t) ? COLORS.green : COLORS.red;
      ctx.beginPath(); ctx.arc(px - 7, py, 5, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${j + 1}`, px + 3, py + 0.5);
    });
    ctx.textBaseline = 'alphabetic';
  }

  // Slide the camera along the street: +1 = toward the right of the picture
  function slide(step) {
    if (follow || !scene) return;
    const reach = Number(scene.key.split(',')[0]);
    const x = camera.target[0] + (step * Math.sign(Math.cos(camera.yaw)) * 0.2 * camera.distance) / camera.zoom;
    camera.target[0] = Math.min(reach, Math.max(-reach, x));
  }
  function resetView() {
    camera.reset();
    if (!follow) camera.target = [0, 0, 0];
  }

  return { init, render, camera, setFollow, slide, resetView, layout, carState, toX };
})();
