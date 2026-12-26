#!/usr/bin/env bash
# Базы и Redis для локальной разработки (docker compose из backend/).
# Пропустить этот шаг, если базы удалённые:  NO_INFRA=1 npm run dev
cd "$(dirname "$0")/.." || exit 1

if [ "${NO_INFRA:-0}" = "1" ]; then echo "[infra] пропущено (NO_INFRA=1)"; exit 0; fi
[ -f backend/docker-compose.yml ] || exit 0

if ! docker info >/dev/null 2>&1 && command -v colima >/dev/null 2>&1; then
  echo "[infra] запускаю Colima…"
  colima start || true
fi
if ! docker info >/dev/null 2>&1; then
  echo "[infra] Docker недоступен, базы пропускаю (если они удалённые, это нормально)"
  exit 0
fi

echo "[infra] поднимаю базы и Redis…"
docker compose -f backend/docker-compose.yml up -d || { echo "[infra] docker compose не поднялся"; exit 1; }

for port in 5433 5434 6379; do
  for _ in $(seq 1 60); do nc -z 127.0.0.1 "$port" 2>/dev/null && break; sleep 1; done
  nc -z 127.0.0.1 "$port" 2>/dev/null || echo "[infra] порт $port не отвечает, продолжаю"
done
echo "[infra] готово"
