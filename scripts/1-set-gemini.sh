#!/usr/bin/env bash
set -e
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

echo "=== Bước 1: Dán Google AI Studio (Gemini) API Key ==="
echo "Lấy miễn phí tại: https://aistudio.google.com/apikey"
echo "(Mẹo PowerShell: click chuột phải để dán key, rồi bấm Enter)"
echo ""
openclaw models auth paste-api-key --provider google

echo ""
echo "=== Khởi động lại OpenClaw Gateway ==="
openclaw gateway restart
sleep 3

echo ""
echo "=== Kiểm tra cấu hình model ==="
openclaw models status

echo ""
echo "=== Test nhanh bộ não Zalobot (Gemini 3.8 Flash + COMPANY_FAQ) ==="
openclaw agent --agent zalobot -m "Chào Zalobot! Cho mình hỏi giờ làm việc của công ty IViet là mấy giờ?"
