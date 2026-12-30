//! Admin CLI. Link-printing commands emit exactly one line (the secret link) on stdout.
use crate::db::{Db, ImportMode, InviteKind, PreloadError, MAX_LEGS};
use crate::model::Leg;
use clap::{Parser, Subcommand};
use time::{format_description::well_known::Iso8601, OffsetDateTime};

#[derive(Parser)]
#[command(name = "tomotravel", about = "tomotravel admin")]
pub struct Cli {
    #[arg(long, global = true, default_value = "/var/lib/tomotravel/tomotravel.db")]
    pub db: String,
    #[arg(long, global = true, default_value = "https://tomotravel.maxwellanavian.com")]
    pub base_url: String,
    #[command(subcommand)]
    pub cmd: Cmd,
}

#[derive(Subcommand)]
pub enum Cmd {
    /// Create an invite link for a new friend
    Invite { label: String },
    /// Attach a CSV of flights to an unused invite (by label); they land when the friend signs up. Replaces any earlier preload.
    Preload { label: String, file: std::path::PathBuf },
    /// Import a CSV of flights into an existing user (skips duplicates unless --replace)
    Import {
        username: String,
        file: std::path::PathBuf,
        #[arg(long)]
        replace: bool,
    },
    /// Create a password-reset link
    Reset { username: String },
    /// Print a login (session token) of a user that lasts --days, for another program on this server
    Session {
        username: String,
        #[arg(long)]
        days: u16,
    },
    /// List users
    List,
    Disable { username: String },
    Enable { username: String },
    /// Delete a user and their data
    Delete {
        username: String,
        #[arg(long)]
        yes: bool,
    },
    /// List friends' model / livery requests as TSV: id, date, user, wants, airline, aircraft, note.
    /// --after ID: only newer ones. --done ID: delete one (handled or declined) instead of listing.
    Requests {
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long)]
        done: Option<i64>,
    },
    /// Write a consistent online copy of the database to DEST (SQLite backup API; safe while serving)
    Backup { dest: std::path::PathBuf },
    /// Run the web app (blocks)
    Serve {
        #[arg(long, default_value = "127.0.0.1:8730")]
        listen: String,
        #[arg(long, default_value = "/opt/tomotravel/shell.html")]
        shell: std::path::PathBuf,
    },
}

fn no_user(name: &str) -> String {
    format!("no such user: {name}")
}

