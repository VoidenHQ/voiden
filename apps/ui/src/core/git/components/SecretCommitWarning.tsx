import { useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/core/components/ui/dialog";
import type { SecretFinding } from "@/core/git/utils/hardcodedSecrets";

export interface SecretFileEntry {
  path: string;
  content: string;
  findings: SecretFinding[];
}

/**
 * Pre-commit warning for hardcoded secrets in staged .void files. Shows each
 * file and location, lets the user ignore a false positive, move the literals
 * to the git-ignored private environment, or commit anyway.
 */
export const SecretCommitWarning = ({
  open,
  files,
  busy,
  onIgnore,
  onMoveAndCommit,
  onCommitAnyway,
  onCancel,
}: {
  open: boolean;
  files: SecretFileEntry[];
  busy: "moving" | "committing" | null;
  onIgnore: (finding: SecretFinding) => void;
  onMoveAndCommit: () => void;
  onCommitAnyway: () => void;
  onCancel: () => void;
}) => {
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(new Set());
  const visibleFiles = useMemo(
    () =>
      files
        .map((entry) => ({
          ...entry,
          findings: entry.findings.filter(
            (finding) => !ignoredIds.has(finding.fingerprint),
          ),
        }))
        .filter((entry) => entry.findings.length > 0),
    [files, ignoredIds],
  );
  const total = visibleFiles.reduce(
    (sum, entry) => sum + entry.findings.length,
    0,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent className="max-w-[540px] bg-panel border border-border text-text">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-text">
            <AlertTriangle size={16} className="text-amber-400 flex-shrink-0" />
            Possible secrets in staged files
          </DialogTitle>
          <DialogDescription className="text-comment text-xs leading-relaxed">
            {total > 0
              ? `${total} literal secret${total === 1 ? "" : "s"} found. Moving ${total === 1 ? "it" : "them"} puts the value in git-ignored .voiden/env-private.yaml and replaces it with {{VARIABLE}}.`
              : "All findings were ignored. You can commit the staged files now."}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[260px] overflow-y-auto rounded border border-border bg-editor">
          {visibleFiles.length === 0 ? (
            <div className="px-3 py-4 text-xs text-comment text-center">
              No remaining findings
            </div>
          ) : (
            visibleFiles.map((entry) => (
              <div
                key={entry.path}
                className="border-b border-border last:border-b-0"
              >
                <div
                  className="px-3 py-1.5 bg-active/30 text-[11px] font-medium text-text truncate"
                  title={entry.path}
                >
                  {entry.path}
                </div>
                {entry.findings.map((finding) => (
                  <div
                    key={`${finding.fingerprint}-${finding.start}`}
                    className="flex items-start gap-2 px-3 py-2"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="text-amber-400 font-medium">
                          {finding.label}
                        </span>
                        <span className="text-comment font-mono">
                          {entry.path}:{finding.line}:{finding.column}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 text-[11px] font-mono text-comment truncate"
                        title={finding.preview}
                      >
                        {finding.preview}
                      </div>
                      <div className="mt-0.5 text-[10px] text-comment/80">
                        → will use {"{{" + finding.suggestedName + "}}"}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        setIgnoredIds((prev) =>
                          new Set(prev).add(finding.fingerprint),
                        );
                        onIgnore(finding);
                      }}
                      disabled={!!busy}
                      className="text-[10px] px-2 py-1 rounded border border-border text-comment hover:text-text hover:bg-active/40 disabled:opacity-50"
                    >
                      Ignore
                    </button>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <button
            onClick={onCancel}
            disabled={!!busy}
            className="px-3 py-1.5 text-xs rounded border border-border text-comment hover:text-text transition disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={onCommitAnyway}
            disabled={!!busy}
            className="px-3 py-1.5 text-xs rounded border border-border text-text hover:bg-active/40 transition disabled:opacity-50"
          >
            {busy === "committing" ? (
              <Loader2 size={12} className="animate-spin inline" />
            ) : (
              "Commit anyway"
            )}
          </button>
          <button
            onClick={onMoveAndCommit}
            disabled={!!busy || total === 0}
            className="px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent/90 transition disabled:opacity-50 flex items-center gap-1.5"
          >
            {busy === "moving" && (
              <Loader2 size={12} className="animate-spin" />
            )}
            Move to private env & commit
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
