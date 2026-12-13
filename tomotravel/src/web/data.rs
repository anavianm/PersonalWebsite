//! "My data": legs table, add/edit/delete forms, CSV template/export/import. Everything scoped to `Owner`.
use super::{render, see_other, AppError, AppState, Owner, Res, Seg, F};
use crate::csvio::{parse_csv, to_csv, validate_leg, RowError, CABINS, TEMPLATE};
use crate::db::ImportMode;
use crate::model::{Leg, Status};
use askama::Template;
use axum::extract::{multipart::MultipartRejection, Multipart, Query, State};
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use serde::Deserialize;

/// Form fields as typed (also the view model for table rows).
#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct LegForm {
    id: i64,
    date: String,
    flight: String,
    airline: String,
    from: String,
    to: String,
    aircraft: String,
    status: String,
    trip: String,
    seat: String,
    cabin: String,
}

impl LegForm {
    fn from_leg(l: &Leg) -> Self {
        LegForm {
            id: l.id,
            date: l.date.clone(),
            flight: l.flight.clone(),
            airline: l.airline.clone(),
            from: l.from.clone(),
            to: l.to.clone(),
            aircraft: l.aircraft.clone(),
            status: match l.status { Status::Flown => "flown", Status::Upcoming => "upcoming" }.into(),
            trip: l.trip.clone().unwrap_or_default(),
            seat: l.seat.clone().unwrap_or_default(),
            cabin: l.cabin.clone().unwrap_or_default(),
        }
    }

    /// Through `validate_leg`, the single validation point.
    fn to_leg(&self, id: i64) -> Result<Leg, String> {
        let status = match self.status.trim() {
            "flown" => Status::Flown,
            "upcoming" => Status::Upcoming,
            _ => return Err("status must be flown or upcoming".into()),
        };
        let mut l = Leg {
            id,
            date: self.date.clone(),
            flight: self.flight.clone(),
            airline: self.airline.clone(),
            from: self.from.clone(),
            to: self.to.clone(),
            aircraft: self.aircraft.clone(),
            status,
            trip: Some(self.trip.clone()),
            seat: Some(self.seat.clone()),
            cabin: Some(self.cabin.clone()),
        };
        validate_leg(&mut l)?;
        Ok(l)
    }
}

/// `<datalist>` options for the airline and aircraft inputs (tools/make_suggestions.py, from the public
/// dev/flights liveries.json and aircraft.json).
#[derive(Deserialize)]
struct Suggestions {
    airlines: Vec<String>,
    aircraft: Vec<String>,
}

fn suggestions() -> &'static Suggestions {
    static S: std::sync::OnceLock<Suggestions> = std::sync::OnceLock::new();
    S.get_or_init(|| serde_json::from_str(include_str!("../../data/suggestions.json")).expect("data/suggestions.json"))
}

#[derive(Template)]
#[template(path = "data.html")]
struct DataPage {
    nav: bool,
    cabins: &'static [(&'static str, &'static str)],
    airline_options: &'static [String],
    aircraft_options: &'static [String],
    legs: Vec<LegForm>,
    add: LegForm,
    edit: Option<LegForm>,
    error: Option<String>,
    import_errors: Vec<RowError>,
    notice: Option<String>,
}

