//! The shell (owner view with header bar, share view without) and data.json.
use super::{auth, see_other, AppError, AppState, MaybeOwner, Owner, Res, Seg};
use axum::extract::State;
use axum::http::header;
use axum::response::{Html, IntoResponse};

const MARKER: &str = "<!--TT_HEADER-->";

/// Inline styles: the shell does not load forms.css.
const HEADER: &str = concat!(
    r#"<nav id="tt-header" style="position:fixed;right:12px;bottom:12px;z-index:1000;display:flex;gap:10px;align-items:center;"#,
    r#"padding:6px 12px;border-radius:10px;background:rgba(255,255,255,.9);color:#1b1f24;border:1px solid #d5dbe2;"#,
    r#"box-shadow:0 6px 24px rgba(20,30,45,.14);font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">"#,
    r#"<a href="/data" style="color:#257de0;text-decoration:none;font-weight:600">My data</a>"#,
    r#"<a href="/share" style="color:#257de0;text-decoration:none;font-weight:600">Share</a>"#,
    r#"<form method="post" action="/logout" style="margin:0"><button type="submit" style="font:inherit;color:#5b6470;"#,
    r#"background:none;border:1px solid #d5dbe2;border-radius:8px;padding:2px 8px;cursor:pointer">Log out</button></form></nav>"#,
);

/// Owner view: marker -> header; no marker -> header right after `<body ...>`.
fn with_header(shell: &str) -> String {
    if shell.contains(MARKER) {
        return shell.replacen(MARKER, HEADER, 1);
    }
    let lower = shell.to_ascii_lowercase(); // same byte offsets
    match lower.find("<body").and_then(|b| lower[b..].find('>').map(|e| b + e + 1)) {
        Some(i) => format!("{}{HEADER}{}", &shell[..i], &shell[i..]),
        None => format!("{HEADER}{shell}"),
    }
}

fn read_shell(st: &AppState) -> Result<String, AppError> {
    // Read on every request: Max redeploys the shell without restarting the app.
    std::fs::read_to_string(&st.shell_path).map_err(|e| AppError::Internal(format!("shell {}: {e}", st.shell_path.display())))
}

fn html_no_store(body: String) -> axum::response::Response {
    ([(header::CACHE_CONTROL, "no-store")], Html(body)).into_response()
}

fn json_no_store(body: String) -> axum::response::Response {
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body).into_response()
}

pub async fn root(State(st): State<AppState>, MaybeOwner(o): MaybeOwner) -> Res {
    let Some(o) = o else { return auth::login_page(axum::http::StatusCode::OK, None, String::new()) };
    if st.db.legs(o.id)?.is_empty() {
        return Ok(see_other("/data"));
    }
    Ok(html_no_store(with_header(&read_shell(&st)?)))
}

pub async fn data_json(State(st): State<AppState>, o: Owner) -> Res {
    Ok(json_no_store(st.db.data_json(o.id)?))
}

fn share_owner(st: &AppState, t: &str) -> Result<i64, AppError> {
    st.db.share_user(t)?.ok_or(AppError::NotFound)
}

pub async fn share_shell(State(st): State<AppState>, Seg(t): Seg<String>) -> Res {
    share_owner(&st, &t)?;
    Ok(html_no_store(read_shell(&st)?.replace(MARKER, "")))
}

pub async fn share_data(State(st): State<AppState>, Seg(t): Seg<String>) -> Res {
    let uid = share_owner(&st, &t)?;
    Ok(json_no_store(st.db.data_json(uid)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn header_injection() {
        assert_eq!(with_header("<body>a<!--TT_HEADER-->b"), format!("<body>a{HEADER}b"));
        assert_eq!(with_header("<html><Body class=x>b"), format!("<html><Body class=x>{HEADER}b"));
        assert_eq!(with_header("b"), format!("{HEADER}b"));
    }
}
