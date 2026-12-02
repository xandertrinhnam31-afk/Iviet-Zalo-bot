import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.BRIDGE_PORT || 18799);
const SECRET = process.env.BRIDGE_SECRET || "";
const DEFAULT_DRY_RUN = String(process.env.DRY_RUN ?? "true").toLowerCase() !== "false";
const OPENCLAW_BIN = process.env.OPENCLAW_BIN || "openclaw";
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://YOUR_PROJECT.supabase.co").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const IVIET_EMAIL = (process.env.IVIET_EMAIL || "").trim();
const IVIET_PASSWORD = process.env.IVIET_PASSWORD || "";
const LOG_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), "sent.jsonl");

let cachedToken = null;
let cachedTokenExpMs = 0;

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

function appendLog(entry) {
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
}

function readRecentLogs(limit = 30) {
  if (!fs.existsSync(LOG_FILE)) return [];
  const lines = fs.readFileSync(LOG_FILE, "utf8").trim().split("\n").filter(Boolean);
  return lines.slice(-limit).map((l) => {
    try { return JSON.parse(l); } catch { return { raw: l }; }
  });
}

function todayIsoVn(offsetDays = 0) {
  const now = new Date();
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000 + offsetDays * 86400000);
  return vn.toISOString().slice(0, 10);
}

function toMin(t) {
  if (!t) return null;
  const parts = String(t).split(":");
  if (parts.length < 2) return null;
  return Number(parts[0]) * 60 + Number(parts[1]);
}

function checkAuth(req, res) {
  if (!SECRET) return true;
  const provided = req.headers["x-bridge-secret"];
  if (provided !== SECRET) {
    sendJson(res, 401, { ok: false, error: "Unauthorized: invalid x-bridge-secret" });
    return false;
  }
  return true;
}

async function getSupabaseToken(forceRefresh = false) {
  if (!IVIET_EMAIL || !IVIET_PASSWORD) {
    throw new Error("IVIET_EMAIL / IVIET_PASSWORD chưa được cấu hình trong ~/zalobot-bridge/.env");
  }
  if (!SUPABASE_ANON_KEY) {
    throw new Error("SUPABASE_ANON_KEY chưa được cấu hình");
  }
  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedTokenExpMs - 120_000) {
    return cachedToken;
  }
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email: IVIET_EMAIL, password: IVIET_PASSWORD }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    throw new Error(`Supabase auth failed (${resp.status}): ${data.error_description || data.msg || data.message || "unknown"}`);
  }
  cachedToken = data.access_token;
  const expiresInSec = Number(data.expires_in || 3600);
  cachedTokenExpMs = now + expiresInSec * 1000;
  return cachedToken;
}

