#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mike Schwarz. Licensed under the Apache License, Version 2.0; see LICENSE beside this package.
//
// Self-test for the OpenRig Herdr window, without the Herdr app: it runs the real mods/openrig/main.js under Node with
// stand-ins for Herdr's modules, against your local OpenRig daemon, and answers two real asks the way the window does.
//
//   node selftest/selftest.mjs                     # the daemon from `rig config get daemon.port`, else :7433
//   OPENRIG_URL=http://127.0.0.1:7433 node selftest/selftest.mjs
//
// It adds a throwaway OpenRig person, sends it a Decide ask (three choices) and a To do ask, then:
//   - the rail part loads both asks, badges "2" and titles the window;
//   - Ctrl-Enter's command (openrig.pick) answers the Decide ask with its recommended choice;
//   - typing in a reply line and pressing Return answers the To do ask in those words;
//   - the daemon rows are done with those answers, and each card says "Answered";
//   - every place (rail, top, needs, agents, work) draws without an error;
//   - Agents lists seats on other machines: it registers two throwaway hosts on the daemon (a small stand-in daemon that
//     answers, and one that never answers), and also reads the hosts already registered there. It checks the remote seat
//     shows with its host, the silent host shows "not reachable", reads are cached for 30 s, and that once the stand-in
//     stops, its host shows "not reachable" with when it was last seen and none of its old seats.
//   - Needs you lists the person's asks on the stand-in with its name and answers one through `rig queue update --host`,
//     as the person; a second answer to it is refused in the host's words; an answer to the stopped stand-in says "not
//     reachable" and records nothing. HERDR_SELFTEST_REAL_HOST=<host id> also answers one labeled test ask on that host.
// The person, its asks and their answer receipts are cleaned up at the end. Needs Node 18+ and rig on PATH. Exit 0 = PASS.
//
// What it doesn't prove: that the Herdr app itself loads the mod (run `herdr-app check` on a Mac for that), or clicks.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rig = (...a) => execFileSync("rig", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
const rigJson = (...a) => { try { return JSON.parse(rig(...a)); } catch { return null; } };
const port = (() => { try { return rig("config", "get", "daemon.port").replace(/\D/g, ""); } catch { return ""; } })() || "7433";
const URL_ = process.env.OPENRIG_URL ?? `http://127.0.0.1:${port}`;
const ID = `openrig-herdr-selftest-${process.pid}`, PERSON = `${ID}@external`;
const short = (s) => String(s ?? "").split("@")[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ": " + detail : ""}`); };

// A temporary module folder: the real main.js beside stand-in herdr, gpui-kit and gpui-base packages.
const work = mkdtempSync(join(tmpdir(), "openrig-herdr-selftest."));
const mods = {
  "herdr": `import { H } from ${JSON.stringify(pathToFileURL(join(here, "stubs.mjs")).href)};
