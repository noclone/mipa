#!/bin/sh
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
data="${XDG_DATA_HOME:-$HOME/.local/share}"
install="$data/mipa"
latest=$(cat "$install/latest" 2>/dev/null || true)

if [ -z "$latest" ] || [ ! -x "$install/versions/$latest/mipa" ]; then
  echo "No packaged version yet: run task release first." >&2
  exit 1
fi

if [ ! -e "$install/current" ]; then
  ln -s "versions/$latest" "$install/current.tmp"
  mv -T "$install/current.tmp" "$install/current"
  echo "Activated $latest"
fi

for size in 16 24 32 48 64 128 256 512; do
  mkdir -p "$data/icons/hicolor/${size}x${size}/apps"
  cp "$root/apps/desktop/build/icons/${size}x${size}.png" "$data/icons/hicolor/${size}x${size}/apps/mipa.png"
done
mkdir -p "$data/icons/hicolor/scalable/apps" "$data/applications"
cp "$root/apps/desktop/build/icon.svg" "$data/icons/hicolor/scalable/apps/mipa.svg"

cat > "$data/applications/mipa.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=mipa
Comment=An IDE for working with coding agents
Exec=$install/current/mipa %U
Icon=mipa
Terminal=false
Categories=Development;IDE;
StartupWMClass=mipa
DESKTOP

update-desktop-database "$data/applications" 2>/dev/null || true
gtk-update-icon-cache -q -t "$data/icons/hicolor" 2>/dev/null || true
echo "Installed the mipa launcher and icon in $data"
