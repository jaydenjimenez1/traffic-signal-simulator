/*
 * draw.js — paints the intersection on an HTML <canvas>.
 *
 * We draw in a pretend 640 x 640 "world". Whatever the real size of the
 * canvas on screen (a laptop or a phone), we scale that world to fit, so
 * every number below is in world units, not screen pixels.
 *
 * Canvas coordinates: x grows to the right, y grows DOWN. North is the top.
 *
 * Trick used here: we only describe ONE approach (as if it were the North
 * one, with cars driving down the screen) and then rotate it 90°, 180° and
 * 270° around the center to get East, South, West. Each approach is drawn
 * "in its own frame".
 *
 * STAGE 7 GEOMETRY
 * Every approach can have 1–4 lanes, so the roads have different widths.
 * In each approach's own frame:
 *   - its lanes are left of the center line (x < CENTER), lane 0 nearest
 *     the center (that's the driver's LEFTMOST lane, because the driver
 *     faces down the screen, so their left is +x);
 *   - the lanes on the other side of the center line carry traffic AWAY,
 *     as wide as the opposite approach;
 *   - the crossing road's near half is as wide as the approach on the
 *     driver's LEFT (for North: the East approach's lanes).
 * After crossing the stop line, cars follow a path: straight on, or a
 * smooth curve (a Bézier curve) into the leg they're turning onto.
 */
