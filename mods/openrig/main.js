// SPDX-License-Identifier: Apache-2.0
// OpenRig window for the Herdr app, version 0.5.2. Tested with herdr-app 0.1.21 and OpenRig Core 0.8.2 and 0.8.4.
// OpenRig in the Herdr app: Needs you, Agents, Work and Terminals, drawn natively from the local OpenRig daemon.
// One mod, several parts: layouts/openrig.json places a copy per part with props { part, daemon, person, personName }.
//
// Reads:  /api/ps, /api/rigs/:id/nodes, /api/attention?view=<person>&kind=action, /api/queue/:id, /api/queue/list.
//         Agents also lists seats on the daemon's other machines, through the rig CLI (herdr's exec, so the CLI's own sign-in
//         is used and the mod never holds a token): `rig host list --json` every 5 min, `rig ps --nodes --host <id> -A --json`
//         per host every 30 s at most, 8 s each. props.rig names the rig command if it isn't on the app's PATH.
//         Needs you also lists the person's open asks on those machines the same way: `rig queue list --host <id>
//         --destination <person> --state pending,in-progress --full -o json`.
// Writes: only POST /api/mission-control/action (the daemon's answer/approve route): a choice (questionId + optionId),
//         the person's own words (decision), or approve, with expectedRevision and an operationId, as Studio does.
//         An ask on another machine is answered through the CLI as the person: `rig queue update <id> --host <id>
//         --expect-state <state read> --state done --closure-reason no-follow-on --resolution "<who> answered …: <words>"`.
//         The CLI has no remote structured answer yet, so the asker reads the answer as the row's resolution.
// Terminals: a seat opens in one click as a Herdr tab in the "OpenRig" space, running the seat's own tmux attach.
// OpenRig Inc. Licensed under Apache-2.0.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, run, exec, layout, spaces, setBadge, setWindowTitle, notify, checking, playSound, nextCommand } from "herdr";

const POLL_MS = 2500;
const MONO = "Menlo";
const FILTER_AT = 10;  // Work and Agents show filters only from this many items (as Studio does)
const REMOTE_MS = 30000, HOSTS_MS = 300000, REMOTE_WAIT_MS = 8000;  // other machines: read at most this often, wait this long
const REMOTE_ANSWER_MS = 20000;
// Needs you: a card that leaves keeps its place this long as a line you can't click, and clicks are ignored this long after
// any card moves, so a click never lands on a different ask than the one the person was reading.
const GONE_MS = 5000, SETTLE_MS = 1000;  // an answer to another machine: wait this long before calling it not confirmed