async function sbSelect(tableQuery, retry = true) {
  const token = await getSupabaseToken(false);
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/${tableQuery}`, {
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Authorization": `Bearer ${token}`,
      "Accept": "application/json",
    },
  });
  if (resp.status === 401 && retry) {
    await getSupabaseToken(true);
    return sbSelect(tableQuery, false);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`Supabase GET ${tableQuery} failed (${resp.status}): ${txt.slice(0, 200)}`);
  }
  return resp.json();
}

async function fetchLiveAttendance(dateStr) {
  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? dateStr : todayIsoVn();
  const [profiles, attRows, absenceRows, settingsRows] = await Promise.all([
    sbSelect("profiles?select=id,name,email,phone,dept,team,role,remote,active&active=neq.false&order=id.asc"),
    sbSelect(`attendance?select=id,person,work_date,in_t,out_t,dist,remote,duty,note&work_date=eq.${targetDate}`),
    sbSelect(`absences?select=id,person,type,title,start_d,end_d,status&status=eq.approved&start_d=lte.${targetDate}&end_d=gte.${targetDate}`),
    sbSelect("settings?select=company,am_s,am_e,pm_s,pm_e,holidays&limit=1"),
  ]);

  const st = settingsRows[0] || {};
  const amStart = String(st.am_s || "08:30").slice(0, 5);
  const pmEnd = String(st.pm_e || "17:30").slice(0, 5);
  const holidays = String(st.holidays || "")
    .split(/[,\s;]+/)
    .map((x) => x.trim())
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
  const isHoliday = holidays.includes(targetDate);

  const attByPerson = new Map();
  for (const r of attRows) attByPerson.set(r.person, r);

  const absByPerson = new Map();
  for (const a of absenceRows) {
    if (["nghi", "congtac", "day"].includes(a.type)) {
      absByPerson.set(a.person, a);
    }
  }

  const amStartMin = toMin(amStart);
  const records = profiles.map((p) => {
    const a = attByPerson.get(p.id);
    const abs = absByPerson.get(p.id);
    const checkIn = a?.in_t ? String(a.in_t).slice(0, 5) : null;
    const checkOut = a?.out_t ? String(a.out_t).slice(0, 5) : null;
    const onLeave = Boolean(abs);
    const leaveType = abs?.type || null;
    const late = Boolean(checkIn && !a?.duty && amStartMin != null && toMin(checkIn) > amStartMin);

    let status = "Chưa chấm";
    if (checkIn) {
      status = a?.duty ? `Công tác (${a.duty})` : (a?.remote ? "Remote" : "Tại VP");
    } else if (onLeave) {
      status = leaveType === "nghi" ? "Nghỉ phép" : (leaveType === "congtac" ? "Công tác (Lịch)" : "Đi dạy (Lịch)");
    }

    return {
      id: p.id,
      name: p.name,
      email: p.email || "",
      phone: p.phone || "",
      dept: p.dept || "",
      role: p.role || "Nhân viên",
      remoteDefault: Boolean(p.remote),
      checkIn,
      checkOut,
      status,
      late,
      onLeave,
      leaveType,
      leaveTitle: abs?.title || "",
      note: a?.note || "",
    };
  });

  const checkedInCount = records.filter((r) => Boolean(r.checkIn)).length;
  const onLeaveCount = records.filter((r) => !r.checkIn && r.onLeave).length;
  const notCheckedInCount = records.filter((r) => !r.checkIn && !r.onLeave).length;
  const lateCount = records.filter((r) => r.late).length;

  return {
    source: "supabase-iviet.eu",
    company: st.company || "iViet",
    date: targetDate,
    isHoliday,
    workHours: { start: amStart, end: pmEnd },
    summary: {
      totalActive: records.length,
      checkedIn: checkedInCount,
      notCheckedIn: notCheckedInCount,
      onLeave: onLeaveCount,
      late: lateCount,
    },
    records,
  };
}

async function fetchLiveTasks(dateStr) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? dateStr : todayIsoVn();
  const soonDate = todayIsoVn(2);
  const [profiles, tasks, customers, settingsRows] = await Promise.all([
    sbSelect("profiles?select=id,name,email,phone,dept,role,active&active=neq.false&order=id.asc"),
    sbSelect("tasks?select=id,title,assignee,customer_id,status,prio,due,progress,note&status=in.(%22C%E1%BA%A7n%20l%C3%A0m%22,%22%C4%90ang%20l%C3%A0m%22,%22Ch%E1%BB%9D%20duy%E1%BB%87t%22)"),
    sbSelect("customers?select=id,name"),
    sbSelect("settings?select=holidays&limit=1"),
  ]);

  const holidays = String(settingsRows[0]?.holidays || "")
    .split(/[,\s;]+/)
    .map((x) => x.trim())
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
  const isHoliday = holidays.includes(today);

  const profById = new Map(profiles.map((p) => [p.id, p]));
  const custById = new Map(customers.map((c) => [c.id, c.name]));

  const findEmp = loadEmpMap();
  const byAssignee = new Map();
  for (const t of tasks) {
    const p = profById.get(t.assignee);
    if (!p) continue;
    const due = t.due ? String(t.due).slice(0, 10) : null;
    let bucket = null;
    if (t.status === "Chờ duyệt") bucket = "pendingReview";
    else if (due && due < today) bucket = "overdue";
    else if (due && due === today) bucket = "dueToday";
    else if (due && due <= soonDate) bucket = "dueSoon";
    else bucket = "openOther";

    if (!byAssignee.has(p.id)) {
      const emp = findEmp(p);
      byAssignee.set(p.id, {
        id: p.id,
        name: p.name,
        email: p.email || "",
        phone: p.phone || "",
        zaloUserId: emp?.zaloUserId || "",
        active: emp ? emp.active !== false : true,
        overdue: [],
        dueToday: [],
        dueSoon: [],
        openOther: [],
        pendingReview: [],
      });
    }
    byAssignee.get(p.id)[bucket].push({
      id: t.id,
      title: t.title,
      project: custById.get(t.customer_id) || "Nội bộ",
      status: t.status,
      prio: t.prio || "TB",
      due,
      progress: Number(t.progress || 0),
    });
  }

  return {
    source: "supabase-iviet.eu",
    date: today,
    isHoliday,
    assignees: Array.from(byAssignee.values()),
  };
}


const EMP_MAP_PATH = process.env.EMP_MAP_PATH || "/mnt/c/Users/admin/Desktop/IViet/Zalobot/zaloclaw/automation/config/employees.json";
const normTxt = (s) => String(s || "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

function loadEmpMap() {
  try {
    const list = JSON.parse(fs.readFileSync(EMP_MAP_PATH, "utf8")).employees || [];
    const byId = new Map(list.filter((e) => e.ivietId != null).map((e) => [String(e.ivietId), e]));
    const byEmail = new Map(list.filter((e) => e.email).map((e) => [normTxt(e.email), e]));
    const byName = new Map(list.map((e) => [normTxt(e.name), e]));
    return (p) => (p.id != null ? byId.get(String(p.id)) : null)
      || (p.email ? byEmail.get(normTxt(p.email)) : null)
      || byName.get(normTxt(p.name))
      || null;
  } catch {
    return () => null;
  }
}


async function fetchPersonBrief({ zaloId, name, dateStr }) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? dateStr : todayIsoVn();
  const [profiles, customers] = await Promise.all([
    sbSelect("profiles?select=id,name,email,phone,dept,role,active&active=neq.false&order=id.asc"),
    sbSelect("customers?select=id,name"),
  ]);

  let targetProfile = null;
  if (zaloId) {
    try {
      const emps = JSON.parse(fs.readFileSync(EMP_MAP_PATH, "utf8")).employees || [];
      const mapped = emps.find((e) => String(e.zaloUserId || "") === String(zaloId).trim());
      if (mapped) {
        targetProfile = profiles.find((p) => mapped.ivietId != null && String(p.id) === String(mapped.ivietId))
          || profiles.find((p) => normTxt(p.name) === normTxt(mapped.name));
      }
    } catch {}
  }
  if (!targetProfile && name) {
    const q = normTxt(name);
    targetProfile = profiles.find((p) => normTxt(p.name) === q)
      || profiles.find((p) => normTxt(p.name).includes(q) || q.includes(normTxt(p.name)));
  }

  if (!targetProfile) {
    return { ok: false, error: "Không tìm thấy hồ sơ nhân sự tương ứng trên iviet.eu", query: { zaloId, name } };
  }

  const pid = targetProfile.id;
  const custById = new Map(customers.map((c) => [c.id, c.name]));

  const [attRows, absRows, taskRows, peRows] = await Promise.all([
    sbSelect(`attendance?select=id,person,work_date,in_t,out_t,remote,duty,note&person=eq.${pid}&work_date=eq.${today}`),
    sbSelect(`absences?select=id,type,title,start_d,end_d,status&person=eq.${pid}&status=eq.approved&start_d=lte.${today}&end_d=gte.${today}`),
    sbSelect(`tasks?select=id,title,customer_id,status,prio,due,progress,note&assignee=eq.${pid}&status=in.(%22C%E1%BA%A7n%20l%C3%A0m%22,%22%C4%90ang%20l%C3%A0m%22,%22Ch%E1%BB%9D%20duy%E1%BB%87t%22)&order=due.asc`),
    sbSelect(`personal_events?select=id,title,ev_date,ev_time,note&person=eq.${pid}&ev_date=eq.${today}`).catch(() => []),
  ]);

  const att = attRows[0] || null;
  const mapTask = (t) => ({
    id: t.id,
    title: t.title,
    project: custById.get(t.customer_id) || "Nội bộ",
    status: t.status,
    prio: t.prio || "TB",
    due: t.due ? String(t.due).slice(0, 10) : null,
    progress: Number(t.progress || 0),
  });

  const allTasks = taskRows.map(mapTask);
  const pendingReview = allTasks.filter((t) => t.status === "Chờ duyệt");
  const activeOpen = allTasks.filter((t) => t.status !== "Chờ duyệt");
  const overdue = activeOpen.filter((t) => t.due && t.due < today);
  const dueToday = activeOpen.filter((t) => t.due === today);
  const upcoming = activeOpen.filter((t) => !t.due || t.due > today);

  return {
    ok: true,
    date: today,
    person: { id: targetProfile.id, name: targetProfile.name, dept: targetProfile.dept || "", role: targetProfile.role || "" },
    attendance: att
      ? { checkedIn: Boolean(att.in_t), checkIn: att.in_t ? String(att.in_t).slice(0, 5) : null, checkOut: att.out_t ? String(att.out_t).slice(0, 5) : null, duty: att.duty || null, remote: Boolean(att.remote) }
      : { checkedIn: false, checkIn: null, checkOut: null },
    absencesToday: absRows.map((a) => ({ type: a.type, title: a.title || "", start: a.start_d, end: a.end_d })),
    personalEventsToday: peRows.map((e) => ({ title: e.title, time: e.ev_time ? String(e.ev_time).slice(0, 5) : "", note: e.note || "" })),
    tasks: {
      totalOpen: allTasks.length,
      overdueCount: overdue.length,
      dueTodayCount: dueToday.length,
      upcomingCount: upcoming.length,
      pendingReviewCount: pendingReview.length,
      overdue: overdue.slice(0, 10),
      dueToday: dueToday.slice(0, 10),
      upcoming: upcoming.slice(0, 10),
      pendingReview: pendingReview.slice(0, 10),
    },
  };
}

function buildMockAttendance() {
  const today = todayIsoVn();
  return {
    source: "mock-iviet.eu",
    company: "iViet",
    date: today,
    isHoliday: false,
    workHours: { start: "08:30", end: "17:30" },
    summary: { totalActive: 12, checkedIn: 9, notCheckedIn: 2, onLeave: 1, late: 2 },
    records: [
      { id: 101, name: "Nguyễn Văn A", email: "", phone: "", checkIn: null, checkOut: null, status: "Chưa chấm", late: false, onLeave: false },
      { id: 102, name: "Trần Thị B", email: "", phone: "", checkIn: null, checkOut: null, status: "Chưa chấm", late: false, onLeave: false },
      { id: 103, name: "Lê Văn C", email: "", phone: "", checkIn: "08:27", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 104, name: "Phạm Thị D", email: "", phone: "", checkIn: "08:33", checkOut: null, status: "Tại VP", late: true, onLeave: false },
      { id: 105, name: "Hoàng Văn E", email: "", phone: "", checkIn: "08:19", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 106, name: "Vũ Văn F", email: "", phone: "", checkIn: "07:54", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 107, name: "Đỗ Văn G", email: "", phone: "", checkIn: "08:28", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 108, name: "Bùi Văn H", email: "", phone: "", checkIn: "08:36", checkOut: null, status: "Tại VP", late: true, onLeave: false },
      { id: 109, name: "Đặng Văn I", email: "", phone: "", checkIn: "08:30", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 110, name: "Ngô Thị K", email: "", phone: "", checkIn: "08:28", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 111, name: "Dương Thị L", email: "", phone: "", checkIn: "08:14", checkOut: null, status: "Tại VP", late: false, onLeave: false },
      { id: 112, name: "Nhân sự Nghỉ phép (Mẫu)", email: "", phone: "", checkIn: null, checkOut: null, status: "Nghỉ phép", late: false, onLeave: true, leaveType: "nghi" },
    ],
  };
}

function buildMockTasks() {
  const today = todayIsoVn();
  return {
    source: "mock-iviet.eu",
    date: today,
    isHoliday: false,
    assignees: [
      {
        id: 101,
        name: "Nguyễn Văn A",
        email: "",
        phone: "",
        overdue: [
          { id: 501, title: "Nhắc & đối soát chi phí Lucky Auto", project: "Lucky Auto", status: "Cần làm", prio: "TB", due: todayIsoVn(-2), progress: 0 },
        ],
        dueToday: [
          { id: 502, title: "Hoàn thiện hồ sơ giấy tờ đợt 2", project: "37 DN TVV", status: "Đang làm", prio: "Cao", due: today, progress: 70 },
        ],
        dueSoon: [],
        pendingReview: [],
      },
    ],
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "zalobot-bridge",
        dryRun: DEFAULT_DRY_RUN,
        ivietConfigured: Boolean(IVIET_EMAIL && IVIET_PASSWORD && SUPABASE_ANON_KEY),
        port: PORT,
        recentLogs: readRecentLogs(5).length,
      });
    }

    if (req.method === "GET" && url.pathname === "/mock/iviet/attendance/today") {
      return sendJson(res, 200, buildMockAttendance());
    }

    if (req.method === "GET" && url.pathname === "/mock/iviet/tasks/summary") {
      return sendJson(res, 200, buildMockTasks());
    }

    if (req.method === "GET" && url.pathname === "/iviet/attendance/today") {
      if (!checkAuth(req, res)) return;
      if (url.searchParams.get("mock") === "1") return sendJson(res, 200, buildMockAttendance());
      const data = await fetchLiveAttendance(url.searchParams.get("date") || "");
      return sendJson(res, 200, data);
    }

    if (req.method === "GET" && url.pathname === "/iviet/tasks/summary") {
      if (!checkAuth(req, res)) return;
      if (url.searchParams.get("mock") === "1") return sendJson(res, 200, buildMockTasks());
      const data = await fetchLiveTasks(url.searchParams.get("date") || "");
      return sendJson(res, 200, data);
    }

    
    if (req.method === "GET" && url.pathname === "/iviet/person/brief") {
      if (!checkAuth(req, res)) return;
      const data = await fetchPersonBrief({
        zaloId: url.searchParams.get("zaloId") || "",
        name: url.searchParams.get("name") || "",
        dateStr: url.searchParams.get("date") || "",
      });
      return sendJson(res, data.ok ? 200 : 404, data);
    }

    if (req.method === "GET" && url.pathname === "/iviet/employees") {
      if (!checkAuth(req, res)) return;
      const profiles = await sbSelect("profiles?select=id,name,email,phone,dept,team,role,remote,active&active=neq.false&order=id.asc");
      return sendJson(res, 200, { ok: true, count: profiles.length, employees: profiles });
    }

    if (req.method === "GET" && url.pathname === "/logs") {
      if (!checkAuth(req, res)) return;
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 30)));
      return sendJson(res, 200, { ok: true, logs: readRecentLogs(limit) });
    }

    if (req.method === "POST" && url.pathname === "/send") {
      if (!checkAuth(req, res)) return;
      const raw = await readBody(req);
      let payload;
      try {
        payload = JSON.parse(raw || "{}");
      } catch {
        return sendJson(res, 400, { ok: false, error: "Invalid JSON body" });
      }

      const target = String(payload.target || payload.threadId || "").trim();
      const message = String(payload.message || "").trim();
      const kind = payload.isGroup ? "group" : "dm";
      const dryRun = typeof payload.dryRun === "boolean" ? payload.dryRun : DEFAULT_DRY_RUN;

      if (!target || !message) {
        return sendJson(res, 400, { ok: false, error: "target (or threadId) and message are required" });
      }

      const entry = {
        timestamp: new Date().toISOString(),
        kind,
        target,
        employeeName: payload.employeeName || null,
        message,
        dryRun,
      };

      if (dryRun) {
        entry.status = "dry_run_logged";
        appendLog(entry);
        console.log(`[DRY-RUN] ${kind.toUpperCase()} -> ${target}: ${message.replace(/\n/g, " | ")}`);
        return sendJson(res, 200, { ok: true, dryRun: true, entry });
      }

      try {
        const args = ["message", "send", "--channel", "zaloclaw", "--target", target, "--message", message, "--json"];
        const { stdout, stderr } = await execFileAsync(OPENCLAW_BIN, args, {
          timeout: 30000,
          env: process.env,
        });
        entry.status = "sent";
        entry.stdout = stdout.trim();
        if (stderr.trim()) entry.stderr = stderr.trim();
        appendLog(entry);
        return sendJson(res, 200, { ok: true, dryRun: false, entry });
      } catch (err) {
        entry.status = "error";
        entry.error = err.stderr || err.message || String(err);
        appendLog(entry);
        return sendJson(res, 502, { ok: false, dryRun: false, error: entry.error });
      }
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`zalobot-bridge listening on http://0.0.0.0:${PORT} (DRY_RUN=${DEFAULT_DRY_RUN}, IVIET_CONFIGURED=${Boolean(IVIET_EMAIL && IVIET_PASSWORD)})`);
});
