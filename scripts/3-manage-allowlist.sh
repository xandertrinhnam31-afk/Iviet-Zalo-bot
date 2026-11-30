#!/usr/bin/env bash
set -e
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

CMD="${1:-show}"
ARG1="${2:-}"
ARG2="${3:-true}"

node - "$CMD" "$ARG1" "$ARG2" <<'NODE'
const fs = require("fs");
const path = process.env.HOME + "/.openclaw/openclaw.json";
const [cmd, arg1, arg2] = process.argv.slice(2);

const cfg = JSON.parse(fs.readFileSync(path, "utf8"));
cfg.channels = cfg.channels || {};
cfg.channels.zaloclaw = cfg.channels.zaloclaw || {
  enabled: true,
  dmPolicy: "allowlist",
  allowFrom: [],
  groupPolicy: "allowlist",
  groups: { "*": { requireMention: true } },
};
const z = cfg.channels.zaloclaw;
z.allowFrom = Array.isArray(z.allowFrom) ? z.allowFrom : [];
z.groups = z.groups && typeof z.groups === "object" ? z.groups : { "*": { requireMention: true } };

const save = () => {
  fs.writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n");
  console.log("Đã cập nhật ~/.openclaw/openclaw.json (OpenClaw tự hot-reload).");
};

if (cmd === "show") {
  console.log(JSON.stringify(z, null, 2));
} else if (cmd === "add-user") {
  if (!arg1) {
    console.error("Cách dùng: ./3-manage-allowlist.sh add-user <ZALO_USER_ID>");
    process.exit(1);
  }
  const id = String(arg1).trim();
  if (!z.allowFrom.map(String).includes(id)) z.allowFrom.push(id);
  z.dmPolicy = "allowlist";
  save();
  console.log("allowFrom hiện tại:", z.allowFrom);
} else if (cmd === "add-group") {
  if (!arg1) {
    console.error("Cách dùng: ./3-manage-allowlist.sh add-group <ZALO_GROUP_ID> [true|false]");
    process.exit(1);
  }
  const gid = String(arg1).trim();
  const reqMention = String(arg2).toLowerCase() !== "false";
  z.groupPolicy = "allowlist";
  z.groups[gid] = { allow: true, enabled: true, requireMention: reqMention };
  save();
  console.log("Đã thêm nhóm:", gid, z.groups[gid]);
} else if (cmd === "open-dm") {
  z.dmPolicy = "open";
  z.allowFrom = ["*"];
  save();
  console.log("Đã mở DM cho toàn bộ nhân viên (dmPolicy=open).");
} else {
  console.log("Các lệnh hỗ trợ:");
  console.log("  ./3-manage-allowlist.sh show");
  console.log("  ./3-manage-allowlist.sh add-user <ZALO_USER_ID>");
  console.log("  ./3-manage-allowlist.sh add-group <ZALO_GROUP_ID> [requireMention: true|false]");
  console.log("  ./3-manage-allowlist.sh open-dm");
  process.exit(1);
}
NODE