import { execFile } from "node:child_process";
export const props = () => H.props;
export const theme = () => new Proxy({}, { get: () => "#888888" });
// Herdr's exec: runs a program and answers { code, stdout, stderr }; a timeout ends it (the real one's shape may differ;
// the mod reads either). The rig the mod runs is the real CLI, so other machines are read exactly as \`rig ps --host\` reads them.
export const exec = (cmd, args, o = {}) => new Promise((ok, no) => { H.execs.push([cmd, ...args]);
  execFile(cmd, args, { timeout: o.timeout ?? 30000, encoding: "utf8" }, (e, stdout, stderr) =>
    e?.killed ? no(new Error(\`timed out after \${o.timeout} ms\`)) : ok({ code: e ? e.code : 0, stdout, stderr })); });
export const run = async (name, args) => { H.runs.push({ name, args }); if (name === "layout.select") H.active = args.child; return {}; };
export const layout = () => ({ id: "root", children: [{ id: "or-main", active: H.active, children: [] }] });
export const spaces = () => [];
export const setBadge = (b) => { H.badge = b; };
export const setWindowTitle = (t) => { H.title = t; };
export const notify = (n) => { H.notes.push(n); };
export const playSound = () => {};
export const checking = () => false;
export const nextCommand = () => new Promise((r) => { const c = H.commands.shift(); c ? r(c) : H.waiters.push(r); });`,
  "gpui-kit": `import { el } from ${JSON.stringify(pathToFileURL(join(here, "stubs.mjs")).href)};
export class View {}
export const div = () => el("div");
export const svg = (p) => el("svg:" + p);`,
  "gpui-base": `import { el } from ${JSON.stringify(pathToFileURL(join(here, "stubs.mjs")).href)};
export const v_flex = () => el("v_flex");
export const h_flex = () => el("h_flex");
export const Input = { new: () => el("input") };
export const InputState = { new: () => { const h = {}, s = { v: "" };
  return { on: (ev, f) => { h[ev] = f; }, value: () => s.v, set_value: (v) => { s.v = v; }, _type(v, cx) { s.v = v; h.change?.({}, cx); }, _submit(cx) { h.submit?.({}, cx); } }; } };`,
};
for (const [name, src] of Object.entries(mods)) {
  mkdirSync(join(work, "node_modules", name), { recursive: true });
  writeFileSync(join(work, "node_modules", name, "package.json"), JSON.stringify({ name, type: "module", main: "index.js" }));
  writeFileSync(join(work, "node_modules", name, "index.js"), src);
}
writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module" }));
copyFileSync(join(here, "..", "mods", "openrig", "main.js"), join(work, "main.js"));
const { H, text } = await import(pathToFileURL(join(here, "stubs.mjs")).href);

// A cx like Herdr's: spawn runs async work (tracked so the test can wait for it), timers are left to the test.
const pending = new Set();
const cx = { notify() {}, stop_propagation() {}, timer: { every() {} },
  spawn(f) {
    const p = Promise.resolve().then(() => f(cx));
    if (String(f).includes("nextCommand")) return p;      // each copy's endless command loop isn't work to wait for
    pending.add(p); p.finally(() => pending.delete(p)); return p;
  } };
const settle = async () => { for (let i = 0; i < 50 && pending.size; i++) { await Promise.race([...pending, sleep(200)]); } };
// Herdr hands a command to every copy of the mod; each copy acts only when its own place is showing.
const deliver = (name) => { const ws = H.waiters.splice(0); for (const w of ws) w({ name }); };

const asks = [];
const hostsAdded = [], servers = [];
try {
  rig("gateway", "human", "add", ID, "--display-name", "Herdr window self-test (removed at the end)", "--delivery-class", "B");
  const qf = join(work, "q.json");
  writeFileSync(qf, JSON.stringify([{ id: "paper", question: "Which paper?", options: [
    { id: "gloss", label: "Gloss" }, { id: "matte", label: "Matte", recommended: true }, { id: "recycled", label: "Recycled" }] }]));
  const create = (summary, extra) => {
    const out = rig("queue", "create", "--source", "openrig-herdr-selftest-asker@external", "--destination", PERSON, "--human-intent", "decision",
      "--summary", summary, "--body", "Automated self-test of the OpenRig Herdr window. Nothing depends on it.", "--no-nudge", ...extra);
    const id = out.match(/qitem-[0-9a-z-]+/)?.[0]; if (id) asks.push(id); return id;
  };
  const decide = create("Herdr self-test: which paper?", ["--human-questions-file", qf]);
  const todo = create("Herdr self-test: name the print run", []);
  check("two test asks created", Boolean(decide && todo), `${decide}, ${todo}`);
  for (const id of asks) check(`ask ${id} is open on the daemon`, rigJson("queue", "show", id, "--json")?.state === "pending");

  const { default: OpenRig } = await import(pathToFileURL(join(work, "main.js")).href);
  const make = (part) => { H.props = { part, daemon: URL_, person: PERSON, personName: "Self-test" }; const v = new OpenRig(); v.init({}, cx); return v; };

  // The rail: badge, title, and a notification for an ask that arrives after the first read.
  const rail = make("rail"); await settle();
  check("rail sees both asks", rail.d.ok === true && rail.d.asks.length === 2, rail.d.err ?? `${rail.d.asks.length} asks`);
  check("rail badges the Dock with 2", H.badge === "2", String(H.badge));
  check("rail titles the window", H.title === "OpenRig · 2 need you", String(H.title));

  // Needs you: pick (ctrl-enter) answers the selected ask with its recommended choice.
  const needs = make("needs"); await settle();
  check("Needs you lists both asks", needs.d.asks.length === 2, needs.d.err ?? "");
  check("the mod uses the 0.8.x person address as given", needs.me === PERSON, needs.me);
  needs.sel = needs.d.asks.findIndex((a) => a.qid === decide);
  needs.refresh(cx); await settle();                       // the next poll makes the reply lines
  deliver("openrig.pick"); await sleep(50); await settle();
  check("openrig.pick recorded the recommended choice", needs.outcome[decide]?.kind === "recorded" && needs.outcome[decide]?.words === "Matte",
    JSON.stringify(needs.outcome[decide]));
  const d1 = rigJson("queue", "show", decide, "--json");
  check("daemon: Decide ask done with paper=matte", d1?.state === "done" && d1?.humanAnswers?.paper === "matte", `${d1?.state} ${JSON.stringify(d1?.humanAnswers)}`);

  // The reply line: typed words, then Return.
  const box = needs.input(todo);
  check("the To do card has a reply line", Boolean(box));
  if (box) { box.state._type("Winter zine, run of 200", cx); box.state._submit(cx); await settle(); }
  check("the typed answer recorded", needs.outcome[todo]?.kind === "recorded", JSON.stringify(needs.outcome[todo]));
  const d2 = rigJson("queue", "show", todo, "--json");
  check("daemon: To do ask done with the typed words", d2?.state === "done" && JSON.stringify(d2).includes("Winter zine, run of 200"),
    `${d2?.state} ${d2?.resolution ?? JSON.stringify(d2?.humanAnswers)}`);

  // Every place draws, and the answered cards say so.
  const drawn = text(needs.render()).join(" ");
  check("Needs you shows both cards as Answered", (drawn.match(/Answered/g) ?? []).length >= 2, drawn.slice(0, 160));
  for (const part of ["rail", "top", "agents", "work"]) {
    try { const v = make(part); await settle(); v.render(); check(`${part} draws`, v.d.ok === true, v.d.err ?? ""); }
    catch (e) { check(`${part} draws`, false, String(e?.stack ?? e).split("\n").slice(0, 2).join(" ")); }
  }
  rail.refresh(cx); await settle();
  check("rail clears its badge once nothing waits", H.badge === null, String(H.badge));

  // Other machines, read through the rig CLI with Herdr's exec. Herdr has no setTimeout (it throws there), so the mod mustn't use it.
  check("the mod doesn't call setTimeout (it throws in the Herdr app)", !/setTimeout\s*\(/.test(readFileSync(join(here, "..", "mods", "openrig", "main.js"), "utf8")));
  // A stand-in machine: it passes every read to this daemon, so rig gets a real daemon's answers from another address.
  // And one that takes the connection and never answers.
  let hits = 0;
  const far = createServer(async (req, res) => {
    hits++;
    let body = ""; for await (const c of req) body += c;
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length"].includes(k)));
    fetch(URL_ + req.url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body }).then(async (r) => { res.statusCode = r.status; res.setHeader("content-type", r.headers.get("content-type") ?? "application/json"); res.end(await r.text()); })
      .catch(() => { res.statusCode = 502; res.end("{}"); });
  });
  const silent = createServer(() => {});
  for (const s of [far, silent]) { await new Promise((r) => s.listen(0, "127.0.0.1", r)); servers.push(s); }
  const FAR = `${ID}-far`, SILENT = `${ID}-silent`;
  for (const [id, s] of [[FAR, far], [SILENT, silent]]) {
    rig("host", "add", "--id", id, "--transport", "http", "--url", `http://127.0.0.1:${s.address().port}`); hostsAdded.push(id);
  }
  H.execs.length = 0;
  const agents = make("agents"); await settle();
  const R = agents.remote, drawnA = () => text(agents.render()).join(" ");
  check("Agents: other machines are read with rig host list and rig ps --nodes --host <id> -A",
    H.execs.some((c) => c.join(" ").endsWith("host list --json")) && H.execs.some((c) => c.join(" ").endsWith(`ps --nodes --host ${FAR} -A --json`)), H.execs.map((c) => c.slice(1).join(" ")).join("; "));
  const localNames = agents.d.nodes.map((n) => n.canonicalSessionName).sort().join(",");
  check("Agents: the remote machine's seats show with its name and state", R[FAR]?.nodes?.length > 0 && R[FAR].nodes.map((n) => n.canonicalSessionName).sort().join(",") === localNames
    && R[FAR].nodes.every((n) => n.host === FAR) && (drawnA().match(new RegExp(`On ${ID.slice(0, 13)}`, "g")) ?? []).length >= R[FAR].nodes.length, JSON.stringify(R[FAR]).slice(0, 300));
  check("Agents: a host that doesn't answer shows \"not reachable\", within a few seconds", Boolean(R[SILENT]?.down) && !R[SILENT].refused && R[SILENT].nodes.length === 0
    && drawnA().includes(`${SILENT}: not reachable · not seen since this window opened`), JSON.stringify(R[SILENT]));
  check("Agents: the local seats are listed as before", agents.d.ok === true && agents.d.nodes.every((n) => !n.host), agents.d.err ?? "");
  const real = Object.values(R).filter((h) => !h.id.startsWith(ID));
  for (const h of real) console.log(`  registered host ${h.id}: ${h.down ? (h.refused ? "refused" : "not reachable") + " (" + h.down + ")" : `${h.nodes.length} agents: ${h.nodes.map((n) => `${n.canonicalSessionName} ${n.activityState?.display ?? n.agentActivity?.state ?? n.sessionStatus}`).join(", ")}`}`);
  const readable = real.filter((h) => !h.down);
  if (readable.length) check("Agents: a registered remote host's seats show", readable.every((h) => h.nodes.every((n) => drawnA().includes(`On ${h.id}`.slice(0, 17)))), readable.map((h) => h.id).join(", "));
  else console.log("SKIP Agents: no registered host here answered");
  const refused = real.filter((h) => h.refused);
  if (refused.length) check("Agents: a host that refuses is listed with its reason, not dropped", refused.every((h) => drawnA().includes(`${h.id}: doesn't share its agents`)), refused.map((h) => `${h.id} (${h.down})`).join(", "));
  const before = hits, execsBefore = H.execs.length; agents.refresh(cx); await settle(); agents.refresh(cx); await settle();
  check("Agents: remote reads are cached (no new read within 30 s)", hits === before && H.execs.length === execsBefore, `${hits - before} new reads, ${H.execs.length - execsBefore} new rig runs`);
  // Needs you on other machines: the person's asks there show with their machine, and are answered through the rig CLI.
  const r1 = create("Herdr self-test on another machine: which paper?", ["--human-questions-file", qf]);
  const r2 = create("Herdr self-test on another machine: name the print run", []);
  H.execs.length = 0;
  const needsR = make("needs"); await settle();
  const farAsk = (id) => needsR.remoteAsks().find((a) => a.host === FAR && a.rid === id);
  const drawnN = () => text(needsR.render()).join(" ");
  check("Needs you: other machines are read with rig queue list --host <id> --destination <person>",
    H.execs.some((c) => c.join(" ").endsWith(`queue list --host ${FAR} --destination ${PERSON} --state pending,in-progress --full -o json`)), H.execs.map((c) => c.slice(1).join(" ")).join("; ").slice(0, 400));
  check("Needs you: the remote machine's asks show with its name", Boolean(farAsk(r1) && farAsk(r2)) && drawnN().includes(`on ${FAR} asked you`) && drawnN().includes("On other machines"),
    JSON.stringify(needsR.remote[FAR] ?? {}).slice(0, 200));
  check("Needs you: a host that doesn't answer shows \"not reachable\"", drawnN().includes(`${SILENT}: not reachable · not read since this window opened`), JSON.stringify(needsR.remote[SILENT] ?? {}));
  check("Needs you: the local asks are listed as before", needsR.d.ok === true && needsR.d.asks.every((a) => !a.host), needsR.d.err ?? "");
  const realN = Object.values(needsR.remote).filter((h) => !h.id.startsWith(ID));
  for (const h of realN) console.log(`  registered host ${h.id} (Needs you): ${h.down ? (h.refused ? "refused" : "not reachable") + " (" + h.down + ")" : `${h.asks.length} open for ${PERSON}`}`);
  check("Needs you: every registered host is shown, read or with its reason", realN.every((h) => drawnN().includes(`${h.id}: `) || h.asks.length), realN.map((h) => h.id).join(", "));
  // Answer the Decide ask as its button does: through the CLI, as the person.
  const orderBefore = (needsR.slots[FAR] ?? []).map((x) => x.qid).join("|");
  const a1 = farAsk(r1);
  if (a1) { needsR.answer(a1, { questionId: "paper", optionId: "matte" }, "Matte", cx); await settle(); }
  check("Needs you: a remote answer is sent and says so", needsR.outcome[a1?.qid]?.kind === "recorded", JSON.stringify(needsR.outcome[a1?.qid]));
  check("Needs you: the answer ran rig queue update --host as the person, with --expect-state",
    H.execs.some((c) => c.includes(`OPENRIG_SESSION_NAME=${PERSON}`) && c.join(" ").includes(`queue update ${r1} --host ${FAR} --expect-state pending --state done`)));
  const rd1 = rigJson("queue", "show", r1, "--json"), rt1 = rigJson("queue", "transitions", r1, "--json") ?? [];
  const closer = (Array.isArray(rt1) ? rt1 : rt1.items ?? []).filter((x) => x.state === "done").pop()?.actorSession ?? "";
  check("the machine holding the ask has it done with the answer, recorded as the person",
    rd1?.state === "done" && /answered from the Herdr window: Matte \(question paper, option matte\)/.test(rd1?.resolution ?? "") && closer.startsWith(PERSON),
    `${rd1?.state} · ${rd1?.resolution} · by ${closer}`);
  check("Needs you: the card says it was sent to that machine", drawnN().includes(`Matte · sent to ${FAR}`), drawnN().match(/Matte · [^.]*\./)?.[0] ?? "");
  needsR.remoteAt = 0; needsR.refresh(cx); await settle(); drawnN();   // the next read no longer lists it as open
  check("Needs you: the answered card stays in its place (cards below don't move up)", (needsR.slots[FAR] ?? []).map((x) => x.qid).join("|") === orderBefore && !farAsk(r1),
    `${orderBefore} -> ${(needsR.slots[FAR] ?? []).map((x) => x.qid).join("|")}`);
  check("Needs you: an answer on another machine isn't drawn again as a local one", !(needsR.slots.here ?? []).some((x) => String(x.qid).includes("~")) && !/Matte · [^.]*carries on/.test(drawnN()) && (drawnN().match(/Matte · sent to /g) ?? []).length === 1,
    (needsR.slots.here ?? []).map((x) => x.qid).join(", "));
  // An ask that goes away elsewhere keeps its place as a line that can't be clicked, and clicks wait 1 s after any move.
  const keep = needsR.remote[FAR].asks; needsR.remote[FAR].asks = keep.filter((x) => x.rid !== r2);
  const t2 = Date.now(); const gone = drawnN();
  check("Needs you: an ask that went away elsewhere holds its place as \"Answered or withdrawn elsewhere\", so nothing moves",
    gone.includes("Answered or withdrawn elsewhere (on ") && gone.includes("Herdr self-test on another machine: name the print run") && (needsR.slots[FAR] ?? []).map((x) => x.qid).join("|") === orderBefore, gone.match(/Answered or withdrawn[^)]*\)/)?.[0] ?? "");
  check("Needs you: the held card keeps its full height (its question and choices drawn, none clickable)", /Answered or withdrawn elsewhere \(on [^)]*\): nothing to do here/.test(gone) && gone.includes("Automated self-test"),
    gone.match(/Answered or withdrawn elsewhere[^:]*: nothing to do here/)?.[0] ?? "");
  for (const k of Object.keys(needsR.slots)) for (const x of needsR.slots[k]) if (x.gone) x.goneAt -= 6000;   // as if 5 s had passed
  const t3 = Date.now();
  check("Needs you: the held line goes after 5 s, and clicks pause for 1 s as the cards move", !drawnN().includes("Answered or withdrawn elsewhere") && needsR.movedAt >= t3);
  needsR.remote[FAR].asks = keep;
  // A second answer from a card read before the first landed is refused by the host, in its words.
  if (a1) { needsR.outcome[a1.qid] = undefined; needsR.answer(a1, { questionId: "paper", optionId: "gloss" }, "Gloss", cx); await settle(); }
  check("Needs you: an ask already answered there is refused with the host's words, nothing recorded",
    needsR.outcome[a1?.qid]?.kind === "failed" && /^Refused by /.test(needsR.outcome[a1?.qid]?.why ?? "") && rigJson("queue", "show", r1, "--json")?.resolution === rd1?.resolution,
    needsR.outcome[a1?.qid]?.why);
  await new Promise((r) => { far.closeAllConnections?.(); far.close(r); });   // the stand-in host goes down
  const a2 = farAsk(r2);
  if (a2) { const b = needsR.input(a2.qid) ?? (needsR.makeInput(a2.qid), needsR.input(a2.qid)); b.state._type("Winter zine, run of 200", cx); b.state._submit(cx);
    const t0 = Date.now(); while (needsR.outcome[a2.qid]?.kind === "sending" && Date.now() - t0 < 30000) await sleep(250);   // rig retries a closed port
    console.log(`  answer to the stopped machine settled after ${((Date.now() - t0) / 1000).toFixed(1)} s`); }
  check("Needs you: an answer to a machine that's down says not reachable, and nothing is recorded",
    needsR.outcome[a2?.qid]?.kind === "failed" && /^Not (reachable|confirmed)/.test(needsR.outcome[a2?.qid]?.why ?? "") && rigJson("queue", "show", r2, "--json")?.state === "pending",
    `${needsR.outcome[a2?.qid]?.kind}: ${needsR.outcome[a2?.qid]?.why} · a2=${Boolean(a2)} · row ${rigJson("queue", "show", r2, "--json")?.state}`);
  await settle(); needsR.remoteAt = 0; needsR.refresh(cx); await settle();
  check("Needs you: then that machine shows not reachable with when it was last read, and none of its old asks",
    !farAsk(r2) && new RegExp(`${FAR}: not reachable · last read (just now|\\d+ min ago), \\d+ waiting then`).test(drawnN()), drawnN().match(new RegExp(`${FAR}: [^(]*`))?.[0] ?? "");
  agents.remoteAt = 0; agents.refresh(cx); await settle();      // as if 30 s had passed
  // Opt-in: one real answer on a real registered host (HERDR_SELFTEST_REAL_HOST=<host id>, HERDR_SELFTEST_REAL_PERSON=<a
  // person that host knows>, default owner@external). It leaves one labeled, answered test row on that host.
  const REAL = process.env.HERDR_SELFTEST_REAL_HOST;
  if (REAL) {
    const who = process.env.HERDR_SELFTEST_REAL_PERSON ?? "owner@external";
    const rid = `qitem-herdr-selftest-real-${process.pid}`;
    rig("queue", "create", "--host", REAL, "--id", rid, "--destination", who, "--human-intent", "decision", "--no-nudge",
      "--summary", "[test] Herdr window self-test: which paper? (answered by the test)", "--body", "Automated test of answering from the Herdr window. Nobody needs to act.",
      "--human-questions-file", qf);
    H.props = { part: "needs", daemon: URL_, person: who, personName: "Herdr self-test" };
    const v = new OpenRig(); v.init({}, cx); await settle();
    const a = v.remoteAsks().find((x) => x.host === REAL && x.rid === rid);
    check(`real host ${REAL}: its ask shows in Needs you`, Boolean(a), JSON.stringify(v.remote[REAL] ?? {}).slice(0, 200));
    if (a) { v.answer(a, { questionId: "paper", optionId: "matte" }, "Matte", cx); const t0 = Date.now(); while (v.outcome[a.qid]?.kind !== "recorded" && v.outcome[a.qid]?.kind !== "failed" && Date.now() - t0 < 30000) await sleep(250); }
    const row = rigJson("queue", "show", rid, "--host", REAL, "--json"), tr = rigJson("queue", "transitions", rid, "--host", REAL, "--json") ?? [];
    const by = (Array.isArray(tr) ? tr : tr.items ?? []).filter((x) => x.state === "done").pop()?.actorSession ?? "";
    check(`real host ${REAL}: the answer is recorded on its row, as the person`, v.outcome[a?.qid]?.kind === "recorded" && row?.state === "done" && /Matte/.test(row?.resolution ?? "") && by.startsWith(who),
      `${rid}: ${row?.state} · ${row?.resolution} · by ${by}`);
  }
  check("Agents: once that host is down it shows \"not reachable\" with when it was last seen, and none of its old seats",
    Boolean(R[FAR]?.down) && R[FAR].nodes.length === 0 && new RegExp(`${FAR}: not reachable · last seen (just now|\\d+ min ago), ${R[FAR].count} agents? then`).test(drawnA()),
    drawnA().match(new RegExp(`${FAR}: [^(]*\\([^)]*\\)`))?.[0] ?? JSON.stringify(R[FAR]));
} catch (e) {
  check("self-test ran", false, String(e?.stack ?? e).split("\n").slice(0, 3).join(" "));
} finally {
  for (const id of hostsAdded) try { rig("host", "remove", id); } catch (e) { console.log(`WARN: couldn't remove host ${id}: ${e.message}`); }
  for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  for (const id of asks) {
    if (rigJson("queue", "show", id, "--json")?.state !== "done") {
      try { rig("queue", "update", id, "--state", "done", "--closure-reason", "no-follow-on", "--resolution", "self-test cleanup"); } catch {}
    }
  }
  // The daemon returns each answer to the asker as a "human-answer" row; close the ones from this test's person.
  const receipts = rigJson("queue", "list", "--source", PERSON, "--tag", "human-answer", "--json");
  for (const r of Array.isArray(receipts) ? receipts : receipts?.items ?? []) {
    if (r.state !== "done") try { rig("queue", "update", r.qitemId, "--state", "done", "--closure-reason", "no-follow-on", "--resolution", "self-test: answer receipt"); } catch {}
  }
  try { rig("gateway", "human", "remove", ID); console.log("removed the test person"); } catch (e) { console.log(`WARN: couldn't remove ${ID}: ${e.message}`); }
  rmSync(work, { recursive: true, force: true });
}
const ok = results.length > 0 && results.every(Boolean);
console.log(`${ok ? "PASS" : "FAIL"} (${results.filter(Boolean).length} of ${results.length} checks)`);
process.exit(ok ? 0 : 1);
