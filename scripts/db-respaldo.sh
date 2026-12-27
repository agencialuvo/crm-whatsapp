#!/bin/sh
# Respaldo de la base y ensayo de restauración. Solo necesita Docker.
#
#   DATABASE_URL=postgres://... sh scripts/db-respaldo.sh respaldar [carpeta]
#   sh scripts/db-respaldo.sh ensayar <archivo.dump | exportacion.dir.tar.gz>
#
# `respaldar` solo LEE la base. `ensayar` restaura en un Postgres desechable que crea y borra él mismo:
# nunca escribe en una base que le pases. El archivo lleva datos personales: guárdalo cifrado y fuera del
# servidor. La base sola no basta: guarda aparte `ENCRYPTION_KEY` (sin ella las credenciales guardadas no
# se pueden leer) y copia los archivos de /data.
set -eu

IMAGE="${PG_IMAGE:-postgres:16-alpine}"
# Git Bash (Windows) convertiría rutas como /tmp/... al llamar a docker: se desactiva.
export MSYS_NO_PATHCONV=1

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
  [ -s "$file" ] || fail "indica un archivo de respaldo que exista (.dump o .dir.tar.gz)"
  name="lia-ensayo-restauracion-$$"
  work=""
  cleanup() {
    docker rm -f "$name" >/dev/null 2>&1 || true
    [ -z "$work" ] || rm -rf "$work"
  }
  trap cleanup EXIT INT TERM

  # Un .dir.tar.gz (la exportación de Render) es un pg_dump en formato directorio comprimido: se descomprime en
  # una carpeta nueva y vacía, tras comprobar que ningún nombre sale de ella.
  case "$file" in
    *.tar.gz | *.tgz)
      work="$(mktemp -d)"
      if gzip -dc "$file" | tar -tf - | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
        fail "el archivo trae rutas peligrosas: no se abre"
      fi
      gzip -dc "$file" | tar -xf - -C "$work" || fail "no se pudo descomprimir el archivo"
      toc="$(find "$work" -name toc.dat | head -n 1)"
      [ -n "$toc" ] || fail "no es un respaldo en formato directorio (falta toc.dat)"
      source_dir="$(dirname "$toc")"
      ;;
    *) source_dir="" ;;
  esac

  docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=ensayo "$IMAGE" >/dev/null
  # Por TCP: el servidor de inicialización solo escucha en el socket y daría un "listo" prematuro.
  i=0
  until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || fail "el Postgres de ensayo no arrancó"
    sleep 1
  done

  if [ -n "$source_dir" ]; then
    # Por una tubería (no `docker cp`): funciona igual en Linux, Mac y Git Bash de Windows.
    tar -cf - -C "$source_dir" . | docker exec -i "$name" sh -c 'mkdir -p /tmp/respaldo && tar -xf - -C /tmp/respaldo' ||
      fail "no se pudo copiar el respaldo al contenedor de ensayo"
    docker exec "$name" pg_restore -U postgres -d postgres --no-owner --no-privileges --exit-on-error -Fd /tmp/respaldo ||
      fail "la restauración FALLÓ: este respaldo no sirve"
  else
    docker exec -i "$name" pg_restore -U postgres -d postgres --no-owner --no-privileges --exit-on-error <"$file" ||
      fail "la restauración FALLÓ: este respaldo no sirve"
  fi
  echo "[respaldo] restauración correcta (pg_restore terminó con código 0). Compara estas cifras con las de la base de origen:"
  for t in drizzle.__drizzle_migrations organization contact conversation message booking service_sale; do
    echo "  $t = $(docker exec "$name" psql -U postgres -tAc "select count(*) from $t")"
  done

  # Migraciones: lo registrado frente al journal de esta copia del código (la fecha del último registro debe coincidir).
  journal="${JOURNAL:-drizzle/meta/_journal.json}"
  if [ -r "$journal" ]; then
    esperadas="$(grep -c '"tag"' "$journal")"
    ultima="$(grep '"when"' "$journal" | tail -n 1 | tr -dc '0-9')"
    registradas="$(docker exec "$name" psql -U postgres -tAc 'select count(*) from drizzle.__drizzle_migrations')"
    ultima_bd="$(docker exec "$name" psql -U postgres -tAc 'select coalesce(max(created_at),0) from drizzle.__drizzle_migrations')"
    echo "[respaldo] migraciones: la base tiene $registradas y el código define $esperadas (última marca: base $ultima_bd, código $ultima)"
    if [ "$registradas" -lt "$esperadas" ]; then
      echo "[respaldo] AVISO: faltan $((esperadas - registradas)) migraciones por aplicar; el próximo arranque las aplicará."
    elif [ "$registradas" -gt "$esperadas" ]; then
      echo "[respaldo] AVISO: la base tiene MÁS migraciones que este código: no despliegues una versión anterior sin revisar." >&2
    fi
  fi

  # El índice de 0114: si existe, ya no puede haber dos sellos 'earned' por venta.
  indice="$(docker exec "$name" psql -U postgres -tAc "select count(*) from pg_indexes where indexname = 'loyalty_transaction_sale_earned_uq'")"
  if [ "$indice" = "1" ]; then
    echo "[respaldo] índice loyalty_transaction_sale_earned_uq (0114): presente"
  else
    dup="$(docker exec "$name" psql -U postgres -tAc "select count(*) from (select 1 from loyalty_transaction where type = 'earned' and sale_id is not null group by sale_id having count(*) > 1) d" 2>/dev/null || echo "?")"
    echo "[respaldo] índice loyalty_transaction_sale_earned_uq (0114): AUSENTE; ventas con sello duplicado: $dup (debe ser 0 antes de migrar)"
    case "$dup" in
      0 | "?") ;;
      *)
        echo "[respaldo] ALERTA: con duplicados, la migración 0114 FALLARÁ. Resuélvelos a mano (revisando cada tarjeta) antes de desplegar." >&2
        exit 2
        ;;
    esac
  fi
}

case "${1:-}" in
  respaldar) shift && respaldar "$@" ;;
  ensayar) shift && ensayar "$@" ;;
  *) fail "uso: db-respaldo.sh respaldar [carpeta] | ensayar <archivo.dump | archivo.dir.tar.gz>" ;;
esac
