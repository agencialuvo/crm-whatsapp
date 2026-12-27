#!/bin/sh
# Respaldo de la base y ensayo de restauración. Solo necesita Docker.
#
#   DATABASE_URL=postgres://... sh scripts/db-respaldo.sh respaldar [carpeta]
#   sh scripts/db-respaldo.sh ensayar <archivo.dump>
#
# `respaldar` solo LEE la base. `ensayar` restaura en un Postgres desechable que crea y borra él mismo:
# nunca escribe en una base que le pases. El archivo lleva datos personales: guárdalo cifrado y fuera del
# servidor. La base sola no basta: guarda aparte `ENCRYPTION_KEY` (sin ella las credenciales guardadas no
# se pueden leer) y copia los archivos de /data.
set -eu

IMAGE="${PG_IMAGE:-postgres:16-alpine}"

fail() {
  echo "[respaldo] $*" >&2
  exit 1
}

respaldar() {
  [ -n "${DATABASE_URL:-}" ] || fail "falta DATABASE_URL"
  dir="${1:-respaldos}"
  mkdir -p "$dir"
  out="$dir/lia-$(date -u +%Y%m%dT%H%M%SZ).dump"
  umask 077
  if ! docker run --rm -e DATABASE_URL "$IMAGE" sh -c 'pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL"' >"$out"; then
    rm -f "$out"
    fail "pg_dump falló: no se guardó nada"
  fi
  [ -s "$out" ] || fail "el archivo salió vacío: $out"
  echo "[respaldo] listo: $out ($(wc -c <"$out") bytes). Ahora ensáyalo: sh scripts/db-respaldo.sh ensayar $out"
}

ensayar() {
  file="${1:-}"
  [ -s "$file" ] || fail "indica un archivo .dump que exista"
  name="lia-ensayo-restauracion-$$"
  docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=ensayo "$IMAGE" >/dev/null
  trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT INT TERM
  # Por TCP: el servidor de inicialización solo escucha en el socket y daría un "listo" prematuro.
  i=0
  until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || fail "el Postgres de ensayo no arrancó"
    sleep 1
  done
  docker exec -i "$name" pg_restore -U postgres -d postgres --no-owner --no-privileges --exit-on-error <"$file" ||
    fail "la restauración FALLÓ: este respaldo no sirve"
  echo "[respaldo] restauración correcta. Compara estas cifras con las de la base de origen:"
  for t in drizzle.__drizzle_migrations organization contact conversation message booking service_sale; do
    echo "  $t = $(docker exec "$name" psql -U postgres -tAc "select count(*) from $t")"
  done
}

case "${1:-}" in
  respaldar) shift && respaldar "$@" ;;
  ensayar) shift && ensayar "$@" ;;
  *) fail "uso: db-respaldo.sh respaldar [carpeta] | ensayar <archivo.dump>" ;;
esac
