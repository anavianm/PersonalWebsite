use assert_cmd::Command;
use predicates::prelude::*;
use tomotravel::db::Db;

fn cmd(db: &std::path::Path) -> Command {
    let mut c = Command::cargo_bin("tomotravel").unwrap();
    c.arg("--db").arg(db);
    c
}

fn seed(db: &std::path::Path, name: &str) {
    let d = Db::open(db.to_str().unwrap()).unwrap();
    let t = d.create_invite("x", tomotravel::db::InviteKind::Invite).unwrap();
    d.redeem_invite(&t, name, "hash").unwrap();
}

fn stdout_of(c: &mut Command) -> String {
    String::from_utf8(c.assert().success().get_output().stdout.clone()).unwrap()
}

#[test]
fn invite_prints_single_link_line() {
    let dir = tempfile::tempdir().unwrap();
    let out = stdout_of(cmd(&dir.path().join("t.db")).args(["invite", "bob"]));
    let re = regex_lite(&out, "https://tomotravel.maxwellanavian.com/invite/");
    assert!(re, "{out:?}");
    assert!(out.ends_with('\n') && out.matches('\n').count() == 1);
    let tok = out.trim_end().rsplit('/').next().unwrap();
    assert_eq!(tok.len(), 43);
    assert!(tok.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
}

fn regex_lite(out: &str, prefix: &str) -> bool {
    out.starts_with(prefix)
}

#[test]
fn base_url_trailing_slash_stripped_and_global_after_subcommand() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    let out = stdout_of(Command::cargo_bin("tomotravel").unwrap().args(["invite", "bob", "--base-url", "http://x.test/", "--db"]).arg(&db));
    assert!(out.starts_with("http://x.test/invite/"), "{out:?}");
}

#[test]
fn reset_known_and_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let out = stdout_of(cmd(&db).args(["reset", "alice"]));
    assert!(out.starts_with("https://tomotravel.maxwellanavian.com/invite/") && out.matches('\n').count() == 1);
    cmd(&db).args(["reset", "nobody"]).assert().code(1).stdout("").stderr("no such user: nobody\n");
}

#[test]
fn list_disable_enable() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let out = stdout_of(cmd(&db).arg("list"));
    let f: Vec<&str> = out.trim_end().split('\t').collect();
    assert_eq!(f.len(), 4, "{out:?}");
    assert_eq!((f[0], f[1], f[3]), ("alice", "0", "active"));
    assert_eq!(f[2].len(), 10);
    assert_eq!(f[2].as_bytes()[4], b'-');
    cmd(&db).args(["disable", "alice"]).assert().success();
    assert!(stdout_of(cmd(&db).arg("list")).ends_with("\tdisabled\n"));
    cmd(&db).args(["enable", "alice"]).assert().success();
    assert!(stdout_of(cmd(&db).arg("list")).ends_with("\tactive\n"));
    for c in ["disable", "enable"] {
        cmd(&db).args([c, "nobody"]).assert().code(1).stderr("no such user: nobody\n");
    }
}

#[test]
fn delete_requires_yes() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    cmd(&db).args(["delete", "alice"]).assert().failure().stdout("");
    assert!(stdout_of(cmd(&db).arg("list")).starts_with("alice\t"));
    cmd(&db).args(["delete", "alice", "--yes"]).assert().success();
    assert_eq!(stdout_of(cmd(&db).arg("list")), "");
    cmd(&db).args(["delete", "alice", "--yes"]).assert().code(1).stderr(predicate::str::contains("no such user: alice"));
}

#[test]
fn backup_writes_a_consistent_copy() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let dest = dir.path().join("bk").join("copy.db");
    std::fs::create_dir(dest.parent().unwrap()).unwrap();
    cmd(&db).args(["backup", dest.to_str().unwrap()]).assert().success();
    assert!(!dest.with_extension("db.tmp").exists());
    let copy = Db::open(dest.to_str().unwrap()).unwrap();
    assert!(copy.user_by_name("alice").unwrap().is_some());
}

#[test]
fn backup_to_missing_dir_fails() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    cmd(&db).args(["backup", dir.path().join("nope/x.db").to_str().unwrap()]).assert().failure();
}

const GOOD_CSV: &str = "date,flight,airline,from,to,aircraft,status,trip\n\
2025-01-10,JL5,JAL,JFK,HND,B77W,flown,Tokyo\n\
2025-01-20,JL6,JAL,HND,JFK,B77W,flown,Tokyo\n";

fn write_csv(dir: &std::path::Path, text: &str) -> std::path::PathBuf {
    let p = dir.join("f.csv");
    std::fs::write(&p, text).unwrap();
    p
}

