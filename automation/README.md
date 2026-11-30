# iViet Automation — Supabase (`iviet.eu`) → n8n (Docker) → Zalobot (OpenClaw WSL)

## 1. Kết nối dữ liệu THẬT từ `iviet.eu` (1 lệnh duy nhất)

Mở PowerShell → `wsl -d Ubuntu` → chạy:
```bash
~/zalobot-scripts/5-set-iviet-login.sh
```
Script này sẽ tự động:
1. Hỏi Email + Mật khẩu tài khoản đăng nhập `iviet.eu` (ẩn mật khẩu, lưu vào `~/zalobot-bridge/.env` quyền `600`).
2. Test gọi trực tiếp Supabase `iviet.eu` (`profiles`, `attendance`, `absences`, `settings`) và in số người đã chấm / chưa chấm hôm nay.
3. Tự đồng bộ toàn bộ **31 nhân sự** (gồm `ivietId`, `name`, `email`, `phone`, `dept`, `role`) vào `automation/config/employees.json`.
4. Tự chuyển `automation/.env` từ `/mock/...` sang endpoint thật `/iviet/attendance/today` và `/iviet/tasks/summary`.

*(Lưu ý: chưa có tài khoản Zalo BOT vẫn chạy lệnh này để test dữ liệu thật từ `iviet.eu` ngay hôm nay được — Bridge vẫn đang ở chế độ an toàn `DRY_RUN=true`.)*

---

## 2. Chạy n8n (Docker Desktop) & Import Workflow

1. Mở **Docker Desktop** trên Windows, chờ trạng thái *Engine running*.
2. Mở PowerShell tại thư mục `automation` và chạy:
   ```powershell
   docker compose up -d
   ```
   *(Nếu vừa chạy `5-set-iviet-login.sh` sau khi n8n đã chạy, dùng `docker compose up -d --force-recreate` để nạp `.env` mới.)*
3. Mở **http://localhost:5679** → **Import from File**:
   - **Đợt 1 (Chấm công — dùng trước)**: `automation/workflows/iviet-attendance-reminder.json`
     - `08:00` T2–T6: tự kiểm tra `isHoliday`, nếu không phải ngày lễ thì gửi nhắc nhóm `"ℹ️ Chấm công"`.
     - `08:35` T2–T6: tự kiểm tra `isHoliday`, lọc người chưa check-in (tự loại trừ người đang nghỉ phép / công tác / đi dạy đã duyệt trong `absences`), gửi DM riêng cách nhau 3 giây.
   - **Đợt 2 (Công việc — bật sau khi chấm công ổn định)**: `automation/workflows/iviet-task-reminder.json`
     - `08:45` T2–T6: tổng hợp việc đến hạn hôm nay / trễ hạn / sắp đến hạn 2 ngày tới và DM riêng từng người.
4. Xem log các tin nhắn test (`DRY_RUN=true`) trong WSL:
   ```bash
   cat ~/zalobot-bridge/sent.jsonl
   ```

---

## 3. Chuyển sang Gửi Zalo thật (khi có tài khoản Zalo BOT)

1. Quét QR đăng nhập Zalo BOT: `~/zalobot-scripts/2-login-zalo.sh`.
2. Điền `ZALO_ATTENDANCE_GROUP_ID` và `ZALO_ADMIN_USER_ID` trong `automation/.env`, rồi `docker compose up -d --force-recreate`.
3. Điền `zaloUserId` cho nhân sự trong `automation/config/employees.json` (từ cột `phone` đã tự đồng bộ sẵn từ `iviet.eu`, dùng `zaloclaw` action `find-user`).
4. Tắt `DRY_RUN` trên Bridge trong WSL:
   ```bash
   sed -i 's/DRY_RUN=true/DRY_RUN=false/' ~/zalobot-bridge/.env
   systemctl --user restart zalobot-bridge.service
   ```
5. Bật nút **Active** trên workflow trong n8n (`http://localhost:5679`).
