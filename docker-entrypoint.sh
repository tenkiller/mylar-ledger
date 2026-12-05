#!/bin/sh
# Starts as root only to make the data volume writable (Fly mounts volumes root-owned), then
# drops to the unprivileged `node` user before running the server.
set -eu

if [ "$(id -u)" != 0 ]; then
  exec "$@"
fi

DB_PATH="${DB_PATH:-/data/mylar.sqlite}"
DATA_DIR="$(dirname "$DB_PATH")"
mkdir -p "$DATA_DIR"

if [ "$(stat -c %u "$DATA_DIR")" != "$(id -u node)" ]; then
  chown -R node:node "$DATA_DIR"
fi

REPLICATION=0

if [ -n "${BUCKET_NAME:-}" ]; then
  REPLICATION=1
elif [ -n "${FLY_APP_NAME:-}" ]; then
  echo "Replication BUCKET_NAME not set."
  exit 1
fi

CONFIG="${LITESTREAM_CONFIG:-/etc/litestream.yml}"

as_node() {
  setpriv --reuid=node --regid=node --init-groups -- "$@"
}

# Restore only when there is no local database. Restore into a scratch file and rename it into
# place, so a failed or interrupted restore can never leave a partial database at DB_PATH. A
# failure aborts the boot: starting on an empty database would let replication overwrite the good
# replica.
if [ -f "$DB_PATH" ]; then
  echo "Database exists, skipping restore."
elif [ "$REPLICATION" = 1 ]; then
  RESTORED="$DB_PATH.restore"
  rm -f "$RESTORED" "$RESTORED-wal" "$RESTORED-shm"
  if ! as_node litestream restore -config "$CONFIG" -if-replica-exists -o "$RESTORED" "$DB_PATH"; then
    rm -f "$RESTORED" "$RESTORED-wal" "$RESTORED-shm"
    echo "Restore from replica failed; refusing to start."
    exit 1
  fi

  if [ -f "$RESTORED" ]; then
    echo "Restored from replica."
    rm -f "$RESTORED-wal" "$RESTORED-shm"
    mv "$RESTORED" "$DB_PATH"
  else
    echo "No replica found."
  fi
fi

# Litestream supervises the server: it forwards SIGTERM, then does a final sync. -exec takes one
# string that Litestream splits shell-style, so each argument is single-quoted to keep spaces and
# quotes intact.
shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

if [ "$REPLICATION" = 1 ]; then
  EXEC=""
  for arg in "$@"; do
    EXEC="$EXEC $(shell_quote "$arg")"
  done
  set -- litestream replicate -config "$CONFIG" -exec "$EXEC"
fi
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
