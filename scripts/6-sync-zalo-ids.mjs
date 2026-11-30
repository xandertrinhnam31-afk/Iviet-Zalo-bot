import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const require = createRequire(path.join(os.homedir(), "zaloclaw", "package.json"));
const { Zalo } = require("zca-js");

const CREDS_PATH = path.join(os.homedir(), ".openclaw", "zaloclaw-credentials.json");
const EMP_PATH = "/mnt/c/Users/admin/Desktop/IViet/Zalobot/zaloclaw/automation/config/employees.json";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8"));
const zalo = new Zalo({ logging: false });
const api = await zalo.login({
  imei: creds.imei,
  cookie: creds.cookie,
  userAgent: creds.userAgent,
  language: creds.language,
});

const empData = JSON.parse(fs.readFileSync(EMP_PATH, "utf8"));
const emps = empData.employees || [];
let newlyFound = 0;
const stillMissing = [];

for (const e of emps) {
  if (e.zaloUserId) continue;
  const digits = String(e.phone || "").replace(/\D/g, "");
  if (!digits || digits.length < 9) {
    stillMissing.push({ name: e.name, phone: e.phone || "", reason: "no_phone" });
    continue;
  }
  const phone = digits.startsWith("84") ? "0" + digits.slice(2) : digits;
  try {
    const u = await api.findUser(phone);
    if (u && u.uid) {
      e.zaloUserId = String(u.uid);
      e.zaloName = u.display_name || u.zalo_name || "";
      newlyFound++;
      console.log(`FOUND: ${e.name} (${phone}) -> ${e.zaloUserId} [${e.zaloName}]`);
    } else {
      stillMissing.push({ name: e.name, phone, reason: "not_found" });
      console.log(`MISS:  ${e.name} (${phone})`);
    }
  } catch (err) {
    stillMissing.push({ name: e.name, phone, reason: err.message || String(err) });
    console.log(`ERR:   ${e.name} (${phone}): ${err.message || err}`);
  }
  await sleep(1200);
}

empData.zaloSyncedAt = new Date().toISOString();
fs.writeFileSync(EMP_PATH, JSON.stringify(empData, null, 2) + "\n", "utf8");
const totalMapped = emps.filter((e) => Boolean(e.zaloUserId)).length;
console.log(`\n=== SUMMARY: ${totalMapped}/${emps.length} mapped (+${newlyFound} via findUser) ===`);
if (stillMissing.length) console.log("Still missing:", JSON.stringify(stillMissing));
