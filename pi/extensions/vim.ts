import { CustomEditor, copyToClipboard, type ExtensionAPI, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { listStatus, listKeys } from "../lib/vim-lists.ts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import { type Component, type Container, type ScrollView, type TUI, CURSOR_MARKER, decodePrintableKey, getCapabilities, setCapabilities, matchesKey, renderFakeCursor, replaceControlCharacters, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

// Pi exposes getCursor but no setter. Keep the internal API here: setText()
// would discard the contents behind Pi's collapsed paste markers.
interface EditorInternals {
  state: { cursorLine: number };
  scrollOffset: number;
  visualLayout?: { rows: { logicalLine: number; startCol: number; text: string }[] };
  setCursorCol(col: number): void;
  segment(text: string, mode: "grapheme"): Iterable<{ segment: string }>;
  setTextInternal(text: string): void;
  exitHistoryBrowsing(): void;
  cancelAutocomplete(): void;
  applySelectedCompletion(): "none" | "stale" | "applied";
  addNewLine(): void;
  submitValue(): void;
  expandPasteMarkers(text: string): string;
}

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max));

// Positions are grapheme indices, including one cell per newline or paste.
class Prompt {
  cells: string[];
  pos: number;
  constructor(editor: CustomEditor, core: EditorInternals) {
    const { line, col } = editor.getCursor();
    const offset = editor.getLines().slice(0, line).reduce((n, s) => n + s.length + 1, col);
    this.cells = Array.from(core.segment(editor.getText(), "grapheme"), s => s.segment);
    this.pos = 0;
    for (let i = 0; i < offset && this.pos < this.cells.length;) i += this.cells[this.pos++].length;
  }
  start(p = this.pos) { return p ? this.cells.lastIndexOf("\n", p - 1) + 1 : 0; }
  end(p = this.pos) {
    const i = this.cells.indexOf("\n", p);
    return i < 0 ? this.cells.length : i;
  }
  first(p = this.pos) {
    let i = this.start(p);
    const end = this.end(p);
    while (i < end && /^\s/.test(this.cells[i])) i++;
    return i;
  }
  normal(p: number) {
    p = clamp(p, 0, this.cells.length);
    return Math.max(this.start(p), Math.min(p, this.end(p) - 1));
  }
  vertical(p: number, delta: number, col = p - this.start(p)) {
    let start = this.start(p);
    while (delta < 0 && start > 0) { start = this.start(start - 1); delta++; }
    while (delta > 0 && this.end(start) < this.cells.length) { start = this.end(start) + 1; delta--; }
    return Math.min(start + col, this.end(start));
  }
  kind(p: number, big: boolean) {
    const c = this.cells[p];
    if (!c || /^\s/u.test(c)) return 0;
    return big || /^[\p{L}\p{N}_]/u.test(c) ? 1 : 2;
  }
  word(p: number, key: string) {
    const kind = (i: number) => this.kind(i, key === key.toUpperCase());
    const n = this.cells.length;
    switch (key.toLowerCase()) {
      case "b":
        if (p) p--;
        while (p && !kind(p)) p--;
        while (p && kind(p - 1) === kind(p)) p--;
        break;
      case "w":
        while (p < n && kind(p + 1) === kind(p)) p++;
        if (p < n) p++;
        while (p < n && !kind(p)) p++;
        break;
      case "e":
        if (p < n - 1) p++;
        while (p < n - 1 && !kind(p)) p++;
        while (p < n - 1 && kind(p + 1) === kind(p)) p++;
    }
    return p;
  }
  object(key: string): [number, number] | undefined {
    const [scope, c] = key;
    let a = this.pos, b = a;
    if (c === "w" || c === "W") {
      const kind = (i: number) => this.kind(i, c === "W");
      const type = kind(a);
      const start = this.start(), end = this.end();
      while (a > start && kind(a - 1) === type) a--;
      while (b < end && kind(b) === type) b++;
      if (scope === "a") {
        const old = b;
        while (b < end && !kind(b)) b++;
        if (old === b) while (a > start && !kind(a - 1)) a--;
      }
      return [a, b];
    }
    const pair = ["()", "[]", "{}", "<>", '""', "''", "``"].find(s => s.includes(c));
    if (!pair) return;
    const [open, close] = pair;
    let depth = 0;
    for (; a >= 0; a--) {
      if (this.cells[a] === open && depth-- === 0) break;
      if (a !== this.pos && this.cells[a] === close) depth++;
    }
    if (a < 0) return;
    depth = 0;
    for (b = a + 1; b < this.cells.length; b++) {
      if (this.cells[b] === close && depth-- === 0) break;
      if (this.cells[b] === open) depth++;
    }
    if (b === this.cells.length || b < this.pos) return;
    return scope === "i" ? [a + 1, b] : [a, b + 1];
  }
}

