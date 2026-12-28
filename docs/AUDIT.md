# telemetry-sim audit

Revision `5dcdb96` on `main`, 21 December 2026. This file replaces the earlier GPT Astra audit: it keeps the findings that were confirmed, corrects some of them and adds new ones. No application code was changed.

The PCB firmware (`bread_telemeter_10_botao_led_att/src/main.c`), the ESP8266 bridge and the local LABSIS database were read as well, to confirm what the recorded values mean.

## Summary

The simulator is reliable for replaying a trip. **Its grades should not yet be used to compare drivers or cars.** Several inputs that should be refused still earn a perfect score, selecting another car mixes two sets of specifications, and nothing recorded so far shows that the score separates good driving from bad.

The trajectory itself is sound. On both recorded trips, the reconstruction agrees with the columns LABSIS wrote:

| Check | Trip 172131 | Trip 175207 |
| --- | ---: | ---: |
| Samples | 5,421 | 3,667 |
| Median heading error | 0.5° | 0.5° |
| 95th percentile heading error | 3.4° | 2.7° |
| Track distance, LABSIS distance | 5.52 km, 5.47 km | 2.44 km, 2.41 km |
| 95th percentile Kamm index difference | 0.009 | 0.008 |
| Score and incidents | 100, none | 100, none |

Fix these first:

1. Refuse to grade a trip with missing sensors or a broken timeline (A-01, A-02).
2. Refuse files the app cannot read, instead of replacing the current trip with an empty one (A-07).
3. Use one car's specifications at a time (A-04).
4. Treat speed as unknown, not zero, when the GPS loses its fix (A-34).
5. Restore bump detection with the correct gyro axis (A-03).

## Decisions

These were agreed with the project owner and shape the severities and fixes below.

| # | Decision |
| --- | --- |
| 1 | Grades exist to compare drivers and cars. |
| 2 | LABSIS v2.2 at 5 Hz is the supported input. Anything else is refused with a clear message. |
| 3 | With missing sensor data there is no overall grade. Playback still works. |
| 4 | Vehicle precedence: manual value, selected car, CSV, defaults. The payload stays from the CSV unless edited. The CSV car is matched to the catalog automatically. |
| 5 | What-If re-grades the recorded motion. It is relabelled to say so. A real simulation is a long-term feature. |
| 6 | The PCB firmware can change. Its recommendations are kept separate from the app fixes. |
| 7 | Scoring may diverge from LABSIS v2.2. The fixed version is v2.3, every grade carries its version, and versions are never compared. |
| 8 | Thresholds are validated with at least three labelled drives. Until then grades are marked provisional. |
| 9 | The yaw-moment arc is hidden and the export matches the physics core. An inertia-based estimate comes later. The export was removed on 22 December 2026. |
| 10 | Feature order: data-quality panel, ghost car, session comparison, saved sessions, shareable report. Car models are optional. |
| 11 | One English file, `docs/AUDIT.md`. |
| 12 | A stop of the GPS time of up to 60 s keeps the grade if the recorded samples fill it. Before 28 December 2026 the limit was 5 s. |

Decision 2 also retires the generic ISO CSV format, confirmed on 21 December 2026. The README and the upload hint still advertise it. Remove those mentions together with the change.

## Tests added with this audit

`test/audit/` holds 37 tests for confirmed defects, plus control tests that already pass. Each defect test asserts the correct behaviour and is marked as an expected failure through `knownDefect`, so `npm run check` stays green. When a defect is fixed, its test turns red: change `knownDefect` to `it` in that test to lock the fix in.

To list every open defect with its real failure message:

```powershell
$env:AUDIT_STRICT='1'; npx vitest run test/audit; Remove-Item Env:AUDIT_STRICT
```

All 37 were checked in both directions. They fail on the current code, and they pass on a scratch copy with quick fixes, where the 94 original tests also still passed.

Two real-trip regression tests in `test/integration/pipeline.test.ts` looked in `tmp/` instead of `tmp/csv/` and passed without running. They now run, and are reported as skipped when the trips are absent.

## Findings

**Severity** reflects decision 1. *Critical*: a wrong grade or comparison with no warning. *High*: lost data, a crash or a misleading result. *Medium*: wrong in some situations. *Low*: polish or a rare case.

**Effort**: *S* is a few lines in one place, *M* touches several files, *L* needs new data or a new module.

**Evidence**: *test* means a test in `test/audit/` reproduces it, *browser* means it was seen in the built app, *probe* means a one-off script, *code* means it was confirmed only by reading. *New* means the Astra audit did not report it.

