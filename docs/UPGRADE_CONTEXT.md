# telemetry-sim: context before and after the December 2026 upgrade

State on 23 December 2026. The app is online at [daniel-af25.github.io/telemetry-sim](https://daniel-af25.github.io/telemetry-sim/). This file gives a person or an AI the background needed to continue the project. The full findings are in [AUDIT.md](AUDIT.md), and the working rules are in [AGENTS.md](../AGENTS.md).

## The starting point

| | |
| --- | --- |
| **Last commit before the upgrade** | `c278088`, "Add MIT License to the project" |
| Date and author | 23 November 2026, 15:22, Daniel Afonso |
| Last commit that changed the source files | `5dcdb96`, the same day, 15:19 (comments and `AGENTS.md` translated to English) |
| History at that point | 46 commits, 75 files, 94 tests in 22 test files |
| First commit of the upgrade | `f4f7289`, 21 December 2026 |

`c278088` only added the license file. The audit examined `5dcdb96`, which has the same application code.

To see everything that changed: [compare `c278088` with `main`](https://github.com/daniel-af25/telemetry-sim/compare/c278088...main). To look at the old version without changing the current one:

```powershell
git worktree add ../telemetry-sim-before c278088
```

## What the project is

A web app that replays car trips and grades the driving. Everything runs in the browser, with TypeScript, MapLibre and Three.js.

1. A custom PCB (Arduino Nano, MPU6050 motion sensor, NEO-6M GPS) sends data five times per second.
2. An ESP8266 forwards it over MQTT to Node-RED and LABSIS, which exports a CSV per trip.
3. telemetry-sim reads that CSV, reconstructs the car's motion and tire loads, detects incidents and calculates a grade.

## What worked at the starting point

- 3D map, replay, HUD, Lab 2D and Lab 3D, video recording, and a catalog of 25,374 cars.
- An accurate route: median heading error of 0.5° and distance within about 1% of LABSIS on both recorded trips.

## What was wrong

The audit found 34 problems. The main one was that **grades could not be trusted for comparing drivers or cars**:

- A file without motion sensor data earned 100, A+.
- Repeated GPS times counted as driving time.
- Speed bumps were never detected.
- Selecting a car mixed its data with the car in the CSV.
- Impossible catalog values, such as a 1 kg car, were used in the calculations.
- Both recorded trips score 100 with no incidents, so nothing showed that the grade separates good driving from bad.

## What has changed

| Pull request | Result |
| --- | --- |
| [25](https://github.com/daniel-af25/telemetry-sim/pull/25), [60](https://github.com/daniel-af25/telemetry-sim/pull/60) | Audit, tests for confirmed bugs, automatic checks on GitHub, working rules |
| [61](https://github.com/daniel-af25/telemetry-sim/pull/61), [66](https://github.com/daniel-af25/telemetry-sim/pull/66) | Input is checked and repaired. No grade with missing sensors or too little measured driving. Tunnels no longer look like stops. Unreadable files are refused. |
| [62](https://github.com/daniel-af25/telemetry-sim/pull/62) | Grip limits change smoothly, and competition limits depend on the car |
| [63](https://github.com/daniel-af25/telemetry-sim/pull/63) | Lab plots keep short peaks and gaps, and the yaw-moment arc that never worked is gone |
| [64](https://github.com/daniel-af25/telemetry-sim/pull/64) | Recordings stay separate, and panels no longer cover the charts |
| [67](https://github.com/daniel-af25/telemetry-sim/pull/67), [72](https://github.com/daniel-af25/telemetry-sim/pull/72) | The car is identified from the CSV, cars are never mixed, impossible values are ignored, and pickups have realistic sizes |
| [68](https://github.com/daniel-af25/telemetry-sim/pull/68) | Scoring v2.3: bumps are detected, incident times are exact, tunnel incidents are on the map, and every grade shows its version |
| [69](https://github.com/daniel-af25/telemetry-sim/pull/69) | Eight generic 3D car models. Models with brand logos stay in the git-ignored `local-models/` folder. |
| [70](https://github.com/daniel-af25/telemetry-sim/pull/70) | One distance everywhere, wrong GPS positions are dropped, and the unused schema 6 export is gone |
| [74](https://github.com/daniel-af25/telemetry-sim/pull/74), [82](https://github.com/daniel-af25/telemetry-sim/pull/82) | Re-grading keeps the view and recordings, raw recalibration can be chosen, the app starts offline, and it works with the keyboard |
| [81](https://github.com/daniel-af25/telemetry-sim/pull/81) | The road slope is checked against the terrain, corrected or marked as unreliable |
| [83](https://github.com/daniel-af25/telemetry-sim/pull/83) | Ghost car: a second trip on the same route, with the time and speed difference |
| [84](https://github.com/daniel-af25/telemetry-sim/pull/84) | Trips can be saved in the browser and reopened |
| [85](https://github.com/daniel-af25/telemetry-sim/pull/85) | A data-quality panel says whether a trip is reliable enough to compare, and why |
| [86](https://github.com/daniel-af25/telemetry-sim/pull/86) | A report to print or share, which hides the start and end of the route |
| [87](https://github.com/daniel-af25/telemetry-sim/pull/87) | Two to six trips compared, in total and for each corner and straight |
| [88](https://github.com/daniel-af25/telemetry-sim/pull/88) | Shadow, reflections and paint color for the cars, and a lean that fits each type of car |
| [95](https://github.com/daniel-af25/telemetry-sim/pull/95) | Limit-speed simulation: the highest speed the car could hold on the recorded route |
| [97](https://github.com/daniel-af25/telemetry-sim/pull/97) | Virtual driver and virtual circuit board, with a study of what the score can tell apart |
| [96](https://github.com/daniel-af25/telemetry-sim/pull/96) | The score with a 90% margin of error |
| [98](https://github.com/daniel-af25/telemetry-sim/pull/98) | Interface in three tabs, presentation mode, Node-RED style, working satellite map |
| [101](https://github.com/daniel-af25/telemetry-sim/pull/101) | The whole interface in English |
| [100](https://github.com/daniel-af25/telemetry-sim/pull/100) | Public page on GitHub Pages, with a made-up example trip at the Algarve circuit and a privacy check before every publication |
| [102](https://github.com/daniel-af25/telemetry-sim/pull/102) | The app as a single Windows program, in a version to share and a personal one |
| [104](https://github.com/daniel-af25/telemetry-sim/pull/104) | Fast playback in Firefox |

All 1090 tests on `main` pass, and no confirmed bug from the audit tests is left. Both recorded trips still score 100.

The PCB firmware is outside this repository. Version 10 is the one in use. Version 12 is written, but has not been built or tested on the board.

## What is left

No more features are planned. What remains is the **validation** (issues 35 and 57). It needs firmware 12 on the board and three new drives on the same route: calm, brisk, and over known speed bumps. [The virtual study](VIRTUAL_STUDY.md) shows what to expect: aggressive driving is recognized, but calm and brisk hardly differ.

**Until the validation is done, every grade is provisional.**

## Facts that are easy to get wrong

- A repeated time in the CSV is a new sensor reading with an old GPS time, not a duplicated row.
- With firmware 10, speed `0.0` without a GPS fix means unknown, not stopped.
- Gyro X is pitch and gyro Y is roll. The old v2.2 plan has them the wrong way round.
- Changing the grip grades the same drive with other limits. Only the limit-speed simulation calculates new speeds, and it is a safety margin, not a recommended speed.
- Only LABSIS v2.2 files at 5 Hz are supported.
- Commits, code, issues and pull requests never name an AI as author. Issues are in Portuguese; the interface, code, commits and pull requests are in English.
