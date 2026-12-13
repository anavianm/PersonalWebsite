//! Port of dev/flights/build.py `gc_miles` and `build_data`.
use crate::airports::{lookup, Airport};
use crate::model::Leg;
use serde_json::{json, Map, Value};

/// Great-circle miles (R = 3958.8), rounded half-to-even like Python `round()`.
pub fn gc_miles(a: &Airport, b: &Airport) -> i64 {
    let (p1, p2) = (a.lat.to_radians(), b.lat.to_radians());
    let h = ((p2 - p1) / 2.0).sin().powi(2)
        + p1.cos() * p2.cos() * ((b.lon - a.lon).to_radians() / 2.0).sin().powi(2);
    (2.0 * 3958.8 * h.sqrt().asin()).round_ties_even() as i64
}

/// Bump when `build_data` output changes: cached data.json rows with another version are rebuilt.
pub const BUILD_VERSION: u32 = 2;

/// Legs sorted by (date, flight). Callers must validate airport codes; a leg with an unknown code gets
/// miles 0 and its code is left out of `airports`.
pub fn build_data(legs: &[Leg]) -> Value {
    let mut sorted: Vec<&Leg> = legs.iter().collect();
    sorted.sort_by(|a, b| (&a.date, &a.flight).cmp(&(&b.date, &b.flight)));

    let mut out_legs = Vec::with_capacity(sorted.len());
    let mut trips: Vec<(String, Vec<usize>)> = Vec::new();
    let mut airports = std::collections::BTreeMap::new();
    for (i, l) in sorted.iter().enumerate() {
        let (a, b) = (lookup(&l.from), lookup(&l.to));
        let miles = match (a, b) {
            (Some(a), Some(b)) => gc_miles(a, b),
            _ => 0,
        };
        for (code, ap) in [(&l.from, a), (&l.to, b)] {
            if let Some(ap) = ap {
                airports.entry(code.clone()).or_insert_with(|| {
                    json!({"lat": ap.lat, "lon": ap.lon, "city": ap.city, "country": ap.country})
                });
            }
        }
        let mut leg = json!({
            "date": l.date, "flight": l.flight, "airline": l.airline, "from": l.from, "to": l.to,
            "aircraft": if l.aircraft.is_empty() { "Unknown" } else { &l.aircraft },
            "status": l.status, "miles": miles,
        });
        // like build.py: seat keys only when a seat is known (a friend's own entry, so no seat_conf)
        if let Some(seat) = &l.seat {
            leg["seat"] = json!(seat);
            if let Some(c) = &l.cabin {
                leg["cabin"] = json!(c);
            }
        }
        out_legs.push(leg);
        if let Some(t) = l.trip.as_deref().filter(|t| !t.is_empty()) {
            match trips.iter_mut().find(|(n, _)| n == t) {
                Some((_, idx)) => idx.push(i),
                None => trips.push((t.to_string(), vec![i])),
            }
        }
    }
    json!({
        "legs": out_legs,
        "trips": trips.into_iter().map(|(name, legs)| json!({"name": name, "legs": legs})).collect::<Vec<_>>(),
        "airports": Value::Object(airports.into_iter().collect::<Map<_, _>>()),
        "rides": [], "stations": {}, "paths": {},
    })
}