/// Runs a command; Ok(stdout text) or Err(stderr message).
pub fn run(cli: Cli) -> Result<String, String> {
    if let Cmd::Delete { yes: false, .. } = cli.cmd {
        return Err("refusing to delete without --yes".into());
    }
    if let Cmd::Serve { .. } = cli.cmd {
        return Err("serve is run by main, not run()".into());
    }
    if let Cmd::Backup { dest } = &cli.cmd {
        return backup(&cli.db, dest).map(|_| String::new());
    }
    let db = Db::open(&cli.db).map_err(|e| format!("cannot open db {}: {e}", cli.db))?;
    let e = |e: rusqlite::Error| e.to_string();
    let base = cli.base_url.trim_end_matches('/');
    match cli.cmd {
        Cmd::Invite { label } => {
            let t = db.create_invite(&label, InviteKind::Invite).map_err(e)?;
            Ok(format!("{base}/invite/{t}\n"))
        }
        Cmd::Preload { label, file } => {
            let legs = read_csv(&file)?;
            match db.preload_invite(&label, &legs).map_err(e)? {
                Ok(n) => Ok(format!("preloaded {n} flights on invite {label}\n")),
                Err(PreloadError::NoOpenInvite) => Err(format!("no open invite with label: {label}")),
                Err(PreloadError::Ambiguous) => Err(format!("several open invites with label: {label}")),
                Err(PreloadError::TooManyLegs) => Err(format!("too many flights: the limit is {MAX_LEGS} per account")),
            }
        }
        Cmd::Import { username, file, replace } => {
            let u = db.user_by_name(&username).map_err(e)?.ok_or_else(|| no_user(&username))?;
            let legs = read_csv(&file)?;
            let mode = if replace { ImportMode::Replace } else { ImportMode::Add };
            let (added, skipped) = db.import(u.id, &legs, mode).map_err(e)?.map_err(|c| c.to_string())?;
            Ok(format!("imported {added}, skipped {skipped}\n"))
        }
        Cmd::Reset { username } => {
            let u = db.user_by_name(&username).map_err(e)?.ok_or_else(|| no_user(&username))?;
            let t = db.create_invite(&username, InviteKind::Reset { user_id: u.id }).map_err(e)?;
            Ok(format!("{base}/invite/{t}\n"))
        }
        Cmd::Session { username, days } => {
            let u = db.user_by_name(&username).map_err(e)?.ok_or_else(|| no_user(&username))?;
            Ok(format!("{}\n", db.create_session_for(u.id, i64::from(days) * 86400).map_err(e)?))
        }
        Cmd::List => {
            let mut out = String::new();
            for u in db.list_users().map_err(e)? {
                let d = OffsetDateTime::from_unix_timestamp(u.created).map_err(|x| x.to_string())?;
                let date = d.format(&Iso8601::DATE).map_err(|x| x.to_string())?;
                let st = if u.disabled { "disabled" } else { "active" };
                out.push_str(&format!("{}\t{}\t{}\t{}\n", u.username, u.legs, date, st));
            }
            Ok(out)
        }
        Cmd::Requests { done: Some(id), .. } => {
            if db.delete_request(id).map_err(e)? { Ok(String::new()) } else { Err(format!("no request with id {id}")) }
        }
        Cmd::Requests { after, done: None } => {
            let mut out = String::new();
            for r in db.requests(after).map_err(e)? {
                let d = OffsetDateTime::from_unix_timestamp(r.created).map_err(|x| x.to_string())?;
                let date = d.format(&Iso8601::DATE).map_err(|x| x.to_string())?;
                out.push_str(&format!("{}\t{}\t{}\t{}\t{}\t{}\t{}\n", r.id, date, r.username, r.wants, r.airline, r.aircraft, r.note));
            }
            Ok(out)
        }
        Cmd::Disable { username } => toggle(&db, &username, true),
        Cmd::Enable { username } => toggle(&db, &username, false),
        Cmd::Delete { username, .. } => {
            if db.delete_user(&username).map_err(e)? { Ok(String::new()) } else { Err(no_user(&username)) }
        }
        Cmd::Backup { .. } | Cmd::Serve { .. } => unreachable!("handled above"),
    }
}

/// Reads and validates a flights CSV; on errors returns one `row N: msg` line each (`file: msg` for file-level).
fn read_csv(path: &std::path::Path) -> Result<Vec<Leg>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    crate::csvio::parse_csv(&text).map_err(|errs| {
        errs.iter()
            .map(|r| if r.row == 0 { format!("file: {}", r.msg) } else { format!("row {}: {}", r.row, r.msg) })
            .collect::<Vec<_>>()
            .join("\n")
    })
}

fn toggle(db: &Db, name: &str, disabled: bool) -> Result<String, String> {
    if db.set_disabled(name, disabled).map_err(|e| e.to_string())? { Ok(String::new()) } else { Err(no_user(name)) }
}

/// Online backup to `dest` via a temp file in the same directory, renamed into place when complete.
fn backup(src: &str, dest: &std::path::Path) -> Result<(), String> {
    use rusqlite::{backup::Backup, Connection, OpenFlags};
    let mut tmp = dest.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    let res = (|| -> Result<(), String> {
        let from = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| format!("cannot open db {src}: {e}"))?;
        from.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())?;
        let mut to = Connection::open(&tmp).map_err(|e| format!("cannot create {}: {e}", tmp.display()))?;
        let b = Backup::new(&from, &mut to).map_err(|e| e.to_string())?;
        b.run_to_completion(256, std::time::Duration::from_millis(5), None).map_err(|e| e.to_string())?;
        drop(b);
        to.close().map_err(|(_, e)| e.to_string())?;
        std::fs::rename(&tmp, dest).map_err(|e| format!("cannot write {}: {e}", dest.display()))
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}
