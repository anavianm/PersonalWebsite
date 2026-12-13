//! CSV import/export and the single validation point for every leg
//! (shared by CSV import and the web form).

use crate::airports;
use crate::model::{Leg, Status};

pub const TEMPLATE: &str = "date,flight,airline,from,to,aircraft,status,trip,seat,cabin\n2025-01-10,JL5,Japan Airlines,JFK,HND,Boeing 777-300ER,flown,Tokyo 2025,23A,Y\n";

/// The first 7 are required; trip, seat and cabin are optional.
const COLUMNS: [&str; 10] = ["date", "flight", "airline", "from", "to", "aircraft", "status", "trip", "seat", "cabin"];

/// Cabin codes and the names the form and CSV also accept (case-insensitive).
pub const CABINS: [(&str, &str); 4] = [("F", "First"), ("J", "Business"), ("W", "Premium economy"), ("Y", "Economy")];
const MAX_ROWS: usize = 5000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RowError {
    /// 0 = file/header level. Otherwise 1-based over data rows in the file,
    /// counting skipped blank lines (the number a user sees by counting the
    /// data lines after the header, blank lines included).
    pub row: usize,
    pub msg: String,
}

fn err(row: usize, msg: impl Into<String>) -> Vec<RowError> {
    vec![RowError { row, msg: msg.into() }]
}

fn valid_date(y: u32, m: u32, d: u32) -> bool {
    if !(1..=12).contains(&m) || d < 1 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let dim = match m {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    d <= dim
}

fn normalise_date(s: &str) -> Option<String> {
    let parts: Vec<&str> = s.split(|c| c == '-' || c == '/').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return None;
    }
    if !parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    let (y, m, d): (u32, u32, u32) = (parts[0].parse().ok()?, parts[1].parse().ok()?, parts[2].parse().ok()?);
    valid_date(y, m, d).then(|| format!("{:04}-{:02}-{:02}", y, m, d))
}

/// Validate and normalise a leg in place (trim, upper-case codes, date form).
pub fn validate_leg(l: &mut Leg) -> Result<(), String> {
    l.date = l.date.trim().to_string();
    l.flight = l.flight.trim().to_string();
    l.airline = l.airline.trim().to_string();
    l.from = l.from.trim().to_uppercase();
    l.to = l.to.trim().to_uppercase();
    l.aircraft = l.aircraft.trim().to_string();
    l.trip = l.trip.take().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    l.seat = l.seat.take().map(|t| t.trim().to_uppercase()).filter(|t| !t.is_empty());
    l.cabin = l.cabin.take().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());

    let trip = l.trip.as_deref().unwrap_or("");
    for (name, v) in [
        ("date", &l.date), ("flight", &l.flight), ("airline", &l.airline),
        ("from", &l.from), ("to", &l.to), ("aircraft", &l.aircraft), ("trip", &trip.to_string()),
    ] {
        if v.chars().count() > 80 {
            return Err(format!("{name} too long (max 80 characters)"));
        }
    }
    // defence in depth: the dashboard JS builds HTML strings from these, so no markup characters
    for (name, v) in [("flight", &l.flight), ("airline", &l.airline), ("aircraft", &l.aircraft), ("trip", &trip.to_string())] {
        if v.contains(['<', '>', '"']) {
            return Err(format!("{name} must not contain <, > or \""));
        }
    }
    l.date = normalise_date(&l.date)
        .ok_or_else(|| format!("invalid date '{}' (expected YYYY-MM-DD)", l.date))?;
    for (name, v) in [("flight", &l.flight), ("airline", &l.airline)] {
        if v.is_empty() {
            return Err(format!("{name} is required"));
        }
        if v.chars().count() > 40 {
            return Err(format!("{name} too long (max 40 characters)"));
        }
    }
    for code in [&l.from, &l.to] {
        if airports::lookup(code).is_none() {
            return Err(format!("unknown airport code '{code}'"));
        }
    }
    if l.from == l.to {
        return Err("from and to must differ".into());
    }
    if let Some(s) = l.seat.take() {
        // row number + letter only: the dashboard places it on the cabin map
        // (ASCII checked first: split_at counts bytes)
        let (row, letter) = if s.is_ascii() { s.split_at(s.len().saturating_sub(1)) } else { ("", "") };
        let ok = (1..=3).contains(&row.len()) && row.bytes().all(|b| b.is_ascii_digit()) && letter.bytes().all(|b| b.is_ascii_uppercase());
        let row = row.trim_start_matches('0');
        if !ok || row.is_empty() {
            return Err(format!("invalid seat '{s}' (row number and letter, like 23A)"));
        }
        l.seat = Some(format!("{row}{letter}"));
    }
    if let Some(c) = l.cabin.take() {
        let code = CABINS.iter().find(|(k, n)| c.eq_ignore_ascii_case(k) || c.eq_ignore_ascii_case(n)).map(|(k, _)| *k);
        l.cabin = Some(code.ok_or_else(|| format!("invalid cabin '{c}' (F, J, W or Y: first, business, premium economy, economy)"))?.into());
    }
    Ok(())
}

