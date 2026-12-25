# Traffic Signal Timing Simulator

An interactive, browser-based simulator of a fixed-time or actuated traffic signal at a four-way intersection.
Set the signal timing and traffic volumes, watch vehicles queue and discharge, and see capacity,
v/c ratio, control delay, level of service, and cycle failures update live. A **Suggest timing**
button applies Webster's method, shows every step of the calculation, and compares the result
with your timing on identical random traffic.

**Live demo:** https://jaydenjimenez1.github.io/traffic-signal-simulator/

Built by Jayden Jimenez, civil engineering student (transportation).

![Preview: a four-way intersection in 3D, with cars waiting at the lights](preview.png)

## Features

- One-click **Try this** demos on the simulator and ramp pages: a badly timed rush hour and its fix, a red light at 3 AM with and
  without sensors, and a cash toll line backing up. A link can open one: `index.html?try=rush`, `index.html?try=night`,
  `ramp.html?try=cash`, `ramp.html?try=jam`, `ramp.html?try=exit`
- Plain-English pages with a short “How to use this page” guide. A **Show the math** switch in the header reveals every
  formula, symbol and HCM number; the page remembers your choice. With the math off, movements and lanes have plain
  names (“North side · left turn”, “Straight + right”) instead of engineering codes (φ5, SB, LTR, v/c)
- A dark, control-room look on every page, with glowing 3D city models
- 3D animated intersection you can turn and zoom (hand-written WebGL, no libraries), or a flat top-down view
- An 8-phase NEMA ring-and-barrier signal (green, yellow, all-red)
- A sensor light that rests in green until a car or push button at a red starts a countdown; sensors in the road light up
  under cars, and each waiting side shows how long until its green
- A day clock: traffic rises and falls over 24 hours, the light switches between five timing plans, and it gets dark at night
- Fixed-time or actuated control: minimum and maximum greens, passage time, gap-out, max-out,
  skipped left-turn phases, a "what actually happened" strip, and a fixed-time vs actuated comparison
- Pedestrians at four crosswalks: WALK / flashing DON'T WALK signals, pedestrian minimum green,
  push-button calls in actuated mode, and measured vs HCM pedestrian delay and LOS
- Yellow and all-red from the ITE formulas (speed limit, grade, street width), with a button to apply them
- Permitted, protected, or protected + permitted (flashing yellow arrow) left turns, leading or lagging
- 1–4 lanes per approach, left/through/right volumes, lane groups, and cars that turn along curved paths
- Permitted left turns that wait for a gap in oncoming traffic, with sneakers at the end of green
  (but never into a still-moving oncoming stream, the "yellow trap")
- HCM-style adjusted saturation flow per lane group: lane utilization and turning factors
- Poisson (random) vehicle arrivals per movement, in veh/h
- Queue discharge at a saturation flow rate, with start-up lost time and use of the yellow
- Live performance per lane group: queue, measured delay, HCM control delay, capacity, v/c, LOS A–F, cycle failures
- Webster's optimum cycle length and green split for ring-and-barrier timing (critical ring per barrier),
  explained step by step, with a before/after comparison
- A traffic level slider (25–250%) that scales every volume at once, and shows how far your timing can go
- "Most cars per hour": tries every cycle length, charts cars per hour against delay, marks the least-delay
  and most-cars cycles, applies one with a click, and checks them in the simulation
- A [toll ramp and ramp meter page](ramp.html): a freeway exit, then an Orlando-style on-ramp with a toll plaza (a cash lane where cars stop and an E-PASS lane where they don't, or
  all-electronic) and a long merge lane graded with the HCM merge density, in the Cell Transmission Model with merge capacity,
  capacity drop, ramp storage and spillback; no meter, fixed-rate or responsive metering with queue override;
  a 3D view of the merge, the toll plaza or the whole freeway (or a flat view), charts over time, speed heatmaps, and your meter compared with no meter
- A [corridor coordination page](corridor.html): 2–6 signals on one street with a common cycle and offsets, green waves
  in either direction or the best for both, progression bandwidth, a time-space diagram with car paths and green bands,
  a 3D street view where you can ride along with a car (or a flat view), and your offsets compared with no coordination