type Snapshot = { text: string; pos: number };
type Mode = "NORMAL" | "INSERT" | "REPLACE" | "VISUAL" | "V-LINE";

class VimEditor extends CustomEditor {
  private core = this as unknown as EditorInternals;
  private mode: Mode = "NORMAL";
  private pending = "";
  private anchor = 0;
  private column?: number;
  private find = "";
  private register?: { cells: string[]; lines: boolean };
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private inserting?: Snapshot;
  private lastChange?: { chord: string; text: string };
  private naming = false;
  private recording?: { chord: string; text: string };
  private replaying = false;
  status!: (label: string) => void;
  highlight!: (text: string) => string;
  effort!: (direction: number) => void;

  private get visual() { return this.mode === "VISUAL" || this.mode === "V-LINE"; }
  private get typing() { return this.mode === "INSERT" || this.mode === "REPLACE"; }
  // Typing submodes follow the cursor, including after completion or backspace.
  private get promptMode() {
    if (this.mode !== "INSERT") return this.mode;
    const { line, col } = this.getCursor();
    const prefix = this.getLines()[line].slice(0, col);
    if (/(?:^|[\s([<{`])@(?:"[^"]*|[^\s"]*)$/u.test(prefix)) return "MENTION";
    if (line === 0 && /^\/\S*$/.test(prefix)) return "COMMAND";
    if (line === 0 && prefix.startsWith("!")) return "SHELL";
    return this.mode;
  }
  private prompt() { return new Prompt(this, this.core); }
  private snapshot(p: Prompt) { return { text: p.cells.join(""), pos: p.pos }; }
  viewport!: TUI;
  browser?: { input(data: string): void; close(): void };
  sessionReady!: () => boolean;
  messages!: (start: string) => void;
  copy!: (text: string) => void;
  yankMessage(text: string) {
    this.register = { cells: Array.from(this.core.segment(text, "grapheme"), s => s.segment), lines: false };
    this.copy(text);
  }
  private remember(before: Snapshot) {
    if (before.text === this.getText()) return;
    if (this.past.length >= 100) this.past.shift();
    this.past.push(before);
    this.future = [];
    if (!this.replaying) this.lastChange = this.recording;
  }
  private apply(p: Prompt, pos: number) {
    const text = p.cells.join("");
    if (text !== this.getText()) {
      this.core.exitHistoryBrowsing();
      this.core.setTextInternal(text);
    }
    pos = this.typing ? clamp(pos, 0, p.cells.length) : p.normal(pos);
    const prefix = p.cells.slice(0, pos).join("").split("\n");
    this.core.state.cursorLine = prefix.length - 1;
    this.core.setCursorCol(prefix.at(-1)!.length);
    this.invalidate();
  }
  private reset() {
    this.naming = false;
    this.mode = "NORMAL";
    this.pending = "";
    this.recording = this.lastChange = undefined;
    this.inserting = this.column = undefined;
    this.past = [];
    this.future = [];
    // A marker's numeric id can be reused on the next prompt.
    if (this.register?.cells.some(c => c.startsWith("[paste #"))) this.register = undefined;
  }
  override setText(text: string) {
    this.browser?.close();
    super.setText(text);
    this.reset();
    this.status?.("NORMAL");
  }
  override handleInput(data: string) {
    if (this.browser) return this.browser.input(data);
    this.input(data);
    if (!this.browser) this.status(this.promptMode + (this.pending ? `  ${this.pending}_` : ""));
  }
  modeColor!: (text: string) => string;
  override render(width: number) {
    // Pi reassigns borderColor when the model, effort or shell mode changes.
    this.borderColor = this.modeColor;
    const lines = super.render(width);
    const layout = this.core.visualLayout;
    if (!this.visual || !layout) return lines;

    // Map grapheme endpoints to Pi's UTF-16 offsets, then clip to visible wraps.
    const p = this.prompt();
    const a = Math.min(this.anchor, p.pos), b = Math.max(this.anchor, p.pos);
    const linewise = this.mode === "V-LINE";
    const start = p.cells.slice(0, linewise ? p.start(a) : a).join("").length;
    const last = p.cells.slice(0, linewise ? p.end(b) : b).join("").length;
    const end = linewise ? last : last + (p.cells[b]?.length ?? 0);
    const offsets = [0];
    for (const line of this.getLines()) offsets.push(offsets.at(-1)! + line.length + 1);
    const padding = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
    const cursor = this.getCursor();
    for (let i = 1; i < lines.length - 1; i++) {
      const row = layout.rows[this.core.scrollOffset + i - 1];
      if (!row) break;
      const base = offsets[row.logicalLine] + row.startCol;
      const from = Math.max(0, start - base);
      // An empty selected line occupies one space, even at end of input.
      const to = row.text ? Math.min(row.text.length, end - base) : Number(base <= last);
      if (from >= to) continue;
      // Keep Pi's zero-width cursor markers together inside the highlight.
      const col = cursor.col - row.startCol;
      const hasCursor = cursor.line === row.logicalLine && col >= from && col < to;
      const markers = hasCursor ? renderFakeCursor("").length + (this.focused ? CURSOR_MARKER.length : 0) : 0;
      const left = padding + from, right = padding + to + markers;
      const line = lines[i];
      lines[i] = line.slice(0, left) + this.highlight(line.slice(left, right)) + line.slice(right);
    }
    return lines;
  }
  private input(data: string) {
    const enter = matchesKey(data, "enter");
    const send = matchesKey(data, "ctrl+enter");
    const confirmName = enter && this.naming && this.getText().startsWith("/name ");
    if (send || (this.mode === "NORMAL" && enter) || confirmName) {
      if (!this.disableSubmit) {
        if (send && this.isShowingAutocomplete()) {
          const mode = this.promptMode;
          // Pi leaves the draft intact if the selection is missing or stale.
          if (mode === "COMMAND" || mode === "MENTION") this.core.applySelectedCompletion();
        }
        this.reset();
        this.core.submitValue();
      }
      return;
    }
    if (matchesKey(data, "escape")) {
      if (this.pending) { this.pending = ""; return; }
      if (this.mode === "NORMAL") return super.handleInput(data);
      this.naming = false;
      this.core.cancelAutocomplete();
      const p = this.prompt();
      const pos = this.typing ? Math.max(p.start(), p.pos - 1) : p.pos;
      this.mode = "NORMAL";
      this.apply(p, pos);
      if (this.inserting) this.remember(this.inserting);
      this.inserting = undefined;
      return;
    }
    const key = decodePrintableKey(data) ?? (/^[^\p{Cc}]$/u.test(data) ? data : undefined);
    if (this.typing || !key) {
      if (this.visual && !key) this.mode = "NORMAL";
      this.pending = "";
      this.column = undefined;
      if (this.mode === "NORMAL" && !key) {
        // At the latest message, let Pi handle its empty-prompt exit shortcut.
        if (matchesKey(data, "ctrl+d") && !this.getText() && primaryView(this.viewport)?.isFollowingEnd) {
          return super.handleInput(data);
        }
        if (scrollHalfPage(this.viewport, data)) return;
      }
      if (this.mode === "REPLACE" && key) {
        const p = this.prompt();
        if (p.pos < p.end()) p.cells.splice(p.pos, 1);
        this.apply(p, p.pos);
      }
      if (this.typing && this.recording && !this.replaying) {
        if (key) this.recording.text += key;
        else this.recording = undefined;
      }
      if (this.typing && this.isShowingAutocomplete()) {
        // Pi's native Enter can execute a slash command. Tab only fills it.
        if (enter) return super.handleInput("\t");
        if (matchesKey(data, "ctrl+n")) return super.handleInput("\x1b[B");
        if (matchesKey(data, "ctrl+p")) return super.handleInput("\x1b[A");
      }
      if (this.typing && enter) return this.core.addNewLine();
      super.handleInput(data);
      if (enter && !this.getText()) this.reset();
      return;
    }
    const chord = this.pending + key;
    this.pending = "";
    if (!this.visual) {
      switch (chord) {
        case "[": case "]": this.pending = chord; return;
        case "gk": case "K": return this.messages("");
        case "J": case "[[": case "]]": return this.messages(chord);
        case "gn": case "gr": case "gt": case "gf": {
          const actions = { gn: "app.session.new", gr: "app.session.resume", gt: "app.session.tree", gf: "app.session.fork" } as const;
          if (this.sessionReady()) this.actionHandlers.get(actions[chord])?.();
          return;
        }
        case "gN":
          if (!this.sessionReady()) return;
          this.setText("/name ");
          this.mode = "INSERT";
          this.naming = true;
          return;
        case "gq": return this.actionHandlers.get("app.message.dequeue")?.();
        case "gs":
          // Pi prepends the queue to the draft. Never send unrelated text or
          // execute a restored slash/shell command without confirmation.
          if (this.disableSubmit || this.getText()) return;
          this.actionHandlers.get("app.message.dequeue")?.();
          if (this.getText().trim() && !/^\s*[!/]/.test(this.getText())) this.core.submitValue();
          return;
        case "M": return this.actionHandlers.get("app.model.select")?.();
        case "gm": return this.actionHandlers.get("app.model.cycleForward")?.();
        case "gM": return this.actionHandlers.get("app.model.cycleBackward")?.();
        case "ge": return this.effort(1);
        case "gE": return this.effort(-1);
        case ".":
          if (!this.lastChange || this.replaying) return;
          this.replaying = true;
          try {
            const { chord, text } = this.lastChange;
            for (const c of chord) this.input(c);
            if (this.typing) {
              for (const c of text) this.input(c);
              this.input("\x1b");
            }
          } finally { this.replaying = false; }
          return;
      }
    }
    // [count] [operator [count]] motion. In particular, 0 alone is a motion.
    const parts = /^([1-9]\d*)?(?:([dcy])([1-9]\d*)?)?(.*)$/u.exec(chord)!;
    const [, n, op, m, motion] = parts;
    if ((!motion && !(op && this.visual)) || /^(g|[fFtTr])$/.test(motion) || (op && /^[ia]$/.test(motion))) {
      if (chord.length < 16) this.pending = chord;
      return;
    }
    const count = Math.min(10000, +(n || 1) * +(m || 1));
    const p = this.prompt();
    p.pos = p.normal(p.pos);
    const before = this.snapshot(p);
    this.recording = this.visual ? undefined : { chord, text: "" };
    if (!/^[jk]$/.test(motion)) this.column = undefined;
    if (!op && (motion === "u" || motion === "U")) {
      const [from, to] = motion === "u" ? [this.past, this.future] : [this.future, this.past];
      const saved = from.pop();
      if (!saved) return;
      to.push(before);
      this.mode = "NORMAL";
      this.core.setTextInternal(saved.text);
      return this.apply(this.prompt(), saved.pos);
    }
    this.command(p, op, motion, count, !!n);
    if (this.typing) this.inserting = before;
    else this.remember(before);
  }

  private command(p: Prompt, op: string | undefined, key: string, count: number, counted: boolean) {
    const { cells, pos } = p;
    const start = p.start(), end = p.end();
    const insert = (at: number) => {
      this.mode = key === "R" ? "REPLACE" : "INSERT";
      this.apply(p, at);
    };
    const operate = (action: string, a: number, b: number, lines = false) => {
      if (lines) { a = p.start(a); b = p.end(b); }
      this.register = { cells: cells.slice(a, b), lines };
      this.mode = "NORMAL";
      if (action === "y") {
        const text = this.core.expandPasteMarkers(this.register.cells.join(""));
        if (text) this.copy(text);
        return this.apply(p, a);
      }
      if (lines && action === "d") {
        if (b < cells.length) b++;
        else if (a) a--;
      }
      cells.splice(a, b - a);
      if (action === "c") return insert(a);
      this.apply(p, lines ? p.first(Math.min(a, cells.length)) : a);
    };
    if (this.visual && (op || key === "x")) {
      const a = Math.min(pos, this.anchor), b = Math.max(pos, this.anchor);
      return operate(op || "d", a, this.mode === "V-LINE" ? b : b + 1, this.mode === "V-LINE");
    }
    if (op && key === op) return operate(op, pos, p.vertical(pos, count - 1), true);
    if (op && /^[ia].$/u.test(key)) {
      const range = p.object(key);
      if (range) operate(op, ...range);
      return;
    }
    if (!op) switch (key) {
      case "v": case "V": {
        const next = key === "v" ? "VISUAL" : "V-LINE";
        if (!this.visual) this.anchor = pos;
        this.mode = this.mode === next ? "NORMAL" : next;
        return this.apply(p, pos);
      }
      case "/": case "!": case "@":
        insert(pos);
        return super.handleInput(key);
      case "i": case "R": return insert(pos);
      case "I": return insert(p.first());
      case "a": return insert(Math.min(pos + 1, end));
      case "A": return insert(end);
      case "o": case "O":
        cells.splice(key === "o" ? end : start, 0, "\n");
        return insert(key === "o" ? end + 1 : start);
      case "x": case "s": return operate(key === "x" ? "d" : "c", pos, Math.min(pos + count, end));
      case "X": return operate("d", Math.max(start, pos - count), pos);
      case "S": return operate("c", pos, pos, true);
      case "D": case "C": case "Y": return operate(key.toLowerCase(), pos, end);
      case "p": case "P": {
        if (!this.register) return;
        const { lines, cells: saved } = this.register;
        const at = lines ? (key === "p" ? end : start) : Math.min(pos + Number(key === "p"), end);
        const paste = lines ? (key === "p" ? ["\n", ...saved] : [...saved, "\n"]) : saved;
        p.cells = cells.slice(0, at).concat(paste, cells.slice(at));
        return this.apply(p, at + (lines ? Number(key === "p") : Math.max(0, paste.length - 1)));
      }
      case "gJ": {
        if (end === cells.length) return;
        const next = p.first(end + 1);
        cells.splice(end, next - end, " ");
        return this.apply(p, end);
      }
      case "~":
        for (let i = pos; i < Math.min(end, pos + count); i++) {
          const c = cells[i];
          if (!c.startsWith("[paste #")) cells[i] = c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
        }
        return this.apply(p, Math.min(end, pos + count));
    }
    if (!op && key.startsWith("r") && pos + count <= end) {
      cells.fill(key.slice(1), pos, pos + count);
      return this.apply(p, pos + count - 1);
    }
    let target = pos, inclusive = false, lines = false;
    if (key === ";" || key === ",") {
      if (!this.find) return;
      const k = this.find[0];
      key = key === ";" ? this.find : (k === k.toUpperCase() ? k.toLowerCase() : k.toUpperCase()) + this.find.slice(1);
    } else if (/^[ftFT].$/u.test(key)) this.find = key;
    switch (key) {
      case "h": target = Math.max(start, pos - count); break;
      case "l": target = Math.min(end, pos + count); break;
      case "j": case "k":
        this.column ??= pos - start;
        target = p.vertical(pos, key === "j" ? count : -count, this.column);
        lines = true;
        break;
      case "0": target = start; break;
      case "^": target = p.first(); break;
      case "$": target = end; break;
      case "gg": case "G":
        target = p.first(counted ? p.vertical(0, count - 1) : key === "G" ? cells.length : 0);
        lines = true;
        break;
      case "w": case "W": case "b": case "B": case "e": case "E":
        inclusive = /[eE]/.test(key);
        for (let i = 0; i < count; i++) {
          if (op === "c" && /[wW]/.test(key) && p.kind(target, false) && i === count - 1) {
            const kind = (x: number) => p.kind(x, key === "W");
            while (kind(target + 1) === kind(target)) target++;
            inclusive = true;
          } else target = p.word(target, key);
        }
        break;
      default: {
        if (!/^[ftFT].$/u.test(key)) return;
        const dir = /[ft]/.test(key[0]) ? 1 : -1;
        while (count--) {
          do { target += dir; } while (target >= start && target < end && cells[target] !== key.slice(1));
          if (target < start || target >= end) return;
        }
        if (/[tT]/.test(key[0])) target -= dir;
        inclusive = dir > 0;
      }
    }
    if (!op) return this.apply(p, target);
    operate(op, Math.min(pos, target), Math.max(pos, target) + Number(inclusive), lines);
  }
}

type Turn = { id: string; role: "user" | "assistant"; text: string; parent?: Turn; children: Turn[] };

// Collapse tools and metadata onto their nearest visible ancestor. Keep the
// original entry IDs: equal prompts on different branches are distinct.
function transcript(entries: SessionEntry[], leaf: string | null) {
  const roots: Turn[] = [];
  const byId = new Map<string, Turn | undefined>();
  for (const entry of entries) {
    const parent = entry.parentId ? byId.get(entry.parentId) : undefined;
    byId.set(entry.id, parent);
    if (entry.type !== "message") continue;
    const { role } = entry.message;
    if (role !== "user" && role !== "assistant") continue;
    const { content } = entry.message;
    const text = typeof content === "string" ? content : content.filter(b => b.type === "text").map(b => b.text).join(role === "user" ? "" : "\n");
    if (!text.trim()) continue;
    const turn: Turn = { id: entry.id, role, text, parent, children: [] };
    (parent?.children ?? roots).push(turn);
    byId.set(entry.id, turn);
  }
  return { roots, active: leaf ? byId.get(leaf) : undefined };
}

// Pi exposes the fullscreen ScrollView through the TUI, but not through the
// extension API. Its document contains the header, resources and chat. Keep
// this adapter local and leave regular terminal scrollback alone.
function primaryView(tui: TUI) {
  return (tui as TUI & { getPrimaryScrollView?(): ScrollView }).getPrimaryScrollView?.();
}

function transcriptView(tui: TUI) {
  const view = primaryView(tui);
  const document = view?.children[0] as Container | undefined;
  const chat = document?.children?.[2] as Container | undefined;
  if (!view?.primary || !document || !chat?.children) return;
  return { view, document, chat };
}

function scrollHalfPage(tui: TUI, data: string) {
  const direction = matchesKey(data, "ctrl+u") ? -1 : matchesKey(data, "ctrl+d") ? 1 : 0;
  if (!direction) return false;
  const view = primaryView(tui);
  if (!view?.primary) return false;
  view.scrollBy(direction * Math.max(1, Math.floor(view.viewportHeight / 2)));
  tui.requestRender();
  return true;
}

// Restored components carry entry IDs. Live messages may only carry their
// text, so match those in conversation order, not by a global text lookup.
function messageComponents(chat: Container, active?: Turn) {
  const matches = new Map<Component, Turn>();
  let end = chat.children.length;
  for (let turn = active; turn; turn = turn.parent) {
    for (let i = end - 1; i >= 0; i--) {
      const part = chat.children[i] as Component & {
        messageId?: string; text?: string; markdownTransformers?: unknown;
        lastMessage?: { content: { type: string; text?: string }[] };
      };
      const content = part.lastMessage?.content;
      const text = turn.role === "user" ? ("markdownTransformers" in part ? part.text : undefined) :
        Array.isArray(content) ? content.filter(b => b.type === "text").map(b => b.text).join("\n") : undefined;
      if (part.messageId ? part.messageId === turn.id : text === turn.text) {
        matches.set(part, turn);
        end = i;
        break;
      }
    }
  }
  return matches;
}

// Pi's selectedBg matches userMessageBg in both default themes. Use the
// contrasting search tint and restore it after Markdown's embedded styles.
function highlightMessage(line: string, width: number, bg: string) {
  if (line.includes("\x1b_G") || line.includes("\x1b]1337;File=")) return line;
  const padding = " ".repeat(Math.max(0, width - visibleWidth(line)));
  return bg + line.replace(/\x1b\[[\d;:]*m/g, "$&" + bg) + padding + "\x1b[49m";
}

type Selection = { turn: Turn; fork: boolean };

function sessionBlock(ctx: ExtensionContext) {
  if (ctx.ui.getEditorText()) return "Clear draft before using session commands";
  if (!ctx.isIdle() || ctx.hasPendingMessages()) return "Wait for Pi to finish";
  return "";
}

async function browse(ctx: ExtensionContext, editor: VimEditor, canBranch: boolean, start: string) {
  const tui = editor.viewport;
  const target = transcriptView(tui);
  if (!target) {
    ctx.ui.notify("Message navigation requires Pi's fullscreen transcript", "warning");
    return;
  }
  const { view, document, chat } = target;
  const session = ctx.sessionManager;
  const { roots, active } = transcript(session.getEntries(), session.getLeafId());
  const initial = active ?? roots.at(-1);
  if (!initial) {
    ctx.ui.notify("No messages yet", "info");
    return;
  }
  // Remember the path through each fork, including when browsing back up.
  const next = new Map<Turn, Turn>();
  for (let t = initial; t.parent; t = t.parent) next.set(t.parent, t);
  let selected: Turn = initial;
  const child = () => next.get(selected) ?? selected.children.at(-1);
  const siblings = (t: Turn) => t.parent?.children ?? roots;
  function fork() {
    let t = selected;
    while (t.parent && siblings(t).length === 1) t = t.parent;
    return t;
  }
  // The transcript and counter share one path, rebuilt only at a fork.
  function previewPath() {
    const path: Turn[] = [];
    for (let t: Turn | undefined = selected; t; t = t.parent) path.push(t);
    path.reverse();
    for (let t = child(); t; t = next.get(t) ?? t.children.at(-1)) path.push(t);
    return path;
  }
  let path = previewPath();
  function cycle(direction: number) {
    const t = fork(), choices = siblings(t);
    if (choices.length < 2) return;
    selected = choices[(choices.indexOf(t) + direction + choices.length) % choices.length];
    if (selected.parent) next.set(selected.parent, selected);
    path = previewPath();
  }
  if (start === "J") selected = path[0];
  if (start === "[[" || start === "]]") cycle(start === "[[" ? -1 : 1);
  const components = messageComponents(chat, active);
  const live = new Set<Turn>();
  for (let t = active; t; t = t.parent) live.add(t);
  const originalTop = view.scrollTop, following = view.isFollowingEnd;
  return new Promise<Selection | undefined>(resolve => {
    let pending = "", reveal = true, lastWidth = 0;
    let revealTop: number | undefined;
    // Pi measures the document, updates scroll bounds, then positions rows
    // for this frame. Scroll between the last two steps, not after paint.
    const updateLayout = view.updateLayout;
    const layout: ScrollView["updateLayout"] = (...args) => {
      updateLayout.call(view, ...args);
      if (revealTop !== undefined) {
        view.scrollTo(revealTop, { disableFollow: true });
        revealTop = undefined;
      }
    };
    const theme = ctx.ui.theme;
    const blocked = () => sessionBlock(ctx) || (!canBranch ? "Browsing only" : "");
    // Substitute only the displayed chat. Pi keeps appending to its own
    // container; never mutate its children or the session while previewing.
    const display: Component = {
      invalidate() { chat.invalidate(); },
      render(width) {
        const rows: string[] = [];
        const visible = new Set(path);
        const bg = theme.getBgAnsi("searchMatchBg");
        const append = (turn: Turn | undefined, lines: string[]) => {
          for (const line of lines) rows.push(turn === selected ? highlightMessage(line, width, bg) : line);
        };
        let marker = -1;
        const mark = (turn: Turn) => {
          if (turn !== selected) return;
          marker = rows.length;
          const t = fork(), choices = siblings(t);
          const branch = choices.length > 1 ? ` · branch ${choices.indexOf(t) + 1}/${choices.length}` : "";
          const action = blocked() || (turn.role === "user" ? "Enter edit from here · F fork" : "Enter continue here · F fork");
          rows.push(theme.fg("accent", truncateToWidth(`▶ ${turn.role}${branch} · ${action}`, width)));
        };
        for (const part of chat.children) {
          const turn = components.get(part);
          if (turn) {
            if (!visible.has(turn)) break;
            mark(turn);
          }
          append(turn, part.render(width));
        }
        // Only synthesize the alternate suffix, or an individual selection
        // Pi has dropped from the rendered history after compaction.
        for (const turn of path) {
          if (live.has(turn) && (turn !== selected || marker >= 0)) continue;
          mark(turn);
          rows.push(theme.fg("muted", truncateToWidth(`  ${turn.role} · preview`, width)));
          const text = turn.text.split("\n").map(line => replaceControlCharacters(line)).join("\n");
          append(turn, wrapTextWithAnsi(text, width));
        }
        if (reveal || width !== lastWidth) {
          reveal = false;
          lastWidth = width;
          revealTop = document.children.slice(0, 2).reduce((n, c) => n + c.render(width).length, marker - 1);
        }
        return rows;
      },
    };
    const status = () => {
      const count = `${path.indexOf(selected) + 1}/${path.length}`;
      const label = `MESSAGES ${count}${pending ? `  ${pending}_` : ""}`;
      const hints = `${label}  J/K move · [[/]] branch · y copy · Esc close`;
      const width = tui.terminal.columns;
      editor.status(visibleWidth(hints) <= width ? hints : label.length <= width ? label : count);
    };
    function done(selection?: Selection) {
      if (view.updateLayout === layout) view.updateLayout = updateLayout;
      if (document.children[2] === display) document.children[2] = chat;
      editor.browser = undefined;
      editor.status("NORMAL");
      if (following || selection) view.scrollToEnd();
      else view.scrollTo(originalTop, { disableFollow: true });
      tui.requestRender();
      resolve(selection);
    }
    view.updateLayout = layout;
    document.children[2] = display;
    editor.browser = {
      close: done,
      input(data) {
        const key = decodePrintableKey(data) ?? data;
        if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) return done(undefined);
        if (key === "y") {
          editor.yankMessage(selected.text);
          return done(undefined);
        }
        if ((matchesKey(data, "enter") || key === "F") && !blocked()) {
          return done({ turn: selected, fork: key === "F" });
        }
        const chord = pending + key;
        pending = "";
        switch (chord) {
          case "g": case "[": case "]": pending = chord; status(); tui.requestRender(); return;
          case "gg": selected = path[0]; break;
          case "G": selected = path.at(-1)!; break;
          case "K": case "k": selected = selected.parent ?? selected; break;
          case "J": case "j": {
            const following = child();
            if (!following && chord === "J") return done(undefined);
            selected = following ?? selected;
            break;
          }
          case "[[": case "h": cycle(-1); break;
          case "]]": case "l": cycle(1); break;
          default: {
            scrollHalfPage(tui, data);
            status();
            return;
          }
        }
        reveal = true;
        status();
        tui.requestRender();
      },
    };
    status();
    tui.requestRender();
  });
}

// Fullscreen Pi resolves OSC 8 targets and distinguishes clicks from drags
// before calling its internal browser callback. A verse has no local browser.
function copyLinks(tui: TUI, ctx: ExtensionContext) {
  const screen = tui as unknown as { mode: string; openUrl?: (url: string) => void };
  const original = screen.openUrl;
  if (screen.mode !== "fullscreen" || typeof original !== "function") return;

  // A headless terminal often looks like plain xterm. Pi itself needs the
  // link metadata for hit testing even when the terminal can't open links.
  const caps = getCapabilities();
  const enabled = { ...caps, hyperlinks: true };
  if (!caps.hyperlinks) setCapabilities(enabled);
  screen.openUrl = url => {
    void copyToClipboard(url).then(
      () => ctx.ui.notify("Link copied", "info"),
      error => ctx.ui.notify(`Couldn't copy link: ${error.message}`, "warning"),
    );
  };
  return () => {
    screen.openUrl = original;
    if (getCapabilities() === enabled) setCapabilities(caps);
  };
}

export default function (pi: ExtensionAPI) {
  let current: VimEditor | undefined;
  pi.registerCommand("vim-messages", {
    description: "Browse messages and branch at the selection",
    async handler(args, ctx) {
      if (ctx.mode !== "tui" || !current) return;
      const selection = await browse(ctx, current, true, args.trim());
      if (!selection || sessionBlock(ctx)) return;
      const { turn, fork } = selection;
      if (fork) {
        await ctx.fork(turn.id, { position: turn.role === "user" ? "before" : "at" });
      } else {
        await ctx.navigateTree(turn.id, { summarize: false });
      }
    },
  });
  let detachEditor: (() => void) | undefined;
  pi.on("session_shutdown", () => {
    detachEditor?.();
    detachEditor = undefined;
    current?.browser?.close();
    current = undefined;
  });
  pi.on("session_start", (_, ctx) => {
    if (ctx.mode !== "tui") return;
    let label = "NORMAL";
    const modeColor = (text: string) => {
      const theme = ctx.ui.theme;
      switch (label.split(" ", 1)[0]) {
        case "INSERT": return theme.fg("success", text);
        case "REPLACE": return theme.fg("syntaxString", text);
        case "VISUAL": case "V-LINE": return theme.fg("warning", text);
        case "SHELL": return theme.fg("error", text);
        case "COMMAND": case "MENTION": case "SEARCH": return theme.fg("syntaxKeyword", text);
        default: return theme.fg("accent", text);
      }
    };
    ctx.ui.setFooter((tui, _theme, data) => ({
      dispose: data.onBranchChange(() => tui.requestRender()),
      invalidate() {},
      render(width) {
        const theme = ctx.ui.theme;
        const mode = modeColor(replaceControlCharacters(label).replace(/ +/g, " "));
        const usage = ctx.getContextUsage();
        const percent = usage?.percent == null ? "?" : `${Math.round(usage.percent)}%`;
        const size = usage?.contextWindow ?? ctx.model?.contextWindow;
        const context = `ctx ${percent}${size ? `/${Math.round(size / 1000)}k` : ""}`;
        const effort = pi.getThinkingLevel();
        const model = ctx.model?.id ?? "no model";
        const right = theme.fg("muted", context) + "  " + theme.getThinkingBorderColor(effort)(
          ctx.model?.reasoning ? `${model} · ${effort}` : model);
        const home = process.env.HOME;
        const cwd = home && (ctx.cwd === home || ctx.cwd.startsWith(home + "/")) ? "~" + ctx.cwd.slice(home.length) : ctx.cwd;
        const branch = data.getGitBranch();
        const path = replaceControlCharacters(cwd + (branch ? ` (${branch})` : ""));
        // Give navigation hints priority over the path and model on narrow screens.
        const room = width - visibleWidth(mode) - visibleWidth(right);
        const dir = room > 4 ? "  " + theme.fg("dim", truncateToWidth(path, room - 4)) : "";
        const gap = " ".repeat(Math.max(1, room - visibleWidth(dir)));
        return [truncateToWidth(mode + dir + gap + right, width)];
      },
    }));
    ctx.ui.setEditorComponent((tui, theme, kb) => {
      const editor = new VimEditor(tui, theme, kb, { embedWorkingStatus: true });
      current?.browser?.close();
      current = editor;
      editor.viewport = tui;
      detachEditor?.();
      const restoreLinks = copyLinks(tui, ctx);
      let promptLabel = "NORMAL", listLabel: string | undefined;
      editor.modeColor = modeColor;
      const refresh = () => {
        label = listLabel ?? promptLabel;
        ctx.ui.setStatus("v-vim", label);
      };
      const footer = listStatus(tui, label => { listLabel = label; refresh(); });
      const unsubscribe = ctx.ui.onTerminalInput(listKeys(tui, footer.update));
      detachEditor = () => { unsubscribe(); footer.restore(); restoreLinks?.(); };
      editor.sessionReady = () => {
        const reason = sessionBlock(ctx);
        if (reason) ctx.ui.notify(reason, "info");
        return !reason && !editor.disableSubmit;
      };
      // Only command handlers get navigateTree. Never submit a command over
      // a draft: even restoring its text would lose collapsed paste data.
      editor.messages = start => {
        if (editor.getText() || editor.disableSubmit) {
          void browse(ctx, editor, false, start).catch(error => ctx.ui.notify(String(error), "error"));
        } else editor.onSubmit?.(start ? `/vim-messages ${start}` : "/vim-messages");
      };
      // Pi uses OSC 52 to reach the host terminal from a headless verse.
      editor.copy = text => {
        void copyToClipboard(text).catch(error => ctx.ui.notify(`Yanked locally only: ${error.message}`, "warning"));
      };
      editor.highlight = text => ctx.ui.theme.bg("selectedBg", text);
      editor.status = label => { promptLabel = label; refresh(); };
      editor.status("NORMAL");
      editor.effort = direction => {
        if (!ctx.model) return;
        const levels = getSupportedThinkingLevels(ctx.model);
        if (levels.length < 2) return ctx.ui.notify("This model has no adjustable effort", "info");
        const current = pi.getThinkingLevel();
        const i = levels.findIndex(level => level === current);
        pi.setThinkingLevel(levels[(i + direction + levels.length) % levels.length]);
      };
      return editor;
    });
  });
}
