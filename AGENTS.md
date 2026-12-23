# Engineering Guidelines

These rules apply to every coding agent. The maintainer audits and merges all work.

Read the "Decisions" section of `docs/AUDIT.md` before changing parsing, calibration, vehicle data, limits, scoring or export. Its finding IDs (`A-01` to `A-34`) are used in issues, tests and pull requests.

1. SURGICAL SCOPE:
   - An issue authorizes the files and signature changes it lists. Ask the maintainer before going beyond them.
   - Report unrelated problems in the pull request instead of fixing them there.

2. SIGN CONVENTIONS (ISO 8855 / ENU — Single Boundary in `src/core/calibration.ts`):
   - `+ax`: forward acceleration | `-ax`: braking. LABSIS input: `ax = +compensatedLonG * 9.80665` (from `accelY` / `accel_lon_comp_g`).
   - `+ay`: left turn | `-ay`: right turn (ISO 8855). LABSIS input: `ay = -compensatedLatG * 9.80665` (from `accelX` / `accel_lat_comp_g`).
   - `omega_z`: positive counter-clockwise (left) and negative clockwise (right) in `rad/s`. Convert input in `°/s` via `* Math.PI / 180`.
   - LABSIS gyro axes (PCB frame: X right, Y forward, Z up): pitch `omegaY = -gyro_x`, roll `omegaX = +gyro_y`, both in `rad/s`.
   - Positive `roll` = right side down (left turn `+ay`); positive `pitch` = nose down (braking `-ax`).
   - All modules downstream of `src/core/calibration.ts` operate exclusively in ISO 8855 / SI (`m`, `m/s`, `m/s²`, `rad`, `rad/s`, `N`).

3. PHYSICAL INVARIANTS:
   - Strict mass conservation: `Fz_FL + Fz_FR + Fz_RL + Fz_RR == m * g` (tolerance `< 1e-3 N`).
   - Low-speed steering (Block C): apply ramp `w_u = clamp((u - 0.3) / 1.2, 0, 1)`, use `max(u, 1.0)` to prevent division by zero/`NaN`, and clamp to `±deltaMax`.
   - Kamm v2.2 invariants: `brakeLimit >= accelLimit`, and on slippery surfaces always enforce `limits <= gripLimitG` (never exceed physical grip).
   - Running mass: use `curbMassKg + payloadKg` (never `gross_weight_kg` / GVWR from the catalog).
   - Temporal gaps with `dt > 1.0 s` must close incident clusters and skip derivatives (`jerk`, `du/dt`, road-grade).
   - Scoring data sufficiency: require `>= 1500` samples (5 min total at 5 Hz) **AND** `>= 120 s` moving duration.

4. INPUT & SCORING CONTRACT:
   - Supported input is LABSIS v2.2 at 5 Hz. Reject anything else with a message that says what to do.
   - A missing value is unknown, never zero. Without a GPS fix the firmware sends speed `0.0`: treat it as unknown too.
   - A repeated `timestamp_ms` is a new IMU sample with an old GPS time. Repair its time and keep the row.
   - Missing or failed sensors withhold the overall grade. Playback still works.
   - Vehicle values resolve in this order: manual, selected car, CSV, defaults. Payload comes from the CSV unless edited.
   - Every grade carries its scoring version. Compare grades only within one version.

5. STANDARDS & STACK:
   - The interface is in English (`test/ui/interfaceLanguage.test.ts` checks it). Issues stay in Portuguese.
   - TypeScript with `"strict": true` and `"noUncheckedIndexedAccess": true` (avoid `as any`).
   - `src/core/` 100% pure, with zero DOM and zero external math libraries (compatible with Vitest/Node.js and Web Workers).
   - Unit and integration tests in **Vitest** (`npm run check` must pass before merges).
   - Vehicle catalog (Option B): raw source in `data/vehicles.csv` (outside `src/`), compiled to `public/data/vehicles.index.json` via `npm run build:catalog`.
   - MapLibre GL JS uses native types (do NOT install `@types/maplibre-gl`); any string coming from CSV must be sanitized (`textContent` / `escapeHtml`).

## Tests

- `test/audit/` pins confirmed defects with `knownDefect`, an expected failure that turns red once the defect is fixed. In the pull request that fixes it, change `knownDefect` to `it`.
- Assertions there are the acceptance criteria. If one looks wrong, ask the maintainer and leave it unchanged.
- The recorded trips live in `tmp/csv/`, which git ignores. Copy that folder into a new worktree, otherwise the real-trip tests are skipped.

## Workflow

1. Start from an issue and branch from `main` with the branch name it gives, for example `fix/phase7.5-outputs`.
2. Done means: every acceptance point in the issue is met, `npm run check` passes, and the README matches the new behavior.
3. Open a pull request with one `Closes #<number>` line per issue. If grades can change, include the score and incident count of both recorded trips before and after.
4. The maintainer merges.

Issues are written in Portuguese with the sections of the existing ones: Objetivo, Branch & Ficheiros, Requisitos Técnicos, Critérios de Aceitação (TDD). New issues also need a phase label, milestone, priority and size on the project board. Code, commits and pull requests are in English.

## Commit Conventions

All commit messages MUST follow Conventional Commits in English:

`<type>(<scope>): <imperative lowercase summary>`

### Allowed Types
| Type | When to use | Example |
| :--- | :--- | :--- |
| `feat` | New feature or calculation | `feat(kamm): calculate dynamic tire friction limits` |
| `test` | Unit test creation or adjustment | `test(kamm): add assertion for wet baseline 0.32G` |
| `fix` | Bug fix, typing fix, or physics error | `fix(parser): adjust timestamp millisecond precision` |
| `refactor` | Code change that does not alter behavior | `refactor(math): extract vector normalization module` |
| `chore` | Tooling, configs, scripts, or dependencies | `chore(deps): update vite and typescript config` |
| `docs` | Technical documentation and `.md` files | `docs: add local test instructions to README` |

### Rules
- Keep the subject line under 72 characters, in the imperative mood, and lowercase (no trailing period).
- `<scope>` is optional for `docs` and `chore`.
- Generate a single-line subject by default (add a bulleted body only if strictly necessary for multi-part changes).
- Issue numbers go in the pull request, not in the subject.
- Commits, code, issues and pull requests carry no AI attribution: no co-author trailer and no "Generated with" line.
