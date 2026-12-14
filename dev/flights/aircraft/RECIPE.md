# Aircraft models: recipe

This is how the first model (Boeing 787-9) was made. Follow the same steps for each other type.
`plane.js` is a single parametric generator. Adding or fixing a type normally means editing its
record in `aircraft.json`, not the code.

## Files

- `aircraft.json`: one record per type, keyed by display name. It holds the display stats and `params` for the model.
- `plane.js`: the generator. `Plane.build(name, airlineOrColor)` returns a `THREE.Group` in metres, with the nose toward +X and up as +Y. The second argument is an airline name from `liveries.json` (or one of its aliases), or a plain colour.
- `liveries.json`: one livery per airline, all in the same template (see "Liveries" below).
- `preview.html`: the test page. It has a type picker, Fit or True scale, Light or Dark, and spin on or off.
- `tools/sync_preview.py <aircraft dir>`: copies `aircraft.json` and `liveries.json` into `preview.html` (between the `/*AIRCRAFT*/` and `/*LIVERIES*/` markers).
- `tools/shoot.py <preview dir> '<jobs>'`: takes Playwright screenshots with software WebGL. It prints console errors and the bounding box of each type.

## How the generator builds a plane

1. **Fuselage.** A surface of revolution with a cross-section `at(s)` along the length. It has a nose cone (`nose_len` × diameter), a constant tube and a tail cone (`tail_len`) that rises toward the fin. `fuselage_height` gives an oval section, and `double_deck`/`hump` add the 747 or A380 upper deck.
2. **Cockpit and windows.** There is a dark window band wrapped around the nose and a cabin window line on each side, drawn as thin patches just off the surface.
3. **Wing.** The planform comes from `wingspan`, `wing_root_chord`, `wing_sweep_deg`, `wing_taper`, `wing_kink`, `dihedral_deg` and `wing_station`. NACA-style airfoil sections are lofted between stations and the half-wing is mirrored.
4. **Winglets.** `winglet` is one of `none`, `blended`, `split-scimitar`, `raked`, `sharklet` or `curved`. Each is a set of extra sections bent upward (raked instead extends the tip sweep).
5. **Engines.** Each nacelle is a revolved profile (inlet lip, body, exhaust plug), plus a dark intake face, a spinner and a pylon. `engine_mount: wing` places them at `engine_span` fractions of the semi-span. `tail` puts them on the rear fuselage, at `engine_station` (fraction of the length, default 0.7) and `engine_height` (fraction of the half-height above the centreline, default 0.3).
6. **Tail.** A swept vertical fin and a horizontal stabiliser (`fin_height`, `stab_span`). `tail: t-tail` puts the stabiliser on the fin tip and pulls the fin forward, so the tail stays inside the overall length.
7. **Materials.** Wings and trim are neutral and shared. With a plain colour, only the fin and nacelles take it. With a livery, the body and fin are painted in the fragment shader and logos are added as decals (see "Liveries").

## Optional detail params

All optional; with a param absent the model is exactly as before. Angles are radians, sizes metres, heights fractions of the half-height `Ry` unless noted.

