use serde_json::{json, Value};
use tomotravel::airports::lookup;
use tomotravel::build::{build_data, gc_miles};
use tomotravel::model::{Leg, Status};

fn leg(date: &str, flight: &str, airline: &str, from: &str, to: &str, aircraft: &str, trip: Option<&str>) -> Leg {
    Leg {
        id: 0,
        date: date.into(),
        flight: flight.into(),
        airline: airline.into(),
        from: from.into(),
        to: to.into(),
        aircraft: aircraft.into(),
        status: Status::Flown,
        trip: trip.map(Into::into),
        seat: None,
        cabin: None,
    }
}

fn fixture_legs() -> Vec<Leg> {
    let mut rdr = csv_lines(include_str!("fixtures/legs.csv"));
    rdr.remove(0); // header
    rdr.into_iter()
        .enumerate()
        .map(|(i, f)| Leg {
            id: i as i64,
            date: f[0].clone(),
            flight: f[1].clone(),
            airline: f[2].clone(),
            from: f[3].clone(),
            to: f[4].clone(),
            aircraft: f[5].clone(),
            status: if f[6] == "upcoming" { Status::Upcoming } else { Status::Flown },
            trip: if f[7].is_empty() { None } else { Some(f[7].clone()) },
            seat: None,
            cabin: None,
        })
        .collect()
}

// fixture has no quoting or embedded commas
fn csv_lines(s: &str) -> Vec<Vec<String>> {
    s.lines().map(|l| l.split(',').map(String::from).collect()).collect()
}

#[test]
fn parity_with_python() {
    let expected: Value = serde_json::from_str(include_str!("fixtures/expected.json")).unwrap();
    assert_eq!(build_data(&fixture_legs()), expected);
}

#[test]
fn bos_jfk_is_187() {
    let m = gc_miles(lookup("BOS").unwrap(), lookup("JFK").unwrap());
    assert!((m - 187).abs() <= 2, "{m}");
}

#[test]
fn jfk_hnd_is_6758() {
    let m = gc_miles(lookup("JFK").unwrap(), lookup("HND").unwrap());
    assert!((m - 6758).abs() <= 15, "{m}");
}

#[test]
fn blank_aircraft_becomes_unknown() {
    let d = build_data(&[leg("2024-01-01", "X 1", "Air", "BOS", "JFK", "", None)]);
    assert_eq!(d["legs"][0]["aircraft"], "Unknown");
}

#[test]
fn empty_input_gives_empty_arrays() {
    let d = build_data(&[]);
    assert_eq!(d["legs"], json!([]));
    assert_eq!(d["trips"], json!([]));
    assert_eq!(d["airports"], json!({}));
    assert_eq!(d["rides"], json!([]));
    assert_eq!(d["stations"], json!({}));
    assert_eq!(d["paths"], json!({}));
}

#[test]
fn non_ascii_airline_roundtrips() {
    let d = build_data(&[leg("2024-01-01", "CI 12", "中华航空", "NRT", "SFO", "A350", None)]);
    let s = serde_json::to_string(&d).unwrap();
    assert!(s.contains("中华航空"));
    let back: Value = serde_json::from_str(&s).unwrap();
    assert_eq!(back["legs"][0]["airline"], "中华航空");
}
