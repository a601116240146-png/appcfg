#!/usr/bin/env bash
# =============================================================
#  AI Compute 一键安装 / 更新脚本（Ubuntu 22.04 / 24.04、Debian 12）
#  用法：  bash ai-compute/install.sh
#  再次运行 = 更新程序（数据、设置、用户全部保留）
# =============================================================
set -euo pipefail

APP_DIR=/opt/ai-compute
DATA_DIR=$APP_DIR/data
ENV_FILE=/etc/ai-compute.env
SVC=ai-compute
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }
red() { printf '\033[31m%s\033[0m\n' "$*"; }
die() { red "错误：$*"; exit 1; }
step() { echo; green "==> $*"; }

[ "$(id -u)" = 0 ] || die "请用 root 用户运行（先执行 sudo -i）"
[ -f "$SRC_DIR/server/server.js" ] || die "找不到 server/server.js，请把整个 ai-compute 文件夹上传后再运行"
. /etc/os-release
case "${ID:-}" in ubuntu|debian) ;; *) die "只支持 Ubuntu / Debian 系统，当前是 ${PRETTY_NAME:-未知}";; esac

# ---------------- 1. 收集配置 ----------------
DOMAIN="" USE_CF="" UPDATE=0
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  DOMAIN="${APP_DOMAIN:-}"; USE_CF="${APP_USE_CF:-}"
  [ -n "$DOMAIN" ] && UPDATE=1
fi

if [ "$UPDATE" = 1 ]; then
  yellow "检测到已安装（域名 $DOMAIN），本次将更新程序，数据和设置会保留。"
else
  echo
  green "欢迎使用 AI Compute 一键安装"
  while :; do
    read -rp "请输入你的域名（例如 example.com，不要带 http 和 /）: " DOMAIN
    DOMAIN="$(echo "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##; s/[[:space:]]//g')"
    [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] && break
    red "域名格式不对，请重新输入"
  done
  read -rp "域名是否已在 Cloudflare 添加，并开启了代理（橙色云朵）？[Y/n]: " a
  case "${a:-y}" in n|N|no|NO) USE_CF=0 ;; *) USE_CF=1 ;; esac
  while :; do
    read -rsp "设置后台登录密码（至少 8 位；直接回车自动生成）: " ADMIN_PW; echo
    if [ -z "$ADMIN_PW" ]; then ADMIN_PW="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 14)"; GEN_PW=1; break; fi
    [ "${#ADMIN_PW}" -ge 8 ] && break
    red "密码至少 8 位"
  done
fi

# ---------------- 2. 安装系统软件 ----------------
step "安装系统软件（nginx、防火墙等）"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg nginx ufw rsync openssl

step "检查 Node.js"
need_node=1
if command -v node >/dev/null 2>&1; then
  v="$(node -v | sed 's/^v//')"; major="${v%%.*}"; rest="${v#*.}"; minor="${rest%%.*}"
  if [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 13 ]; }; then need_node=0; fi
fi
if [ "$need_node" = 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
NODE_BIN="$(command -v node)"
green "Node.js $(node -v)"

# ---------------- 3. 部署程序 ----------------
step "部署程序到 $APP_DIR"
id -u aicompute >/dev/null 2>&1 || useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin aicompute
mkdir -p "$APP_DIR/server" "$DATA_DIR"
# 旧版本数据如果放在 server/data，迁移过来
if [ -f "$APP_DIR/server/data/app.db" ] && [ ! -f "$DATA_DIR/app.db" ]; then
  cp -a "$APP_DIR/server/data/." "$DATA_DIR/"
fi
rsync -a --delete --exclude 'data/' --exclude 'test/' "$SRC_DIR/server/" "$APP_DIR/server/"
chown -R root:root "$APP_DIR/server"
chown -R aicompute:aicompute "$DATA_DIR"
chmod 750 "$DATA_DIR"

if [ "$UPDATE" = 0 ]; then
  umask 077
  cat > "$ENV_FILE" <<EOF
APP_DOMAIN=$DOMAIN
APP_USE_CF=$USE_CF
PORT=3000
HOST=127.0.0.1
TRUST_PROXY=1
DATA_DIR=$DATA_DIR
EOF
  umask 022
  # 初始密码只在第一次启动时写入数据库
  if [ ! -f "$DATA_DIR/app.db" ]; then
    printf 'ADMIN_PASSWORD=%s\n' "$ADMIN_PW" > /etc/ai-compute.firstrun
    chmod 600 /etc/ai-compute.firstrun
  else
    yellow "已有数据库，后台密码保持不变"
    GEN_PW=""; ADMIN_PW=""
  fi
fi

cat > /etc/systemd/system/$SVC.service <<EOF
[Unit]
Description=AI Compute server
After=network.target

[Service]
Type=simple
User=aicompute
Group=aicompute
WorkingDirectory=$APP_DIR/server
EnvironmentFile=$ENV_FILE
EnvironmentFile=-/etc/ai-compute.firstrun
ExecStart=$NODE_BIN --disable-warning=ExperimentalWarning server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable $SVC >/dev/null 2>&1
systemctl restart $SVC

step "等待程序启动"
ok=0
for _ in $(seq 1 30); do
  if curl -fs http://127.0.0.1:3000/api/config >/dev/null; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || { journalctl -u $SVC -n 30 --no-pager; die "程序没有启动成功，请把上面的日志发给技术人员"; }
# 首次启动已写入密码，删除明文密码文件
rm -f /etc/ai-compute.firstrun "$DATA_DIR/admin-initial-password.txt"
green "程序已启动"

# ---------------- 4. 配置 Nginx ----------------
step "配置 Nginx"
REALIP=""
if [ "$USE_CF" = 1 ]; then
  # 只信任来自 Cloudflare 服务器的真实 IP 头，防止有人伪造 IP 绕过“同IP限制”
  v4="$(curl -fsS --max-time 10 https://www.cloudflare.com/ips-v4 2>/dev/null || true)"
  v6="$(curl -fsS --max-time 10 https://www.cloudflare.com/ips-v6 2>/dev/null || true)"
  echo "$v4" | grep -Eq '^[0-9.]+/[0-9]+$' || v4="173.245.48.0/20
103.21.244.0/22
103.22.200.0/22
103.31.4.0/22
141.101.64.0/18
108.162.192.0/18
190.93.240.0/20
188.114.96.0/20
197.234.240.0/22
198.41.128.0/17
162.158.0.0/15
104.16.0.0/13
104.24.0.0/14
172.64.0.0/13
131.0.72.0/22"
  echo "$v6" | grep -Eq '^[0-9a-f:]+/[0-9]+$' || v6="2400:cb00::/32
2606:4700::/32
2803:f800::/32
2405:b500::/32
2405:8100::/32
2a06:98c0::/29
2c0f:f248::/32"
  for ip in $v4 $v6; do
    [[ "$ip" =~ ^[0-9a-f.:]+/[0-9]+$ ]] && REALIP+="set_real_ip_from $ip;"$'\n'
  done
  REALIP+="real_ip_header CF-Connecting-IP;"
fi

PROXY='
    client_max_body_size 200m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }'

