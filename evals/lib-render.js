// node lib-render.js PAGE.html JSON_ID  -> prints PASS/FAIL lines: renders, no errors, no h-overflow at 1440 and 400
const fs = require("fs"); const { chromium } = require("playwright");
const [page, id] = process.argv.slice(2);
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>[hidden]{display:none!important}</style></head><body>${fs.readFileSync(page, "utf8")}</body></html>`;
fs.writeFileSync(page + ".wrapped.html", html);
(async () => {
  const b = await chromium.launch();
  for (const [w, scheme] of [[1440, "light"], [400, "dark"]]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 }, colorScheme: scheme });
    const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error" && !/fonts\.g/.test(m.text())) errs.push(m.text()); });
    await p.goto("file://" + require("path").resolve(page + ".wrapped.html")); await p.waitForTimeout(600);
    const over = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    const filled = await p.evaluate(() => [document.body, ...document.querySelectorAll('*')].reduce((n, e) => n + (e === document.body ? e : e.shadowRoot?.querySelector('main') || { innerText: '' }).innerText.length, 0));
    console.log(errs.length ? `FAIL render-${w}: ${errs[0]}` : `PASS render-${w}`);
    console.log(over ? `FAIL no-overflow-${w}: page scrolls sideways` : `PASS no-overflow-${w}`);
    console.log(filled > 300 ? `PASS has-content-${w}` : `FAIL has-content-${w}: ${filled} chars`);
  }
  await b.close();
})().catch((e) => console.log("FAIL render: " + e.message));