const Draw = (function () {
  const SIZE = 640;
  const CENTER = SIZE / 2;
  const LANE = 30;                      // width of one lane
  const SIDEWALK = 10;
  const CROSSWALK_W = 22;
  const STOP_GAP = 6;                   // gap between crosswalk and the box
  const STOP_BACK = 6;                  // gap between stop bar and crosswalk

  const COLORS = {
    grass: '#12303a',
    sidewalk: '#3a5563',
    road: '#1b252e',
    marking: '#d5eef4',
    centerLine: '#f2c230',
    green: '#22c55e',
    yellow: '#facc15',
    red: '#ef4444',
    lampOff: '#46525c',
    headBody: '#070c11',
    blinker: '#fbbf24',
  };

  // Which approach is on the driver's left / right / opposite.
  const LEFT_OF = { N: 'E', E: 'S', S: 'W', W: 'N' };
  const RIGHT_OF = { N: 'W', W: 'S', S: 'E', E: 'N' };
  const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };

  // ---------- Vehicles ----------
  // Drawing sizes are in world units and are NOT to scale with the lanes.
  // The model doesn't use them; they only affect the animation.
  const CAR_LEN = 24;
  const CAR_W = 16;
  const CAR_SPACING = 31;   // front-to-front distance for stopped cars
  const SPEED = 55;         // cruising speed, world units per second
  const ACCEL = 24;         // how quickly a car speeds up after crossing
  // Longest drive from where a car appears (just off the edge) to its stop
  // line: when the crossing road has only one lane on the near side.
  const MAX_STOP_Y = CENTER - LANE - STOP_GAP - CROSSWALK_W - STOP_BACK;
  // The model creates vehicles this many seconds before they arrive.
  const TRAVEL_TIME = (MAX_STOP_Y + CAR_LEN + 10) / SPEED;
  const CAR_COLORS = ['#3b82f6', '#f97316', '#e5e7eb', '#8b5cf6', '#14b8a6', '#64748b', '#ec4899', '#0ea5e9'];

  const SENSOR_ON = '#22d3ee', SENSOR_OFF = 'rgba(203,213,225,0.55)';

  // On-screen state for each vehicle, keyed by vehicle id:
  // { pos: distance of its front bumper past the stop line (negative = before it), speed }
  const visuals = new Map();

  // How far to rotate the "North" drawing to get each approach.
  const ANGLE = { N: 0, E: Math.PI / 2, S: Math.PI, W: (3 * Math.PI) / 2 };

  // Rotate a point (x, y) around the center by `angle` radians.
  function rotatePoint(x, y, angle) {
    const dx = x - CENTER, dy = y - CENTER;
    return {
      x: CENTER + dx * Math.cos(angle) - dy * Math.sin(angle),
      y: CENTER + dx * Math.sin(angle) + dy * Math.cos(angle),
    };
  }

  // Run `drawFn` with the whole canvas rotated around the center.
  function inRotatedFrame(ctx, angle, drawFn) {
    ctx.save();
    ctx.translate(CENTER, CENTER);
    ctx.rotate(angle);
    ctx.translate(-CENTER, -CENTER);
    drawFn();
    ctx.restore();
  }

  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------- Geometry for the current lane counts ----------
  /*
   * geometry(sim): lane counts n[A] and, for each approach, its measurements
   * in its own frame: stop line, box edges, lane centers, and the path for
   * every (lane, movement). Rebuilt only when the lane counts change.
   */
  let geoCache = null;
  function geometry(sim) {
    const n = {};
    for (const ap of sim.approaches) n[ap.approach.id] = ap.lanes.length;
    const key = `${n.N}${n.E}${n.S}${n.W}`;
    if (geoCache && geoCache.key === key) return geoCache;

    const pocket = (id) => (n[id] >= 2 ? 1 : 0); // 1 if that approach has a left-turn lane
    const legs = {};
    for (const ap of sim.approaches) {
      const A = ap.approach.id;
      const boxTop = CENTER - n[LEFT_OF[A]] * LANE;      // near edge of the crossing road
      const boxBottom = CENTER + n[RIGHT_OF[A]] * LANE;  // far edge
      const boxLeft = CENTER - n[A] * LANE;              // driver's right side of the box
      const boxRight = CENTER + n[OPPOSITE[A]] * LANE;   // driver's left side of the box
      const crosswalkTop = boxTop - STOP_GAP - CROSSWALK_W;
      const stopY = crosswalkTop - STOP_BACK;
      const laneX = (i) => CENTER - (i + 0.5) * LANE;

      const paths = ap.lanes.map((lane) => {
        const p = {};
        const x0 = laneX(lane.index);
        for (const move of lane.moves) {
          if (move === 'T') {
            p.T = buildPath([[x0, stopY], [x0, SIZE + 60]]);
          } else if (move === 'R') {
            // Into the outermost lane leaving to the driver's right.
            const yExit = CENTER - (n[LEFT_OF[A]] - 0.5) * LANE;
            p.R = buildPath(curve([x0, stopY], [boxLeft - 12, yExit], 'R').concat([[-60, yExit]]));
          } else {
            // Into the innermost lane leaving to the driver's left
            // (past the painted median if that road has a left-turn lane).
            const yExit = CENTER + (pocket(RIGHT_OF[A]) + 0.5) * LANE;
            p.L = buildPath(curve([x0, stopY], [boxRight + 12, yExit], 'L').concat([[SIZE + 60, yExit]]));
          }
        }
        return p;
      });
      legs[A] = { boxTop, boxBottom, boxLeft, boxRight, crosswalkTop, stopY, laneX, paths, nIn: n[A], nOut: n[OPPOSITE[A]], medianOut: pocket(OPPOSITE[A]) };
    }
    geoCache = { key, n, legs };
    return geoCache;
  }

  /*
   * A quarter-turn as a cubic Bézier curve from `start` (heading down, +y)
   * to `end` (heading −x for a right turn, +x for a left turn). The two
   * middle "control points" sit along those headings, which makes a smooth
   * curve that leaves and arrives in the right direction. 0.55 makes it
   * close to a circular arc.
   */
  function curve(start, end, turn) {
    const [x0, y0] = start, [x3, y3] = end;
    const k = 0.55;
    const c1 = [x0, y0 + k * (y3 - y0)];
    const c2 = [x3 + (turn === 'R' ? 1 : -1) * k * Math.abs(x3 - x0), y3];
    const pts = [];
    const STEPS = 24;
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS, u = 1 - t;
      pts.push([
        u * u * u * x0 + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * y3,
      ]);
    }
    return pts;
  }

  // A path is a list of points plus the distance along the path to each one.
  function buildPath(points) {
    const dist = [0];
    for (let i = 1; i < points.length; i++) {
      const dx = points[i][0] - points[i - 1][0], dy = points[i][1] - points[i - 1][1];
      dist.push(dist[i - 1] + Math.hypot(dx, dy));
    }
    return { points, dist, length: dist[dist.length - 1] };
  }

  // Where is a car that is `s` units past the stop line, and which way is it facing?
  // Before the stop line (s ≤ 0) it's in its lane, heading down.
  function pointAlong(path, s) {
    const pts = path.points;
    if (s <= 0) return { x: pts[0][0], y: pts[0][1] + s, dx: 0, dy: 1 };
    let i = 1;
    while (i < pts.length - 1 && path.dist[i] < s) i++;
    const segLen = path.dist[i] - path.dist[i - 1];
    const f = Math.min(1, (s - path.dist[i - 1]) / segLen);
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
    return { x: pts[i - 1][0] + f * dx, y: pts[i - 1][1] + f * dy, dx, dy };
  }

  // ---------- Background: grass, sidewalks, roads ----------
  function drawGround(ctx, geo) {
    const { n } = geo;
    ctx.fillStyle = COLORS.grass;
    ctx.fillRect(0, 0, SIZE, SIZE);

    // N–S road: west half carries southbound (N's lanes), east half northbound (S's).
    const nsLeft = CENTER - n.N * LANE, nsWidth = (n.N + n.S) * LANE;
    // E–W road: north half carries westbound (E's lanes), south half eastbound (W's).
    const ewTop = CENTER - n.E * LANE, ewHeight = (n.E + n.W) * LANE;

    ctx.fillStyle = COLORS.sidewalk;
    ctx.fillRect(nsLeft - SIDEWALK, 0, nsWidth + 2 * SIDEWALK, SIZE);
    ctx.fillRect(0, ewTop - SIDEWALK, SIZE, ewHeight + 2 * SIDEWALK);

    ctx.fillStyle = COLORS.road;
    ctx.fillRect(nsLeft, 0, nsWidth, SIZE);
    ctx.fillRect(0, ewTop, SIZE, ewHeight);
  }

  // A white lane arrow showing which movements a lane allows.
  // Drawn pointing down (toward the intersection); the driver's left is +x.
  function drawLaneArrow(ctx, x, y, moves) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'butt';
    const head = (hx, hy, angle) => {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.moveTo(-7, 0);
      ctx.lineTo(7, 0);
      ctx.lineTo(0, 10);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    // Shaft
    const shaftEnd = moves.includes('T') ? 14 : 2;
    ctx.beginPath();
    ctx.moveTo(0, -20);
    ctx.lineTo(0, shaftEnd);
    ctx.stroke();
    if (moves.includes('T')) head(0, 14, 0);
    // Turn branches curve off the shaft
    for (const m of moves) {
      if (m === 'T') continue;
      const side = m === 'L' ? 1 : -1;
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.quadraticCurveTo(0, 2, side * 8, 2);
      ctx.stroke();
      head(side * 8, 2, -side * Math.PI / 2);
    }
    ctx.restore();
  }

  // Dashed or solid line along the lane direction.
  function laneLine(ctx, x, y0, y1, dashed) {
    ctx.save();
    ctx.strokeStyle = COLORS.marking;
    ctx.lineWidth = 2;
    if (dashed) ctx.setLineDash([12, 12]);
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
    ctx.stroke();
    ctx.restore();
  }

  // ---------- Markings for one leg, drawn in its own frame ----------
  function drawLeg(ctx, leg, lanes, ind, blinkOn) {
    const { nIn, nOut, medianOut, crosswalkTop, stopY } = leg;
    const solidFrom = stopY - 90; // lane lines turn solid near the stop bar

    // Double yellow center line
    ctx.fillStyle = COLORS.centerLine;
    ctx.fillRect(CENTER - 4, 0, 2.5, crosswalkTop);
    ctx.fillRect(CENTER + 1.5, 0, 2.5, crosswalkTop);

    // Lane lines between the approach's lanes
    for (let i = 0; i < nIn - 1; i++) {
      const x = CENTER - (i + 1) * LANE;
      laneLine(ctx, x, 0, solidFrom, true);
      laneLine(ctx, x, solidFrom, stopY, false);
    }

    // Departing side: lane lines, and a painted median opposite a left-turn lane
    for (let j = medianOut + 1; j < nOut; j++) laneLine(ctx, CENTER + j * LANE, 0, crosswalkTop, true);
    if (medianOut) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(CENTER + 4, 0, LANE - 4, crosswalkTop);
      ctx.clip();
      ctx.strokeStyle = COLORS.centerLine;
      ctx.lineWidth = 2;
      for (let y = -LANE; y < crosswalkTop; y += 18) {
        ctx.beginPath();
        ctx.moveTo(CENTER + 4, y + LANE);
        ctx.lineTo(CENTER + LANE, y);
        ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = COLORS.centerLine;
      ctx.fillRect(CENTER + LANE - 2.5, 0, 2.5, crosswalkTop);
    }

    // Crosswalk: bars running parallel to traffic ("continental" style)
    ctx.fillStyle = COLORS.marking;
    const left = CENTER - nIn * LANE, right = CENTER + nOut * LANE;
    for (let x = left + 5; x < right - 5; x += 11) ctx.fillRect(x, crosswalkTop, 6, CROSSWALK_W);

    // Lane-use arrows
    for (const lane of lanes) drawLaneArrow(ctx, leg.laneX(lane.index), stopY - 34, lane.moves);

    // Stop bar, tinted with the signal color so you can see the
    // indication at a glance. (Real stop bars are always white.)
    // A left-turn lane with its own arrow gets the arrow's color.
    ctx.fillStyle = COLORS[ind.ball];
    ctx.fillRect(left, stopY, nIn * LANE, 5);
    if (ind.arrow && nIn > 1) {
      ctx.fillStyle = arrowColor(ind.arrow, blinkOn) || COLORS.lampOff;
      ctx.fillRect(CENTER - LANE, stopY, LANE, 5);
    }
  }

  // Color of a left-turn arrow; a flashing yellow arrow is off half the time.
  function arrowColor(arrow, blinkOn) {
    if (arrow === 'flash') return blinkOn ? COLORS.yellow : null;
    return COLORS[arrow];
  }

  // ---------- A three-lamp signal head, always drawn upright ----------
  function drawSignalHead(ctx, cx, cy, indication) {
    ctx.fillStyle = COLORS.headBody;
    roundedRect(ctx, cx - 10, cy - 26, 20, 52, 6);
    ctx.fill();

    const lamps = [
      { color: 'red', dy: -16 },
      { color: 'yellow', dy: 0 },
      { color: 'green', dy: 16 },
    ];
    for (const lamp of lamps) {
      const lit = lamp.color === indication;
      ctx.save();
      if (lit) {
        ctx.shadowColor = COLORS[lamp.color];
        ctx.shadowBlur = 14;
      }
      ctx.fillStyle = lit ? COLORS[lamp.color] : COLORS.lampOff;
      ctx.beginPath();
      ctx.arc(cx, cy + lamp.dy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /*
   * Left-turn signal head: red, yellow and green ARROWS. A flashing yellow
   * arrow means "you may turn left, but yield to oncoming traffic". The
   * arrows point left as the driver sees them, whichever way the road runs.
   */
  function drawArrowHead(ctx, cx, cy, arrow, blinkOn) {
    ctx.fillStyle = COLORS.headBody;
    roundedRect(ctx, cx - 10, cy - 26, 20, 52, 6);
    ctx.fill();
    const lamps = [
      { color: 'red', dy: -16 },
      { color: 'yellow', dy: 0 },
      { color: 'green', dy: 16 },
    ];
    for (const lamp of lamps) {
      let lit = lamp.color === arrow;
      if (arrow === 'flash' && lamp.color === 'yellow') lit = blinkOn;
      const color = lit ? COLORS[lamp.color] : '#4b5157';
      ctx.save();
      if (lit) { ctx.shadowColor = color; ctx.shadowBlur = 14; }
      ctx.fillStyle = color;
      const y = cy + lamp.dy;
      ctx.beginPath(); // arrow pointing left
      ctx.moveTo(cx - 7, y);
      ctx.lineTo(cx - 1, y - 6);
      ctx.lineTo(cx - 1, y - 2.5);
      ctx.lineTo(cx + 7, y - 2.5);
      ctx.lineTo(cx + 7, y + 2.5);
      ctx.lineTo(cx - 1, y + 2.5);
      ctx.lineTo(cx - 1, y + 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  // A small round badge with the approach letter, at the far end of the lanes.
  function drawBadge(ctx, x, y, text) {
    ctx.fillStyle = 'rgba(9,18,26,0.9)';
    ctx.strokeStyle = '#4fdfee';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e9f4f8';
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
  }

  /*
   * updateVehicles(sim, dt): move each car on screen.
   *
   * The model decides WHEN a vehicle reaches and crosses the stop line;
   * this function only works out WHERE to draw it. Before crossing, a car
   * aims for whichever is closer:
   *   - where it would be if nothing were in its way (it reaches the stop
   *     line exactly at its model arrival time), or
   *   - one car length behind the car ahead in its own lane.
   * It never passes the stop line before the model lets it cross. When the
   * model says the front car will cross within a few seconds, that car rolls
   * up to arrive at the line right on time instead of stopping there, and the
   * cars behind follow it, so a queue starts moving together on green.
   * After crossing, it speeds up and drives along its path.
   */
  function updateVehicles(sim, dt) {
    if (dt <= 0) return; // paused
    const stillExists = new Set();
    // How far ahead to plan the front car's roll-up to the stop line (s).
    const ROLL_AHEAD = 3;

    for (const ap of sim.approaches) {
      for (const lane of ap.lanes) {
        let aheadPos = Infinity; // drawn position of the car ahead in this lane
        let isFront = true;      // the first car that hasn't crossed yet
        for (const v of lane.vehicles) {
          stillExists.add(v.id);
          let vis = visuals.get(v.id);

          if (v.depart === null) {
            // Never past the stop line (0) before the model lets it cross,
            // never into the car ahead, never ahead of its own arrival.
            const freePos = -(v.arrive - sim.time) * SPEED;
            const target = Math.min(freePos, aheadPos - CAR_SPACING, 0);
            if (!vis) {
              vis = { pos: Math.min(target, -(v.arrive - sim.time) * SPEED), speed: SPEED };
              visuals.set(v.id, vis);
            }
            // Speed up gradually (a stopped car doesn't jump to full speed).
            let speed = Math.min(SPEED, vis.speed + ACCEL * dt);
            // The front car: if the model says it crosses soon, roll up so it
            // reaches the stop line right then, instead of stopping there and
            // waiting. The cars behind follow it, so the whole queue moves together.
            if (isFront && vis.pos < 0) {
              const cross = Traffic.nextCrossing(sim, ap, lane);
              if (cross !== null && cross - sim.time <= ROLL_AHEAD) {
                speed = Math.min(speed, -vis.pos / Math.max(cross - sim.time, dt));
              }
            }
            const newPos = Math.max(vis.pos, Math.min(target, vis.pos + speed * dt));
            vis.speed = (newPos - vis.pos) / dt;
            vis.pos = newPos;
            isFront = false;
          } else {
            if (!vis) { vis = { pos: 0, speed: SPEED }; visuals.set(v.id, vis); }
            vis.speed = Math.min(SPEED, vis.speed + ACCEL * dt);
            vis.pos += vis.speed * dt;
          }
          aheadPos = vis.pos;
        }
      }
    }
    // Forget cars the model has removed.
    for (const id of visuals.keys()) if (!stillExists.has(id)) visuals.delete(id);
  }

  function clearVehicles() {
    visuals.clear();
  }

  // Draw one car with its front bumper at (0, 0), pointing +y.
  function drawCar(ctx, color, blink) {
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; // shadow
    roundedRect(ctx, -CAR_W / 2 + 1.5, -CAR_LEN + 2, CAR_W, CAR_LEN, 4);
    ctx.fill();
    ctx.fillStyle = color;
    roundedRect(ctx, -CAR_W / 2, -CAR_LEN, CAR_W, CAR_LEN, 4);
    ctx.fill();
    ctx.fillStyle = 'rgba(15,23,42,0.75)'; // windshield (front) and rear window
    ctx.fillRect(-CAR_W / 2 + 2.5, -9, CAR_W - 5, 5);
    ctx.fillRect(-CAR_W / 2 + 3, -CAR_LEN + 3, CAR_W - 6, 3);
    // Turn signal: front and rear corner on the turning side (+x is the driver's left)
    if (blink) {
      ctx.fillStyle = COLORS.blinker;
      const x = blink === 'L' ? CAR_W / 2 - 3 : -CAR_W / 2;
      ctx.fillRect(x, -3, 3, 3);
      ctx.fillRect(x, -CAR_LEN, 3, 3);
    }
  }

  // Work out where every car is and which way it faces, and hand each one to
  // `use`. Both the flat view and the 3D view (draw3d.js) go through here.
  function eachCar(sim, geo, use) {
    for (const ap of sim.approaches) {
      const A = ap.approach.id;
      const leg = geo.legs[A];
      const angle = ANGLE[A];
      for (const lane of ap.lanes) {
        const paths = leg.paths[lane.index];
        for (const v of lane.vehicles) {
          const vis = visuals.get(v.id);
          if (!vis) continue;
          const path = paths[v.move];
          const pt = pointAlong(path, vis.pos);
          // Past the end of its path: it has driven off the screen.
          if (vis.pos > path.length || pt.y < -CAR_LEN - 2) continue;
          const world = rotatePoint(pt.x, pt.y, angle);
          use({
            id: v.id, move: v.move, vis, x: world.x, y: world.y,
            angle: Math.atan2(pt.dy, pt.dx) - Math.PI / 2 + angle,
            color: CAR_COLORS[v.id % CAR_COLORS.length],
          });
        }
      }
    }
  }

  function drawVehicles(ctx, sim, geo) {
    const blinkOn = Math.floor(sim.time * 2.5) % 2 === 0;
    eachCar(sim, geo, (car) => {
      ctx.save();
      ctx.translate(car.x, car.y);
      ctx.rotate(car.angle);
      drawCar(ctx, car.color, car.move !== 'T' && blinkOn ? car.move : null);
      ctx.restore();
    });
  }

  // ---------- Pedestrians (Stage 10) ----------
  // A pedestrian signal: a walking figure (WALK, white) or a raised hand
  // (DON'T WALK, orange; flashing during the clearance).
  function drawPedHead(ctx, x, y, state, blinkOn) {
    ctx.fillStyle = COLORS.headBody;
    roundedRect(ctx, x - 7, y - 7, 14, 14, 3);
    ctx.fill();
    if (state === 'walk') {
      ctx.strokeStyle = '#f8fafc';
      ctx.fillStyle = '#f8fafc';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y - 3.6, 1.6, 0, 2 * Math.PI); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x, y - 1.8); ctx.lineTo(x, y + 1.6);           // body
      ctx.moveTo(x, y + 1.6); ctx.lineTo(x - 2.4, y + 5);       // legs
      ctx.moveTo(x, y + 1.6); ctx.lineTo(x + 2.4, y + 5);
      ctx.moveTo(x - 2.6, y + 0.2); ctx.lineTo(x + 2.6, y - 1); // arms
      ctx.stroke();
    } else if (state === 'dw' || (state === 'fdw' && blinkOn)) {
      ctx.fillStyle = '#fb923c';
      roundedRect(ctx, x - 3.2, y - 3.5, 6.4, 7.5, 2); // palm
      ctx.fill();
    }
  }

  // Where every person is: waiting at the curb, or walking across.
  // Like eachCar, this is shared with the 3D view.
  function eachPerson(sim, geo, use) {
    if (!sim.peds) return;
    for (const c of Peds.CROSSWALKS) {
      const cw = sim.peds.crosswalks[c.id];
      const leg = geo.legs[c.id];
      const angle = ANGLE[c.id];
      const yMid = leg.crosswalkTop + CROSSWALK_W / 2;
      const xStart = { 1: leg.boxLeft - SIDEWALK / 2, '-1': leg.boxRight + SIDEWALK / 2 };
      const waitingAt = { 1: 0, '-1': 0 };
      for (const p of cw.people) {
        if (p.arrive > sim.time) continue;
        let x, y, walking = false;
        if (p.start === null || p.start > sim.time) {
          // Waiting on the corner, in a little cluster beside the crosswalk
          const k = waitingAt[p.dir]++;
          x = xStart[p.dir] - p.dir * (4 + (k % 3) * 8);
          y = yMid - 7 + Math.floor(k / 3) * 8;
        } else {
          const f = (sim.time - p.start) / cw.crossTime;
          if (f >= 1) continue;
          x = xStart[p.dir] + f * (xStart[-p.dir] - xStart[p.dir]);
          y = yMid + (p.dir === 1 ? -5 : 5); // keep right
          walking = true;
        }
        const pt = rotatePoint(x, y, angle);
        use({ id: p.id, x: pt.x, y: pt.y, walking, angle: angle - p.dir * Math.PI / 2, color: ['#a78bfa', '#2dd4bf', '#fbbf24', '#fb7185'][p.id % 4] });
      }
    }
  }

  function drawPedestrians(ctx, sim, geo, view, blinkOn) {
    if (!sim.peds) return;
    eachPerson(sim, geo, (p) => {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath(); ctx.arc(p.x + 1, p.y + 1, 4.8, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.8, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = '#fde68a';
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, 2 * Math.PI); ctx.fill();
    });
    for (const c of Peds.CROSSWALKS) {
      const leg = geo.legs[c.id];
      const angle = ANGLE[c.id];
      // One pedestrian signal at each end of the crosswalk, on the grass corner
      const state = view.peds && view.peds[c.id];
      if (state) {
        for (const x of [leg.boxLeft - SIDEWALK - 9, leg.boxRight + SIDEWALK + 9]) {
          const pt = rotatePoint(x, leg.crosswalkTop - 9, angle);
          drawPedHead(ctx, pt.x, pt.y, state, blinkOn);
        }
      }
    }
  }

  /*
   * Vehicle sensors (Stage 19): one loop in the pavement per lane, just before
   * the stop line. Real ones are coils of wire that notice a car's metal.
   * In each approach's own frame: { x, y, w, h, on }, on = a car is over it.
   */
  function sensors(ap, leg) {
    const LENGTH = 30;
    return ap.lanes.map((lane) => ({
      x: leg.laneX(lane.index) - LANE * 0.38, y: leg.stopY - LENGTH - 4, w: LANE * 0.76, h: LENGTH,
      on: lane.vehicles.some((v) => {
        const vis = visuals.get(v.id);
        return vis && vis.pos > -LENGTH - 4 && vis.pos < CAR_LEN - 4;
      }),
    }));
  }
  function drawSensors(ctx, list) {
    for (const q of list) {
      ctx.fillStyle = q.on ? 'rgba(34,211,238,0.45)' : 'rgba(0,0,0,0)';
      ctx.fillRect(q.x, q.y, q.w, q.h);
      ctx.strokeStyle = q.on ? SENSOR_ON : SENSOR_OFF;
      ctx.lineWidth = q.on ? 3 : 1.5;
      ctx.strokeRect(q.x, q.y, q.w, q.h);
    }
  }

  // Small label showing how many vehicles are queued on an approach, and
  // under it (if given) how long until that side gets its green.
  function drawQueueLabel(ctx, x, y, n, countdown) {
    const text = `Waiting ${n}`;
    if (countdown) {
      ctx.font = '600 12px system-ui, sans-serif';
      const w2 = Math.max(ctx.measureText(countdown).width, ctx.measureText(text).width) + 20;
      const cx = Math.min(SIZE - w2 / 2 - 4, Math.max(w2 / 2 + 4, x)); // keep it on the picture
      ctx.fillStyle = 'rgba(9,18,26,0.92)';
      roundedRect(ctx, cx - w2 / 2, y - 11, w2, 38, 10);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cx, y + 1);
      ctx.fillStyle = '#67e8f9';
      ctx.fillText(countdown, cx, y + 17);
      return;
    }
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 16;
    ctx.fillStyle = n > 0 ? 'rgba(9,18,26,0.92)' : 'rgba(9,18,26,0.66)';
    roundedRect(ctx, x - w / 2, y - 11, w, 22, 11);
    ctx.fill();
    ctx.fillStyle = n > 0 ? '#fff' : '#a9bdc8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
  }

  // Text box in the bottom-left corner: what each ring of the controller is doing.
  // view comes from Traffic.signalView (fixed-time or actuated).
  function drawBanner(ctx, view) {
    const names = { green: 'GREEN', yellow: 'YELLOW', allRed: 'ALL-RED' };
    const state = view;
    // With the math hidden, plain names ("North · straight") instead of "φ2 SB through".
    const plain = document.body.classList.contains('math-hidden');
    const SIDE = { N: 'North', E: 'East', S: 'South', W: 'West' };
    const phaseText = (p) => {
      if (!plain) return `φ${p} ${Signal.phaseLabel(p)}`;
      const ph = Signal.PHASES[p];
      return `${SIDE[ph.approach]} · ${ph.move === 'L' ? 'left' : 'straight'}`;
    };
    const street = state.barrier === 1 ? 'North–south street' : 'East–west street';

    ctx.fillStyle = 'rgba(9,18,26,0.88)';
    roundedRect(ctx, 10, SIZE - 84, plain ? 262 : 226, 74, 10);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#a9bdc8';
    ctx.font = '600 13px system-ui, sans-serif';
    const where = plain ? street : `Barrier ${state.barrier}`;
    ctx.fillText(view.actuated
      ? `${where} · ${plain ? 'sensors ·' : 'actuated · cycle'} ${state.timeInCycle.toFixed(0)} s`
      : `${where} · ${state.timeInCycle.toFixed(0)} of ${view.C.toFixed(0)} s`, 22, SIZE - 63);

    state.rings.forEach((r, k) => {
      const y = SIZE - 40 + k * 22;
      ctx.fillStyle = COLORS[r.interval === 'allRed' ? 'red' : r.interval];
      ctx.beginPath();
      ctx.arc(28, y - 5, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e9f4f8';
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.fillText(phaseText(r.phase), 42, y);
      ctx.font = '600 13px system-ui, sans-serif';
      // Fixed-time: seconds left. Actuated green: nobody knows the end yet, so
      // show how long it has been green (+12.3).
      // Resting sensor light: once someone else is waiting, the most seconds this green has left.
      const time = Number.isFinite(r.remaining) ? r.remaining.toFixed(1)
        : view.rest && !r.ready && Number.isFinite(r.maxLeft) ? `≤ ${Math.ceil(r.maxLeft)}` : `+${r.elapsed.toFixed(1)}`;
      ctx.fillText(`${names[r.interval]} ${time}`, plain ? 178 : 150, y);
    });
  }

  // ---------- Draw one complete frame ----------
  function render(ctx, scale, view, sim) {
    const geo = geometry(sim);
    const time = sim.time;
    const blinkOn = Math.floor(time * 2) % 2 === 0; // flashing arrow: on for 0.5 s, off for 0.5 s
    ctx.setTransform(scale, 0, 0, scale, 0, 0); // world units -> screen pixels
    drawGround(ctx, geo);

    const ind = {};
    for (const ap of sim.approaches) {
      const id = ap.approach.id;
      ind[id] = view.indications[id];
      inRotatedFrame(ctx, ANGLE[id], () => {
        drawLeg(ctx, geo.legs[id], ap.lanes, ind[id], blinkOn);
        if (view.actuated) drawSensors(ctx, sensors(ap, geo.legs[id]));
      });
    }

    drawVehicles(ctx, sim, geo); // after the markings, so cars sit on top of them
    drawPedestrians(ctx, sim, geo, view, blinkOn);
    if (view.night) { // after dark: a see-through dark blue sheet (the signals go on top)
      ctx.fillStyle = `rgba(8,15,40,${0.42 * view.night})`;
      ctx.fillRect(0, 0, SIZE, SIZE);
    }

    for (const ap of sim.approaches) {
      const approach = ap.approach;
      const leg = geo.legs[approach.id];
      const angle = ANGLE[approach.id];

      // Signal head sits on the driver's right, just before the stop bar.
      const head = rotatePoint(leg.boxLeft - 26, leg.stopY - 30, angle);
      drawSignalHead(ctx, head.x, head.y, ind[approach.id].ball);
      // With a protected left: an arrow head next to it, further from the road.
      if (ind[approach.id].arrow) {
        const arrowHead = rotatePoint(leg.boxLeft - 50, leg.stopY - 30, angle);
        drawArrowHead(ctx, arrowHead.x, arrowHead.y, ind[approach.id].arrow, blinkOn);
      }
    }
    drawLabels(ctx, view, sim, geo, (x, y) => ({ x, y }));
  }

  // The N/E/S/W badges, "Waiting" labels and the box in the corner. `where`
  // turns a spot on the ground (and a height above it) into a spot on the
  // canvas: no change for the flat view, the camera's job for the 3D view.
  function drawLabels(ctx, view, sim, geo, where) {
    for (const ap of sim.approaches) {
      const id = ap.approach.id;
      const leg = geo.legs[id];
      const b = rotatePoint(CENTER - (leg.nIn * LANE) / 2, 22, ANGLE[id]);
      const badge = where(b.x, b.y, 18);
      drawBadge(ctx, badge.x, badge.y, id);

      const q = rotatePoint(leg.boxLeft - 52, 64, ANGLE[id]);
      const label = where(q.x, q.y, 18);
      const n = Traffic.queueLength(ap, sim.time);
      const left = view.toGreen ? view.toGreen[id] : null;
      drawQueueLabel(ctx, label.x, label.y, n, n > 0 && left ? `green in ${view.actuated ? 'under ' : ''}${Math.ceil(left)} s` : '');
    }
    drawBanner(ctx, view);
  }

  // Just the roads and their markings, with plain white stop bars (for the 3D ground).
  function paintRoads(ctx, geo, sim) {
    drawGround(ctx, geo);
    for (const ap of sim.approaches) {
      const id = ap.approach.id;
      inRotatedFrame(ctx, ANGLE[id], () => drawLeg(ctx, geo.legs[id], ap.lanes, { ball: 'marking', arrow: null }, true));
    }
  }

  return {
    SIZE, TRAVEL_TIME, render, updateVehicles, clearVehicles,
    // Pieces the 3D view (draw3d.js) reuses
    parts: { LANE, SIDEWALK, CAR_LEN, CROSSWALK_W, COLORS, ANGLE, geometry, eachCar, eachPerson, paintRoads, drawLabels, sensors, SENSOR_ON },
  };
})();
