// Elements any Deck page can use, Markdown or HTML, live or exported. Deck
// adds this file to a page that uses one. It must run as a plain script, so it
// imports and exports nothing.
//
//   <deck-compare before="FILE" after="FILE"
//                 before-says="They overlap" after-says="They stack"></deck-compare>
//   <deck-output><pre>old output</pre><pre>new output</pre></deck-output>
//
// A FILE is one in media/. Both take labels="Old, New" in place of Before and After.
//
// Larger ones have a file each in components/ and take their data as JSON:
//
//   <deck-diagram><script type="application/json">{"columns": …}<\/script></deck-diagram>
//
// They draw text only as text, never as HTML: a comment runs them in Deck
// itself, outside the sandbox pages have.
// So do <deck-map>, <deck-source> and <deck-trace>. `deck artifact diagram`
// prints example data, or saves a page that is only that, marked `page`.
(() => {
  if (customElements.get('deck-compare')) return;

  const make = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const labels = (el) => {
    const [a, b] = (el.getAttribute('labels') || '').split(',').map((s) => s.trim());
    return [a || 'Before', b || 'After'];
  };
  // Deck's colours where it sets them, else ones that suit a page of its own.
  const LOOK = `
    :host { --l: var(--border, light-dark(#d9dce5, #404856)); --q: var(--fg-muted, light-dark(#59647a, #a3afbf));
      --a: var(--accent, light-dark(#5146c7, #b7b3ff)); --p: var(--bg, light-dark(#fff, #22272e)); --t: var(--bg-subtle, light-dark(#f7f8fc, #1d2229));
      --i: var(--fg, light-dark(#202534, #dce3ec)); --w: var(--accent-subtle, light-dark(#f2f1ff, #343052)); --m: var(--mono, ui-monospace, "SF Mono", Consolas, monospace);
      display: block; margin: 20px 0; font: 13px/1.45 var(--sans, system-ui, sans-serif); }
    :host([hidden]) { display: none; }
    * { box-sizing: border-box; }`;

  class Compare extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;
      const root = this.attachShadow({ mode: 'open' });
      const names = labels(this);
      const sides = ['before', 'after'].map((side, i) => {
        const says = this.getAttribute(side + '-says') || '';
        const img = make('img', { alt: says || names[i], draggable: false });
        const fig = make('figure', { className: side }, make('b', { textContent: names[i] }), img, make('figcaption', { textContent: says }));
        img.onload = () => this.fit();
        img.onerror = () => {
          img.replaceWith(make('p', { textContent: `${names[i]}: ${this.getAttribute(side)?.startsWith('data:') ? 'picture' : this.getAttribute(side) || 'no picture'} can't be shown` }));
          this.broken = true;
          this.show('side');
        };
        img.src = this.getAttribute(side) || 'data:,';
        return fig;
      });
      this.imgs = sides.map((f) => f.querySelector('img'));
      const button = (text, onclick) => make('button', { type: 'button', textContent: text, onclick });
      this.modes = { slide: button('Drag', () => this.show('slide')), side: button('Side by side', () => this.show('side')) };
      this.full = button('Full size', () => (this.dialog.open ? this.dialog.close() : this.enlarge()));
      this.range = make('input', { type: 'range', min: 0, max: 100, step: 1, value: 50, title: 'Drag, or press Space to flip', oninput: () => this.at(this.range.value) });
      this.range.setAttribute('aria-label', `How much of ${names[0]} shows`);
      const line = make('i');
      this.stage = make('div', { className: 'stage' }, ...sides, line, this.range);
      this.box = make('div', { className: 'box' }, make('div', { className: 'bar' }, this.modes.slide, this.modes.side, this.full), this.stage,
        make('div', { className: 'keys' }, ...names.map((name, i) => make('span', {}, make('b', { textContent: name }), ' ' + (this.getAttribute(['before', 'after'][i] + '-says') || '')))));
      this.dialog = make('dialog');
      this.dialog.setAttribute('aria-label', `${names[0]} and ${names[1]} at full size`);
      this.dialog.onclose = () => {
        this.full.textContent = 'Full size';
        root.append(this.box);
        this.fit();
        this.full.focus();
      };
      // Anywhere on the picture drags, not only the line.
      const drag = (e) => {
        const r = this.stage.getBoundingClientRect();
        this.at(((e.clientX - r.left) / r.width) * 100);
      };
      this.range.onpointerdown = (e) => {
        if (e.button) return;
        e.preventDefault();
        this.range.focus({ preventScroll: true });
        this.range.setPointerCapture(e.pointerId);
        drag(e);
      };
      this.range.onpointermove = (e) => { if (this.range.hasPointerCapture(e.pointerId)) drag(e); };
      this.box.onkeydown = (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === ' ' && e.target === this.range) {
          e.preventDefault();
          if (!e.repeat) this.at(this.range.value > 50 ? 0 : 100);
        }
        // Deck has keys of its own for these.
        if (/^(Arrow|Page|Home|End|Enter| )/.test(e.key) || (e.key === 'Escape' && this.dialog.open)) e.stopPropagation();
      };
      root.append(make('style', { textContent: LOOK + `
        .one { width: min(100%, var(--wide), var(--tall, 70vh) * var(--ratio)); }
        .keys { display: flex; justify-content: space-between; gap: 24px; margin-top: 8px; color: var(--q); }
        .keys span:last-child { text-align: right; }
        .keys b { color: var(--a); }
        .two .keys { display: none; }
        .bar { display: flex; gap: 4px; margin-bottom: 8px; }
        button { padding: 4px 10px; border: 0; border-radius: 6px; background: none; color: var(--q); font: 500 12px var(--sans, system-ui, sans-serif); cursor: pointer; }
        button:hover { background: var(--t); }
        button[aria-pressed=true] { color: var(--a); background: var(--t); }
        button:last-child { margin-left: auto; }
        button:focus-visible { outline: 2px solid var(--a); }
        figure { margin: 0; min-width: 0; }
        img { display: block; width: 100%; user-select: none; }
        figcaption, p { margin: 6px 0 0; color: var(--q); }
        .side { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .side b { display: block; margin-bottom: 6px; color: var(--q); }
        .side img { height: auto; max-height: 70vh; object-fit: contain; object-position: 0 0; border: 1px solid var(--l); border-radius: 12px; }
        .side i, .side input { display: none; }
        .slide { --at: 50%; position: relative; overflow: hidden; aspect-ratio: var(--ratio); border: 1px solid var(--l); border-radius: 12px; background: var(--t); }
        .slide figure { position: absolute; inset: 0; }
        .slide .before { clip-path: inset(0 calc(100% - var(--at)) 0 0); }
        .slide .after { clip-path: inset(0 0 0 var(--at)); }
        .slide img { height: 100%; object-fit: fill; }
        .slide :is(b, figcaption) { display: none; }
        .slide i { position: absolute; top: 0; bottom: 0; left: var(--at); width: 2px; margin-left: -1px; background: #fff; box-shadow: 0 0 0 1px #0006; pointer-events: none; }
        .slide i::after { content: ''; position: absolute; top: 50%; left: 50%; width: 32px; height: 32px; translate: -50% -50%; border-radius: 50%; box-shadow: 0 0 0 1px #0004, 0 2px 8px #0004;
          background: #fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%231f2335' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 8-4 4 4 4m6-8 4 4-4 4'/%3E%3C/svg%3E"); }
        .slide input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize; touch-action: pan-y; }
        .slide:has(input:focus-visible) { outline: 2px solid var(--a); outline-offset: 2px; }
        dialog { width: 100vw; height: 100dvh; max-width: none; max-height: none; padding: 12px 16px; border: 0; background: var(--p); }
        dialog .one { margin: auto; --tall: calc(100dvh - 100px); --wide: 100vw; }
        dialog .side img { max-height: calc(100dvh - 120px); }
        @media (pointer: coarse) { button { padding: 9px 12px; } }` }), this.box, this.dialog);
      this.show('slide');
    }

    // Pictures of another shape would be stretched to line up: show those apart.
    fit() {
      const [a, b] = this.imgs.map((i) => i.naturalWidth / i.naturalHeight || 0);
      if (!a || !b) return;
      this.box.style.setProperty('--ratio', a);
      if (!this.dialog.open) this.box.style.setProperty('--wide', Math.max(this.imgs[0].naturalWidth, 480) + 'px');
      else this.box.style.removeProperty('--wide');
      if (Math.abs(a / b - 1) > 0.02) {
        this.broken = true;
        this.show('side');
        this.modes.slide.title = 'The pictures have different shapes, so they are shown side by side';
      }
    }

    show(mode) {
      if (this.broken) mode = 'side';
      this.modes.slide.disabled = !!this.broken;
      this.stage.className = 'stage ' + mode;
      this.box.className = 'box ' + (mode === 'slide' ? 'one' : 'two');
      for (const [name, b] of Object.entries(this.modes)) b.setAttribute('aria-pressed', String(name === mode));
    }

    at(percent) {
      const x = Math.min(100, Math.max(0, +percent));
      this.range.value = x;
      this.stage.style.setProperty('--at', x + '%');
    }

    enlarge() {
      this.dialog.append(this.box);
      this.full.textContent = 'Close';
      this.dialog.showModal();
      this.fit();
      this.range.focus();
    }
  }

  // The lines only one side has are marked.
  class Output extends HTMLElement {
    connectedCallback() {
      // A parser may still be adding the two blocks.
      if (this.shadowRoot || this.children.length < 2) {
        if (!this.shadowRoot && document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => this.connectedCallback(), { once: true });
        return;
      }
      const lines = [...this.children].slice(0, 2).map((e) => e.textContent.replace(/^\n|\n$/g, '').split('\n'));
      const names = labels(this);
      this.attachShadow({ mode: 'open' }).append(make('style', { textContent: LOOK + `
        :host { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
        b { color: var(--q); }
        pre { margin: 6px 0 0; padding: 14px; overflow-x: auto; border: 1px solid var(--l); border-radius: 12px; background: var(--t); font: 12.5px/1.6 var(--mono, ui-monospace, monospace); }
        mark { color: inherit; border-radius: 3px; background: var(--danger-subtle, light-dark(#ffebe9, #e5534b40)); }
        section:last-child mark { background: var(--success-subtle, light-dark(#ddf7ed, #46954a40)); }
        @media (max-width: 700px) { :host { grid-template-columns: minmax(0, 1fr); } }` }),
      ...lines.map((mine, i) => {
        const theirs = new Set(lines[1 - i]);
        return make('section', {}, make('b', { textContent: names[i] }), make('pre', { tabIndex: 0 }, ...mine.flatMap((line, n) => [n ? '\n' : '',
          line.trim() && !theirs.has(line) ? make('mark', { textContent: line }) : line])));
      }));
    }
  }

  // What the elements in components/ share. draw(root, data, host) fills the
  // markup from the data. An element that is the whole page is larger, and
  // has the keyboard from the start.
  const PART = LOOK + `
    :host { container-type: inline-size; --h: 17px; color: var(--i); font: 15px/1.55 var(--sans, system-ui, sans-serif); overflow-wrap: anywhere; }
    :host([page]) { margin: 0; --h: clamp(24px, 3.2cqi, 33px); }
    :host([page]) main { max-width: 1110px; margin: auto; padding: clamp(22px, 5cqi, 56px) clamp(16px, 4cqi, 44px); }
    [hidden], h1:empty { display: none !important; }
    h1 { margin: 0; font-size: var(--h); font-weight: 650; line-height: 1.25; letter-spacing: -.03em; text-wrap: balance; }
    .artifact-ref { display: block; width: fit-content; margin-top: 9px; font-size: 13px; font-weight: 550; text-decoration: none; color: var(--a); }
    .artifact-ref:hover { text-decoration: underline; }`;
  globalThis.deckPart = (name, css, markup, draw) => {
    if (customElements.get('deck-' + name)) return;
    customElements.define('deck-' + name, class extends HTMLElement {
      get whole() { return this.hasAttribute('page'); }

      connectedCallback() {
        if (this.shadowRoot) return;
        // The parser may not have reached the data yet.
        if (document.readyState === 'loading') return document.addEventListener('DOMContentLoaded', () => this.connectedCallback(), { once: true });
        const root = this.attachShadow({ mode: 'open' });
        root.innerHTML = `<style>${PART}${css}</style>${markup}`;
        try {
          const data = this.querySelector('script[type="application/json"]');
          if (!data) throw new Error('it needs its data in <script type="application/json">');
          draw(root, JSON.parse(data.textContent), this);
          // Keys used in here are not Deck's: typing, pressing a button, or
          // moving around (keys, below, which ran first).
          if (!this.whole) this.addEventListener('keydown', (e) => {
            if (e.defaultPrevented || e.key === 'Enter' || e.key === ' ' || (e.composedPath()[0].matches('input') && !e.ctrlKey && !e.metaKey && e.key !== 'Escape')) e.stopPropagation();
          });
        } catch (e) {
          console.error(e);
          root.replaceChildren(root.firstChild, make('p', { textContent: `This ${name} can't be shown: ${e.message}` }));
        }
      }

      keys(press) {
        (this.whole ? document : this).addEventListener('keydown', (e) => {
          if (!e.altKey && !e.metaKey && !e.ctrlKey && !e.defaultPrevented) press(e, e.composedPath()[0]);
        });
      }

      // Another page here, or code by its name: ../../src/queue.js#createQueue.
      reference(parent, item) {
        if (typeof item.href !== 'string') return;
        const file = item.href.replace(/^\.\//, '');
        const code = /^\.\.\/\.\.\/[^?\\:\x00-\x1f]+$/.test(file);
        if (!code && (!/^[^.][^/]*\.(md|html)$/i.test(file) || /[/\\:?#\x00-\x1f]/.test(file))) return;
        const label = item.linkText || (code ? file.split(/[/#]/).pop() : file.replace(/\.\w+$/, '').replace(/[-_]/g, ' '));
        const a = make('a', { className: 'artifact-ref', textContent: label + ' →' });
        a.dataset.artifact = '';
        a.setAttribute('href', code ? file : './' + file);
        parent.append(a);
      }
    });
  };

  customElements.define('deck-compare', Compare);
  customElements.define('deck-output', Output);
})();
