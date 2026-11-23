# Engineering Guidelines for Google Antigravity

Collaborate as a technical copilot under strict human audit.
Mandatory rules:

1. SURGICAL SCOPE:
   - Modify ONLY the requested function or file.
   - Do not alter function signatures without prior authorization.

2. SIGN CONVENTIONS (ISO 8855 / ENU — Single Boundary in `src/core/calibration.ts`):
   - `+ax`: forward acceleration | `-ax`: braking. LABSIS input: `ax = +compensatedLonG * 9.80665` (from `accelY` / `accel_lon_comp_g`).
   - `+ay`: left turn | `-ay`: right turn (ISO 8855). LABSIS input: `ay = -compensatedLatG * 9.80665` (from `accelX` / `accel_lat_comp_g`).
   - `omega_z`: positive counter-clockwise (left) and negative clockwise (right) in `rad/s`. Convert input in `°/s` via `* Math.PI / 180`.
   - Positive `roll` = right side down (left turn `+ay`); positive `pitch` = nose down (braking `-ax`).
   - All modules downstream of `src/core/calibration.ts` operate exclusively in ISO 8855 / SI (`m`, `m/s`, `m/s²`, `rad`, `rad/s`, `N`).

3. PHYSICAL INVARIANTS:
   - Strict mass conservation: `Fz_FL + Fz_FR + Fz_RL + Fz_RR == m * g` (tolerance `< 1e-3 N`).
   - Low-speed steering (Block C): apply ramp `w_u = clamp((u - 0.3) / 1.2, 0, 1)`, use `max(u, 1.0)` to prevent division by zero/`NaN`, and clamp to `±deltaMax`.
   - Kamm v2.2 invariants: `brakeLimit >= accelLimit`, and on slippery surfaces always enforce `limits <= gripLimitG` (never exceed physical grip).
   - Running mass: use `curbMassKg + payloadKg` (never `gross_weight_kg` / GVWR from the catalog).
   - Temporal gaps with `dt > 1.0 s` must close incident clusters and skip derivatives (`jerk`, `du/dt`, road-grade).
   - Scoring data sufficiency: require `>= 1500` samples (5 min total at 5 Hz) **AND** `>= 120 s` moving duration.

4. STANDARDS & STACK:
   - TypeScript with `"strict": true` and `"noUncheckedIndexedAccess": true` (avoid `as any`).
   - `src/core/` 100% pure, with zero DOM and zero external math libraries (compatible with Vitest/Node.js and Web Workers).
   - Unit and integration tests in **Vitest** (`npm run check` must pass before merges).
   - Vehicle catalog (Option B): raw source in `data/vehicles.csv` (outside `src/`), compiled to `public/data/vehicles.index.json` via `npm run build:catalog`.
   - MapLibre GL JS uses native types (do NOT install `@types/maplibre-gl`); any string coming from CSV must be sanitized (`textContent` / `escapeHtml`).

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