| ID | Finding | Severity | Effort | Evidence |
| --- | --- | --- | :---: | --- |
| A-01 | Trips without IMU data earn A+ | Critical | M | test |
| A-02 | Broken timestamps create moving time and inconsistent seeks | Critical | M | test |
| A-03 | Bumps are never detected, and the plan names the wrong axis | Critical | M | test, axis new |
| A-04 | Selecting a car mixes two cars | Critical | M | test, browser |
| A-05 | Impossible catalog values reach the physics | Critical | M | test |
| A-10 | Nothing shows that the score separates drivers | Critical | L | real trips, new |
| A-06 | Calibration mixes raw and compensated channels | High | S | test |
| A-07 | Unreadable files silently replace the trip | High | S | test, browser |
| A-08 | A second recording can overwrite the first | High | S | test |
| A-09 | The app crashes when opened offline | High | S | code |
| A-11 | Limits jump when grip crosses 0.85 | High | S | test, new |
| A-12 | Competition mode gives every car the same lateral limit | High | M | test, new |
| A-13 | Lab and export disagree on yaw moment | High | M | test |
| A-14 | The browser catalog gives different limits from the full one | High | M | test |
| A-34 | The car appears to stop whenever the GPS loses its fix | High | M | test, database, new |
| A-15 | Incident times are rounded and close events merge | Medium | S | test |
| A-16 | Distance has several meanings, and a cold GPS start is lost | Medium | M | test, cold start new |
| A-17 | What-If interrupts the user and suggests a simulation | Medium | S | browser, new |
| A-19 | Raw recalibration cannot be chosen in the browser | Medium | S | code, new |
| A-21 | Incidents in tunnels have no map pin | Medium | S | test, new |
| A-22 | 2D mode is ignored by the Chase camera | Medium | S | browser |
| A-23 | The side panel covers the G-G diagram | Medium | S | browser |
| A-24 | Several labels mislead | Medium | S | code |
| A-25 | Keyboard access is incomplete | Medium | M | code |
| A-28 | Long-trip plots can hide peaks and gaps | Medium | S | code |
| A-31 | No CI, and the README overstates some features | Medium | S | code |
| A-18 | Cancelling does not stop processing | Low | S | code |
| A-20 | Other sample rates are processed with 5 Hz constants | Low | S | test, new |
| A-26 | Brand names are repeated | Low | S | test |
| A-27 | Weight tolerance is not met after export | Low | S | probe, test |
| A-29 | The app only works at the root of a domain | Low | S | code, new |
| A-30 | The HUD tooltip shows `&amp;` | Low | S | browser, new |
| A-32 | GPS speed lags the IMU | Low | M | firmware, real trips, new |
| A-33 | Map tiles reveal the viewed area | Low | S | code |

### Critical

#### A-01 Trips without IMU data earn A+

A blank or missing cell becomes an empty string, and `Number('')` is zero. A trip with every IMU cell blank therefore looks perfectly smooth and scores 100, A+. A file with only `timestamp,speed` does the same.

The hardware can cause this without any blank cell. The firmware never checks whether the MPU6050 acknowledged a request, so a disconnected sensor can be counted as valid readings near 0 g. If the bus hangs instead, the firmware repeats the last values.

- **Fix:** check the header for the required columns. Keep missing values distinct from zero. Record whether the IMU is present and working, and withhold the grade when it is not: a working accelerometer always measures about 1 g, and real readings never repeat exactly for long. Count rejected rows and the reason.
- **Where:** `src/core/parser.ts:209-233, 405-412`, `src/core/pipeline.ts:220-224`

#### A-02 Broken timestamps create moving time and inconsistent seeks

- 1,550 rows sharing one timestamp give zero elapsed time and 310 s of moving time, which is enough for a grade.
- A relative `timestamp_ms` column (0, 200, 400) is read as seconds, which creates false gaps.
- A missing timestamp makes the next row count the same time twice.
- Seeking to a duplicated instant returns 50 or 60 km/h depending on the previous position.

This happens in practice: the two recorded trips contain nine duplicates and one backward step. The firmware explains them. It reports every 200 ms on its own clock but sends the time of the latest GPS fix, so the two clocks drift past each other. **A repeated time is a new IMU sample, not a repeated row.** In all nine cases the IMU values differ. If the GPS stops sending, the time freezes while rows keep arriving, which is the first case above.

- **Fix:** treat `timestamp_ms` as milliseconds. Move an isolated repeated time between its neighbours instead of deleting the row. Treat a long run of the same time as a GPS failure that cannot be graded. Tell the user how many rows were repaired. Once LABSIS exports the firmware's `counter`, use it as the time base. Measure each interval from the last accepted time.
- **Where:** `src/core/timestamps.ts:28-35, 76-123`, `src/core/parser.ts:190-197`, `src/core/interpolator.ts:230-270`

#### A-03 Bumps are never detected, and the plan names the wrong axis

The bump rule needs a pitch rate, but calibration drops gyro X and Y. Every CSV trip therefore scores 100 for Chassis Care.

**Connecting gyro Y, as the v2.2 plan specifies, would be wrong.** The firmware remaps the sensor to X right, Y forward and Z up in `MPU6050_Read_Raw`, so gyro X is pitch and gyro Y is roll. Both trips agree:

