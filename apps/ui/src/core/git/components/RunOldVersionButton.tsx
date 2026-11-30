import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, GitCompareArrows, Loader2, Play, Square } from "lucide-react";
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
import { inspectOldVersion, runAndCompareWithCurrent, runVoidAtCommit } from "../runAtCommit";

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
        const sent = await runVoidAtCommit(target, parsed.doc, opts);
        if (sent.length === 0 && !controller.signal.aborted) {
          toast.info("Nothing to run", { description: `This file had no requests at ${shortHash}.`, duration: 4000 });
        }
      } else {
        const result = await runAndCompareWithCurrent(target, parsed.doc, opts);
        if (controller.signal.aborted) return;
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
    if (running) {
      abortRef.current?.abort();
      return;
    }
    const parsed = content ? inspectOldVersion(content) : null;
    if (parsed?.hasScripts) setConfirmScripts(what);
    else void run(what);
  };

  const stopLabel = (
    <>
      <Loader2 size={11} className="animate-spin" />
      <Square size={9} className="-ml-0.5" fill="currentColor" />
      Stop
    </>
  );

  return (
    <>
      <div className="flex items-center gap-1 flex-shrink-0">
        <Tip label={running === "old" ? "Stop" : "Send this version's requests to today's API, with the current environment"} side="bottom">
          <button
            onClick={() => start("old")}
            disabled={!content || running === "compare"}
            className="px-2 py-0.5 text-xs rounded flex items-center gap-1 bg-accent text-bg hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {running === "old" ? stopLabel : (<><Play size={11} fill="currentColor" /> Run this version</>)}
          </button>
        </Tip>
        <Tip
          label={running === "compare" ? "Stop" : `Run ${shortHash}, then the current file as saved, and compare their responses`}
          side="bottom"
        >
          <button
            onClick={() => start("compare")}
            disabled={!content || running === "old"}
            className="px-2 py-0.5 text-xs rounded flex items-center gap-1 border border-accent/60 text-accent hover:bg-accent/10 disabled:opacity-50 transition-colors"
          >
            {running === "compare" ? stopLabel : (<><GitCompareArrows size={11} /> Compare with current</>)}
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
