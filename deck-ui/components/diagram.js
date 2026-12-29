// Boxes and labelled arrows. A box can hold a closer view.
// Its data: deck/starters/diagram.json. How it fits in: components.js.
deckPart('diagram', `
  button{cursor:pointer;color:inherit;font:inherit;background:none;border:0;padding:0;text-align:left;border-radius:6px}
  button:focus-visible,summary:focus-visible{outline:2px solid var(--a);outline-offset:3px}
  button:hover,summary:hover,button[aria-current]{color:var(--a)}
  nav{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;font-size:13px;font-weight:550;color:var(--q)}
  nav:not(:empty){margin-bottom:24px}
  nav button{display:flex;align-items:center;gap:7px}
  nav span{font-size:11px;font-variant-numeric:tabular-nums;background:var(--t);border-radius:50%;padding:3px 5px;min-width:23px;text-align:center}
  nav [aria-current] span{background:var(--a);color:var(--p)}
  h1,h2,p{margin:0}
  #summary{color:var(--q);margin-top:9px;text-wrap:pretty}
  #board{background:radial-gradient(var(--l) .8px,transparent 1px) center / 17px 17px,var(--t);margin:28px 0 0;border:1px solid var(--l);border-radius:12px;position:relative}
  h1:empty + #summary:empty + #board{margin-top:0}
  #nodes{display:grid;grid-template-columns:repeat(var(--count),minmax(0,1fr));gap:clamp(112px,13%,150px);align-items:center;padding:44px 4%;min-height:288px}
  .column{display:grid;justify-items:center;gap:18px;min-width:0}
  .node{width:100%;max-width:210px;border:1px solid var(--l);background:var(--p);padding:16px;border-radius:12px;box-shadow:0 2px 4px #16183508;transition:border-color .14s,background .14s;position:relative}
  .node:hover,.node.connected{border-color:light-dark(#929bad,#8d97ad)}
  .node[aria-pressed=true]{background:var(--w);border-color:var(--a);box-shadow:0 0 0 3px color-mix(in srgb,var(--a) 9%,transparent)}
  .node.external{border-style:dashed}
  .node small{display:flex;align-items:center;gap:6px;color:var(--q);font-size:12px;margin-bottom:7px;line-height:1.3}
  .node svg{flex:none;width:16px;height:16px}
  .node b{display:block;font-size:16px;font-weight:630;letter-spacing:-.02em;line-height:1.3}
  .node em{font:13px/1.45 system-ui,sans-serif;color:var(--q);display:block;margin-top:6px}
  .node[aria-pressed=true] small,.node[aria-pressed=true] b,.next{color:var(--a)}
  .next{float:right;margin-left:4px}
  #wires{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  path{stroke:light-dark(#929bad,#8d97ad);stroke-width:1.4;fill:none}
  path.active{stroke:var(--a);stroke-width:1.8}
  #tip polygon{fill:light-dark(#929bad,#8d97ad)}
  #lit polygon{fill:var(--a)}
  .link{display:block;color:var(--q);font-size:12px;line-height:1.35;padding:4px 5px}
  .wired{position:absolute;width:max-content;transform:translate(-50%,-50%);text-align:center;background:var(--t);font-weight:550}
  .link.connected,.link:hover,.link[aria-pressed=true]{color:var(--a)}
  .link:hover,.link[aria-pressed=true]{background:var(--w);box-shadow:0 0 0 1px var(--a)}
  .link:not(.wired){margin:4px 12px}
  .link:not(.wired):last-child{margin-bottom:12px}
  #info:not([hidden]){margin:26px 4px;display:grid;grid-template-columns:1fr auto;gap:8px 18px;align-items:center}
  #info>*{grid-column:1/-1;min-width:0}
  #info h2{font-size:18px;letter-spacing:-.022em;grid-column:1}
  #info .explore{grid-column:2;grid-row:1;color:var(--a);font-size:13px;font-weight:600;padding:7px 12px;background:var(--w)}
  .explore:hover{text-decoration:underline}
  #info p{max-width:80ch;text-wrap:pretty}
  #info strong{font-weight:620;color:var(--a);margin-right:8px}
  .ref,summary{color:var(--q);font:12.5px/1.5 var(--m);margin-top:5px}
  summary{cursor:pointer}
  pre{margin:12px 0 0;padding:16px 18px;overflow:auto;background:var(--t);border-radius:10px;font:12.5px/1.6 var(--m)}
  .dense #nodes{padding-inline:2%;gap:100px}
  .dense .node{padding:13px 10px}
  .dense .node b{font-size:15px}
  .compact #nodes{grid-template-columns:1fr;gap:14px;padding:24px 12px;min-height:0}
  .compact .node{max-width:340px;padding:11px 15px}
  .compact .column{gap:14px}
  .compact .node small{margin-bottom:3px}
  .compact.stacked #nodes{gap:64px}
  .compact.stacked .column{grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px}
  .compact.stacked .column:has(.node:nth-child(2)) .node{padding:10px 4px;text-align:center}
  .compact.stacked .column:has(.node:nth-child(2)) b{font-size:13px}
  .compact.stacked .column:has(.node:nth-child(2)) small{display:none}
  .compact.stacked .wired{font-size:11px}
  @container (max-width:550px){
    nav{gap:8px 12px;font-size:12px}
    nav span{display:none}
    #info .explore{grid-column:1/-1;grid-row:auto;justify-self:start}
    #board{margin-top:20px}
  }
  .artifact-ref { display:block; width:fit-content; margin-top:9px; font:550 13px/1.5 system-ui,sans-serif; text-decoration:none; color:var(--a) }
  .artifact-ref:hover { text-decoration:underline }
`, `
  <main>
    <nav aria-label="Diagram levels"></nav>
    <h1></h1>
    <p id="summary"></p>
    <section id="board" aria-label="Architecture diagram">
      <svg id="wires" aria-hidden="true">
        <defs>
          <marker id="tip" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><polygon points="0 0,6 3,0 6"/></marker>
          <marker id="lit" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><polygon points="0 0,6 3,0 6"/></marker>
        </defs>
        <g></g>
      </svg>
      <div id="nodes"></div>
      <div id="links"></div>
    </section>
    <section id="info" aria-live="polite"></section>
  </main>
`, (root, data, host) => {
  const $ = selector => root.querySelector(selector);
  const board = $('#board'), info = $('#info'), ns = 'http://www.w3.org/2000/svg';
  const nodes = new Map();
  let edges, view, trail;
  function add(parent, tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  const nameOf = item => item.label || item.id;
  function icon(type) {
    const el = document.createElementNS(ns, 'svg');
    el.setAttribute('viewBox','0 0 24 24');
    el.setAttribute('aria-hidden','true');
    const shape = document.createElementNS(ns, 'path');
    shape.style.stroke = 'currentColor';
    shape.setAttribute('d', /person|user/i.test(type) ? 'M5 21a7 7 0 0 1 14 0M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0' :
      /store|sqlite|table|database/i.test(type) ? 'M3 6a9 3.5 0 1 0 18 0a9 3.5 0 1 0-18 0v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0' :
      /function|code/i.test(type) ? 'M8 6l-6 6 6 6M16 6l6 6-6 6M14 3l-4 18' :
      'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10');
    el.append(shape);
    return el;
  }
  function show(path) {
    const inUse = root.activeElement;
    trail = path;
    view = path.at(-1);
    $('h1').textContent = view.title || '';
    $('#summary').textContent = view.summary || '';
    // Offer direct jumps along an unambiguous path. Forks are chosen on the diagram.
    const levels = path.slice();
    while (true) {
      const children = levels.at(-1).columns.flat().filter(n => n.inside);
      if (children.length !== 1) break;
      levels.push(children[0].inside);
    }
    const nav = $('nav');
    nav.replaceChildren();
    if (levels.length > 1) levels.forEach((level, i) => {
      const btn = add(nav, 'button', level.level || level.title || 'Overview');
      btn.prepend(add(btn, 'span', String(i+1).padStart(2,'0')));
      if (level === view) btn.setAttribute('aria-current','step');
      btn.onclick = () => show(levels.slice(0,i+1));
    });
    nodes.clear();
    $('#nodes').replaceChildren();
    board.style.setProperty('--count', view.columns.length);
    view.columns.forEach((column, index) => {
      const col = add($('#nodes'), 'div', '', 'column');
      for (const n of column) {
        const btn = add(col, 'button', '', n.external ? 'node external' : 'node');
        if (n.type) add(btn, 'small', n.type).prepend(icon(n.type));
        if (n.inside) add(btn, 'span', '↘', 'next').title = 'Contains a diagram';
        add(btn, 'b', nameOf(n));
        if (n.description) add(btn, 'em', n.description);
        btn.onclick = () => select(n);
        nodes.set(n.id, {btn, index, item:n});
      }
    });
    $('#links').replaceChildren();
    $('#wires g').replaceChildren();
    edges = (view.links || []).map(item => {
      const btn = add($('#links'), 'button', item.label, 'link');
      const line = document.createElementNS(ns, 'path');
      $('#wires g').append(line);
      const a = nodes.get(item.from), b = nodes.get(item.to);
      const title = nameOf(a.item) + ' → ' + nameOf(b.item) + ' · ' + item.label;
      btn.setAttribute('aria-label', title);
      btn.onclick = () => select(item);
      return {item, btn, line, a, b, title};
    });
    const items = view.columns.flat();
    select(items.find(n => n.inside) || items.find(n => n.why) || items[0]);
    layout();
    // The button that was pressed is gone. Keep the keyboard here.
    if (inUse) root.querySelector('.node[aria-pressed=true]').focus({ preventScroll: true });
    if (host.whole) window.scrollTo(0,0);
  }
  function select(item) {
    const link = edges.find(e => e.item === item);
    for (const n of nodes.values()) {
      n.btn.setAttribute('aria-pressed', n.item === item);
      n.btn.classList.toggle('connected', n === link?.a || n === link?.b);
    }
    for (const e of edges) {
      const on = e === link || e.a.item === item || e.b.item === item;
      e.btn.setAttribute('aria-pressed', e === link);
      e.btn.classList.toggle('connected', on);
      e.line.classList.toggle('active', on);
      e.line.setAttribute('marker-end', on ? 'url(#lit)' : 'url(#tip)');
    }
    info.replaceChildren();
    add(info, 'h2', link ? link.title : nameOf(item));
    if (!link && item.inside) {
      const btn = add(info, 'button', 'Explore ' + (item.inside.level || item.inside.title) + ' →', 'explore');
      btn.onclick = () => show([...trail,item.inside]);
    }
    if (item.why) {
      const p = add(info, 'p', item.why);
      p.prepend(add(p, 'strong', 'Why'));
    } else if (item.description) add(info, 'p', item.description);
    if (item.code) {
      const details = add(info, 'details');
      add(details, 'summary', item.ref || 'Source');
      add(details, 'pre', item.code);
    } else if (item.ref) add(info, 'div', item.ref, 'ref');
    host.reference(info,item);
    info.hidden = !info.querySelector('.artifact-ref') && !item.inside && !item.why && !item.ref && !item.code && !item.description;
  }
  // Draw adjacent relationships. Keep long, crossing or crowded labels in a readable list.
  function layout() {
    const count = view.columns.length;
    const compact = board.clientWidth < count * 118 + (count-1) * 116;
    const stacked = view.columns.every(c => c.length <= 3 && c.length * 100 <= board.clientWidth);
    board.classList.toggle('dense', !compact && board.clientWidth < count*165 + (count-1)*120);
    board.classList.toggle('compact', compact);
    board.classList.toggle('stacked', stacked);
    const box = $('#wires').getBoundingClientRect();
    const occupied = [];
    for (const {item,btn,line,a,b,title} of edges) {
      btn.classList.remove('wired');
      btn.style.cssText = '';
      btn.textContent = title;
      line.removeAttribute('d');
      if (Math.abs(a.index-b.index) !== 1 || (compact && !stacked)) continue;
      const l = a.btn.getBoundingClientRect(), r = b.btn.getBoundingClientRect();
      const forward = a.index < b.index, sign = forward ? 1 : -1;
      const x = (compact ? l.left+l.width/2 : forward ? l.right : l.left) - box.left;
      const y = (compact ? forward ? l.bottom : l.top : l.top+l.height/2) - box.top;
      const u = (compact ? r.left+r.width/2 : forward ? r.left : r.right) - box.left;
      const v = (compact ? forward ? r.top : r.bottom : r.top+r.height/2) - box.top;
      const mid = (x+u)/2, height = (y+v)/2;
      const branches = Math.max(view.columns[a.index].length, view.columns[b.index].length);
      const target = view.columns[b.index].length >= view.columns[a.index].length;
      const labelX = compact ? (target ? u : x) : mid;
      const labelY = !compact || branches === 1 ? height : target ? (y+2*v)/3 : (2*y+v)/3;
      const width = compact ? (board.clientWidth-24)/branches-6 : Math.abs(x-u)-16;
      btn.textContent = item.label;
      btn.classList.add('wired');
      btn.style.cssText = 'left:'+labelX+'px;top:'+labelY+'px;max-width:'+width+'px';
      const rect = btn.getBoundingClientRect();
      if (rect.height > (compact ? 36 : 62) || occupied.some(o =>
         o.right > rect.left && o.left < rect.right && o.bottom+6 > rect.top && o.top-6 < rect.bottom)) {
        btn.classList.remove('wired');
        btn.style.cssText = '';
        btn.textContent = title;
        continue;
      }
      occupied.push(rect);
      const bend = target ? (3*y+v)/4 : (y+3*v)/4;
      if (compact && branches > 1) {
        line.setAttribute('d', 'M'+x+' '+y+' V'+bend+' H'+u+' V'+(v-sign*3));
        continue;
      }
      const curve = [mid,y, mid,v, u-sign*3,v];
      line.setAttribute('d', 'M'+x+' '+y+(compact ? ' V'+(v-sign*3) : ' C'+curve.join(' ')));
    }
  }
  host.keys((e, target) => {
    const buttons = [...root.querySelectorAll('.node,.link')];
    const selected = buttons.find(btn => btn.getAttribute('aria-pressed') === 'true');
    const explore = $('.explore');
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = buttons[(buttons.indexOf(selected)+step+buttons.length)%buttons.length];
      next.click();
      next.focus();
    } else if (e.key === 'Escape' && $('details[open]')) {
      $('details').open = false;
      selected.focus();
    } else if ((e.key === 'ArrowLeft' || e.key === 'Escape') && trail.length > 1) {
      show(trail.slice(0,-1));
    } else if (e.key === 'ArrowRight' && explore) explore.click();
    else if (e.key === 'Enter' && (target === document || target === selected || target === document.body)) {
      if (explore) explore.click();
      else if ($('summary')) {
        $('summary').click();
        $('details').scrollIntoView({block:'nearest'});
      } else return;
    } else return;
    e.preventDefault();
  });
  show([data]);
  new ResizeObserver(layout).observe($('#nodes'));
});