CONF=/etc/nginx/sites-available/ai-compute
if [ "$USE_CF" = 1 ]; then
  # Cloudflare 模式：源站使用自签名证书，Cloudflare 的 SSL 模式设为 Full（完全）
  mkdir -p /etc/ssl/ai-compute
  if [ ! -f /etc/ssl/ai-compute/origin.crt ]; then
    openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=$DOMAIN" \
      -keyout /etc/ssl/ai-compute/origin.key -out /etc/ssl/ai-compute/origin.crt >/dev/null 2>&1
    chmod 600 /etc/ssl/ai-compute/origin.key
  fi
  cat > "$CONF" <<EOF
$REALIP

server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN www.$DOMAIN;
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name $DOMAIN www.$DOMAIN _;
    ssl_certificate /etc/ssl/ai-compute/origin.crt;
    ssl_certificate_key /etc/ssl/ai-compute/origin.key;
$PROXY
}
EOF
else
  cat > "$CONF" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN www.$DOMAIN;
$PROXY
}
EOF
fi
# 老版本 nginx 不支持 "http2 on;"
if ! nginx -v 2>&1 | grep -Eq 'nginx/1\.(2[5-9]|[3-9][0-9])'; then
  sed -i 's/^    http2 on;$//; s/listen 443 ssl;/listen 443 ssl http2;/; s/listen \[::\]:443 ssl;/listen [::]:443 ssl http2;/' "$CONF"
fi
ln -sf "$CONF" /etc/nginx/sites-enabled/ai-compute
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx || systemctl restart nginx

# ---------------- 5. 防火墙 ----------------
step "配置防火墙（开放 SSH、80、443）"
ssh_ports="$(ss -tlnpH 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -u)"
for p in 22 $ssh_ports; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
green "防火墙已开启"

# ---------------- 6. HTTPS 证书（不使用 Cloudflare 时） ----------------
HTTPS_OK=1
if [ "$USE_CF" = 0 ]; then
  step "申请免费 HTTPS 证书"
  apt-get install -y certbot python3-certbot-nginx >/dev/null
  if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect; then
    green "HTTPS 证书申请成功（会自动续期）"
  else
    HTTPS_OK=0
    yellow "证书申请失败：通常是域名还没解析到本服务器。解析生效后运行："
    yellow "  certbot --nginx -d $DOMAIN --redirect"
  fi
fi

# ---------------- 完成 ----------------
IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
echo
green "=================================================="
green " 安装完成！"
green "=================================================="
echo " 用户端网址：  https://$DOMAIN/"
echo " 后台网址：    https://$DOMAIN/admin/"
if [ -n "${ADMIN_PW:-}" ]; then
  echo " 后台密码：    $ADMIN_PW"
  [ -n "${GEN_PW:-}" ] && yellow " ↑ 这是自动生成的密码，请立即抄下来保存！只显示这一次。"
fi
echo " 服务器 IP：   $IP"
echo
if [ "$USE_CF" = 1 ] && [ "$UPDATE" = 0 ]; then
  yellow " 还差最后一步（在 Cloudflare 网站操作）："
  yellow "  1. DNS：添加 A 记录，名称 @，内容 $IP，代理状态 = 已代理（橙色云朵）"
  yellow "  2. SSL/TLS → 概述 → 加密模式选择【完全 Full】（不要选“灵活”）"
fi
[ "$HTTPS_OK" = 0 ] && yellow " 注意：HTTPS 还没配置好，暂时只能用 http://$DOMAIN/ 访问"
echo
echo " 常用命令："
echo "   查看运行状态： systemctl status $SVC"
echo "   查看日志：     journalctl -u $SVC -n 100"
echo "   重启程序：     systemctl restart $SVC"
echo "   备份数据：     tar czf /root/backup-\$(date +%F).tar.gz -C $APP_DIR data"
echo "   更新程序：     上传新的 ai-compute 文件夹后，再次运行 bash ai-compute/install.sh"
echo
