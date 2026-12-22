# What the app can and cannot tell: a study with virtual trips

Written by `node scripts/virtualStudy.ts` from 7530 graded trips. Do not edit it by hand.

Nobody drove these trips. A program makes the road and the driver, so the true motion is known at every moment. A virtual copy of the circuit board records it, a copy of LABSIS exports the CSV, and the app processes that like any other file.

**What this study tests:** the measurement chain, from the sensors to the grade, and whether the grade is consistent with itself. **What it does not test:** whether the thresholds are right, and whether real drivers behave like these. Real drives with a label are still needed for that (issue 35), and grades stay provisional until then.

| Question | Answer |
| --- | --- |
| 1. Does the score separate calm, brisk and aggressive? | Aggressive from the others, in nearly every pair. Calm from brisk almost only through false alarms. |
| 2. How much of a speed bump survives the average of 200 ms? | About 40% at 40 km/h. The app reports no bump of a normal size. |
| 3. What tilt and GPS delay change the grade? | With LABSIS, turning the board by 20° costs up to 16 points and a delay of 2 s up to 8; up to 5° of tilt or rotation stays within 5. Without calibration, 2° of tilt already costs several. |
| 4. How far is each value from the truth? | With a typical board: 0.8 km/h, 0.02 g, 0.8° of heading and 2.9 m. |

**The drivers** were set from published values before any grade was calculated, and those values were not changed afterwards. The code of the driver was corrected once later, after the first results: the calm driver crawled down slopes, because holding the car on the slope counted as braking. The study with the code from before that gave the same conclusions. The shares are of all the grip of a dry road (0.95 g).