pub fn parse_csv(text: &str) -> Result<Vec<Leg>, Vec<RowError>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rdr = csv::ReaderBuilder::new().has_headers(false).flexible(true).trim(csv::Trim::All).from_reader(text.as_bytes());
    let mut recs = rdr.records();

    let header = match recs.next() {
        Some(Ok(h)) => h,
        Some(Err(e)) => return Err(err(0, format!("unreadable header: {e}"))),
        None => return Err(err(0, "empty file")),
    };
    // The csv crate may report a record's start at the blank lines before it,
    // so skip those before counting newlines.
    let line_of = |p: &csv::Position| {
        let b = text.as_bytes();
        let mut end = p.byte() as usize;
        while end < b.len() && (b[end] == b'\n' || b[end] == b'\r') {
            end += 1;
        }
        b[..end].iter().filter(|&&c| c == b'\n').count()
    };
    let header_line = header.position().map_or(0, |p| line_of(p));
    let names: Vec<String> = header.iter().map(|h| h.to_lowercase()).collect();
    let mut errors = Vec::new();
    for n in &names {
        if !COLUMNS.contains(&n.as_str()) {
            errors.push(RowError { row: 0, msg: format!("unknown column '{n}'") });
        }
    }
    for c in &COLUMNS[..7] {
        if !names.iter().any(|n| n == c) {
            errors.push(RowError { row: 0, msg: format!("missing column '{c}'") });
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let idx = |c: &str| names.iter().position(|n| n == c);

    let mut legs = Vec::new();
    let mut count = 0usize;
    for rec in recs {
        count += 1;
        if count > MAX_ROWS {
            return Err(err(0, "too many rows (max 5000)"));
        }
        let rec = match rec {
            Ok(r) => r,
            Err(e) => {
                let row = e.position().map_or(0, |p| line_of(p).saturating_sub(header_line));
                errors.push(RowError { row, msg: format!("unreadable row: {e}") });
                continue;
            }
        };
        if rec.iter().all(|f| f.is_empty()) {
            continue;
        }
        let row = rec.position().map_or(count, |p| line_of(p) - header_line);
        let get = |c: &str| idx(c).and_then(|i| rec.get(i)).unwrap_or("").to_string();
        let status = match get("status").to_lowercase().as_str() {
            "" | "flown" => Status::Flown,
            "upcoming" => Status::Upcoming,
            other => {
                errors.push(RowError { row, msg: format!("invalid status '{other}' (flown or upcoming)") });
                continue;
            }
        };
        let mut leg = Leg {
            id: 0, date: get("date"), flight: get("flight"), airline: get("airline"),
            from: get("from"), to: get("to"), aircraft: get("aircraft"), status,
            trip: Some(get("trip")), seat: Some(get("seat")), cabin: Some(get("cabin")),
        };
        match validate_leg(&mut leg) {
            Ok(()) => legs.push(leg),
            Err(msg) => errors.push(RowError { row, msg }),
        }
    }
    if errors.is_empty() { Ok(legs) } else { Err(errors) }
}

pub fn to_csv(legs: &[Leg]) -> String {
    let mut w = csv::WriterBuilder::new().terminator(csv::Terminator::Any(b'\n')).from_writer(Vec::new());
    w.write_record(COLUMNS).unwrap();
    for l in legs {
        let status = match l.status { Status::Flown => "flown", Status::Upcoming => "upcoming" };
        w.write_record([&l.date, &l.flight, &l.airline, &l.from, &l.to, &l.aircraft, status, l.trip.as_deref().unwrap_or(""),
            l.seat.as_deref().unwrap_or(""), l.cabin.as_deref().unwrap_or("")]).unwrap();
    }
    String::from_utf8(w.into_inner().unwrap()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: &str = "date,flight,airline,from,to,aircraft,status,trip\n";

    #[test]
    fn template_parses() {
        let v = parse_csv(TEMPLATE).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].from, "JFK");
        assert_eq!(v[0].trip.as_deref(), Some("Tokyo 2025"));
        assert_eq!(v[0].status, Status::Flown);
    }

    #[test]
    fn bom_crlf_blank_lines_ok() {
        let t = format!("\u{feff}{}\r\n\r\n2025-01-10,JL5,JAL,JFK,HND,,flown,\r\n\r\n", H.trim_end());
        let v = parse_csv(&t).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].trip, None);
        assert_eq!(v[0].aircraft, "");
    }

    #[test]
    fn lowercase_codes_uppercased() {
        let v = parse_csv(&format!("{H}2025-01-10,JL5,JAL,jfk,hnd,,,\n")).unwrap();
        assert_eq!((v[0].from.as_str(), v[0].to.as_str()), ("JFK", "HND"));
    }

    #[test]
    fn slash_date_normalised() {
        let v = parse_csv(&format!("{H}2025/1/10,JL5,JAL,JFK,HND,,,\n"));
        assert!(v.is_err()); // single-digit month not accepted
        let v = parse_csv(&format!("{H}2025/01/10,JL5,JAL,JFK,HND,,,\n")).unwrap();
        assert_eq!(v[0].date, "2025-01-10");
    }

    #[test]
    fn bad_date_reports_row() {
        let t = format!("{H}2025-01-10,A1,X,JFK,HND,,,\n\n2025-02-30,A2,X,JFK,HND,,,\n");
        let e = parse_csv(&t).unwrap_err();
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].row, 3);
    }

    #[test]
    fn unknown_airport_named_in_msg() {
        let e = parse_csv(&format!("{H}2025-01-10,A1,X,QQQ,HND,,,\n")).unwrap_err();
        assert!(e[0].msg.contains("QQQ"));
    }

    #[test]
    fn same_from_to_rejected() {
        assert!(parse_csv(&format!("{H}2025-01-10,A1,X,JFK,JFK,,,\n")).is_err());
    }

    #[test]
    fn all_errors_collected() {
        let e = parse_csv(&format!("{H}bad,A1,X,JFK,HND,,,\n2025-01-10,A1,X,QQQ,HND,,,\n2025-01-10,A1,X,JFK,HND,,,\n")).unwrap_err();
        assert_eq!(e.len(), 2);
    }

    #[test]
    fn header_errors_row_zero() {
        let e = parse_csv("date,flight,airline,from,to,aircraft,status,trip,colour\n").unwrap_err();
        assert_eq!(e[0].row, 0);
        assert!(e[0].msg.contains("colour"));
        let e = parse_csv("date,flight\n").unwrap_err();
        assert!(e.iter().all(|r| r.row == 0));
    }

    #[test]
    fn too_many_rows() {
        let mut t = H.to_string();
        for _ in 0..5001 {
            t.push_str("2025-01-10,A1,X,JFK,HND,,,\n");
        }
        let e = parse_csv(&t).unwrap_err();
        assert_eq!(e, vec![RowError { row: 0, msg: "too many rows (max 5000)".into() }]);
    }

    #[test]
    fn export_roundtrip() {
        let v = parse_csv(&format!("{H}2025-01-10,JL5,JAL,JFK,HND,B77W,upcoming,T1\n2025-02-11,NH9,ANA,HND,LAX,,flown,\n")).unwrap();
        let out = to_csv(&v);
        assert!(!out.contains('\r'));
        assert_eq!(parse_csv(&out).unwrap(), v);
    }

    #[test]
    fn html_chars_rejected_in_free_text() {
        for (i, col) in ["flight", "airline", "aircraft", "trip"].iter().enumerate() {
            for bad in ["<img src=x>", "a>b", "say \"hi\""] {
                let mut f = ["XX1", "Some Air", "Boeing 777", "Trip"];
                f[i] = bad;
                let mut leg = Leg {
                    id: 0, date: "2025-01-10".into(), flight: f[0].into(), airline: f[1].into(), from: "JFK".into(),
                    to: "HND".into(), aircraft: f[2].into(), status: Status::Flown, trip: Some(f[3].into()), seat: None, cabin: None,
                };
                let e = validate_leg(&mut leg).unwrap_err();
                assert!(e.starts_with(col) && e.contains('<') && e.contains('>') && e.contains('"'), "{col} {bad}: {e}");
            }
        }
        // the CSV import goes through the same check
        let e = parse_csv(&format!("{H}2025-01-10,XX1,<b>Air</b>,JFK,HND,,flown,\n")).unwrap_err();
        assert!(e[0].msg.starts_with("airline"), "{e:?}");
        // apostrophes and ampersands stay allowed (real airline names use them)
        let mut ok = parse_csv(TEMPLATE).unwrap().remove(0);
        ok.airline = "Aer Lingus & Friends' Air".into();
        assert!(validate_leg(&mut ok).is_ok());
    }

    #[test]
    fn seat_and_cabin() {
        let v = parse_csv(TEMPLATE).unwrap();
        assert_eq!((v[0].seat.as_deref(), v[0].cabin.as_deref()), (Some("23A"), Some("Y")));
        // optional columns: an old 8-column file still imports, with no seat
        let v = parse_csv(&format!("{H}2025-01-10,JL5,JAL,JFK,HND,,flown,\n")).unwrap();
        assert_eq!((v[0].seat.as_deref(), v[0].cabin.as_deref()), (None, None));
        let h = "date,flight,airline,from,to,aircraft,status,seat,cabin\n";
        for (seat, cabin, want) in [("023a", "business", ("23A", "J")), (" 7K ", "j", ("7K", "J")), ("101D", "Premium Economy", ("101D", "W"))] {
            let v = parse_csv(&format!("{h}2025-01-10,JL5,JAL,JFK,HND,,flown,{seat},{cabin}\n")).unwrap();
            assert_eq!((v[0].seat.as_deref().unwrap(), v[0].cabin.as_deref().unwrap()), want);
        }
        for bad in ["A23", "23", "1234A", "23AB", "0A", "2 3A", "<b>", "2é", "é"] {
            let e = parse_csv(&format!("{h}2025-01-10,JL5,JAL,JFK,HND,,flown,{bad},\n")).unwrap_err();
            assert!(e[0].msg.starts_with("invalid seat"), "{bad}: {e:?}");
        }
        let e = parse_csv(&format!("{h}2025-01-10,JL5,JAL,JFK,HND,,flown,,Z\n")).unwrap_err();
        assert!(e[0].msg.starts_with("invalid cabin"), "{e:?}");
        let v = parse_csv(TEMPLATE).unwrap();
        assert_eq!(parse_csv(&to_csv(&v)).unwrap(), v);
    }

    #[test]
    fn quotes_and_commas_roundtrip() {
        let mut v = parse_csv(TEMPLATE).unwrap();
        v[0].airline = "Air 'X', Ltd".into();
        v[0].trip = Some("Paris, Lyon & back".into());
        assert_eq!(parse_csv(&to_csv(&v)).unwrap(), v);
    }
}
