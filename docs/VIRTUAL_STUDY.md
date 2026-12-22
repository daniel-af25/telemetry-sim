# What the app can and cannot tell: a study with virtual trips

Written by `node scripts/virtualStudy.ts` from 5566 graded trips. Do not edit it by hand.

Nobody drove these trips. A program makes the road and the driver, so the true motion is known at every moment. A virtual copy of the circuit board records it, a copy of LABSIS exports the CSV, and the app processes that like any other file.

**What this study tests:** the measurement chain, from the sensors to the grade, and whether the grade is consistent with itself. **What it does not test:** whether the thresholds are right, and whether real drivers behave like these. Real drives with a label are still needed for that (issue 35), and grades stay provisional until then.

| Question | Answer |
| --- | --- |
| 1. Does the score separate calm, brisk and aggressive? | Aggressive from the others, always. Calm from brisk almost only through false alarms. |
| 2. How much of a speed bump survives the average of 200 ms? | About 40% at 40 km/h. The app reports no bump of a normal size. |
| 3. What tilt and GPS delay change the grade? | With LABSIS, turning the board by 20° costs up to 16 points and a delay of 2 s up to 8; a normal mounting stays within 3. Without calibration, 2° of tilt. |
| 4. How far is each value from the truth? | With a typical board and no tunnel: about 0.7 km/h, 0.02 g, 1° of heading and 2.4 m. |

**The drivers** were set from published behaviour before any grade was calculated, and not changed afterwards. The shares are of all the grip of a dry road (0.95 g).

