// Safe Markdown subset for comment bodies and pages: fenced code (inside list items
// too, de-indented), ATX headings, thematic breaks, inline code spans,
// **bold**, *emphasis* / _emphasis_, ~~strikethrough~~, links ([text](url)
// with inline text, <https://...> autolinks and bare http(s) URLs), bullet
// and numbered lists (nested by indentation), and paragraphs (single
// newlines are soft breaks), with backslash escapes ('\*args' is a literal
// '*'). Emphasis follows CommonMark's delimiter rules in linear time, so
// no body can stall the page. Everything is built with DOM text nodes, so
// no input text is ever parsed as HTML; the reader can opt into simple pipe
// tables, and decides what a link or ![image](url) that isn't on the web becomes
// (localLink(url, alt): alt only for an image). A comment can also opt into
// Deck's own elements (element).

// A bare URL runs to whitespace or < >; trailing punctuation is not part of
// it, nor is a ')' it doesn't open (GFM), so '(see https://x/a_(b))' links
// https://x/a_(b).
function bareUrl(s) {
  const m = /^https?:\/\/[^\s<>()][^\s<>]*/i.exec(s);
  if (!m) return null;
  let u = m[0];
  const open = (x) => x.split('(').length - x.split(')').length;
  for (;;) {
    const last = u[u.length - 1];
    if (/[.,;:!?'"*_~]/.test(last)) u = u.slice(0, -1);
    else if (last === ')' && open(u) < 0) u = u.slice(0, -1);
    else break;
  }
  return /^https?:\/\/[^\s<>()]/i.test(u) ? u : null;
}

// [text](url) at i: the url may hold balanced parentheses (Wikipedia,
// MDN), and no whitespace or < >. close is the index of the first ']' at
// or after i (the caller keeps it, so a run of '[' with no ']' stays
// linear). Returns {text, url, length} or null.
function link(s, i, close) {
  if (close < 0 || s[close + 1] !== '(' || close === i + 1 || s.slice(i + 1, close).includes('\n')) return null;
  let depth = 0;
  for (let j = close + 2; j < s.length; j++) {
    const ch = s[j];
    if (/[\s<>]/.test(ch)) return null;
    if (ch === '(') depth++;
    else if (ch === ')' && depth-- === 0) {
      const url = s.slice(close + 2, j);
      return url ? { text: s.slice(i + 1, close), url, length: j + 1 - i } : null;
    }
  }
  return null;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function safeHref(u) {
  return /^https?:\/\//i.test(u) ? u : null;
}

function anchor(text, href) {
  const a = el('a', null, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

// A code span opening at i: [its end (-1 when it has no closer), n (the
// length of its backtick run)]. missing remembers the run lengths with no
// closer after some earlier point, so many unmatched backticks stay linear.
function codeEnd(text, i, missing) {
  let n = 1;
  while (text[i + n] === '`') n++;
  if (missing && missing.has(n)) return [-1, n];
  const end = text.indexOf('`'.repeat(n), i + n);
  if (end < 0 && missing) missing.add(n);
  return [end > i ? end + n : -1, n];
}

const PUNCT = /[\p{P}\p{S}]/u;
const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

// A delimiter run of '*', '_' or '~~' at i..i+n: whether it can open and
// close emphasis (CommonMark's flanking rules). '_' opens and closes only
// at word edges, so snake_case stays text.
function flanking(text, i, n, ch) {
  const before = text[i - 1] || ' ', after = text[i + n] || ' ';
  const ws = (c) => /\s/.test(c);
  const left = !ws(after) && (!PUNCT.test(after) || ws(before) || PUNCT.test(before));
  const right = !ws(before) && (!PUNCT.test(before) || ws(after) || PUNCT.test(after));
  if (ch !== '_') return { open: left, close: right };
  return { open: left && (!right || PUNCT.test(before)), close: right && (!left || PUNCT.test(after)) };
}

// The HTML in a page that mixes it in, while that page renders (else null).
// It is only set aside: a comment holds its place, and media.js puts the page
// together in a sandbox. A tag counts when HTML knows it and it is closed
// somewhere, so 'run <name>' stays text.
let mixed = null;
const HTML_TAG = /^<\/?([a-z][\w-]*)(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/i;
const INLINE = /^(a|abbr|b|br|button|cite|code|del|em|i|img|input|ins|kbd|label|mark|q|s|small|span|strong|sub|sup|time|u|wbr)$/;
const VERBATIM = /^(script|style|pre|svg|textarea|deck-[\w-]+)$/;

function isTag(name) {
  name = name.toLowerCase();
  if (/^(br|hr|wbr|img|input)$/.test(name)) return true;
  return mixed.closed.has(name) && (/^(svg|math)$/.test(name) || !(document.createElement(name) instanceof HTMLUnknownElement));
}

// Which element that keeps its text as it is (a script, Deck's own) is still
// open after a line.
function stillOpen(line, open = null) {
  for (const m of line.matchAll(/<(\/?)([a-z][\w-]*)/gi)) {
    const name = m[2].toLowerCase();
    if (open ? m[1] && name === open : !m[1] && VERBATIM.test(name) && mixed.closed.has(name)) open = open ? null : name;
  }
  return open;
}

const aside = (text) => document.createComment('deck-html-' + (mixed.parts.push(text) - 1));

const TAG = { '*': ['em', 'strong'], _: ['em', 'strong'], '~': [null, 'del'] };

// Emphasis by CommonMark's delimiter stack ("process emphasis"): each
// closer looks back for the nearest opener of its kind, and a failed
// search records how far back it went (bottom), so a body full of
// unmatched '*' and '**' renders in linear time. Tokens are a linked list
// ({text} | {node} | delimiter {ch, n, open, close}); a match moves the
// tokens between opener and closer into an em / strong / del element, and
// the delimiters left inside become text.
function emphasis(parent, head, delims) {
  const bottom = {};
  const unlink = (d) => {
    if (d.dprev) d.dprev.dnext = d.dnext;
    if (d.dnext) d.dnext.dprev = d.dprev;
  };
  let c = delims[0];
  while (c) {
    if (!c.close) { c = c.dnext; continue; }
    const key = `${c.ch}${c.open ? 1 : 0}${c.orig % 3}`;
    const floor = bottom[key] ?? -1;
    let o = c.dprev;
    while (o && o.pos > floor) {
      // The rule of three: a run that both opens and closes doesn't pair
      // with one whose lengths sum to a multiple of 3 ('*a**b*').
      const three = (o.close || c.open) && (o.orig + c.orig) % 3 === 0 && !(o.orig % 3 === 0 && c.orig % 3 === 0);
      if (o.ch === c.ch && o.open && !three) break;
      o = o.dprev;
    }
    if (!o || o.pos <= floor) {
      bottom[key] = c.dprev ? c.dprev.pos : -1;
      const next = c.dnext;
      if (!c.open) unlink(c);
      c = next;
      continue;
    }
    const use = c.ch === '~' || (o.n >= 2 && c.n >= 2) ? 2 : 1;
    const e = el(TAG[c.ch][use - 1]);
    for (let t = o.next; t !== c; t = t.next) render(e, t);
    const wrap = { node: e, prev: o, next: c };
    o.next = wrap;
    c.prev = wrap;
    // Delimiters between the two are text now.
    o.dnext = c;
    c.dprev = o;
    o.n -= use;
    c.n -= use;
    if (!o.n) {
      unlink(o);
      o.prev.next = o.next;
      o.next.prev = o.prev;
    }
    if (!c.n) {
      unlink(c);
      c.prev.next = c.next;
      if (c.next) c.next.prev = c.prev;
      c = c.dnext;
    }
  }
  for (let t = head.next; t; t = t.next) render(parent, t);
}

// One token into parent; a delimiter is the text of what it has left.
function render(parent, t) {
  const text = t.ch ? t.ch.repeat(t.n) : t.text;
  if (t.node) parent.appendChild(t.node);
  else if (text) parent.appendChild(document.createTextNode(text));
}

// Inline: backslash escapes, `code`, emphasis, links, autolinks, bare
// URLs. Appends nodes to parent; links is false inside a link's text (no
// link in a link). One left-to-right scan builds the tokens; code spans,
// escapes and links are settled as they are met (they bind tighter than
// emphasis), then emphasis pairs up the delimiter runs.
function inline(parent, text, links = true, localLink) {
  const head = { next: null };
  let tail = head;
  const delims = [];
  const missing = new Set();
  let close = -1; // the next ']' (link)
  let buf = '';
  const push = (t) => {
    t.prev = tail;
    tail.next = t;
    tail = t;
  };
  const flush = () => {
    if (buf) push({ text: buf });
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    // '\*' is a literal '*' (any ASCII punctuation); other backslashes stay.
    if (ch === '\\' && ASCII_PUNCT.test(text[i + 1] || '')) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const [end, n] = codeEnd(text, i, missing);
      if (end > 0) {
        flush();
        push({ node: el('code', null, text.slice(i + n, end - n)) });
        i = end;
      } else {
        buf += text.slice(i, i + n);
        i += n;
      }
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      let n = 1;
      while (text[i + n] === ch) n++;
      const f = ch === '~' && n !== 2 ? null : flanking(text, i, n, ch);
      if (f && (f.open || f.close)) {
        flush();
        const d = { ch, n, orig: n, open: f.open, close: f.close, pos: delims.length };
        d.dprev = delims[delims.length - 1] || null;
        if (d.dprev) d.dprev.dnext = d;
        delims.push(d);
        push(d);
      } else buf += text.slice(i, i + n);
      i += n;
      continue;
    }
    if (links && localLink && ch === '!' && text[i + 1] === '[') {
      if (close < i) close = text.indexOf(']', i);
      const m = link(text, i + 1, close);
      const node = m && localLink(m.url, m.text);
      if (node) {
        flush();
        push({ node });
        i += m.length + 1;
        continue;
      }
    }
    if (links && ch === '[') {
      if (close < i) close = text.indexOf(']', i);
      const m = link(text, i, close);
      const a = m && (safeHref(m.url) ? anchor(null, m.url) : localLink?.(m.url));
      if (a) {
        flush();
        inline(a, m.text, false);
        push({ node: a });
        i += m.length;
        continue;
      }
    }
    if (mixed && ch === '<') {
      const m = HTML_TAG.exec(text.slice(i));
      if (m && isTag(m[1])) {
        flush();
        push({ node: aside(m[0]) });
        i += m[0].length;
        continue;
      }
    }
    if (links && ch === '<') {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(text.slice(i));
      if (m) {
        flush();
        push({ node: anchor(m[1], m[1]) });
        i += m[0].length;
        continue;
      }
    }
    if (links && (ch === 'h' || ch === 'H') && (i === 0 || /[\s(]/.test(text[i - 1]))) {
      const u = bareUrl(text.slice(i));
      if (u) {
        flush();
        push({ node: anchor(u, u) });
        i += u.length;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  emphasis(parent, head, delims);
}

// Paragraph lines to a <p>. One newline is a soft break (CommonMark): the
// text reflows to the panel's width, so a body wrapped at 72-80 columns
// reads as prose. A line ending in two spaces or a backslash is a hard
// break, and so is every line of a table or a quote (no syntax for those
// here: they keep their lines).
function paragraph(lines, localLink) {
  const p = el('p');
  const kept = (ln) => ln != null && /^\s*[|>]/.test(ln);
  let run = [];
  lines.forEach((ln, k) => {
    const tail = /( {2,}|\\)$/.exec(ln);
    run.push(tail ? ln.slice(0, -tail[1].length) : ln.trim());
    if (k === lines.length - 1) return;
    if (tail || kept(ln) || kept(lines[k + 1])) {
      inline(p, run.join('\n'), true, localLink);
      run = [];
      p.appendChild(document.createElement('br'));
    }
  });
  inline(p, run.join('\n'), true, localLink);
  return p;
}

const indentOf = (ln) => /^ */.exec(ln.replace(/\t/g, '    '))[0].length;

// One of Deck's elements (components.js), from its text. Built here piece by
// piece, never parsed as HTML: known names and attributes, pictures from
// media/ only, and data as text. Anything else is null and stays text.
const ELEMENT = /^\s*<(deck-(?:compare|output|diagram|map|source|trace))(?=[\s>])/i;
const unescapeHtml = (s) => s.replace(/&(lt|gt|quot|#39|amp);/g, (all, k) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[k]);

function element(text) {
  const m = /^\s*<(deck-[a-z]+)((?:\s+[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*>([\s\S]*)<\/\1\s*>\s*$/i.exec(text);
  if (!m) return null;
  const e = el(m[1].toLowerCase());
  for (const [, name, a, b] of m[2].matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = unescapeHtml(a ?? b);
    if (/^(before|after)$/i.test(name) ? /^(\.\/)?media\/[^/\\]+$/.test(value) : /^(labels|before-says|after-says)$/i.test(name)) e.setAttribute(name, value);
  }
  if (e.localName === 'deck-compare') return e;
  if (e.localName === 'deck-output') {
    const blocks = [...m[3].matchAll(/<pre>([\s\S]*?)<\/pre>/gi)];
    if (blocks.length !== 2) return null;
    for (const b of blocks) e.appendChild(el('pre', null, unescapeHtml(b[1])));
    return e;
  }
  const data = /^\s*<script type=["']application\/json["']\s*>([\s\S]*)<\/script>\s*$/i.exec(m[3]);
  if (!data) return null;
  const script = el('script', null, data[1]);
  script.type = 'application/json'; // data: a browser never runs it
  e.appendChild(script);
  return e;
}

// Render a comment body to a DocumentFragment.
//
// Blocks go into the innermost open list item whose content column the
// line reaches (a fence or a paragraph indented under '1. '), else the
// top level, closing the lists it leaves. A blank line ends a paragraph
// but not a list: the next item, or text indented under the item, carries
// on in it.
//
// html: an array to collect the page's own HTML in, instead of showing it as
// text (media.js: compose).
export function renderMarkdown(src, { html, ...options } = {}) {
  mixed = html ? { parts: html, closed: new Set([...String(src).matchAll(/<\/([a-z][\w-]*)\s*>/gi)].map((m) => m[1].toLowerCase())) } : null;
  try { return blocks(src, options); } finally { mixed = null; }
}

function blocks(src, { tables = false, elements = false, localLink }) {
  const frag = document.createDocumentFragment();
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const stack = []; // open lists, outermost first: {node, ordered, indent, content, li}
  let para = null; // {host, lines}
  let blank = false; // the last line was blank
  const top = () => stack[stack.length - 1];
  const flushPara = () => {
    if (para) para.host.appendChild(paragraph(para.lines, localLink));
    para = null;
  };
  // Close the lists the indent doesn't reach; returns where a block goes.
  const settle = (indent) => {
    while (stack.length && indent < top().content) stack.pop();
    return stack.length ? top().li : frag;
  };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const ind = indentOf(ln);
    if (!ln.trim()) {
      flushPara();
      blank = true;
      continue;
    }
    const wasBlank = blank;
    blank = false;
    // An opening fence may carry an info string ("go lib/x.go:42 @ be514a3");
    // the first word is the language. Its body loses the fence's indent.
    const fm = /^\s*(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(ln);
    if (fm) {
      flushPara();
      const host = settle(ind);
      const open = fm[1];
      // Closes on a bare fence of the same character, at least as long.
      const closes = (l) => {
        const m = /^\s*(`{3,}|~{3,})\s*$/.exec(l);
        return !!m && m[1][0] === open[0] && m[1].length >= open.length;
      };
      const body = [];
      i++;
      while (i < lines.length && !closes(lines[i])) body.push(lines[i++].replace(new RegExp(`^ {0,${ind}}`), ''));
      const pre = el('pre', 'md-pre');
      const code = el('code', null, body.join('\n'));
      if (fm[2]) code.dataset.lang = fm[2];
      pre.appendChild(code);
      host.appendChild(pre);
      continue;
    }
    // Artifact reports often compare options. Reuse the same safe inline
    // renderer for each cell. Fences above always keep their literal pipes.
    if (tables && ln.trim().startsWith('|') && /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[i + 1])) {
      flushPara();
      const wrapper = el('div', 'md-table');
      const table = el('table');
      const row = (line, tag) => {
        const tr = el('tr');
        for (const cell of line.trim().slice(1).replace(/\|$/, '').split('|')) {
          const td = el(tag);
          inline(td, cell.trim(), true, localLink);
          tr.appendChild(td);
        }
        table.appendChild(tr);
      };
      row(ln, 'th');
      i++;
      while (lines[i + 1]?.trim().startsWith('|')) row(lines[++i], 'td');
      wrapper.appendChild(table);
      settle(ind).appendChild(wrapper);
      continue;
    }
    const known = elements && !para && ELEMENT.exec(ln);
    if (known) {
      const close = `</${known[1].toLowerCase()}`;
      let end = i;
      while (end < lines.length && !lines[end].toLowerCase().includes(close)) end++;
      const e = end < lines.length && element(lines.slice(i, end + 1).join('\n'));
      if (e) {
        settle(ind).appendChild(e);
        i = end;
        continue;
      }
    }
    // A block of the page's own HTML runs to a blank line, so Markdown can go
    // on inside a <div>. Scripts, styles and Deck's elements run to their end.
    const own = mixed && !para && (/^\s*<!--/.test(ln) ? ['', '!--'] : /^\s*<\/?([a-z][\w-]*)(?=[\s/>]|$)/i.exec(ln));
    if (own && (own[1] === '!--' || (!INLINE.test(own[1].toLowerCase()) && isTag(own[1])))) {
      const tag = own[1].toLowerCase();
      const part = [ln];
      if (tag === '!--') {
        while (!lines[i].includes('-->') && i + 1 < lines.length) i++;
        continue;
      }
      let open = stillOpen(ln);
      const whole = VERBATIM.test(tag);
      while (i + 1 < lines.length && (open || (!whole && lines[i + 1].trim()))) {
        part.push(lines[++i]);
        open = stillOpen(lines[i], open);
      }
      settle(ind).appendChild(aside(part.join('\n')));
      continue;
    }
    // A thematic break: three or more of one of - * _ (checked before
    // list items, so '* * *' is a rule).
    if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(ln)) {
      flushPara();
      settle(ind).appendChild(el('hr'));
      continue;
    }
    // '# ' to '###### ', closing #s dropped; a comment's headings sit under
    // the card's own, as h4 to h6.
    const hm = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(ln);
    if (hm) {
      flushPara();
      const hd = el(`h${Math.min(hm[1].length + 3, 6)}`, `md-h md-h${hm[1].length}`);
      inline(hd, hm[2] || '', true, localLink);
      settle(ind).appendChild(hd);
      continue;
    }
    // A list item may not interrupt a paragraph (one open at the top
    // level, or an item's text this line would nest under) unless it has
    // text and, numbered, starts at 1: a hard-wrapped '...since March' /
    // '2019. It was...' stays one paragraph.
    const lm = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/.exec(ln.replace(/\t/g, '    '));
    const interrupts = stack.length ? ind >= top().content && (!!para || !wasBlank) : !!para;
    const mayStart = lm && (!interrupts || (lm[3].trim() && (!/\d/.test(lm[2]) || parseInt(lm[2], 10) === 1)));
    if (lm && mayStart && (stack.length || ind <= 3)) {
      flushPara();
      const ordered = /\d/.test(lm[2]);
      while (stack.length && ind < top().indent) stack.pop();
      const t = top();
      let list = t && ind < t.content && t.ordered === ordered ? t : null;
      if (!list) {
        // Nested under the last item when indented to its content, else a
        // new list in place of the one it doesn't continue.
        if (t && ind < t.content) stack.pop();
        const host = stack.length ? top().li : frag;
        list = { node: el(ordered ? 'ol' : 'ul', 'md-list'), ordered, indent: ind };
        if (ordered) list.node.start = parseInt(lm[2], 10) || 1;
        host.appendChild(list.node);
        stack.push(list);
      }
      list.content = ind + lm[2].length + (lm[0].length - lm[1].length - lm[2].length - lm[3].length);
      list.li = el('li');
      inline(list.li, lm[3], true, localLink);
      list.node.appendChild(list.li);
      continue;
    }
    if (para) {
      para.lines.push(ln);
      continue;
    }
    // Text right under an item (no blank line between) continues it, as
    // CommonMark's lazy continuation; after a blank line it is a new
    // paragraph, in the item when indented to its content.
    if (stack.length && !wasBlank) {
      top().li.appendChild(document.createTextNode(' '));
      inline(top().li, ln.trim(), true, localLink);
      continue;
    }
    para = { host: settle(ind), lines: [ln] };
  }
  flushPara();
  return frag;
}
