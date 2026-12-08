import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, Tooltip } from "@codemirror/view";

/**
 * Shows "Cannot edit in read-only editor" at the cursor when someone tries to
 * type, delete, paste, cut or drop into a read-only editor (e.g. the response
 * body), like VS Code does. CodeMirror already blocks the edit; this only
 * explains why nothing happened.
 */

const MESSAGE = "Cannot edit in read-only editor";
const HIDE_AFTER_MS = 1500;

const setReadOnlyTip = StateEffect.define<number | null>();

const readOnlyTipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    for (const e of tr.effects) {
      if (e.is(setReadOnlyTip)) {
        if (e.value === null) return null;
        return {
          pos: e.value,
          above: true,
          strictSide: false,
          arrow: true,
          create: () => {
            const dom = document.createElement("div");
            dom.className = "cm-readonly-tip";
            dom.textContent = MESSAGE;
            return { dom };
          },
        };
      }
    }
    // Any cursor move or click hides it
    if (tip && tr.selection) return null;
    return tip;
  },
  provide: (f) => showTooltip.from(f),
});

const hideTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function flashTip(view: EditorView) {
  const prev = hideTimers.get(view);
  if (prev) clearTimeout(prev);
  view.dispatch({ effects: setReadOnlyTip.of(view.state.selection.main.head) });
  hideTimers.set(
    view,
    setTimeout(() => {
      hideTimers.delete(view);
      // The view may have been destroyed in the meantime
      if (view.dom.isConnected) view.dispatch({ effects: setReadOnlyTip.of(null) });
    }, HIDE_AFTER_MS),
  );
}

/** Keys that would edit the document. Navigation, copy, select-all etc. are left alone. */
function isEditingKey(e: KeyboardEvent): boolean {
  if (e.isComposing) return false;
  if (e.key === "Backspace" || e.key === "Delete" || e.key === "Enter" || e.key === "Tab") {
    return !e.metaKey && !e.ctrlKey && !e.altKey;
  }
  if (e.metaKey || e.ctrlKey) {
    // Cut, paste, undo/redo would edit
    return ["x", "v", "z", "y"].includes(e.key.toLowerCase());
  }
  // Printable character
  return e.key.length === 1;
}

export const readOnlyTooltip = [
  readOnlyTipField,
  EditorView.domEventHandlers({
    keydown(e, view) {
      if (view.state.readOnly && isEditingKey(e)) flashTip(view);
      return false;
    },
    paste(_e, view) {
      if (view.state.readOnly) flashTip(view);
      return false;
    },
    drop(_e, view) {
      if (view.state.readOnly) flashTip(view);
      return false;
    },
  }),
  EditorView.baseTheme({
    // CodeMirror adds `cm-tooltip` to the tooltip's own dom, so both classes sit on one element
    ".cm-tooltip.cm-readonly-tip": {
      padding: "3px 8px",
      fontSize: "12px",
      fontFamily: "inherit",
      whiteSpace: "nowrap",
      color: "var(--editor-fg)",
      backgroundColor: "var(--ui-panel-bg)",
      border: "1px solid rgb(var(--common-accent))",
      borderRadius: "3px",
    },
    ".cm-tooltip.cm-readonly-tip .cm-tooltip-arrow:before": {
      borderTopColor: "rgb(var(--common-accent))",
    },
    ".cm-tooltip.cm-readonly-tip .cm-tooltip-arrow:after": {
      borderTopColor: "var(--ui-panel-bg)",
    },
  }),
];
