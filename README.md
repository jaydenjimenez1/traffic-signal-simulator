# Traffic Signal Timing Simulator

An interactive, browser-based simulator of a fixed-time traffic signal at a four-way intersection.
Set the signal timing and traffic volumes, watch vehicles queue and discharge, and see capacity,
v/c ratio, control delay, level of service, and cycle failures update live. A **Suggest timing**
button applies Webster's method, shows every step of the calculation, and compares the result
with your timing on identical random traffic.

**Live demo:** https://jaydenjimenez1.github.io/traffic-signal-simulator/

Built by Jayden Jimenez, civil engineering student (transportation).

## Features

- Top-down animated intersection with a two-phase signal (green, yellow, all-red)
- 1–4 lanes per approach, left/through/right volumes, lane groups, and cars that turn along curved paths
- Permitted left turns that wait for a gap in oncoming traffic, with sneakers at the end of green
- HCM-style adjusted saturation flow per lane group: lane utilization and turning factors
- Poisson (random) vehicle arrivals per movement, in veh/h
- Queue discharge at a saturation flow rate, with start-up lost time and use of the yellow
- Live performance per lane group: queue, measured delay, HCM control delay, capacity, v/c, LOS A–F, cycle failures
- Webster's optimum cycle length and green split, explained step by step, with a before/after comparison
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
| `about.html` | What the model covers, its assumptions and limitations, formulas, references |
| `css/style.css` | All styling (responsive layout) |
| `js/signal.js` | Signal timing: cycle length, which interval is showing at time t |
| `js/traffic.js` | Traffic model: arrivals, lane choice, queues, discharge, gap acceptance, delay, cycle failures |
| `js/performance.js` | HCM formulas: capacity, v/c, uniform and incremental delay, LOS |
| `js/lanes.js` | Lane layout, lane groups, turning and lane-utilization factors, permitted left turns |
| `js/webster.js` | Webster's method: flow ratios, lost time, optimum cycle, green split |
| `js/draw.js` | Canvas drawing and car animation |
| `js/app.js` | Connects inputs, the simulation clock and the display |
| `tests/` | Test runner, hand-calculated tests, and the results page |

The math files (`signal`, `traffic`, `performance`, `lanes`, `webster`) never touch the screen,
which keeps them easy to test.

## Assumptions

A fixed lane layout (L | T … | TR), permitted left turns only, a point queue, constant
headways, an isolated intersection with random arrivals, and no pedestrians. See the
[About page](about.html) for the full list and the limitations.

## References

- Transportation Research Board, *Highway Capacity Manual*, 7th ed., 2022
- F. V. Webster, *Traffic Signal Settings*, Road Research Technical Paper No. 39, 1958
- FHWA, *Manual on Uniform Traffic Control Devices*, 11th ed., 2023
