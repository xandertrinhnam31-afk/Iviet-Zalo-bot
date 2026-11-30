#!/usr/bin/env bash
set -e
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

BRIDGE_ENV="$HOME/zalobot-bridge/.env"
EMP_JSON="/mnt/c/Users/admin/Desktop/IViet/Zalobot/zaloclaw/automation/config/employees.json"
AUTO_ENV="/mnt/c/Users/admin/Desktop/IViet/Zalobot/zaloclaw/automation/.env"

echo "=== Cấu hình tài khoản đăng nhập iviet.eu (Supabase) cho Zalobot Bridge ==="
echo "(Nên dùng tài khoản bot / read-only do công ty cấp; mật khẩu sẽ ẩn khi nhập)"
read -r -p "Email iviet.eu: " INPUT_EMAIL
read -r -s -p "Mật khẩu iviet.eu: " INPUT_PASS
echo ""

if [ -z "$INPUT_EMAIL" ] || [ -z "$INPUT_PASS" ]; then
  echo "Lỗi: Email và mật khẩu không được để trống."
  exit 1
fi

node - "$BRIDGE_ENV" "$INPUT_EMAIL" "$INPUT_PASS" <<'NODE'
const fs = require("fs");
const [envFile, email, pass] = process.argv.slice(2);
let lines = fs.readFileSync(envFile, "utf8").split(/\r?\n/).filter(Boolean);
const setKey = (k, v) => {
  const idx = lines.findIndex((l) => l.startsWith(k + "="));
  if (idx >= 0) lines[idx] = `${k}=${v}`;
  else lines.push(`${k}=${v}`);
};
setKey("IVIET_EMAIL", email);
setKey("IVIET_PASSWORD", pass);
fs.writeFileSync(envFile, lines.join("\n") + "\n", { mode: 0o600 });
NODE

systemctl --user restart zalobot-bridge.service
sleep 1

BRIDGE_SECRET="$(grep '^BRIDGE_SECRET=' "$BRIDGE_ENV" | cut -d= -f2)"

echo ""
echo "=== Kiểm tra kết nối trực tiếp Supabase iviet.eu ==="
ATT_JSON="$(curl -fsS -H "x-bridge-secret: $BRIDGE_SECRET" http://127.0.0.1:18799/iviet/attendance/today)"
node -e '
const d = JSON.parse(process.argv[1]);
console.log(`Kết nối OK! Ngày: ${d.date} | Ngày lễ: ${d.isHoliday} | Giờ chuẩn: ${d.workHours.start}-${d.workHours.end}`);
console.log("Tổng quan:", JSON.stringify(d.summary));
const missing = d.records.filter(r => !r.checkIn && !r.onLeave).map(r => r.name);
console.log(`Chưa chấm hiện tại (${missing.length}):`, missing.join(", ") || "Không có");
' "$ATT_JSON"

echo ""
echo "=== Tự động đồng bộ danh sách nhân sự (kèm SĐT) vào automation/config/employees.json ==="
EMP_RESP="$(curl -fsS -H "x-bridge-secret: $BRIDGE_SECRET" http://127.0.0.1:18799/iviet/employees)"
node - "$EMP_JSON" "$EMP_RESP" <<'NODE'
const fs = require("fs");
const [filePath, respStr] = process.argv.slice(2);
const live = JSON.parse(respStr).employees || [];
let existing = [];
try {
  existing = JSON.parse(fs.readFileSync(filePath, "utf8")).employees || [];
} catch {}

const norm = (s) => String(s || "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
const oldById = new Map(existing.filter((e) => e.ivietId != null).map((e) => [String(e.ivietId), e]));
const oldByName = new Map(existing.map((e) => [norm(e.name), e]));

const merged = live.map((p) => {
  const prev = oldById.get(String(p.id)) || oldByName.get(norm(p.name)) || {};
  const rawZalo = prev.zaloUserId && !String(prev.zaloUserId).startsWith("DEMO_") ? prev.zaloUserId : "";
  return {
    ivietId: p.id,
    name: p.name,
    email: p.email || "",
    phone: p.phone && p.phone !== "—" ? p.phone : (prev.phone || ""),
    dept: p.dept || "",
    role: p.role || "Nhân viên",
    zaloUserId: rawZalo,
    active: prev.active === false ? false : (p.active !== false)
  };
});

const out = {
  _note: "Đồng bộ tự động từ bảng profiles trên iviet.eu. Chỉ cần bổ sung zaloUserId (từ SĐT qua zaloclaw find-user) sau khi đăng nhập Zalo BOT.",
  syncedAt: new Date().toISOString(),
  employees: merged
};
fs.writeFileSync(filePath, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(`Đã đồng bộ ${merged.length} nhân sự vào ${filePath}`);
NODE

if [ -f "$AUTO_ENV" ]; then
  sed -i 's|^IVIET_ATTENDANCE_URL=.*|IVIET_ATTENDANCE_URL=http://host.docker.internal:18799/iviet/attendance/today|' "$AUTO_ENV"
  grep -q '^IVIET_TASKS_URL=' "$AUTO_ENV" || echo 'IVIET_TASKS_URL=http://host.docker.internal:18799/iviet/tasks/summary' >> "$AUTO_ENV"
  sed -i 's|^IVIET_TASKS_URL=.*|IVIET_TASKS_URL=http://host.docker.internal:18799/iviet/tasks/summary|' "$AUTO_ENV"
  echo "Đã chuyển automation/.env sang endpoint thật (/iviet/attendance/today & /iviet/tasks/summary)."
  echo "Lưu ý: nếu n8n Docker đang chạy, chạy lại 'docker compose up -d --force-recreate' trong thư mục automation để nhận .env mới."
fi
