import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function readBridgeSecret() {
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), "zalobot-bridge", ".env"), "utf8");
    const line = raw.split(/\r?\n/).find((l) => l.startsWith("BRIDGE_SECRET="));
    return line ? line.slice("BRIDGE_SECRET=".length).trim() : "";
  } catch {
    return "";
  }
}

function ok(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    details: data,
  };
}

async function callBridge(endpoint) {
  const secret = readBridgeSecret();
  const resp = await fetch(`http://127.0.0.1:18799${endpoint}`, {
    headers: { "x-bridge-secret": secret },
    signal: AbortSignal.timeout(15000),
  });
  return resp.json();
}

const plugin = {
  id: "iviet",
  name: "iViet Workspace",
  description: "Live query tools for iViet Workspace (iviet.eu) tasks, schedules, and attendance.",
  register(api) {
    api.registerTool({
      name: "iviet_my_brief",
      label: "iViet My Tasks & Attendance",
      description:
        "Tra cứu dữ liệu THẬT từ iviet.eu cho một nhân sự: công việc mở (đến hạn hôm nay, đang trễ hạn, sắp tới, chờ duyệt), lịch cá nhân hôm nay, và trạng thái chấm công hôm nay. BẮT BUỘC gọi tool này khi nhân sự hỏi 'công việc của tôi hôm nay', 'việc của tôi', 'deadline', 'việc trễ hạn', 'tôi chấm công chưa'.",
      parameters: {
        type: "object",
        properties: {
          zaloId: {
            type: "string",
            description: "Zalo user ID dạng số của người nhắn (ưu tiên truyền nếu biết)",
          },
          name: {
            type: "string",
            description: "Họ tên nhân sự trên iviet.eu (ví dụ: 'Trịnh Ngọc Nam')",
          },
        },
      },
      async execute(_callId, params) {
        const p = params || {};
        const qs = new URLSearchParams();
        if (p.zaloId) qs.set("zaloId", String(p.zaloId).trim());
        if (p.name) qs.set("name", String(p.name).trim());
        if (!qs.toString()) {
          return ok({ ok: false, error: "Cần truyền zaloId hoặc name của nhân sự." });
        }
        try {
          const data = await callBridge(`/iviet/person/brief?${qs.toString()}`);
          return ok(data);
        } catch (err) {
          return ok({ ok: false, error: err.message || String(err) });
        }
      },
    });

    api.registerTool({
      name: "iviet_attendance_today",
      label: "iViet Attendance Today",
      description:
        "Tra cứu tổng quan chấm công toàn công ty iViet hôm nay: số người đã chấm/chưa chấm, danh sách ai chưa chấm công, ai đi muộn, ai đang nghỉ phép hoặc công tác.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Ngày cần xem dạng YYYY-MM-DD (bỏ trống để xem hôm nay)",
          },
        },
      },
      async execute(_callId, params) {
        const p = params || {};
        const qs = p.date ? `?date=${encodeURIComponent(String(p.date).trim())}` : "";
        try {
          const d = await callBridge(`/iviet/attendance/today${qs}`);
          return ok({
            date: d.date,
            isHoliday: d.isHoliday,
            workHours: d.workHours,
            summary: d.summary,
            notCheckedIn: (d.records || []).filter((x) => !x.checkIn && !x.onLeave).map((x) => x.name),
            late: (d.records || []).filter((x) => x.late).map((x) => `${x.name} (${x.checkIn})`),
            onLeave: (d.records || []).filter((x) => x.onLeave).map((x) => `${x.name} (${x.status})`),
          });
        } catch (err) {
          return ok({ ok: false, error: err.message || String(err) });
        }
      },
    });
  },
};

export default plugin;
