#!/bin/bash
# EC2 user-data for the api (Amazon Linux 2023, t2.micro is enough).
# needs: an instance role that can call bedrock (no keys on the box), ports 80 + 443 open,
# an elastic ip, and HOST set below. <ip with dashes>.sslip.io works as a free hostname,
# caddy gets a lets encrypt cert for it. cron redeploys whenever main changes.
HOST=${HOST:-1-2-3-4.sslip.io}
set -eux
exec >> /var/log/twiggy-setup.log 2>&1
# 1 GB of ram isn't enough to npm ci + tsc comfortably
dd if=/dev/zero of=/swapfile bs=1M count=2048
chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile swap swap defaults 0 0' >> /etc/fstab
dnf install -y docker git cronie
systemctl enable --now docker crond
mkdir -p /opt/twiggy
git clone https://github.com/SamG1123/Twiggy-Genie.git /opt/twiggy/repo

cat > /opt/twiggy/app.env <<'ENV'
PORT=4000
LLM_API_KEY=
LLM_BASE_URL=https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1
LLM_MODEL=openai.gpt-oss-120b-1:0
AWS_REGION=us-east-1
LLM_PRICE_IN=0.15
LLM_PRICE_OUT=0.60
SIM_SECONDS_PER_MINUTE=2
KEEP_AWAKE=off
ENV

cat > /opt/twiggy/Caddyfile <<CADDY
${HOST} {
  reverse_proxy app:4000
}
CADDY

cat > /opt/twiggy/deploy.sh <<'DEPLOY'
#!/bin/bash
# rebuild + restart the api. with --if-changed (from cron) it only does that when main moved
set -eu
cd /opt/twiggy/repo
git fetch -q origin main
if [ "${1:-}" = "--if-changed" ] && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then exit 0; fi
git reset -q --hard origin/main
echo "$(date -u) deploying $(git rev-parse --short HEAD)"
docker build -q -t twiggy-api .
docker network create twiggy 2>/dev/null || true
docker rm -f app 2>/dev/null || true
docker run -d --name app --network twiggy --restart unless-stopped --env-file /opt/twiggy/app.env -v twiggy-db:/app/db twiggy-api
docker image prune -f >/dev/null
DEPLOY
chmod +x /opt/twiggy/deploy.sh
/opt/twiggy/deploy.sh

docker run -d --name caddy --network twiggy --restart unless-stopped -p 80:80 -p 443:443   -v /opt/twiggy/Caddyfile:/etc/caddy/Caddyfile -v caddy-data:/data caddy:2

echo '*/5 * * * * root /opt/twiggy/deploy.sh --if-changed >> /var/log/twiggy-deploy.log 2>&1' > /etc/cron.d/twiggy-deploy
echo "setup done"