| Correlation at zero lag | Trip 172131 | Trip 175207 | Meaning |
| --- | ---: | ---: | --- |
| Gyro X with change in longitudinal acceleration | +0.25 | +0.27 | X is pitch |
| Gyro Y with change in lateral acceleration | −0.48 | −0.60 | Y is roll |

The mapping is `omegaY = -gyro_x` and `omegaX = +gyro_y`, converted to rad/s. It agrees with the sign rules in `AGENTS.md`.

The 0.80 g threshold is also out of reach for most bumps. Each reported value is the average of 40 readings over 200 ms, which flattens a short shock. The largest vertical deviation in either trip was 0.23 g. The firmware should report the peak as well (see PCB firmware).

- **Fix:** carry both rates, with bias correction, through every calibration path. One test guards against mistaking roll for pitch.
- **Where:** `src/core/calibration.ts:81-98, 272-286, 329-343`, `src/core/scoring.ts:175-185`

#### A-04 Selecting a car mixes two cars

The interface says the selected car replaces the CSV car. In fact the CSV mass, power and name win, while the drivetrain and geometry come from the selection. The selection also stays active when another CSV is loaded.

The CSV car is never looked up, so its geometry and tires are generic defaults. Yet the `vehicle` text in both trips equals the catalog's `model // spec_summary` exactly. That key is unique for 25,236 of its 25,305 distinct values. The LABSIS database also stores a `catalog_id` for each vehicle, which it does not export.

- **Fix:** apply decision 4. Use `catalog_id` when the CSV has it. Otherwise add `spec_summary` (or a hash of it) to the index and match by text. Show where each value came from. Clear the selection when a new CSV is loaded.
- **Where:** `src/core/pipeline.ts:121-138`, `src/core/vehicleSpecs.ts:177-247`, `src/main.ts:110, 218-240`

#### A-05 Impossible catalog values reach the physics

One Infiniti weighs 1 kg, one Opel weighs 17,331,661 kg and one Audi has 190,150 hp. Any positive number is accepted. The appendix lists 69 rows to check. Separately, 2,317 cars lack a curb mass, power or tire size.

- **Fix:** screen values when building the index, and fall back visibly when one is implausible. Correct rows from a source, never by guessing a decimal point. Keep genuine outliers such as the 450 kg Renault Twizy.
- **Where:** `scripts/buildVehicleIndex.ts:81-104`, `src/core/vehicleSpecs.ts:177-180, 232-235`

#### A-10 Nothing shows that the score separates drivers

Both recorded trips score 100 with no incidents, so real data has never exercised an incident rule or a deduction. The thresholds may be right, but there is no evidence either way.

- **Fix:** record at least three drives on the same route and car: calm, brisk, and one over known speed bumps. Note the events as they happen. Check that the order of the scores matches the drives, then tune. Mark grades as provisional until then, and stamp each with its scoring version. The LABSIS database holds 16 older real sessions. They have one-second timestamps, so they suit robustness tests better than tuning.

### High

#### A-06 Calibration mixes raw and compensated channels

If any row has a compensated pair, the whole trip uses compensated mode. A row with a missing value then uses the raw axis, including its mounting tilt: 0.1 g of false cornering in the test. Spike filtering checks only raw channels, so a compensated value of 999 g reaches the summary.

- **Fix:** apply the same validation to the channels actually used, and skip or flag incomplete pairs.
- **Where:** `src/core/parser.ts:266-274, 307-328`, `src/core/calibration.ts:114-120, 320-321`

#### A-07 Unreadable files silently replace the trip

A CSV with no valid rows loads as an empty session with no error. A file saved by Portuguese Excel, with semicolons and decimal commas, loses every row this way. The speed display keeps the last value of the previous trip, because an empty track returns the old frame unchanged.

- **Fix:** throw when no valid rows remain. The worker already turns that into an error message and the current trip stays. Update the file name and the stored CSV only after processing succeeds. Reset the frame for an empty track. The message for a semicolon file should say how to export it correctly.
- **Where:** `src/core/interpolator.ts:275-277`, `src/ui/controlsBar.ts:280-291`, `src/main.ts:219-224`

#### A-08 A second recording can overwrite the first

If recording B starts before A has finished saving, A's file receives B's data and B cannot be saved. If the encoder fails to start, the app stays in the recording state.

- **Fix:** refuse to start while the previous recording is being saved, and reset the state when starting fails.
- **Where:** `src/ui/videoRecorder.ts:311-312, 395-402, 450-476`

#### A-09 The app crashes when opened offline

When the browser reports it is offline, the map calls `onOfflineFallback` while it is being created. That callback uses `controls`, which is declared later, so startup throws a `ReferenceError`. Astra reproduced this in a test harness.

- **Fix:** store the offline state and apply it once the controls exist.
- **Done when:** reloading a served copy with the network disabled shows the offline map and the controls.
- **Where:** `src/main.ts:75-88, 218`, `src/ui/mapView.ts:650-652`

