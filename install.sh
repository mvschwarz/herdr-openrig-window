#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mike Schwarz. Licensed under the Apache License, Version 2.0; see LICENSE beside this package.
#
# Install the OpenRig window (0.3.0) into the Herdr app (herdr-app 0.1.21 or later). Never overwrites: it stops if a
# name is taken.
#   sh install.sh --person <your OpenRig person, e.g. pat@external> [--name "Your Name"] [--daemon http://127.0.0.1:7433]
# Then: herdr-app check <home>/mods/openrig && herdr-app do layout.switch --name openrig   (ctrl-shift-l switches back)
# sh uninstall.sh removes everything this added.
set -eu
VERSION=0.5.2
here=$(cd "$(dirname "$0")" && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
daemon=http://127.0.0.1:7433; person=""; name=""
while [ $# -gt 0 ]; do case "$1" in
  --daemon) daemon=$2; shift 2;; --person) person=$2; shift 2;; --name) name=$2; shift 2;;
  *) echo "unknown option $1" >&2; exit 2;; esac; done
[ -n "$person" ] || { echo "Give --person: the OpenRig person whose asks this window shows, e.g. pat@external (rig gateway participants lists them)." >&2; exit 2; }
[ -n "$name" ] || name=${person%%@*}
command -v python3 >/dev/null || { echo "python3 is needed to write the layout" >&2; exit 1; }
for f in layouts/openrig.json themes/openrig.json mods/openrig; do
  [ -e "$home/$f" ] && { echo "$home/$f already exists; run uninstall.sh, or remove or rename it first (nothing was changed)." >&2; exit 1; }
done
if ! curl -fsS -m 5 "$daemon/api/attention?kind=action" >/dev/null 2>&1; then
  echo "note: OpenRig didn't answer at $daemon; the window will say so until it does" >&2
fi

mkdir -p "$home/layouts" "$home/themes" "$home/mods"
cp -R "$here/mods/openrig" "$home/mods/openrig"
cp "$here/themes/openrig.json" "$home/themes/openrig.json"
keys=$(python3 -I - "$here" "$home" "$daemon" "$person" "$name" <<'PY'
import json, os, sys
here, home, daemon, person, name = sys.argv[1:6]
lay = json.load(open(os.path.join(here, "layouts", "openrig.json")))
def walk(n):
    if isinstance(n, dict):
        p = n.get("props")
        if isinstance(p, dict) and "part" in p: p.update(daemon=daemon, person=person, personName=name)
        for v in n.values(): walk(v)
    elif isinstance(n, list):
        for v in n: walk(v)
walk(lay)
json.dump(lay, open(os.path.join(home, "layouts", "openrig.json"), "w"), indent=2)
ours = json.load(open(os.path.join(here, "keys.json")))
kp = os.path.join(home, "keys.json")
if not os.path.exists(kp):
    json.dump(ours, open(kp, "w"), indent=2); print("created")
else:
    try: mine = json.load(open(kp))
    except ValueError: print("unreadable"); sys.exit(0)
    if "layout:openrig" in mine: print("kept")
    else:
        mine["layout:openrig"] = ours["layout:openrig"]; json.dump(mine, open(kp, "w"), indent=2); print("merged")
PY
)
printf 'version=%s\nkeys=%s\n' "$VERSION" "$keys" > "$home/mods/openrig/.openrig-install"
case $keys in
  created|merged) echo "Added OpenRig's keys to $home/keys.json (ctrl-j/ctrl-k move, ctrl-enter answers with the recommended option, ctrl-o opens a terminal, ctrl-1..4 switch places).";;
  kept) echo "Your keys.json already has a layout:openrig section; it was left as it was.";;
  *) echo "Your keys.json couldn't be read as JSON, so it was left as it was. To add OpenRig's keys, copy the \"layout:openrig\" section of $here/keys.json into it.";;
esac
echo "Installed the OpenRig window $VERSION in $home for $person ($daemon)."
echo "Next: herdr-app check $home/mods/openrig && herdr-app do layout.switch --name openrig"
echo "It reads your OpenRig daemon at $daemon, records your answers there, and opens agent terminals with tmux."
