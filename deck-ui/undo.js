// The viewed undo stack (u) and the words of the 'Viewed …' toast. Pure:
// no imports, no DOM; node tests in tests/undo.test.mjs.
//
// An entry is one viewed action: {v: marked (true) or unmarked, keys:
// [{path, pid, unit}] written, was: [bool] each key's on-state before,
// paths: the files it named (or a label for a commit)}. Entries made in a
// quick run of the same kind (the caller says when: its toast is still up)
// share a group, which one toast stands for; u undoes one entry at a time,
// the toast's Undo button its whole group.

export const MAX = 200;

export function createUndo(max = MAX) {
  const items = [];
  let groups = 0;
  return {
    // merge: the caller's toast for the top entry is still up; the entry
    // joins its group when it is of the same kind.
    push(e, { merge = false } = {}) {
      const top = items[items.length - 1];
      e.group = merge && top && top.v === e.v ? top.group : ++groups;
      items.push(e);
      if (items.length > max) items.shift();
      return e;
    },
    pop() {
      return items.pop() || null;
    },
    top() {
      return items[items.length - 1] || null;
    },
    // The entries of group g still on the stack, oldest first.
    group(g) {
      return items.filter((e) => e.group === g);
    },
    // Pops the top run of group g (newest first): what its toast's Undo undoes.
    popGroup(g) {
      const out = [];
      while (items.length && items[items.length - 1].group === g) out.push(items.pop());
      return out;
    },
    get size() {
      return items.length;
    },
    clear() {
      items.length = 0;
    },
  };
}

// The keys an undo writes back (to !e.v): the ones whose state the action
// changed.
export const revertKeys = (e) => e.keys.filter((k, i) => !!e.was[i] !== e.v);

const base = (p) => p.slice(p.lastIndexOf('/') + 1);

// What a group of entries did: 'Viewed foo.go', 'Viewed 3 files',
// 'Marked foo.go not viewed', 'Marked 2 files not viewed'; a commit's
// entry names it ('Marked 1a2b3c4 read').
export function groupText(entries) {
  if (!entries.length) return '';
  const v = entries[entries.length - 1].v;
  const labels = entries.map((e) => e.label).filter(Boolean);
  if (labels.length === entries.length) {
    const what = labels.length === 1 ? labels[0] : `${labels.length} commits`;
    return `Marked ${what} ${v ? 'read' : 'unread'}`;
  }
  const paths = [...new Set(entries.flatMap((e) => e.paths || []))];
  const what = paths.length === 1 ? base(paths[0]) : `${paths.length} files`;
  return v ? `Viewed ${what}` : `Marked ${what} not viewed`;
}

// After an undo of entries: 'Undid: Viewed foo.go'.
export const undoneText = (entries) => `Undid: ${groupText(entries)}`;
