#!/bin/sh
set -eu

case "${1:-}" in
  web) set -- node dist/server/web.js ;;
  worker) set -- node dist/server/worker.js ;;
  migrate) set -- node dist/server/migrate.js ;;
  admin) shift; set -- node dist/server/admin.js "$@" ;;
esac

exec "$@"
