/*
 * scene3d.js — the 3D toolbox shared by the intersection (draw3d.js), the
 * corridor street (corridor3d.js) and the freeway ramp (ramp3d.js).
 *
 * It uses WebGL, the 3D drawing tool built into every modern browser, so
 * there is no library to load. Nothing here knows about traffic.
 *
 * HOW 3D DRAWING WORKS, IN SHORT
 *  - Everything is made of triangles. A "mesh" is a list of triangles; we
 *    build one for a car, a person, a tree ... once, and reuse it.
 *  - A "matrix" (16 numbers) says where to put a mesh and which way it faces.
 *    Another matrix is the camera: it turns 3D points into screen points.
 *  - Two tiny programs called "shaders" run on the graphics chip: the vertex
 *    shader moves each corner, the fragment shader colors each pixel.
 *
 * COORDINATES: x = east, z = south, y = up, with (0, 0, 0) in the middle.
 */
const Scene3D = (function () {
  const CAR_LEN = 24;        // the same car size as in draw.js
  const CURB = 0.8;          // sidewalk height
  const GRASS = 1.0;         // grass height
  const SHADOW_Y = 1.15;     // shadows are painted just above the ground
  const MAST_Y = 38;         // height of the arm that holds the signals
  const COLORS = { green: '#22c55e', yellow: '#facc15', red: '#ef4444', head: '#16191c' };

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

  // '#rrggbb' → [r, g, b] from 0 to 1. A star in front ('*#rrggbb') means "this
  // glows by itself" (a lit window): we add 2, and the shader takes it off again.
  const colorCache = {};
  function rgb(hex) {
    if (!colorCache[hex]) {
      const glows = hex[0] === '*', code = glows ? hex.slice(1) : hex;
      colorCache[hex] = [1, 3, 5].map((i) => parseInt(code.slice(i, i + 2), 16) / 255 + (glows ? 2 : 0));
    }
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
    for (const x of [-6.6, 3.6]) mesh.box(x, y, -0.6, x + 3, y + 1.4, 0.15, '*#effcff');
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
  // Trees and buildings are added to the mesh `m` you pass in.
  function tree(m, leaf, leaf2) {
    return m
      .bar([0, 0, 0], [0, 13, 0], 1.7, 1.2, '#3b4f5b', 6)
      .ball([0, 20, 0], 10, leaf, 8, 0.95)
      .ball([4, 26, 2], 7, leaf2, 7)
      .ball([-5, 24, -3], 6.5, leaf2, 7);
  }
  function pine(m) {
    return m
      .bar([0, 0, 0], [0, 7, 0], 1.6, 1.4, '#3b4f5b', 6)
      .bar([0, 6, 0], [0, 18, 0], 9, 3, '#1b5f5c', 7)
      .bar([0, 15, 0], [0, 26, 0], 7, 2, '#22736c', 7)
      .bar([0, 23, 0], [0, 34, 0], 5, 0.1, '#2b887c', 7);
  }

  // Signal arrow pointing left as the driver sees it (the driver's left is +x)
  function arrowMesh() {
    const m = new Mesh();
    const z = 0;
    m.face([[2.4, 0, z], [0.2, 2.3, z], [0.2, -2.3, z]], 'paint', [0, 0, 1]);
    m.face([[0.3, 0.9, z], [-2.3, 0.9, z], [-2.3, -0.9, z], [0.3, -0.9, z]], 'paint', [0, 0, 1]);
    return m;
  }

  function house(m, w, d) {
    const h = 26;
    m.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, '#27404f');
    const y = h, top = h + w * 0.32, o = 4;
    const L = [-w / 2 - o, y, 0], R = [w / 2 + o, y, 0];
    for (const s of [L, R]) {   // gable roof
      m.face([[s[0], y, -d / 2 - o], [s[0], y, d / 2 + o], [0, top, d / 2 + o], [0, top, -d / 2 - o]], '#3a5a78', [0, 0, 0]);
    }
    for (const z of [-d / 2, d / 2]) m.face([[-w / 2, y, z], [w / 2, y, z], [0, top - 1.5, z]], '#27404f', [0, y, 0]);
    windows(m, w, d, [9], 4);
  }
  function flatBuilding(m, w, d, h, wall, trim) {
    m.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, wall);
    m.box(-w / 2 - 1.5, h, -d / 2 - 1.5, w / 2 + 1.5, h + 1.6, d / 2 + 1.5, trim); // a glowing edge around the roof
    m.box(-w / 2, h + 1.6, -d / 2, w / 2, h + 3, d / 2, wall);
    m.box(-w / 6, h + 3, -d / 5, w / 8, h + 9, d / 8, '#35505f');
    const floors = [];
    for (let y = 7; y < h - 8; y += 14) floors.push(y);
    windows(m, w, d, floors, 5);
  }
  // Rows of windows on all four walls. About two in three are lit.
  function windows(m, w, d, floors, width) {
    let k = Math.round(w * 7 + d);
    const glass = () => ['*#ffd68a', '#35586b', '*#9fe9f2', '*#ffd68a', '#35586b', '*#e9f6d8', '*#9fe9f2'][(k += 3) % 7];
    const row = (len) => {
      const n = Math.max(2, Math.floor(len / 15));
      return Array.from({ length: n }, (_, i) => ((i + 0.5) / n - 0.5) * len);
    };
    for (const y of floors) {
      for (const x of row(w)) m.box(x - width / 2, y, -d / 2 - 0.4, x + width / 2, y + 7.5, d / 2 + 0.4, glass());
      for (const z of row(d)) m.box(-w / 2 - 0.4, y, z - width / 2, w / 2 + 0.4, y + 7.5, z + width / 2, glass());
    }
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
    uniform vec2 uHalf;     // half the size of the scene (x, z)
    uniform float uMiddle;  // x of the scene's middle
    uniform float uGlow;    // 1 = a lit lamp: full color, no shading
    uniform float uAlpha;   // below 1 = see-through
    uniform float uNight;   // 0 = daylight, 1 = dark
    uniform float uShadow;  // 1 = we are painting a shadow
    uniform float uGround;  // 1 = use the painted road picture
    uniform sampler2D uRoad;
    void main() {
      // Nothing shows past the edge of the scene, so cars slide in and out neatly.
      if (abs(vWorld.x - uMiddle) > uHalf.x + 0.8 || abs(vWorld.z) > uHalf.y + 0.8) discard;
      if (uShadow > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.26 * (1.0 - 0.8 * uNight)); return; }
      float lamp = step(1.5, vColor.r);   // colors with 2 added glow by themselves
      vec3 base = mix(vColor.rgb - 2.0 * lamp, uPaint, vColor.a);
      if (uGround > 0.5) base = texture2D(uRoad, vWorld.xz / (2.0 * uHalf) + 0.5).rgb;
      vec3 n = normalize(vNormal);
      float sun = max(dot(n, uSun), 0.0);
      float sky = 0.5 + 0.5 * n.y;
      vec3 lit = base * (vec3(0.40, 0.43, 0.50) + 0.20 * sky + vec3(0.58, 0.55, 0.48) * sun);
      lit *= mix(vec3(1.0), vec3(0.52, 0.58, 0.80), uNight);
      gl_FragColor = vec4(mix(lit, base, max(uGlow, lamp)), uAlpha);
    }`;

  /*
   * createEngine(canvas): gets WebGL ready. Returns null if this browser
   * can't draw in 3D, otherwise a small set of tools for drawing scenes.
   */
  function createEngine(canvas) {
    const gl = canvas.getContext('webgl', { antialias: true, stencil: true, alpha: true });
    if (!gl) return null;
    const program = gl.createProgram();
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(program, s);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    } catch (e) {
      console.warn('3D view unavailable:', e.message);
      return null;
    }
    gl.useProgram(program);
    const loc = {};
    for (const name of ['uModel', 'uCamera', 'uPaint', 'uSun', 'uHalf', 'uMiddle', 'uGlow', 'uAlpha', 'uNight', 'uShadow', 'uGround', 'uRoad']) loc[name] = gl.getUniformLocation(program, name);
    for (const name of ['aPos', 'aNormal', 'aColor']) {
      loc[name] = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(loc[name]);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform3fv(loc.uSun, SUN);

    let bound = null, roadTexture = null;

    // Send a mesh to the graphics chip.
    function upload(mesh) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.data), gl.STATIC_DRAW);
      bound = null;
      return { buffer, count: mesh.data.length / 10 };
    }
    function free(mesh) { gl.deleteBuffer(mesh.buffer); bound = null; }

    // Lay a painted picture (a 2D canvas) on the ground like a rug.
    function setRoad(rug) {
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

    // An item is { mesh, model, paint, glow, alpha, shadow }.
    function draw({ mesh, model, paint, glow = 0, alpha = 1 }) {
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
      gl.uniform1f(loc.uAlpha, alpha);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }

    const make = (build) => { const m = new Mesh(); build(m); return upload(m); };
    const meshes = {
      sedan: upload(sedan()),
      suv: upload(suv()),
      tail: make((m) => m.box(-7, 4.4, -CAR_LEN - 0.3, -3.8, 6, -CAR_LEN + 0.4, 'paint').box(3.8, 4.4, -CAR_LEN - 0.3, 7, 6, -CAR_LEN + 0.4, 'paint')),
      headlamp: make((m) => m.box(-7, 3.6, -0.4, -4, 5.4, 0.5, 'paint').box(4, 3.6, -0.4, 7, 5.4, 0.5, 'paint')),
      // Turn signal on the +x (driver's left) side; mirrored for right turns
      blinker: make((m) => m.box(6.6, 3.9, -1.6, 7.9, 5.3, 0.4, 'paint').box(6.6, 3.9, -CAR_LEN - 0.4, 7.9, 5.3, -CAR_LEN + 1.2, 'paint')),
      body: make((m) => m.bar([0, 4.4, 0], [0, 8.6, 0], 1.7, 1.3, 'paint', 8).ball([0, 10.1, 0], 1.45, '#e0ac85', 8)),
      leg: make((m) => m.box(-0.6, -4.5, -0.6, 0.6, 0.2, 0.6, '#2f3a4a')), // hangs from the hip
      lamp: make((m) => m.bar([0, 0, 0.3], [0, 0, 0], 2.3, 2.3, 'paint', 16)),
      arrow: upload(arrowMesh()),
      panel: make((m) => m.box(-0.15, -2, -2, 0.15, 2, 2, 'paint')),
      marker: make((m) => m.bar([0, 0, 0], [0, 9, 0], 0.1, 5, 'paint', 12)),    // points at the car you follow
      flat: make((m) => m.face([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], 'paint', [0, -1, 0])),
    };
    const STILL = place(0, 0, 0);

    /*
     * Draw one frame. `scene` holds:
     *   half: [x, z] half-size of the scene     camera: the camera matrix
     *   middle: x of the scene's middle (0 if left out)
     *   night: 0 = daylight ... 1 = dark (0 if left out)
     *   road: true to use the picture from setRoad on the ground
     *   solid, tall: fixed meshes (tall ones cast shadows)
     *   flats: items painted on the road (alpha below 1 = see-through)
     *   items: cars, people, lamps ... (shadow: true casts a shadow)
     */
    function render(scene) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0); // see-through: the page's sky color shows behind
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.uniformMatrix4fv(loc.uCamera, false, scene.camera);
      gl.uniform2f(loc.uHalf, scene.half[0], scene.half[1]);
      gl.uniform1f(loc.uMiddle, scene.middle || 0);
      gl.uniform1f(loc.uNight, scene.night || 0);

      // 1. The ground and what's painted on it
      if (scene.road) {
        const [hx, hz] = scene.half;
        gl.uniform1f(loc.uGround, 1);
        draw({ mesh: meshes.flat, model: place(-hx, 0, -hz, 0, 2 * hx, 1, 2 * hz) });
        gl.uniform1f(loc.uGround, 0);
      }
      draw({ mesh: scene.solid, model: STILL });
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      for (const it of scene.flats) draw(it);

      // 2. Shadows. The "stencil" remembers which pixels are already shaded, so
      //    two overlapping shadows don't get twice as dark.
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.EQUAL, 0, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
      gl.uniform1f(loc.uShadow, 1);
      draw({ mesh: scene.tall, model: SHADOW });
      for (const it of scene.items) if (it.shadow) draw({ mesh: it.mesh, model: multiply(SHADOW, it.model) });
      gl.uniform1f(loc.uShadow, 0);
      gl.depthMask(true);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.BLEND);

      // 3. Everything that stands up
      draw({ mesh: scene.tall, model: STILL });
      for (const it of scene.items) draw(it);
    }

    return { meshes, upload, free, setRoad, render, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), lost: () => gl.isContextLost() };
  }

  // ---------- The camera: it circles around a target point ----------
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  /*
   * makeCamera({ yaw, pitch, distance, maxZoom, shift }): `shift` slides the
   * picture right and up a little, to center the scene at zoom 1.
   */
  function makeCamera({ yaw, pitch, distance, maxZoom = 4, shift = [0, 0] }) {
    const FOV = 0.6; // how wide the camera sees, in radians
    const home = { yaw, pitch, zoom: 1 };
    let matrix = null;
    const cam = {
      ...home, distance, shift, target: [0, 0, 0],
      rotate(dYaw, dPitch) {
        cam.yaw += dYaw;
        cam.pitch = clamp(cam.pitch + dPitch, 0.12, 1.5); // never below the ground
      },
      zoomBy(factor) { cam.zoom = clamp(cam.zoom * factor, 0.8, maxZoom); },
      reset() { Object.assign(cam, home); },
      setHome(h) { Object.assign(home, h); },
      // The camera matrix for a picture `aspect` times as wide as it is tall
      update(aspect) {
        const d = cam.distance / cam.zoom;
        const eye = [
          cam.target[0] + d * Math.sin(cam.yaw) * Math.cos(cam.pitch),
          cam.target[1] + d * Math.sin(cam.pitch),
          cam.target[2] + d * Math.cos(cam.yaw) * Math.cos(cam.pitch)];
        const lens = perspective(FOV, aspect, Math.max(4, d * 0.02), d * 4 + 2000);
        lens[8] = -shift[0] / cam.zoom;
        lens[9] = -shift[1] / cam.zoom;
        matrix = multiply(lens, lookAt(eye, cam.target));
        return matrix;
      },
      // Back up until a whole box (x, y and z ranges) fits in the picture, then center it.
      fit(xs, zs, ys, aspect) {
        cam.target = [(xs[0] + xs[1]) / 2, 0, (zs[0] + zs[1]) / 2];
        shift[0] = shift[1] = 0;
        const corners = xs.flatMap((x) => zs.flatMap((z) => ys.map((y) => [x, y, z])));
        const measure = (distance) => {
          cam.distance = distance;
          cam.update(aspect);
          const pts = corners.map((c) => cam.toScreen(...c));
          if (pts.some((p) => !p.visible)) return null;
          const px = pts.map((p) => p.x), py = pts.map((p) => p.y);
          return { x0: Math.min(...px), x1: Math.max(...px), y0: Math.min(...py), y1: Math.max(...py) };
        };
        let near = 200, far = 40000;
        for (let i = 0; i < 24; i++) { // halve the search range until we have it
          const mid = (near + far) / 2, box = measure(mid);
          if (box && box.x1 - box.x0 < 0.97 && box.y1 - box.y0 < 0.86) far = mid; else near = mid;
        }
        const box = measure(far);
        shift[0] = 1 - (box.x0 + box.x1);
        shift[1] = box.y0 + box.y1 - 1;
      },
      // Move along the street: +1 = toward the right of the picture
      slide(step, lo, hi) {
        const x = cam.target[0] + (step * Math.sign(Math.cos(cam.yaw)) * 0.2 * cam.distance) / cam.zoom;
        cam.target[0] = clamp(x, lo, hi);
      },
      // Where a 3D point lands in the picture: 0–1 across, 0–1 down
      toScreen(x, y, z) {
        const m = matrix;
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        return {
          x: 0.5 + (0.5 * (m[0] * x + m[4] * y + m[8] * z + m[12])) / w,
          y: 0.5 - (0.5 * (m[1] * x + m[5] * y + m[9] * z + m[13])) / w,
          visible: w > 0,
        };
      },
    };
    return cam;
  }

  /*
   * ---------- The 3D / flat switch and looking around ----------
   * addControls({ wrap, front, back, camera, init, onChange })
   *   wrap:  the box around both canvases; gets the class "is-3d"
   *   front: the 2D canvas on top (flat picture, or just labels in 3D)
   *   back:  the WebGL canvas behind it
   *   init:  sets up the 3D drawing and returns true if it worked
   * Drag to turn, pinch (or the + and − buttons) to zoom. On a phone, one finger
   * up or down still scrolls the page; two fingers tilt.
   */
  function addControls({ wrap, front, back, camera, init, onChange }) {
    const byId = (id) => document.getElementById(id);
    const toggle = byId('viewToggle');
    let can = init();
    let want = true;
    try { want = localStorage.getItem('view3d') !== '0'; } catch (e) { /* private mode: just don't remember */ }
    const on = () => can && want;
    function apply() {
      wrap.classList.toggle('is-3d', on());
      toggle.textContent = on() ? 'Flat view' : '3D view';
      toggle.hidden = !can; // no 3D on this device: keep the flat view
      for (const e of document.querySelectorAll('.only-3d')) e.hidden = !on();
      onChange(on());
    }
    toggle.addEventListener('click', () => {
      want = !want;
      try { localStorage.setItem('view3d', want ? '1' : '0'); } catch (e) { /* ignore */ }
      apply();
    });
    // The graphics chip can drop our drawing (a phone waking up, for example).
    back.addEventListener('webglcontextlost', (event) => { event.preventDefault(); can = false; apply(); });
    back.addEventListener('webglcontextrestored', () => { can = init(); apply(); });

    const moved = (f) => { f(); onChange(on(), true); };
    const fingers = new Map(); // active pointers: id → last position
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    front.addEventListener('pointerdown', (event) => {
      if (!on() || event.button !== 0) return;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      front.setPointerCapture(event.pointerId);
    });
    front.addEventListener('pointermove', (event) => {
      const last = fingers.get(event.pointerId);
      if (!last || !on()) return;
      const before = fingers.size === 2 ? spread() : 0;
      const dx = event.clientX - last.x, dy = event.clientY - last.y;
      last.x = event.clientX; last.y = event.clientY;
      moved(() => {
        camera.rotate(-dx * 0.007 / fingers.size, dy * 0.006 / fingers.size);
        if (before) camera.zoomBy(spread() / before);
      });
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      front.addEventListener(type, (event) => fingers.delete(event.pointerId));
    }
    // Pinching on a laptop trackpad arrives as "ctrl + wheel". Plain scrolling is left alone.
    front.addEventListener('wheel', (event) => {
      if (!on() || !event.ctrlKey) return;
      event.preventDefault();
      moved(() => camera.zoomBy(Math.exp(-event.deltaY * 0.01)));
    }, { passive: false });
    front.addEventListener('keydown', (event) => {
      const move = {
        ArrowLeft: () => camera.rotate(-0.1, 0), ArrowRight: () => camera.rotate(0.1, 0),
        ArrowUp: () => camera.rotate(0, 0.08), ArrowDown: () => camera.rotate(0, -0.08),
        '+': () => camera.zoomBy(1.2), '=': () => camera.zoomBy(1.2), '-': () => camera.zoomBy(1 / 1.2),
      }[event.key];
      if (!move || !on() || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      moved(move);
    });
    byId('zoomIn').addEventListener('click', () => moved(() => camera.zoomBy(1.3)));
    byId('zoomOut').addEventListener('click', () => moved(() => camera.zoomBy(1 / 1.3)));
    byId('viewReset').addEventListener('click', () => moved(() => camera.reset()));
    apply();
    return { on };
  }

  return {
    Mesh, createEngine, makeCamera, addControls, place, multiply, swing,
    tree, pine, house, flatBuilding, CAR_LEN, CURB, GRASS, MAST_Y, COLORS,
  };
})();
