# telemetry-sim

> **Real-time 2D/3D Vehicle Telemetry & Dynamics Simulator** — 100% client-side in TypeScript, MapLibre GL, and Three.js (zero backend, zero API keys). Online maps come from third parties, see [Privacy](#privacy).

![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-WebGL-000000?logo=threedotjs&logoColor=white)
![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-3D_DEM-396CB2)
![CI](https://github.com/daniel-af25/telemetry-sim/actions/workflows/ci.yml/badge.svg)

**telemetry-sim** ingests **LABSIS v2.2** CSV driving logs recorded at 5 Hz, reconstructs 4-wheel vehicle dynamics, ENU kinematics, and driving skill scores inside a Web Worker with a dependency-free physics core, and renders synchronized 2D/3D telemetry visualizations directly in the browser.

**Try it: https://daniel-af25.github.io/telemetry-sim/** and click **Try an example** (on a computer; no circuit board or file needed).

---

## Preview

### Live 60 FPS Demo (3D Map, Vehicle Physics & HUD)

https://github.com/user-attachments/assets/06fbfd61-6547-4625-a162-fbc65d86253c

### Engineering Lab Views

| 3D Isometric Engineering Lab | 2D Top-Down Engineering Lab |
| :---: | :---: |
| ![3D Isometric Lab](docs/3d_view_car.png) | ![2D Top-Down Lab](docs/top_down_view_Car.png) |

---

## Key Features

| Area | Capabilities |
| :--- | :--- |
| **Physics Core (ISO 8855 / SI)** | LABSIS v2.2 (`labsis_v22_export`, 33 columns, 5 Hz) CSV parser with timeline repair and sensor checks, anti-ramp MPU6050 calibration with road-slope estimation, dynamic Kamm v2.2 friction circle, 4-wheel load transfer (`Fz`, `Fx`, `Fy`, `yawMoment`) with strict mass conservation (`∑Fz = m·g`), Block C low-speed steering, 7-category incident clustering, and 5 Driving Skill Pillars (`A+`–`D`). |
| **Off-Main-Thread Processing** | Dedicated Web Worker with lazy-loaded 25,374-vehicle catalog (`< 5 ms` token search), a new request replacing the previous one, zero-copy `TypedArray` SoA transfers (`TelemetryTrackSoA`), and 60+ FPS Fritsch-Carlson monotone Hermite + shortest-angle interpolation. |
| **Interactive 2D/3D Map & 3D Car** | 3 free zero-key basemaps (**Dark 3D** CARTO Dark Matter, **Satellite** Esri World Imagery, **Vector** OpenFreeMap Liberty) + a plain **offline map** that makes no requests, chosen by hand or used when the online maps do not answer, AWS Terrarium 3D DEM + hillshade, OpenFreeMap 3D extruded buildings, 24-bin `RdYlGn_r` Telemetry Ribbon, dashed tunnel dead-reckoning (`C0` loop-closed), and a Three.js articulated 3D car model (see [3D Car Models](#3d-car-models)) aligned to the 4-wheel DEM terrain slope (steering, wheel spin `∫(u/R)dt`, `1×–6×` suspension roll/pitch, `Fz` arrows, grip discs, and dynamic acceleration vectors). |
| **Re-grade with Other Limits** | Judges the same recorded drive again (nothing is simulated) when changing **surface grip (`μ`)** (Dry / Wet / Ice presets), **payload mass (kg)**, **Kamm envelope mode** (Road vs. Competition), or the **car** (25k catalog autocomplete), which replaces the CSV car. Playback, recording, camera, chart and incident selection stay as they are. The calibration method (LABSIS compensation or raw recalibration) is chosen below the trip summary, and the active one is shown in the data-quality section. |
| **Data Quality** | One conclusion on how far a trip can be trusted, with its reasons, every number behind it, and the doubtful sections marked on the map (see [Data quality panel](#data-quality-panel)). |
| **Black Box Incident Replay (`0.25×`)** | Collapsible incident list ordered by severity (`points DESC, excessRatio DESC`), unified Pillar/Category filter, numbered Canvas pins on the map, and 1-click **Black Box Jump** (`t - 3.0 s`, `0.25×` slow-motion, Chase camera, `[t - 3 s, t + 2 s]` timeline highlight). |
| **HiDPI Telemetry HUD** | Collapsible bottom deck featuring a **Dual Asymmetric G-G Diagram** (dashed safety envelope + physical `μ` circle + 2.0 s trail + edge clamp), **4-wheel `Fz` load bars** (`kN`, estimated `%` grip and `LIFT!` alert), **5 Driving Skill Pillars** with the score and its [margin of error](#margin-of-error) (marked provisional, with the reason, when the trip has no score), live KPIs, and dynamic **extra-channel sparklines**. |
| **Live Engineering Lab (`Lab 2D/3D`)** | Full-viewport engineering mode toggled from the top bar — switches live between a **2D Top-Down Lab** (Canvas HiDPI scaled car, tyre force vectors, grip discs, clickable time-series scrub, mini ENU map, G-G, `Fz` bars, input bars) and a **3D Isometric/Perspective Lab** (Three.js true orthographic isometric default, `coolwarm` suspension struts, spinning wheels, orbit/zoom, Chase lock, and HUD). |
| **Ghost Car** | A second trip on the same road, as a translucent car with its own model, with the time and speed difference at each place, a clickable chart along the shared road and both scores (see [Ghost Car](#ghost-car)). |
| **Margin to the Limit** | The highest speed the car could hold along the recorded route with the chosen grip, load, mode or car, as a map color, a chart, a table of corners and a simulated ghost car. A safety margin, never a recommended speed (see [Margin to the Limit](#margin-to-the-limit)). |
| **Trip Comparison** | Two to six trips side by side: score, pillars and incidents in total, and time, speed and grip on each corner and straight of the road they share (see [Trip Comparison](#trip-comparison)). |
| **Saved Trips** | Trips are saved in the browser when you ask, and open again without the CSV, as the main trip or as the ghost (see [Saved Trips](#saved-trips)). |
| **Trip Report** | A report of one or two A4 pages to print, save as PDF or share as one offline file, without the start and end of the route (see [Trip Report](#trip-report)). |
| **Video Export** | Native 30 FPS **WebM video recorder** with embedded telemetry HUD watermark. |

---

## Example Trip

**Try an example** on the start screen opens a **made-up trip**. Nobody drove it: a [virtual driver and a virtual circuit board](#virtual-trips) went round the Algarve International Circuit (Autódromo Internacional do Algarve). The top bar, the names of trip, driver and car, the report and the video say so. While an example is open, **Made-up trip** in the tab **Trip** adds the other one as a ghost or opens it.

| Example | Driver | Laps | Length | Time | Score | Incidents |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `made-up-trip-algarve-brisk.csv` (the button) | brisk | 3 | 13.87 km | 13 min 31 s | 88 (A) | 11 |
| `made-up-trip-algarve-calm.csv` | calm | 1 | 4.62 km | 8 min 20 s | 100 (A+) | 0 |

- **It is not a typical result.** The brisk trip was chosen from eight that differ only in their random numbers. They score 81 to 88 with 11 to 36 incidents, and the chosen one has the best score, the fewest incidents and the most real ones. `node scripts/buildDemoTrip.ts seeds` lists them.
- **Most of its incidents are measurement errors.** In only 4 of the 11 did the true motion pass a limit. In the others the driver cornered or braked close to it, and the sensor read too much, as [the study](docs/VIRTUAL_STUDY.md) explains.
- **Grip:** the driver had 1.05, an assumption for the asphalt of a race track. The app scores the trip with its normal 0.95. The limits for accelerating, braking and cornering, and so the score, are the same with both.
- **Track:** shape © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [relation 7509968](https://www.openstreetmap.org/relation/7509968), downloaded on 22 December 2026, under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). It is in `data/algarve-circuit.json`, which stays under that license. The heights come from the same [terrain tiles](https://registry.opendata.aws/terrain-tiles/) as the 3D map, smoothed over about 140 m. They are not a survey of the track.
- **Files:** `npm run build:demo` makes both without internet, always with the same bytes, and a test compares them.

---

## Privacy

- **The CSV stays on the device.** It is read and processed in the browser and never uploaded.
- **Online maps reveal the area on screen.** Their tiles are requested straight from the providers, who see which area is viewed, together with the IP address. After a trip is loaded, that is the area of the trip.

| Map | Providers that receive requests |
| :--- | :--- |
| **Dark 3D** | CARTO; OpenFreeMap (buildings); Amazon S3 (terrain) |
| **Satellite** | Esri; OpenFreeMap (labels and buildings); Amazon S3 (terrain) |
| **Vector** | OpenFreeMap; Amazon S3 (terrain) |
| **Offline** | none |

To keep the area private, choose **Offline** in the top bar before loading the trip. The app starts with **Dark 3D** over the whole of mainland Portugal after every reload, or with **Offline** when the browser has no network. A slow online map is kept: when none of its tiles has arrived for 5 s, a notice offers the offline map. The app changes to it by itself only without a connection: when the map's style cannot be fetched or takes more than 5 s, or when every tile fails before the first one is shown. If the connection is lost later, the loaded part of the map stays. Choose an online map to try again.

---

## Supported Input and Data Quality

Only the **LABSIS v2.2 CSV export recorded at 5 Hz** is supported. Other formats and sample rates, files without the required columns and files without a single valid row are refused with a message, and the trip on screen stays loaded.

A trip that is accepted always plays back. The app repairs and reports what it can:

- **Time:** repeated, backward and missing timestamps are placed between their neighbours, so the timeline is strictly increasing and no row is dropped. A recording gap stays where it is: each row is placed on the side of it that its own time indicates.
- **Speed:** without a GPS fix the speed is unknown, not zero. It is estimated from the speeds before and after, and marked `Speed (est.)`; a report pause of up to 2 s within such a section does not split it. An estimate with a measured speed on only one side adds no moving time and no distance. No estimate is used to work out road slope or calibration from the change in speed.
- **Distance:** the summary and the track share one definition: the length of the drawn path, over rows at 2 km/h or more. Nothing is added across a recording gap, or for an estimate with a measured speed on only one side, which does not move the car either. A GPS fix that only a speed over 260 km/h could reach is ignored by the path, the heading and the incident pins, and so is the rest of its displaced section when the car was driving for at most 150 of its fixes (30 s). What was driven before the first fix ends at it, turned to the first GPS heading.
- **Rejected rows:** incomplete lines, text in numeric cells and sensor spikes are counted by reason.

There is **no overall score** when the data cannot support one: more than 1% of the rows have a missing, dead (0 g), frozen or rejected IMU reading, or the GPS time stops advancing or is missing for more than 25 rows (5 s) and that stop cannot be bridged. A stop is bridged when it lasts up to 60 s, has a readable time on both sides, and the recorded rows fill at least 80% of it. Nothing is invented for it: the position stays unknown, the speed is estimated, and those seconds do not count as measured driving. Missing times before the first one are accepted while at least half of the file has them. The 120 s of movement a score needs counts only rows with a measured speed. The trip summary and the HUD name every missing condition, and the pillars are then marked provisional.

The load, slip and grip use of each wheel are **estimates** from a model of the whole car, not measurements.

### Data quality panel

**DATA QUALITY** in the side panel gives one conclusion, with up to three reasons, the most important first. **Details** lists the rest: rows, repaired times, GPS coverage and outages, dropped positions, estimated speed, recording gaps, IMU faults, measured moving time, samples, calibration, slope, and where the values of the car came from.

| Conclusion | When |
| :--- | :--- |
| **Not enough to compare** | The trip has no score. |
| **Usable with reservations** | There is a score, and at least one limit below is passed. |
| **Good** | Otherwise. |

| Reservation | Limit |
| :--- | :--- |
| Rows without a measured GPS position | more than 5% |
| One GPS outage, one recording gap, or both in a row | longer than 30 s |
| Recording gaps together | more than 5% of the trip |
| Rows with an estimated speed, when the GPS coverage is not already a reason | more than 5% |
| Rows without a trustworthy IMU reading | 25 or more (5 s) |
| Rejected rows | more than 1% |
| Repaired times | more than 5% of the rows |
| Calibration | it has a warning |
| Curb mass, power, payload or tyres | a default value is used |

**These limits are choices and have not been validated** with labelled drives. The geometry is estimated for every car, so it is listed but never lowers the conclusion. Default tyres do: across the catalog, the default size moves the limits by 4% in the median and by up to 16%. The slope is listed too, but no score uses it. The conclusion never changes a score.

While the GPS time stands still, the position is an old one and counts as not measured. A recording gap over 2 s splits a GPS outage in two in the list, but the 30 s limit counts the outage and the gap together.

**Highlight on map** marks every section with estimated or missing data: a pink band where data was estimated, a dashed line across a recording gap, and a dot where each section starts. **Go to longest** jumps to the longest one. The ghost has its own conclusion in its section, and a saved trip gets one when it is opened.

---

## Road Slope

The recorded slope comes from the tilt of the board, so a tilted board or a tare on a hill shifts it. After a trip loads, the app compares it with terrain heights (the Terrarium tiles of the 3D map, at zoom 13, at most 48 per trip) and takes the shift out of the value it shows. The shift is one median for the whole trip, or a median over 750 m to each side when that predicts unseen sections at least 10% better, or when one shift leaves some section of 400 m more than 5 points off, as when the board moved during the drive.

| Shown | Meaning |
| :--- | :--- |
| `CORR. -2.5` | Corrected with one shift for the whole trip, with the shift in percentage points. The details of the data-quality section give the range and the error before and after. |
| `TERRAIN -17.0` | Corrected with a shift that changes along the trip. The value then follows mainly the map terrain, not the sensor: with hills that repeat every 2 km about half of the variation comes from the terrain, and from 3 km over 80%. |
| `VERIFIED` | Left as recorded: the difference to the terrain is under 1 point, or too small to tell from the scatter of the terrain. |
| `NOT VERIFIED` | Plausible, but there was not enough terrain to compare with: offline, or under 800 m. |
| `UNRELIABLE` | Steeper than any road and not checked, or with a section of 400 m or the whole trip that the terrain does not explain even after the correction. The value carries a `?` and the map no color. |
| `NO DATA` | The trip has no slope. |

Known limits:

- On trips of about 1 km, a correction can be off by 1 to 3 points.
- A viaduct of about 2.5 km can give errors of up to 14 points, because the terrain below it is not the road.
- Car-park ramps driven with a GPS fix make the slope unreliable, because the terrain does not show them.
- A board that moves in the last 300 to 400 m can go unnoticed. In rare cases a longer move does too.

Without a network, or with an offline map, no terrain is requested. Physics, incidents, scores and the recorded values never change.

---

## Vehicle Data

Scores compare drivers and cars, so the values of two cars are never mixed.

- **Order:** each value comes from the first of: a manual value, the car selected in the search, the CSV, the catalog entry of the CSV car, a default. The payload comes from the CSV unless you edit it.
- **A selected car replaces the CSV car completely**, including its name. Values it lacks take a default, not the CSV value. Loading another CSV clears the selection once the new trip is accepted.
- **The CSV car is looked up in the catalog**, by its `catalog_id` column if there is one (LABSIS ids are those of `data/vehicles.csv`), otherwise by the `vehicle` text, which in LABSIS exports equals `model // spec_summary`. If both are present and point to different cars, none is used and the panel says so. A trip opened while the catalog is still loading waits for it at most 8 s, then is processed without a match and says so; the match applies the next time a trip is opened or re-graded. The match only fills what the CSV lacks: drivetrain, tyres, body style, torque, 0–100 km/h time and geometry. A text shared by several cars is used only if their physics values are identical.
- **Impossible values are ignored:** a curb mass under 300 kg or over 7,000 kg, and power over 2,500 hp. `npm run build:catalog` lists them, together with doubtful values that are still used (curb mass above 6,000 kg or above gross mass, power under 10 hp). Gross mass is never used as running mass.
- The details of the data-quality section show where the mass, power, payload, tyres and geometry came from. Defaults and ignored values are also a warning below the car search.

---

## Incidents and Scores

- **Scoring version:** every score carries the version of the rules behind it, **v2.3**, shown in the summary card, the HUD, the video overlay and the command line. Scores of different versions are never compared, including LABSIS v2.2 scores.
- **Provisional:** scores are marked *provisional* until the thresholds are validated with labelled drives.
- **Bumps:** a vertical deviation over 0.80 g with a pitch rate over 18 °/s above 35 km/h. Pitch is the `gyro_x` channel and roll is `gyro_y`; their bias is removed only when raw recalibration has a stationary tare. A sample that also exceeds the friction envelope counts as that maneuver, not as a bump. Current firmware averages 40 readings per row, which hides most bumps.
- **One incident per event:** an event that starts at most 1.0 s after the last one joins it, keeping the most severe; a recording gap always separates them. Times keep the fraction of a second, and only the label is rounded.
- **On the map:** an incident without a GPS fix is pinned on the reconstructed trajectory. A trip without any fix has no pins.

### Margin of Error

A score is shown with a 90% interval, for example `100 (97 to 100) · A+`, in the HUD, the trip summary and the [report](#trip-report). **Score margin of error** in the trip summary opens the interval of each pillar, the probability of each letter and the source of error that matters most. The score itself never changes, and a trip without a score has no margin.

**It covers the measurement only.** It does not say whether the score is a good one: the scoring rules and thresholds are still provisional. It also does not cover the grip of the road, which is your setting, the formula that turns the car into limits, vibration while driving (it counts as motion), late or missing GPS positions, or the damping of short shocks by the 200 ms averages.

**Method** (`src/core/scoreUncertainty.ts`): the real evaluation runs 400 times on the same trip, each time with another set of plausible errors taken out, and 100 times more for each source alone. It takes about a second in the worker, after the trip is on screen, and stops when the trip or a setting changes. The random numbers are fixed, so a trip always gets the same margin. Other numbers move a bound by at most 3 points on the two recorded trips, and by up to 10 points at grip 0.25.

| Source | Errors, as one standard deviation | From |
| :--- | :--- | :--- |
| Noise, new in each row | 0.003 g; 0.1 °/s of yaw, 0.3 °/s of pitch | Recorded trips, standing still |
| Offset | 0.005 g (vertical 0.034 g); 0.1 °/s of yaw, 0.2 °/s of pitch | MPU-6050 data sheet for 10 °C; vertical and gyroscope at rest |
| Scale | 3% per axis; gyroscope ±3% at most | MPU-6050 data sheet |
| Tilt of the board and the road | roll 1.5°, pitch 0.1°, turned 1.7°; a slow drift of 1.5° | What is left after the calibration of the recorded trips |
| GPS speed | slow drift of 0.15 m/s; late by 0.1 to 0.3 s | NEO-6 data sheet; `docs/AUDIT.md` A-32 |
| Car, from the CSV or the catalog | mass 22 kg, power ±5% at most, tyre width 3%, payload 7 kg | EU and UN rules for these values; versions of one model in the catalog |
| Car, default values | mass 25%, power 55%, tyre width 13%, payload 37.5 kg, any common body | Spread of the catalog; recorded trips |

Offset, scale and tilt are the same for a whole trip. A value you typed does not vary. The drift of 20 s and its use for the GPS are estimates.

**Correction for a bias:** the recording already has errors, and adding more pushes quiet driving over a threshold more often than it hides an incident. The repetitions therefore score too low. The interval adds their mirror image around the score, twice as far upwards. The mirror image is taken of the pillars before their lowest score (20 or 25) applies, because a pillar at its lowest hides how far the errors moved it.

**How often it holds the true score,** in tests with a known truth and simulated errors:

| Trips | True score inside |
| :--- | ---: |
| Recorded trips as the truth, grip 0.95 to 0.25, both modes | 99% (lowest case 95%) |
| Simulated ordinary drives | 97 to 100% |
| Slippery road with several pillars at their lowest | 100% |
| Every event at 90 to 99% of a limit, grip 0.95 | 90% |
| The same, grip 0.55 | 67% |
| The same, grip 0.25 | 12% |

It is usually a little too wide. **It is too narrow for a drive that stays just under the limits all the time**, above all on a slippery road, where the errors are as large as the distance to the limit: the true score is then better than the interval says. These tests use the errors of the table: if one of them is wrong, so is the coverage.

The probability of each letter comes from the same scores as the interval. It is left out when a letter inside the interval was almost never reached, because the two would contradict each other.

The [comparison](#trip-comparison) of trips does not calculate intervals. It says that a difference between scores may not be real when they overlap.

---

## Ghost Car

**Load second trip** in the side panel compares another trip with the main one. It can be hidden, replaced or removed at any time; playback, a recording and the score of the main trip are not affected. A file dropped on the window is always the main trip.

- **Shared road:** the trips are compared where their paths stay within 25 m of each other in the same direction, for at least 200 m. A trip without such a section is refused. Crossings, detours, repeated laps, tunnels and recording gaps of up to one minute are handled; after a detour or a longer gap a new section starts, again from zero. Each part of a trip is compared once, so one lap against three compares one lap.
- **Differences:** both are taken at the same place. The time counts from the start of the section, with and without the time spent standing still (below 2 km/h). When both cars waited within 20 m of each other, for example at a traffic light, the waits are compared with each other.
- **Ghost car:** it is where the second trip was after the same time since the section began. Outside the shared road it is hidden, and the HUD says *no shared section*.
- **Scores:** both trips are graded with the same mode, grip, calibration and scoring version, each with the car and payload of its own CSV, or those it was [saved](#saved-trips) with. Changing the car or payload changes only the main trip. The scores are for the whole trips, not only the shared road.
- **Accuracy:** without GPS errors the time difference is exact to about 0.02 s. A GPS error of 4 m per axis in both trips typically adds 0.4 s at 50 km/h, and up to about 1.5 s for a moment. It cannot be removed, so a difference under about 1 s is marked as within the GPS error. This was measured with synthetic trips; there are no real trips on the same road yet.
- **Warnings:** the section says for how long either trip had no measured speed, because a stop in that time counts as driving in the difference without stops, and when the two trips were calibrated with different methods.
- **Loading** can be cancelled, also while the file is still being read.

---

## Margin to the Limit

**Margin to the limit** in the side panel simulates the highest speed the car could hold at each point of the recorded route, and works it out again when the grip, payload, mode or car changes. It is a **safety margin, never a recommended speed**: it ignores traffic, legal limits, visibility and the width of the road. It never changes the score, the pillars or the incidents.

- **Two limits:** **Mode limit** uses the lower limits of the chosen mode, the ones the score uses, and is selected first. **Physical limit** uses all the grip of the surface. The choice applies to the map, the corners and the simulated car; the chart shows both.
- **Where to see it:** the color option **Limit use (%)** shows the recorded speed as a share of the limit (red: at the limit or above, gray: unknown). **See details…** opens the speed chart, the time and lowest speed in every corner, and every assumption. **Watch as ghost** plays the simulated car as the ghost. It starts beside the recorded car again after every stop or unknown section, and never replaces a second trip: remove that one first.

**Method** (`src/core/limitSpeed.ts`), every 2.5 m at most:

1. The curvature is the turn of the gyro over 20 m of driving (10 m in tight turns, fading into each other), minus the gyro offset that the GPS heading shows over 200 m to each side. The GPS path alone is too noisy, and yaw rate over speed fails at low speed.
2. The corner speed follows from the lateral grip, `v² · curvature = grip · g`.
3. A backward pass limits the speed by braking and a forward pass by acceleration. Both share the grip with cornering through the friction ellipse. In a corner on a slope, part of the grip is kept to hold the car against the slope. Drag and slope act on both, so a steeper climb can raise the speed before a corner or a stop, because it helps the brakes; acceleration is also limited by the weight on the driven wheels, power, mass and rolling resistance. The [slope](#road-slope) is used unless it is marked as unreliable or still being checked. Without a network that includes an unverified one, and the details say so.

**Unknown sections** are recording gaps, tunnels, standstills, rows with estimated or faulty data, and places where gyro and GPS disagree by more than 25° over 100 m. They have no limit and are never taken as straight. The simulated car enters and leaves them at the recorded speed, or slower where the limit demands it, and passes them as recorded. So it also stops wherever the driver stopped, and near a stop the limit means "could still stop there". A corner whose speed is set by such a place, and not by the corner itself, has an asterisk in the table.

Where a slope asks for more than the limits allow at any speed, such as an icy climb, there is no total time and the panel says for how many meters. For the limit of the mode this only means that its limits would be passed, not that the car could not do it.

**Estimated values**, all marked as such in the details:

| Value | Source |
| :--- | :--- |
| Drag coefficient | The catalog, else the catalog median of the body type (0.29 to 0.40) |
| Frontal area | 85% of width × height of a common car of the body type (1.82 to 3.33 m²) |
| Driveline efficiency | FWD 0.875, RWD 0.825, AWD 0.775: middle of the losses given by [Motor1](https://www.motor1.com/features/790569/what-is-drivetrain-loss/) |
| Rolling resistance | 0.0125: middle of the range in Gillespie, *Fundamentals of Vehicle Dynamics* |
| Center of gravity, wheelbase, weight per axle | Typical of the body type, as for the load transfer |

**Known limits:**

- **Corner speed error:** measured on synthetic roads with 5 m of drifting GPS error, and gyro noise of 0.9 °/s with an offset of 0.3 °/s, at up to 36 km/h and at 14 km/h. Each row has 48 runs. It has not been checked against a measured road.

  | Place | Median error | Range |
  | :--- | ---: | :--- |
  | Quarter turn, radius 6 m | +19% | +15 to +21% |
  | Quarter turn, 7 m | +13% | +10 to +15% |
  | Quarter turn, 8 m | +9% | +6 to +11% |
  | Quarter turn, 10 m | +4% | +1 to +6% |
  | Quarter turn, 12 to 30 m | -1 to +1% | -4 to +3% |
  | Quarter turn, 60 m | -2% | -6 to +1% |
  | Quarter turn, 100 to 150 m | -7 to -4% | -13 to 0% |
  | Quarter turn, 250 m | -13% | -19 to -6% |
  | Quarter turn, 400 m | -20% | -27 to -14% |
  | Quarter turn, 800 m | -35% | -48 to -24% |
  | 60° turn, 6 m | +29% | +17 to +38% |
  | 60° turn, 8 m | +15% | +8 to +23% |
  | 60° turn, 10 m | +11% | +2 to +15% |
  | 60° turn, 12 m | +4% | +1 to +8% |
  | 60° turn, 15 to 60 m | -1 to +1% | -7 to +4% |
  | Short bend, 300 m over 30 m | 0% | -16 to +33% |
  | Roundabout entry or exit, 15 to 20 m over 10 m | +12 to +18% | +2 to +31% |

  **The limit can be too high** in turns tighter than about 12 m, the more so the less they turn, at the entries and exits of roundabouts, and now and then in a short gentle bend. Long gentle bends come out too slow.

- **The line is the recorded one**, not the best one. Corners cut or taken wide change the result.
- **Ideal car:** every tyre reaches the grip, brakes are never the limit, and there are no gear changes, torque limits, turbo lag or reaction time. Bank, bumps and crests are ignored.
- **The grip is the value you choose**, the same for the whole route.

---

## Trip Comparison

**Compare trips** in the side panel compares two to six trips: the one on screen and any of the [saved](#saved-trips) ones. They are graded one after the other with the current mode, grip, calibration and scoring version, each with its own car and payload. The trip on screen, playback and a recording go on meanwhile.

- **Which trips count:** a trip that is *Not enough to compare*, or was graded with another scoring version, mode, grip or calibration, is listed with the reason and never ranked. The reservations of the others are shown. Default vehicle values are no reservation when all compared trips use the same car with the same values and limits.
- **Totals:** place, score, pillars, incidents, distance and moving time of the whole trips. Equal scores share a place. Scores are provisional.
- **Shared road:** found like that of the ghost car, for all trips at once. A trip that shares no road with the others, or would leave less than half of the longest road that two trips share, only takes part in the totals, with a warning that the roads differ.
- **Corners and straights** come only from the shape of the road, averaged over the trips. A corner has a radius under 250 m, turns by at least 30° and is at least 30 m long. A straight under 50 m belongs to the corners next to it. They are numbered in driving order. A corner close to these limits can be found in one comparison and not in another, but all trips of one comparison have the same parts.
- **Values of each part:** time without stops, average and lowest speed, highest use of the car's own limits, braking and lateral g, incidents, and time standing still. The time is not judged where more than 5% of it, or either end, has no measured data; it is then marked *est.*
- **Stops:** braking for a red light and pulling away cost seconds that are not standing still. So a trip that stopped on a part, or next to it and braked or pulled away on it, is not judged there, and the panel says so, for example *Not compared: B stopped here*. The other trips are still compared. The row for the whole shared road adds up only the parts where no trip stopped and says how many are missing. If they are less than half of the road, nobody wins it. Driving off from the start, or halting at the end, counts for nobody when all trips do it. Slow traffic without a full stop is not recognized: a trip that had to slow down there looks like the slower drive.
- **Order:** the results do not depend on the order of the trips or on which one is on screen.
- **Part in the replay:** a part chosen in the table (also with `↑` / `↓`) or in the drawing is marked in both, and **View** shows it in the replay. For a trip that is not on screen, **Open and view** opens it first.

**Clear differences.** A trip is called faster only when its lead is more than 3 standard deviations of what the GPS error causes on that part (up to 4.3 with six trips, because more pairs are compared). Otherwise it says *No clear difference*. With 4 m of error per axis, a synthetic trip that was 10% faster gave:

| Part | Error of the time difference (RMS) | Lead needed on average |
| :--- | ---: | ---: |
| Corner of about 80 m, open road at 50 km/h | 0.11 s | 0.4 s |
| Corner of about 80 m, town at 30 km/h | 0.19 s | 0.6 s |
| Over 400 m, open road at 50 km/h | 0.41 s | 1.5 s |
| Over 400 m, town at 30 km/h | 0.84 s | 3.6 s |

Between trips driven at the same speed, this share of the parts showed a clear difference by chance:

| GPS error per axis | Two trips | Six trips |
| :--- | ---: | ---: |
| 4 m, as assumed | 0.1% | 0.0% |
| 6 m | 3.9% | 4.4% |

These numbers come from synthetic trips. They have not been checked with real trips on one road, and a GPS with a larger error would need larger limits.

---

## Saved Trips

**Save this trip** in the side panel saves the main trip in this browser. The list opens it again as the main trip or as the ghost, renames it, or deletes it after a confirmation.

- **What is saved:** the original CSV, compressed (about 280 KB for a trip of 18 minutes), the name, and the car and payload you chose. Results are not saved: a trip that is opened again is graded again, by the current scoring version.
- **The list is a preview:** it shows the date, duration, distance, car and score from when the trip was saved, with the scoring version and any mode, grip or calibration that was not the usual one. Those three belong to the app, not to the trip, so opening a trip keeps the current ones.
- **One entry per file:** saving the same content again, also under another file name, updates the car, payload and preview, and keeps the name.
- **Privacy:** the trips stay on this computer. They contain the route and the driver's name. Clearing the browser data deletes them, and so does closing a private window. A browser that runs out of space may also remove them, so keep the CSV files.
- **Limits:** saving needs IndexedDB and `CompressionStream`, and a page on `https` or `localhost`. Without them everything else works. A damaged entry, or one from a newer version of the app, is listed as such and can be deleted.

---

## Trip Report

**Create report…** in the tab **Trip** opens a preview with the privacy options. **Print** prints it, also to PDF, and **Save file** saves the same page as one `.html` file that needs no network and has no scripts. It has the score with its version and margin of error, the pillars, the limits, the main values, the incidents (at most 24, with the number of missing ones), drawings of the route, speed, grip use and G-G, the car with the source of its values, and the data-quality conclusion. It can be read in black and white.

By default the report protects the places where the trip starts and ends:

- **What is hidden:** the driver's name, the time of day, and every part of the route in a zone around both ends, also when the trip passes there on the way. The zone is a circle whose center is moved away from the place at random, so its edge is 200 to 500 m from the place, and it is then rounded outwards to a grid of about 100 m. One trip always gets the same zones, whatever its calibration, and a wider zone is moved away from the narrower one, so several reports of one trip say no more than the narrowest. Only where GPS was missing at an end can the calibration move the extra zone around the estimated place.
- **What the values refer to:** distance, durations, peaks, incidents, times and charts are those of the shown part, with time counted from where it begins. Distance is rounded to 0.1 km and durations to a minute. Score, pillars and data quality are those of the whole trip, so the pillars are rounded to 5 and the quality reasons have no numbers.
- **The drawing** is turned, and has no coordinates, map, scale or north arrow.
- **Options:** hide more (up to 2 km), show everything, or show the driver's name. The preview then warns, and a report of the whole route says so at the top. Protection is on again each time the preview opens.

**Limits:** the 200 m are the distance to the drawn route, not how closely someone can guess the place. One report of a round trip shows the hidden zone from two sides, which puts the place within about 150 m of the middle of the zone. For round trips choose 500 m to 1 km (within about 250 m) or 1 to 2 km (about 500 m). Someone who knows the area can still recognize the shape of a route. Stops on the way are not hidden. Reports of several trips that start or end at the same place can together locate it within a few tens of meters, even with a wider zone, so share only one of them. A trip that is too short to protect gets a report without the route, charts and incidents.

---

## 3D Car Models

The car on the map is a `.glb` model, chosen in this order:

1. a **local model** of that exact car (development only, see below);
2. the generic model of its body style: hatchback, SUV, wagon, coupé, van, convertible or pickup;
3. the sedan, when the body style is empty or unknown;
4. the simple car built from boxes, which also shows while a model loads and stays if it cannot be loaded.

A generic model is stretched to the car's wheelbase, tracks and wheel radius. A local model keeps its real dimensions. This only changes what is drawn: physics and scores are the same. The models and their licenses are listed in [`public/models/CREDITS.md`](public/models/CREDITS.md).

### Shadow, reflections and paint

The car has a soft shadow on the ground and reflects a simple sky that the app makes itself, without files or requests. **Car look** changes the paint color, which touches only the material `paint`, and turns shadow and reflections off for a slow computer. Both choices are kept in this browser. The ghost keeps its own look.

### Body lean

How much the body leans is an **estimate**: no trip or catalog has the stiffness of the suspension. Each car gets a roll per g from its body type, and a pitch per g from the same value and its track and wheelbase:

| Type | Roll per g | Pitch per g |
| :--- | :--- | :--- |
| Coupé, convertible, sports car | 3.5° | 1.3° |
| Hatchback, sedan, wagon, unknown | 5° | 1.6°–1.7° |
| Small car | 5.5° | 1.9° |
| SUV | 7° | 2.4° |
| Pickup | 7° | 1.5°–2.1° |
| Van | 7.5° | 2.2° |

The roll values lie within the ranges in [OptimumG, *Bar Talk*](https://optimumg.com/bar-talk/) (sports cars 2–4, most cars 3–6, SUVs 4–8) and the table of Milliken & Milliken, *Race Car Vehicle Dynamics*, as quoted in [IJERT 14(4), 2021](http://www.irphouse.com/ijert21/ijertv14n4_09.pdf). Pickups and vans have no source of their own and are taken to be at least as soft as an SUV.

The lean is only shown, on the map, in the HUD and in both labs. Wheel loads, limits, incidents and scores do not use it. **Suspension exaggeration** multiplies it, and large angles are limited to 8° of roll or 4° of pitch so that the wheels stay inside the body.

### Local models

Private models, such as ones with brand logos, go in `local-models/`. Git ignores the folder, only `npm run dev` serves it, and the web build never contains or requests it. The only build that does is the personal [Windows program](#windows-program). Add a `local-models/manifest.json` that maps catalog ids (those of `data/vehicles.csv`) to files in the folder:

```json
{
  "25374": "my_car.glb"
}
```

A model is one glTF 2.0 `.glb` file without compression, in meters, with +Y up, the front towards +Z and the left side towards +X. It has five sibling nodes named `chassis`, `wheel_FL`, `wheel_FR`, `wheel_RL` and `wheel_RR`; each wheel node sits at the wheel's center, with the tyres at `Y = 0` and the origin halfway between the axles.

`node scripts/indexModel.ts <input.glb> <output.glb>` makes a model without textures smaller by merging identical vertices.

---

## System Architecture

All physics, calibration, kinematics, and SoA packing logic live under `src/core/` with **zero DOM or external math dependencies**, enabling identical execution in Vitest/Node.js tests and browser Web Workers.

```mermaid
flowchart LR
  CSV["CSV Log\n(LABSIS v2.2, 5 Hz)"] --> W["Web Worker\ntelemetry.worker.ts"]
  CAT["25k Vehicle Index\nvehicles.index.json"] --> W
  subgraph CORE["Headless Physics Core (src/core/)"]
    W --> P["Parser & Calibration\n(ISO 8855 / SI)"]
    P --> D["Kamm v2.2 · Load Transfer\n7-Cat Incidents · 5 Pillars"]
    D --> K["WGS84 ↔ ENU Kinematics\nC0 Tunnel Dead-Reckoning"]
    K --> SOA["TelemetryTrackSoA\n(Zero-Copy TypedArrays)"]
  end
  SOA -->|"postMessage (Transferables)"| CLK["PlaybackClock 60 FPS\n& Hermite Interpolator"]
  CLK --> MAP["MapLibre 3D DEM\n+ Three.js Vehicle"]
  CLK --> HUD["HiDPI Telemetry HUD\n(G-G · Fz · 5 Pillars)"]
  CLK --> LAB["Live Lab 2D / 3D\n(Top-Down & Isometric)"]
  CLK --> EXP["Black Box 0.25x\nWebM Recorder"]
```

### Engineering & Quality Standards

- **Strict TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`, `noUnusedLocals`, `noUnusedParameters`, and zero `as any`.
- **Per-Frame Path:** Runs on `requestAnimationFrame`, with reused Three.js matrices and geometries, cached HiDPI canvas sizing, contiguous `Float32Array`/`Float64Array` SoA layout, and `O(1)` sequential interpolation cursor.
- **Physical Invariants Tested in CI:** Strict mass conservation (`|∑Fz - m·g| < 1e-3 N`), `brakeLimit >= accelLimit`, low-grip clamping (`limits <= gripLimitG`), gap-safe derivatives (`dt > 1.0 s`), running mass (`curbMassKg + payloadKg`, never GVWR), and scoring sufficiency (`>= 1500` samples and `>= 120 s` moving at a measured speed).
- **XSS Hardening:** All external CSV/catalog strings (`driver`, `vehicle`, `session_id`, `# key=value` metadata, extra column names) are rendered exclusively via `textContent` or `escapeHtml()`.

---

## Quick Start

Requires **Node.js 22.18+, 24 or 26+** (`engines` in `package.json`): the scripts are TypeScript files that Node runs directly.

```bash
git clone https://github.com/daniel-af25/telemetry-sim.git
cd telemetry-sim
npm install
npm run dev
```

Open **http://localhost:5173** and:
1. **Load a trip:** click **Try an example**, or **Choose CSV file** (or drag and drop a LABSIS v2.2 CSV recorded at 5 Hz).
2. **Explore in 2D / 3D:** switch basemaps (**Dark 3D**, **Satellite**, **Vector**, **Offline**), camera modes (**Chase**, **Top**, **Free**), toggle **Fz 3D** force/acceleration vectors, or judge the drive again with another grip (**Analysis → Other limits**), load or vehicle (**Car**).
3. **Inspect Deep Telemetry:** open the charts with **Telemetry HUD** beside the live values, click any incident in **Black Box** for `0.25×` slow-motion replay, or click **`Lab 2D/3D`** for the live 2D Top-Down / 3D Isometric engineering lab.
4. **Export:** record a `.webm` clip (**Record video**).
5. **Present:** **Present** leaves only the map, the car, the score and a few large values, for a projector.

### Where things are

- **Side panel:** the score, with its margin, the distance, the incidents and the limits are always on top. Below them are three tabs: **Trip** (open a file, saved trips, report, data quality), **Analysis** (margin to the limit, ghost, comparison, other limits, calibration) and **Car** (catalog, look, 3D view, load). A `!` marks a tab with a warning.
- **Live values** (speed, Kamm, G, slope, steering, roll and pitch) are above the timeline, and nowhere else. The charts open below them; in a low window they start closed, and the legend of **Fz 3D** is hidden while they are open.
- **Camera:** a new trip opens in **Chase**, close to the car. **Chase** and **Top** come close when you choose them, and a zoom of your own stays. **Fit route** shows the whole route.

### Keyboard Shortcuts
- `Tab` / `Shift+Tab` — Move between the controls; closed panels, and those behind the lab, are skipped
- `Space` — Activate the focused control, or Play / Pause when none has focus
- `←` / `→` and `Page Down` / `Page Up` on the timeline — Move by 1 s and 10 s; `Home` / `End` go to the start and the end
- `↑` / `↓`, `Enter` and `Esc` in the car search — Move through the results, choose one, close the list
- `←` / `→`, `Page Down` / `Page Up`, `Home` / `End` on the ghost chart — Move along the shared road
- `←` / `→`, `Home` / `End` on the tabs of the side panel — Change the tab
- `A` — Start or end presentation mode. In it, `Space`, the arrows, `Page Up` / `Page Down` and `Home` / `End` control playback
- `Esc` — End presentation mode, or close the `Lab 2D/3D` overlay or the trip comparison
- `C` / `P` — Toggle `Chase` / `Isometric ↔ Perspective` camera inside the 3D Lab

---

## The LABSIS trip debrief

LABSIS makes a PDF after each trip with a Node script. `npm run build:debrief` packs the calculations of this app into `dist-debrief/telemetry-core.cjs`, one file without dependencies, which lies next to that script. The PDF, the Node-RED dashboard and this app then give a trip the same score, limits and quality notes. Build and copy the file again when the scoring changes: its first lines name the scoring version and the commit it was made from.

## Windows Program

The whole app as one `.exe` for 64-bit Windows 10 and 11: a double-click opens it, without installation, Node or internet. Copy it anywhere, for example to a USB stick for a presentation. Without a network it changes to the offline map by itself.

- **Needs** .NET Framework 4.8, which is part of Windows 11 and of Windows 10 since version 1903 (May 2019), and Microsoft Edge WebView2, which is part of Windows 11 and of nearly every Windows 10. If WebView2 is missing, the program says so and offers [Microsoft's page](https://developer.microsoft.com/microsoft-edge/webview2/).
- **The warning of Windows:** the program has no paid signature, so Windows may show "Windows protected your PC" the first time a downloaded copy is opened. Choose **More info → Run anyway**, but only for a file that comes from someone you trust. The build prints the SHA-256 of each program, and `Get-FileHash telemetry-sim.exe` shows that of a copy.
- **Its folder:** the program does not start when a file of the WebView2 library or a `telemetry-sim.exe.config` lies beside it, because Windows would load that file instead of the built-in one.
- **`F11`** switches full screen on and off, also in presentation mode. Videos and reports ask where to save them.
- **Data:** saved trips and the window size are in `%LOCALAPPDATA%\telemetry-sim`, apart from those of the browser, and stay when the `.exe` is replaced by a newer one. To remove everything, delete that folder and the `.exe`.
- **Closed off:** the window shows only the app, from the files inside the program. There is no local server or open port, `https` links open in the normal browser, and other links are ignored. The page gets no permissions (camera, location, clipboard and so on). Only the online maps use the network, as described in [Privacy](#privacy), apart from what WebView2 itself exchanges with Microsoft as a part of Windows.

### Build it

On Windows, with the normal setup of [Quick Start](#quick-start). The C# compiler is already in Windows. The WebView2 library of Microsoft has to be downloaded once: the build names the address, checks the file and downloads nothing itself. Put it in `tmp/webview2/`, or name its folder with `--webview2 <folder>`.

```bash
node scripts/buildDesktop.ts              # telemetry-sim.exe, to share
node scripts/buildDesktop.ts --personal   # also telemetry-sim-personal.exe, with the models of local-models/
```

The programs are written to `dist-desktop/`, which git ignores. The one to share is built only from public files: the build stops if a source file is changed, new or ignored by git, or if the commit is not on `origin/main` (run `git fetch` first; `--allow-unpublished` accepts such a commit). It also stops if a local model, a recorded trip, a source map or a folder name of this computer is in the files or in the finished program. The personal version can be built from any state.

**Never share `telemetry-sim-personal.exe`** or put it online: it contains the private car models, whose brand logos belong to their owners, and anyone can take them out of the file. Its name and window title say so, and it keeps its own saved trips, so both programs can run at the same time. No workflow builds it.

`desktop/app.ico` is `public/favicon.svg` drawn in eight sizes. Draw it again when the favicon changes.

---

## Development & Scripts

```bash
npm run dev              # Start Vite dev server (http://localhost:5173)
npm run typecheck        # tsc --noEmit
npm run test             # vitest run
npm run test:watch       # vitest watch mode
npm run test:coverage    # vitest run --coverage
npm run build:catalog    # Compile data/vehicles.csv -> public/data/vehicles.index.json
npm run build:desktop    # Build telemetry-sim.exe, see Windows Program (Windows only)
npm run check            # typecheck + test + vite build
npm run build:demo       # Make the example trips in public/demo/
npx vite build --base=/telemetry-sim/   # Build for the subfolder of GitHub Pages
npm run check:public     # Privacy check of the built folder dist/
```

### Publishing

`.github/workflows/pages.yml` runs `npm run check`, the build and the privacy check on every pull request and on `main`, and publishes only from `main`. It can also be started by hand. While GitHub Pages is off, it says so and publishes nothing.

The **privacy check** (`scripts/checkPublicBundle.ts`) accepts only the files that the app is known to need. It refuses:

- other CSV files, anything from `local-models/` or `tmp/`, and source maps;
- an example that differs from what the script makes, and a car model whose content is not one of the eight public ones (fixed hashes; replace the hash when a public model changes on purpose);
- a font that is not a WOFF2 file;
- text of a trip in any other file: the LABSIS header, or its columns or coordinates as JSON.

It does not recognize a trip that is compressed, encoded or without its column names, nor a private name or place.

### Headless CLI Trip Analysis

Drop CSV files into `tmp/csv/` and run:

```bash
node scripts/runPipeline.ts                                              # all *.csv in tmp/csv/
node scripts/runPipeline.ts session_TRIP_20261117_172131_telemetry.csv   # single file
node scripts/runPipeline.ts <file.csv> recalibrate_raw road              # custom modes
```

### Virtual Trips

Made-up trips on made-up roads, whose true motion is known, recorded by a virtual copy of the circuit board and exported as LABSIS v2.2 would. They show how far the measurements and the score can be trusted, but do not validate the thresholds: that needs real, labelled drives. In short, the score tells an aggressive driver from the others, but separates a calm driver from a brisk one almost only through measurement errors, and the 5 Hz average hides speed bumps of a normal size. The results are in [docs/VIRTUAL_STUDY.md](docs/VIRTUAL_STUDY.md).

```bash
node scripts/virtualStudy.ts                                    # run the study again (about a minute)
node scripts/virtualStudy.ts csv tmp/virtual.csv town brisk 1   # one trip to load in the app: file, road, driver, seed
```

Roads: `town`, `suburb`, `winding`, `hills`. Drivers: `calm`, `brisk`, `aggressive`. The trips lie in the open sea and are marked as synthetic in the session, driver and vehicle names and in the `# key=value` lines at the top of the file. On the map, choose **Offline** or 2D: the online 3D maps show nothing there, probably because their terrain is the sea floor.

---

## Project Structure

```text
data/
├── algarve-circuit.json         # Race track of the example trips, © OpenStreetMap contributors (ODbL)
└── vehicles.csv                 # Raw vehicle specifications catalog (~25k entries)

desktop/                         # Windows program: C# window with WebView2, its package of files & the privacy check

public/
├── fonts/                       # Licenses of the bundled fonts (SIL Open Font License)
├── data/vehicles.index.json     # Compact compiled index (~500 KB gzip) for Worker lazy-load
├── demo/                        # The two made-up example trips
└── models/                      # 8 generic car models, manifest.json and CREDITS.md

scripts/
├── buildDemoTrip.ts             # Makes the example trips in public/demo/
├── checkPublicBundle.ts         # Privacy check of the built folder before it is published
├── buildVehicleIndex.ts         # Compiles data/vehicles.csv -> public/data/vehicles.index.json
├── buildDesktop.ts              # Builds the Windows program(s) into dist-desktop/
├── indexModel.ts                # Lossless vertex indexing of a .glb car model
├── runPipeline.ts               # CLI runner for headless CSV pipeline analysis
└── virtualStudy.ts              # Virtual trips: the study of docs/VIRTUAL_STUDY.md, or one CSV

src/
├── core/                        # 100% pure physics & kinematics (zero DOM/libs)
│   ├── types.ts                 # Shared SI / ISO 8855 data contracts (incl. Incident)
│   ├── csvUtils.ts              # RFC 4180 splitCsvLine & escapeCsvField
│   ├── timestamps.ts            # Timestamp parser, timeline repair & gap detection (> 1.0 s)
│   ├── vehicleCatalog.ts        # Catalog CSV parser indexed by numeric id
│   ├── vehicleIndex.ts          # Browser index format (versioned) & lookup of the CSV car
│   ├── vehicleSpecs.ts          # Vehicle precedence, running mass (curb + payload) & geometry estimator
│   ├── parser.ts                # LABSIS v2.2 CSV parser: rejected rows, IMU checks, speed estimate
│   ├── calibration.ts           # Single LABSIS -> ISO 8855 / SI boundary (anti-ramp tare & slope)
│   ├── kamm.ts                  # Kamm v2.2 friction circle & tyre size parser
│   ├── loadTransfer.ts          # 4-wheel Fz/Fx/Fy, yawMoment & Block C low-speed steering
│   ├── scoring.ts               # 7-category incidents, ISO slip, 5 Driving Skill Pillars & score
│   ├── scoreUncertainty.ts      # Margin of error of the score: repeated evaluation with plausible errors
│   ├── pipeline.ts              # End-to-end headless orchestrator (runTelemetryPipeline)
│   ├── dataQuality.ts           # Report and conclusion on how far a trip can be trusted
│   ├── kinematics.ts            # WGS84 <-> ENU projection, complementary yaw, tunnel loop-closure & trip distance
│   ├── slopeValidation.ts       # Road slope against terrain heights: shift, errors & plausibility
│   ├── reportData.ts            # What a trip report may contain, without the hidden ends
│   ├── ghostSync.ts             # Shared road of two trips & time/speed difference on it
│   ├── limitSpeed.ts            # Highest speed the car could hold along the route (physical & mode limits)
│   ├── virtualDriver.ts         # Made-up roads and drivers, with the true motion at 200 Hz
│   ├── virtualPcb.ts            # Virtual circuit board & LABSIS export, with switchable sensor errors
│   ├── soa.ts                   # Zero-copy TelemetryTrackSoA TypedArrays & getTransferables()
│   └── interpolator.ts          # 60+ FPS Fritsch-Carlson Hermite & shortest-angle interpolator
├── workers/
│   ├── protocol.ts              # Typed WorkerRequest / WorkerResponse discriminated unions
│   └── telemetry.worker.ts      # Lazy 25k catalog search (< 5 ms) & zero-copy CSV processing
├── state/
│   ├── appStore.ts              # Lightweight typed pub/sub store for cold UI/session state
│   ├── scoreMargin.ts           # Keeps the margin of error with the score it belongs to
│   ├── slopeChecker.ts          # Keeps the shown slope checked while trips and network change
│   ├── tripRequests.ts          # Which trip and ghost are shown, which file is pending and which answer counts
│   ├── sessionStorage.ts        # Trips saved in the browser: IndexedDB, compression, format checks
│   └── playbackClock.ts         # Single master 60 FPS requestAnimationFrame clock (0.25x..4x)
├── ui/
│   ├── sanitize.ts              # XSS-safe escapeHtml() for CSV/catalog metadata
│   ├── mapView.ts               # MapLibre GL 2D/3D, 3 free basemaps, offline map, Terrarium DEM, 3D buildings & Ribbon
│   ├── demoTrip.ts              # Loads the example trips and marks every made-up trip
│   ├── terrainHeights.ts        # Terrain heights along a route from Terrarium tiles
│   ├── slopeLabel.ts            # How the slope and its check are written
│   ├── vehicleRig.ts            # VehicleRig abstraction, moving skeleton + ProceduralVehicleRig (z=0)
│   ├── gltfVehicleRig.ts        # VehicleRig drawn from a .glb car model
│   ├── vehicleRigFactory.ts     # Model choice, loading, caching and fallback to the simple car
│   ├── carLook.ts               # Paint color, reflections and contact shadow of the main car
│   ├── carLookPanel.ts          # Paint colors and the switch for shadow and reflections
│   ├── bodyLean.ts              # Limited, exaggerated body lean shared by the map and the labs
│   ├── threeLayer.ts            # MapLibre CustomLayerInterface with 4-wheel DEM slope alignment
│   ├── blackboxPanel.ts         # Collapsible incident list, numbered map pins & 0.25x Black Box Jump
│   ├── hudCanvas.ts             # 60 FPS HiDPI HUD (live values, Dual G-G, 4-wheel Fz, 5 Pillars & sparklines)
│   ├── labTelemetryMath.ts      # Pure math, unified forceScale & RdYlGn_r/coolwarm colormaps
│   ├── topDownLab.ts            # Live 60 FPS 2D Top-Down Lab (Canvas 2D HiDPI)
│   ├── view3dLab.ts             # Live 60 FPS 3D Isometric/Perspective Lab (Three.js)
│   ├── labOverlay.ts            # Full-viewport Lab 2D/3D orchestrator synced with AppStore & Clock
│   ├── videoRecorder.ts         # Native 30 FPS WebM video recorder with HUD watermark
│   ├── ghostCar.ts              # Loads the ghost and moves its car, route and panel
│   ├── ghostPanel.ts            # Ghost section, HUD row and clickable difference chart
│   ├── ghostLabels.ts           # The comparison in words
│   ├── limitSpeed.ts            # Asks for the limit again when something changes & plays it as the ghost
│   ├── limitSpeedPanel.ts       # Margin section, and a dialog with the chart, corners & assumptions
│   ├── ghostRoute.ts            # Route of the ghost on the map
│   ├── savedTrips.ts            # Saves the trip on screen and opens saved ones
│   ├── savedTripLabels.ts       # A saved trip in words
│   ├── sessionsPanel.ts         # Saved trips section of the side panel
│   ├── dataQualityPanel.ts      # Data-quality section: conclusion, reasons & details
│   ├── qualityHighlight.ts      # Sections with estimated or missing data on the map
│   ├── reportView.ts            # Report preview with privacy options, print & file
│   ├── reportHtml.ts            # The report as one HTML file with SVG drawings
│   ├── vehicleSources.ts        # Where each vehicle value came from, for the side panel
│   ├── gradeLabel.ts            # Score with its version and margin of error, or the reason why there is none
│   ├── calibrationLabel.ts      # Calibration method behind the values on screen
│   ├── payloadField.ts          # Payload input: ignores an empty field while typing
│   ├── debouncedEdit.ts         # Applies only the last of several quick changes
│   ├── keyboard.ts              # Keyboard rules: Space, car search, tabs, timeline and lab shortcuts
│   ├── mapArea.ts               # The part of the map that no panel covers, where the car is centered
│   ├── presentationMode.ts      # Map, car, score and a few large values for a projector
│   └── controlsBar.ts           # Top bar, side panel (summary and 3 tabs), 25k autocomplete, timeline & 3D legend
├── fonts/                       # Inter and Orbitron, bundled to work offline (licenses in public/fonts/)
├── main.ts                      # Application bootstrap wiring Worker, Store, Clock, Map, 3D, HUD & Lab
└── style.css                    # UI theme: colors, fonts, corners and text sizes are variables at the top

test/
├── audit/                       # Regression tests for the findings of docs/AUDIT.md
├── fixtures/                    # 5 Hz synthetic trip generator, catalog and car model fixtures
├── integration/pipeline.test.ts # End-to-end & 5 Hz regression tests
├── ui/                          # UI, state & lab math tests
└── *.test.ts                    # Core physics, kinematics, SoA, catalog & CLI tests
```

---

## Coordinate & Sign Conventions (ISO 8855 / ENU)

All modules downstream of `src/core/calibration.ts` operate strictly in SI (`m`, `m/s`, `m/s²`, `rad`, `rad/s`, `N`):

- `+ax` / `-ax`: forward acceleration / braking (`ax = +compensatedLonG * 9.80665`)
- `+ay` / `-ay`: left / right turn (`ay = -compensatedLatG * 9.80665` from LABSIS inputs)
- `+omegaZ`: counter-clockwise (left) yaw rate in `rad/s`
- `+rollRad`: right side down (left turn `+ay`) | `+pitchRad`: nose down (braking `-ax`)
- Local ENU: `+x = East`, `+y = North`, `yawRad` CCW from `+East`

---

## Status & Planned Enhancements

- [x] **Phase 1 & 1.5:** Headless physics core (v2.2), 25k vehicle catalog index, Vitest suite, and CLI runner.
- [x] **Phase 2:** Ellipsoidal WGS84 ↔ ENU kinematics, complementary yaw filter, C0 tunnel dead-reckoning, zero-copy SoA, and 60+ FPS Hermite interpolator.
- [x] **Phase 3:** Web Worker pipeline, `AppStore`, `PlaybackClock`, MapLibre 3D DEM + 3D buildings + 3 free basemaps, `RdYlGn_r` Telemetry Ribbon, re-grading controls, and native WebM recorder.
- [x] **Phase 4:** Three.js 3D articulated vehicle (`VehicleRig`) with 4-wheel DEM slope alignment, 3D force/acceleration vectors, and `0.25×` Black Box incident replay.
- [x] **Phase 5:** 60 FPS HiDPI Telemetry HUD (Dual Asymmetric G-G, 4-wheel `Fz` bars, 5 Pillars, dynamic extra-channel sparklines) with XSS hardening.
- [x] **Phase 6 (Core):** Live 60 FPS **Engineering Lab (`Lab 2D/3D`)**.
- [x] **Phase 6.3:** Ghost car: a second trip on the same road, with its time and speed difference.
- [x] **Phase 8.3:** Trips saved in the browser.
- [x] **Phase 8.4:** Trip report to print or share, with the start and end hidden.
- [x] **Phase 8.7:** Simulated speed limit of the car along the recorded route.
- [x] **Phase 8.8:** Margin of error of the score.
- [x] **Phase 8.11:** Public demonstration on GitHub Pages with a made-up example trip.
- [x] **Phase 4.5:** Real 3D car models (`.glb`) by car and body style, with the simple car as fallback.
