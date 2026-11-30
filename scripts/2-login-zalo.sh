#!/usr/bin/env bash
set -e
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

echo "=== Đảm bảo Gateway đang chạy ==="
openclaw gateway start >/dev/null 2>&1 || true

echo ""
echo "=== Đăng nhập Zalo BOT bằng mã QR ==="
echo "Trên điện thoại đang dùng tài khoản Zalo BOT:"
echo "  Zalo app -> Trang cá nhân -> icon QR (góc trên phải) -> Quét mã QR"
echo ""
openclaw channels login --channel zaloclaw

echo ""
echo "=== Khởi động lại Gateway để kích hoạt session mới ==="
openclaw gateway restart
sleep 3

echo ""
echo "=== Kiểm tra trạng thái kết nối ZaloClaw ==="
openclaw channels status