#[test]
fn preload_prints_count() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    let csv = write_csv(dir.path(), GOOD_CSV);
    let d = Db::open(db.to_str().unwrap()).unwrap();
    let tok = d.create_invite("carol", tomotravel::db::InviteKind::Invite).unwrap();
    cmd(&db).args(["preload", "carol", csv.to_str().unwrap()]).assert().success().stdout("preloaded 2 flights on invite carol\n");
    // preloading again replaces
    cmd(&db).args(["preload", "carol", csv.to_str().unwrap()]).assert().success();
    let uid = d.redeem_invite(&tok, "carol", "h").unwrap();
    assert_eq!(d.legs(uid).unwrap().len(), 2);
    cmd(&db).args(["preload", "nobody", csv.to_str().unwrap()]).assert().code(1).stdout("").stderr("no open invite with label: nobody\n");
    d.create_invite("dup", tomotravel::db::InviteKind::Invite).unwrap();
    d.create_invite("dup", tomotravel::db::InviteKind::Invite).unwrap();
    cmd(&db).args(["preload", "dup", csv.to_str().unwrap()]).assert().code(1).stderr("several open invites with label: dup\n");
}

#[test]
fn preload_bad_csv_exits_1_stores_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    let bad = write_csv(dir.path(), "date,flight,airline,from,to,aircraft,status,trip\n2025-01-10,JL5,JAL,JFK,HND,B77W,flown,\nnot-a-date,JL6,JAL,HND,JFK,B77W,flown,\n");
    let d = Db::open(db.to_str().unwrap()).unwrap();
    let tok = d.create_invite("carol", tomotravel::db::InviteKind::Invite).unwrap();
    cmd(&db).args(["preload", "carol", bad.to_str().unwrap()]).assert().code(1).stdout("").stderr(predicate::str::starts_with("row 2: "));
    let uid = d.redeem_invite(&tok, "carol", "h").unwrap();
    assert_eq!(d.legs(uid).unwrap().len(), 0);
}

#[test]
fn import_into_user() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let csv = write_csv(dir.path(), GOOD_CSV);
    cmd(&db).args(["import", "alice", csv.to_str().unwrap()]).assert().success().stdout("imported 2, skipped 0\n");
    assert!(stdout_of(cmd(&db).arg("list")).starts_with("alice\t2\t"));
    cmd(&db).args(["import", "alice", csv.to_str().unwrap()]).assert().success().stdout("imported 0, skipped 2\n");
    cmd(&db).args(["import", "alice", csv.to_str().unwrap(), "--replace"]).assert().success().stdout("imported 2, skipped 0\n");
    assert!(stdout_of(cmd(&db).arg("list")).starts_with("alice\t2\t"));
}

#[test]
fn import_unknown_user_exits_1() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    let csv = write_csv(dir.path(), GOOD_CSV);
    cmd(&db).args(["import", "nobody", csv.to_str().unwrap()]).assert().code(1).stdout("").stderr("no such user: nobody\n");
}

#[test]
fn import_bad_csv_exits_1_stores_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let bad = write_csv(dir.path(), "date,flight\n");
    cmd(&db).args(["import", "alice", bad.to_str().unwrap()]).assert().code(1).stderr(predicate::str::starts_with("file: "));
    assert!(stdout_of(cmd(&db).arg("list")).starts_with("alice\t0\t"));
}

#[test]
fn requests_list_after_and_done() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    {
        let d = tomotravel::db::Db::open(db.to_str().unwrap()).unwrap();
        let id = d.user_by_name("alice").unwrap().unwrap().id;
        d.add_request(id, "model", "Boeing 727", "Delta", "first flight").unwrap().unwrap();
        d.add_request(id, "livery", "Boeing 737-800", "Skymark", "").unwrap().unwrap();
    }
    let out = stdout_of(cmd(&db).arg("requests"));
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines.len(), 2, "{out}");
    let f: Vec<&str> = lines[0].split('\t').collect();
    assert_eq!((f[2], f[3], f[4], f[5], f[6]), ("alice", "model", "Delta", "Boeing 727", "first flight"));
    let first: i64 = f[0].parse().unwrap();
    assert_eq!(stdout_of(cmd(&db).args(["requests", "--after", &first.to_string()])).lines().count(), 1);
    cmd(&db).args(["requests", "--done", &first.to_string()]).assert().success();
    cmd(&db).args(["requests", "--done", &first.to_string()]).assert().failure();
    assert_eq!(stdout_of(cmd(&db).arg("requests")).lines().count(), 1);
}

#[test]
fn session_prints_a_working_login_for_as_many_days() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("t.db");
    seed(&db, "alice");
    let out = stdout_of(cmd(&db).args(["session", "alice", "--days", "3650"]));
    let d = Db::open(db.to_str().unwrap()).unwrap();
    let id = d.user_by_name("alice").unwrap().unwrap().id;
    assert_eq!(d.session_user(out.trim_end()).unwrap(), Some(id));
    // still good long after an ordinary login has ended
    let later = d.with_clock(|| time::OffsetDateTime::now_utc() + time::Duration::days(3000));
    assert_eq!(later.session_user(out.trim_end()).unwrap(), Some(id));
    cmd(&db).args(["session", "nobody", "--days", "1"]).assert().code(1).stdout("").stderr("no such user: nobody\n");
}
