import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronDown, GitCompareArrows, Loader2, Play } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/core/components/ui/alert-dialog";
import { Tip } from "@/core/components/ui/Tip";
import { toast } from "@/core/components/ui/sonner";
import { useActiveEnvironment } from "@/core/environment/hooks";
import { useGetFileAtBranch } from "../hooks";
import { useTabGitRepo } from "../repoContext";
import { inspectOldVersion, listRequests, runAndCompareWithCurrent, runVoidAtCommit, type RequestInfo } from "../runAtCommit";

const methodColor = (m?: string) => (m ? `var(--http-${m.toLowerCase()}, var(--editor-fg))` : "var(--syntax-comment)");
const requestName = (r: RequestInfo, i: number) => r.label || (r.url ? r.url : `Request ${i + 1}`);

// Same theme-token classes as the app's other AlertDialogs (see DisableMcpDialog).
const cancelClass = "rounded-md border border-border bg-transparent px-3 py-1.5 text-sm text-text hover:bg-active/50 mt-2 sm:mt-0";
const confirmClass = "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-bg hover:opacity-90";

/**
 * "Run this version" sends the requests of a .void file as it was at `commit`;
 * "Compare with current" also runs the current file and opens Compare on the two (#641).
 */
export const RunOldVersionButton = ({ tabId, commit, filePath }: { tabId: string; commit: string; filePath: string }) => {
  const repo = useTabGitRepo();
  const { data: content } = useGetFileAtBranch(commit, filePath);
  const environment = useActiveEnvironment();
  const queryClient = useQueryClient();
  /** What's running: this version alone, or this version and then the current file */
  const [running, setRunning] = useState<null | "old" | "compare">(null);
  /** What to run once the scripts warning is accepted */
  const [confirmScripts, setConfirmScripts] = useState<null | "old" | "compare">(null);
  const abortRef = useRef<AbortController | null>(null);
  const shortHash = commit.slice(0, 7);

  // The requests in this version, so one can be run (and compared) on its own.
  const parsedDoc = useMemo(() => (content ? inspectOldVersion(content)?.doc ?? null : null), [content]);
  const [requests, setRequests] = useState<RequestInfo[] | null>(null);
  /** sectionId of the chosen request; null = all requests */
  const [only, setOnly] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    setRequests(null);
    if (!parsedDoc) return;
    listRequests(parsedDoc).then((list) => { if (alive) setRequests(list); }).catch(() => alive && setRequests([]));
    return () => { alive = false; };
  }, [parsedDoc]);
  const list = requests ?? [];
  const chosen = only ? list.find((r) => r.sectionId === only) : undefined;
  // A choice from another file or commit doesn't carry over.
  useEffect(() => { if (requests && only && !requests.some((r) => r.sectionId === only)) setOnly(null); }, [requests, only]);
  const chosenIndex = chosen ? list.indexOf(chosen) : -1;
  const chosenName = chosen ? requestName(chosen, chosenIndex) : null;

  const run = async (what: "old" | "compare") => {
    if (!content) return;
    const parsed = inspectOldVersion(content);
    if (!parsed) {
      toast.error("Couldn't read this version", { description: "The file at this commit isn't a valid .void file." });
      return;
    }
    const repoRoot = await window.electron?.git.getRepoRoot(repo);
    if (!repoRoot) {
      toast.error("Couldn't find the repository for this file");
      return;
    }
    if (parsed.hasSessions) {
      toast.info("WebSocket and gRPC requests are skipped", {
        description: "Only HTTP and GraphQL requests can be run from an old version for now.",
        duration: 5000,
      });
    }

    setRunning(what);
    const controller = new AbortController();
    abortRef.current = controller;
    const target = { tabId, content, filePath: `${repoRoot}/${filePath}`, commit, shortHash };
    const opts = { environment, signal: controller.signal, queryClient };
    try {
      if (what === "old") {
        const sent = await runVoidAtCommit(target, parsed.doc, { ...opts, onlySection: chosen?.sectionIndex });
        if (sent.length === 0 && !controller.signal.aborted) {
          toast.info("Nothing to run", { description: `This file had no requests at ${shortHash}.`, duration: 4000 });
        }
      } else {
        const result = await runAndCompareWithCurrent(target, parsed.doc, opts, chosen);
        if (controller.signal.aborted) return;
        if (result.notInCurrent) {
          toast.info(`"${chosenName}" isn't in the current file`, {
            description: `It was run from ${shortHash}; there's no request with the same id or name to compare it with.`,
            duration: 6000,
          });
          return;
        }
        if (result.oldSent === 0) {
          toast.info("Nothing to run", { description: `This file had no requests at ${shortHash}.`, duration: 4000 });
        } else if (result.currentProblem) {
          const { kind, path, detail } = result.currentProblem;
          const what = kind === "missing" ? "isn't there" : kind === "unreadable" ? "couldn't be read" : "couldn't be parsed";
          toast.error(`Couldn't run the current file: it ${what}`, {
            description: `${path}${detail ? ` — ${detail}` : ""}. The ${shortHash} version's responses are still in the panel.`,
            duration: 10000,
            closeButton: true,
          });
        } else if (result.currentSent === 0) {
          toast.info("The current file has no requests to compare", { duration: 5000 });
        }
      }
    } catch (error) {
      toast.error("Couldn't run this version", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      abortRef.current = null;
      setRunning(null);
    }
  };

  const start = (what: "old" | "compare") => {
    // Aborting didn't stop a request already in flight, so a run just finishes.
    if (running) return;
    const parsed = content ? inspectOldVersion(content) : null;
    if (parsed?.hasScripts) setConfirmScripts(what);
    else void run(what);
  };

  const runningLabel = (
    <>
      <Loader2 size={11} className="animate-spin" />
      Running…
    </>
  );

  return (
    <>
      {/* Fixed widths throughout: the header wraps, so any width change would make this jump lines. */}
      <div className="ml-auto flex flex-nowrap items-center gap-1 flex-shrink-0">
        {(
          <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
            <Tip
              label={
                requests === null ? "Reading this version's requests…"
                  : list.length <= 1 ? `This version has ${list.length === 0 ? "no requests" : "one request"}`
                  : chosen ? `Run and compare only "${chosenName}"${chosen.url ? ` (${chosen.method ?? ""} ${chosen.url})` : ""}`
                  : `Run and compare all ${list.length} requests`
              }
              side="bottom"
            >
              <Popover.Trigger asChild>
                <button
                  disabled={!!running || list.length <= 1}
                  className="w-44 px-1.5 py-0.5 text-xs rounded flex items-center gap-1 border border-border text-text hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent"
                  aria-label="Choose which request to run"
                >
                  {chosen?.method && <span className="font-mono font-bold text-[10px]" style={{ color: methodColor(chosen.method) }}>{chosen.method}</span>}
                  <span className="flex-1 min-w-0 truncate text-left">
                    {requests === null ? "Requests…" : list.length <= 1 ? (list.length ? "1 request" : "No requests") : chosen ? chosenName : `All requests (${list.length})`}
                  </span>
                  <ChevronDown size={11} className="text-comment flex-shrink-0" />
                </button>
              </Popover.Trigger>
            </Tip>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={4} className="z-50 w-[24rem] max-w-[90vw] max-h-80 overflow-y-auto rounded-md border border-border bg-bg text-text shadow-lg p-1 outline-none">
                <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-comment">Requests at {shortHash}</div>
                {[null, ...list].map((r, i) => {
                  const selected = (r?.sectionId ?? null) === only;
                  return (
                    <button
                      key={r?.sectionId ?? "__all"}
                      type="button"
                      className={"flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-left hover:bg-hover outline-none" + (selected ? " bg-active" : "")}
                      title={r ? [r.label, r.method && r.url ? `${r.method} ${r.url}` : r.url].filter(Boolean).join("\n") : undefined}
                      onClick={() => { setOnly(r?.sectionId ?? null); setPickerOpen(false); }}
                    >
                      <span className="w-3 flex-shrink-0 text-accent">{selected && <Check size={12} />}</span>
                      {r ? (
                        <>
                          <span className="w-12 flex-shrink-0 font-mono font-bold text-[10px]" style={{ color: methodColor(r.method) }}>{r.method ?? ""}</span>
                          <span className="flex flex-col min-w-0">
                            <span className="truncate">{requestName(r, i - 1)}</span>
                            {r.label && r.url && <span className="truncate font-mono text-[10px] text-comment">{r.url}</span>}
                          </span>
                        </>
                      ) : (
                        <span>All requests ({list.length})</span>
                      )}
                    </button>
                  );
                })}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        <Tip label={running === "old" ? "Running…" : chosen ? `Send "${chosenName}" as it was at ${shortHash} to today's API` : "Send this version's requests to today's API, with the current environment"} side="bottom">
          <button
            onClick={() => start("old")}
            disabled={!content || !!running}
            className="w-[7.75rem] justify-center px-2 py-0.5 text-xs rounded flex items-center gap-1 whitespace-nowrap bg-accent text-bg hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {running === "old" ? runningLabel : (<><Play size={11} fill="currentColor" /> Run this version</>)}
          </button>
        </Tip>
        <Tip
          label={running === "compare" ? "Running…" : chosen ? `Run "${chosenName}" at ${shortHash}, then the same request in the current file, and compare` : `Run ${shortHash}, then the current file as saved, and compare their responses`}
          side="bottom"
        >
          <button
            onClick={() => start("compare")}
            disabled={!content || !!running}
            className="w-[9.75rem] justify-center px-2 py-0.5 text-xs rounded flex items-center gap-1 whitespace-nowrap border border-accent/60 text-accent hover:bg-accent/10 disabled:opacity-50 transition-colors"
          >
            {running === "compare" ? runningLabel : (<><GitCompareArrows size={11} /> Compare with current</>)}
          </button>
        </Tip>
      </div>

      <AlertDialog open={!!confirmScripts} onOpenChange={(open: boolean) => { if (!open) setConfirmScripts(null); }}>
        <AlertDialogContent className="max-w-sm bg-panel border border-border rounded-lg shadow-lg text-text">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-base text-text">
              <AlertTriangle size={16} className="text-amber-400" />
              Run scripts from {shortHash}?
            </AlertDialogTitle>
          </AlertDialogHeader>
          <div className="text-sm text-comment mb-1">
            This version has pre- or post-request scripts. They run as they were at this commit,
            which may be code nobody has looked at in a while.
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel className={cancelClass} onClick={() => setConfirmScripts(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction className={confirmClass} onClick={() => { const what = confirmScripts ?? "old"; setConfirmScripts(null); void run(what); }}>
              Run with scripts
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
