# Metros — design (short)

Approved in conversation 2026-12-11.

## Intent
Record the city metro / urban rail systems Max has used: per system, which lines and which trains he rode.
No dates, no distances. First system: Fukuoka.

## Decided by Max
- A new "metros" kind, mapped like the rail rides (real OSM track, ground-hugging rail-style line).
- Per system: lines ridden + trains ridden. No distances computed; metros never count in any mile/rail total.
- Every train type ridden goes into the Rail yard as a pixel sprite.
- Fukuoka = Kūkō Line (City Subway), Nishitetsu Kaizuka Line, Nishitetsu Dazaifu Line, all grouped under "Fukuoka".
- Trains (all, over the last 20 years):
  - Kūkō: Fukuoka Subway 1000N, 2000N, 4000 series; JR Kyushu 303, 305, 103-1500 series
  - Kaizuka: Nishitetsu 600, 7050, 313 series
  - Dazaifu: Nishitetsu 5000, 6000, 3000, 9000 series; Tabito (8000 series, 2014-17; 3000 series after)

## Approach (my call, stated to Max)
- Considered: (a) rows in ground.csv with fake station pairs — rejected, rides need dates and get miles;
  (b) separate metros data file + whole-line paths — chosen.
- Data: private `~/work/flight-dashboard/metros.json`, copied to git-ignored `dev/flights/metros.json`.
  `{"systems": [{"id", "city", "country", "lines": [{"id", "name", "operator", "color", "osm_name",
  "termini": [[lat, lon], [lat, lon]], "vehicles": [...]}]}]}`
- Paths: `tools/fetch_routes.py --metros` fetches each line's OSM route relation, stitches the whole line
  terminus to terminus (same graph/shortest-path + checks as rides), stores `"metro:<line id>"` in routes.json.
- build.py: `data.json.metros` = systems with lines (+ `path` key into `D.paths`); no miles anywhere.
- Page (Trains / Both modes): each line drawn in its line colour; hover shows line, operator, trains;
  click opens a panel with the system's lines and train sprites.
- Rail yard: metro trains stabled alongside the rest, captioned with the line(s) instead of ride count / miles.
- Trips + Stats: a "Metros" section, one card per city: lines and trains. Not in rail totals.
- Sprites: new `TrainSprite` entries + `vehicles.json` specs for the 15 types, same style/scale as the others.
- Year filter does not apply (no dates); hidden in Flights mode. Missing `D.metros` (friends' site) = nothing shown.

## Non-goals
Distances, ride dates/counts, stations list, metros on the friends' site data.

## Left to the builder
Exact panel layout, line colours (official colour or OSM `colour`), sprite details from reference photos.
