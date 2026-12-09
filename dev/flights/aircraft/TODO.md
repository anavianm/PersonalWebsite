# Aircraft models: known issues (parked 2026-12-09)

Found by comparing the models with manufacturer drawings and photos. Not fixed yet.

## Biggest: nose cross-section (head-on view)
- Every nose section is an ellipse. Head-on, the noses come out too wide at the windscreen sill, too narrow at the
  crown and pointed at the chin; real noses are round and broad.
- Fitting the side drawings pushed several noses pointier, so side and head-on can't both match today.
- Options:
  - A squareness (superellipse) or upper-taper setting in `at()` for `s < lnC`.
  - Better: a per-type table of measured nose sections (top, bottom, half-width at about 8 stations), replacing the
    nose formulas.

## Nose settings that photos show are wrong (not yet changed)
- 737 family: crown too full and blunt.
- 757-200: crown too high.
- A380-800: crown about 0.45 m too low at the windscreen. The panes sit 0.2 m below their photo height to stay
  under it.
- 717: nose too long and too low; the real one is blunter.
- A320 family: crown about 0.15 m too full near 1.4 m from the tip.
- ERJ-145: crown not steep enough at the windscreen; reads too pointed in 3/4 view.
- 767: chin still the worst side fit (0.095 m rms); a higher `nose_chin` creases.
- A330: real nose has a small concave step (0.15-0.25 m) at the windscreen foot and a radome bump; not modelled.
- A220: real nose tip is more bulbous than any setting gives.
- A350: front 3/4 photos show a blunter nose than the model.

## Windscreens
- A350: glass (0x1a2129) and mask (0x07090c) are nearly the same colour, so the panes merge into one band.
  Make the glass lighter or bluer when a mask is present, or draw a thin light frame per pane.
- Panes were placed inside the model's nose surface, so they move with any nose change. Refit after a nose rework.

## Tail and fin
- 777, 767, 787: tail cone and fin not checked against drawings.
- A350 tail cone: a faint crease where the cone starts (`tail_linear` 0.8).
- A220: tailplane may reach past the tail-cone end; check against the drawing.
- 737: tail cone should end blunt (a `tail_end` height setting).

## Other
- E-Jets: `fuselage_height` is 3.35 in the model against 3.04 in the drawing.
- Preview: the default head-on camera is a wide lens about 3 m from the nose and exaggerates nose shape; compare
  head-on with `fov=4..8`.

## New types (2026-12-09): 777-200ER, 737-500, British Airways livery
- BA fin: straight even bands; the real Chatham flag fin has wavy, tapering shapes with thin white gaps.
- BA: red tail cone and stabiliser root not drawn; blue belly band thinner than photos; cowl has no white lip.
- 777-200ER wingtip: plain cut, tip chord slightly larger than the drawing.
- 737-500: dorsal fillet short; ANA fin logo small; not checked against 3/4 photos.
- American livery: title smaller than in photos.
