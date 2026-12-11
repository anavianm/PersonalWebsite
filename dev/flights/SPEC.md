# Flights: design spec

A private page at `maxwellanavian.com/flights/`. It is a data visualization of every flight I've taken or booked: where, with which airline, on which aircraft, and how far.

## Data rules

- Each leg has only: date, flight number, airline, from, to, aircraft type, status (flown / upcoming).
- No booking references, no email or calendar sources, no names, no data provenance.
- The flight data is **never committed** (this repo is public). `flights.csv` lives only on my machines.
- The page holds no data. At runtime it fetches `flights/data.json`, which sits on the server behind the same Basic Auth. It is uploaded with `scp` after each rebuild and is git-ignored.
- The page code (`flights/index.html`) is committed like the rest of the site.
- Later, if flights should be added through the web, swap the JSON for SQLite plus a `GET /api/flights` endpoint next to the MOOP API. The page only changes the URL it fetches.

## Layout

The globe is the main view. Three tabs: **Globe**, **Trips**, **Stats**. Filters (status, year, airline) apply to every tab.

**Desktop (≥ 900 px):** slim translucent top bar (title, filters, tabs). The globe fills the screen. A totals chip and the airline legend sit bottom-left. Zoom, Fit and Flat buttons sit at the right. Clicking a leg opens a 380 px side panel.

**Phone:** the top bar shows the title and a Filters button that opens a sheet. The legend moves into that sheet. Tabs move to a bottom bar. Clicking a leg opens a full-height bottom sheet with one height that scrolls, and swiping down closes it.

## Globe

- Three.js, vendored, classic script build. Drag-to-rotate and pinch/scroll zoom are hand-rolled (no OrbitControls).
- **Stylized look:** land and borders from Natural Earth 50m, rasterized to a canvas texture: 2048×1024 on phones, 4096×2048 on desktop. Redrawn when the light/dark theme changes. Muted ocean and land, so the routes carry the color.
- **Routes:**
  - Great-circle arcs, with height ∝ distance.
  - One arc per (route, airline), all the same width.
  - Color by airline: the 7 airlines with the most miles get fixed slots from the dataviz palette, and the rest are gray "Other". Colors never change with filters.
  - Upcoming routes are dashed (`computeLineDistances()`).
- **Labels:**
  - Airport codes are always shown.
  - About 45 major cities are revealed by zoom level (two tiers).
  - Labels are HTML overlays, hidden on the far side of the globe. They are culled only where they overlap an airport.
- **Legend:** airline chips. Hover dims the other airlines, click pins.
- **Tooltips:** route, the airlines and flight numbers on it, miles.
- **Flat button:** switches to the existing 2D SVG map (from the prototype). The same code path is the fallback when WebGL is unavailable.
- **Reduce motion:** camera jump-cuts instead of flights, no plane animation.

## Leg panel

- **Header:** flight number, airline chip, date, status.
- **3D aircraft:** rendered in the same WebGL renderer as the globe (a second viewport/scene), not a second context, because iOS context loss is a risk. The globe's render loop pauses while the panel is open on phone.
  - The model is procedural, built from parameters: fuselage length and diameter, wingspan, sweep, engine count and mount (wing or tail), winglets.
  - Tail and nacelles are in the airline color; everything else is neutral. No logos or liveries.
  - Drag to orbit, slow auto-rotate.
  - Unknown types get a generic narrow-body.
- **Aircraft stats:** manufacturer, model, first flight, length, wingspan, typical seats, range, engines, cruise speed.
- **Leg stats:** cities, great-circle miles, estimated block time ("est.", distance / 500 mph + 30 min).
- **Animation:** a small plane flies along the selected arc.

## Trips

- Hand-written `trips.json` maps legs to named trips, e.g. "Fukuoka · Dec 2022".
- A flat list of trip cards, newest first. Each card shows dates, leg count and total miles, with its legs listed inline.
- Clicking a leg opens it on the globe.

## Stats

- Hero miles and tiles: flights, airports, aircraft types, longest flight.
- Miles by year and flights by year, stacked by airline.
- Aircraft types, and miles per airline.
- Hand-rolled SVG, reusing the prototype's chart code.

## Aircraft types

- A one-pass web lookup for every leg missing a type, using flight number + date + airports only.
- Take a scheduled or tracked record if one is found. Otherwise take the usual type on that route that year. If neither is found, leave the type blank, which shows as "Unknown".
- `aircraft.json` holds one record per type: display stats plus model parameters.

## Build & test

- **Build:** `dev/flights/build.py` (Python standard library) does two things. It writes `flights/index.html` from the template plus the vendored libraries (committed, no data). It writes `flights/data.json` from `flights.csv` and `trips.json` (git-ignored, uploaded). `aircraft.json` is reference data about aircraft types, not about me, so it is committed and inlined. Target: page under 3 MB.
- **Vendor:** three.min.js, topojson-client, Natural Earth 50m countries.
- **Server:** `flights/.htaccess` with Basic Auth (password file outside the web root), plus `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`.
- **Tests:**
  - A unit check of great-circle miles in `build.py`.
  - One Playwright smoke run: desktop and phone viewports, with no console errors, including the WebGL-off fallback, with one screenshot each.