| Driver | Accelerating | Braking | Cornering | Cruising, of the speed limit | Over a bump | From |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| calm | 10% (0.10 g) | 10% (0.10 g) | 10% (0.10 g) | 95% | 19 km/h | the "cautious" setting of a simulation in [Bae et al. 2020](https://arxiv.org/abs/2001.03908) ¹ |
| brisk | 24% (0.23 g) | 27% (0.26 g) | 38% (0.36 g) | 110% | 31 km/h | their "typical aggressive driver" setting, close to what 24 ordinary drivers reached in [Bosetti et al. 2014](https://doi.org/10.1007/s12544-013-0120-2) ¹ |
| aggressive | 33% (0.31 g) | 55% (0.52 g) | 75% (0.71 g) | 130% | 40 km/h | the largest values measured in human driving that these two papers quote (Moon, Reymond) ² |

The names are a choice: what one paper calls aggressive is "brisk" here. The settings of Bae et al. are targets for a simulated self-driving car, not measurements of drivers. The table of shares in part 1 does not depend on any of this. The speeds over bumps are from British measurements ([TAL 2/96](https://tsrgd.co.uk/pdf/tal/1996/tal-2-96.pdf) ²). The cruising speeds have no source for a single driver.

The shares are what the driver aims for, not a ceiling. They vary by 10% (one standard deviation, at most 30%) from one stretch between stops to the next, and the end of a stop can add about a tenth more. So the brisk driver, who aims for 0.26 g, sometimes brakes with almost 0.4 g.

¹ Read only in the parts that hold these values. ² Not read: known through the papers that quote it, or through a search summary. The same goes for Green 2000 (reaction time), ETSC PIN Flash 36 (speeding), Gillespie (springs of the car) and the data sheets of the two sensors. Check them before quoting them.

**The roads:**

- **town**, 4.5 km: 50 km/h, right-angle corners of 10 to 14 m, 7 lights, 7 bumps of 75 mm.
- **suburb**, 5.6 km: 50 km/h, roundabouts of 18 m, corners of 25 to 45 m, 4 lights.
- **winding**, 10.9 km: 90 km/h, 48 corners of 30 to 110 m.
- **hills**, 7.6 km: 70 km/h, climbs and descents of 4 to 8%, 24 corners of 40 to 80 m, 2 lights.

**The board** has these errors when it is "typical": the noise of the recorded trips, offsets of 50 mg and 0.2 °/s, a scale off by 3%, the steps of the sensor and the firmware, a tilt of 4° to the side, 4° forward and 3° about the vertical, a GPS drift of 2.1 m on each axis, a GPS speed 0.2 s late, and one repeated time in 1,000 rows. The sources are in `src/core/virtualPcb.ts`.

## 1. Does the score separate the drivers?

**The aggressive driver, yes. Calm and brisk, almost only through errors of measurement.**

- **Aggressive:** mean score of 78 to 84 by road, against 95 to 97 for brisk and 100 for calm. The wrong order came up in 0% of the comparisons on the worst road, and at most 2% of the brisk and aggressive pairs were equal.
- **Calm and brisk have equal scores in 6 to 22% of the pairs**, depending on the road. Whoever stays below about 0.3 g on every axis always gets 100, so the score cannot tell a very gentle driver from an ordinary one.
- **What does separate them is mostly error.** 614 of the 616 incidents of the brisk driver are false alarms: the true motion stayed within the limits. The body leans in a corner, so the sensor also measures a part of gravity and reads about 9% too much. With noise and scale errors on top, a corner taken close to the limit is reported as over it. This driver corners at 0.36 g on average, with a limit of 0.46 g; one further from the limit would have fewer. A perfect board on a body that does not lean gives 0.1 incidents per trip, a typical one 2.9.
- **The grade is lenient with the aggressive driver.** One trip had 48 incidents and still scored 84 (A). A pillar never falls below 20 and counts for a fifth, so bad cornering alone costs at most 16 points, however often it happens. The scores of this driver went from 74 to 84. "D" was never given, not even with 90% of all the grip.
- **The road matters as much as the driver:** the same share of the grip gives scores more than 20 points apart on different roads. Compare grades only on the same road.

600 trips: 50 seeds for each of 3 drivers on 4 roads, with every error of a typical board. The seed changes the driver and the board, and every road has its own seeds. The three drivers on a road share theirs, so they have the same boards. "Spread" is one standard deviation.

| Road | Driver | Mean | Spread | Range | Grades | Incidents | Minutes |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| town | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 15.1 |
| town | brisk | 97.4 | 2.3 | 92 to 100 | A, A+ | 2.0 (0 to 6) | 10.5 |
| town | aggressive | 77.6 | 1.9 | 74 to 81 | B | 17.8 (15 to 20) | 9.1 |
| suburb | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 14.2 |
| suburb | brisk | 95.6 | 3.3 | 87 to 100 | A, A+ | 3.3 (0 to 10) | 9.9 |
| suburb | aggressive | 81.4 | 1.6 | 78 to 84 | A, B | 25.3 (19 to 31) | 8.4 |
| winding | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 20.0 |
| winding | brisk | 95.2 | 3.6 | 84 to 100 | A, A+ | 4.9 (0 to 18) | 11.3 |
| winding | aggressive | 84.0 | 0.0 | 84 to 84 | A | 48.0 (48 to 48) | 8.7 |
| hills | calm | 100.0 | 0.0 | 100 to 100 | A+ | 0.0 (0 to 0) | 14.5 |
| hills | brisk | 97.5 | 2.1 | 90 to 100 | A, A+ | 2.2 (0 to 8) | 8.7 |
| hills | aggressive | 81.2 | 1.1 | 77 to 83 | B | 24.2 (23 to 26) | 7.1 |

Every score compared with every other on the same road:

| Road | Pair | Right order | Equal | Wrong order |
| --- | --- | ---: | ---: | ---: |
| town | calm above brisk | 78% | 22% | 0% |
| town | brisk above aggressive | 100% | 0% | 0% |
| suburb | calm above brisk | 88% | 12% | 0% |
| suburb | brisk above aggressive | 100% | 0% | 0% |
| winding | calm above brisk | 94% | 6% | 0% |
| winding | brisk above aggressive | 98% | 2% | 0% |
| hills | calm above brisk | 82% | 18% | 0% |
| hills | brisk above aggressive | 100% | 0% | 0% |

What the drivers really did, as the largest true value of each trip in g, and all incidents that the app reported in the 200 trips of each:

| Driver | Cornering | Braking | Accelerating | Incidents by kind | False alarms |
| --- | ---: | ---: | ---: | --- | ---: |
| calm | 0.10 to 0.12 | 0.08 to 0.12 | 0.06 to 0.12 | none | - |
| brisk | 0.37 to 0.47 | 0.22 to 0.39 | 0.16 to 0.29 | lateral 592, combined_brake 17, combined_traction 7 | 614 of 616 (99.7%) |
| aggressive | 0.73 to 0.89 | 0.36 to 0.58 | 0.23 to 0.39 | lateral 5322, combined_brake 242, braking 200 | 65 of 5764 (1.1%) |

A false alarm is an incident during which the true motion stayed within every limit (cornering 0.46 g, braking 0.52 g, accelerating 0.46 g for this car).

Where those of the brisk driver come from, in 200 more trips (10 seeds per road and row):

| Car and board | Incidents per trip | Mean score |
| --- | ---: | ---: |
| perfect board, body that does not lean | 0.1 | 100.0 |
| perfect board | 0.5 | 99.5 |
| only the noise of the IMU | 0.4 | 99.6 |
| only the 3% scale of the IMU | 0.0 | 100.0 |
| typical board | 2.9 | 96.5 |

To be independent of how the three profiles are defined, the next table gives one driver the same share of the grip for cornering, braking and accelerating (engine and corners allowing). 180 trips, 5 seeds per cell: mean score and range.

| Share of the grip | g | town | suburb | winding | hills |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10% | 0.10 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 20% | 0.19 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 30% | 0.28 | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) | 100 (100 to 100) |
| 40% | 0.38 | 93 (88 to 99) | 95 (91 to 97) | 86 (81 to 97) | 94 (90 to 98) |
| 50% | 0.47 | 66 (58 to 73) | 81 (79 to 83) | 83 (81 to 84) | 82 (78 to 83) |
| 60% | 0.57 | 57 (54 to 60) | 78 (75 to 81) | 82 (78 to 84) | 79 (75 to 83) |
| 70% | 0.66 | 55 (54 to 57) | 77 (72 to 79) | 77 (68 to 83) | 74 (71 to 77) |
| 80% | 0.76 | 56 (54 to 57) | 73 (68 to 80) | 72 (64 to 77) | 68 (66 to 71) |
| 90% | 0.85 | 53 (51 to 57) | 69 (62 to 73) | 70 (64 to 76) | 67 (65 to 70) |

## 2. How much of a speed bump survives the average of 200 ms?

**On soft springs about 40% for a common bump at 40 km/h, and the app reports no bump of a normal size.**

- A bump of 75 or 100 mm by 3.7 m keeps about 70% of its peak at 20 km/h and 40% from 40 km/h on. A short bump of 1 m keeps under 10% from 40 km/h on, because the average then holds both the push up and the fall.
- The rule asks for 0.80 g after the average, together with a pitch rate over 18 °/s and more than 35 km/h. With soft springs that takes a bump of 400 mm or more. Real speed bumps have 50 to 120 mm.
- A body without any suspension is no exception, although its shocks can pass 0.80 g after the average. In 800 such crossings the app reported 0. The pitch rate is too low when the vertical value is high enough, or the car falls away so fast that the sensor reads under 0.3 g, and the app discards that row as a dead sensor (in 38 crossings).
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

The body is a mass on linear springs (1.25 Hz, damping 0.3), with the front and rear axle one after the other. It is not checked against a real car. Real dampers are stiffer in a fast hit, and a spring can reach its stop.

The opposite extreme is a body that follows the bump exactly, as without any suspension. This table is calculated, for a board right above an axle and the best place of the 200 ms window. The shock is `2π² h v² / L²`. With `a = π v 0.2 / L`, the share left is `sin(a) / a`, or `0.5 / a` when the window is so long that it is better to catch only one end of the bump. A board in the middle of the car keeps less. The app was also run on this extreme, 800 crossings with the board above an axle and in the middle of the car: 0 incidents.

| Without suspension | 20 km/h | 30 km/h | 40 km/h | 50 km/h | 60 km/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 mm × 1.0 m | 3.11 → 0.44 (14%) | 6.99 → 0.67 (10%) | 12.42 → 0.89 (7%) | 19.41 → 1.11 (6%) | 27.96 → 1.33 (5%) |
| 75 mm × 3.7 m | 0.34 → 0.29 (86%) | 0.77 → 0.53 (70%) | 1.36 → 0.69 (50%) | 2.13 → 0.64 (30%) | 3.06 → 0.54 (18%) |
| 100 mm × 3.7 m | 0.45 → 0.39 (86%) | 1.02 → 0.71 (70%) | 1.82 → 0.91 (50%) | 2.84 → 0.85 (30%) | 4.08 → 0.72 (18%) |
| 100 mm × 6.0 m | 0.17 → 0.16 (94%) | 0.39 → 0.34 (88%) | 0.69 → 0.54 (79%) | 1.08 → 0.74 (68%) | 1.55 → 0.88 (56%) |

## 3. What tilt and what GPS delay change the grade?

**With the calibration of LABSIS, a mounting within 5° of straight moves the grade by up to 5 points. Without it, 2° of tilt already cost several points.**

- **Tilt to the side or forward:** the tare takes it out. Up to 5° changes few trips, by 1 or 2 points. Without calibration, 5° of pitch cost up to 11 points and 10° of roll up to 15.
- **Turned about the vertical:** no calibration sees this, neither that of LABSIS nor that of the app. 5 to 10° change up to 5 points, and 20° up to 16, because braking and cornering mix. The board has to be mounted straight.
- **GPS delay:** 0.2 s changes 3 of 36 scores, by up to 2; 0.5 s 5 of 36 scores, by up to 3; 2 s 13 of 36 scores, by up to 8. The limits are checked with the IMU, and the speed plays a smaller part. From 1 s on it upsets the slope tracker, which takes the change in speed out of the tilt, and combined incidents appear or go missing. The delay of the real board is 0.1 to 0.3 s.
- A change to a better score is an error too: a tilted sensor measures less of the cornering.

1836 gradings of 36 drives (3 drivers, 4 roads, 3 seeds), with normal IMU noise and one more error at a time. Each cell counts the drives whose score differs from that of the level board with LABSIS, and gives the range of the difference in points.

| Board | LABSIS | app recalibration | no calibration |
| --- | --- | --- | ---: |
| level, no delay | same | same | 5/36, -1 to +5 |
| roll 2° | same | same | 14/36, -8 to +5 |
| roll 5° | 3/36, 0 to +2 | 3/36, 0 to +2 | 18/36, -14 to +3 |
| roll 10° | 9/36, 0 to +2 | 8/36, 0 to +2 | 19/36, -15 to +7 |
| roll 20° | 17/36, -2 to +6 | 17/36, -2 to +6 | 36/36, -32 to -4 |
| pitch 2° | 1/36, 0 to +1 | 1/36, 0 to +1 | 8/36, -5 to 0 |
| pitch 5° | 1/36, 0 to +1 | 1/36, 0 to +1 | 19/36, -11 to 0 |
| pitch 10° | 5/36, 0 to +3 | 5/36, 0 to +3 | 24/36, -19 to 0 |
| pitch 20° | 8/36, 0 to +6 | 9/36, -1 to +6 | 27/36, -32 to 0 |
| turned 5° | 7/36, -2 to +5 | 7/36, -2 to +5 | 7/36, -2 to +5 |
| turned 10° | 9/36, -2 to +5 | 9/36, -2 to +5 | 7/36, -3 to +5 |
| turned 20° | 15/36, -16 to +2 | 15/36, -16 to +2 | 18/36, -16 to +3 |
| turned 45° | 20/36, -5 to +11 | 20/36, -5 to +11 | 19/36, -7 to +11 |
| GPS speed 0.2 s late | 3/36, 0 to +2 | 3/36, 0 to +2 | 5/36, -1 to +5 |
| GPS speed 0.5 s late | 5/36, 0 to +3 | 5/36, 0 to +3 | 5/36, -1 to +5 |
| GPS speed 1 s late | 7/36, 0 to +5 | 7/36, 0 to +5 | 5/36, -1 to +5 |
| GPS speed 2 s late | 13/36, -8 to +6 | 13/36, -8 to +6 | 5/36, -1 to +5 |

"App recalibration" is the option of the app that starts from the raw axes. "No calibration" uses the raw axes as they are.

## 4. How far is each value from the truth?

**Without sensor errors the app recovers the truth, and with a typical board it stays close enough for everything but bumps and small differences between drivers.**

- **Speed and distance** are exact without errors. The delay of the GPS costs under 1 km/h, and the steps of the firmware almost nothing. A tunnel is the worst case for the speed, which is then a straight line between its two ends. A recording gap takes its distance away, on purpose.
- **Acceleration** is off by about 0.013 g along and across the road even with a perfect board. Along the road that is the slope tracker, which needs about 8 s to follow a new slope. Until then a change of 8% in the slope reads as 0.08 g. Across the road it is the lean of the body, about 9% of the cornering. A typical board gives about 0.02 g.
- **Vertical acceleration** keeps the offset of the sensor, about 0.05 g, because no calibration takes it out.
- **Heading** is off by about 0.6° without errors, 0.8° with a typical board and 1.4° with a tunnel and a gap as well. **Position** is as good as the GPS, about 3 m.
- Each error alone changes only what it should.

504 trips: the same 36 drives (3 drivers, 4 roads, 3 seeds) for each row. Mean over the trips of the RMS error of each trip; for the distance, of the error of the whole trip without its sign. Accelerations and yaw rate are compared with the mean of the true ones over the same 200 ms.

| Error of the board | Speed (km/h) | Distance (%) | Along (g) | Across (g) | Vertical (g) | Yaw rate (°/s) | Heading (°) | Position (m) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| none | 0.00 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| IMU noise | 0.00 | 0.07 | 0.017 | 0.023 | 0.018 | 0.46 | 0.7 | 0.00 |
| IMU offset | 0.00 | 0.07 | 0.013 | 0.012 | 0.051 | 0.20 | 0.7 | 0.00 |
| IMU scale 3% | 0.00 | 0.07 | 0.014 | 0.011 | 0.032 | 0.20 | 0.5 | 0.00 |
| IMU resolution | 0.00 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| tilt 4°, 4°, 3° | 0.00 | 0.07 | 0.016 | 0.013 | 0.018 | 0.08 | 0.7 | 0.00 |
| GPS drift | 0.00 | 0.09 | 0.013 | 0.012 | 0.007 | 0.01 | 0.8 | 2.88 |
| GPS speed 0.2 s late | 0.74 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| GPS speed steps | 0.15 | 0.08 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.00 |
| tunnel of 30 s | 4.11 | 0.37 | 0.014 | 0.012 | 0.007 | 0.01 | 0.7 | 4.37 |
| repeated times | 0.02 | 0.07 | 0.013 | 0.012 | 0.007 | 0.01 | 0.6 | 0.08 |
| gap of 10 s | 0.00 | 1.74 | 0.013 | 0.012 | 0.007 | 0.01 | 1.0 | 0.00 |
| typical board | 0.76 | 0.09 | 0.020 | 0.023 | 0.052 | 0.54 | 0.8 | 2.88 |
| typical, with tunnel and gap | 4.21 | 1.60 | 0.020 | 0.023 | 0.052 | 0.54 | 1.4 | 5.57 |

## Limits of this study

- The car is one family car (1,475 kg with the driver, 150 hp), dry road, on default tyres.
- No traffic, gear changes, sideslip, wind, potholes or engine vibration beyond the recorded noise. Real driving is less regular, so real scores will spread more.
- The noise comes from the changes between rows of the recorded trips. That holds some real motion too, so it is rather too high.
- How far a board is turned about the vertical (3°) is an assumption. The recorded trips do not show it.
- The copy of LABSIS gives back every calculated column of both recorded trips to the last decimal, apart from the Kamm index, which needs the limits of that car. What it writes without a GPS fix is an assumption: position and speed 0, as the firmware sends them, and the last heading.
- The body lean of 5° per g is the estimate of the app for a family car, not a measurement.
- A perfect sensor in a parked car repeats itself, and the app then withholds the grade as if the sensor were stuck. So graded trips always have at least some IMU noise.
