/*
 * draw3d.js — draws the same intersection as draw.js, but in 3D.
 *
 * This file only DRAWS. Where each car is, what color each light shows and
 * who is crossing all come from the same model and the same draw.js code as
 * the flat view. The 3D tools themselves are in scene3d.js.
 *
 * COORDINATES: same world units as draw.js, but with (0, 0, 0) at the center
 * of the intersection. x = east, z = south, y = up.
 */
const Draw3D = (function () {
  const HALF = Draw.SIZE / 2;
  const { LANE, SIDEWALK, COLORS, ANGLE } = Draw.parts;
  const { Mesh, place, multiply, swing, tree, pine, house, flatBuilding, CURB, GRASS, MAST_Y } = Scene3D;

  let engine = null, scene = null, sceneKey = '';
  const camera = Scene3D.makeCamera({ yaw: 0.42, pitch: 0.8, distance: 1400, shift: [0.03, 0.07] });

  // Returns true if this browser can draw in 3D.
  function init(canvas) {
    engine = Scene3D.createEngine(canvas);
    sceneKey = '';
    scene = null;
    return !!engine;
  }

  /*
   * Everything that stays put for a given set of lane counts: the ground slab,
   * the four corners, buildings, signal poles. Rebuilt when a lane is added
   * or removed. `solid` is drawn as is; `tall` also casts a shadow.
   */
  const TREES = [(m) => tree(m, '#1f6f66', '#2b8a7c'), pine, (m) => tree(m, '#246079', '#317890')];
  function buildStatic(geo) {
    const solid = new Mesh(), tall = new Mesh();
    // The edge of the slice of town: dark, with a line of light around it
    for (const [y0, y1, color] of [[-16, -5.5, '#0b1a24'], [-5.5, -2.5, '*#4fdfee'], [-2.5, -0.4, '#0b1a24']]) {
      solid.box(-HALF, y0, -HALF, HALF, y1, HALF, color);
    }

    // Corners: x and z run from the road edge (a) out to the edge of the scene (b)
    const n = geo.n;
    const corners = [
      { sx: -1, sz: -1, a: n.N * LANE, b: n.E * LANE, kind: 'offices' },
      { sx: 1, sz: -1, a: n.S * LANE, b: n.E * LANE, kind: 'house' },
      { sx: -1, sz: 1, a: n.N * LANE, b: n.W * LANE, kind: 'shop' },
      { sx: 1, sz: 1, a: n.S * LANE, b: n.W * LANE, kind: 'park' },
    ];
    for (const c of corners) {
      const slab = (inset, h, color) => {
        const xs = [c.sx * (c.a + inset), c.sx * HALF].sort((p, q) => p - q);
        const zs = [c.sz * (c.b + inset), c.sz * HALF].sort((p, q) => p - q);
        solid.box(xs[0], -0.3, zs[0], xs[1], h, zs[1], color);
      };
      slab(0, CURB, '#3a5563');
      slab(SIDEWALK, GRASS, '#12313a');

      // Buildings stand near the outer corner, clear of the signals
      const wx = HALF - c.a - SIDEWALK, wz = HALF - c.b - SIDEWALK;
      const w = Math.min(100, wx * 0.46), d = Math.min(90, wz * 0.42);
      const at = (fx, fz) => [c.sx * (HALF - fx), c.sz * (HALF - fz)];
      const [bx, bz] = at(18 + w / 2, 18 + d / 2);
      tall.m = place(bx, GRASS, bz);
      if (c.kind === 'offices') flatBuilding(tall, w, d, 84, '#1d3444', '*#4fdfee');
      if (c.kind === 'house') house(tall, w * 0.85, d * 0.85);
      if (c.kind === 'shop') {
        flatBuilding(tall, w, d, 30, '#243d4d', '*#8f9dff');
        tall.box(-w / 2, 13, -d / 2 - 7, w / 2, 14.2, -d / 2, '*#8f9dff'); // lit awning facing the street
      }
      tall.m = null;

      const spots = c.kind === 'park'
        ? [[30, 34, 1.1, 0], [78, 26, 0.95, 1], [34, 86, 1, 2], [88, 78, 1.15, 0], [140, 34, 0.9, 2], [30, 142, 0.95, 1]]
        : [[w + 38, 26, 0.9, 1], [28, d + 42, 1, 0], [w + 44, d + 26, 0.8, 2]];
      for (const [fx, fz, size, type] of spots) {
        if (fx > wx - 40 || fz > wz - 40) continue; // keep the street corner open
        const [x, z] = at(fx, fz);
        tall.m = place(x, GRASS, z, x, 1.3 * size); // x as the angle: each tree is turned differently
        TREES[type](tall);
        tall.m = null;
      }
    }

    // Signal poles. As in most of the US, the signals hang from an arm on the
    // FAR side of the intersection, facing the drivers who are waiting.
    const heads = {}, pedHeads = {};
    for (const [A, leg] of Object.entries(geo.legs)) {
      const frame = place(0, 0, 0, ANGLE[A]);
      tall.m = frame;
      const poleX = leg.boxLeft - HALF - SIDEWALK - 7;
      const z = leg.boxBottom - HALF + SIDEWALK + 8;
      tall.bar([poleX, 0, z], [poleX, MAST_Y + 3, z], 1.5, 1.1, '#8ba0ad', 8);
      tall.bar([poleX, MAST_Y, z], [-LANE * 0.35, MAST_Y, z], 1.1, 0.7, '#8ba0ad', 8);

      // One head per lane; the lane nearest the center may be an arrow head.
      heads[A] = [];
      for (let i = 0; i < leg.nIn; i++) {
        const x = leg.laneX(i) - HALF;
        tall.box(x - 3.6, MAST_Y - 14, z - 3.4, x + 3.6, MAST_Y + 5, z - 0.6, COLORS.headBody);
        tall.box(x - 4.6, MAST_Y - 15, z - 0.6, x + 4.6, MAST_Y + 6, z - 0.1, '#2b3036'); // backplate
        heads[A].push({ x, z: z - 3.5, left: i === 0 && leg.nIn > 1 });
      }

      // A pedestrian signal at each end of this leg's crosswalk
      pedHeads[A] = [];
      const pz = leg.crosswalkTop - HALF - 5;
      for (const [x, face] of [[leg.boxLeft - HALF - SIDEWALK - 3, 1], [leg.boxRight - HALF + SIDEWALK + 3, -1]]) {
        tall.bar([x, 0, pz], [x, 15, pz], 0.7, 0.7, '#8ba0ad', 6);
        tall.box(x - 1.2, 11, pz - 3, x + 1.2, 17, pz + 3, COLORS.headBody);
        pedHeads[A].push({ x: x + face * 1.35, z: pz });
      }
      tall.m = null;
    }
    return { solid, tall, heads, pedHeads };
  }

  // The road, its markings and arrows: painted once by the flat view's code
  // and then laid on the ground like a rug.
  function paintRoad(geo, sim) {
    const rug = document.createElement('canvas');
    rug.width = rug.height = Math.min(2048, engine.maxTexture);
    const c = rug.getContext('2d');
    c.scale(rug.width / Draw.SIZE, rug.width / Draw.SIZE);
    Draw.parts.paintRoads(c, geo, sim);
    engine.setRoad(rug);
  }

  // ---------- Things that move: a list of { mesh, model, paint, glow } ----------
  function listCars(sim, geo) {
    const out = [];
    const blinkOn = Math.floor(sim.time * 2.5) % 2 === 0;
    Draw.parts.eachCar(sim, geo, (car) => {
      const model = place(car.x - HALF, 0, car.y - HALF, car.angle);
      out.push({ mesh: car.id % 4 === 1 ? engine.meshes.suv : engine.meshes.sedan, model, paint: car.color, shadow: true });

      // Brake lights: on while stopped or slowing down
      const vis = car.vis;
      if (vis.speed < 1) vis.braking = true;
      else if (vis.lastSpeed !== undefined && Math.abs(vis.speed - vis.lastSpeed) > 0.01) vis.braking = vis.speed < vis.lastSpeed;
      vis.lastSpeed = vis.speed;
      out.push({ mesh: engine.meshes.tail, model, paint: vis.braking ? '#ff2d2d' : '#8f1d1d', glow: vis.braking ? 1 : 0 });
      if (car.move !== 'T' && blinkOn) {
        const side = car.move === 'L' ? 1 : -1;
        out.push({ mesh: engine.meshes.blinker, model: place(car.x - HALF, 0, car.y - HALF, car.angle, side, 1, 1), paint: '#ffb020', glow: 1 });
      }
    });
    return out;
  }

  function listPeople(sim, geo) {
    const out = [];
    Draw.parts.eachPerson(sim, geo, (p) => {
      const y = p.walking ? 0.2 : GRASS;
      const model = place(p.x - HALF, y, p.y - HALF, p.angle);
      out.push({ mesh: engine.meshes.body, model, paint: p.color, shadow: true });
      const stride = p.walking ? 0.55 * Math.sin(sim.time * 9 + p.id) : 0;
      for (const side of [-1, 1]) {
        const hip = place(0, 4.5, 0);
        hip[12] = side * 0.8;
        out.push({ mesh: engine.meshes.leg, model: multiply(model, multiply(hip, swing(side * stride))), shadow: true });
      }
    });
    return out;
  }

  // Lamps, arrows, walk signs and the colored stop bars
  // The sensors in the pavement: a thin frame, filled in while a car is on it
  function listSensors(sim, geo) {
    const out = [];
    for (const ap of sim.approaches) {
      const A = ap.approach.id;
      const frame = place(0, 0, 0, ANGLE[A]);
      const put = (x, z, w, d, paint, alpha) => out.push({
        mesh: engine.meshes.flat, model: multiply(frame, place(x - HALF, 0.3, z - HALF, 0, w, 1, d)), paint, glow: 1, alpha });
      for (const q of Draw.parts.sensors(ap, geo.legs[A])) {
        const paint = q.on ? Draw.parts.SENSOR_ON : '#cbd5e1', alpha = q.on ? 1 : 0.45, e = q.on ? 2.4 : 1.2;
        put(q.x, q.y, q.w, e, paint, alpha);
        put(q.x, q.y + q.h - e, q.w, e, paint, alpha);
        put(q.x, q.y, e, q.h, paint, alpha);
        put(q.x + q.w - e, q.y, e, q.h, paint, alpha);
        if (q.on) put(q.x, q.y, q.w, q.h, paint, 0.4);
      }
    }
    return out;
  }

  // After dark every car has its headlights on, with a pool of light in front
  function listHeadlights(cars) {
    const lamps = [], pools = [];
    for (const it of cars) {
      if (it.mesh !== engine.meshes.sedan && it.mesh !== engine.meshes.suv) continue;
      lamps.push({ mesh: engine.meshes.headlamp, model: it.model, paint: '#fff6d6', glow: 1 });
      pools.push({ mesh: engine.meshes.flat, model: multiply(it.model, place(-8, 0.35, 1, 0, 16, 1, 36)), paint: '#ffe9a8', glow: 1, alpha: 0.2 });
    }
    return { lamps, pools };
  }

  function listSignals(view, geo, blinkOn) {
    const out = [];
    const ROWS = [['red', 1.5], ['yellow', -4.5], ['green', -10.5]]; // height from the arm
    for (const [A, leg] of Object.entries(geo.legs)) {
      const ind = view.indications[A];
      const frame = place(0, 0, 0, ANGLE[A]);
      const put = (mesh, x, y, z, paint, glow, sx = 1, sz = 1) => out.push({ mesh, model: multiply(frame, place(x, y, z, 0, sx, 1, sz)), paint, glow });
      const arrowLit = ind.arrow === 'flash' ? (blinkOn ? 'yellow' : null) : ind.arrow;

      for (const head of scene.heads[A]) {
        const isArrow = head.left && ind.arrow;
        for (const [color, dy] of ROWS) {
          const lit = color === (isArrow ? arrowLit : ind.ball);
          put(isArrow ? engine.meshes.arrow : engine.meshes.lamp, head.x, MAST_Y + dy, head.z - 0.35, lit ? COLORS[color] : '#3a4047', lit ? 1 : 0);
        }
      }
      // Stop bars take the signal's color, so it can be read from any side
      const x0 = leg.boxLeft - HALF, z0 = leg.stopY - HALF;
      put(engine.meshes.flat, x0, 0.25, z0, COLORS[ind.ball], 1, leg.nIn * LANE, 5);
      if (ind.arrow && leg.nIn > 1) put(engine.meshes.flat, -LANE, 0.4, z0, arrowLit ? COLORS[arrowLit] : COLORS.lampOff, 1, LANE, 5);

      const walk = view.peds && view.peds[A];
      if (walk) {
        const lit = walk === 'walk' ? '#ffffff' : walk === 'dw' || blinkOn ? '#fb8b24' : null;
        for (const h of scene.pedHeads[A]) put(engine.meshes.panel, h.x, 14, h.z, lit || '#3a4047', lit ? 1 : 0);
      }
    }
    return out;
  }

  // ---------- Draw one complete frame ----------
  function render(labels, scale, view, sim) {
    if (!engine || engine.lost()) return;
    const geo = Draw.parts.geometry(sim);
    if (sceneKey !== geo.key) {
      if (scene) { engine.free(scene.solid); engine.free(scene.tall); }
      const s = buildStatic(geo);
      scene = { ...s, solid: engine.upload(s.solid), tall: engine.upload(s.tall) };
      paintRoad(geo, sim);
      sceneKey = geo.key;
    }
    const blinkOn = Math.floor(sim.time * 2) % 2 === 0;
    const signals = listSignals(view, geo, blinkOn);
    const cars = listCars(sim, geo);
    const night = view.night || 0;
    const lights = night > 0.4 ? listHeadlights(cars) : { lamps: [], pools: [] };
    const isFlat = (it) => it.mesh === engine.meshes.flat;
    engine.render({
      half: [HALF, HALF], camera: camera.update(1), road: true, solid: scene.solid, tall: scene.tall,
      night,
      flats: [...lights.pools, ...(view.actuated ? listSensors(sim, geo) : []), ...signals.filter(isFlat)],
      items: [...cars, ...lights.lamps, ...listPeople(sim, geo), ...signals.filter((it) => !isFlat(it))],
    });

    // Labels, on the see-through canvas on top
    labels.setTransform(scale, 0, 0, scale, 0, 0);
    labels.clearRect(0, 0, Draw.SIZE, Draw.SIZE);
    Draw.parts.drawLabels(labels, view, sim, geo, (x, y, height) => {
      const p = camera.toScreen(x - HALF, height, y - HALF);
      return { x: p.x * Draw.SIZE, y: p.y * Draw.SIZE };
    });
  }

  return { init, render, camera };
})();
