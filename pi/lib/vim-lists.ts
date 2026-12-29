import { decodePrintableKey, isKeyRelease, matchesKey, replaceControlCharacters, type Component, type TUI } from "@earendil-works/pi-tui";

// Pi focuses either a list or a selector that delegates to one. These fields
// are internal; don't rely on constructor names (Pi bundles its components).
type Selector = Component & {
  treeList?: Selector; sessionList?: Selector; selectList?: Selector; settingsList?: Selector;
  submenuComponent?: Selector; activeComponent?: Selector; inputComponent?: Selector;
  labelInput?: unknown; mode?: string; confirmingDeletePath?: string | null; searchInput?: unknown;
  selectedIndex?: number;
  getDisplayItems?(): unknown[];
  filteredNodes?: { node: { entry: { id: string } } }[]; filteredSessions?: unknown[]; filteredModels?: unknown[];
  visibleParentMap?: Map<string, string | null>; visibleChildrenMap?: Map<string, string[]>;
  children?: Component[]; searchLine?: Component; getSearchQuery?(): string; copySelected?(): void;
  searchQuery?: string; applyFilter?(): void; foldedNodes?: Set<string>;
  filteredProviders?: unknown[]; filteredItems?: unknown[]; messages?: unknown[]; options?: unknown[];
};

function focusedList(focus: Selector) {
  if (focus.labelInput || focus.mode === "rename" || focus.sessionList?.confirmingDeletePath) return;
  let owner = focus;
  // Settings keeps focus while opening submenus, some of which are text fields.
  for (;;) {
    const child = owner.submenuComponent ?? owner.activeComponent ?? owner.inputComponent ?? owner.settingsList;
    if (!child || child === owner) break;
    owner = child;
  }
  const list = owner.treeList ?? owner.sessionList ?? owner.selectList ?? owner;
  const items = list.getDisplayItems?.() ?? list.filteredNodes ?? list.filteredSessions ?? list.filteredModels ??
    list.filteredProviders ?? list.filteredItems ?? list.messages ?? list.options;
  if (typeof list.selectedIndex !== "number" || !Array.isArray(items)) return;
  return { owner, list, count: items.length, tree: !!owner.treeList,
    searchable: !!(owner.searchInput || list.searchInput) };
}

// Pi proxies TUI methods: reading setFocus twice gives two different wrappers.
// Keep one dispatcher per renderer across reloads, with no session in its closure.
const focusSlot = Symbol.for("v.vim.focus");
type FocusSlot = { listener?: TUI["setFocus"] };
function focusEvents(tui: TUI & { [focusSlot]?: FocusSlot }) {
  if (tui[focusSlot]) return tui[focusSlot];
  const slot: FocusSlot = {};
  const focus = tui.setFocus;
  tui.setFocus = component => {
    focus.call(tui, component);
    slot.listener?.(component);
  };
  tui[focusSlot] = slot;
  return slot;
}

// The tree replaces the editor. Give it the same footer slot while focused,
// and read the query *after* Pi handles input (including backspace and Esc).
export function listStatus(tui: TUI, status: (text?: string) => void) {
  const events = focusEvents(tui);
  const seen = new WeakSet<Component>();
  let tree: Selector | undefined, mode: string | undefined;
  function refresh() {
    if (!tree) return status(mode);
    if (tree.labelInput) return status("TREE · LABEL");
    const query = replaceControlCharacters(tree.treeList?.getSearchQuery?.() ?? "");
    if (mode === "SEARCH") return status(`TREE  /${query}▏  · Esc navigate`);
    const prefix = mode?.replace(/^LIST/, "TREE") ?? "TREE";
    status(`${prefix}${query ? `  /${query}` : ""}  Ctrl-N/P move · h/l fold · [[/]] branch · type to search · Enter select · Esc close`);
  }
  const setFocus: TUI["setFocus"] = component => {
    const target = component as Selector | null;
    const previous = tree;
    tree = target?.treeList ? target : undefined;
    if (tree?.children && tree.searchLine && tree.handleInput && !seen.has(tree)) {
      seen.add(tree);
      const index = tree.children.indexOf(tree.searchLine);
      // Pi places TreeHelp between the title and the search line.
      if (index === 4) tree.children.splice(index - 1, 2);
      const owner = tree, input = tree.handleInput.bind(tree);
      tree.handleInput = data => {
        input(data);
        if (owner === tree) refresh();
      };
    }
    if (tree !== previous) { mode = undefined; refresh(); }
  };
  events.listener = setFocus;
  return {
    update(label?: string) { mode = label; refresh(); },
    restore() {
      if (events.listener === setFocus) events.listener = undefined;
      tree = undefined;
    },
  };
}

