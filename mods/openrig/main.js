// OpenRig in the Herdr app: Needs you, Agents, Work and Terminals, drawn natively from the local OpenRig daemon.
// One mod, several parts: layouts/openrig.json places a copy per part with props { part, daemon, person, personName }.
//
// Reads:  /api/ps, /api/rigs/:id/nodes, /api/attention?view=<person>&kind=action, /api/queue/:id, /api/queue/list.
// Writes: only POST /api/mission-control/action (the daemon's answer/approve route): a choice (questionId + optionId),
//         the person's own words (decision), or approve, with expectedRevision and an operationId, as Studio does.
// Terminals: a seat opens in one click as a Herdr tab in the "OpenRig" space, running the seat's own tmux attach.
// OpenRig Inc. Licensed under Apache-2.0.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, run, layout, spaces, setBadge, setWindowTitle, notify, checking, playSound, nextCommand } from "herdr";

const POLL_MS = 2500;
const MONO = "Menlo";
const FILTER_AT = 10;  // Work and Agents show filters only from this many items (as Studio does)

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
    box.state.on("submit", (_e, cx) => { const a = this.d.asks.find((x) => x.qid === qid); if (a && box.text.trim()) this.answer(a, { decision: box.text.trim() }, box.text.trim(), cx); });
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
    if (cmd === "pick" && this.part === "needs") {
      const q = (it.humanQuestions ?? [])[0];
      const rec = q && ((q.options ?? []).find((o) => o.recommended) ?? (q.options ?? [])[0]);
      if (rec) this.answer(it, { questionId: q.id, optionId: rec.id }, rec.label, cx);
      else if (it.answer?.verb === "approve") this.answer(it, { approve: true }, "Approved", cx);
    }
    if (cmd === "open" && this.part === "agents" && it) cx.spawn(async () => { await openSeat(it); });
  }

  refresh(cx) {
    if (this.part === "needs") for (const a of this.d.asks) this.makeInput(a.qid);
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
      } catch (e) {
        this.d.ok = false; this.d.err = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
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
      .on_click((e, cx) => { if (!disabled) onClick(e, cx); })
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
    const qs = Array.isArray(a.humanQuestions) ? a.humanQuestions : [];
    const decide = qs.length > 0 || Boolean(a.wasDecide);
    const o = this.outcome[a.qid];
    const body = plain(this.d.bodies[a.qid] ?? "");
    const head = h_flex().gap(8).items_center()
      .child(this.tag(decide ? "Decide" : "To do", decide ? t.blocked : t.muted))
      .child(div().text_size(13.5).text_color(t.muted).child(`${short(a.asker)} asked you · ${ago(a.at)}`));
    const selected = this.d.asks.indexOf(a) === Math.min(this.sel, this.d.asks.length - 1);
    const card = v_flex().id(`card-${a.qid}`).p(16).gap(8).rounded(8).bg(t.surface).border(1).border_color(o?.kind === "recorded" ? t.done : selected ? t.accent : t.border)
      .child(head)
      .child(div().text_size(17).font_weight(500).text_color(t.foreground).child(a.summary ?? a.qid))
      .when(qs.length > 0 && qs[0].question && qs[0].question !== a.summary, (el) => el.child(div().text_size(14.5).text_color(t.foreground).child(qs[0].question)))
      .when(Boolean(body) && body !== a.summary, (el) => el.child(div().text_size(14).text_color(t.muted).child(body)));
    if (o?.kind === "recorded") {
      return card.child(h_flex().gap(8).items_center().child(this.tag("Answered", t.done)).child(div().text_size(14).text_color(t.foreground).child(`${o.words} · ${ago(o.at)}. ${short(a.asker)} carries on.`)));
    }
    const sending = o?.kind === "sending";
    const actions = [];
    if (decide) {
      const q = qs.find((x) => a.humanAnswers?.[x.id] === undefined) ?? qs[0];
      const opts = [...(q.options ?? [])].sort((x, y) => Number(Boolean(y.recommended)) - Number(Boolean(x.recommended)));
      for (const op of opts) actions.push(this.button(`ans-${a.qid}-${q.id}-${op.id}`, op.recommended ? `${op.label} (recommended)` : op.label, t, Boolean(op.recommended), (_e, cx) => this.answer(a, { questionId: q.id, optionId: op.id }, op.label, cx), sending));
    } else if (a.answer?.verb === "approve") actions.push(this.button(`ok-${a.qid}`, "Approve", t, true, (_e, cx) => this.answer(a, { approve: true }, "Approved", cx), sending));
    card.child(h_flex().gap(8).flex_wrap().children(actions));
    const box = this.input(a.qid);
    if (box) {
      card.child(h_flex().gap(8).items_center()
        .child(div().id(`own-${a.qid}`).flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(6).border(1).border_color(box.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(box.state).h_full().text_size(13.5).text_color(t.foreground)))
        .child(this.button(`send-${a.qid}`, "Send", t, false, (_e, cx) => { if (box.text.trim()) this.answer(a, { decision: box.text.trim() }, box.text.trim(), cx); }, sending || !box.text.trim())));
    }
    if (sending) card.child(div().text_size(13).text_color(t.dim).child("Sending…"));
    if (o?.kind === "failed") card.child(div().text_size(13).text_color(t.blocked).child(o.why));
    return card;
  }

  needs(t) {
    const showHistory = this.filter === "history";
    const recordedHere = Object.entries(this.outcome).filter(([qid, o]) => o.kind === "recorded" && !this.d.asks.some((a) => a.qid === qid) && Date.now() - o.at < 120000)
      .map(([qid, o]) => ({ qid, summary: o.summary, asker: o.asker, at: o.askedAt, humanQuestions: [], wasDecide: o.decide }));
    const sub = [
      this.label("NEEDS YOU", t).mb(8),
      this.navItem("need-current", "Current", this.d.asks.length, !showHistory, t, (_e, cx) => { this.filter = "all"; cx.notify(); }),
      this.navItem("need-history", "History", this.history.length, showHistory, t, (_e, cx) => { this.filter = "history"; cx.notify(); }),
    ];
    if (!this.person) return this.page(sub, "Needs you", "", [this.empty("This window doesn't know who you are in OpenRig yet. Reinstall with: sh install.sh --person <your OpenRig person>", t)], t);
    if (showHistory) {
      const body = this.history.length ? this.history.map((d) => v_flex().p(16).gap(6).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().gap(8).items_center().child(this.tag("Answered", t.done)).child(div().text_size(13.5).text_color(t.muted).child(`${short(d.asker)} asked · ${ago(d.at)}`)))
        .child(div().text_size(16).font_weight(500).text_color(t.foreground).child(d.summary ?? d.qid))
        .child(div().text_size(14).text_color(t.muted).child(`You answered: ${d.words}`)))
        : [this.empty("Nothing answered from this window yet.", t)];
      return this.page(sub, "History", "What you answered here", body, t);
    }
    const cards = [...recordedHere, ...this.d.asks].map((a) => this.card(a, t));
    const n = this.d.asks.length;
    return this.page(sub, "Needs you", n ? `${n} waiting on you` : "Nothing is waiting on you",
      cards.length ? cards : [this.empty("Nothing needs you right now. When an agent asks you something, it shows here and in a notification.", t)], t);
  }

  // ---------- Agents ----------
  agentCard(n, s, work, asked, t, selected) {
    const external = n.attachmentType && n.attachmentType !== "tmux";
    const canOpen = !external && s.key !== "stopped";
    const preview = asked ? `Asked you ${asked} thing${asked === 1 ? "" : "s"}` : work ? `Working on: ${work.summary}` : n.runtime === "terminal" ? "A terminal seat." : "Ready. Ask it for anything.";
    return h_flex().id(`seat-${n.nodeId}`).px(16).py(12).gap(14).items_center().border_b(1).border_color(t.border).when(Boolean(selected), (el) => el.bg(t.raised))
      .when(canOpen, (el) => el.cursor_pointer().hover((st) => st.bg(t.raised)).on_click((_e, cx) => cx.spawn(async () => { await openSeat(n); })))
      .child(div().flex_none().size(9).rounded_full().bg(s.color).when(s.key === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(10).items_baseline()
          .child(div().text_size(15).font_weight(600).text_color(t.foreground).child(short(n.canonicalSessionName)))
          .child(div().text_size(13).text_color(t.muted).child(`${runtimeWord(n.runtime)} · ${n.rigName} · ${external ? "joined from Rex or Herdr" : "this Mac"}`)))
        .child(div().truncate().text_size(14).text_color(asked ? t.blocked : t.muted).child(preview)))
      .child(div().flex_none().w(130).text_size(14).text_color(s.key === "need" ? t.blocked : t.foreground).child(s.word))
      .child(h_flex().flex_none().w(120).gap(4).items_center().justify_end().text_size(13).text_color(t.dim)
        .child(external ? "Runs elsewhere" : canOpen ? "Open terminal" : "Not running").when(canOpen, (el) => el.child(svg("mods/openrig/icons/chevron-right.svg").size(12))));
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