| Param | Default | Meaning |
|---|---|---|
| `window_round` | 0 | Cabin (and door) window corner rounding: 0 rectangle, 1 full oval/stadium. Rounded windows are a 12-triangle fan. |
| `window_w`, `window_h` | 0.3, 0.42 × `window_scale` | Cabin window size in metres (override `window_scale`). |
| `window_y` | 0.218 (sin 0.22); -0.218 on double-deck | Height of the (main-deck) window line. E-jets about 0.37. |
| `window_end` | none | Fraction of the length where the cabin window row stops (CRJ900 0.71: none under the rear engines). |
| `door_round` | 0.3 | Door corner radius as a fraction of door width (also used for exits). |
| `door_y` | 0 | Moves the doors (and their windows) up or down, metres. |
| `exits` | none | Over-wing exits, fractions of the length: small rounded hatches with a window on the window line; they gap the window row. |
| `exit_w`, `exit_h` | 0.5, 0.95 | Exit hatch size. |
| `doors_upper` | none | Double-deck only: upper-deck doors (fractions of length). Top ~22% of the height below the crown; they gap the upper window row. |
| `door_upper_height` | `door_height` | Upper-deck door height (capped at 0.45 × height). |
| `cockpit_panes` | `[0.28, cockpit_split]` | Pane boundary angles per side, from the side toward the centre (the last pane runs to the centre post). `[0.2, 0.62, 1.0]` = 3 panes per side. The first is the side pane, cut at `cockpit_back`. |
| `cockpit_post` | 0.05 (centre 0.035) | Post width. A number sets every post (centre post 0.7 ×); a list sets each inner boundary's post from the side, e.g. `[0.04, 0.12, 0.04]` with 4 panes = 2 front + 2 side panes with a wide frame between. |
| `cockpit_slope` | 0 | How far the lower edge rises toward the back (Ry per nose length). A number raises the upper edge half as much (side panes taper); `[lower, upper]` sets both. Edges only move where the nose reaches that height. |
| `cockpit_round` | 0 | Pane corner rounding, 0..1 (fraction of half the pane height). |
| `cockpit_frame` | 0 | Matte black surround behind the panes, margin in metres (about 0.08-0.15), for the A350/787/A380 windscreen mask. |
| `cockpit_polys` | none | Explicit windscreen panes, replacing the band panes: a list of polygons (one side, mirrored), each a list of `[s, th]` corners. `s` = metres from the nose tip; `th` = angle around the body (0 = side at the section centre, pi/2 = top centre; from a head-on photo th = acos(x / local half-width)). |
| `cockpit_mask_poly` | none | With `cockpit_polys`: one `[s, th]` polygon drawn matte black behind the panes (787/A350/A380 mask). |
| `nose_chin` | 0.38 | Chin curve exponent (0.2-1.5): higher keeps the chin low longer before it rises. Too high gives a crease. |
| `cockpit_front` | 0 | Band panes only: metres from the tip ahead of which no pane edge starts. |
| `nose_crown` | 1 | The crown slopes down over this multiple of the nose length (1-2) while the chin and sides keep `nose_len`. A380: 1.43, a long forehead over a short chin. |
| `nose_crown_shape` | 0 | 0..1: blends the crown curve toward a gentler sine rise, so the forehead stays low longer and the windscreen starts further back (ERJ-145: 1). |
| `fin_station` | 0.975 | Fin root trailing edge as a fraction of fuselage length (0.8-1). Lower it when the real fin ends ahead of the tail cone (A320 about 0.93). |
| `stab_station` | 0.93 | Tailplane root trailing edge as a fraction of fuselage length (conventional tail). |
| `stab_chord` | 0.65 x fin root chord | Tailplane root chord in metres (conventional tail). |
| `stab_dihedral_deg` | 7 | Tailplane dihedral (conventional tail); the A380's is about 2. |
| `tail_top_drop` | 0.6 | How far the tail-cone crown falls by the end, in Ry. The A330 crown barely drops (0.1). |
| `tail_up` | 1.3 | How far the tail-cone belly rises by the end, in Ry. |
| `tail_linear` | 0 | 0..1: blends the belly upsweep from a kink-free curve toward a straight ramp (A330 0.6, A350 0.8). Above about 0.8 a crease shows where the cone starts. |
| `nose_fullness` | 0 | Blunter, fuller nose cone at the same `nose_len` (0.3-0.8 for A350/A380). |
| `nacelle_length` | 1.6 × D (wing), 2.3 × D (tail) | Now also used by tail-mounted engines. |
| `nacelle_squash` | 1 | Scales the lower half of wing nacelles in height (0.85 = 737 flattened cowl). |
| `nacelle_gap` | 0.06 | Gap between the top of a wing nacelle and the wing, × engine diameter. |
| `wing_height` | -0.52 | Wing root height. |
| `fin_sweep_deg` | 46 (T-tail), from `fin_te_sweep_deg` (conventional) | Fin leading-edge sweep. |
| `fin_dorsal` | 0 | Dorsal strake length in metres ahead of the fin root, over the lowest 12% of the fin. |
| `tail_overhang` | 0 | Metres a T-tail fin/stabiliser may reach past the fuselage end (lets the 717 fuselage be shorter than the overall length). |

## Steps for each type