| Driver | Accelerating | Braking | Cornering | Cruising, of the speed limit | Over a bump | From |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| calm | 10% (0.10 g) | 10% (0.10 g) | 10% (0.10 g) | 95% | 19 km/h | the cautious passenger of [Bae et al. 2020](https://arxiv.org/abs/2001.03908) |
| brisk | 24% (0.23 g) | 27% (0.26 g) | 38% (0.36 g) | 110% | 31 km/h | their "typical aggressive driver", also the envelope of 24 ordinary drivers in [Bosetti et al. 2014](https://doi.org/10.1007/s12544-013-0120-2) |
| aggressive | 33% (0.31 g) | 55% (0.52 g) | 75% (0.71 g) | 130% | 40 km/h | the largest values measured in human driving that these two papers quote |

The names are a choice: what one paper calls aggressive is "brisk" here. The second table of shares in part 1 does not depend on them. The speeds over bumps are from British measurements ([TAL 2/96](https://tsrgd.co.uk/pdf/tal/1996/tal-2-96.pdf)). The cruising speeds have no source for a single driver.

**The roads:**

- **town**, 4.5 km: 50 km/h, right-angle corners of 10 to 14 m, 7 lights, 7 bumps of 75 mm.
- **suburb**, 5.6 km: 50 km/h, roundabouts of 18 m, corners of 25 to 45 m, 4 lights.
- **winding**, 10.9 km: 90 km/h, 48 corners of 30 to 110 m.
- **hills**, 7.6 km: 70 km/h, climbs and descents of 4 to 8%, 24 corners of 40 to 80 m, 2 lights.

**The board** has these errors when it is "typical": the noise of the recorded trips, offsets of 50 mg and 0.2 °/s, a scale off by 3%, the steps of the sensor and the firmware, a tilt of 4° to the side, 4° forward and 3° about the vertical, a GPS drift of 2.1 m on each axis, a GPS speed 0.2 s late, and one repeated time in 1,000 rows. The sources are in `src/core/virtualPcb.ts`.

## 1. Does the score separate the drivers?

**The aggressive driver, yes. Calm and brisk, almost only through errors of measurement.**

- **Aggressive:** mean score of 77 to 84 by road, against 94 to 97 for brisk and 100 for calm. The largest share of wrong orders on any road was 0%.
- **Calm and brisk have equal scores in 0 to 20% of the pairs**, depending on the road. Whoever stays below about 0.3 g on every axis always gets 100, so the score cannot tell a very gentle driver from an ordinary one.
- **What does separate them is mostly error.** 299 of the 301 incidents of the brisk driver are false alarms: the true motion stayed within the limits. The body leans in a corner, so the sensor also measures a part of gravity and reads about 9% too much. With noise and scale errors on top, a corner taken close to the limit is reported as over it. This driver corners at 0.36 g on average, with a limit of 0.46 g; one further from the limit would have fewer. A perfect board on a body that does not lean gives 0.1 incidents per trip, a typical one 4.1.
- **The grade is lenient with the aggressive driver.** One trip had 48 incidents and still scored 84 (A). A pillar never falls below 20 and counts for a fifth, so bad cornering alone costs at most 16 points, however often it happens. The scores of this driver went from 74 to 84. "D" was never given, not even with 90% of all the grip.
- **The road matters as much as the driver:** the same share of the grip gives scores more than 20 points apart on different roads. Compare grades only on the same road.

240 trips: 20 seeds for each of 3 drivers on 4 roads, with every error of a typical board. The seed changes the driver and the board. "Spread" is one standard deviation.

| Road | Driver | Mean | Spread | Range | Grades | Incidents | Minutes |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| town | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 15.1 |
| town | brisk | 97.1 | 2.3 | 93 to 100 | A+ | 2.1 (0 to 5) | 10.5 |
| town | aggressive | 77.2 | 2.0 | 74 to 81 | B | 17.9 (15 to 20) | 9.1 |
| suburb | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 14.2 |
| suburb | brisk | 94.2 | 3.9 | 84 to 100 | A, A+ | 4.3 (0 to 12) | 9.8 |
| suburb | aggressive | 80.8 | 1.9 | 77 to 83 | B | 24.6 (19 to 29) | 8.5 |
| winding | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 20.1 |
| winding | brisk | 94.0 | 3.3 | 86 to 99 | A, A+ | 5.9 (1 to 13) | 11.3 |
| winding | aggressive | 84.0 | 0.0 | 84 to 84 | A | 48.0 (48 to 48) | 8.7 |
| hills | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 14.4 |
| hills | brisk | 96.8 | 2.4 | 91 to 100 | A, A+ | 2.7 (0 to 6) | 8.7 |
| hills | aggressive | 81.2 | 0.6 | 80 to 82 | B | 24.1 (24 to 25) | 7.1 |

Every score compared with every other on the same road:

| Road | Pair | Right order | Equal | Wrong order |
| --- | --- | ---: | ---: | ---: |
| town | calm above brisk | 80% | 20% | 0% |
| town | brisk above aggressive | 100% | 0% | 0% |
| suburb | calm above brisk | 90% | 10% | 0% |
| suburb | brisk above aggressive | 100% | 0% | 0% |
| winding | calm above brisk | 100% | 0% | 0% |
| winding | brisk above aggressive | 100% | 0% | 0% |
| hills | calm above brisk | 95% | 5% | 0% |
| hills | brisk above aggressive | 100% | 0% | 0% |

What the drivers really did, as the largest true value of each trip in g, and all incidents that the app reported in the 80 trips of each:

| Driver | Cornering | Braking | Accelerating | Incidents by kind | False alarms |
| --- | ---: | ---: | ---: | --- | ---: |
| calm | 0.10 to 0.12 | 0.07 to 0.11 | 0.07 to 0.12 | none | - |
| brisk | 0.37 to 0.47 | 0.18 to 0.39 | 0.18 to 0.30 | lateral 293, combined_traction 5, combined_brake 3 | 299 of 301 (99%) |
| aggressive | 0.73 to 0.90 | 0.32 to 0.57 | 0.25 to 0.40 | lateral 2106, combined_brake 106, braking 80 | 34 of 2292 (1%) |

A false alarm is an incident during which the true motion stayed within every limit (cornering 0.46 g, braking 0.52 g, accelerating 0.46 g for this car).

Where those of the brisk driver come from, in 200 more trips (10 seeds per road and row):

| Car and board | Incidents per trip | Mean score |
| --- | ---: | ---: |
| perfect board, body that does not lean | 0.1 | 99.9 |
| perfect board | 0.8 | 99.0 |
| only the noise of the IMU | 0.5 | 99.4 |
| only the 3% scale of the IMU | 0.1 | 100.0 |
| typical board | 4.1 | 95.0 |

To be independent of how the three profiles are defined, the next table gives one driver the same share of the grip for cornering, braking and accelerating (engine and corners allowing). 180 trips, 5 seeds per cell: mean score and range.

| Share of the grip | g | town | suburb | winding | hills |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10% | 0.10 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 20% | 0.19 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 30% | 0.28 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 40% | 0.38 | 93 (88 to 99) | 88 (83 to 97) | 87 (83 to 92) | 92 (87 to 98) |
| 50% | 0.47 | 66 (58 to 73) | 80 (79 to 81) | 83 (82 to 84) | 83 (82 to 84) |
| 60% | 0.57 | 57 (54 to 60) | 76 (74 to 83) | 83 (82 to 83) | 79 (75 to 84) |
| 70% | 0.66 | 55 (54 to 57) | 73 (70 to 80) | 79 (73 to 83) | 72 (69 to 77) |
| 80% | 0.76 | 56 (54 to 57) | 70 (61 to 79) | 76 (70 to 83) | 70 (65 to 75) |
| 90% | 0.85 | 53 (51 to 57) | 66 (57 to 80) | 73 (67 to 83) | 70 (66 to 75) |

## 2. How much of a speed bump survives the average of 200 ms?

**On soft springs about 40% for a common bump at 40 km/h, and the app reports no bump of a normal size.**

- A bump of 75 or 100 mm by 3.7 m keeps about 70% of its peak at 20 km/h and 40% from 40 km/h on. A short bump of 1 m keeps under 10% from 40 km/h on, because the average then holds both the push up and the fall.
- The rule asks for 0.80 g after the average, together with a pitch rate over 18 °/s and more than 35 km/h. With soft springs that takes a bump of 400 mm or more. Real speed bumps have 50 to 120 mm.
- A body without any suspension would pass 0.80 g on a 100 mm bump at 40 km/h, so a very stiff car or a hit on the bump stops could be reported. The recorded trips are at the soft end: their largest vertical deviation was 0.23 g.
- So "Chassis Care" is 100 for nearly every trip, and says nothing about how bumps were taken. The board would have to send the peak of each 200 ms, as `docs/AUDIT.md` recommends.

3410 crossings at a constant speed with a perfect board, 10 for each combination, because it matters when the bump falls within the 200 ms. Each cell: largest true vertical acceleration of the body → largest reported one (share that is left), both in g without gravity. `n/10` counts the crossings that the app reported as an incident; without it there were none.

| Bump (height × length) | 20 km/h | 30 km/h | 40 km/h | 50 km/h | 60 km/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 mm × 1.0 m | 0.31 → 0.10 (32%) | 0.43 → 0.06 (14%) | 0.56 → 0.04 (8%) | 0.68 → 0.03 (5%) | 0.80 → 0.04 (5%) |
| 75 mm × 3.7 m | 0.25 → 0.17 (70%) | 0.32 → 0.15 (48%) | 0.34 → 0.13 (37%) | 0.36 → 0.13 (37%) | 0.38 → 0.15 (40%) |
| 100 mm × 3.7 m | 0.33 → 0.23 (70%) | 0.43 → 0.20 (48%) | 0.46 → 0.17 (37%) | 0.48 → 0.18 (37%) | 0.51 → 0.20 (40%) |
| 100 mm × 6.0 m | 0.11 → 0.10 (89%) | 0.19 → 0.16 (84%) | 0.27 → 0.21 (79%) | 0.31 → 0.26 (82%) | 0.38 → 0.28 (74%) |

The share left depends on luck: for 75 mm × 3.7 m at 40 km/h it goes from 30 to 45%.

Lowest bump that the app reports at least once / every time. The rule only applies above 35 km/h, so nothing is ever reported at 35 km/h or below.

| Bump length | 36 km/h | 40 km/h | 50 km/h | 60 km/h |
| --- | ---: | --- | --- | --- |
| 0.5 m | 1000 / over 1000 mm | over 1000 mm | over 1000 mm | over 1000 mm |
| 1.0 m | 650 / over 1000 mm | 800 / over 1000 mm | 1000 / over 1000 mm | 900 / over 1000 mm |
| 2.0 m | 450 / over 1000 mm | 500 / over 1000 mm | 600 / over 1000 mm | 500 / over 1000 mm |
| 3.7 m | 450 / 650 mm | 450 / 600 mm | 450 / 750 mm | 450 / 700 mm |
| 6.0 m | 500 / 650 mm | 450 / 650 mm | 400 / 500 mm | 400 / 500 mm |

The body is a mass on linear springs (1.25 Hz, damping 0.3), with the front and rear axle one after the other. That is the soft end: real dampers are stiffer in a fast hit, and a spring can reach its stop. The other end is a body that follows the bump exactly, as without any suspension. Then the shock is `2π² h v² / L²`, and the share left at best is `sin(a) / a` with `a = π v 0.2 / L`. A real car is between the two tables:

| Without suspension | 20 km/h | 30 km/h | 40 km/h | 50 km/h | 60 km/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 mm × 1.0 m | 3.11 → 0.00 (0%) | 6.99 → 0.00 (0%) | 12.42 → 0.00 (0%) | 19.41 → 0.00 (0%) | 27.96 → 0.00 (0%) |
| 75 mm × 3.7 m | 0.34 → 0.29 (86%) | 0.77 → 0.53 (70%) | 1.36 → 0.69 (50%) | 2.13 → 0.64 (30%) | 3.06 → 0.33 (11%) |
| 100 mm × 3.7 m | 0.45 → 0.39 (86%) | 1.02 → 0.71 (70%) | 1.82 → 0.91 (50%) | 2.84 → 0.85 (30%) | 4.08 → 0.44 (11%) |
| 100 mm × 6.0 m | 0.17 → 0.16 (94%) | 0.39 → 0.34 (88%) | 0.69 → 0.54 (79%) | 1.08 → 0.74 (68%) | 1.55 → 0.88 (56%) |

## 3. What tilt and what GPS delay change the grade?

**With the calibration of LABSIS, a normal mounting moves the grade by up to 3 points. Without it, 2° of tilt are enough to change it.**

- **Tilt to the side or forward:** the tare takes it out. Up to 5° changes few trips, by at most 3 points, and pitch hardly matters up to 10°. Without calibration, 5° of pitch cost up to 9 points and 10° of roll up to 16.
- **Turned about the vertical:** no calibration sees this, neither that of LABSIS nor that of the app. 5 to 10° stay within 4 points, but 20° cost up to 16, because braking and cornering mix. The board has to be mounted straight.
- **GPS delay:** up to 0.5 s changed one score, by 1 point. The limits are checked with the IMU, and the speed plays a smaller part. From 1 s on it upsets the slope tracker, which takes the change in speed out of the tilt, and combined incidents appear or go missing. The delay of the real board is 0.1 to 0.3 s.
- A change to a better score is an error too: a tilted sensor measures less of the cornering.

1224 gradings of 24 drives (3 drivers, 4 roads, 2 seeds), with normal IMU noise and one more error at a time. Each cell counts the drives whose score differs from that of the level board with LABSIS, and gives the range of the difference in points.

| Board | LABSIS | app recalibration | no calibration |
| --- | --- | --- | ---: |
| level, no delay | same | same | 3/24, 0 to +2 |
| roll 2° | 1/24, -1 to 0 | 1/24, -1 to 0 | 13/24, -6 to +3 |
| roll 5° | 2/24, 0 to +3 | 2/24, 0 to +3 | 12/24, -14 to +4 |
| roll 10° | 7/24, -1 to +5 | 7/24, -1 to +5 | 13/24, -16 to +5 |
| roll 20° | 10/24, -2 to +12 | 10/24, -2 to +12 | 24/24, -32 to -9 |
| pitch 2° | same | same | 7/24, -4 to 0 |
| pitch 5° | same | same | 12/24, -9 to 0 |
| pitch 10° | 1/24, 0 to +1 | 1/24, 0 to +1 | 16/24, -19 to 0 |
| pitch 20° | 5/24, -1 to +3 | 7/24, -1 to +3 | 17/24, -32 to 0 |
| turned 5° | 6/24, -3 to +3 | 6/24, -3 to +3 | 6/24, -2 to +3 |
| turned 10° | 8/24, -2 to +4 | 8/24, -2 to +4 | 7/24, -2 to +4 |
| turned 20° | 14/24, -16 to +4 | 14/24, -16 to +4 | 14/24, -16 to +4 |
| turned 45° | 12/24, -4 to +11 | 12/24, -4 to +11 | 12/24, -4 to +7 |
| GPS speed 0.2 s late | 1/24, 0 to +1 | 1/24, 0 to +1 | 3/24, 0 to +2 |
| GPS speed 0.5 s late | 1/24, 0 to +1 | 1/24, 0 to +1 | 3/24, 0 to +2 |
| GPS speed 1 s late | 3/24, 0 to +2 | 3/24, 0 to +2 | 3/24, 0 to +2 |
| GPS speed 2 s late | 9/24, -8 to +2 | 9/24, -8 to +2 | 3/24, 0 to +2 |

"App recalibration" is the option of the app that starts from the raw axes. "No calibration" uses the raw axes as they are.

## 4. How far is each value from the truth?

**Without sensor errors the app recovers the truth, and with a typical board it stays close enough for everything but bumps and small differences between drivers.**

- **Speed and distance** are exact without errors. The delay of the GPS costs under 1 km/h, and the steps of the firmware almost nothing. A tunnel is the worst case for the speed, which is then a straight line between its two ends. A recording gap takes its distance away, on purpose.
- **Acceleration** is off by about 0.013 g along and across the road even with a perfect board. Along the road that is the slope tracker, which needs about 8 s to follow a new slope. Until then a change of 8% in the slope reads as 0.08 g. Across the road it is the lean of the body, about 9% of the cornering. A typical board gives about 0.02 g.
- **Vertical acceleration** keeps the offset of the sensor, about 0.05 g, because no calibration takes it out.
- **Heading** is off by about 0.6° without errors and 1.5° with all of them. **Position** is as good as the GPS, about 2.4 m.
- Each error alone changes only what it should. The one surprise: the 3% scale makes the cornering better on average, because its sign is random and sometimes cancels the lean.

312 trips: the same 24 drives (3 drivers, 4 roads, 2 seeds) for each row. Mean over the trips of the RMS error of each trip; for the distance, of the error of the whole trip without its sign. Accelerations and yaw rate are compared with the mean of the true ones over the same 200 ms.

| Error of the board | Speed (km/h) | Distance (%) | Along (g) | Across (g) | Vertical (g) | Yaw rate (°/s) | Heading (°) | Position (m) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| none | 0.00 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| IMU noise | 0.00 | 0.07 | 0.017 | 0.023 | 0.018 | 0.46 | 0.7 | 0.00 |
| IMU offset | 0.00 | 0.07 | 0.013 | 0.012 | 0.048 | 0.20 | 0.7 | 0.00 |
| IMU scale 3% | 0.00 | 0.07 | 0.015 | 0.007 | 0.031 | 0.20 | 0.4 | 0.00 |
| IMU resolution | 0.00 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| tilt 4°, 4°, 3° | 0.00 | 0.07 | 0.016 | 0.013 | 0.017 | 0.08 | 0.7 | 0.00 |
| GPS drift | 0.00 | 0.09 | 0.013 | 0.012 | 0.007 | 0.01 | 0.8 | 2.36 |
| GPS speed 0.2 s late | 0.74 | 0.07 | 0.012 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| GPS speed steps | 0.15 | 0.08 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| tunnel of 30 s | 4.13 | 0.38 | 0.014 | 0.012 | 0.007 | 0.01 | 0.7 | 4.59 |
| repeated times | 0.03 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.09 |
| gap of 10 s | 0.00 | 1.79 | 0.013 | 0.012 | 0.007 | 0.01 | 1.0 | 0.00 |
| all together | 4.22 | 1.70 | 0.021 | 0.021 | 0.051 | 0.54 | 1.5 | 5.44 |

## Limits of this study

- The car is one family car (1,475 kg with the driver, 150 hp), dry road, on default tyres.
- No traffic, gear changes, sideslip, wind, potholes or engine vibration beyond the recorded noise. Real driving is less regular, so real scores will spread more.
- The noise comes from the changes between rows of the recorded trips. That holds some real motion too, so it is rather too high.
- How far a board is turned about the vertical (3°) is an assumption. The recorded trips do not show it.
- The copy of LABSIS gives back every calculated column of both recorded trips to the last decimal, apart from the Kamm index, which needs the limits of that car. What it writes without a GPS fix is an assumption: position and speed 0, as the firmware sends them, and the last heading.
- The body lean of 5° per g is the estimate of the app for a family car, not a measurement.
- A perfect sensor in a parked car repeats itself, and the app then withholds the grade as if the sensor were stuck. So graded trips always have at least some IMU noise.
