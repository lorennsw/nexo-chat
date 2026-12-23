#!/usr/bin/env bash
# Instala o actualiza Nexo en Debian (servidor sin escritorio). Ejecutar como root desde la carpeta del repo:
#   bash deploy/instalar.sh
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Ejecútalo como root (su -  o  sudo)."; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$SRC/server.js" ] || { echo "No encuentro server.js en $SRC"; exit 1; }

echo "== Paquetes"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends nodejs npm postgresql ufw curl ca-certificates unattended-upgrades

echo "== Usuario y código"
id nexo >/dev/null 2>&1 || useradd --system --home-dir /var/lib/nexo --shell /usr/sbin/nologin nexo
install -d -m 755 /opt/nexo
install -d -m 700 -o nexo -g nexo /var/lib/nexo /var/lib/nexo/files
cp "$SRC"/{server.js,db.js,disk.js,r2.js,supa.js,package.json,package-lock.json} /opt/nexo/
rm -rf /opt/nexo/public && cp -r "$SRC/public" /opt/nexo/public
(cd /opt/nexo && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
chmod -R a+rX /opt/nexo

echo "== Base de datos"
systemctl enable --now postgresql
for dir in /etc/postgresql/*/main/conf.d; do
  printf 'shared_buffers = 64MB\nmax_connections = 20\n' > "$dir/nexo.conf"
done
systemctl restart postgresql
if [ ! -f /etc/nexo.env ]; then
  PASS="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  as_pg() { runuser -u postgres -- psql -v ON_ERROR_STOP=1 -q "$@"; }
  if [ -z "$(as_pg -tAc "select 1 from pg_roles where rolname='nexo'")" ]; then
    echo "create role nexo login password '$PASS'" | as_pg
  else
    echo "alter role nexo password '$PASS'" | as_pg
  fi
  [ -n "$(as_pg -tAc "select 1 from pg_database where datname='nexo'")" ] || as_pg -c "create database nexo owner nexo"
  (umask 077; cat > /etc/nexo.env <<CONF
DATABASE_URL=postgresql://nexo:$PASS@127.0.0.1:5432/nexo
FILES_DIR=/var/lib/nexo/files
# Solo escucha en la propia máquina: se publica con un túnel, sin abrir puertos
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=1
# Ajustes para 2 GB de RAM
MAX_FILE_MB=8
MAX_ROOM_MB=40
MAX_TOTAL_MB=150
FILE_CACHE_MB=32
MAX_ROOMS=200
# Tope de disco para archivos de salas permanentes (20 GB)
MAX_STORED_MB=20480
CONF
  )
else
  echo "Se conserva /etc/nexo.env"
fi

echo "== Servicio"
cp "$SRC/deploy/nexo.service" "$SRC/deploy/nexo-respaldo.service" "$SRC/deploy/nexo-respaldo.timer" /etc/systemd/system/
install -m 755 "$SRC/deploy/respaldo.sh" /usr/local/sbin/nexo-respaldo
systemctl daemon-reload
systemctl enable nexo
systemctl restart nexo
systemctl enable --now nexo-respaldo.timer

echo "== Cortafuegos (solo entra SSH)"
PORTS="$(sshd -T 2>/dev/null | awk '/^port /{print $2}' || true)"
for p in ${PORTS:-22}; do ufw allow "$p/tcp"; done
ufw default deny incoming
ufw default allow outgoing
ufw --force enable

echo "== Portátil: que no se suspenda al cerrar la tapa"
install -d /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nHandleLidSwitchDocked=ignore\n' > /etc/systemd/logind.conf.d/nexo.conf
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target

echo "== Comprobación"
for i in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:3000/api/config 2>/dev/null | grep -q '"persist":true'; then
    curl -fsS http://127.0.0.1:3000/api/config; echo
    echo "Nexo está funcionando. Reinicia el portátil una vez y sigue con el túnel (deploy/LEEME.md)."
    exit 0
  fi
  sleep 2
done
echo "Nexo no responde todavía. Mira el registro:  journalctl -u nexo -n 50"
exit 1
