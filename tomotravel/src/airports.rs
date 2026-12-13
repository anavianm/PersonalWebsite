//! Airport table from OurAirports (data/airports.tsv, no header).
use std::collections::HashMap;
use std::sync::OnceLock;

pub struct Airport {
    pub lat: f64,
    pub lon: f64,
    pub city: String,
    pub country: String,
}

static TSV: &str = include_str!("../data/airports.tsv");
static TABLE: OnceLock<HashMap<String, Airport>> = OnceLock::new();

fn table() -> &'static HashMap<String, Airport> {
    TABLE.get_or_init(|| {
        TSV.lines()
            .filter_map(|l| {
                let mut p = l.split('\t');
                let iata = p.next()?.to_string();
                let lat = p.next()?.parse().ok()?;
                let lon = p.next()?.parse().ok()?;
                let city = p.next()?.to_string();
                let country = p.next()?.to_string();
                Some((iata, Airport { lat, lon, city, country }))
            })
            .collect()
    })
}

pub fn lookup(iata: &str) -> Option<&'static Airport> {
    table().get(&iata.to_ascii_uppercase())
}

/// For the "My data" airport search: `[[code, city, country, airport name, size 1-4], ...]` over every airport the
/// validation accepts (names and sizes from data/airport_search.tsv, tools/make_airports.py --search). Built once.
pub fn search_json() -> &'static str {
    static NAMES: &str = include_str!("../data/airport_search.tsv");
    static JSON: OnceLock<String> = OnceLock::new();
    JSON.get_or_init(|| {
        let extra: HashMap<&str, (u8, &str)> = NAMES
            .lines()
            .filter_map(|l| {
                let mut p = l.split('\t');
                Some((p.next()?, (p.next()?.parse().ok()?, p.next().unwrap_or(""))))
            })
            .collect();
        let mut codes: Vec<&String> = table().keys().collect();
        codes.sort();
        let rows: Vec<serde_json::Value> = codes
            .into_iter()
            .map(|c| {
                let a = &table()[c];
                let (rank, name) = extra.get(c.as_str()).copied().unwrap_or((1, ""));
                serde_json::json!([c, a.city, a.country, name, rank])
            })
            .collect();
        serde_json::Value::Array(rows).to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_airports_case_insensitively() {
        assert_eq!(lookup("jfk").unwrap().country, "US");
        assert_eq!(lookup("HND").unwrap().country, "JP");
    }

    #[test]
    fn unknown_is_none() {
        assert!(lookup("ZZZ").is_none());
    }

    #[test]
    fn search_json_covers_the_table() {
        let v: Vec<serde_json::Value> = serde_json::from_str(search_json()).unwrap();
        assert_eq!(v.len(), table().len());
        let jfk = v.iter().find(|r| r[0] == "JFK").unwrap();
        assert_eq!((jfk[1].as_str(), jfk[4].as_u64()), (Some("New York"), Some(4)));
        assert!(jfk[3].as_str().unwrap().contains("Kennedy"));
    }

    #[test]
    fn table_is_large() {
        assert!(table().len() > 5000);
    }
}
