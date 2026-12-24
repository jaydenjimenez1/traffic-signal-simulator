/*
 * daytime.js — Stage 19: how traffic changes through a weekday, and which
 * timing plan the light runs at each time.
 *
 * Traffic: PROFILE gives the traffic at each hour as a share of the busiest
 * hour (5 PM = 1.00). Between hours we draw a straight line. The shape (quiet
 * night, two rush hours, steady midday) is a typical weekday pattern made up
 * for this simulator, not a count from a real street.
 *
 * Direction: in the morning more people drive toward downtown (here: south and
 * east), in the evening back home (north and west).
 *
 *   volume now = busiest-hour volume × share(hour) × direction(side, hour)
 *
 * Plans: real signals switch between a few stored timing plans by the clock
 * ("time-of-day plans"). Each plan here is Webster's method applied to the
 * highest volumes inside its hours.
 */
const Daytime = (function () {
  //                12a   1    2    3    4    5    6    7    8    9   10   11
  const PROFILE = [0.08, 0.05, 0.04, 0.05, 0.10, 0.28, 0.60, 0.92, 0.90, 0.64, 0.58, 0.64,
  //                12p   1    2    3    4    5    6    7    8    9   10   11
                    0.72, 0.70, 0.74, 0.86, 0.96, 1.00, 0.80, 0.58, 0.44, 0.34, 0.22, 0.14];
  const TILT = 0.2; // at the height of a rush hour: 20 % more one way, 20 % less the other

  // In time order. `from` and `to` are hours; Overnight wraps past midnight.
  const PERIODS = [
    { id: 'night', name: 'Overnight', from: 22, to: 6 },
    { id: 'am', name: 'Morning rush', from: 6, to: 9.5 },
    { id: 'mid', name: 'Midday', from: 9.5, to: 15.5 },
    { id: 'pm', name: 'Evening rush', from: 15.5, to: 19 },
    { id: 'eve', name: 'Evening', from: 19, to: 22 },
  ];

  const wrap = (h) => ((h % 24) + 24) % 24;

  // Share of the busiest hour's traffic at a clock time (hours, 0–24)
  function share(hour) {
    const h = wrap(hour), i = Math.floor(h), f = h - i;
    return PROFILE[i] * (1 - f) + PROFILE[(i + 1) % 24] * f;
  }

  // 0 away from a rush hour, 1 at its peak: a triangle 2 hours wide each way
  const bump = (h, peak) => Math.max(0, 1 - Math.abs(h - peak) / 2);
  // Cars on the north and west sides head south and east: toward downtown.
  function direction(side, hour) {
    const h = wrap(hour);
    const lean = TILT * (bump(h, 8) - bump(h, 17));
    return side === 'N' || side === 'W' ? 1 + lean : 1 - lean;
  }

  // Volumes at a clock time. `base` = busiest-hour volumes { N: {lanes, L, T, R}, ... }
  function demandAt(base, hour) {
    const out = {};
    for (const id of Object.keys(base)) {
      const k = share(hour) * direction(id, hour);
      out[id] = { lanes: base[id].lanes };
      for (const m of ['L', 'T', 'R']) out[id][m] = Math.round(base[id][m] * k);
    }
    return out;
  }
  function total(demand) {
    return Object.values(demand).reduce((n, d) => n + d.L + d.T + d.R, 0);
  }

  function periodAt(hour) {
    const h = wrap(hour);
    return PERIODS.find((p) => (p.from < p.to ? h >= p.from && h < p.to : h >= p.from || h < p.to));
  }

  // The highest volume of every movement inside a period (checked every 15 min)
  function designDemand(base, period) {
    const out = demandAt(base, period.from);
    const length = wrap(period.to - period.from);
    for (let x = 0.25; x <= length + 1e-9; x += 0.25) {
      const d = demandAt(base, period.from + x);
      for (const id of Object.keys(out)) for (const m of ['L', 'T', 'R']) out[id][m] = Math.max(out[id][m], d[id][m]);
    }
    return out;
  }

  /*
   * Greens for a period: { 1: G1, ... }. A timer light uses Webster's greens.
   * A sensor light needs room to stretch when a long line shows up, so its
   * LONGEST greens are 1.5 × those (a common rule of thumb), 15 to 60 s. It holds
   * the green for people crossing by itself, so their time isn't added here.
   */
  function planGreens(settings, base, period) {
    const act = settings.control === 'actuated';
    const fixed = { ...settings, control: 'fixed', demand: designDemand(base, period), peds: act ? null : settings.peds };
    const timing = Webster.suggest(fixed).finalTiming;
    const out = {};
    for (const p of Object.keys(timing)) {
      const G = timing[p].green;
      const low = Signal.PHASES[p].move === 'T' ? 15 : 8;
      out[p] = act ? Math.min(60, Math.max(low, Math.round(1.5 * G))) : G;
    }
    return out;
  }

  // 0 = full daylight, 1 = night. Sunrise around 6:30, sunset around 7 PM.
  function darkness(hour) {
    const h = wrap(hour);
    const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));
    return h < 12 ? 1 - ramp(h, 5.5, 7.25) : ramp(h, 18.25, 20);
  }

  // 17.5 → "5:30 PM"
  function clock(hour) {
    const mins = Math.floor(wrap(hour) * 60 + 1e-6) % 1440;
    const h = Math.floor(mins / 60), m = String(mins % 60).padStart(2, '0');
    return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
  }

  return { PROFILE, PERIODS, share, direction, demandAt, total, periodAt, designDemand, planGreens, darkness, clock };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Daytime;