#### A-11 Limits jump when grip crosses 0.85

Grip scaling starts abruptly below 0.85. For catalog car 1, moving μ from 0.85 to 0.84 drops the acceleration limit from 0.73 to 0.65 g. Moving from 0.95 to 0.85 changes nothing.

- **Fix:** scale by `μ / 0.95` for all values below 0.95. The Wet and Ice presets keep their current limits.
- **Where:** `src/core/kamm.ts:284-290`

#### A-12 Competition mode gives every car the same lateral limit

The limit is the larger of the road limit and 90% of grip. The second always wins, so all 25,374 cars get 0.85 g. A van and a supercar are judged alike.

- **Fix:** scale the competition limit by the car's own road limit, then confirm the factor with the labelled drives.
- **Where:** `src/core/kamm.ts:276-283`

#### A-13 Lab and export disagree on yaw moment

Every tire force is proportional to its load, so the lab's yaw moment always cancels to about zero. **Its purple arc can never appear.** The export instead rotates the front forces by the steering angle and reports a different value: more than 1 N·m apart on 5,261 of 9,088 frames, by up to 1,510 N·m.

The external viewer, `view3d.py`, expects front forces in the wheel's own frame, but the export writes them in the car's frame.

- **Fix:** hide the arc, export the core's moment, and rotate the front forces into the wheel frame when writing them.
- **Where:** `src/core/loadTransfer.ts:80-108`, `src/core/schema6Export.ts:322-337, 368-381`, `src/ui/labTelemetryMath.ts:378-382`
- **Note:** the export was removed on 22 December 2026, so this finding no longer applies to a file. `view3d.py` was only the model for the 3D lab.

#### A-14 The browser catalog gives different limits from the full one

The compact index omits body style, torque and 0–100 km/h time, which the physics uses. As a result 21,949 cars get different Kamm limits and 9,058 get a different wheelbase or center of gravity.

- **Fix:** add the three fields. In a trial, the index grew from 286 to 373 KB compressed. Define the row type once and share it between the script and the worker.
- **Where:** `scripts/buildVehicleIndex.ts:14-38, 81-104`, `src/workers/protocol.ts:27-66`, `src/workers/telemetry.worker.ts:149-163`

#### A-34 The car appears to stop whenever the GPS loses its fix

Without a fix, the firmware sends speed `0.0` and position `0.0`. The app reads that as a stopped car. In a tunnel the speed drops to 0 km/h, moving time stops, and every incident is ignored because the rules need at least 5 km/h.

The database shows how common this is. Its 16 real sessions contain 910 rows without a fix, 832 of them at speed 0. All 35 sudden drops from above 10 km/h to 0 happen on rows without a fix.

- **Fix:** treat speed as unknown without a fix. Estimate it between the last and next valid speeds, optionally shaped by longitudinal acceleration, and mark those rows as estimated. Keep a parked car at 0.
- **Where:** `src/core/parser.ts:199-211`, `src/core/kinematics.ts:177-210`, `src/core/scoring.ts:189`

### Medium

| ID | Problem | Fix | Where |
| --- | --- | --- | --- |
| A-15 | An event at 20.4 s is stored as 20 s, which shifts the replay and the exported clip. Two events 1.2 s apart merge into one. | Keep the fraction and round only the label. Compare with the time of the last event. | `src/core/scoring.ts:189-207, 302-312` |
| A-16 | The summary and the track disagree across a recording gap (111 m against 0) and after an impossible GPS jump. If the car moves before the first GPS fix, 200 m becomes 2 m. Today's firmware hides this last case by sending speed 0 until the first fix. | Share one jump filter and one rule for gaps. Anchor the pre-fix path to the first fix instead of squeezing it into one point. | `src/core/pipeline.ts:202-214`, `src/core/kinematics.ts:131-255` |
| A-17 | Any What-If change pauses playback, reopens a collapsed HUD and resets the chosen chart. Clearing the payload field sets it to 0 kg. The name suggests a simulation. | Keep the play state, HUD state and channel when the same trip is re-graded. Ignore an empty field. Rename it, for example to "Re-grade with other limits". | `src/main.ts:127-137, 517-518`, `src/ui/hudCanvas.ts:874-879`, `src/ui/controlsBar.ts:446-454` |
| A-19 | The browser always uses the LABSIS compensation, so the anti-ramp fix is only available in the CLI. The effect on trip 175207 is small: the first sample goes from −0.128 to −0.091 g and the score stays at 100. | Offer the choice next to the calibration warning. The existing regression test only requires better than −0.10 g, so tighten it once the true value is known. | `src/main.ts:156` |
| A-21 | Incidents keep the raw GPS position, which is empty in a tunnel, so they get no pin. | Use the reconstructed position. | `src/workers/telemetry.worker.ts:255` |
| A-22 | With 2D selected, Chase tilts the map to 62° on every frame. | Use pitch 0 in Chase while 2D is active. | `src/ui/threeLayer.ts:356-366, 402-410` |
| A-23 | At 1366 × 768 the side panel covers 40 px of the G-G diagram. | Reserve space for the open panel or stack the HUD. | `src/style.css:419, 1346` |
| A-24 | The lab badge says "Isometric" in perspective view. Pillar scores are shown when there is too little data. The message always says "under 5 min", even when moving time is the reason. The slip label is applied to all four wheels. | Name the active view and the missing condition. Mark pillars as provisional. Label per-wheel values as estimates. | `src/ui/labOverlay.ts:193`, `src/ui/hudCanvas.ts:803-847`, `src/ui/controlsBar.ts:778-780`, `src/ui/labTelemetryMath.ts:354-361` |
| A-25 | Search results cannot be chosen with the keyboard. Space toggles playback even when a button has focus. | Add arrow keys and Enter. Ignore Space on focused controls. | `src/ui/controlsBar.ts:697-703, 824-847` |
| A-28 | The 2D lab keeps every nth sample, so short peaks and gap markers can vanish. | Keep the minimum, maximum and gap flag of each group. | `src/ui/topDownLab.ts:179-236` |
| A-31 | The repository has no CI workflow, although the README says invariants are "Tested in CI". The README also advertises a yaw-moment arc that never shows and an outdated test count. No Node version is enforced. | Run `npm run check` on every push and compare the rebuilt catalog index. Set `engines` in `package.json`. Correct the README. | `README.md`, `package.json` |

