// Steps from an input to what comes of it, for one or more cases.
// Its data: deck/starters/trace.json. How it fits in: components.js.
deckPart('trace', `
  h1 { margin: 6px 0 12px; }
  .label { font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: .11em; color: var(--a); }
  p { margin: 0; color: var(--q); }
  #choices { display: flex; gap: 7px; flex-wrap: wrap; margin: 24px 0 16px; }
  :host(:not([page])) .label { display: none; }
  h1:empty + p:empty + #choices { margin-top: 0; }
  button { cursor: pointer; font: inherit; font-size: 13px; padding: 7px 13px; border: 1px solid var(--l); background: var(--p); color: var(--i); border-radius: 8px; }
  button:hover { background: var(--t); }
  button[aria-pressed=true] { background: var(--w); color: var(--a); border-color: transparent; box-shadow: inset 0 0 0 1px currentColor; }
  button:focus-visible, summary:focus-visible { outline: 2px solid var(--a); outline-offset: 3px; }
  #outcome { padding: 15px 18px; border-radius: 10px; background: var(--t); display: flex; gap: 12px; align-items: baseline; }
  #outcome::before { content: "→"; color: var(--a); font-weight: 700; }
  ol { list-style: none; margin: 28px 0; padding: 0; counter-reset: steps; }
  li { position: relative; padding: 0 0 26px 45px; counter-increment: steps; }
  li::before { content: counter(steps); position: absolute; left: 0; top: 0; width: 26px; line-height: 26px; background: var(--t); color: var(--q); font-size: 12px; border-radius: 50%; border: 1px solid var(--l); text-align: center; }
  li::after { content: ""; position: absolute; left: 13px; top: 28px; bottom: 0; border-left: 1px solid var(--l); }
  li:last-child { padding-bottom: 0; }
  li:last-child::after { display: none; }
  li:last-child::before { background: var(--w); color: var(--a); border-color: var(--a); }
  h2 { font-size: 16px; line-height: 1.55; letter-spacing: -.015em; margin: 0; }
  li p { margin-top: 5px; font-size: 14px; }
  details, .ref { font-size: 12px; margin-top: 6px; }
  code, pre { font-family: var(--m); }
  summary { width: fit-content; max-width: 100%; cursor: pointer; color: var(--a); }
  pre { overflow-x: auto; padding: 14px 16px; background: var(--t); border: 1px solid var(--l); border-radius: 8px; margin-bottom: 0; }
  footer { border-top: 1px solid var(--l); padding-top: 16px; color: var(--q); font-size: 13px; }
  @container (max-width:460px) { li { padding-left: 36px; } button { padding: 6px 10px; } }
  @media (prefers-reduced-motion:no-preference) { button { transition: background-color .14s ease; } }
  :host([page]) main { max-width: 872px; }
`, `
  <main>
    <div class="label">Execution trace</div>
    <h1></h1>
    <p id="intro"></p>
    <div id="choices" role="group" aria-label="Input"></div>
    <div id="outcome" role="status"></div>
    <ol></ol>
    <footer></footer>
  </main>
`, (root, data, host) => {
  const trace = data;
  const choices = root.querySelector('#choices');
  root.querySelector('h1').textContent = trace.title || '';
  root.querySelector('#intro').textContent = trace.intro || '';
  const footer = root.querySelector('footer');
  footer.textContent = [trace.evidence, trace.commit].filter(Boolean).join(' · ');
  footer.hidden = !footer.textContent;
  function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function select(index) {
    const current = trace.cases[index];
    [...choices.children].forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    root.querySelector('#outcome').textContent = current.outcome;
    root.querySelector('ol').replaceChildren(...current.steps.map(step => {
      const row = document.createElement('li');
      row.append(element('h2', step.name), element('p', step.detail));
      if (step.code) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.append(element('code', step.ref || 'View code'));
        details.append(summary, element('pre', step.code));
        row.append(details);
      } else if (step.ref) {
        const ref = element('code', step.ref);
        ref.className = 'ref';
        row.append(ref);
      }
      return row;
    }));
  }
  trace.cases.forEach((item, i) => {
    const button = element('button', item.label);
    button.onclick = () => select(i);
    choices.append(button);
  });
  select(0);
});
