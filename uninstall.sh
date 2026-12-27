#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mike Schwarz. Licensed under the Apache License, Version 2.0; see LICENSE beside this package.
#
# Remove the OpenRig window from the Herdr app: the layout, theme and mod that install.sh added, and OpenRig's keys
# if install.sh added them. Switch to another layout first (ctrl-shift-l). Nothing changes in OpenRig: answered asks
# stay answered, and open ones stay in Needs you.
#   sh uninstall.sh            # only removes an install that install.sh recorded
#   sh uninstall.sh --force    # also removes layouts/openrig.json, themes/openrig.json and mods/openrig without a record
set -eu
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
rec=$home/mods/openrig/.openrig-install
force=no; [ "${1:-}" = "--force" ] && force=yes
if [ ! -f "$rec" ] && [ $force = no ]; then
  echo "No record of an OpenRig install in $home (expected $rec). If you installed it by hand, rerun with --force." >&2; exit 1
fi
keys=$(sed -n 's/^keys=//p' "$rec" 2>/dev/null || true)
rm -rf "$home/mods/openrig" && rm -f "$home/layouts/openrig.json" "$home/themes/openrig.json"
echo "Removed the OpenRig layout, theme and mod from $home"
if [ "$keys" = created ] || [ "$keys" = merged ]; then
  python3 -I - "$home/keys.json" <<'PY' && echo "Removed OpenRig's keys from $home/keys.json"
import json, os, sys
p = sys.argv[1]
if not os.path.exists(p): sys.exit(0)
k = json.load(open(p)); k.pop("layout:openrig", None)
if k: json.dump(k, open(p, "w"), indent=2)
else: os.remove(p)
PY
fi
echo "If Herdr still shows it, switch layouts (ctrl-shift-l) or restart the app."
