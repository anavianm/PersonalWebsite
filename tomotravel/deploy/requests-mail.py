#!/usr/bin/env python3
"""Daily on the home box (crontab, see deploy/README.md): email Max the model / livery requests friends sent since the
last run. Stdlib only. Reaches Lightsail through the PC (which holds the key); if the PC is off it does nothing and
tries again next run (it never wakes the PC). Nothing new -> no email.

Config: ~/.config/tomotravel-mail (mode 600, never in git), lines KEY=VALUE:
  SMTP_USER=you@gmail.com
  SMTP_PASS=<Gmail app password>
  MAIL_TO=you@gmail.com            (optional; default SMTP_USER)
  SMTP_HOST=smtp.gmail.com         (optional) SMTP_PORT=465 (optional, SSL)
State: ~/.local/state/tomotravel/requests.last (highest request id already emailed).
  requests-mail.py           check and email
  requests-mail.py --dry-run print the email instead of sending (state unchanged)
"""
import os, pathlib, smtplib, ssl, stat, subprocess, sys, time
from email.message import EmailMessage

CONF = pathlib.Path.home() / ".config" / "tomotravel-mail"
STATE = pathlib.Path.home() / ".local" / "state" / "tomotravel" / "requests.last"


def say(msg):
    print(time.strftime("%F %T"), msg, flush=True)


def config():
    if not CONF.exists():
        sys.exit(f"FAIL: no {CONF} (see the top of this script)")
    if CONF.stat().st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        sys.exit(f"FAIL: {CONF} must be mode 600 (chmod 600 {CONF})")
    c = {}
    for line in CONF.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            c[k.strip()] = v.strip()
    for k in ("SMTP_USER", "SMTP_PASS"):
        if not c.get(k):
            sys.exit(f"FAIL: {k} missing in {CONF}")
    return c


def fetch(after):
    # PowerShell hop on the PC: no double quotes and no $ inside the Lightsail command (after is an int)
    r = subprocess.run(["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", "pc",
                        f'ssh lightsail "sudo -u tomotravel /opt/tomotravel/tomotravel requests --after {int(after)}"'],
                       capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(f"requests command failed ({r.returncode}): {r.stderr.strip()[:300]}")
    rows = []
    for line in r.stdout.replace("\r", "").splitlines():
        f = line.split("\t")
        if len(f) == 7 and f[0].isdigit():
            rows.append(f)
    return rows


def body(rows):
    what = {"model": "3D model", "livery": "livery", "both": "3D model + livery"}
    out = [f"{len(rows)} new request{'s' if len(rows) != 1 else ''} on tomotravel:", ""]
    for i, date, user, wants, airline, aircraft, note in rows:
        out.append(f"#{i}  {date}  {user} wants {what.get(wants, wants)}: {' / '.join(x for x in (airline, aircraft) if x)}")
        if note:
            out.append(f"      note: {note}")
    out += ["", "Mark one handled (removes it):",
            "  ssh pc 'ssh lightsail \"sudo -u tomotravel /opt/tomotravel/tomotravel requests --done ID\"'"]
    return "\n".join(out) + "\n"


def main():
    dry = "--dry-run" in sys.argv[1:]
    c = None if dry else config()
    if subprocess.run(["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", "pc", "exit 0"],
                      capture_output=True, timeout=60).returncode != 0:
        say("PC is off or unreachable; not waking it. Will check again next run.")
        return 0
    after = int(STATE.read_text().strip() or 0) if STATE.exists() else 0
    rows = fetch(after)
    if not rows:
        say(f"no new requests (after #{after})")
        return 0
    msg = EmailMessage()
    msg["Subject"] = f"tomotravel: {len(rows)} new model/livery request{'s' if len(rows) != 1 else ''}"
    msg.set_content(body(rows))
    if dry:
        print(msg)
        return 0
    msg["From"] = c["SMTP_USER"]
    msg["To"] = c.get("MAIL_TO") or c["SMTP_USER"]
    with smtplib.SMTP_SSL(c.get("SMTP_HOST", "smtp.gmail.com"), int(c.get("SMTP_PORT", "465")),
                          context=ssl.create_default_context(), timeout=60) as s:
        s.login(c["SMTP_USER"], c["SMTP_PASS"])
        s.send_message(msg)
    # only after a successful send: a failed run emails the same requests next time
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(str(max(int(r[0]) for r in rows)) + "\n")
    say(f"emailed {len(rows)} request(s), up to #{STATE.read_text().strip()}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # cron log gets one line, not a traceback
        say(f"FAIL: {type(e).__name__}: {e}")
        sys.exit(1)