1. **Research the published figures** for the exact variant: length, wingspan, height, fuselage diameter, wing sweep (25% chord), engine count and diameter, typical seats, range, first flight, engines and cruise Mach. Prefer the manufacturer's airport-planning document, then Wikipedia.
2. **Fill in the record** in `aircraft.json`. Set the display stats, `aliases` (short codes such as `789` and `B789`) and `params`. Copy the record of the closest existing type and change only what differs.
3. **Check the shape** with optional params: `nose_len`, `tail_len`, `wing_station`, `wing_kink`, `engine_span`, `fin_height`, `stab_span`, and the winglet style. This is where each type gets its character, for example the 787's raked tips and 7° dihedral, or the ERJ's T-tail with tail-mounted engines.
4. **Render** from four views: top, side, front and three-quarter, in light and dark.
   ```
   python3 tools/sync_preview.py .
   python tools/shoot.py <preview dir> '[["top.png",1100,800,"type=Boeing%20787-9&spin=off&phi=1.3&theta=0"],
                                         ["side.png",1100,800,"type=Boeing%20787-9&spin=off&phi=0&theta=0"]]'
   ```
   Query options: `type`, `only=<indexes>` with `sheet=1` (a grid of several types), `theme=dark`, `scale=true`, `spin=off`, `min` (cell size),
   `livery=<airline>` (default `boeing`; `none` for a plain colour), `focus=fin` (aim at the tail), `focus=nose` or `focus=<fraction of the length>` (aim at that point on the body) and `zoom=<n>` (camera n times closer).
   The camera angles are `theta` (yaw, default 0.85) and `phi` (elevation in radians, clamped to ±1.3, default 0.38). Find the exact side and front `theta` once on the first render.
5. **Compare** with a reference three-view drawing. Check the length-to-span ratio, where the wing root sits, engine size and position, and fin height. The bounding box from `shoot.py` must match length × span within about 2%.
6. **Fix** the params and render again. Change `plane.js` only for a shape the params cannot express. Any code change must keep every other type correct, so re-render a sheet of all types afterwards.
7. **Done when:** there are no console errors, the bounding box matches, the silhouette reads as the right type in all four views, and the tail and nacelles take the airline color.

## Rules

- Reference data about aircraft types only. No flight or personal data in these files.
- Unknown names must fall back to "Generic narrow-body". `build()` never throws.
- Keep the triangle count under about 13k per plane (most are 7-10k), because the small plane on the globe uses the same model. The fuselage spends its rings where the outline shows: 32 around, finer on the crown and sides, coarser at the belly, and only 3 stations along the parallel mid-section (its cross-section is constant there). Details (windows, door outlines, decals) sit about 1% of the radius off the true surface, so they stay above the faceted skin.

## Liveries

Each airline has one record in `liveries.json`, keyed by the airline name used in the flight data. Every record uses the same fields, so adding an airline means adding a record, not code.
Heights (`y`, `offset`, belly `edge` points) are fractions of the fuselage half-height: 0 is the middle, 1 the crown and -1 the keel. Positions along the body (`u`, `x`, `from`, `to`) run from 0 at the nose to 1 at the tail.

