/**
 * Temporary request values UI: edit a header, param or body without touching
 * the .void file, then discard it or save it to the file.
 */

import { useEffect, useMemo, useState } from "react";
import { FlaskConical, RotateCcw, Save, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/core/components/ui/dialog";
import { toast } from "@/core/components/ui/sonner";
import { useVoidenEditorStore } from "@/core/editors/voiden/VoidenEditor";
import { saveFileUtil } from "@/core/file-system/hooks";
import { isPathInsideLockedProject } from "@/core/file-system/hooks/useProjectLock";
import { sectionIdAt } from "../stores/responseRunsStore";
import {
  collectEditableValues,
  saveOverridesToDocument,
  sectionIndexAtPos,
  tempOverrideId,
  useTempValuesStore,
  type EditableValue,
  type TempOverride,
} from "../tempValues";

interface TempPanelProps {
  tabId: string;
  panelId: string;
  source?: string | null;
}

function useSection(editor: ReturnType<typeof useVoidenEditorStore.getState>["editor"]) {
  const [section, setSection] = useState({ sectionIndex: 0, sectionId: "default" });
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const sync = () => {
      const sectionIndex = sectionIndexAtPos(editor.state.doc, editor.state.selection.$from.pos);
      const sectionId = sectionIdAt(editor.state.doc, sectionIndex);
      setSection((prev) =>
        prev.sectionIndex === sectionIndex && prev.sectionId === sectionId ? prev : { sectionIndex, sectionId },
      );
    };
    sync();
    editor.on("update", sync);
    editor.on("selectionUpdate", sync);
    return () => {
      editor.off("update", sync);
      editor.off("selectionUpdate", sync);
    };
  }, [editor]);

  return section;
}

const EMPTY_OVERRIDES: Record<string, TempOverride> = {};

function useSectionOverrides(tabId: string, sectionId: string) {
  return useTempValuesStore((s) => s.byTab[tabId]?.[sectionId] ?? EMPTY_OVERRIDES);
}

