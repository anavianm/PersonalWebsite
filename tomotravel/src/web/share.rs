//! Share link: create/regenerate (token shown once, it is stored hashed), turn off.
use super::{render, see_other, AppState, Owner, Res};
use askama::Template;
use axum::extract::State;
use axum::http::StatusCode;

#[derive(Template)]
#[template(path = "share.html")]
struct SharePage {
    nav: bool,
    url: Option<String>,
    active: bool,
}

pub async fn page(State(st): State<AppState>, o: Owner) -> Res {
    render(StatusCode::OK, &SharePage { nav: true, url: None, active: st.db.has_share(o.id)? })
}

pub async fn create(State(st): State<AppState>, o: Owner) -> Res {
    let tok = st.db.share_create(o.id)?;
    let url = format!("{}/s/{tok}/", st.base_url);
    render(StatusCode::OK, &SharePage { nav: true, url: Some(url), active: true })
}

pub async fn delete(State(st): State<AppState>, o: Owner) -> Res {
    st.db.share_delete(o.id)?;
    Ok(see_other("/share"))
}
