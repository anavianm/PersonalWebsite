//! The stamp book of the logged-in user (page: /stampbook/, static files served by Apache). One JSON document
//! with a revision, and its pictures one by one. The page sends pictures first, then the book that names them.
use super::{AppError, AppState, MaybeOwner, Owner, Res, Seg};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use serde::Deserialize;

const MIMES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

fn json(status: StatusCode, body: String) -> Res {
    Ok((status, [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body).into_response())
}

/// `{"rev":0,"book":null}` when there is none yet.
pub async fn get(State(st): State<AppState>, o: Owner) -> Res {
    let (rev, book) = st.db.book(o.id)?.unwrap_or((0, "null".into()));
    json(StatusCode::OK, format!(r#"{{"rev":{rev},"book":{book}}}"#))
}

#[derive(Deserialize)]
pub struct Rev {
    #[serde(default)]
    rev: i64,
}

/// 409: the book was saved from somewhere else since `rev`.
pub async fn save(State(st): State<AppState>, o: Owner, Query(q): Query<Rev>, body: Bytes) -> Res {
    let text = std::str::from_utf8(&body).ok().filter(|t| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(t).is_ok());
    let Some(text) = text else { return json(StatusCode::BAD_REQUEST, "{}".into()) };
    match st.db.save_book(o.id, q.rev, text)? {
        Some(rev) => json(StatusCode::OK, format!(r#"{{"rev":{rev}}}"#)),
        None => json(StatusCode::CONFLICT, "{}".into()),
    }
}

/// 507: no room left for this user.
pub async fn add_img(State(st): State<AppState>, o: Owner, h: HeaderMap, body: Bytes) -> Res {
    let mime = h.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let Some(mime) = MIMES.iter().find(|m| **m == mime).filter(|_| !body.is_empty()) else {
        return json(StatusCode::BAD_REQUEST, "{}".into());
    };
    match st.db.add_book_img(o.id, mime, &body)? {
        Some(id) => json(StatusCode::OK, format!(r#"{{"id":"{id}"}}"#)),
        None => json(StatusCode::INSUFFICIENT_STORAGE, "{}".into()),
    }
}

pub async fn img(State(st): State<AppState>, o: Owner, Seg(id): Seg<String>) -> Res {
    picture(st.db.book_img(o.id, &id)?)
}

/// An SVG opened by itself must not run anything: sandboxed, nothing loaded.
fn picture(p: Option<(String, Vec<u8>)>) -> Res {
    let (mime, data) = p.ok_or(AppError::NotFound)?;
    let head = [
        (header::CONTENT_TYPE, mime),
        // the id is made from the content, so it never changes; private: only this browser keeps it
        (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into()),
        (header::VARY, "cookie".into()),
        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox".into()),
    ];
    Ok((head, data).into_response())
}

// ---- one book shown to everybody with its link (/stampbook/#b=TOKEN) ----

#[derive(Deserialize)]
struct ShareForm {
    token: Option<String>,
    name: String,
    book: serde_json::Map<String, serde_json::Value>,
}

/// Without a token a new link; with one, the newest copy of the book for that link.
pub async fn share(State(st): State<AppState>, o: Owner, body: Bytes) -> Res {
    let Some(f) = serde_json::from_slice::<ShareForm>(&body).ok().filter(|f| !f.name.is_empty()) else {
        return json(StatusCode::BAD_REQUEST, "{}".into());
    };
    let book = serde_json::Value::Object(f.book).to_string();
    match st.db.share_book(o.id, f.token.as_deref(), &f.name, &book)? {
        Some(tok) => json(StatusCode::OK, format!(r#"{{"url":"{}/stampbook/#b={tok}"}}"#, st.base_url)),
        None if f.token.is_some() => Err(AppError::NotFound),
        None => json(StatusCode::INSUFFICIENT_STORAGE, "{}".into()),
    }
}

#[derive(Deserialize)]
struct Token {
    token: String,
}

pub async fn unshare(State(st): State<AppState>, o: Owner, body: Bytes) -> Res {
    let Ok(f) = serde_json::from_slice::<Token>(&body) else { return json(StatusCode::BAD_REQUEST, "{}".into()) };
    st.db.unshare_book(o.id, &f.token)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn shared(State(st): State<AppState>, MaybeOwner(o): MaybeOwner, Seg(t): Seg<String>) -> Res {
    let b = st.db.shared_book(&t)?.ok_or(AppError::NotFound)?;
    let (by, name) = (serde_json::Value::from(b.by), serde_json::Value::from(b.name));
    let mine = o.is_some_and(|o| o.id == b.user_id);
    json(StatusCode::OK, format!(r#"{{"by":{by},"mine":{mine},"name":{name},"book":{}}}"#, b.json))
}

/// Only pictures the shared book itself names, none of the owner's others.
pub async fn shared_img(State(st): State<AppState>, Seg((t, id)): Seg<(String, String)>) -> Res {
    let b = st.db.shared_book(&t)?.filter(|b| id.len() == 32 && b.json.contains(&format!("\"img:{id}\""))).ok_or(AppError::NotFound)?;
    picture(st.db.book_img(b.user_id, &id)?)
}
