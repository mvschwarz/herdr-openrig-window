// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mike Schwarz. Licensed under the Apache License, Version 2.0; see LICENSE beside this package.
//
// Stand-ins for the Herdr app's mod modules (herdr, gpui-kit, gpui-base), so selftest.mjs can run the real main.js
// under Node. They record what the mod asks of Herdr; they draw nothing. Element builders accept any chain of calls.
export const H = (globalThis.__herdr ??= {
  props: {}, execs: [], badge: undefined, title: undefined, notes: [], runs: [], commands: [], waiters: [], active: "needs",
});

// Any element method returns the element; .child/.children record what was put in, so a test can read the text.
export function el(kind) {
  const node = { kind, kids: [] };
  const proxy = new Proxy(node, {
    get(t, k) {
      if (k === "__node") return t;
      if (k === "then") return undefined;
      if (k === "child") return (c) => { t.kids.push(c); return proxy; };
      if (k === "children") return (cs) => { t.kids.push(...(cs ?? [])); return proxy; };
      if (k === "when") return (cond, f) => (cond ? f(proxy) : proxy);
      return () => proxy;
    },
  });
  return proxy;
}
// Collect every string under a rendered element tree.
export function text(x, out = []) {
  if (typeof x === "string" || typeof x === "number") out.push(String(x));
  else if (x && typeof x === "object" && x.__node) for (const k of x.__node.kids) text(k, out);
  return out;
}
