#!/bin/bash
# 安装到 /usr/local/bin/deploy-yuncang（root 所有）。
# GitHub Actions 的部署密钥在 authorized_keys 里被限制为只能执行这个脚本。
set -euo pipefail
cd /opt/apps/yuncang
git pull --ff-only -q
sudo systemctl restart app-yuncang
for _ in $(seq 1 15); do
  if curl -fs -o /dev/null http://127.0.0.1:4477/api/public/meta; then
    echo "部署完成：$(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 1
done
echo "服务重启后没有响应" >&2
systemctl status app-yuncang --no-pager | tail -15 >&2
exit 1
