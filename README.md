# iViet Zalo Bot — Trợ lý AI & Tự động nhắc Chấm công / Công việc trên Zalo

Hệ thống chatbot nội bộ công ty **iViet** chạy trên **tài khoản Zalo cá nhân** (không cần Zalo OA/ZNS), tích hợp trực tiếp dữ liệu thời gian thực từ **iViet Workspace (`iviet.eu` / Supabase)**, **OpenClaw + ZaloClaw**, **Gemini AI**, và **n8n (Docker)**.

---

## Kiến trúc tổng quan

```
[iViet Workspace (Supabase)]
        │  profiles, attendance, absences, settings, tasks, customers
        ▼
[bridge/server.mjs (Node 24 systemd :18799)] ◄─── x-bridge-secret
   ├──► [n8n Docker (:5679)]
   │       ├── Check-in DM:  08:00 & 08:35 (T2–T6)
   │       ├── Check-out DM: 17:30 & 17:45 (T2–T6)
   │       └── Task DM (Đợt 2): 08:45 (T2–T6)
   └──► [OpenClaw Gateway (:18789) + Gemini 3.5 Flash Lite]
           ├── Plugin `zaloclaw` (Zalo cá nhân qua zca-js)
           └── Plugin `iviet` (`iviet_my_brief`, `iviet_attendance_today`)
```

## Tính năng chính

1. **Tự động nhắc chấm công qua DM riêng (T2–T6, `Asia/Ho_Chi_Minh`)**:
   - **08:00**: Nhắc riêng nhân sự Check-in trước `08:30` *(tự bỏ qua ngày lễ trong `settings.holidays`, người đã chấm sớm, và người đang nghỉ phép/công tác/đi dạy đã duyệt trong `absences`)*.
   - **08:35**: Soát lại dữ liệu thật → chỉ DM nhắc lần 2 cho người vẫn chưa Check-in.
   - **17:30**: Nhắc riêng người đã Check-in sáng nhớ Check-out sau `17:30`.
   - **17:45**: Soát lại → chỉ DM nhắc lần 2 cho người đã Check-in sáng nhưng vẫn chưa Check-out.
   - Gửi lần lượt từng người (giãn cách 3 giây) để an toàn rate limit Zalo; hỗ trợ loại trừ nhân sự bằng `"active": false` trong `employees.json`.
2. **Trợ lý AI Zalo của iViet (Gemini 3.5 Flash Lite)**:
   - Trả lời tự động quy định giờ làm việc, chấm công GPS 100m, chấm công tác ngoài VP (`openclaw/workspace/COMPANY_FAQ.md`).
   - Tra cứu trực tiếp dữ liệu thật từ `iviet.eu` qua 2 native tools (`iviet_my_brief`, `iviet_attendance_today`): *"công việc của tôi hôm nay"*, *"việc trễ hạn"*, *"tôi chấm công chưa"*, *"hôm nay ai chưa chấm công?"*.
   - Hỗ trợ `allowFrom` / `denyFrom` để kiểm soát quyền chat.
3. **Nhắc công việc & deadline (Đợt 2)**:
   - Workflow `automation/workflows/iviet-task-reminder.json` tổng hợp việc đến hạn hôm nay / trễ hạn / sắp đến hạn 2 ngày tới vào `08:45` T2–T6.

---

## Cấu trúc thư mục

| Đường dẫn | Mô tả |
|---|---|
| `bridge/` | Local HTTP Bridge (`server.mjs`) kết nối Supabase `iviet.eu` ↔ n8n ↔ OpenClaw ZaloClaw |
| `openclaw/plugins/iviet-plugin/` | Native OpenClaw plugin đăng ký tool `iviet_my_brief` & `iviet_attendance_today` |
| `openclaw/workspace/` | Hồ sơ, phong cách giao tiếp (`IDENTITY.md`, `SOUL.md`, `USER.md`), `COMPANY_FAQ.md`, `AGENTS.md` |
| `automation/` | `docker-compose.yml` cho n8n, mẫu `employees.example.json` và 2 file workflow n8n |
| `scripts/` | Bộ script thiết lập nhanh (nạp Gemini key, quét QR Zalo, đồng bộ `iviet.eu`, tra `zaloUserId` từ SĐT) |

---

## Hướng dẫn triển khai nhanh (Ubuntu / WSL2 / VPS)

1. **Cài nền tảng (Ubuntu 24.04 / WSL2)**:
   - Cài Node.js ≥ 22 (khuyến nghị Node 24 qua `nvm`), Docker, và OpenClaw (`npm install -g openclaw`).
   - Cài plugin [`zaloclaw`](https://github.com/monas-team/zaloclaw) và link plugin `openclaw/plugins/iviet-plugin`:
     ```bash
     openclaw plugins install --link --force --accept-capabilities ./openclaw/plugins/iviet-plugin
     ```
2. **Cấu hình OpenClaw & Zalo**:
   - Copy nội dung `openclaw/workspace/*` vào `~/.openclaw/workspace/`.
   - Copy `scripts/*` vào `~/zalobot-scripts/` và `bridge/server.mjs` vào `~/zalobot-bridge/`.
   - Chạy lần lượt:
     ```bash
     ~/zalobot-scripts/1-set-gemini.sh           # Nạp Gemini API key
     ~/zalobot-scripts/2-login-zalo.sh           # Quét mã QR tài khoản Zalo BOT
     ~/zalobot-scripts/5-set-iviet-login.sh      # Nạp tài khoản iviet.eu & đồng bộ employees.json
     node ~/zalobot-scripts/6-sync-zalo-ids.mjs  # Tự động tra zaloUserId từ SĐT
     ```
3. **Chạy n8n (Docker)**:
   - Tạo `automation/.env` từ `automation/.env.example` (điền `ZALO_BRIDGE_SECRET` khớp với `~/zalobot-bridge/.env`).
   - Chạy:
     ```bash
     cd automation
     docker compose up -d
     ```
   - Mở `http://localhost:5679` và import `automation/workflows/iviet-attendance-reminder.json`.
   - Khi sẵn sàng chạy thật, đổi `DRY_RUN=false` trong `~/zalobot-bridge/.env`, restart `zalobot-bridge.service` và bật **Active** workflow trên n8n.

---

> **Bảo mật:** Không bao giờ commit `.env`, `automation/config/employees.json`, cookie Zalo hay API key lên Git. Toàn bộ các file nhạy cảm đã được chặn trong `.gitignore`.
