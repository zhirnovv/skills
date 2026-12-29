// Embedded as one inline module with inbox.js and, media.js and, for Markdown, md.js and components.js.
// The ZIP maps original names to local HTML files. Never follow arbitrary
// paths supplied by an artifact, even when opening the page from disk.
const [doc, files, components, css] = JSON.parse(document.getElementById('artifact').textContent);
const mixedPage = doc.kind === 'md' && compose(renderMarkdown, doc.text, doc.media);
function destination(url) {
  const name = sibling(url);
  return name && name !== doc.name && Object.hasOwn(files, name)
    ? './' + encodeURIComponent(files[name]) : null;
}

if (doc.guide) {
  const {step, total, prev, next} = doc.guide;
  const bar = document.createElement('nav');
  bar.className = 'offline-guide';
  bar.setAttribute('aria-label', 'Reading guide');
  function link(name, label) {
    if (!name) return document.createElement('span');
    const a = document.createElement('a');
    a.textContent = label;
    a.title = name;
    a.href = './' + encodeURIComponent(files[name]);
    return a;
  }
  bar.append(link(prev, '← Previous'), step + ' / ' + total, link(next, 'Next →'));
  document.body.prepend(bar);
}

if (doc.kind === 'md' && !mixedPage) {
  const main = document.createElement('main');
  main.id = 'reader-body';
  const article = document.createElement('article');
  article.className = 'md';
  if (doc.status) {
    const badge = document.createElement('span');
    badge.className = 'question-state ' + doc.status;
    badge.textContent = kind(doc);
    article.append(badge);
  }
  article.append(renderMarkdown(doc.text, { tables:true, localLink(url, alt) {
    if (alt !== undefined) {
      const file = mediaName(url);
      return file ? showMedia(doc.media?.[file], file, alt) : null;
    }
    const path = !sibling(url) && repoFile(url);
    if (!sibling(url) && !path) return null;
    if (path) {
      const file = document.createElement('span');
      file.title = path.slice(1) + ' is in the repo, not in this export';
      return file;
    }
    const a = document.createElement('a');
    a.dataset.doc = sibling(url);
    const href = destination(url);
    if (href) a.href = href;
    else a.title = 'Artifact unavailable in this export';
    return a;
  }}));
  main.append(useComponents(article));
  document.body.append(main);
} else {
  // Capture trusted clicks before the artifact's scripts run. Only the
  // private port can request sibling navigation in the outer document.
  function connect(mixed) {
    const {port1, port2} = new MessageChannel();
    const send = port1.postMessage.bind(port1);
    parent.postMessage('deck-offline', '*', [port2]);
    addEventListener('click', event => {
      const a = event.composedPath()[0].closest?.(mixed ? 'a[href]' : 'a[data-artifact]');
      if (!a || (mixed && /^(#|https?:)/i.test(a.getAttribute('href')))) return;
      event.preventDefault();
      if (event.isTrusted) send(a.getAttribute('href'));
    }, true);
    port1.onmessage = () => alertUnavailable();
    function alertUnavailable() {
      const notice = document.createElement('div');
      notice.setAttribute('role', 'status');
      notice.style.cssText = 'position:fixed;bottom:1em;left:1em;background:#202433;color:white;padding:10px;border-radius:8px;z-index:9999';
      notice.textContent = 'Artifact unavailable in this export';
      document.body.append(notice);
      setTimeout(() => notice.remove(), 2400);
    }
  }
  const frame = document.createElement('iframe');
  frame.title = doc.title;
  frame.sandbox = 'allow-scripts';
  frame.referrerPolicy = 'no-referrer';
  function receive(event) {
    if (event.source !== frame.contentWindow || event.data !== 'deck-offline' || !event.ports[0]) return;
    removeEventListener('message', receive);
    const port = event.ports[0];
    port.onmessage = ({data}) => {
      const href = destination(data);
      if (href) location.assign(href);
      else port.postMessage(null);
    };
  }
  addEventListener('message', receive);
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script>(${connect})(${!!mixedPage});${components}<\/script>` + (mixedPage ? pageStyle(css) + mixedPage : embed(doc.text, doc.media));
  document.body.append(frame);
}
