import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/core/components/ui/dialog";
import { resolveAskAtSendDialog, useAskAtSendStore } from "@/core/request-engine/askAtSendStore";

const primaryClass = "rounded-md bg-button-primary px-3 py-1.5 text-sm font-medium text-bg hover:bg-button-primary-hover";
const cancelClass = "rounded-md border border-border bg-transparent px-3 py-1.5 text-sm text-text hover:bg-active/50";

/** Prompt shown when a request uses `{{?name}}` variables. Values apply to this send only. */
export const AskAtSendDialog = () => {
  const request = useAskAtSendStore((s) => s.request);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!request) return;
    const initial: Record<string, string> = {};
    for (const name of request.names) initial[name] = request.prefill[name] ?? "";
    setValues(initial);
  }, [request]);

  if (!request) return null;

  const submit = () => {
    const submitted: Record<string, string> = {};
    for (const name of request.names) submitted[name] = values[name] ?? "";
    resolveAskAtSendDialog(submitted);
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) resolveAskAtSendDialog(null); }}>
      <div className="fixed inset-0 z-50 bg-black/50" />
      <DialogContent className="max-w-md bg-panel border border-border rounded-lg shadow-lg text-text">
        <DialogHeader>
          <DialogTitle className="text-text">Values for this send</DialogTitle>
          <DialogDescription className="text-comment text-xs">
            These values are asked when you send and are never written to the file.
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {request.names.map((name) => (
            <div key={name} className="space-y-1">
              <label htmlFor={`ask-at-send-${name}`} className="text-sm font-medium text-text">
                {name}
              </label>
              <input
                id={`ask-at-send-${name}`}
                autoFocus={request.names[0] === name}
                value={values[name] ?? ""}
                onChange={(event) => setValues((prev) => ({ ...prev, [name]: event.target.value }))}
                spellCheck={false}
                className="w-full rounded-md border border-border bg-editor px-2 py-1.5 text-sm text-text outline-none focus:border-accent"
              />
            </div>
          ))}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button type="button" className={cancelClass} onClick={() => resolveAskAtSendDialog(null)}>
              Cancel
            </button>
            <button type="submit" className={primaryClass}>
              Send
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