| Field | Meaning |
|---|---|
| `aliases` | Other names that map to this livery, for example `"Republic (Delta Connection)"` for Delta. |
| `body.base` | Main fuselage colour. |
| `body.belly` | `color` at the belly edge, `keel` at the bottom, and `edge`: a smooth curve through up to six `[u, height]` points. Everything below the curve is belly. |
| `body.stripes` | Up to four cheatlines: `color`, `offset` from the belly edge, full `width`, and optional `from`/`to` along the body. |
| `body.sweep` | A colour field above the belly edge that rises to the crown toward the tail (Boeing house, Peach, Alaska): `color`, `color2`, `start`, `end` and `fade`. |
| `body.pinstripe` | Faint horizontal pinstripes on painted areas (Boeing house). |
| `fin.color`, `fin.color2` | Fin colour at the root and at the tip. |
| `fin.bands` | Up to eight bands across the fin: `color`, `from`, `to` as a fraction of the chord (0 = leading edge, 1 = trailing edge). `fin.slant` tilts them with height (Delta, Southwest, American, ZIPAIR). |
| `fin.dots` | A dot field over the whole fin (JetBlue): `colors` (up to 4), `spacing` (grid step in metres) and `size` (dot diameter as a fraction of the step, varied per dot). |
| `nacelle` | Engine colour. |
| `of`, `from`, `until` | For an older (or newer) scheme of an airline, kept as its own record (e.g. `JAL Arc of the Sun`, `Air India (2007)`): `of` names the airline and `from` / `until` (ISO dates, either may be left out) the period it flew. A leg of that airline in that period is painted in this record unless the leg names a `livery`. Friends' tomotravel legs get it the same way. |
| `brand` | The airline's colour for routes and legends on the flights page: the livery's main colour, adjusted so it reads on both map themes and differs from the other airlines. |
| `decals` | Logos and titles. `on: "body"` uses `x` (centre), `len` (width, as a fraction of the length) and `y` (centre height). `on: "fin"` uses `mode` (`upright`, or `along` to run up the leading edge), `x` (chord fraction), `y` (height fraction) and `size`. A fin decal shrinks until it fits inside the fin with a margin. The artwork is `svg` (inline markup) or `text` with `font`, `color` and `spacing`. `glow` adds a little self-light so pale art stays pale. Body titles move into the nearest gap between doors and exits, shrinking if needed (`avoid_doors: false` turns this off), so doors can sit at their true positions. `tilt: -1` makes an `along` wordmark run down toward the leading-edge root instead (e.g. Spirit's right side). `types` (a pattern such as `"787"`) limits a decal to matching aircraft types, and `{model}` in `text` becomes the model code (`777`, `A350`). |

`on: "fin_photo"` (private records only, with `img`): a raster of the fin planform straightened out (left edge = leading edge, right edge = trailing edge, bottom = root, top = tip) stretched over the whole fin on both sides. `on: "fuselage_photo"` with `img` and `box` does the same along the body. Both take a data URL, so keep the art in `liveries.private.json`.

Steps for a new airline:
1. Find the airline's current logo SVGs on its Wikipedia article (Commons or English Wikipedia files). Fetch thumbnails or files slowly, because Wikimedia rate-limits fast clients.
2. Clean each SVG before embedding it with `tools/svg_logo.py` (`make(src, crop, color, pad)`): remove scripts, event handlers, external links and editor metadata, then set an explicit `viewBox`.
3. To use part of a logo (for example a tail symbol), crop the `viewBox` to that part. Measure the element bounds in a browser first, and don't pad a crop, or the neighbouring artwork shows. Recolour a crop to one colour only where the real livery does.
4. Fetch two or three side-on reference photos of the airline's current livery. Set the colours, the belly curve, the stripes and the fin to match them.
5. Render with `livery=<airline>` at `phi=0.1&theta=3.35`, plus `focus=fin&zoom=4`, and compare with the photos.

## Per-type notes

Only `params` in `aircraft.json` were changed (no `plane.js` code changes), so the 787-9 is untouched. Parameters were set from published figures and general knowledge of each type; they were judged against renders, not yet against side-by-side reference photos.

- Narrow-bodies (737, A320 family, 717, 757, E-jets, A220): `window_pitch` 0.7-0.76 and `window_scale` 0.8-0.85 make the windows look in proportion on small fuselages (the 0.97 default suits the widebodies). `nacelle_forward` about 0.95 and `nacelle_length` 3.3-3.9 put the engine inlet well ahead of the wing, as on real 737s and A320s.
- `doors` matter for liveries: titles sit at x 0.09-0.30 of the length, so the second door must be at or behind 0.30 (A321 uses 0.31). Two-door types use [0.10, 0.80]; the 4-door A321 uses [0.09, 0.31, 0.70, 0.85]. Keep every door at or below about 0.86, or it lands on the tail cone.
- 787-8 and 787-10 are copies of the 787-9 params with their own length and doors, so they stay consistent with the reference.
- A350-900/-1000 and 777-300ER: no chevrons, `nose_droop` 0.38-0.45, `fuselage_height` slightly above the diameter. The 737 MAX and A350 chevrons are on the core nozzle in real life, which the generator does not draw, so they were left off.
- Variants share one parameter set: edit the first type, then copy (`wingspan`, `winglet`, `fuselage_length`, `engine_diameter` and `doors` are the usual differences).
- Rendering tip: a clipped screenshot of the `.view` element at 900 px wide, scale 1, is about 4x cheaper to inspect than the full-page 2x shot.
