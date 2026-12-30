#!/bin/sh
# Ajusta permisos de los volúmenes persistentes (creados originalmente como
# root) y ejecuta la aplicación con el usuario sin privilegios `appuser`.
set -e
if [ "$(id -u)" = "0" ]; then
    chown -R appuser:appuser /app/uploads /backups 2>/dev/null || true
    exec gosu appuser "$@"
fi
exec "$@"
