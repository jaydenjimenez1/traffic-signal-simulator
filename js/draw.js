/*
 * draw.js — paints the intersection on an HTML <canvas>.
 *
 * We draw in a pretend 600 x 600 "world". Whatever the real size of the
 * canvas on screen (a laptop or a phone), we scale that world to fit, so
 * every number below is in world units, not screen pixels.
 *
 * Canvas coordinates: x grows to the right, y grows DOWN. North is the top.
 *
 * Trick used here: we only describe ONE approach (the North one) and then
 * rotate it 90°, 180° and 270° around the center to get East, South, West.
 */
const Draw = (function () {
  const SIZE = 600;
  const CENTER = SIZE / 2;
  const LANE = 36;                      // width of one lane
  const ROAD_EDGE = CENTER - LANE;      // where the road starts (264)
  const SIDEWALK = 10;
  const CROSSWALK_W = 24;
  const STOP_GAP = 6;                   // gap between crosswalk and the box
  const STOP_Y = ROAD_EDGE - STOP_GAP - CROSSWALK_W - 8; // stop bar position

  const COLORS = {
    grass: '#dfe7d6',
    sidewalk: '#c8ccc4',
    road: '#454b52',
    marking: '#f4f4f2',
    centerLine: '#f2c230',
    green: '#22c55e',
    yellow: '#facc15',
    red: '#ef4444',
    lampOff: '#33383d',
    headBody: '#16191c',
  };

  // ---------- Vehicles ----------
  // Drawing sizes are in world units and are NOT to scale with the lanes.
  // The model doesn't use them; they only affect the animation.
  const CAR_LEN = 26;
  const CAR_W = 17;
  const CAR_SPACING = 34;   // front-to-front distance for stopped cars
  const SPEED = 55;         // cruising speed, world units per second
  const ACCEL = 24;         // how quickly a car speeds up after crossing
  const SPAWN_Y = -CAR_LEN - 10; // cars appear just off the top edge
  // How long a car takes to drive from where it appears to the stop line.
  // The model creates vehicles this many seconds before they arrive.
  const TRAVEL_TIME = (STOP_Y - SPAWN_Y) / SPEED;
  const CAR_COLORS = ['#3b82f6', '#f97316', '#e5e7eb', '#8b5cf6', '#14b8a6', '#64748b', '#ec4899', '#0ea5e9'];

  // On-screen state for each vehicle, keyed by vehicle id:
  // { pos: y of its front bumper (in the "North" frame), speed }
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

  // ---------- Background: grass, sidewalks, roads ----------
  function drawGround(ctx) {
    ctx.fillStyle = COLORS.grass;
    ctx.fillRect(0, 0, SIZE, SIZE);

    const roadWidth = 2 * LANE;
    ctx.fillStyle = COLORS.sidewalk;
    ctx.fillRect(ROAD_EDGE - SIDEWALK, 0, roadWidth + 2 * SIDEWALK, SIZE);
    ctx.fillRect(0, ROAD_EDGE - SIDEWALK, SIZE, roadWidth + 2 * SIDEWALK);

    ctx.fillStyle = COLORS.road;
    ctx.fillRect(ROAD_EDGE, 0, roadWidth, SIZE);
    ctx.fillRect(0, ROAD_EDGE, SIZE, roadWidth);
  }

  // A white lane arrow. Points down (toward the intersection) by default.
  function drawArrow(ctx, x, y, pointsUp) {
    ctx.save();
    ctx.translate(x, y);
    if (pointsUp) ctx.rotate(Math.PI);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillRect(-3, -26, 6, 26);
    ctx.beginPath();
    ctx.moveTo(-10, 0);
    ctx.lineTo(10, 0);
    ctx.lineTo(0, 16);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---------- Markings for one leg, drawn as if it were the North leg ----------
  // In the North leg, southbound cars use the left lane (x < CENTER), because
  // in the US we drive on the right: a driver heading south has west on their right.
  function drawLeg(ctx, indication) {
    // Double yellow center line
    ctx.fillStyle = COLORS.centerLine;
    ctx.fillRect(CENTER - 4, 0, 2.5, STOP_Y);
    ctx.fillRect(CENTER + 1.5, 0, 2.5, STOP_Y);

    // Crosswalk: bars running parallel to traffic ("continental" style)
    ctx.fillStyle = COLORS.marking;
    const cwTop = ROAD_EDGE - STOP_GAP - CROSSWALK_W;
    for (let x = ROAD_EDGE + 5; x < ROAD_EDGE + 2 * LANE - 5; x += 11) {
      ctx.fillRect(x, cwTop, 6, CROSSWALK_W);
    }

    // Lane arrows: approach lane points in, departure lane points out
    drawArrow(ctx, CENTER - LANE / 2, 120, false);
    drawArrow(ctx, CENTER + LANE / 2, 140, true);

    // Stop bar, tinted with the signal color so you can see the
    // indication at a glance. (Real stop bars are always white.)
    ctx.fillStyle = COLORS[indication];
    ctx.fillRect(ROAD_EDGE, STOP_Y, LANE, 6);
  }

  // ---------- A three-lamp signal head, always drawn upright ----------
  function drawSignalHead(ctx, cx, cy, indication) {
    ctx.fillStyle = COLORS.headBody;
    roundedRect(ctx, cx - 11, cy - 28, 22, 56, 6);
    ctx.fill();

    const lamps = [
      { color: 'red', dy: -17 },
      { color: 'yellow', dy: 0 },
      { color: 'green', dy: 17 },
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
      ctx.arc(cx, cy + lamp.dy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // A small round badge with the approach letter, at the far end of the lane.
  function drawBadge(ctx, x, y, text) {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1f2937';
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
   *   - its slot in the line of waiting cars.
   * After crossing, it speeds up and drives off.
   */
  function updateVehicles(sim, dt) {
    if (dt <= 0) return; // paused
    const stillExists = new Set();

    for (const ap of sim.approaches) {
      let carsAhead = 0; // cars ahead that haven't crossed yet
      for (const v of ap.vehicles) {
        stillExists.add(v.id);
        let vis = visuals.get(v.id);

        if (v.depart === null) {
          const freePos = STOP_Y - (v.arrive - sim.time) * SPEED;
          const slotPos = STOP_Y - carsAhead * CAR_SPACING;
          const target = Math.min(freePos, slotPos);
          carsAhead++;
          if (!vis) {
            visuals.set(v.id, { pos: target, speed: SPEED });
            continue;
          }
          // Move toward the target, no faster than cruising speed, never backward.
          const newPos = Math.max(vis.pos, Math.min(target, vis.pos + SPEED * dt));
          vis.speed = (newPos - vis.pos) / dt;
          vis.pos = newPos;
        } else {
          if (!vis) { vis = { pos: STOP_Y, speed: SPEED }; visuals.set(v.id, vis); }
          vis.speed = Math.min(SPEED, vis.speed + ACCEL * dt);
          vis.pos += vis.speed * dt;
        }
      }
    }
    // Forget cars the model has removed.
    for (const id of visuals.keys()) if (!stillExists.has(id)) visuals.delete(id);
  }

  function clearVehicles() {
    visuals.clear();
  }

  // Draw one car, in the North frame, travelling down (south).
  function drawCar(ctx, frontY, color) {
    const x = CENTER - LANE / 2 - CAR_W / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; // shadow
    roundedRect(ctx, x + 1.5, frontY - CAR_LEN + 2, CAR_W, CAR_LEN, 4);
    ctx.fill();
    ctx.fillStyle = color;
    roundedRect(ctx, x, frontY - CAR_LEN, CAR_W, CAR_LEN, 4);
    ctx.fill();
    ctx.fillStyle = 'rgba(15,23,42,0.75)'; // windshield (front) and rear window
    ctx.fillRect(x + 2.5, frontY - 9, CAR_W - 5, 5);
    ctx.fillRect(x + 3, frontY - CAR_LEN + 3, CAR_W - 6, 3);
  }

  function drawVehicles(ctx, sim) {
    for (const ap of sim.approaches) {
      inRotatedFrame(ctx, ANGLE[ap.approach.id], () => {
        for (const v of ap.vehicles) {
          const vis = visuals.get(v.id);
          if (!vis || vis.pos < -2 || vis.pos - CAR_LEN > SIZE) continue; // off screen
          drawCar(ctx, vis.pos, CAR_COLORS[v.id % CAR_COLORS.length]);
        }
      });
    }
  }

  // Small label showing how many vehicles are queued on an approach.
  function drawQueueLabel(ctx, x, y, n) {
    const text = `Queue ${n}`;
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 16;
    ctx.fillStyle = n > 0 ? 'rgba(17,24,39,0.85)' : 'rgba(255,255,255,0.85)';
    roundedRect(ctx, x - w / 2, y - 11, w, 22, 11);
    ctx.fill();
    ctx.fillStyle = n > 0 ? '#fff' : '#374151';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
  }

  // Text box in the bottom-left corner describing what the signal is doing.
  function drawBanner(ctx, phases, state) {
    const names = { green: 'GREEN', yellow: 'YELLOW', allRed: 'ALL-RED' };
    const colorKey = state.interval === 'allRed' ? 'red' : state.interval;
    const phase = phases[state.phaseIndex];

    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    roundedRect(ctx, 12, SIZE - 74, 214, 62, 10);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#4b5563';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.fillText(`Phase ${state.phaseIndex + 1} · ${phase.label}`, 26, SIZE - 50);

    ctx.fillStyle = COLORS[colorKey];
    ctx.beginPath();
    ctx.arc(32, SIZE - 30, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#111827';
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.fillText(`${names[state.interval]}  ${state.remaining.toFixed(1)} s`, 46, SIZE - 24);
  }

  // ---------- Draw one complete frame ----------
  function render(ctx, scale, phases, state, sim) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0); // world units -> screen pixels
    drawGround(ctx);

    for (const approach of Signal.APPROACHES) {
      const indication = Signal.indicationFor(approach, state);
      inRotatedFrame(ctx, ANGLE[approach.id], () => drawLeg(ctx, indication));
    }

    drawVehicles(ctx, sim); // after the markings, so cars sit on top of them

    for (const ap of sim.approaches) {
      const approach = ap.approach;
      const indication = Signal.indicationFor(approach, state);
      const angle = ANGLE[approach.id];

      // Signal head sits on the driver's right, just before the stop bar.
      const head = rotatePoint(ROAD_EDGE - 34, STOP_Y - 30, angle);
      drawSignalHead(ctx, head.x, head.y, indication);

      const badge = rotatePoint(CENTER - LANE / 2, 26, angle);
      drawBadge(ctx, badge.x, badge.y, approach.id);

      const label = rotatePoint(ROAD_EDGE - 50, 60, angle);
      drawQueueLabel(ctx, label.x, label.y, Traffic.queueLength(ap, sim.time));
    }

    drawBanner(ctx, phases, state);
  }

  return { SIZE, TRAVEL_TIME, render, updateVehicles, clearVehicles };
})();