/** Toolbar button showing how many temporary values the current request has. */
export function TempValuesButton({ tabId, panelId, source }: TempPanelProps) {
  const editor = useVoidenEditorStore((s) => s.editor);
  const { sectionIndex, sectionId } = useSection(editor);
  const overrides = useSectionOverrides(tabId, sectionId);
  const setOverride = useTempValuesStore((s) => s.setOverride);
  const removeOverride = useTempValuesStore((s) => s.removeOverride);
  const clearSection = useTempValuesStore((s) => s.clearSection);
  const [open, setOpen] = useState(false);
  const [draftSectionIndex, setDraftSectionIndex] = useState(sectionIndex);
  const [draftSectionId, setDraftSectionId] = useState(sectionId);

  const count = Object.keys(overrides).length;
  const draftOverrides = useSectionOverrides(tabId, draftSectionId);

  const editable = useMemo(() => {
    if (!editor || editor.isDestroyed) return [] as EditableValue[];
    return collectEditableValues(editor.getJSON(), draftSectionIndex);
  }, [editor, draftSectionIndex, open]);

  const openDialog = () => {
    setDraftSectionIndex(sectionIndex);
    setDraftSectionId(sectionId);
    setOpen(true);
  };

  const edit = (value: EditableValue, next: string) => {
    if (next === value.value) {
      removeOverride(tabId, draftSectionId, value.id);
      return;
    }
    setOverride(tabId, draftSectionId, {
      kind: value.kind,
      key: value.key,
      value: next,
      nodeType: value.nodeType,
      occurrence: value.occurrence,
    });
  };

  const discard = () => {
    clearSection(tabId, draftSectionId);
  };

  const saveToFile = async () => {
    if (!editor || editor.isDestroyed) return;
    if (source && (await isPathInsideLockedProject(source))) {
      toast.info("Project is locked — unlock it to save these values.");
      return;
    }
    const values = Object.values(draftOverrides);
    if (!values.length) return;
    if (!saveOverridesToDocument(editor, draftSectionIndex, values)) {
      toast.info("Nothing to save in this file. These values may come from an inherited file.");
      return;
    }
    try {
      await saveFileUtil(source ?? null, JSON.stringify(editor.getJSON()), panelId, tabId, editor.schema);
      clearSection(tabId, draftSectionId);
      toast.success("Temporary values saved to file");
    } catch (error) {
      toast.error("Could not save temporary values", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={openDialog}
        className="flex items-center gap-1 px-2 py-1 rounded hover:bg-active transition-colors text-xs"
        title="Edit request values without editing the file"
        style={count > 0 ? { color: "var(--warning, #facc15)" } : undefined}
      >
        <FlaskConical size={14} />
        <span className="font-medium">Temp values</span>
        {count > 0 && (
          <span
            className="px-1 rounded text-[10px] font-semibold"
            style={{ backgroundColor: "var(--ui-line)", color: "var(--warning, #facc15)" }}
          >
            Temporary · {count}
          </span>
        )}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        {open && <div className="fixed inset-0 z-50 bg-black/50" />}
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-hidden flex flex-col bg-panel border border-border text-text">
          <DialogHeader>
            <DialogTitle className="text-text flex items-center gap-2">
              Temporary values
              {Object.keys(draftOverrides).length > 0 && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide"
                  style={{ backgroundColor: "var(--ui-line)", color: "var(--warning, #facc15)" }}
                >
                  Temporary
                </span>
              )}
            </DialogTitle>
            <DialogDescription className="text-comment text-xs">
              Changes here stay active for sends of this request until you Discard or Save to file. The file stays untouched until you save them.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {editable.length === 0 && (
              <div className="text-sm text-comment py-6 text-center">
                This request has no headers, params or body values to override.
              </div>
            )}
            {editable.map((value) => {
              const override = draftOverrides[tempOverrideId(value)];
              const current = override ? override.value : value.value;
              const changed = !!override;
              const isBody = value.kind === "body";
              return (
                <div key={value.id} className="space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium text-text">
                      {value.label}
                      {value.occurrence > 0 ? ` (${value.occurrence + 1})` : ""}
                    </span>
                    <span className="text-comment">{value.nodeType}</span>
                    {changed && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide"
                        style={{ backgroundColor: "var(--ui-line)", color: "var(--warning, #facc15)" }}
                      >
                        Temporary
                      </span>
                    )}
                  </div>
                  {isBody ? (
                    <textarea
                      value={current}
                      onChange={(e) => edit(value, e.target.value)}
                      rows={6}
                      spellCheck={false}
                      className="w-full rounded-md border border-border bg-editor px-2 py-1 text-xs font-mono text-text outline-none focus:border-accent"
                    />
                  ) : (
                    <input
                      value={current}
                      onChange={(e) => edit(value, e.target.value)}
                      spellCheck={false}
                      className="w-full rounded-md border border-border bg-editor px-2 py-1 text-xs font-mono text-text outline-none focus:border-accent"
                    />
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={discard}
              disabled={Object.keys(draftOverrides).length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded border border-border text-comment hover:text-text disabled:opacity-40"
            >
              <RotateCcw size={12} />
              Discard
            </button>
            <button
              type="button"
              onClick={saveToFile}
              disabled={Object.keys(draftOverrides).length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent hover:bg-accent/90 text-white disabled:opacity-40"
            >
              <Save size={12} />
              Save to file
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Slim banner once the current request has temporary values active. */
export function TempValuesBar({ tabId, panelId, source }: TempPanelProps) {
  const editor = useVoidenEditorStore((s) => s.editor);
  const { sectionIndex, sectionId } = useSection(editor);
  const overrides = useSectionOverrides(tabId, sectionId);
  const clearSection = useTempValuesStore((s) => s.clearSection);
  const values = Object.values(overrides);
  const [busy, setBusy] = useState(false);

  if (!values.length) return null;

  const discard = () => clearSection(tabId, sectionId);

  const saveToFile = async () => {
    if (!editor || editor.isDestroyed) return;
    if (source && (await isPathInsideLockedProject(source))) {
      toast.info("Project is locked — unlock it to save these values.");
      return;
    }
    setBusy(true);
    try {
      if (!saveOverridesToDocument(editor, sectionIndex, values)) {
        toast.info("Nothing to save in this file. These values may come from an inherited file.");
        return;
      }
      await saveFileUtil(source ?? null, JSON.stringify(editor.getJSON()), panelId, tabId, editor.schema);
      clearSection(tabId, sectionId);
      toast.success("Temporary values saved to file");
    } catch (error) {
      toast.error("Could not save temporary values", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex items-center gap-2 px-2 py-1 border-b border-border text-xs flex-shrink-0"
      data-testid="temp-values-bar"
      style={{ backgroundColor: "color-mix(in srgb, var(--warning, #facc15) 10%, transparent)" }}
    >
      <FlaskConical size={12} style={{ color: "var(--warning, #facc15)" }} />
      <span className="flex-1 truncate">
        <span className="font-semibold" style={{ color: "var(--warning, #facc15)" }}>Temporary</span>
        {" "}values active for this request (stay until discarded or saved): {values.map((v) => v.kind === "body" ? "body" : v.key).join(", ")}
      </span>
      <button
        type="button"
        onClick={discard}
        className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border text-comment hover:text-text"
        title="Discard temporary values"
      >
        <X size={11} />
        Discard
      </button>
      <button
        type="button"
        onClick={saveToFile}
        disabled={busy}
        className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border text-comment hover:text-text disabled:opacity-40"
        title="Save these values to the .void file"
      >
        <Save size={11} />
        Save to file
      </button>
    </div>
  );
}
