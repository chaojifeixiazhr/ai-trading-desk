#!/usr/bin/env bash
# 把整套棋谱部署或更新到云服务器。在本机 Git Bash 里跑（需要 SSH 管理密钥 ~/.ssh/qipu-runner）：
#   bash deploy/cloud/deploy.sh            构建页面、传代码、重启；新版本起不来就退回上一个版本
#   bash deploy/cloud/deploy.sh --setup    第一次：另外装 systemd 服务、建主密钥目录、装 SSH 隧道密钥（不启动服务）
# 不传数据库、不传任何 Key。数据第一次搬上去用 deploy/cloud/migrate.sh。
set -euo pipefail

HOST="${QIPU_HOST:?先设置 QIPU_HOST，例如 export QIPU_HOST=ubuntu@你的服务器地址}"
SSH_BIN="${QIPU_SSH:-/c/Windows/System32/OpenSSH/ssh.exe}"
SCP_BIN="${QIPU_SCP:-/c/Windows/System32/OpenSSH/scp.exe}"
ADMIN_KEY="${QIPU_KEY:-$HOME/.ssh/qipu-runner}"
TUNNEL_PUB="${QIPU_TUNNEL_PUB:-$HOME/.ssh/qipu-tunnel.pub}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
export MSYS_NO_PATHCONV=1
ADMIN_KEY="$(cygpath -w "$ADMIN_KEY")"
SSH=("$SSH_BIN" -i "$ADMIN_KEY" -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes "$HOST")
SCP=("$SCP_BIN" -q -i "$ADMIN_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes)

COMMIT="$(git rev-parse --short HEAD)"
git diff --quiet HEAD -- server web/src deploy/cloud package.json 2>/dev/null || COMMIT="$COMMIT-dirty"
[[ -z "$(git ls-files --others --exclude-standard server web/src)" ]] || COMMIT="${COMMIT%-dirty}-dirty"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 页面构建好再传（服务器上不装构建工具）
npm run build >/dev/null
# 服务器运行只需要 express（页面用的 react 等已经打进 web/dist）
EXPRESS="$(node -p 'require("./node_modules/express/package.json").version')"
mkdir -p "$TMP/deps"
printf '{"private":true,"type":"module","dependencies":{"express":"%s"}}\n' "$EXPRESS" > "$TMP/deps/package.json"
(cd "$TMP/deps" && npm install --omit=dev --no-package-lock --no-audit --no-fund --silent >/dev/null)
mkdir -p "$TMP/app"
cp -r server package.json "$TMP/app/"
mkdir -p "$TMP/app/deploy" && cp -r deploy/cloud "$TMP/app/deploy/cloud"
mkdir -p "$TMP/app/web" && cp -r web/dist "$TMP/app/web/dist"
cp -r "$TMP/deps/node_modules" "$TMP/app/node_modules"
tar -czf "$TMP/app.tgz" -C "$TMP/app" .
"${SCP[@]}" "$(cygpath -w "$TMP/app.tgz")" "deploy/cloud/qipu.service" "$HOST:/tmp/"

if [[ "${1:-}" == "--setup" ]]; then
  [[ -f "$TUNNEL_PUB" ]] || { echo "缺少 $TUNNEL_PUB（先 ssh-keygen -t ed25519 -N '' -f ~/.ssh/qipu-tunnel）"; exit 1; }
  read -r T_TYPE T_B64 _ < "$TUNNEL_PUB"
  [[ "$T_TYPE" == "ssh-ed25519" && "$T_B64" =~ ^[A-Za-z0-9+/=]+$ ]] || { echo "$TUNNEL_PUB 不是 ed25519 公钥"; exit 1; }
  "${SSH[@]}" "T_TYPE=$T_TYPE T_B64=$T_B64 bash -s" <<'REMOTE'
set -euo pipefail
id qipu >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin qipu
sudo mkdir -p /opt/qipu/data /opt/qipu/secret
sudo chown qipu:qipu /opt/qipu/data /opt/qipu/secret
sudo chmod 755 /opt/qipu/data
sudo chmod 700 /opt/qipu/secret
sudo install -m 644 -o root -g root /tmp/qipu.service /etc/systemd/system/qipu.service
sudo systemctl daemon-reload
# 隧道密钥：只能把本机端口转到服务器的 127.0.0.1:4320，拿不到 shell、不能开别的转发
line="restrict,port-forwarding,permitopen=\"127.0.0.1:4320\",command=\"/usr/sbin/nologin\" $T_TYPE $T_B64 qipu-tunnel"
{ grep -vF "$T_B64" ~/.ssh/authorized_keys || true; printf '%s\n' "$line"; } > ~/.ssh/authorized_keys.new
chmod 600 ~/.ssh/authorized_keys.new
mv ~/.ssh/authorized_keys.new ~/.ssh/authorized_keys
echo "setup done"
REMOTE
  exit 0
fi

"${SSH[@]}" "COMMIT=$COMMIT bash -s" <<'REMOTE'
set -euo pipefail
sudo install -m 644 -o root -g root /tmp/qipu.service /etc/systemd/system/qipu.service
sudo systemctl daemon-reload
sudo rm -rf /opt/qipu/full.new
sudo mkdir -p /opt/qipu/full.new
sudo tar -xzf /tmp/app.tgz -C /opt/qipu/full.new
printf 'QIPU_COMMIT=%s\n' "$COMMIT" | sudo tee /opt/qipu/full.new/version.env >/dev/null
sudo chown -R root:root /opt/qipu/full.new
sudo find /opt/qipu/full.new -type f -exec chmod 644 {} +
sudo find /opt/qipu/full.new -type d -exec chmod 755 {} +
# 整套棋谱的代码在 /opt/qipu/app（原来只跑引擎时也叫这个名字）；上一版留在 app.old
sudo rm -rf /opt/qipu/app.old
if [[ -d /opt/qipu/app ]]; then sudo mv /opt/qipu/app /opt/qipu/app.old; fi
sudo mv /opt/qipu/full.new /opt/qipu/app
rm -f /tmp/app.tgz /tmp/qipu.service
if ! systemctl is-enabled --quiet qipu 2>/dev/null; then echo "代码已放好（服务还没启用，搬数据时启用）"; exit 0; fi
sudo systemctl restart qipu
healthy=0
for _ in $(seq 1 20); do
  sleep 2
  if systemctl is-active --quiet qipu && curl -fsS -m 3 http://127.0.0.1:4320/api/status >/dev/null 2>&1; then healthy=1; break; fi
done
if [[ $healthy != 1 ]]; then
  echo "新版本起不来，退回上一个版本"
  sudo journalctl -u qipu -n 20 --no-pager -o cat | cut -c1-200
  if [[ -d /opt/qipu/app.old ]]; then
    sudo rm -rf /opt/qipu/app
    sudo mv /opt/qipu/app.old /opt/qipu/app
    sudo systemctl restart qipu
  fi
  exit 1
fi
systemctl is-active qipu
sudo journalctl -u qipu -n 5 --no-pager -o cat | cut -c1-160
REMOTE
echo "已部署版本 $COMMIT"
