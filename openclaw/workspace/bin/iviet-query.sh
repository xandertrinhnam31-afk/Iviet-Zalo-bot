#!/usr/bin/env bash
set -e
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

CMD="${1:-}"
ARG="${2:-}"
SECRET="$(grep '^BRIDGE_SECRET=' "$HOME/zalobot-bridge/.env" | cut -d= -f2)"

node - "$CMD" "$ARG" "$SECRET" <<'NODE'
const [cmd, arg, secret] = process.argv.slice(2);
const base = "http://127.0.0.1:18799";
const headers = { "x-bridge-secret": secret };

async function run() {
  if (cmd === "me" || cmd === "person") {
    if (!arg) {
      console.error("Usage: iviet-query.sh me <zaloUserId_or_fullName>");
      process.exit(1);
    }
    const qs = /^\d{6,}$/.test(arg.trim())
      ? `zaloId=${encodeURIComponent(arg.trim())}`
      : `name=${encodeURIComponent(arg.trim())}`;
    const r = await fetch(`${base}/iviet/person/brief?${qs}`, { headers });
    console.log(await r.text());
  } else if (cmd === "attendance-today") {
    const r = await fetch(`${base}/iviet/attendance/today`, { headers });
    const d = await r.json();
    const out = {
      date: d.date,
      isHoliday: d.isHoliday,
      workHours: d.workHours,
      summary: d.summary,
      notCheckedIn: (d.records || []).filter((x) => !x.checkIn && !x.onLeave).map((x) => x.name),
      late: (d.records || []).filter((x) => x.late).map((x) => `${x.name} (${x.checkIn})`),
      onLeave: (d.records || []).filter((x) => x.onLeave).map((x) => `${x.name} (${x.status})`),
    };
    console.log(JSON.stringify(out, null, 2));
  } else if (cmd === "tasks-all") {
    const r = await fetch(`${base}/iviet/tasks/summary`, { headers });
    console.log(await r.text());
  } else {
    console.error("Commands: me <zaloId|name> | attendance-today | tasks-all");
    process.exit(1);
  }
}
run().catch((e) => { console.error(e.message); process.exit(1); });
NODE
