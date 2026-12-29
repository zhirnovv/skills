// Code beside notes on what each range of lines does.
// Its data: deck/starters/source.json. How it fits in: components.js.
deckPart('source', `
  .wrap { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
  code, pre, h1, .where, .no { font-family: var(--m); }
  code { font-size: 12.5px; }
  h1 { font-size: 15px; font-weight: 600; letter-spacing: 0; }
  :host([page]) h1 { font-size: 22px; }
  p, pre, ul, ol, dl, dd { margin: 0; }
  header p { margin-top: 4px; color: var(--q); }

  /* One frame, two equal panes. The longer one scrolls. */
  .frame { display: grid; grid-template: minmax(0, 1fr) / repeat(2, minmax(0, 1fr)); max-height: min(640px, 80vh); overflow: hidden; border: 1px solid var(--l); border-radius: 12px; background: var(--p); }
  .pane { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }
  .pane + .pane { border-left: 1px solid var(--l); }
  .bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; height: 40px; padding: 0 16px; border-bottom: 1px solid var(--l); color: var(--q); font-size: 13px; white-space: nowrap; }
  .bar b { overflow: hidden; text-overflow: ellipsis; color: var(--i); font-weight: 600; }
  .bar .where { font-size: 12.5px; font-weight: 500; direction: rtl; }
  .scroll { position: relative; overflow: auto; overscroll-behavior: auto; }
  .code { background: var(--t); }
  .code .scroll { padding: 10px 0; }

  .ln { display: grid; grid-template-columns: 3px 44px minmax(0, 1fr); font-size: 12.5px; line-height: 1.65; }
  .ln.has { cursor: pointer; }
  .no { padding-right: 12px; text-align: right; color: var(--q); user-select: none; font-variant-numeric: tabular-nums; }
  .src { padding: 0 16px 0 calc(var(--in) * 1ch); text-indent: calc(var(--in) * -1ch); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
  .ln.hl { background: var(--w); }
  .ln.hl i { background: var(--a); }
  .ln.hl .no { color: var(--a); }
  .ln.flag .no { color: light-dark(#b9480c,#f0a04b); font-weight: 600; }
  .com { color: var(--q); }
  .str { color: light-dark(#1f7a4d,#5fc98f); }

  .steps { padding: 8px; list-style: none; }
  .step { display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 2px 8px; width: 100%; padding: 9px 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; font-size: 14px; line-height: 1.5; text-align: left; cursor: pointer; }
  .step:hover { background: var(--t); }
  .step[aria-pressed=true] { background: var(--w); }
  .step:focus-visible { outline: 2px solid var(--a); outline-offset: -2px; }
  .step code { padding-top: 2px; color: var(--q); font-size: 12.5px; line-height: 1.5; font-variant-numeric: tabular-nums; }
  .step[aria-pressed=true] code { color: var(--a); }
  .step b { font-weight: 600; }
  .step span { grid-column: 2; color: var(--q); }

  /* The rest, as one list with its labels in a column. */
  .facts { font-size: 14px; }
  .facts > div { display: grid; grid-template-columns: 124px minmax(0, 1fr); gap: 16px; padding: 11px 0; border-bottom: 1px solid var(--l); }
  .facts > div:first-child { padding-top: 0; }
  .facts > div:last-child { padding-bottom: 0; border: 0; }
  dt { color: var(--q); font-size: 13px; font-weight: 550; line-height: 21px; }
  .facts ul { display: grid; gap: 6px; padding: 0; list-style: none; }
  .facts ul.names { display: flex; flex-wrap: wrap; gap: 4px 18px; }
  .soft { color: var(--q); }
  .good, .warn { font-size: 13px; font-weight: 550; white-space: nowrap; }
  .good { color: light-dark(#1f7a4d,#5fc98f); }
  .warn { color: light-dark(#b9480c,#f0a04b); }
  .facts pre { margin-top: 8px; padding: 10px 14px; border-radius: 8px; background: var(--t); font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; }

  @container (max-width:720px) {
    .frame { grid-template: auto auto / minmax(0, 1fr); max-height: none; }
    .pane { max-height: 60vh; }
    .pane + .pane { border-left: 0; border-top: 1px solid var(--l); }
    .facts > div { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  }
`, `
  <main class="wrap">
    <header><h1></h1><p id="job"></p></header>
    <div class="frame">
      <section class="pane code" aria-label="Code"><div class="bar"><b class="where"></b><span id="size"></span></div><div class="scroll" id="code" tabindex="0"></div></section>
      <section class="pane" aria-label="Steps"><div class="bar"><b>How it works</b><span id="count"></span></div><ol class="scroll steps"></ol></section>
    </div>
    <dl class="facts"></dl>
  </main>
`, (root, data, host) => {
  const U = data;
  const $ = (selector) => root.querySelector(selector);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // edges may carry <code>…</code> for identifiers; everything else is escaped
  const rich = (s) => esc(s).replace(/&lt;code&gt;(.*?)&lt;\/code&gt;/g, "<code>$1</code>");
  const lines = (U.code || "").replace(/\n$/, "").split("\n");
  const start = Number(U.start) || 1, end = start + lines.length - 1;
  const steps = (U.steps || []).map((s) => ({ ...s, from: Number(s.from), to: Number(s.to) }));
  const range = (a, b) => (b > a ? a + "–" + b : String(a));
  const many = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  $("h1").textContent = U.signature || U.name || U.file;
  $("#job").textContent = U.job || "";
  $("#job").hidden = !U.job;
  // Cut on the left when it is long, so the filename stays.
  $(".where").innerHTML = `<bdi>${esc(U.file)}:${range(start, end)}</bdi>`;
  $(".where").title = U.file;
  $("#size").textContent = U.commit ? "at " + U.commit : many(lines.length, "line");
  $("#count").textContent = many(steps.length, "step");

  const ext = (U.file || "").split(".").pop();
  const comment = ["py", "rb", "sh", "yaml", "yml", "toml"].includes(ext) ? /(#.*)$/ : /(\/\/.*)$/;
  const paint = (src) => {
    let h = esc(src);
    h = h.replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;|&#39;(?:[^&]|&(?!#39;))*?&#39;)/g, '<span class="str">$1</span>');
    const m = src.match(comment);
    if (m && !/["'`]/.test(src.slice(0, m.index))) h = esc(src.slice(0, m.index)) + `<span class="com">${esc(m[1])}</span>`;
    return h;
  };
  // A string that runs over several lines, such as a docstring.
  let open = false;
  const paintLine = (src) => {
    const turns = ext === "py" && (src.match(/\"\"\"|'''/g) || []).length % 2 === 1, inside = open;
    if (turns) open = !open;
    return inside || (turns && /^\s*["']/.test(src)) ? `<span class="str">${esc(src)}</span>` : paint(src);
  };
  const stepAt = (n) => steps.findIndex((s) => s.from <= n && n <= s.to);
  const flags = new Set(U.flags || []);
  $("#code").innerHTML = lines.map((l, i) => {
    const n = start + i;
    // Long lines wrap, two characters in from where they started.
    const indent = l.match(/^\s*/)[0].replaceAll("\t", "    ").length + 2;
    return `<div class="ln${stepAt(n) >= 0 ? " has" : ""}${flags.has(n) ? " flag" : ""}" data-n="${n}"${flags.has(n) ? ' title="Worth a look"' : ""}><i></i><span class="no">${n}</span><code class="src" style="--in:${indent}">${paintLine(l) || " "}</code></div>`;
  }).join("");
  $(".steps").innerHTML = steps.map((s) => `<li><button type="button" class="step"><code>${range(s.from, s.to)}</code><b>${esc(s.title)}</b>${s.text ? `<span>${esc(s.text)}</span>` : ""}</button></li>`).join("");
  if (!steps.length) {
    $(".pane + .pane").remove();
    $(".frame").style.gridTemplateColumns = "minmax(0, 1fr)";
  }

  const list = (items, one, cls = "") => items?.length ? `<ul class="${cls}">${items.map((x) => `<li>${one(x)}</li>`).join("")}</ul>` : "";
  const name = (c) => `${c.kind && c.kind !== "call" ? `<span class="soft">${esc(c.kind)}</span> ` : ""}<code>${esc(c.label)}</code>${c.n > 1 ? ` <span class="soft">×${esc(c.n)}</span>` : ""}`;
  const r = U.ran;
  $(".facts").innerHTML = [
    ["Called by", U.callers && (list(U.callers, name, "names") || '<span class="soft">Nothing found</span>')],
    ["Uses", list(U.out, name, "names")],
    ["Why", list(U.why, (w) => `${esc(w.choice)}. ` + (w.quote ? `<span class="soft">“${esc(w.quote)}”</span> <code class="soft">${esc(w.source)}</code>` : `<span class="soft">${esc(w.guess)}</span> <span class="warn">A guess</span>`))],
    ["Assumes", list(U.assumptions, (a) => `${esc(a.text)}. ` + (a.by ? `<span class="soft">${rich(a.by)}</span>` : '<span class="warn">Nothing ensures it</span>'))],
    ["Watch out", list(U.edges, rich)],
    ["Open", list(U.open, esc)],
    ["Tried", r && `${r.claim ? `${esc(r.claim)}. ` : ""}${r.verdict ? `<span class="${r.verdict === "proven" ? "good" : "warn"}">${esc(r.verdict[0].toUpperCase() + r.verdict.slice(1))}</span>` : ""}<pre>$ ${esc(r.cmd)}${r.output ? "\n" + esc(r.output) : ""}</pre>`],
    ["Next", esc(U.next)],
  ].filter(([, text]) => text).map(([label, text]) => `<div><dt>${label}</dt><dd>${text}</dd></div>`).join("");
  $(".facts").hidden = !$(".facts").childElementCount;

  const buttons = [...root.querySelectorAll(".step")];
  // Bring it into view inside its own pane. The page stays where it is.
  function reveal(pane, first, last) {
    if (first.offsetTop >= pane.scrollTop && last.offsetTop + last.offsetHeight <= pane.scrollTop + pane.clientHeight) return;
    pane.scrollTo({ top: Math.max(0, first.offsetTop - pane.clientHeight / 4), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function pick(i, move = true) {
    const s = steps[i];
    buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
    const lit = [...root.querySelectorAll(".ln")].filter((l) => {
      const on = s.from <= +l.dataset.n && +l.dataset.n <= s.to;
      l.classList.toggle("hl", on);
      return on;
    });
    if (!move) return;
    if (lit.length) reveal($("#code"), lit[0], lit.at(-1));
    reveal($(".steps"), buttons[i], buttons[i]);
  }
  buttons.forEach((b, i) => { b.onclick = () => pick(i); });
  $("#code").onclick = (e) => {
    const i = stepAt(+e.target.closest(".ln")?.dataset.n);
    if (i >= 0 && !root.getSelection?.()?.toString()) pick(i);
  };
  host.keys((e, target) => {
    const at = buttons.indexOf(target?.closest?.(".step")), to = at + { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (at < 0 || !buttons[to]) return;
    e.preventDefault();
    buttons[to].focus({ preventScroll: true });
    pick(to);
  });
  if (steps.length) pick(0, false);
});
