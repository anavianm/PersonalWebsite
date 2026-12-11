//! Airport table from OurAirports (data/airports.tsv, no header).
#![allow(dead_code)]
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
    fn table_is_large() {
        assert!(table().len() > 5000);
    }
}