- A ring-and-barrier diagram and a per-approach timing diagram with a live cursor
- Every formula shown with your numbers plugged in and every variable defined
- [Automated tests](tests/) that check the math against hand-calculated values
- Works on laptop and phone; plain HTML, CSS and JavaScript with no build step

## Run it locally

The page loads several JavaScript files, so serve the folder with a local web server instead
of double-clicking `index.html`:

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765. The tests are at http://localhost:8765/tests/.

## Project structure

| File | Purpose |
|---|---|
| `index.html` | The simulator page |
| `ramp.html` | The toll ramp and ramp meter page |
| `corridor.html` | The corridor coordination page |
| `about.html` | What the model covers, its assumptions and limitations, formulas, references |
| `css/style.css` | All styling: one set of colors, type and spacing for every page, on laptop and phone |
| `js/signal.js` | Ring-and-barrier signal timing: phase order, barriers, cycle length, what each approach sees at time t |
| `js/traffic.js` | Traffic model: arrivals, lane choice, queues, discharge, gap acceptance, delay, cycle failures |
| `js/performance.js` | HCM formulas: capacity, v/c, uniform and incremental delay, LOS |
| `js/lanes.js` | Lane layout, lane groups, turning and lane-utilization factors, left-turn capacity (protected, permitted, both) |
| `js/pedestrians.js` | ITE yellow and all-red, pedestrian timing (WALK, FDW, minimum green), pedestrian delay, and pedestrians in the simulation |
| `js/actuated.js` | Actuated control: expected-green formulas and the controller (gap-out, max-out, skips, resting in green) |
| `js/daytime.js` | Time of day: hourly traffic, rush-hour direction, and the timing plan for each part of the day |
| `js/webster.js` | Webster's method: flow ratios, lost time, optimum cycle, green split |
| `js/throughput.js` | Most cars per hour: capacity multiple, a sweep over cycle lengths, and a simulation check |
| `js/ramp.js` | Toll ramp: toll plaza capacity, merge density, freeway capacity, flow–density diagram, Cell Transmission Model, exit, merge, meter rates, ramp queue |
| `js/ramp-app.js` | The ramp page: inputs, animation, charts, heatmaps and formulas |
| `js/corridor.js` | Corridor coordination: travel times, offsets, bandwidth, offset search, car simulation |
| `js/show-math.js` | The “Show the math” switch shared by the three simulator pages |
| `js/try-this.js` | The “Try this” demo buttons shared by the simulator and ramp pages |
| `preview.png` | The picture LinkedIn and others show when someone shares a link to the site |
| `js/corridor-app.js` | The corridor page: street view, time-space diagram, inputs and formulas |
| `js/draw.js` | Flat (top-down) drawing and car animation |
| `js/scene3d.js` | The shared 3D tools in plain WebGL: shapes, light and shadows, camera, dragging and zooming |
| `js/draw3d.js` | The intersection in 3D: the same cars, signals and people as the flat view |
| `js/ramp3d.js` | The freeway, toll plaza and merge lane in 3D: turns the flow model into cars by counting them |
| `js/corridor3d.js` | The corridor street in 3D: lined-up cars, green waves on the road, the follow camera |
| `js/app.js` | Connects inputs, the simulation clock and the display |
| `tests/` | Test runner, hand-calculated tests, and the results page |

The math files (`signal`, `traffic`, `performance`, `lanes`, `pedestrians`, `actuated`, `webster`, `daytime`, `throughput`, `ramp`, `corridor`) never touch the screen,
which keeps them easy to test.

## Assumptions

A fixed lane layout (L | T … | TR), a standard ring-and-barrier layout (fixed-time, or a simple actuated
controller with stop-line detectors),
a point queue, constant headways, an isolated intersection with random arrivals, and pedestrians that
cars don't yet yield to. The ramp page treats traffic as a fluid with one stream for all lanes, no off-ramps,
and a breakdown that happens as soon as demand passes capacity. The corridor page uses point queues, one lane each
way, through traffic only and a single progression speed. See the
[About page](about.html) for the full list and the limitations.

## References

- Transportation Research Board, *Highway Capacity Manual*, 7th ed., 2022
- F. V. Webster, *Traffic Signal Settings*, Road Research Technical Paper No. 39, 1958
- NEMA TS 2, *Traffic Controller Assemblies* (ring-and-barrier phasing)
- FHWA, *Manual on Uniform Traffic Control Devices*, 11th ed., 2023
