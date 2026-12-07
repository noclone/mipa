#!/bin/sh
set -eu

install="${XDG_DATA_HOME:-$HOME/.local/share}/mipa"

cat <<EOF2
abi <abi/5.0>,
include <tunables/global>

profile mipa "$install/versions/*/mipa" flags=(unconfined) {
  userns,
  @{exec_path} mr,

  include if exists <local/mipa>
}
EOF2