impl DataPage {
    fn new(legs: &[Leg]) -> Self {
        DataPage {
            nav: true,
            cabins: &CABINS,
            airline_options: &suggestions().airlines,
            aircraft_options: &suggestions().aircraft,
            legs: legs.iter().map(LegForm::from_leg).collect(),
            add: LegForm { status: "flown".into(), ..Default::default() },
            edit: None,
            error: None,
            import_errors: vec![],
            notice: None,
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct DataQuery {
    edit: Option<String>,
    added: Option<String>,
    skipped: Option<String>,
}

pub async fn page(State(st): State<AppState>, o: Owner, q: Result<Query<DataQuery>, axum::extract::rejection::QueryRejection>) -> Res {
    let q = q.map(|Query(q)| q).unwrap_or_default();
    let legs = st.db.legs(o.id)?;
    let mut p = DataPage::new(&legs);
    if let Some(id) = q.edit.and_then(|s| s.parse::<i64>().ok()) {
        p.edit = legs.iter().find(|l| l.id == id).map(LegForm::from_leg);
    }
    if let (Some(a), Some(s)) = (q.added.and_then(|s| s.parse::<u64>().ok()), q.skipped.and_then(|s| s.parse::<u64>().ok())) {
        p.notice = Some(format!("Import done: added {a}, skipped {s} (already there)."));
    }
    render(StatusCode::OK, &p)
}

pub async fn add(State(st): State<AppState>, o: Owner, F(f): F<LegForm>) -> Res {
    match f.to_leg(0) {
        Ok(l) => match st.db.add_leg(o.id, &l)? {
            Ok(_) => Ok(see_other("/data")),
            Err(cap) => {
                let mut p = DataPage::new(&st.db.legs(o.id)?);
                p.add = f;
                p.error = Some(format!("{cap}. Delete some flights to add more."));
                render(StatusCode::BAD_REQUEST, &p)
            }
        },
        Err(msg) => {
            let mut p = DataPage::new(&st.db.legs(o.id)?);
            p.add = f;
            p.error = Some(msg);
            render(StatusCode::BAD_REQUEST, &p)
        }
    }
}

fn parse_id(s: &str) -> Result<i64, AppError> {
    s.parse().map_err(|_| AppError::NotFound)
}

pub async fn update(State(st): State<AppState>, o: Owner, Seg(id): Seg<String>, F(f): F<LegForm>) -> Res {
    let id = parse_id(&id)?;
    let legs = st.db.legs(o.id)?;
    if !legs.iter().any(|l| l.id == id) {
        return Err(AppError::NotFound);
    }
    match f.to_leg(id) {
        Ok(l) => {
            if !st.db.update_leg(o.id, &l)? {
                return Err(AppError::NotFound);
            }
            Ok(see_other("/data"))
        }
        Err(msg) => {
            let mut p = DataPage::new(&legs);
            p.edit = Some(LegForm { id, ..f });
            p.error = Some(msg);
            render(StatusCode::BAD_REQUEST, &p)
        }
    }
}

pub async fn delete(State(st): State<AppState>, o: Owner, Seg(id): Seg<String>) -> Res {
    if !st.db.delete_leg(o.id, parse_id(&id)?)? {
        return Err(AppError::NotFound);
    }
    Ok(see_other("/data"))
}

fn csv_download(name: &str, body: String) -> axum::response::Response {
    (
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        body,
    )
        .into_response()
}

pub async fn template_csv(_o: Owner) -> Res {
    Ok(csv_download("flights-template.csv", TEMPLATE.to_string()))
}

pub async fn export_csv(State(st): State<AppState>, o: Owner) -> Res {
    Ok(csv_download("my-flights.csv", to_csv(&st.db.legs(o.id)?)))
}

/// Multipart `file` + `mode` (add|replace). Any error: listed, nothing written.
pub async fn import(State(st): State<AppState>, o: Owner, mp: Result<Multipart, MultipartRejection>) -> Res {
    let fail = |errors: Vec<RowError>| -> Res {
        let mut p = DataPage::new(&st.db.legs(o.id)?);
        p.import_errors = errors;
        render(StatusCode::BAD_REQUEST, &p)
    };
    let file_err = |msg: &str| vec![RowError { row: 0, msg: msg.into() }];
    let Ok(mut mp) = mp else { return fail(file_err("upload failed")) };
    let (mut mode, mut file) = (ImportMode::Add, None);
    loop {
        match mp.next_field().await {
            Ok(Some(field)) => match field.name() {
                Some("mode") => {
                    if field.text().await.map(|t| t.trim() == "replace").unwrap_or(false) {
                        mode = ImportMode::Replace;
                    }
                }
                Some("file") => match field.bytes().await {
                    Ok(b) => file = Some(b),
                    Err(_) => return fail(file_err("upload failed (files must be under 2 MB)")),
                },
                _ => {}
            },
            Ok(None) => break,
            Err(_) => return fail(file_err("upload failed (files must be under 2 MB)")),
        }
    }
    let Some(bytes) = file.filter(|b| !b.is_empty()) else { return fail(file_err("choose a CSV file to import")) };
    let Ok(text) = std::str::from_utf8(&bytes) else { return fail(file_err("the file is not UTF-8 text (save it as CSV UTF-8)")) };
    match parse_csv(text) {
        Ok(legs) => match st.db.import(o.id, &legs, mode)? {
            Ok((a, s)) => Ok(see_other(&format!("/data?added={a}&skipped={s}"))),
            Err(cap) => fail(file_err(&format!("{cap}; nothing was imported"))),
        },
        Err(errors) => fail(errors),
    }
}

/// A friend asks for a 3D model and/or livery (the dashboard's plane card offers it when one is missing).
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct RequestForm {
    wants: String,
    aircraft: String,
    airline: String,
    note: String,
}

/// Single place that checks a request; returns (wants, aircraft, airline, note) cleaned.
pub fn clean_request(f: &RequestForm) -> Result<(String, String, String, String), String> {
    let wants = f.wants.trim();
    if !["model", "livery", "both"].contains(&wants) {
        return Err("wants must be model, livery or both".into());
    }
    let (aircraft, airline) = (f.aircraft.trim(), f.airline.trim());
    for (name, v) in [("aircraft", aircraft), ("airline", airline)] {
        if v.chars().count() > 80 {
            return Err(format!("{name} too long (max 80 characters)"));
        }
        if v.contains(['<', '>', '"']) || v.chars().any(char::is_control) {
            return Err(format!("{name} has characters that are not allowed"));
        }
    }
    if wants != "livery" && aircraft.is_empty() {
        return Err("aircraft is required for a model".into());
    }
    if wants != "model" && airline.is_empty() {
        return Err("airline is required for a livery".into());
    }
    // the note goes into a plain-text email and a TSV line: no control characters (tabs, newlines -> spaces)
    let note: String = f.note.trim().chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if note.chars().count() > 300 {
        return Err("note too long (max 300 characters)".into());
    }
    Ok((wants.into(), aircraft.into(), airline.into(), note))
}

pub async fn request(State(st): State<AppState>, o: Owner, F(f): F<RequestForm>) -> Res {
    let (wants, aircraft, airline, note) = match clean_request(&f) {
        Ok(v) => v,
        Err(msg) => return Ok((StatusCode::BAD_REQUEST, [(header::CACHE_CONTROL, "no-store")], msg).into_response()),
    };
    match st.db.add_request(o.id, &wants, &aircraft, &airline, &note)? {
        Ok(new) => Ok(([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], if new { r#"{"stored":true}"# } else { r#"{"stored":false}"# }).into_response()),
        Err(()) => Ok((StatusCode::BAD_REQUEST, [(header::CACHE_CONTROL, "no-store")], "too many requests stored already").into_response()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_suggestion_passes_validation() {
        let s = suggestions();
        assert!(!s.airlines.is_empty() && !s.aircraft.is_empty());
        for (airline, aircraft) in s.airlines.iter().map(|a| (a.as_str(), "")).chain(s.aircraft.iter().map(|t| ("Some Air", t.as_str()))) {
            let f = LegForm {
                date: "2025-01-10".into(), flight: "XX1".into(), airline: airline.into(), from: "JFK".into(),
                to: "HND".into(), aircraft: aircraft.into(), status: "flown".into(), ..Default::default()
            };
            assert!(f.to_leg(0).is_ok(), "{airline} / {aircraft}: {:?}", f.to_leg(0).err());
        }
    }
}