### Low

| ID | Problem | Fix |
| --- | --- | --- |
| A-18 | The worker cannot read a cancel message while it is processing. Impact is small, since a 5,421-row trip takes about 30 ms and late results are ignored. An unrelated error can still clear the loading state. | Limit errors to the request that caused them. Remove cancellation or replace the worker for large files. `src/main.ts:556-567` |
| A-20 | Filter constants assume 5 Hz. With raw recalibration, a 50 Hz log with 5 Hz speed turned 0.2 g of braking into a −20% slope. | Refuse unsupported rates (decision 2). |
| A-26 | 22,314 models already include the brand, giving names such as "AC AC Ace". | Build the display name in one place. `src/core/vehicleSpecs.ts:243-247`, `src/ui/controlsBar.ts:829, 840` |
| A-27 | Exported wheel loads miss m·g by up to 0.00175 N on 876 of 9,088 rows, over the 0.001 N rule in `AGENTS.md`. The core is exact, so this comes from rounding. | Keep 0.001 N for the core and state 0.01 N for the exported file. A passing test already covers 0.01 N. The export was removed on 22 December 2026, together with the 0.01 N limit. |
| A-29 | The catalog URL is `/data/...`, so it fails under a subfolder such as GitHub Pages. | Build it from `import.meta.env.BASE_URL`. `src/workers/telemetry.worker.ts:34` |
| A-30 | The tooltip is HTML-escaped and then set as plain text. | Use the plain text. `src/ui/hudCanvas.ts:826` |
| A-32 | GPS speed is up to one report old, plus the receiver's own delay, while the IMU value covers the last 200 ms. Both trips fit a lag of 0.1 to 0.3 s. Acceleration and yaw rate come from the same reading, so they are not offset from each other. | Leave it until the firmware sends the fix age, then shift speed by the measured amount. |
| A-33 | The CSV stays on the device, but tile requests show map providers which area is being viewed. | Say so in the README and offer the offline map as a choice. |

## Performance

None of these is urgent at current trip sizes.

- **Stop hidden work.** The map keeps rendering behind the full-screen lab, and a hidden vehicle marker is updated on every frame (`src/ui/mapView.ts:983-986`).
- **Keep the parsed trip in the worker.** Each What-If change sends and parses the whole CSV again.
- **Load the lab on demand.** The main script is 1,734 KB (473 KB compressed). Compute the lab scales when it opens.
- **Measure before promising 60 FPS.** The lab creates new objects on every frame, so "zero allocation" in the README is not accurate.

## Features

In the agreed order:

1. **Data-quality panel.** Rejected rows, repaired timestamps, GPS coverage, calibration method, and the source of each car value. Every comparison depends on it.
2. **Ghost car.** Second trip on the same route, with time and distance difference. The worker already accepts a ghost CSV, but the interface ignores the result.
3. **Session comparison.** Two or more trips side by side, split by route segment. Compare only equal scoring versions and sufficient data.
4. **Saved sessions.** Store trips in the browser with IndexedDB.
5. **Shareable report.** One page with the score, incidents and map. Hide the start and end of the route by default, because they often reveal a home address.

Later: `.glb` car models, a yaw-moment estimate from inertia and yaw acceleration, and a real grip simulation for What-If.

## Changes outside this repository

### LABSIS

