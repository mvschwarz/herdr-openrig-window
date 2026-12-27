# OpenRig

Your OpenRig agent team in the Herdr window. A left rail switches between **Needs you** (what your agents are asking you, answered in place), **Agents** (who's working, who's idle, one click to open any agent's terminal), **Work** (what's in progress and what finished, with results) and **Terminals** (Herdr's own tabs). It reads your local OpenRig daemon live, records your answers there, and badges the Dock when an agent needs you.

![OpenRig](preview.png)

## What you see

- **Left rail, 76 px, `chrome`:** its top 64 px stay clear for the macOS window buttons, then four places, each an icon (20 px) over a label (11.5 px): Needs you (bell), Agents (bot), Work (list-checks), Terminals (terminal).
  - The current one has a `raised` background.
  - Needs you carries an orange count badge (`blocked`) while anything waits.
  - "live" or "offline" sits at the foot.
- **Top bar, 52 px, one centred line:** OpenRig's O app icon (`icons/openrig-app-icon.svg`, full colour, 24 px, its left edge in line with the side list), the OPENRIG wordmark (`icons/openrig-wordmark.svg`, 80×13, tinted to the text colour), a chevron and the team's name (or "N teams"), then two pills on the right: a green dot plus "This Mac" (red "Can't reach OpenRig" when the daemon doesn't answer), and "You: <name>".
- **The main stack** (`or-main`) shows one place at a time. Each place has a 232 px side list when it has something to filter, then a title (28 px), a one-line summary, and cards on `surface` with 8 px corners and 16 px padding. Spacing: the side list and the page both start 24 px down (12 and 32 px side padding); buttons, pills and the answer box are all 32 px high.
- **Needs you:**
  - **Each card:** a kind chip, "Decide" (orange) or "To do" (grey); "<agent> asked you · <time>"; the title (17 px); the question; the first line of the agent's note.
  - **Its answers:** the options as buttons, the recommended one first and orange, marked "(recommended)"; To do cards have an orange **Approve**.
  - **A reply line** on every card ("Or answer in your own words…") with a Send button.
  - **After answering,** the card stays where it was with a green "Answered" chip and "<your words> · just now. <agent> carries on." History lists what you answered here.
- **Agents:**
  - **Each row:** a status dot (green idle, pulsing `working`, orange needs you, grey stopped or unknown); the name (15 px, bold); a meta line "<Claude Code | Codex | Terminal> · <team> · this Mac"; a preview line ("Asked you 1 thing" in orange, "Working on: <task>", or "Ready. Ask it for anything."); the state in words; and "Open terminal ›" on the right.
  - **Agents that joined from Rex or Herdr** sit in their own group, marked "Activity unknown · Runs elsewhere".
  - **OpenRig's own agents** fold into one quiet line at the foot.
- **Work:** "In progress · N", then "Done · latest N". Each row shows the task, who asked whom (or "<agent>'s own task"), the result once for finished work, a state chip (Needs you, In progress, Waiting, Done), with people shown by name rather than by handle and how long ago.

## How it behaves

- **The daemon is read every 2.5 s.** A new ask raises a native notification with a sound, the Dock badge and the window title ("OpenRig · 2 need you"). Clicking the notification opens Needs you.
- **Clicking an option, Approve or Send** records the answer through the daemon at once, and the asking agent gets your words. "Sending…" shows while it records. If it fails, the card says why and keeps your words.
- **Clicking an agent** opens its terminal as a Herdr tab, in a space called "OpenRig", running the agent's own tmux attach, and switches to Terminals. Clicking again returns to that tab.
- **Clicking a work row** goes to Needs you if it's yours, or otherwise opens that agent's terminal.
- **Keys** (`keys.json`, section `layout:openrig`): ctrl-j / ctrl-k move an orange selection through asks or agents; ctrl-enter answers the selected ask with its recommended option (or Approve); ctrl-o opens the selected agent's terminal; ctrl-1 to ctrl-4 switch places. The mod reads them with `nextCommand()` as `openrig.next|prev|pick|open`.
- **Filters** (Everyone, Needs you, Working, Idle, Activity unknown; Everything, Needs you) appear only from 10 items.

## Built from

- **The layout** `layouts/openrig.json`: a `row` with `titlebar: "none"`, theme `openrig`, `Helvetica Neue` UI and `JetBrains Mono` terminal fonts.
  - **The rail block,** 76 px, with the id `sidebar` (Herdr's tabs bar then knows the window buttons sit over the rail and starts flush): mod `openrig` with props `{part: "rail"}`.
  - **A column:** the top block (52 px, `{part: "top"}`), then a `stack` with id `or-main` and the children `needs`, `agents`, `work` (mod `openrig` with `part` set to each) and `terminals` (Herdr's own tabs and panes).
  - **Every `openrig` block** carries `{daemon, person, personName}`.
- **The theme** `themes/openrig.json`: OpenRig's colours (`#111210` canvas, `#191b18` surface, `#ff943d` accent, `#e2c27a` blocked).
- **The mod** `mods/openrig/main.js`: one View whose `part` prop picks what it draws.
  - **It uses** gpui-kit `div`/`svg`; gpui-base `v_flex`/`h_flex`/`InputState`/`Input`; and herdr `props`, `theme`, `run`, `layout`, `spaces`, `setBadge`, `setWindowTitle`, `notify`, `playSound`, `checking`.
  - **Commands:** `layout.select`, `tab.select`, `tab.new`, `space.new`.
  - **Network:** it **reaches the network** (only the daemon URL in props). Reads: `/api/ps`, `/api/rigs/:id/nodes`, `/api/attention?view=<person>&kind=action`, `/api/queue/:id`, `/api/queue/list`. Its one write is `POST /api/mission-control/action`.
  - **It runs programs** as Herdr terminals (`sh -c "exec <tmux attach>"`), and runs `rig host list`, `rig ps --host` and `rig queue list --host` with Herdr's `exec` to read other machines, and `rig queue update --host` to answer there.
- **Icons:** Lucide (`bell`, `bot`, `list-checks`, `terminal`, `chevron-right`, `x`) and OpenRig's app icon and wordmark, in `mods/openrig/icons/`.

## Watch out

- **Answer inputs (`InputState`)** must be made in `init` or in an event or timer handler, never in `render`. The mod makes one per ask on each poll.
- **Long lines don't truncate** inside a scrolling column; the mod clips text itself (90 and 105 characters).
- **A fresh Herdr home shows the welcome tour** over any layout until the person clicks through it.
- **It needs an OpenRig daemon** (Core 0.8.2 and 0.8.4 tested; 0.7.32 earlier) at the props URL, and a registered OpenRig person for Needs you, given as a full address on 0.8.x (`pat@external`; a bare 0.7.x name still works). Without a person, Needs you says so.
- **Terminals open through the agent's own tmux attach,** on the machine the daemon runs on. Agents attached from Rex or Herdr have no tmux session here, so they don't open.

## Done when

- `herdr-app check mods/openrig` passes, and `herdr-app status` shows no errors with the layout on.
- With an ask waiting for the person, Needs you shows it with its options. Clicking one makes the card show "Answered", and the daemon's row is `done` with a reply row to the asking agent.
- Typing in a To do card's reply line and pressing Send records those words, which reach the agent as a reply row.
- Clicking a running agent opens a tab named after it in the "OpenRig" space, showing that agent's live terminal.
- Work shows In progress and Done, and a finished row shows its result.