// ---------- small helpers ----------
function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
}
const shown = () => find(layout(), "or-main")?.active ?? "needs";
const go = (child) => run("layout.select", { stack: "or-main", child });
const short = (s) => (typeof s === "string" ? s.split("@")[0] : "?");
const firstLine = (s) => (typeof s === "string" ? s.split("\n").map((l) => l.trim()).find(Boolean) ?? "" : "");
const plain = (s) => firstLine(s).replace(/[*_`#>]+/g, "").replace(/\s+/g, " ");
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
function ago(ts) {
  const t = typeof ts === "number" ? ts : Date.parse(ts ?? "");
  if (!Number.isFinite(t)) return "";
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}
async function getJson(base, path) {
  const r = await fetch(base + path);
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r.json();
}
// Run the rig CLI through Herdr's exec and parse its JSON. exec's timeout ends a host that doesn't answer (Herdr has no setTimeout).
async function rigJson(bin, args, ms) {
  let r;
  try { r = await exec(bin, args, { timeout: ms }); }
  catch (e) { throw new Error(/took longer|time/i.test(String(e?.message ?? e)) ? `no answer in ${ms / 1000} s` : String(e?.message ?? e)); }
  const out = typeof r === "string" ? r : String(r?.stdout ?? r?.output ?? "");
  const code = typeof r === "object" && r ? (r.code ?? r.exitCode ?? r.status ?? 0) : 0;
  let j = null; try { j = JSON.parse(out); } catch { /* not JSON: report the first line below */ }
  // rig's refusals: {ok:false, error:{code, outcome, message}} or {error:"<code>", message} with a failing exit.
  if (j && (j.ok === false || (code !== 0 && code !== 3 && j.error))) {
    const o = j.error && typeof j.error === "object" ? j.error : { code: j.error ?? j.failedStep ?? "refused", message: j.message };
    throw Object.assign(new Error(clip([o.code, o.message].filter(Boolean).map((x) => String(x).split("\n")[0]).join(": "), 200)), { code: o.code, outcome: o.outcome });
  }
  if (j && (code === 0 || code === 3)) return j;   // 3: some of that host's rigs couldn't be read; the rest is shown
  const why = (out + "\n" + String(r?.stderr ?? "")).split("\n").map((l) => l.trim()).find(Boolean);
  throw new Error(r?.timedOut || r?.killed ? `no answer in ${ms / 1000} s` : clip(why ?? `rig exited ${code}`, 120));
}
const list = (j) => (Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : []);
const opId = () => `herdr-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
const RUNTIME = { "claude-code": "Claude Code", codex: "Codex", terminal: "Terminal", pi: "Pi", opencode: "OpenCode", hermes: "Hermes" };
const runtimeWord = (r) => RUNTIME[r] ?? (r ? r[0].toUpperCase() + r.slice(1) : "Agent");
// Core's own housekeeping rows never show as work for a person (Studio hides them too).
const isSystemRow = (r) => /^(Stuck sweep|Checked on |Custody not checked|STUCK SWEEP|Wake escalation)/i.test(r?.summary ?? "")
  || /\(information only\)/i.test(r?.summary ?? "") || /^daemon@/.test(r?.sourceSession ?? "") || r?.sourceSession === "daemon";

// A seat's state in plain words, and its colour.
function seatState(n, t) {
  if (n.attachmentType && n.attachmentType !== "tmux") return { word: "Activity unknown", key: "unknown", color: t.idle };
  if (n.sessionStatus && n.sessionStatus !== "running") return { word: "Stopped", key: "stopped", color: t.idle };
  if (n.activityState?.needsInput?.count > 0 || n.needsAttention) return { word: "Needs you", key: "need", color: t.blocked };
  const d = n.activityState?.display ?? n.agentActivity?.state ?? "unknown";
  if (d === "working" || d === "active") return { word: "Working", key: "working", color: t.working };
  if (d === "idle") return { word: "Idle", key: "idle", color: t.done };
  return { word: "Activity unknown", key: "unknown", color: t.idle };
}
// A work row's state in plain words.
function rowWords(r, me) {
  if (r.state === "done") return { word: "Done", color: "done" };
  if (r.destinationSession === me) return { word: "Needs you", color: "blocked" };
  if (r.state === "in-progress") return { word: "In progress", color: "working" };
  if (r.state === "blocked") return { word: "Waiting", color: "blocked" };
  if (r.state === "pending") return { word: "Waiting", color: "muted" };
  return { word: String(r.state ?? ""), color: "muted" };
}

// Open (or return to) a seat's terminal as a Herdr tab in the "OpenRig" space, then show Terminals.
async function openSeat(n) {
  const session = n.canonicalSessionName;
  const attach = typeof n.tmuxAttachCommand === "string" && n.tmuxAttachCommand ? n.tmuxAttachCommand : `tmux attach -t ${session}`;
  const argv = ["sh", "-c", `unset TMUX; exec ${attach}`];
  const space = spaces().find((s) => s.name === "OpenRig");
  const tab = space?.tabs?.find((x) => x.name === short(session));
  if (tab) await run("tab.select", { id: tab.id });
  else if (space) await run("tab.new", { space: space.id, name: short(session), argv });
  else await run("space.new", { name: "OpenRig", tab: short(session), argv });
  go("terminals");
}

export default class OpenRig extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.part = p.part ?? "needs";
    this.rigBin = p.rig ?? null;  // the rig command; found once through a login shell when not set
    this.base = p.daemon ?? "http://127.0.0.1:7433";
    this.person = p.person ?? null;
    // Core 0.8.x people are already full addresses (pat@external); 0.7.x used a bare name (pat).
    this.me = this.person ? (this.person.includes("@") ? this.person : `${this.person}@external`) : null;
    this.personName = p.personName ?? this.person ?? "you";
    this.d = { ok: null, err: null, rigs: [], nodes: [], asks: [], rows: [], done: [], bodies: {}, at: null };
    this.filter = "all";
    this.history = [];     // answers recorded from this window: { qid, summary, words, asker, at }
    this.outcome = {};     // qid -> { kind: "sending" | "recorded" | "failed", words, why }
    this.inputs = {};      // qid -> { state, text, typing }
    this.seen = null;      // ask ids already announced (rail only)
    this.sel = 0;          // keyboard selection (Needs you cards, Agents rows)
    this.hosts = []; this.hostsAt = 0; this.remote = {}; this.remoteAt = 0;  // other machines (Agents and Needs you)
    this.slots = {}; this.movedAt = 0;   // Needs you: last drawn order of cards, and when it last changed (see steady)
    if (checking()) return;
    // Keyboard commands (keys.json binds them): openrig.next, openrig.prev, openrig.pick (answer the selected ask with its
    // recommended option, or Approve), openrig.open (open the selected agent's terminal). Each copy acts only when its place shows.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (shown() !== this.part) continue;
        this.command(String(c?.name ?? c ?? ""), cx);
        cx.notify();
      }
    });
    cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  input(qid) { return this.inputs[qid] ?? null; }

  makeInput(qid) {
    if (this.inputs[qid]) return;
    const box = { state: InputState.new({ placeholder: "Or answer in your own words…" }), text: "", typing: false };
    box.state.on("change", (_e, cx) => { box.text = box.state.value(); cx.notify(); });
    box.state.on("submit", (_e, cx) => { const a = [...this.d.asks, ...this.remoteAsks()].find((x) => x.qid === qid); if (a && box.text.trim()) this.answer(a, { decision: box.text.trim() }, box.text.trim(), cx); });
    box.state.on("focus", (_e, cx) => { box.typing = true; cx.notify(); });
    box.state.on("blur", (_e, cx) => { box.typing = false; cx.notify(); });
    this.inputs[qid] = box;
  }

  // The rows the keyboard moves through, in the order they're drawn.
  selectable() {
    if (this.part === "needs") return this.d.asks;
    if (this.part === "agents") return this.agentOrder ?? [];
    return [];
  }
  command(name, cx) {
    const items = this.selectable();
    const cmd = name.split(".").pop();
    if (!items.length) return;
    if (cmd === "next") this.sel = (this.sel + 1) % items.length;
    else if (cmd === "prev") this.sel = (this.sel - 1 + items.length) % items.length;
    const it = items[Math.min(this.sel, items.length - 1)];
    if (cmd === "pick" && this.part === "needs" && Date.now() - this.movedAt >= SETTLE_MS) {
      const q = (it.humanQuestions ?? [])[0];
      const rec = q && ((q.options ?? []).find((o) => o.recommended) ?? (q.options ?? [])[0]);
      if (rec) this.answer(it, { questionId: q.id, optionId: rec.id }, rec.label, cx);
      else if (it.answer?.verb === "approve") this.answer(it, { approve: true }, "Approved", cx);
    }
    if (cmd === "open" && this.part === "agents" && it) cx.spawn(async () => { await openSeat(it); });
  }

  refresh(cx) {
    if (this.part === "needs") for (const a of [...this.d.asks, ...this.remoteAsks()]) this.makeInput(a.qid);
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const need = { rail: ["asks"], top: ["rigs"], needs: ["asks"], agents: ["rigs", "nodes", "asks", "rows"], work: ["rows", "done", "rigs", "nodes"] }[this.part] ?? [];
        if (need.includes("rigs") || need.includes("nodes")) this.d.rigs = list(await getJson(this.base, "/api/ps"));
        if (need.includes("nodes")) {
          const all = [];
          for (const r of this.d.rigs) all.push(...list(await getJson(this.base, `/api/rigs/${encodeURIComponent(r.rigId)}/nodes`)).map((n) => ({ ...n, rigName: r.name })));
          this.d.nodes = all;
        }
        if (need.includes("asks") && this.person) {
          const a = await getJson(this.base, `/api/attention?view=${encodeURIComponent(this.person)}&kind=action`);
          this.d.asks = list(a).filter((x) => x.kind === "action" && typeof x.id === "string" && x.id.startsWith("queue:") && !isSystemRow(x))
            .map((x) => ({ ...x, qid: x.id.slice(6) }));
          if (this.part === "needs") for (const x of this.d.asks) {
            if (this.d.bodies[x.qid] !== undefined) continue;
            const row = await getJson(this.base, `/api/queue/${encodeURIComponent(x.qid)}`).catch(() => null);
            this.d.bodies[x.qid] = typeof row?.body === "string" ? row.body : "";
          }
        }
        if (need.includes("rows")) this.d.rows = list(await getJson(this.base, "/api/queue/list?activeOnly=1&limit=200&sort=updated")).filter((r) => !isSystemRow(r));
        if (need.includes("done")) this.d.done = list(await getJson(this.base, "/api/queue/list?state=done&limit=12&sort=updated")).filter((r) => !isSystemRow(r));
        this.d.ok = true; this.d.err = null; this.d.at = Date.now();
        if (this.part === "rail") this.announce();
        if (this.part === "agents" || (this.part === "needs" && this.me)) this.readRemote(cx);
      } catch (e) {
        this.d.ok = false; this.d.err = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  // Agents only: seats on the other machines this daemon knows. Each host keeps its last answer and when it came; a host that
  // stops answering is shown as not reachable since then, with no seats, so old states never pass for live ones.
  readRemote(cx) {
    if (this.remoteBusy || Date.now() < this.remoteAt) return;
    this.remoteBusy = true; this.remoteAt = Date.now() + REMOTE_MS;
    cx.spawn(async (cx) => {
      try {
        if (!this.rigBin) {   // an app started from Finder may lack the shell's PATH
          const r = await exec("/bin/sh", ["-lc", "command -v rig"], { timeout: 10000 }).catch(() => null);
          this.rigBin = String(typeof r === "string" ? r : r?.stdout ?? r?.output ?? "").trim().split("\n")[0] || "rig";
        }
        if (Date.now() >= this.hostsAt) {
          try { this.hosts = list(await rigJson(this.rigBin, ["host", "list", "--json"], 20000)); this.hostsAt = Date.now() + HOSTS_MS; }
          catch (e) { this.hostsErr = String(e?.message ?? e); }   // keep the hosts we know; try again next round
        }
        await Promise.all(this.hosts.map(async (h) => {
          const was = this.remote[h.id] ?? {};
          const r = { id: h.id, at: was.at, count: was.count, nodes: [], asks: [] };
          // A host that refused is asked again only with the host list, not every 30 s.
          if (was.refused && Date.now() < was.retryAt) { this.remote[h.id] = was; return; }
          try {
            if (this.part === "needs") {   // the person's open rows there; each card answers through the CLI
              const j = await rigJson(this.rigBin, ["queue", "list", "--host", h.id, "--destination", this.me, "--state", "pending,in-progress", "--full", "-o", "json"], REMOTE_WAIT_MS);
              r.asks = list(j).filter((x) => x.destinationSession === this.me && !isSystemRow(x))
                .map((x) => ({ ...x, rid: x.qitemId, qid: `${h.id}~${x.qitemId}`, host: h.id, asker: x.sourceSession, at: x.tsCreated }));
              r.count = r.asks.length;
            } else {
              const j = await rigJson(this.rigBin, ["ps", "--nodes", "--host", h.id, "-A", "--json"], REMOTE_WAIT_MS);
              r.nodes = (Array.isArray(j) ? j : list(j?.nodes ?? j)).map((n) => ({ ...n, host: h.id }));
              r.count = r.nodes.length;
            }
            r.at = Date.now();
          } catch (e) {
            r.down = String(e?.message ?? e);
            // Refused (the host answered no) is asked again only with the host list; anything else is "not reachable".
            if (/route_not_allowed|\b40[13]\b|forbidden|unauthori[sz]ed|unknown host/i.test(r.down)) { r.refused = true; r.retryAt = Date.now() + HOSTS_MS; }
          }
          this.remote[h.id] = r;
        }));
        for (const id of Object.keys(this.remote)) if (!this.hosts.some((h) => h.id === id)) delete this.remote[id];
      } catch (e) { this.hostsErr = String(e?.message ?? e); }
      finally { this.remoteBusy = false; cx.notify(); }
    });
  }

  // Rail only: the Dock badge, the window title, and a toast + sound for each new ask.
  announce() {
    const n = this.d.asks.length;
    setBadge(n ? String(n) : null);
    setWindowTitle(n ? `OpenRig · ${n} need${n === 1 ? "s" : ""} you` : "OpenRig");
    const ids = new Set(this.d.asks.map((a) => a.qid));
    if (this.seen) for (const a of this.d.asks) if (!this.seen.has(a.qid)) {
      notify({ title: `${short(a.asker)} needs you`, body: a.summary ?? "", level: "info", action: { name: "layout.select", args: { stack: "or-main", child: "needs" } } });
      playSound("blocked");
    }
    this.seen = ids;
  }

  // Record an answer: a choice, the person's own words, or an approval. The card keeps its outcome in place.
  answer(a, args, words, cx) {
    if (a.host) return this.answerRemote(a, args, words, cx);
    if (this.outcome[a.qid]?.kind === "sending") return;
    this.outcome[a.qid] = { kind: "sending", words };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const verb = args.approve ? "approve" : "answer";
        const extra = { ...args }; delete extra.approve;
        if (extra.decision && !extra.questionId && Array.isArray(a.humanQuestions) && a.humanQuestions[0]) extra.questionId = a.humanQuestions[0].id;
        const body = { verb, qitemId: a.qid, actorSession: this.me, expectedRevision: a.revision, auditNotes: { operationId: opId(), via: "herdr-app openrig mod" }, ...extra };
        const r = await fetch(this.base + "/api/mission-control/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          this.outcome[a.qid] = { kind: "recorded", words, at: Date.now(), summary: a.summary, asker: a.asker, askedAt: a.at, decide: (a.humanQuestions ?? []).length > 0, body: this.d.bodies[a.qid] };
          this.history.unshift({ qid: a.qid, summary: a.summary, words, asker: a.asker, at: Date.now() });
          if (this.inputs[a.qid]) { this.inputs[a.qid].state.set_value(""); this.inputs[a.qid].text = ""; }
        } else this.outcome[a.qid] = { kind: "failed", words, why: j?.message ?? j?.error ?? `OpenRig answered ${r.status}; nothing was recorded.` };
      } catch (e) {
        this.outcome[a.qid] = { kind: "failed", words, why: `Not confirmed: ${e?.message ?? e}. Check this card before answering again.` };
      }
      cx.notify();
      this.refresh(cx);
    });
  }

  // Needs you only: the person's open asks on other machines, as last read.
  remoteAsks() { return Object.values(this.remote).flatMap((h) => h.asks ?? []); }

  // Answer an ask on another machine through the rig CLI, as the person (the CLI's sign-in to that host; no token here).
  // The outcome says what is known: sent (the host shows the ask done), refused (with the host's words), not reachable
  // (nothing was taken), or not confirmed (no answer in time: it may have landed, so the card says to check first).
  answerRemote(a, args, words, cx) {
    if (this.outcome[a.qid]?.kind === "sending") return;
    this.outcome[a.qid] = { kind: "sending", words };
    cx.notify();
    cx.spawn(async (cx) => {
      const choice = args.optionId ? ` (question ${args.questionId}, option ${args.optionId})` : "";
      const resolution = `${this.personName} (${this.me}) answered from the Herdr window: ${words}${choice}`;
      // Outside any seat: drop a terminal's seat identity, then act as the person.
      const argv = ["-u", "TMUX", "-u", "TMUX_PANE", "-u", "OPENRIG_NODE", "-u", "OPENRIG_NODE_ID", "-u", "OPENRIG_AGENT_LOGICAL_ID",
        `OPENRIG_SESSION_NAME=${this.me}`, this.rigBin ?? "rig", "queue", "update", a.rid, "--host", a.host,
        "--expect-state", String(a.state ?? "pending"), "--state", "done", "--closure-reason", "no-follow-on", "--resolution", resolution, "--json"];
      try {
        const j = await rigJson("/usr/bin/env", argv, REMOTE_ANSWER_MS);
        if (j?.state === "done") {
          this.outcome[a.qid] = { kind: "recorded", words, at: Date.now(), summary: a.summary, asker: a.asker, askedAt: a.at, decide: (a.humanQuestions ?? []).length > 0, host: a.host };
          this.history.unshift({ qid: a.qid, summary: a.summary, words, asker: a.asker, at: Date.now(), host: a.host });
          if (this.inputs[a.qid]) { this.inputs[a.qid].state.set_value(""); this.inputs[a.qid].text = ""; }
        } else this.outcome[a.qid] = { kind: "failed", words, why: `Not confirmed: ${a.host} answered but doesn't show the ask done (${clip(String(j?.state ?? "no state"), 40)}). Check this card before answering again.` };
      } catch (e) {
        const m = String(e?.message ?? e);
        this.outcome[a.qid] = { kind: "failed", words, why:
          /^no answer in/.test(m) || e?.outcome === "unknown" ? `Not confirmed: ${a.host} didn't answer in ${REMOTE_ANSWER_MS / 1000} s, so the answer may or may not have landed. Check this card at the next read before answering again.`
          : /unreachable|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND|fetch failed|did not respond|not reachable|socket/i.test(m) ? `Not reachable: ${a.host} didn't take the answer; nothing was recorded. (${clip(m, 140)})`
          : `Refused by ${a.host}: ${clip(m, 160)}. Nothing was recorded.` };
      }
      this.remoteAt = 0;   // read that machine again at the next refresh
      cx.notify();
      this.refresh(cx);
    });
  }

  // Needs you: hold the cards still. A card whose ask went away (answered or withdrawn elsewhere, or its machine stopped
  // answering) stays in its place for GONE_MS as a line that can't be clicked; any change of order starts SETTLE_MS.
  steady(key, items) {
    const now = Date.now(), prev = this.slots[key] ?? [], ids = new Set(items.map((a) => a.qid)), pos = new Map(prev.map((p, i) => [p.qid, i]));
    // Cards already drawn keep their order (an answered card stays where it was); new ones join at the end.
    const out = [...items.filter((a) => pos.has(a.qid)).sort((x, y) => pos.get(x.qid) - pos.get(y.qid)), ...items.filter((a) => !pos.has(a.qid))];
    prev.forEach((p, i) => { if (!ids.has(p.qid) && (p.goneAt ??= now) > now - GONE_MS) out.splice(Math.min(i, out.length), 0, { ...p, gone: true }); });
    if (out.map((a) => a.qid).join("|") !== prev.map((a) => a.qid).join("|")) this.movedAt = now;
    this.slots[key] = out.map((a) => (a.gone ? a : { ...a, body: a.host ? a.body : this.d.bodies[a.qid] }));
    return out;
  }

  // ---------- shared pieces ----------
  // People read names, not handles: "pat@external answered" shows as "Pat answered".
  names(s) { return String(s).replace(/\b([\w.-]+)@external\b/g, (m, id) => (m === this.me ? this.personName : id)); }
  label(text, t) { return div().font_family(MONO).text_size(12).text_color(t.dim).child(text.toUpperCase()); }
  tag(text, color) {
    return div().flex_none().text_size(12).font_weight(600).px(7).py(1).rounded(4).border(1).border_color(color).text_color(color).child(text);
  }
  button(id, text, t, primary, onClick, disabled) {
    return div().id(id).flex_none().h(32).px(14).flex().items_center().rounded(4).text_size(13.5).font_weight(600).cursor_pointer()
      .when(primary, (el) => el.bg(t.accent).text_color(t.accent_foreground).hover((s) => s.bg("#ffa45b")))
      .when(!primary, (el) => el.border(1).border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.raised)))
      .when(Boolean(disabled), (el) => el.opacity(0.5))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { if (!disabled && Date.now() - this.movedAt >= SETTLE_MS) onClick(e, cx); })
      .child(text);
  }
  navItem(id, text, count, active, t, onClick) {
    return h_flex().id(id).h(32).px(8).items_center().justify_between().rounded(4).text_size(14).cursor_pointer()
      .when(active, (el) => el.bg(t.raised).border(1).border_color(t.border).text_color(t.foreground))
      .when(!active, (el) => el.border(1).border_color(t.chrome).text_color(t.muted).hover((s) => s.bg(t.raised)))
      .on_click(onClick)
      .child(div().truncate().child(text))
      .when(count !== null && count !== undefined, (el) => el.child(div().font_family(MONO).text_size(12).text_color(count > 0 && id.includes("need") ? t.blocked : t.dim).child(String(count))));
  }
  page(sub, title, subtitle, body, t) {
    return h_flex().size_full().bg(t.canvas)
      .when(sub.length > 0, (el) => el.child(v_flex().w(232).h_full().flex_none().bg(t.chrome).border_r(1).border_color(t.border).px(12).py(24).gap(4).children(sub)))
      .child(v_flex().id(`scroll-${this.part}`).flex_1().h_full().overflow_y_scrollbar().px(32).py(24).gap(12)
        .child(v_flex().gap(4).mb(8)
          .child(div().text_size(28).font_weight(500).text_color(t.foreground).child(title))
          .child(div().text_size(14).text_color(t.muted).child(subtitle)))
        .when(this.d.ok === false, (el) => el.child(div().p(12).rounded(8).border(1).border_color(t.border).bg(t.surface).text_color(t.blocked).text_size(14)
          .child(`We can't reach OpenRig at ${this.base} right now. Showing what we last read. (${this.d.err})`)))
        .children(body));
  }
  empty(text, t) {
    return div().p(16).rounded(8).bg(t.surface).border(1).border_color(t.border).text_size(14).text_color(t.muted).child(text);
  }
  section(text, t) { return div().mt(10).text_size(13).font_weight(600).text_color(t.muted).child(text); }

  render() {
    const t = theme();
    switch (this.part) {
      case "rail": return this.rail(t);
      case "top": return this.top(t);
      case "agents": return this.agents(t);
      case "work": return this.work(t);
      default: return this.needs(t);
    }
  }

  rail(t) {
    const on = shown();
    const n = this.d.asks.length;
    const item = (id, icon, text, badge) => v_flex().id(`rail-${id}`).w(64).py(8).gap(3).items_center().rounded(6).relative().cursor_pointer()
      .when(on === id, (el) => el.bg(t.raised).text_color(t.foreground))
      .when(on !== id, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => go(id))
      .child(svg(`mods/openrig/icons/${icon}.svg`).size(20))
      .child(div().text_size(11.5).child(text))
      .when(Boolean(badge), (el) => el.child(div().absolute().top(4).right(10).min_w(16).h(16).px(4).rounded(4).bg(t.blocked).text_color("#1a140d")
        .text_size(11).font_weight(600).flex().items_center().justify_center().child(String(badge))));
    // The rail's top band is left clear for the window buttons; OpenRig's mark sits with the wordmark in the top bar.
    return v_flex().size_full().bg(t.chrome).items_center().pt(64).pb(12).gap(6)
      .child(item("needs", "bell", "Needs you", n))
      .child(item("agents", "bot", "Agents", 0))
      .child(item("work", "list-checks", "Work", 0))
      .child(item("terminals", "terminal", "Terminals", 0))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(this.d.ok === false ? t.blocked : t.dim).child(this.d.ok === false ? "offline" : "live"));
  }

  top(t) {
    const rigs = this.d.rigs.filter((r) => r.status !== "stopped");
    const ok = this.d.ok;
    const pill = (child) => h_flex().h(32).px(12).gap(8).items_center().rounded(4).border(1).border_color(t.border).text_size(14).text_color(t.foreground).child(child);
    return h_flex().size_full().bg(t.chrome).border_b(1).border_color(t.border).pl(6).pr(16).gap(12).items_center()
      .child(h_flex().gap(10).items_center()
        .child(image("mods/openrig/icons/openrig-app-icon.svg").size(24))   // OpenRig's O app icon (the kit's MARK_SVG)
        .child(svg("mods/openrig/icons/openrig-wordmark.svg").w(80).h(13).text_color(t.foreground))
        .child(svg("mods/openrig/icons/chevron-right.svg").size(14).text_color(t.dim))
        .child(div().text_size(17).font_weight(500).text_color(t.foreground).child(rigs.length === 1 ? rigs[0].name : `${rigs.length} teams`)))
      .child(div().flex_1())
      .child(pill(h_flex().gap(8).items_center()
        .child(div().size(8).rounded_full().bg(ok === false ? t.blocked : ok ? t.done : t.idle))
        .child(ok === false ? "Can't reach OpenRig" : "This Mac")))
      .child(pill(h_flex().gap(6).child(div().text_color(t.muted).child("You:")).child(div().font_weight(600).child(this.personName))));
  }

  // ---------- Needs you ----------
  card(a, t) {
    // A held card (its ask went away elsewhere) is drawn as it was, at the same height, with nothing to click.
    const gone = Boolean(a.gone);
    const qs = Array.isArray(a.humanQuestions) ? a.humanQuestions : [];
    const decide = qs.length > 0 || Boolean(a.wasDecide);
    const o = gone ? null : this.outcome[a.qid];
    const body = plain(a.host || gone ? a.body ?? "" : this.d.bodies[a.qid] ?? "");
    const head = h_flex().gap(8).items_center()
      .child(this.tag(decide ? "Decide" : "To do", decide ? t.blocked : t.muted))
      .child(div().text_size(13.5).text_color(t.muted).child(`${short(a.asker)}${a.host ? ` on ${a.host}` : ""} asked you · ${ago(a.at)}`));
    const selected = this.d.asks.indexOf(a) === Math.min(this.sel, this.d.asks.length - 1);
    const card = v_flex().id(`${gone ? "gone" : "card"}-${a.qid}`).p(16).gap(8).when(gone, (el) => el.opacity(0.5)).rounded(8).bg(t.surface).border(1).border_color(o?.kind === "recorded" ? t.done : selected ? t.accent : t.border)
      .child(head)
      .child(div().text_size(17).font_weight(500).text_color(t.foreground).child(a.summary ?? a.qid))
      .when(qs.length > 0 && qs[0].question && qs[0].question !== a.summary, (el) => el.child(div().text_size(14.5).text_color(t.foreground).child(qs[0].question)))
      .when(Boolean(body) && body !== a.summary, (el) => el.child(div().text_size(14).text_color(t.muted).child(body)));
    if (o?.kind === "recorded") {
      return card.child(h_flex().gap(8).items_center().child(this.tag("Answered", t.done)).child(div().text_size(14).text_color(t.foreground)
        .child(a.host ? `${o.words} · sent to ${a.host} ${ago(o.at)}. ${short(a.asker)} reads it there.` : `${o.words} · ${ago(o.at)}. ${short(a.asker)} carries on.`)));
    }
    const sending = o?.kind === "sending" || gone;
    const actions = [];
    if (decide) {
      const q = qs.find((x) => a.humanAnswers?.[x.id] === undefined) ?? qs[0];
      const opts = [...(q?.options ?? [])].sort((x, y) => Number(Boolean(y.recommended)) - Number(Boolean(x.recommended)));
      for (const op of opts) actions.push(this.button(`ans-${a.qid}-${q.id}-${op.id}`, op.recommended ? `${op.label} (recommended)` : op.label, t, Boolean(op.recommended), (_e, cx) => this.answer(a, { questionId: q.id, optionId: op.id }, op.label, cx), sending));
    } else if (a.answer?.verb === "approve") actions.push(this.button(`ok-${a.qid}`, "Approve", t, true, (_e, cx) => this.answer(a, { approve: true }, "Approved", cx), sending));
    card.child(h_flex().gap(8).flex_wrap().children(actions));
    const box = gone ? null : this.input(a.qid);
    if (gone) card.child(div().h(32).flex().items_center().text_size(14).font_weight(600).text_color(t.muted)
      .child(`Answered or withdrawn elsewhere${a.host ? ` (on ${a.host})` : ""}: nothing to do here`));
    else if (box) {
      card.child(h_flex().gap(8).items_center()
        .child(div().id(`own-${a.qid}`).flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(6).border(1).border_color(box.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(box.state).h_full().text_size(13.5).text_color(t.foreground)))
        .child(this.button(`send-${a.qid}`, "Send", t, false, (_e, cx) => { if (box.text.trim()) this.answer(a, { decision: box.text.trim() }, box.text.trim(), cx); }, sending || !box.text.trim())));
    }
    if (sending && !gone) card.child(div().text_size(13).text_color(t.dim).child(a.host ? `Sending to ${a.host}…` : "Sending…"));
    if (o?.kind === "failed") card.child(div().text_size(13).text_color(t.blocked).child(o.why));
    return card;
  }

  needs(t) {
    const showHistory = this.filter === "history";
    const recordedHere = Object.entries(this.outcome).filter(([qid, o]) => o.kind === "recorded" && !o.host && !this.d.asks.some((a) => a.qid === qid) && Date.now() - o.at < 120000)
      .map(([qid, o]) => ({ qid, summary: o.summary, asker: o.asker, at: o.askedAt, humanQuestions: [], wasDecide: o.decide }));
    const sub = [
      this.label("NEEDS YOU", t).mb(8),
      this.navItem("need-current", "Current", this.d.asks.length, !showHistory, t, (_e, cx) => { this.filter = "all"; cx.notify(); }),
      this.navItem("need-history", "History", this.history.length, showHistory, t, (_e, cx) => { this.filter = "history"; cx.notify(); }),
    ];
    if (!this.person) return this.page(sub, "Needs you", "", [this.empty("This window doesn't know who you are in OpenRig yet. Reinstall with: sh install.sh --person <your OpenRig person>", t)], t);
    if (showHistory) {
      const body = this.history.length ? this.history.map((d) => v_flex().p(16).gap(6).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().gap(8).items_center().child(this.tag("Answered", t.done)).child(div().text_size(13.5).text_color(t.muted).child(`${short(d.asker)}${d.host ? ` on ${d.host}` : ""} asked · ${ago(d.at)}`)))
        .child(div().text_size(16).font_weight(500).text_color(t.foreground).child(d.summary ?? d.qid))
        .child(div().text_size(14).text_color(t.muted).child(`You answered: ${d.words}`)))
        : [this.empty("Nothing answered from this window yet.", t)];
      return this.page(sub, "History", "What you answered here", body, t);
    }
    const cards = this.steady("here", [...recordedHere, ...this.d.asks]).map((a) => this.card(a, t));
    const n = this.d.asks.length, far = this.remoteAsks(), m = far.length;
    const body = cards.length ? cards : [this.empty("Nothing needs you right now. When an agent asks you something, it shows here and in a notification.", t)];
    const hosts = Object.values(this.remote);
    if (hosts.length) {
      // Each machine is said once: its asks, "nothing waiting", or why it can't be read. Old asks never pass for live ones.
      const lines = [], farCards = [];
      for (const h of hosts) {
        const then = h.at ? `last read ${ago(h.at)}, ${h.count} waiting then` : "not read since this window opened";
        const answered = Object.entries(this.outcome).filter(([qid, o]) => o.kind === "recorded" && o.host === h.id && !(h.asks ?? []).some((a) => a.qid === qid) && Date.now() - o.at < 120000)
          .map(([qid, o]) => ({ qid, host: h.id, summary: o.summary, asker: o.asker, at: o.askedAt, humanQuestions: [], wasDecide: o.decide }));
        const shown = this.steady(h.id, [...answered, ...(h.down ? [] : h.asks ?? [])]);
        farCards.push(...shown.map((a) => this.card(a, t)));
        if (h.down) lines.push(div().px(4).text_size(14).text_color(h.refused ? t.muted : t.blocked)
          .child(h.refused ? `${h.id}: doesn't share its asks with this machine · ${then} (${h.down})` : `${h.id}: not reachable · ${then} (${h.down})`));
        else if (!shown.length) lines.push(div().px(4).text_size(14).text_color(t.muted).child(`${h.id}: nothing waiting on you`));
      }
      body.push(this.section(`On other machines · read every 30 s, ${ago(this.remoteAt - REMOTE_MS) || "not yet"}`, t), ...farCards, ...lines);
    }
    return this.page(sub, "Needs you", n || m ? `${n} waiting on you${m ? ` here, ${m} on other machines` : ""}` : "Nothing is waiting on you", body, t);
  }

  // ---------- Agents ----------
  agentCard(n, s, work, asked, t, selected) {
    const external = n.attachmentType && n.attachmentType !== "tmux";
    const canOpen = !external && !n.host && s.key !== "stopped";
    const preview = asked ? `Asked you ${asked} thing${asked === 1 ? "" : "s"}` : work ? `Working on: ${work.summary}` : n.runtime === "terminal" ? "A terminal seat." : "Ready. Ask it for anything.";
    return h_flex().id(`seat-${n.nodeId}`).px(16).py(12).gap(14).items_center().border_b(1).border_color(t.border).when(Boolean(selected), (el) => el.bg(t.raised))
      .when(canOpen, (el) => el.cursor_pointer().hover((st) => st.bg(t.raised)).on_click((_e, cx) => cx.spawn(async () => { await openSeat(n); })))
      .child(div().flex_none().size(9).rounded_full().bg(s.color).when(s.key === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(10).items_baseline()
          .child(div().text_size(15).font_weight(600).text_color(t.foreground).child(short(n.canonicalSessionName)))
          .child(div().text_size(13).text_color(t.muted).child(`${runtimeWord(n.runtime)} · ${n.rigName}${n.host ? "" : external ? " · joined from Rex or Herdr" : " · this Mac"}`)))
        .child(div().truncate().text_size(14).text_color(asked ? t.blocked : t.muted).child(preview)))
      .child(div().flex_none().w(130).text_size(14).text_color(s.key === "need" ? t.blocked : t.foreground).child(s.word))
      .child(h_flex().flex_none().w(120).gap(4).items_center().justify_end().text_size(13).text_color(t.dim)
        .child(n.host ? clip(`On ${n.host}`, 18) : external ? "Runs elsewhere" : canOpen ? "Open terminal" : "Not running").when(canOpen, (el) => el.child(svg("mods/openrig/icons/chevron-right.svg").size(12))));
  }

  agents(t) {
    const nodes = this.d.nodes;
    const states = nodes.map((n) => ({ n, s: seatState(n, t) }));
    const workBy = new Map();
    for (const r of this.d.rows) if (r.state === "in-progress" && !workBy.has(r.destinationSession)) workBy.set(r.destinationSession, r);
    const asksBy = new Map();
    for (const a of this.d.asks) asksBy.set(a.asker, (asksBy.get(a.asker) ?? 0) + 1);
    const f = this.filter;
    const filtering = nodes.length >= FILTER_AT;
    const keep = states.filter((x) => !filtering || f === "all" || x.s.key === f);
    const set = (v) => (_e, cx) => { this.filter = v; cx.notify(); };
    const sub = filtering ? [
      this.label("AGENTS", t).mb(8),
      this.navItem("ag-all", "Everyone", nodes.length, f === "all", t, set("all")),
      ...["need", "working", "idle", "unknown"].map((k) => this.navItem(`ag-${k}`, { need: "Needs you", working: "Working", idle: "Idle", unknown: "Activity unknown" }[k], states.filter((x) => x.s.key === k).length, f === k, t, set(k))),
    ] : [];
    const order = { need: 0, working: 1, idle: 2, stopped: 3, unknown: 4 };
    const own = keep.filter((x) => x.n.rigName === "kernel");
    // Roster order stays put (the keyboard selection doesn't jump when a state changes); the dot and word show the state.
    const here = keep.filter((x) => x.n.rigName !== "kernel" && !(x.n.attachmentType && x.n.attachmentType !== "tmux"));
    const joined = keep.filter((x) => x.n.attachmentType && x.n.attachmentType !== "tmux");
    this.agentOrder = here.filter((x) => x.s.key !== "stopped").map((x) => x.n);
    const selNode = this.agentOrder[Math.min(this.sel, Math.max(0, this.agentOrder.length - 1))];
    const row = ({ n, s }) => this.agentCard(n, s, workBy.get(n.canonicalSessionName), asksBy.get(n.canonicalSessionName), t, n === selNode);
    const box = (rows) => v_flex().rounded(8).bg(t.surface).border(1).border_color(t.border).children(rows);
    const working = states.filter((x) => x.s.key === "working").length;
    const body = [here.length ? box(here.map(row)) : this.empty("No agents run on this Mac yet.", t)];
    if (joined.length) body.push(this.section("Joined from Rex or Herdr · their activity shows in that app", t), box(joined.map(row)));
    if (own.length) body.push(div().mt(10).px(16).py(10).rounded(8).border(1).border_color(t.border).text_size(13.5).text_color(t.dim)
      .child(`OpenRig's own agents · ${own.length} · ${own.every((x) => x.s.key === "stopped") ? "stopped" : "running"}`));
    const hosts = Object.values(this.remote);
    if (hosts.length) {
      const rows = [];
      for (const h of hosts) {
        const then = h.at ? `last seen ${ago(h.at)}, ${h.count} agent${h.count === 1 ? "" : "s"} then` : "not seen since this window opened";
        if (h.down) rows.push(h_flex().id(`host-${h.id}`).px(16).py(12).gap(14).items_center().border_b(1).border_color(t.border)
          .child(div().flex_none().size(9).rounded_full().bg(h.refused ? t.idle : t.blocked))
          .child(div().flex_1().min_w(0).text_size(14).text_color(h.refused ? t.muted : t.blocked)
            .child(h.refused ? `${h.id}: doesn't share its agents with this machine · ${then} (${h.down})` : `${h.id}: not reachable · ${then} (${h.down})`)));
        else if (!h.nodes.length) rows.push(div().px(16).py(12).border_b(1).border_color(t.border).text_size(14).text_color(t.muted).child(`${h.id}: no agents`));
        else rows.push(...h.nodes.map((n) => this.agentCard(n, seatState(n, t), null, null, t, false)));
      }
      body.push(this.section(`On other machines · read every 30 s, ${ago(this.remoteAt - REMOTE_MS) || "not yet"}`, t), box(rows));
    }
    return this.page(sub, "Agents", `${nodes.length} agents · ${working} working · click one to open its terminal`, body, t);
  }

  // ---------- Work ----------
  workRow(r, t) {
    const st = rowWords(r, this.me);
    const forMe = r.destinationSession === this.me;
    const nm = (x) => (x === this.me ? this.personName : short(x));
    const who = forMe ? `${nm(r.sourceSession)} asked you` : r.sourceSession === r.destinationSession ? `${nm(r.sourceSession)}'s own task` : `${nm(r.sourceSession)} asked ${nm(r.destinationSession)}`;
    const result = r.state === "done" ? plain(r.resolution ?? "").replace(/^(result:\s*)+/i, "") : "";
    return h_flex().id(`row-${r.qitemId}`).w_full().min_w(0).overflow_hidden().px(16).py(11).gap(12).items_center().border_b(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.raised))
      .on_click((_e, cx) => {
        if (forMe) { go("needs"); return; }
        const n = this.d.nodes.find((x) => x.canonicalSessionName === r.destinationSession);
        if (n && !(n.attachmentType && n.attachmentType !== "tmux")) cx.spawn(async () => { await openSeat(n); });
      })
      .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(2)
        .child(div().text_size(14.5).font_weight(500).text_color(t.foreground).child(clip(this.names(r.summary ?? r.qitemId), 90)))
        .child(div().text_size(13).text_color(t.muted).child(clip(result ? `${who} · Result: ${result}` : who, 105))))
      .child(v_flex().w(110).flex_none().gap(3).items_end()
        .child(this.tag(st.word, t[st.color] ?? t.muted))
        .child(div().text_size(12.5).text_color(t.dim).child(ago(r.tsUpdated))));
  }

  work(t) {
    const open = Array.isArray(this.d.rows) ? this.d.rows : [];
    const done = Array.isArray(this.d.done) ? this.d.done : [];
    const all = open.length + done.length;
    const filtering = all >= FILTER_AT;
    const f = this.filter;
    const set = (v) => (_e, cx) => { this.filter = v; cx.notify(); };
    const mine = open.filter((r) => r.destinationSession === this.me);
    const sub = filtering ? [
      this.label("WORK", t).mb(8),
      this.navItem("w-all", "Everything", all, f === "all", t, set("all")),
      this.navItem("w-need", "Needs you", mine.length, f === "need", t, set("need")),
    ] : [];
    const keepOpen = f === "need" && filtering ? mine : open;
    const box = (rows) => v_flex().w_full().min_w(0).rounded(8).bg(t.surface).border(1).border_color(t.border).children(rows);
    const body = [
      this.section(`In progress · ${keepOpen.length}`, t),
      keepOpen.length ? box(keepOpen.map((r) => this.workRow(r, t))) : this.empty("Nothing in progress.", t),
    ];
    if (!(f === "need" && filtering)) body.push(this.section(`Done · latest ${done.length}`, t), done.length ? box(done.map((r) => this.workRow(r, t))) : this.empty("Nothing finished yet.", t));
    return this.page(sub, "Work", "What your agents are doing, and what they finished", body, t);
  }
}