- **Export the fields that already arrive.** The firmware sends `counter`, `gps` (fix number), `status` and `course`, but the CSV export does not include the first three. They would settle timing and fix validity without guessing (A-02, A-34).
- Export `catalog_id` with the vehicle (A-04).
- Leave speed blank when `status` is `V`, instead of storing 0 (A-34).
- Use gyro X for the bump rule if LABSIS follows the v2.2 plan. That plan names `compensatedGyroY`.
- Apply the grip and competition changes (A-11, A-12) together with scoring v2.3, or keep the versions clearly separate.

### PCB firmware

From reading version 10 of the Arduino code. None of it has been tested on the board.

| Priority | Problem today | Change |
| --- | --- | --- |
| 1 | `TWI_Write` never checks the acknowledge bit, so a missing sensor looks valid (A-01). | Check `TWSR` after each I2C step. Send the number of valid IMU readings in each report. |
| 1 | After a power dip the MPU6050 restarts asleep with default ranges, and `MPU6050_Init` runs only at boot. A data line held low is not released by `TWI_Recover`. | After several failures, clock the bus free and run the setup again. Check the sensor's settings about once per second. |
| 1 | If the GPS stops sending, its last position, speed and `A` status are repeated forever (A-02). | Set the status to `V` after 1 s without a valid sentence. |
| 1 | The average of 40 readings hides bumps (A-03). | Also send the lowest and highest vertical acceleration and the peak pitch rate. |
| 2 | Reports run on their own clock, so some GPS fixes are repeated and others skipped (A-02). | Send the report when a new fix arrives, with the timer as a backup. |
| 2 | GPS speed is cut to 0.1 knot, a step of 0.19 km/h. Between two reports that is 0.026 g of false acceleration. | Keep all the decimals the GPS sends. |
| 2 | Speed is sent as `0.0` without a fix (A-34). | Send an empty value, and the age of the fix in ms (A-32). |
| 2 | There is no watchdog, so a software hang ends the recording. | Enable the 2 s watchdog after setup. |
| 2 | Rows are lost while MQTT is disconnected (ESP8266). | Keep the last few seconds in memory and send them after reconnecting. |
| 3 | The serial speed is 2.12% off at 115,200 baud, which leaves little margin. | Count sentences with a bad checksum first. If there are any, use 38,400 baud (0.16% off). |
| 3 | Local time repeats one hour every October. | Send UTC. |
| 3 | Fix quality is unknown (A-16). | Read satellite count and HDOP about once per second. |
| 3 | Throttle, brake and slip are inferred from acceleration. | Optional: read wheel speed, throttle and brake from OBD-II. |

There is room for this. The current build uses 678 of 2,048 bytes of static RAM. A report grows from about 337 to 410 characters, so raise `TX_BUF_SIZE` from 384 to 448. The ESP8266 buffers hold 512 bytes and need no change.

## Repair order

| Step | Findings | Finished when |
| --- | --- | --- |
| 1. Trust the input | A-01, A-02, A-06, A-07, A-20, A-34 | All tests in `inputAndTiming.test.ts` use `it` |
| 2. Trust the car | A-04, A-05, A-14, A-26 | The vehicle tests use `it`, and the 69 rows are reviewed |
| 3. Scoring v2.3 | A-03, A-11, A-12, A-15, A-21 | The incident and limit tests use `it`, and grades show their version |
| 4. Validate the score (needs drives and new firmware) | A-10, A-32 | Three labelled drives rank in the expected order |
| 5. Trust the outputs | A-08, A-13, A-16, A-27 | The recorder, trajectory and export tests use `it` |
| 6. Interface and delivery | A-09, A-17 to A-19, A-22 to A-25, A-28 to A-31, A-33 | Checked by hand at 1366 × 768, offline and with the keyboard only |

Steps 1 to 3 change grades, so keep the before-and-after scores of both recorded trips with each change. Set up CI (A-31) early if possible, since it protects every later step.

## Review of the Astra audit

Every Astra result that was run again held up, including its exact counts for the yaw moment, the weight tolerance and the catalog. This audit changes three points:

- **Bump detection:** Astra asked for the axis mapping to be verified. The firmware and both trips now confirm it, and the axis in the v2.2 plan is wrong.
- **Cancellation:** lowered to Low, because a real trip takes about 30 ms to process.
- **Weight tolerance:** a documented 0.01 N limit for the exported file is enough. More precision has no physical meaning.

These Astra results were not run again: test coverage, its timing figures, and its bulk checks of 126,870 load and 405,984 grip combinations. The offline crash, cancellation, keyboard access and plot downsampling were confirmed only by reading the code.

Still unverified by either audit: model accuracy against instrumented drives, sustained 60 FPS, video capture in different browsers, and playback of exported clips in the Python tools.

## Appendix: catalog rows to check

69 rows matched at least one screen: curb mass below 300 kg (21), above 6,000 kg (15) or above the listed gross mass (40), power below 10 hp (2) or above 2,500 hp (1). Some match more than one. The screens are only prompts for review, since light vehicles and heavy trucks can be correct, and when curb mass exceeds gross mass either value may be wrong. Never use gross mass as running mass.

