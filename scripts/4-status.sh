#!/usr/bin/env bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

echo "=== 1. GATEWAY ==="
openclaw gateway status 2>&1 | grep -E "Service:|Gateway:|Runtime:|Connectivity|Listening:" || true
echo ""
echo "=== 2. MODEL & GEMINI AUTH ==="
openclaw models status 2>&1 | head -n 18
echo ""
echo "=== 3. ZALOCLAW PLUGIN ==="
openclaw plugins inspect zaloclaw --runtime 2>&1 | grep -E "id:|CLI status:|Gateway status:|Version:|Tools:" || true
echo ""
echo "=== 4. ZALO CHANNEL ==="
openclaw channels status 2>&1
