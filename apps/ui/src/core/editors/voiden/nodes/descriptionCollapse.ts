import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

/** Tables with a Description column (the third cell of a row) that collapses when the text is long. */
export const COLLAPSIBLE_DESCRIPTION_TABLES = [
  "headers-table",
  "query-table",
  "multipart-table",
  "url-table",
  "path-table",
  "options-table",
  "runtime-variables",
];

/** Lines shown while a long description is collapsed. */
export const COLLAPSED_LINES = 4;

/** Text length above which a description is treated as long enough to need a toggle. */
const LONG_TEXT_CHARS = 220;

/** Positions of the Description cells the user opened with "Show more". */
export const descriptionCollapseKey = new PluginKey<number[]>("descriptionCollapse");

/** A description needs the toggle when it has more than a few lines or is just long. */
export function isLongDescription(cell: PMNode): boolean {
  let breaks = 0;
  cell.descendants((n) => {
    if (n.type.name === "hardBreak") breaks += 1;
  });
  return cell.childCount + breaks > COLLAPSED_LINES || cell.textContent.length > LONG_TEXT_CHARS;
}

/** The Description cell (third cell) of every row in a collapsible table, with its position. */
export function findDescriptionCells(doc: PMNode): Array<{ pos: number; node: PMNode }> {
  const found: Array<{ pos: number; node: PMNode }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "tableRow" || node.childCount < 3) return true;
    const $pos = doc.resolve(pos);
    let inCollapsibleTable = false;
    for (let depth = $pos.depth; depth >= 0; depth -= 1) {
      if (COLLAPSIBLE_DESCRIPTION_TABLES.includes($pos.node(depth).type.name)) {
        inCollapsibleTable = true;
        break;
      }
    }
    if (!inCollapsibleTable) return false;
    node.forEach((cell, offset, index) => {
      if (index === 2) found.push({ pos: pos + 1 + offset, node: cell });
    });
    return false;
  });
  return found;
}

/**
 * Collapses long Description cells to a few lines ending in "…".
 * Only the "Show more" / "Show less" button opens or closes a cell. Clicking or typing in the
 * text, or clicking elsewhere, never changes it.
 */
export function createDescriptionCollapsePlugin(): Plugin {
  return new Plugin<number[]>({
    key: descriptionCollapseKey,
    state: {
      init: () => [],
      apply(tr, expanded) {
        let next = expanded.map((p) => tr.mapping.map(p));
        const toggle = tr.getMeta(descriptionCollapseKey) as { pos: number; open: boolean } | undefined;
        if (toggle) {
          next = toggle.open
            ? next.includes(toggle.pos) ? next : [...next, toggle.pos]
            : next.filter((p) => p !== toggle.pos);
        }
        return next;
      },
    },
    props: {
      decorations(state) {
        const expanded = descriptionCollapseKey.getState(state) ?? [];
        const decorations: Decoration[] = [];
        for (const { pos, node } of findDescriptionCells(state.doc)) {
          if (!isLongDescription(node)) continue;
          const end = pos + node.nodeSize;
          const isOpen = expanded.includes(pos);
          decorations.push(
            Decoration.node(pos, end, {
              class: isOpen ? "voiden-desc-cell" : "voiden-desc-cell voiden-desc-collapsed",
            }),
          );
          decorations.push(
            Decoration.widget(
              end - 1,
              (view) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "voiden-desc-toggle";
                button.dataset.state = isOpen ? "open" : "closed";
                button.setAttribute("contenteditable", "false");
                button.setAttribute("aria-expanded", String(isOpen));
                button.textContent = isOpen ? "Show less" : "Show more";
                // Handle the press ourselves: the editor must not treat it as a click into the text.
                button.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  view.dispatch(view.state.tr.setMeta(descriptionCollapseKey, { pos, open: !isOpen }));
                });
                // Keyboard activation (Enter or Space on the focused button) has no mousedown.
                button.addEventListener("click", (e) => {
                  if (e.detail !== 0) return;
                  e.preventDefault();
                  view.dispatch(view.state.tr.setMeta(descriptionCollapseKey, { pos, open: !isOpen }));
                });
                return button;
              },
              {
                side: 1,
                key: `desc-toggle-${pos}-${isOpen ? "open" : "closed"}`,
                // Let the button handle its own mouse and keyboard events.
                stopEvent: () => true,
                ignoreSelection: true,
              },
            ),
          );
        }
        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}

/** Editor extension that turns the collapse plugin on. */
export const DescriptionCollapse = Extension.create({
  name: "descriptionCollapse",
  addProseMirrorPlugins() {
    return [createDescriptionCollapsePlugin()];
  },
});
