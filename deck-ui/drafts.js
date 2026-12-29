// The one place for text started and not sent: comments, replies, answers.
// Every box writes here as you type (keep), so closing it, a reload, a
// worktree switch or a crash loses nothing. A draft goes when it is sent
// or discarded. Kept per worktree in this browser: 'draft:<[wt, key]>'.
//
// Keys: 'line:<id>', 'path:<side>:<path>', 'commit:<range>', 'reply:<tid>',
// 'answer:<file>'. A draft is {wt, key, text, label, at} plus what its
// box needs to open again.

const PREFIX = 'deck:draft:';
const memory = new Map(); // what the browser refused to store
const name = (wt, key) => PREFIX + JSON.stringify([wt, key]);
const parse = (raw) => {
  try {
    const d = JSON.parse(raw);
    return d && typeof d.text === 'string' && d.wt && d.key ? d : null;
  } catch {
    return null;
  }
};

export function saveDraft(d) {
  if (!d.text || !d.text.trim()) return dropDraft(d.wt, d.key);
  const k = name(d.wt, d.key), v = { ...d, at: Date.now() };
  try {
    localStorage.setItem(k, JSON.stringify(v));
    memory.delete(k);
  } catch {
    memory.set(k, v);
  }
}

export function dropDraft(wt, key) {
  const k = name(wt, key);
  memory.delete(k);
  try {
    localStorage.removeItem(k);
  } catch {
    /* storage blocked: it was only in memory */
  }
}

export function draftOf(wt, key) {
  const k = name(wt, key);
  if (memory.has(k)) return memory.get(k);
  try {
    return parse(localStorage.getItem(k));
  } catch {
    return null;
  }
}

export const textOf = (wt, key) => draftOf(wt, key)?.text || '';

// Every draft, oldest first.
export function allDrafts() {
  const out = [...memory.values()];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const d = k && k.startsWith(PREFIX) && !memory.has(k) ? parse(localStorage.getItem(k)) : null;
      if (d) out.push(d);
    }
  } catch {
    /* storage blocked */
  }
  return out.sort((a, b) => a.at - b.at);
}

// Some text would not survive leaving the page.
export const unsaved = () => memory.size > 0;

// Save what is typed in box as the draft about() names (null: none now).
export function keep(box, about) {
  box.addEventListener('input', () => {
    const d = about();
    if (d) saveDraft({ ...d, text: box.value });
  });
}

// Another tab changed a draft: fn(before, after), either null.
export function onOtherTab(fn) {
  window.addEventListener('storage', (e) => {
    if (e.key && e.key.startsWith(PREFIX)) fn(parse(e.oldValue), parse(e.newValue));
  });
}
