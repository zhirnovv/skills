// A module: its files, who calls them and what they use.
// Its data: deck/starters/map.json. How it fits in: components.js.
deckPart('map', `
  * { min-width:0 }
  button,input { color:inherit; background:none; border:0; padding:0; font:inherit; text-align:left; border-radius:7px }
  button,summary { cursor:pointer }
  button:focus-visible,input:focus-visible,summary:focus-visible { outline:2px solid var(--a); outline-offset:3px }
  button:hover:not(:disabled),summary:hover { color:var(--a) }
  button:disabled { cursor:default; opacity:.35 }
  button { transition:background .15s,color .15s,border-color .15s }
  svg.icon { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; stroke-width:1.65 }
  code,pre { font:12.5px/1.55 var(--m) }
  h1,h2,h3,p,pre { margin:0 }
  header,.controls,.switch,.history,.name,.stats,.symbol,.caption,.more { display:flex; align-items:center; gap:8px }
  header { justify-content:space-between; flex-wrap:wrap; gap:14px }
  h1 span { color:var(--q); font-weight:450 }
  #intro { margin:9px 0 0; color:var(--q); text-wrap:pretty }
  .controls { gap:16px }
  .history { gap:3px }
  .history button { padding:7px; display:grid; place-items:center; color:var(--q) }
  .history button:enabled:hover { background:var(--t) }
  .switch { gap:2px; padding:3px; border-radius:10px; background:var(--t); border:1px solid var(--l) }
  .switch button { display:flex; align-items:center; gap:7px; padding:5px 11px; font-size:13px; font-weight:550; color:var(--q) }
  .switch [aria-pressed=true] { background:var(--p); color:var(--a); box-shadow:0 1px 4px #1618351c,0 0 0 1px var(--l) }
  #board,#files { margin-top:26px }
  #board {
    position:relative; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1.08fr);
    min-height:294px; gap:9%; padding:30px 3.5% 34px; align-items:center;
    border-radius:12px; border:1px solid var(--l);
    background:radial-gradient(var(--l) .8px,transparent 1px) center / 17px 17px,var(--t);
  }
  #wires { pointer-events:none; position:absolute; inset:0; height:100%; width:100%; overflow:visible }
  #wires path { stroke:light-dark(#a7a6cd,#75759c); fill:none; stroke-width:1.6 }
  #wires path.active { stroke:var(--a); stroke-width:2.1 }
  #wires circle { fill:light-dark(#a7a6cd,#75759c) }
  #wires circle.active { fill:var(--a) }
  .side,.hub { position:relative }
  .side { display:grid; gap:8px; align-content:center }
  .side h3,.caption { font-weight:550; font-size:12px; letter-spacing:.01em; color:var(--q) }
  .side h3 { margin:0 0 3px 3px }
  .side h3 span { font-weight:400; padding-left:5px; font-variant-numeric:tabular-nums }
  .empty { color:var(--q); font-size:13px; margin-left:3px }
  .node,.hub { background:var(--p); box-shadow:0 2px 4px #16183506; border-radius:10px; border:1px solid var(--l); width:100% }
  .node { display:flex; align-items:center; gap:9px; padding:10px 12px }
  .node:hover,.node:focus-visible { border-color:var(--a) }
  .name { font:500 13px/1.5 var(--m); overflow-wrap:anywhere }
  .node svg,.name svg { color:var(--q) }
  .node:hover svg,.node:focus-visible svg { color:inherit }
  svg.use { color:light-dark(#197870,#79daca) }
  .mult { font:12px/1.5 system-ui,sans-serif; color:var(--q); margin-left:auto; flex:none }
  .hub { padding:19px; border-color:var(--a); border-radius:13px; box-shadow:0 0 0 4px color-mix(in srgb,var(--a) 8%,transparent),0 4px 12px #16183508 }
  .hub .name { color:var(--a); font-size:16px; font-weight:650; letter-spacing:-.03em }
  .hub .icon { width:19px; height:19px; color:inherit }
  .hub p { margin-top:9px; font-size:14px; line-height:1.45 }
  .hub .action { margin-left:auto; width:16px; opacity:.68 }
  .hub:hover { background:var(--w) }
  .hub:hover .action { opacity:1 }
  .stats { flex-wrap:wrap; gap:4px 12px; font-size:12px; color:var(--q); font-variant-numeric:tabular-nums }
  .hub .stats { margin-top:15px; padding-top:11px; border-top:1px solid var(--l) }
  .stat { white-space:nowrap }
  .mark { display:inline-block; margin-right:5px; font:500 12px/1.5 system-ui,sans-serif; color:var(--a) }
  .warning { color:light-dark(#9d5313,#fbc285) }
  .more { color:var(--a); font-size:13px; justify-self:start; padding:3px }
  #detail { margin:24px 3px 0 }
  #detail h2 { font-size:15px; font-weight:600; letter-spacing:-.02em; margin-top:18px }
  #detail p { margin:9px 0 4px; text-wrap:pretty }
  #detail strong { color:var(--a); font-weight:620; margin-right:8px }
  .ref { color:var(--q); font-size:12px }
  .symbol { padding:10px 0; flex-wrap:wrap; gap:4px 16px; border-bottom:1px solid var(--l) }
  .symbol .name { color:var(--a); font-weight:600 }
  .symbol .ref { font-family:var(--m) }
  .symbol .mult { flex:none }
  .symbol p { flex-basis:100% }
  details { margin-top:14px }
  summary { color:var(--a); font-size:13px; font-weight:550; width:fit-content }
  pre { margin-top:10px; padding:14px 16px; overflow:auto; border-radius:10px; background:var(--t) }
  pre span { display:inline-block; user-select:none; color:var(--q); min-width:3ch; margin-right:16px; text-align:right }
  footer { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr)); gap:20px; margin:26px 3px 0; font-size:14px }
  footer h3 { margin-bottom:5px; font-size:13px; font-weight:600; color:var(--q) }
  footer p { text-wrap:pretty }
  #method { color:var(--q); font-size:12px; margin:26px 3px 0 }
  #files input { padding:10px 13px; border:1px solid var(--l); font-size:14px; width:100%; background:var(--t) }
  .group { margin-top:20px }
  .row { display:grid; grid-template-columns:minmax(0,1fr) repeat(3,72px); align-items:center; width:100%; text-align:right; gap:10px; padding:12px; font-size:13px; font-variant-numeric:tabular-nums; border-bottom:1px solid var(--l); border-radius:0 }
  .row>span:first-child,.row b { text-align:left }
  .row small { color:var(--q); display:block; font-size:13px; margin-top:3px }
  .row[aria-current] { background:var(--w); color:var(--a) }
  .row:hover { background:var(--t) }
  .head { color:var(--q); font-size:12px }
  .head button { text-align:right }
  .head button:first-child { text-align:left }
  .head .sorted { color:var(--a) }
  .row.other { grid-template-columns:minmax(0,1fr) }
  @container (max-width:880px) {
    #board { gap:6%; padding-inline:2.5% }
    .node { padding:9px 8px; gap:6px }
    .node .name { gap:6px; font-size:12px }
    .hub { padding:14px }
    .hub .name { font-size:14px }
  }
  @container (max-width:675px) {
    #board { grid-template-columns:1fr; gap:35px; padding:20px 14px }
    .side { grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr)); gap:7px }
    .side h3,.more,.empty { grid-column:1/-1 }
    .side h3 { margin:0 }
    .node { align-content:center }
    .hub { width:min(100%,360px); justify-self:center }
    .hub .stats { margin-top:10px; padding-top:8px }
    .hub p { margin-top:5px }
    .controls { flex-direction:row-reverse; width:100%; justify-content:space-between }
    #board,#files { margin-top:18px }
    .row { grid-template-columns:minmax(0,1fr) 42px 47px 66px; gap:4px; padding:12px 4px }
    .row small { font-size:12px }
    .row .icon { display:none }
    .head { font-size:11px }
    .row .name { font-size:12px }
    .row .name span { overflow-wrap:anywhere }
  }
  @media(prefers-reduced-motion:reduce) { button { transition:none } }
  .artifact-ref { display:block; width:fit-content; margin-top:9px; font:550 13px/1.5 system-ui,sans-serif; text-decoration:none; color:var(--a) }
  .artifact-ref:hover { text-decoration:underline }
`, `
  <main>
    <header>
      <h1 id="title"></h1>
      <div class="controls">
        <div class="history">
          <button id="back" title="Back" aria-label="Previous node"></button>
          <button id="forward" title="Forward" aria-label="Next node"></button>
        </div>
        <div class="switch" role="group" aria-label="View">
          <button id="graphView" aria-controls="graph">Map</button>
          <button id="fileView" aria-controls="files">Files</button>
        </div>
      </div>
    </header>
    <p id="intro"></p>
    <section id="graph" aria-label="Connections">
      <div id="board">
        <svg id="wires" aria-hidden="true"></svg>
        <div id="incoming" class="side"></div>
        <button id="hub" class="hub"></button>
        <div id="outgoing" class="side"></div>
      </div>
      <section id="detail" aria-live="polite"></section>
    </section>
    <section id="files" hidden aria-label="Module files">
      <input id="search" type="search" placeholder="Find a file, symbol or dependency…" aria-label="Find a file, symbol or dependency">
      <div id="results"></div>
    </section>
    <footer id="foot"></footer>
    <p id="method"></p>
  </main>
`, (root, data, host) => {
  const $ = id => root.getElementById(id);
  const ns = 'http://www.w3.org/2000/svg';
  const paths = {
    select: 'M6 9l6 6 6-6',
    file: 'M6 3h8l5 5v13H6z M14 3v5h5 M9 12h7 M9 16h4',
    caller: 'M3 6h7l2 3h9v11H3z M3 10h18',
    db: 'M3 6a9 3 0 1 0 18 0a9 3 0 1 0-18 0v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0',
    use: 'M6 18 18 6 M8 6h10v10',
    call: 'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
    map: 'M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-4h12v4',
    files: 'M4 6h2m3 0h11 M4 12h2m3 0h11 M4 18h2m3 0h11',
    back: 'M19 12H5l6-6M5 12l6 6', forward: 'M5 12h14l-6-6M19 12l-6 6'
  };
  function add(parent,tag,content,cls) {
    const el = document.createElement(tag);
    if (content != null) el.textContent = content;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  function vector(parent,tag,attrs) {
    const el = document.createElementNS(ns,tag);
    for (const [key,val] of Object.entries(attrs)) el.setAttribute(key,val);
    parent.append(el);
    return el;
  }
  function icon(parent,key,cls='') {
    const svg = vector(parent,'svg',{class:'icon '+cls,viewBox:'0 0 24 24','aria-hidden':true});
    vector(svg,'path',{d:paths[key]});
    if (cls !== 'action') parent.prepend(svg);
  }
  const nodes = new Map();
  for (const [group,items] of [['file',data.parts],['caller',data.callers || []],['use',data.uses || []]]) {
    for (const item of items) nodes.set(item.id,{...item,group,incoming:[],outgoing:[]});
  }
  for (const edge of data.edges || []) {
    nodes.get(edge.from).outgoing.push({id:edge.to,n:edge.n});
    nodes.get(edge.to).incoming.push({id:edge.from,n:edge.n});
  }
  const label = n => n.file || n.label || n.id;
  function name(parent,n) {
    const el = add(parent,'span',null,'name');
    icon(el,n.group === 'use' && ['call','db','file'].includes(n.kind) ? n.kind : n.group,n.group);
    add(el,'span',label(n));
  }
  function mark(parent,key) {
    const marks = {hot:'Most references',churn:'Most commits',dead:'Unused',maybe:'Possible dynamic use'};
    if (Object.hasOwn(marks,key)) add(parent,'span',marks[key],['dead','maybe'].includes(key) ? 'mark warning' : 'mark');
  }
  const path = data.module.replace(/\/$/,'');
  const split = path.lastIndexOf('/')+1;
  add($('title'),'span',path.slice(0,split).replaceAll('/',' / '));
  $('title').append(path.slice(split));
  const summary = data.summary || {};
  $('intro').textContent = summary.does || '';
  $('intro').hidden = !summary.does;
  for (const [key,title] of [['surprise','Worth noting'],['risk','Risk'],['next','Next']]) {
    const text = key === 'next' ? summary.next?.join(' · ') : summary[key];
    if (!text) continue;
    const item = add($('foot'),'section');
    add(item,'h3',title);
    add(item,'p',text);
  }
  $('foot').hidden = !$('foot').childElementCount;
  $('method').textContent = [data.repo,data.commit,data.method].filter(Boolean).join(' · ');
  $('method').hidden = !$('method').textContent;
  icon($('back'),'back');
  icon($('forward'),'forward');
  icon($('graphView'),'map');
  icon($('fileView'),'files');
  $('fileView').append(' '+data.parts.length);

  const weight = n => n.in ?? nodes.get(n.id).incoming.length;
  const first = data.parts.reduce((best,n) => weight(n) > weight(best) ? n : best);
  const trail = [first.id];
  let index = 0;
  const current = () => nodes.get(trail[index]);
  function setView(files) {
    $('graph').hidden = files;
    $('files').hidden = !files;
    $('graphView').setAttribute('aria-pressed',!files);
    $('fileView').setAttribute('aria-pressed',files);
    if (files) {
      renderFiles();
      $('search').focus({preventScroll:true});
    } else draw();
  }
  function visit(id) {
    if (id !== current().id) {
      trail.splice(index+1,Infinity,id);
      index++;
    }
    renderGraph();
    $('hub').focus({preventScroll:true});
    $('hub').scrollIntoView({block:'nearest'});
  }
  $('back').onclick = () => { index--; renderGraph(); };
  $('forward').onclick = () => { index++; renderGraph(); };
  $('fileView').onclick = () => setView(true);
  $('graphView').onclick = () => setView(false);
  $('hub').onclick = () => {
    const source = $('detail').querySelector('details');
    if (!source) return setView(true);
    source.open = !source.open;
    if (source.open) {
      source.querySelector('summary').focus({preventScroll:true});
      source.scrollIntoView({block:'nearest'});
    }
  };
  host.keys((e, target) => {
    if (e.key === 'Escape') {
      if (!$('files').hidden) {
        if (target === $('search') && $('search').value) return;
        setView(false);
        $('hub').focus();
      } else if ($('detail').querySelector('details[open]')) {
        $('detail').querySelector('details').open = false;
        $('hub').focus();
      } else if (index) $('back').click();
      else return;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const selector = $('files').hidden ? '#board .node, #board .more' : '#results .row:not(.head)';
      const choices = [...root.querySelectorAll(selector)];
      if (!choices.length) return;
      const i = choices.indexOf(root.activeElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      choices[i < 0 ? (step > 0 ? 0 : choices.length-1) : (i+step+choices.length)%choices.length].focus();
    } else if (target === $('search')) {
      if (e.key !== 'Enter') return;
      $('results').querySelector('.row:not(.head)')?.click();
    } else if (e.key === 'ArrowLeft') $('back').click();
    else if (e.key === 'ArrowRight') $('forward').click();
    else if (e.key === 'Enter' && target === document) {
      (root.activeElement?.matches('button') ? root.activeElement : $('hub')).click();
    } else return;
    e.preventDefault();
  });
  function side(key,title,items,expanded=false) {
    const container = $(key);
    container.replaceChildren();
    add(add(container,'h3',title),'span',items.length);
    if (!items.length) add(container,'p','None shown','empty');
    for (const {id,n} of (expanded ? items : items.slice(0,6))) {
      const node = nodes.get(id);
      const button = add(container,'button',null,'node');
      button.dataset.id = id;
      button.title = node.role || node.detail || node.ref || label(node);
      name(button,node);
      if (n > 1) add(button,'span','×'+n,'mult');
      button.onclick = () => visit(id);
    }
    if (items.length > 6) {
      const more = add(container,'button',expanded ? 'Show fewer' : '+ '+(items.length-6)+' more','more');
      more.onclick = () => {
        side(key,title,items,!expanded);
        draw();
        container.querySelectorAll('button')[6].focus({preventScroll:true});
      };
    }
  }
  function renderGraph() {
    const node = current(), hub = $('hub');
    $('back').disabled = index === 0;
    $('forward').disabled = index === trail.length-1;
    side('incoming','Called by',node.incoming);
    side('outgoing','Uses',node.outgoing);
    hub.replaceChildren();
    hub.dataset.id = node.id;
    name(hub,node);
    hub.title = node.code ? 'Toggle source' : 'Choose a different file';
    icon(hub.firstChild,node.code ? 'call' : 'select','action');
    if (node.role || node.detail) add(hub,'p',node.role || node.detail);
    const stats = add(hub,'div',null,'stats');
    if (node.lines != null) add(stats,'span',node.lines+(node.lines === 1 ? ' line' : ' lines'),'stat');
    if (node.in != null) add(stats,'span',node.in+(node.in === 1 ? ' ref' : ' refs'),'stat');
    if (node.churn != null) add(stats,'span',node.churn+(node.churn === 1 ? ' commit' : ' commits'),'stat');
    if (node.kind) add(stats,'span',node.kind,'stat');
    for (const key of node.marks || []) mark(stats,key);
    stats.hidden = !stats.childElementCount;
    renderDetail(node);
    setView(false);
  }
  function renderDetail(node) {
    const detail = $('detail');
    detail.replaceChildren();
    if (node.why) {
      const p = add(detail,'p',node.why);
      p.prepend(add(p,'strong','Why'));
    }
    if (node.note) add(detail,'p',node.note);
    if (node.ref) add(detail,'code',node.ref,'ref');
    host.reference(detail,node);
    if (node.symbols?.length) {
      add(detail,'h2','Symbols');
      for (const s of node.symbols) {
        const row = add(detail,'div',null,'symbol');
        add(row,'code',s.name,'name');
        if (s.ref) add(row,'span',s.ref,'ref');
        mark(row,s.mark);
        if (s.in != null) add(row,'span',s.in+(s.in === 1 ? ' ref' : ' refs'),'mult');
        if (s.note) add(row,'p',s.note,'ref');
      }
    }
    if (node.code) {
      const d = add(detail,'details');
      const toggle = add(d,'summary','View source');
      d.ontoggle = () => { toggle.textContent = d.open ? 'Hide source' : 'View source'; };
      const pre = add(d,'pre');
      String(node.code).trimEnd().split('\n').forEach((line,i) => {
        add(pre,'span',(node.start ?? 1)+i);
        pre.append(line+'\n');
      });
    }
    detail.hidden = !detail.childElementCount;
  }

  // Only the two open gutters carry edges. On narrow screens a single arrow
  // joins each group to the focused file, keeping wrapped rows unobstructed.
  function draw() {
    if ($('graph').hidden) return;
    const svg = $('wires'), hub = $('hub').getBoundingClientRect();
    svg.replaceChildren();
    const box = svg.getBoundingClientRect();
    const compact = host.clientWidth <= 675;
    for (const key of ['incoming','outgoing']) {
      const incoming = key === 'incoming', side = $(key);
      const items = side.querySelectorAll('.node');
      if (!items.length) continue;
      if (compact) {
        const rect = side.getBoundingClientRect();
        const x = box.width/2, y = (incoming ? rect.bottom : hub.bottom)-box.top+4;
        const end = (incoming ? hub.top : rect.top)-box.top-5;
        vector(svg,'path',{d:'M'+x+' '+y+' V'+end+' m-4 -5 4 5 4 -5'});
        continue;
      }
      const x = (incoming ? hub.left : hub.right)-box.left;
      const y = hub.top+hub.height/2-box.top;
      for (const button of items) {
        const r = button.getBoundingClientRect();
        const u = (incoming ? r.right : r.left)-box.left, v = r.top+r.height/2-box.top;
        const mid = (x+u)/2;
        const wire = vector(svg,'path',{d:'M'+x+' '+y+' C'+[mid,y,mid,v,u,v].join(' ')});
        const dot = vector(svg,'circle',{cx:u,cy:v,r:2.5});
        function highlight() {
          const active = button.matches(':hover,:focus-visible');
          for (const el of [wire,dot]) el.classList.toggle('active',active);
        }
        button.onmouseenter = button.onmouseleave = button.onfocus = button.onblur = highlight;
        highlight();
      }
      vector(svg,'circle',{cx:x,cy:y,r:3,class:'active'});
    }
  }
  let sortKey = 'in', descending = true;
  function renderFiles() {
    const out = $('results');
    out.replaceChildren();
    const query = $('search').value.trim().toLowerCase();
    const matches = Array.from(nodes.values()).filter(n =>
      [label(n),n.role,n.detail,n.ref,...(n.symbols || []).map(s => s.name)].join(' ').toLowerCase().includes(query));
    if (!matches.length) add(out,'p','No matches','group');
    for (const [group,title] of [['file','Files'],['caller','Callers'],['use','Dependencies']]) {
      const list = matches.filter(n => n.group === group);
      if (!list.length) continue;
      const section = add(out,'section',null,'group');
      if (group === 'file') {
        const header = add(section,'div',null,'row head');
        for (const [key,text] of [['file',title],['lines','Lines'],['in','Refs'],['churn','Commits']]) {
          const sorted = key === sortKey;
          const button = add(header,'button',text+(sorted ? descending ? ' ↓' : ' ↑' : ''),sorted ? 'sorted' : '');
          button.onclick = () => {
            descending = sorted ? !descending : key !== 'file';
            sortKey = key;
            renderFiles();
            out.querySelector('.sorted').focus({preventScroll:true});
          };
        }
        list.sort((a,b) => {
          if (a[sortKey] == null || b[sortKey] == null) return Number(a[sortKey] == null)-Number(b[sortKey] == null);
          const order = sortKey === 'file' ? a.file.localeCompare(b.file) : a[sortKey]-b[sortKey];
          return descending ? -order : order;
        });
      } else add(section,'h3',title,'caption');
      for (const n of list) {
        const row = add(section,'button',null,group === 'file' ? 'row' : 'row other');
        const cell = add(row,'span');
        name(cell,n);
        if (n.role || n.detail) add(cell,'small',n.role || n.detail);
        for (const key of n.marks || []) mark(cell,key);
        if (group === 'file') for (const key of ['lines','in','churn']) add(row,'span',n[key] ?? '–');
        if (n === current()) row.setAttribute('aria-current','true');
        row.onclick = () => visit(n.id);
      }
    }
  }
  $('search').oninput = renderFiles;
  renderGraph();
  new ResizeObserver(draw).observe($('board'));
});
