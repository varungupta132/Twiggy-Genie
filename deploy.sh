#!/usr/bin/env bash
# Run on a fresh Ubuntu server from the project folder:  bash deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
if ! swapon --show | grep -q .; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs caddy
sudo npm i -g pm2
if [ ! -f backend/.env ]; then
  read -rsp "Paste your Gemini API key and press Enter: " KEY; echo
  cat > backend/.env <<ENV
PORT=3001
JWT_SECRET=$(openssl rand -hex 48)
DB_PATH=./twiggy.db
GEMINI_API_KEY=$KEY
GEMINI_MODEL=gemini-3.1-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.8-flash
ENV
  chmod 600 backend/.env
fi
npm run build
pm2 delete twiggy 2>/dev/null || true
pm2 start npm --name twiggy -- start
pm2 save
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME"
HOST="$(curl -s https://checkip.amazonaws.com | tr . -).sslip.io"
printf '%s {\n    reverse_proxy localhost:3001\n}\n' "$HOST" | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl restart caddy
echo "LIVE: https://$HOST"
