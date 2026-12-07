#!/bin/sh
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
electron="$root/node_modules/electron/dist/electron"

cat <<EOF
abi <abi/5.0>,
include <tunables/global>

profile mipa-electron-dev "$electron" flags=(unconfined) {
  userns,
  @{exec_path} mr,

  include if exists <local/mipa-electron-dev>
}
EOF
