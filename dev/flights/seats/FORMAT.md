# seatmaps.json format

Facts only (rows, letters, cabins, galley/lav positions), no copied images. One file, two maps:

```json
{
  "configs": {
    "nh-789-dom": {
      "type": "Boeing 787-9", "airline": "ANA", "name": "ANA 787-9 domestic (2-class, 395 seats)",
      "years": "2014-", "seats": 395, "source": "airline seat map page + aeroLOPA facts, checked 2026-12",
      "decks": [ { "name": "Main deck", "sections": [ ... nose to tail ... ] } ]
    }
  },
  "use": {
    "ANA|Boeing 787-9": [ { "config": "nh-789-dom", "from": "2014-01-01", "to": "", "note": "domestic routes" } ]
  }
}
```

`use` keys are exactly `<airline>|<aircraft>` as in flights.csv (`operator` column, `aircraft` column).
Several entries per key are fine (by date range, or long-haul vs domestic): the page picks the one in force
on the flight date, and among those the one that holds the seat flown.

## sections (nose to tail, in order)

- Cabin run: `{"cabin": "J", "rows": [1, 8], "layout": "A-DG-K", "skip": [4], "pitch": 60, "seat": "flat"}`
  - `cabin` F first, J business, W premium economy, Y economy.
  - `layout`: seat letters by group, `-` = aisle. `.` = an empty seat slot (keeps columns lined up).
  - `row_layout`: per-row overrides, e.g. `{"33": ".BC-DEFG-HJ."}` for a row that loses window seats.
  - `skip`: row numbers that do not exist (e.g. 13, 44). Rows are numbered as the airline numbers them.
  - `pitch` in inches (sets row spacing); `seat`: `recliner` | `flat` | `suite` (cosmetic).
- Monument row: `{"block": [{"kind": "galley", "pos": "C"}, {"kind": "lav", "pos": "L"}], "depth": 8, "door": true}`
  - `kind`: galley, lav, closet, crew, bar, stairs. `pos`: L, C, R, W (full width), or `"from": 0.1, "to": 0.4` (fraction of cabin width).
  - `door: true` draws the main door gap at that point. `depth` in art px (default 8; ~5 in per px).
- `{"door": true}` bare door gap (no monuments), `{"exit": true}` over-wing exit mark, `{"space": 4}` blank.

Deck options: `nose`, `tail`
(art px, optional), `offset` (shift a deck down, e.g. an upper deck), `no_cockpit: true` for upper decks.
Rows on separate decks (747 upper deck, A380) go in their own deck object.
