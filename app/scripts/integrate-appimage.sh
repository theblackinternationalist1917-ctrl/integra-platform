#!/bin/sh
# Explicit per-user desktop integration; no sudo, no system Python, no automatic app launch.
set -eu
if [ "$#" -ne 1 ]; then echo 'Usage: sh integrate-appimage.sh /absolute/path/Integra.AppImage' >&2; exit 2; fi
image=$(readlink -f "$1")
if [ ! -f "$image" ] || [ ! -x "$image" ]; then echo 'The AppImage must exist and be executable (chmod +x).' >&2; exit 1; fi
case "$image" in *'
'*) echo 'AppImage paths cannot contain newlines.' >&2; exit 1;; esac
data=${XDG_DATA_HOME:-$HOME/.local/share}
case "$data" in /*) ;; *) data=$HOME/.local/share;; esac
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT HUP INT TERM
(cd "$work" && "$image" --appimage-extract 'usr/share/icons/hicolor/*/apps/integra.png' >/dev/null)
mkdir -p "$data/applications" "$data/mime/packages" "$data/icons/hicolor"
cp -R "$work/squashfs-root/usr/share/icons/hicolor/." "$data/icons/hicolor/"
# Desktop Entry string unescaping happens before Exec argument unescaping.
escaped=$(printf '%s' "$image" | sed 's/\\/\\\\\\\\/g;s/"/\\\\"/g;s/\$/\\\\$/g;s/`/\\\\`/g;s/%/%%/g')
cat > "$data/applications/integra.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Integra
Comment=A markdown vault with a careful assistant
Exec="$escaped" %U
Icon=integra
Terminal=false
Categories=Office;
StartupWMClass=Integra
MimeType=x-scheme-handler/integra;application/x-integra-plan;
EOF
cat > "$data/mime/packages/integra.xml" <<'EOF'
<?xml version="1.0"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-integra-plan">
    <comment>Integra plan</comment><glob pattern="*.integraplan"/>
  </mime-type>
</mime-info>
EOF
update-mime-database "$data/mime"
update-desktop-database "$data/applications"
xdg-mime default integra.desktop x-scheme-handler/integra
xdg-mime default integra.desktop application/x-integra-plan
echo "Installed desktop integration for $image. Run this command again if you move or replace it at a new path."