function sibling(list: Selector, direction: number) {
  const nodes = list.filteredNodes;
  let id = nodes?.[list.selectedIndex!]?.node.entry.id;
  while (id && nodes) {
    const parent = list.visibleParentMap?.get(id);
    if (!parent) return;
    const siblings = list.visibleChildrenMap?.get(parent) ?? [];
    if (siblings.length > 1) {
      const i = (siblings.indexOf(id) + direction + siblings.length) % siblings.length;
      return nodes.findIndex(row => row.node.entry.id === siblings[i]);
    }
    id = parent;
  }
}

const up = "\x1b[A", down = "\x1b[B";
const consume = { consume: true };

export function listKeys(tui: TUI, status: (label?: string) => void) {
  const ui = tui as TUI & { getFocusedComponent?(): Component | null };
  let previous: Selector | undefined;
  let mode: "normal" | "search" | "g" | "[" | "]" = "normal";
  function setMode(next: typeof mode) {
    if (mode === next) return;
    mode = next;
    status(mode === "search" ? "SEARCH" : mode === "normal" ? undefined : `LIST  ${mode}_`);
  }
  return (data: string) => {
    if (isKeyRelease(data)) return;
    const focus = ui.getFocusedComponent?.();
    const target = focus?.handleInput && focusedList(focus);
    if (target?.owner !== previous) {
      previous = target?.owner;
      setMode("normal");
    }
    if (!target) return;
    const { list, count, tree, searchable } = target;
    const next = matchesKey(data, "ctrl+n");
    if (next || matchesKey(data, "ctrl+p")) {
      if (mode !== "search") setMode("normal");
      return count ? { data: next ? down : up } : consume;
    }
    // Search fields own printable keys. Only the tree has a separate search mode.
    if (!tree && searchable) return;
    const escape = matchesKey(data, "escape");
    const key = decodePrintableKey(data) ?? data;
    if (mode === "search") {
      // Pi intercepts uppercase L/T as label actions before its text input.
      if (tree && (key === "L" || key === "T") && list.applyFilter) {
        list.searchQuery = (list.searchQuery ?? "") + key;
        list.foldedNodes?.clear();
        list.applyFilter();
        status("SEARCH");
        tui.requestRender();
        return consume;
      }
      if (escape || matchesKey(data, "enter") || matchesKey(data, "ctrl+c")) setMode("normal");
      return escape ? consume : undefined;
    }
    const pending = mode;
    setMode("normal");
    if (pending !== "normal" && escape) return consume;
    if (tree && (key === "[" || key === "]") && key !== pending) { setMode(key); return consume; }
    if (tree && key === "y") { list.copySelected?.(); return consume; }
    if (tree && (key === "J" || key === "K")) return count ? { data: key === "J" ? down : up } : consume;
    if (tree && key === "/") {
      setMode("search");
      return consume;
    }
    if (tree && (key === "h" || key === "l")) return { data: key === "h" ? "\x1b[1;5D" : "\x1b[1;5C" };
    if (key === "g" && pending !== "g") { setMode("g"); return consume; }
    const index = list.selectedIndex!;
    let to: number;
    if (tree && (key === "[" || key === "]") && pending === key) {
      to = sibling(list, key === "[" ? -1 : 1) ?? index;
      if (to < 0) return consume;
    }
    else if (key === "g" && pending === "g") to = 0;
    else if (key === "G") to = count - 1;
    else {
      // Pi handles the first character; subsequent tree shortcuts become filter text.
      if (tree && key !== "L" && key !== "T" && /^[^\p{Cc}]+$/u.test(key)) setMode("search");
      return;
    }
    if (!count || to === index) return consume;
    // Let the selector perform the last step so its preview, change callbacks
    // and cached rows update exactly once, even in a long session tree.
    list.selectedIndex = to + (to < index ? 1 : -1);
    return { data: to < index ? up : down };
  };
}