Start with IDs 16866, 10441, 1074 and 2048. Line numbers refer to `data/vehicles.csv`.

| Line | ID | Model | Curb kg | Gross kg | hp | Reason |
| ---: | ---: | --- | ---: | ---: | ---: | --- |
| 312 | 311 | ALFA ROMEO Brera (2005-2010) | 144 | 1890 | 185 | curb below 300 kg |
| 645 | 644 | AUDI SQ2 (2018-2020) | 1510 | 1105 | 300 | curb exceeds gross |
| 947 | 946 | AUDI A4 Avant (1996-2001) | 155 | 2100 | 150 | curb below 300 kg |
| 1075 | 1074 | AUDI A4 (2018-2019) | 1505 | 2030 | 190150 | above 2,500 hp |
| 1243 | 1242 | AUDI A4 (1994-2001) | 133 | 1885 | 193 | curb below 300 kg |
| 1380 | 1379 | AUDI A6 Avant (2005-2008) | 170 | 2330 | 256 | curb below 300 kg |
| 1810 | 1809 | AUDI A8 (2017-Present) | 1975 | 1690 | 286 | curb exceeds gross |
| 1999 | 1998 | AUDI A3 Cabriolet (2008-2013) | 1495 | 995 | 140 | curb exceeds gross |
| 2049 | 2048 | AUDI Q3 Sportback (2019-Present) | 14605 | 2045 | 150 | curb above 6,000 kg, curb exceeds gross |
| 2569 | 2568 | BMW 3 Series Touring (G21) (2019-2022) | 1640 | 1280 | 190 | curb exceeds gross |
| 2634 | 2633 | BMW 3 Series Touring (E91) (2008-2012) | 143 | 2000 | 136 | curb below 300 kg |
| 2915 | 2914 | BMW 3 Series (E46) (2002-2005) | 144 | 1965 | 231 | curb below 300 kg |
| 3207 | 3206 | BMW 4 Series Coupe (F32) (2018-2020) | 1510 | 1030 | 252 | curb exceeds gross |
| 3582 | 3581 | BMW 5 Series Touring (E61) (2007-2010) | 167 | 2300 | 235 | curb below 300 kg |
| 5753 | 5752 | CITROEN C2 (2003-2008) | 1917 | 1400 | 68 | curb exceeds gross |
| 6450 | 6449 | DODGE Challenger SRT (2015-Present) | 1928 | 1513 | 492 | curb exceeds gross |
| 6538 | 6537 | DODGE Caravan (1995-2001) | 2454 | 1610 | 155 | curb exceeds gross |
| 6776 | 6775 | FIAT 595C Abarth (2012-2015) | 108 | 1440 | 180 | curb below 300 kg |
| 7435 | 7434 | FORD Fiesta 5 Doors (1999-2002) | 9868 | 1475 | 90 | curb above 6,000 kg, curb exceeds gross |
| 8748 | 8747 | GMC Yukon XL (1999-2006) | 22133 | 3176 | 275 | curb above 6,000 kg, curb exceeds gross |
| 8849 | 8848 | 2014 GMC Sierra 3500HD Regular Cab | 6078 | 9354 | 326 | curb above 6,000 kg |
| 8853 | 8852 | 2014 GMC Sierra 3500HD Regular Cab | 6078 | 9354 | 403 | curb above 6,000 kg |
| 8854 | 8853 | 2014 GMC Sierra 3500HD Regular Cab | 6078 | 9354 | 402 | curb above 6,000 kg |
| 8918 | 8917 | HOLDEN Caprice/Satesman (2006-2010) | 1928 | 192 | 367 | curb exceeds gross |
| 9119 | 9118 | HOLDEN Ute (2007-2013) | 1702 | 1505 | 286 | curb exceeds gross |
| 10243 | 10242 | HYUNDAI Genesis (2013-2016) | 1580 | 1390 | 353 | curb exceeds gross |
| 10387 | 10386 | INFINITI Q50 (2018-Present) | 1742 | 898 | 400 | curb exceeds gross |
| 10442 | 10441 | INFINITI EX (2007-2013) | 1 | — | 300 | curb below 300 kg |
| 10444 | 10443 | INFINITI EX (2007-2013) | 1 | — | 300 | curb below 300 kg |
| 10448 | 10447 | INFINITI FX (2008-2013) | 2398 | 2 | 303 | curb exceeds gross |
| 10449 | 10448 | INFINITI FX (2008-2013) | 1888 | 2 | 303 | curb exceeds gross |
| 10452 | 10451 | INFINITI FX (2008-2013) | 2 | 2 | 390 | curb below 300 kg |
| 10466 | 10465 | INFINITI G25 (2011-2013) | 3752 | 2175 | 218 | curb exceeds gross |
| 10491 | 10490 | INFINITI M Sedan (2010-2013) | 1823 | 1395 | 426 | curb exceeds gross |
| 10757 | 10756 | JAGUAR XJ (2009-2012) | 1892 | 1140 | 510 | curb exceeds gross |
| 11333 | 11332 | KIA Optima Sportswagon (2016-2018) | 153 | 2150 | 141 | curb below 300 kg |
| 11505 | 11504 | 2011 Kia Rio Sedan | 11166 | 1640 | 75 | curb above 6,000 kg, curb exceeds gross |
| 12141 | 12140 | LINCOLN Navigator (2018-Present) | 6056 | 8100 | 450 | curb above 6,000 kg |
| 12253 | 12252 | LOTUS Evora GT (North America) (2019-Present) | 14651 | — | 422 | curb above 6,000 kg |
| 13186 | 13185 | MERCEDES BENZ B-Klasse (2008-2010) | 130 | 1880 | 190 | curb below 300 kg |
| 13456 | 13455 | MERCEDES BENZ C-Klasse T-Modell (S202) (1997-2000) | 140 | 1970 | 197 | curb below 300 kg |
| 14852 | 14851 | MINI Countryman (2016-2020) | 11735 | 2270 | 224 | curb above 6,000 kg, curb exceeds gross |
| 14889 | 14888 | MINI Countryman (2010-2014) | 1935 | 1830 | 143 | curb exceeds gross |
| 15708 | 15707 | NISSAN Patrol (2014-Present) | 267 | 3400 | 405 | curb below 300 kg |
| 16764 | 16763 | 1994 Opel Astra | 10737 | 1595 | 101 | curb above 6,000 kg, curb exceeds gross |
| 16867 | 16866 | OPEL Omega Caravan (1999-2003) | 17331661 | 2265 | 101 | curb above 6,000 kg, curb exceeds gross |
| 16917 | 16916 | 2003 Opel Signum | 15920 | 2110 | 101 | curb above 6,000 kg, curb exceeds gross |
| 17129 | 17128 | PEUGEOT 2008 (2013-2016) | 4159 | 1739 | 110 | curb exceeds gross |
| 17230 | 17229 | PEUGEOT 308 GTi (2017-Present) | 14719 | 1790 | 263 | curb above 6,000 kg, curb exceeds gross |
| 17237 | 17236 | PEUGEOT 308 - 5 doors (2013-2017) | 1720 | 1345 | 110 | curb exceeds gross |
| 17589 | 17588 | 2007 Peugeot 207 SW | 1290 | 767 | 95 | curb exceeds gross |
| 17746 | 17745 | PEUGEOT 307 Break (2005-2008) | 1313 | 150 | 140 | curb exceeds gross |
| 18122 | 18121 | PORSCHE Cayenne (955) (2002-2007) | 23000 | 3080 | 345 | curb above 6,000 kg, curb exceeds gross |
| 18732 | 18731 | RENAULT Clio 5 Doors (2006-2009) | 100 | 1570 | 98 | curb below 300 kg |
| 19031 | 19030 | RENAULT Koleos (2013-2017) | 1622 | 1581 | 171 | curb exceeds gross |
| 19032 | 19031 | RENAULT Koleos (2013-2017) | 1721 | 1680 | 171 | curb exceeds gross |
| 19281 | 19280 | RENAULT Twizy (2012-Present) | 450 | 685 | 5 | below 10 hp |
| 19353 | 19352 | RENAULT Clio 3 Doors (2001-2006) | 88 | 1450 | 75 | curb below 300 kg |
| 20602 | 20601 | 2018 Skoda Kodiaq RS | 1880 | 1460 | 240 | curb exceeds gross |
| 21588 | 21587 | SUZUKI Swift 5 Doors (2005-2009) | 100 | 1485 | 92 | curb below 300 kg |
| 21614 | 21613 | SUZUKI Ignis 3 Doors (2000-2003) | 2194 | 1430 | 83 | curb exceeds gross |
| 21797 | 21796 | TATA MOTORS Safari (2005-2010) | 2100 | 1650 | 116 | curb exceeds gross |
| 21981 | 21980 | TOYOTA Yaris 3 Doors (2008-2011) | 1980 | 1440 | 100 | curb exceeds gross |
| 22178 | 22177 | TOYOTA Highlander (2008-2013) | 1790 | 2495 | 5 | below 10 hp |
| 22688 | 22687 | 2009 Toyota iQ | 1005 | 1000 | 98 | curb exceeds gross |
| 23022 | 23021 | VAUXHALL Insignia Hatchback (2008-2013) | 2065 | 2020 | 140 | curb exceeds gross |
| 23221 | 23220 | 2014 Volkswagen Passat Variant | 167 | 2220 | 189 | curb below 300 kg |
| 23768 | 23767 | VOLKSWAGEN Golf VII 5 Doors (2017-2019) | 136 | 1850 | 150 | curb below 300 kg |
| 24494 | 24493 | VOLKSWAGEN Golf Plus (2005-2008) | 1 | 1930 | 90 | curb below 300 kg |
