![OpenRig](banner.png)

# OpenRig for the Herdr app

A Herdr layout that brings your [OpenRig](https://openrig.dev) team into the Herdr Mac app. OpenRig runs a team of coding agents (Claude Code, Codex and others) that hand work to each other. This layout shows that team inside Herdr:

Version **0.5.2** · Apache-2.0 · a native Herdr mod (no web view)

Your OpenRig agent team in the Herdr app's window:

- **Needs you:** your agents' questions, answered in place by picking an option or in your own words. Questions to
  you from agents on your daemon's other machines are listed too, with their machine, and answered the same way.
- **Agents:** who's working and who's idle; one click opens any agent's terminal as a Herdr tab. Agents on your
  daemon's other machines (`rig host list`) are listed too, each with its machine, state and attention.
- **Work:** what's in progress and what finished, with results.
- **Terminals:** Herdr's own tabs.

A new ask raises a notification, badges the Dock and titles the window ("OpenRig · 2 need you").

![The OpenRig layout in Herdr](preview.png)

## What you need

| | Tested | Notes |
|---|---|---|
| Herdr app | **0.1.21** (macOS) | The mod uses Herdr's layout, mod and command APIs. |
| OpenRig | Core **0.8.2** and **0.8.4** | A daemon the Mac can reach (default `http://127.0.0.1:7433`), and you registered as an OpenRig person (`rig gateway participants` lists them). |
| Python 3 | any | Only the installer uses it. |

## Install

```sh
git clone https://github.com/mvschwarz/herdr-openrig-window
cd herdr-openrig-window
```


```sh
sh install.sh --person you@external --name "Your Name"                         # daemon at the default address
sh install.sh --person you@external --name "Your Name" --daemon http://127.0.0.1:7433
herdr-app check ~/.config/herdr-app/mods/openrig && herdr-app do layout.switch --name openrig
```

- On OpenRig 0.8.x, give your person as the full address (`pat@external`). A bare 0.7.x name (`pat`) still works.
- The installer adds `layouts/openrig.json`, `themes/openrig.json` and `mods/openrig/` to your Herdr home
  (`$HERDR_APP_HOME`, default `~/.config/herdr-app`). It **never overwrites**: if one of those names is taken, it stops
  and changes nothing.
- It adds OpenRig's keys as a `layout:openrig` section of `keys.json`, creating the file if you have none. Your own
  bindings stay as they are. If `keys.json` isn't plain JSON, it's left alone and the installer says what to copy.
- **ctrl-shift-l** switches back to your own layout at any time.
- A Herdr agent can also install it from `RECIPE.md`, as Herdr's guide describes for gallery layouts.

To change the person or the daemon address, uninstall, then install again.

## Use

- **Click** an option, **Approve**, or type in a card's reply line and press **Send** (or Return). The card keeps
  showing what you answered, and History lists your answers from this window.
- **Keys** (in the OpenRig layout): **ctrl-j / ctrl-k** move the selection; **ctrl-enter** answers the selected ask with
  its recommended option (or Approve); **ctrl-o** opens the selected agent's terminal; **ctrl-1** to **ctrl-4** switch
  between Needs you, Agents, Work and Terminals.

An answer goes to the daemon the same way an answer in Studio does, and the agent that asked continues from it.

## Uninstall

```sh
sh uninstall.sh
```

Switch to another layout first (ctrl-shift-l). This removes the layout, theme and mod, and OpenRig's keys if the
installer added them. It only removes an install the installer recorded; for a hand install, use
`sh uninstall.sh --force`. Nothing changes in OpenRig: answered asks stay answered, and open ones stay in Needs you.

## Self-test

```sh
node selftest/selftest.mjs                                 # the daemon `rig config get daemon.port` names, else :7433
OPENRIG_URL=http://127.0.0.1:7433 node selftest/selftest.mjs
```

It runs the real `mods/openrig/main.js` under Node (18 or later) with stand-ins for Herdr's modules, against your local
OpenRig daemon, on any OS. It adds a throwaway OpenRig person, sends it a Decide ask and a To do ask, then checks
that the window loads them, badges and titles the window, answers the first with ctrl-enter's command and the second
with typed words, and that the daemon recorded both. It also draws every place. For other machines it registers two
throwaway hosts and removes them at the end: a stand-in that passes reads to your daemon, and one that never answers.
It checks the mod reads them with `rig`, the stand-in's seats show with its name, the silent one shows "not reachable",
reads are cached for 30 seconds, and once the stand-in stops it shows "not reachable" with when it was last seen. Hosts
already registered are read and listed too. In Needs you it puts two asks on the stand-in, checks they show with its
name, answers one through `rig` and checks the row is done with that answer, recorded as the person; a second answer to
the same ask is refused with the host's words; and an answer to the stopped stand-in says "not reachable" and records
nothing. With `HERDR_SELFTEST_REAL_HOST=<host id>` (and `HERDR_SELFTEST_REAL_PERSON`, default `owner@external`) it also
puts one labeled test ask on that real host and answers it from the window; that answered row stays there. It also checks the mod never calls `setTimeout`, which throws in the Herdr
app. The person, its asks and their answer
receipts are removed afterwards. It needs `rig` on PATH. It doesn't run the Herdr app itself: on a Mac, also run
`herdr-app check ~/.config/herdr-app/mods/openrig`.

## Limits

- It **polls** the daemon every 2.5 seconds; there's no daemon push to mods.
- **One person per window.**
- **Other machines** are read with the `rig` CLI on the Mac (Herdr's `exec`, so the CLI's own sign-in for each host
  is used): `rig host list --json` every 5 minutes, then `rig ps --nodes --host <id> -A --json` per host every
  30 seconds at most, with an 8-second limit. A machine that doesn't answer shows "not reachable" and when it was last
  seen, never its old seats. A machine that refuses (403, for example) is listed with its reason and asked again only
  every 5 minutes. Their terminals don't open here. The mod finds `rig` through a login shell. If the app can't find
  it, add `"rig": "/full/path/to/rig"` to the Agents and Needs you parts' props in `layouts/openrig.json`. Set it also on a Mac with
  more than one OpenRig install, so the window reads the daemon you use.
- **Questions on other machines** are read the same way (`rig queue list --host <id> --destination <you> --state
  pending,in-progress --full -o json`) and answered with `rig queue update <id> --host <id> --expect-state <state read>
  --state done --closure-reason no-follow-on --resolution "<you> answered from the Herdr window: <answer>"`, run as you
  (`OPENRIG_SESSION_NAME=<you>`, outside any seat). That machine records it as `<you>@<this machine's host id>`. The
  card says what happened: sent, refused (in the host's words, for example already answered), not reachable (nothing
  recorded), or not confirmed (no answer in 20 seconds; check before answering again). **The asking agent gets your
  answer as the row's resolution text, not as a structured choice:** the CLI has no remote form of the structured
  answer yet (`rig queue relay-answer` has no `--host`). Questions on other machines don't badge the Dock or notify.
  The person is passed to `rig` as `OPENRIG_SESSION_NAME`, so a `"rig"` wrapper must pass that variable through.
- **Cards hold still.** A question answered or withdrawn elsewhere keeps its place and height for 5 seconds,
  greyed, with nothing to click; an answered card stays where it was, new questions join at the end, and clicks (and ctrl-enter) are ignored
  for 1 second after any card moves, so a click can't land on a different question than the one you were reading.
- **Terminals open with the agent's own tmux attach**, on the machine the daemon runs on. Agents that joined from Rex
  or another app have no terminal here.
- **A fresh Herdr home shows Herdr's welcome tour** over any layout until you click through it.

## How it works

`layouts/openrig.json` places one mod, `mods/openrig/main.js`, several times; each copy's `part` prop picks what it
draws (rail, top bar, Needs you, Agents, Work). It reads `/api/ps`, `/api/rigs/:id/nodes`,
`/api/attention?view=<person>&kind=action`, `/api/queue/:id` and `/api/queue/list`, and its one write is
`POST /api/mission-control/action`. Other machines come from `rig host list`, `rig ps --nodes --host <id> -A` and
`rig queue list --host <id>`, and an answer there is `rig queue update --host <id>`, all run with Herdr's `exec`. Terminals run as Herdr tabs through `tab.new`.
