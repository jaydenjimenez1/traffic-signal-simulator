/*
 * draw3d.js — draws the same intersection as draw.js, but in 3D.
 *
 * It uses WebGL, the 3D drawing tool built into every modern browser, so
 * there is no library to load. This file only DRAWS. Where each car is, what
 * color each light shows and who is crossing all come from the same model
 * and the same draw.js code as the flat view.
 *
 * HOW 3D DRAWING WORKS, IN SHORT
 *  - Everything is made of triangles. A "mesh" is a list of triangles; we
 *    build one for a car, a person, a tree ... once, and reuse it.
 *  - A "matrix" (16 numbers) says where to put a mesh and which way it faces.
 *    Another matrix is the camera: it turns 3D points into screen points.
 *  - Two tiny programs called "shaders" run on the graphics chip: the vertex
 *    shader moves each corner, the fragment shader colors each pixel.
 *
 * COORDINATES: same world units as draw.js, but with (0, 0, 0) at the center
 * of the intersection. x = east, z = south, y = up.
 */
const Draw3D = (function () {
  const HALF = Draw.SIZE / 2;
  const { LANE, SIDEWALK, CAR_LEN, CROSSWALK_W, COLORS, ANGLE } = Draw.parts;

  const CURB = 0.8;          // sidewalk height
  const GRASS = 1.0;         // grass height
  const SHADOW_Y = 1.15;     // shadows are painted just above the ground
  const MAST_Y = 38;         // height of the arm that holds the signals

  // Direction TOWARD the sun (length 1). Shadows fall the opposite way.
  const SUN = normalize([-0.42, 0.78, 0.46]);

  // ---------- Small vector and matrix helpers ----------
  function normalize(v) {
    const d = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / d, v[1] / d, v[2] / d];
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  // Matrices are 16 numbers, column by column (what WebGL expects).
  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }
  // Put a mesh at (x, y, z), turned by `angle` (same direction as the flat view), and sized.
  function place(x, y, z, angle = 0, sx = 1, sy = sx, sz = sx) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return new Float32Array([c * sx, 0, s * sx, 0, 0, sy, 0, 0, -s * sz, 0, c * sz, 0, x, y, z, 1]);
  }
  // Swing forward and back around the mesh's own top (for legs).
  function swing(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  }
  function perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  }
  function lookAt(eye, target) {
    const back = normalize(sub(eye, target));
    const right = normalize(cross([0, 1, 0], back));
    const up = cross(back, right);
    return new Float32Array([
      right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1]);
  }
  // Squashes any mesh flat onto the ground, along the sun's direction: its shadow.
  const SHADOW = (() => {
    const kx = -SUN[0] / SUN[1], kz = -SUN[2] / SUN[1];
    return new Float32Array([1, 0, 0, 0, kx, 0, kz, 0, 0, 0, 1, 0, -kx * SHADOW_Y, SHADOW_Y, -kz * SHADOW_Y, 1]);
  })();

  // '#rrggbb' → [r, g, b] from 0 to 1
  const colorCache = {};
  function rgb(hex) {
    if (!colorCache[hex]) colorCache[hex] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return colorCache[hex];
  }

  // ---------- Building meshes out of triangles ----------
  // 'paint' is a special color: it's filled in when the mesh is drawn, so one
  // car mesh can be blue, orange, white ...
  class Mesh {
    constructor() { this.data = []; this.m = null; }
    // One corner: position, facing direction (normal), color, paint flag
    corner(p, n, color) {
      const paint = color === 'paint';
      const c = paint ? [1, 1, 1] : rgb(color);
      if (this.m) {
        const m = this.m;
        p = [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
        n = [0, 1, 2].map((r) => m[r] * n[0] + m[4 + r] * n[1] + m[8 + r] * n[2]);
      }
      this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], paint ? 1 : 0);
    }
    // A flat shape with 3 or more corners. `inside` is any point behind it,
    // used to make sure the shape faces outward.
    face(points, color, inside) {
      let n = normalize(cross(sub(points[1], points[0]), sub(points[2], points[0])));
      if (inside && dot(n, sub(points[0], inside)) < 0) n = n.map((v) => -v);
      for (let i = 1; i < points.length - 1; i++) {
        for (const p of [points[0], points[i], points[i + 1]]) this.corner(p, n, color);
      }
      return this;
    }
    // A box from (x0,y0,z0) to (x1,y1,z1). `top` pulls the top edges in:
    // [left/right, back, front], which makes slanted sides (a windshield).
    box(x0, y0, z0, x1, y1, z1, color, top = [0, 0, 0]) {
      const b = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]];
      const t = [[x0 + top[0], y1, z0 + top[1]], [x1 - top[0], y1, z0 + top[1]], [x1 - top[0], y1, z1 - top[2]], [x0 + top[0], y1, z1 - top[2]]];
      const mid = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
      this.face(b, color, mid).face(t, color, mid);
      for (let i = 0; i < 4; i++) this.face([b[i], b[(i + 1) % 4], t[(i + 1) % 4], t[i]], color, mid);
      return this;
    }
    // A round bar between two points, optionally narrower at the end (a cone).
    bar(a, b, r0, r1, color, sides = 10) {
      const axis = normalize(sub(b, a));
      const u = normalize(cross(axis, Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const v = cross(axis, u);
      const ring = (c, r) => Array.from({ length: sides }, (_, i) => {
        const t = (i / sides) * 2 * Math.PI;
        return [0, 1, 2].map((k) => c[k] + r * (Math.cos(t) * u[k] + Math.sin(t) * v[k]));
      });
      const A = ring(a, r0), B = ring(b, r1);
      const mid = [0, 1, 2].map((k) => (a[k] + b[k]) / 2);
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        this.face([A[i], A[j], B[j], B[i]], color, mid);
      }
      this.face(A, color, mid).face(B, color, mid);
      return this;
    }
    // A ball; few sides gives a chunky, low-detail look (good for trees).
    ball(c, r, color, sides = 8, squash = 1) {
      const rows = Math.max(3, Math.round(sides / 2));
      const pt = (i, j) => {
        const a = (i / rows) * Math.PI, b = ((j + (i % 2) / 2) / sides) * 2 * Math.PI;
        return [c[0] + r * Math.sin(a) * Math.cos(b), c[1] + r * squash * Math.cos(a), c[2] + r * Math.sin(a) * Math.sin(b)];
      };
      for (let i = 0; i < rows; i++) {
        for (let j = 0; j < sides; j++) {
          const shift = i % 2; // odd rows are turned half a step
          if (i < rows - 1) this.face([pt(i, j), pt(i + 1, j + shift), pt(i + 1, j + shift - 1)], color, c);
          if (i > 0) this.face([pt(i, j), pt(i, j + 1), pt(i + 1, j + shift)], color, c);
        }
      }
      return this;
    }
  }

  // ---------- The things in the scene ----------
  // Cars point toward +z with the front bumper at z = 0, like in draw.js.
  function wheels(mesh) {
    for (const x of [-7.6, 5.6]) {
      for (const z of [-5, -19]) {
        mesh.bar([x, 2.7, z], [x + 2, 2.7, z], 2.7, 2.7, '#15181c', 12);
        const out = x < 0 ? x - 0.1 : x + 2.1;
        mesh.bar([out, 2.7, z], [out + (x < 0 ? 0.1 : -0.1), 2.7, z], 1.4, 1.4, '#b6bcc4', 8);
      }
    }
  }
  function lightsAndPlate(mesh, y) {
    for (const x of [-6.6, 3.6]) mesh.box(x, y, -0.6, x + 3, y + 1.4, 0.15, '#fff7d6');
    mesh.box(-2, y - 1, -CAR_LEN - 0.15, 2, y + 0.4, -CAR_LEN + 0.5, '#e8ebef');
  }
  function sedan() {
    const m = new Mesh();
    m.box(-7.4, 1.8, -CAR_LEN, 7.4, 4.2, 0, 'paint');                       // lower body
    m.box(-7.4, 4.2, -CAR_LEN, 7.4, 6.4, 0, 'paint', [0.7, 0.6, 1.2]);      // hood, trunk
    m.box(-6.3, 6.4, -20.5, 6.3, 10, -6, '#1c2733', [1.1, 3, 4]);           // windows
    m.box(-5.3, 10, -17.6, 5.3, 10.6, -9.8, 'paint', [0.4, 0.4, 0.4]);      // roof
    wheels(m);
    lightsAndPlate(m, 4);
    return m;
  }
  function suv() {
    const m = new Mesh();
    m.box(-7.6, 2.2, -CAR_LEN, 7.6, 5, 0, 'paint');
    m.box(-7.6, 5, -CAR_LEN, 7.6, 7.4, 0, 'paint', [0.6, 0.2, 0.9]);
    m.box(-6.8, 7.4, -23.4, 6.8, 11.6, -6.4, '#1c2733', [0.9, 1.2, 3.2]);
    m.box(-6, 11.6, -22.2, 6, 12.3, -9.4, 'paint', [0.4, 0.4, 0.4]);
    wheels(m);
    lightsAndPlate(m, 4.8);
    return m;
  }
  function tree(leaf, leaf2) {
    return new Mesh()
      .bar([0, 0, 0], [0, 13, 0], 1.7, 1.2, '#7a5a3c', 6)
      .ball([0, 20, 0], 10, leaf, 8, 0.95)
      .ball([4, 26, 2], 7, leaf2, 7)
      .ball([-5, 24, -3], 6.5, leaf2, 7);
  }
  function pine() {
    return new Mesh()
      .bar([0, 0, 0], [0, 7, 0], 1.6, 1.4, '#6b4e34', 6)
      .bar([0, 6, 0], [0, 18, 0], 9, 3, '#3f7f55', 7)
      .bar([0, 15, 0], [0, 26, 0], 7, 2, '#478b5e', 7)
      .bar([0, 23, 0], [0, 34, 0], 5, 0.1, '#519868', 7);
  }

  // Signal arrow pointing left as the driver sees it (the driver's left is +x)
  function arrowMesh() {
    const m = new Mesh();
    const z = 0;
    m.face([[2.4, 0, z], [0.2, 2.3, z], [0.2, -2.3, z]], '#ffffff', [0, 0, 1]);
    m.face([[0.3, 0.9, z], [-2.3, 0.9, z], [-2.3, -0.9, z], [0.3, -0.9, z]], '#ffffff', [0, 0, 1]);
    return m;
  }

  function house(m, w, d) {
    const h = 26;
    m.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, '#f0dfc4');
    const y = h, top = h + w * 0.32, o = 4;
    const L = [-w / 2 - o, y, 0], R = [w / 2 + o, y, 0];
    for (const s of [L, R]) {   // gable roof
      m.face([[s[0], y, -d / 2 - o], [s[0], y, d / 2 + o], [0, top, d / 2 + o], [0, top, -d / 2 - o]], '#b4553f', [0, 0, 0]);
    }
    for (const z of [-d / 2, d / 2]) m.face([[-w / 2, y, z], [w / 2, y, z], [0, top - 1.5, z]], '#f0dfc4', [0, y, 0]);
    windows(m, w, d, [9], '#5b7a94', 4);
  }
  function flatBuilding(m, w, d, h, wall, trim) {
    m.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, wall);
    m.box(-w / 2 - 1.5, h, -d / 2 - 1.5, w / 2 + 1.5, h + 3, d / 2 + 1.5, trim);
    m.box(-w / 6, h + 3, -d / 5, w / 8, h + 9, d / 8, '#c3c8ce');
    const floors = [];
    for (let y = 7; y < h - 8; y += 14) floors.push(y);
    windows(m, w, d, floors, '#6e93b3', 5);
  }
  // Rows of windows on all four walls
  function windows(m, w, d, floors, color, width) {
    const row = (len) => {
      const n = Math.max(2, Math.floor(len / 15));
      return Array.from({ length: n }, (_, i) => ((i + 0.5) / n - 0.5) * len);
    };
    for (const y of floors) {
      for (const x of row(w)) m.box(x - width / 2, y, -d / 2 - 0.4, x + width / 2, y + 7.5, d / 2 + 0.4, color);
      for (const z of row(d)) m.box(-w / 2 - 0.4, y, z - width / 2, w / 2 + 0.4, y + 7.5, z + width / 2, color);
    }
  }

  /*
   * Everything that stays put for a given set of lane counts: the ground slab,
   * the four corners, buildings, signal poles. Rebuilt when a lane is added
   * or removed. `solid` is drawn as is; `tall` also casts a shadow.
   */
  function buildStatic(geo) {
    const solid = new Mesh(), tall = new Mesh();
    // The edge of the "slice of town" the scene sits on
    solid.box(-HALF, -16, -HALF, HALF, -0.4, HALF, '#8d7a66', [0, 0, 0]);

    // Corners: x and z run from the road edge (a) out to the edge of the scene (b)
    const n = geo.n;
    const corners = [
      { sx: -1, sz: -1, a: n.N * LANE, b: n.E * LANE, kind: 'offices' },
      { sx: 1, sz: -1, a: n.S * LANE, b: n.E * LANE, kind: 'house' },
      { sx: -1, sz: 1, a: n.N * LANE, b: n.W * LANE, kind: 'shop' },
      { sx: 1, sz: 1, a: n.S * LANE, b: n.W * LANE, kind: 'park' },
    ];
    const trees = [];
    for (const c of corners) {
      const slab = (inset, h, color) => {
        const xs = [c.sx * (c.a + inset), c.sx * HALF].sort((p, q) => p - q);
        const zs = [c.sz * (c.b + inset), c.sz * HALF].sort((p, q) => p - q);
        solid.box(xs[0], -0.3, zs[0], xs[1], h, zs[1], color);
      };
      slab(0, CURB, '#cfd2cb');
      slab(SIDEWALK, GRASS, '#a9c78b');

      // Buildings stand near the outer corner, clear of the signals
      const wx = HALF - c.a - SIDEWALK, wz = HALF - c.b - SIDEWALK;
      const w = Math.min(100, wx * 0.46), d = Math.min(90, wz * 0.42);
      const at = (fx, fz) => [c.sx * (HALF - fx), c.sz * (HALF - fz)];
      const [bx, bz] = at(18 + w / 2, 18 + d / 2);
      tall.m = place(bx, GRASS, bz);
      if (c.kind === 'offices') flatBuilding(tall, w, d, 62, '#d9b99b', '#8a5a44');
      if (c.kind === 'house') house(tall, w * 0.85, d * 0.85);
      if (c.kind === 'shop') {
        flatBuilding(tall, w, d, 24, '#e9e4d8', '#3d6b7d');
        tall.box(-w / 2, 13, -d / 2 - 7, w / 2, 14.2, -d / 2, '#e2725b'); // awning facing the street
      }
      tall.m = null;

      const spots = c.kind === 'park'
        ? [[30, 34, 1.1, 0], [78, 26, 0.95, 1], [34, 86, 1, 2], [88, 78, 1.15, 0], [140, 34, 0.9, 2], [30, 142, 0.95, 1]]
        : [[w + 38, 26, 0.9, 1], [28, d + 42, 1, 0], [w + 44, d + 26, 0.8, 2]];
      for (const [fx, fz, size, type] of spots) {
        if (fx > wx - 40 || fz > wz - 40) continue; // keep the street corner open
        const [x, z] = at(fx, fz);
        trees.push({ x, z, size, type });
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
      tall.bar([poleX, 0, z], [poleX, MAST_Y + 3, z], 1.5, 1.1, '#5d666f', 8);
      tall.bar([poleX, MAST_Y, z], [-LANE * 0.35, MAST_Y, z], 1.1, 0.7, '#5d666f', 8);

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
        tall.bar([x, 0, pz], [x, 15, pz], 0.7, 0.7, '#5d666f', 6);
        tall.box(x - 1.2, 11, pz - 3, x + 1.2, 17, pz + 3, COLORS.headBody);
        pedHeads[A].push({ x: x + face * 1.35, z: pz });
      }
      tall.m = null;
    }
    return { solid, tall, trees, heads, pedHeads };
  }

  // ---------- Shaders (these run on the graphics chip) ----------
  const VERTEX = `
    attribute vec3 aPos; attribute vec3 aNormal; attribute vec4 aColor;
    uniform mat4 uModel, uCamera;
    varying vec3 vNormal, vWorld; varying vec4 vColor;
    void main() {
      vec4 world = uModel * vec4(aPos, 1.0);
      vWorld = world.xyz;
      vNormal = mat3(uModel) * aNormal;
      vColor = aColor;
      gl_Position = uCamera * world;
    }`;
  const FRAGMENT = `
    precision highp float;
    varying vec3 vNormal, vWorld; varying vec4 vColor;
    uniform vec3 uPaint, uSun;
    uniform float uGlow;    // 1 = a lit lamp: full color, no shading
    uniform float uShadow;  // 1 = we are painting a shadow
    uniform float uGround;  // 1 = use the painted road picture
    uniform sampler2D uRoad;
    void main() {
      // Nothing shows past the edge of the scene, so cars slide in and out neatly.
      if (abs(vWorld.x) > ${HALF}.05 || abs(vWorld.z) > ${HALF}.05) discard;
      if (uShadow > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.26); return; }
      vec3 base = mix(vColor.rgb, uPaint, vColor.a);
      if (uGround > 0.5) base = texture2D(uRoad, vWorld.xz / ${2 * HALF}.0 + 0.5).rgb;
      vec3 n = normalize(vNormal);
      float sun = max(dot(n, uSun), 0.0);
      float sky = 0.5 + 0.5 * n.y;
      vec3 lit = base * (vec3(0.40, 0.43, 0.50) + 0.20 * sky + vec3(0.58, 0.55, 0.48) * sun);
      gl_FragColor = vec4(mix(lit, base, uGlow), 1.0);
    }`;

  // ---------- WebGL setup ----------
  let gl = null, canvas = null, program = null, loc = null;
  let meshes = null, scene = null, sceneKey = '', roadTexture = null;
  let camera = null; // the camera matrix of the current frame

  function compile(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  // Returns true if this browser can draw in 3D.
  function init(target) {
    canvas = target;
    gl = canvas.getContext('webgl', { antialias: true, stencil: true, alpha: true });
    if (!gl) return false;
    try {
      program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    } catch (e) {
      console.warn('3D view unavailable:', e.message);
      gl = null;
      return false;
    }
    gl.useProgram(program);
    loc = {};
    for (const name of ['uModel', 'uCamera', 'uPaint', 'uSun', 'uGlow', 'uShadow', 'uGround', 'uRoad']) loc[name] = gl.getUniformLocation(program, name);
    for (const name of ['aPos', 'aNormal', 'aColor']) {
      loc[name] = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(loc[name]);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform3fv(loc.uSun, SUN);

    const M = () => new Mesh();
    meshes = {
      sedan: upload(sedan()),
      suv: upload(suv()),
      tail: upload(M().box(-7, 4.4, -CAR_LEN - 0.3, -3.8, 6, -CAR_LEN + 0.4, 'paint').box(3.8, 4.4, -CAR_LEN - 0.3, 7, 6, -CAR_LEN + 0.4, 'paint')),
      // Turn signal on the +x (driver's left) side; mirrored for right turns
      blinker: upload(M().box(6.6, 3.9, -1.6, 7.9, 5.3, 0.4, 'paint').box(6.6, 3.9, -CAR_LEN - 0.4, 7.9, 5.3, -CAR_LEN + 1.2, 'paint')),
      body: upload(M().bar([0, 4.4, 0], [0, 8.6, 0], 1.7, 1.3, 'paint', 8).ball([0, 10.1, 0], 1.45, '#e0ac85', 8)),
      leg: upload(M().box(-0.6, -4.5, -0.6, 0.6, 0.2, 0.6, '#2f3a4a')), // hangs from the hip
      trees: [upload(tree('#6fa455', '#7fb362')), upload(pine()), upload(tree('#8fae4e', '#9dbb5a'))],
      lamp: upload(M().bar([0, 0, 0.3], [0, 0, 0], 2.3, 2.3, 'paint', 16)),
      arrow: upload(arrowPainted()),
      panel: upload(M().box(-0.15, -2, -2, 0.15, 2, 2, 'paint')),
      flat: upload(M().face([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], 'paint', [0, -1, 0])),
      ground: upload(M().face([[-HALF, 0, -HALF], [HALF, 0, -HALF], [HALF, 0, HALF], [-HALF, 0, HALF]], '#ffffff', [0, -1, 0])),
    };
    scene = null;
    sceneKey = '';
    return true;
  }
  function arrowPainted() {
    const m = arrowMesh();
    for (let i = 9; i < m.data.length; i += 10) m.data[i] = 1; // every corner takes the paint color
    return m;
  }

  // Send a mesh to the graphics chip.
  function upload(mesh) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.data), gl.STATIC_DRAW);
    return { buffer, count: mesh.data.length / 10 };
  }

  // The road, its markings and arrows: painted once by the flat view's code
  // and then laid on the ground like a rug.
  function paintRoad(geo, sim) {
    const rug = document.createElement('canvas');
    rug.width = rug.height = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const c = rug.getContext('2d');
    c.scale(rug.width / Draw.SIZE, rug.width / Draw.SIZE);
    Draw.parts.paintRoads(c, geo, sim);
    if (roadTexture) gl.deleteTexture(roadTexture);
    roadTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, roadTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, rug);
    gl.generateMipmap(gl.TEXTURE_2D); // smaller copies, so far-away lines don't flicker
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  }

  let bound = null;
  function draw(mesh, model, paint, glow = 0) {
    if (bound !== mesh) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
      gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 40, 0);
      gl.vertexAttribPointer(loc.aNormal, 3, gl.FLOAT, false, 40, 12);
      gl.vertexAttribPointer(loc.aColor, 4, gl.FLOAT, false, 40, 24);
      bound = mesh;
    }
    gl.uniformMatrix4fv(loc.uModel, false, model);
    if (paint) gl.uniform3fv(loc.uPaint, rgb(paint));
    gl.uniform1f(loc.uGlow, glow);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  }

  // ---------- The camera: it circles around the middle of the intersection ----------
  const HOME = { yaw: 0.42, pitch: 0.8, zoom: 1 };
  const view3 = { ...HOME };
  const FOV = 0.6;       // how wide the camera sees, in radians
  const DISTANCE = 1400; // far enough to fit the whole scene at zoom 1
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  function rotate(dYaw, dPitch) {
    view3.yaw += dYaw;
    view3.pitch = clamp(view3.pitch + dPitch, 0.22, 1.5); // never below the ground
  }
  function zoomBy(factor) { view3.zoom = clamp(view3.zoom * factor, 0.8, 4); }
  function resetView() { Object.assign(view3, HOME); }

  function cameraMatrix() {
    const d = DISTANCE / view3.zoom;
    const { yaw, pitch } = view3;
    const eye = [d * Math.sin(yaw) * Math.cos(pitch), d * Math.sin(pitch), d * Math.cos(yaw) * Math.cos(pitch)];
    const lens = perspective(FOV, canvas.width / canvas.height, 20, 4000);
    lens[8] = -0.03 / view3.zoom; // slide the picture right and up a little,
    lens[9] = -0.07 / view3.zoom; // to center the whole scene
    return multiply(lens, lookAt(eye, [0, 0, 0]));
  }
  // Where a 3D point lands on the label layer (in draw.js world units)
  function toScreen(x, y, z) {
    const m = camera;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return {
      x: (0.5 + (0.5 * (m[0] * x + m[4] * y + m[8] * z + m[12])) / w) * Draw.SIZE,
      y: (0.5 - (0.5 * (m[1] * x + m[5] * y + m[9] * z + m[13])) / w) * Draw.SIZE,
    };
  }

  // ---------- Things that move: a list of { mesh, model, paint, glow } ----------
  function listCars(sim, geo) {
    const out = [];
    const blinkOn = Math.floor(sim.time * 2.5) % 2 === 0;
    Draw.parts.eachCar(sim, geo, (car) => {
      const model = place(car.x - HALF, 0, car.y - HALF, car.angle);
      out.push({ mesh: car.id % 4 === 1 ? meshes.suv : meshes.sedan, model, paint: car.color, shadow: true });

      // Brake lights: on while stopped or slowing down
      const vis = car.vis;
      if (vis.speed < 1) vis.braking = true;
      else if (vis.lastSpeed !== undefined && Math.abs(vis.speed - vis.lastSpeed) > 0.01) vis.braking = vis.speed < vis.lastSpeed;
      vis.lastSpeed = vis.speed;
      out.push({ mesh: meshes.tail, model, paint: vis.braking ? '#ff2d2d' : '#8f1d1d', glow: vis.braking ? 1 : 0 });
      if (car.move !== 'T' && blinkOn) {
        const side = car.move === 'L' ? 1 : -1;
        out.push({ mesh: meshes.blinker, model: place(car.x - HALF, 0, car.y - HALF, car.angle, side, 1, 1), paint: '#ffb020', glow: 1 });
      }
    });
    return out;
  }

  function listPeople(sim, geo) {
    const out = [];
    Draw.parts.eachPerson(sim, geo, (p) => {
      const y = p.walking ? 0.2 : GRASS;
      const model = place(p.x - HALF, y, p.y - HALF, p.angle);
      out.push({ mesh: meshes.body, model, paint: p.color, shadow: true });
      const stride = p.walking ? 0.55 * Math.sin(sim.time * 9 + p.id) : 0;
      for (const side of [-1, 1]) {
        const hip = place(0, 4.5, 0);
        hip[12] = side * 0.8;
        out.push({ mesh: meshes.leg, model: multiply(model, multiply(hip, swing(side * stride))), shadow: true });
      }
    });
    return out;
  }

  // Lamps, arrows, walk signs and the colored stop bars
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
          put(isArrow ? meshes.arrow : meshes.lamp, head.x, MAST_Y + dy, head.z - 0.35, lit ? COLORS[color] : '#3a4047', lit ? 1 : 0);
        }
      }
      // Stop bars take the signal's color, so it can be read from any side
      const x0 = leg.boxLeft - HALF, z0 = leg.stopY - HALF;
      put(meshes.flat, x0, 0.25, z0, COLORS[ind.ball], 1, leg.nIn * LANE, 5);
      if (ind.arrow && leg.nIn > 1) put(meshes.flat, -LANE, 0.4, z0, arrowLit ? COLORS[arrowLit] : COLORS.lampOff, 1, LANE, 5);

      const walk = view.peds && view.peds[A];
      if (walk) {
        const lit = walk === 'walk' ? '#ffffff' : walk === 'dw' || blinkOn ? '#fb8b24' : null;
        for (const h of scene.pedHeads[A]) put(meshes.panel, h.x, 14, h.z, lit || '#3a4047', lit ? 1 : 0);
      }
    }
    return out;
  }

  // ---------- Draw one complete frame ----------
  function render(labels, scale, view, sim) {
    if (!gl || gl.isContextLost()) return;
    const geo = Draw.parts.geometry(sim);
    if (sceneKey !== geo.key) {
      if (scene) for (const m of [scene.solid, scene.tall]) gl.deleteBuffer(m.buffer);
      const s = buildStatic(geo);
      scene = { ...s, solid: upload(s.solid), tall: upload(s.tall) };
      paintRoad(geo, sim);
      sceneKey = geo.key;
      bound = null;
    }
    const blinkOn = Math.floor(sim.time * 2) % 2 === 0;
    camera = cameraMatrix();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); // see-through: the page's sky color shows behind
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.uniformMatrix4fv(loc.uCamera, false, camera);

    const still = place(0, 0, 0);
    const treeItems = scene.trees.map((t) => ({ mesh: meshes.trees[t.type], model: place(t.x, GRASS, t.z, t.x, 1.3 * t.size), shadow: true })); // t.x as the angle: each tree is turned differently
    const moving = [...listCars(sim, geo), ...listPeople(sim, geo)];

    // 1. The ground
    gl.uniform1f(loc.uGround, 1);
    draw(meshes.ground, still);
    gl.uniform1f(loc.uGround, 0);
    draw(scene.solid, still);
    const signals = listSignals(view, geo, blinkOn);
    for (const it of signals) if (it.mesh === meshes.flat) draw(it.mesh, it.model, it.paint, it.glow);

    // 2. Shadows. The "stencil" remembers which pixels are already shaded, so
    //    two overlapping shadows don't get twice as dark.
    gl.enable(gl.BLEND);
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.EQUAL, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    gl.depthMask(false);
    gl.uniform1f(loc.uShadow, 1);
    draw(scene.tall, SHADOW);
    for (const it of [...treeItems, ...moving]) if (it.shadow) draw(it.mesh, multiply(SHADOW, it.model));
    gl.uniform1f(loc.uShadow, 0);
    gl.depthMask(true);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);

    // 3. Everything that stands up
    draw(scene.tall, still);
    for (const it of [...treeItems, ...moving]) draw(it.mesh, it.model, it.paint, it.glow);
    for (const it of signals) if (it.mesh !== meshes.flat) draw(it.mesh, it.model, it.paint, it.glow);

    // 4. Labels, on the see-through canvas on top
    labels.setTransform(scale, 0, 0, scale, 0, 0);
    labels.clearRect(0, 0, Draw.SIZE, Draw.SIZE);
    Draw.parts.drawLabels(labels, view, sim, geo, (x, y, height) => toScreen(x - HALF, height, y - HALF));
  }

  return { init, render, rotate, zoomBy, resetView };
})();
