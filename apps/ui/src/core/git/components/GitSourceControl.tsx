import { useGitRepos, useGetGitStatus, useStageFiles, useUnstageFiles, useCommit, useDiscardFiles, useGetGitBranches, useInitializeGit, usePushToRemote, usePullFromRemote, useCloneRepo, useFetchRemote, useGetGitRemote, useSetGitRemote, useStash, useStashList, useStashPop, useUncommit, useGetGitLog } from "@/core/git/hooks";
import { useSetActiveProject, useOpenProject } from "@/core/projects/hooks/useProjects";
import { Loader2, FilePlus, FileEdit, FileX, GitBranch, Check, Plus, Minus, RotateCcw, GitCommit, ArrowUp, ArrowDown, RefreshCw, ChevronRight, GitFork, Eye, EyeOff, MoreVertical, CloudDownload, Archive, ArrowDownToLine, X, FolderOpen, Key, Lock, Link2 } from "lucide-react";
import { cn } from "@/core/lib/utils";
import { useRef, useState } from "react";
import { toast } from "@/core/components/ui/sonner";
import { useElectronEvent } from "@/core/providers";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/core/components/ui/dialog";
import { useAddPanelTab } from "@/core/layout/hooks";
import { GitGraph } from "./GitGraph";
import { GitRepoPicker } from "./GitRepoPicker";
import { GitFileStatusBadge } from "./GitFileStatusBadge";
import { CommitHistoryResizer } from "./CommitHistoryResizer";
import { CommitHistoryActions } from "./CommitHistoryActions";
import { Collapse, SectionChevron } from "./Collapse";
import { useCommitHistoryHeight } from "@/core/stores/commitHistoryHeight";
import { ConflictResolver } from "./ConflictResolver";
import { Tip } from "@/core/components/ui/Tip";
import { getGitErrorMessage, getGitErrorSummary } from "@/core/git/utils/gitErrorMessage";
import { SecretCommitWarning, type SecretFileEntry } from "./SecretCommitWarning";
import {
  detectHardcodedSecrets,
  loadIgnoredSecrets,
  replaceSecretWithVariable,
  saveIgnoredSecrets,
  uniqueEnvName,
  type SecretFinding,
} from "@/core/git/utils/hardcodedSecrets";
import { addEnvVariables } from "@/core/onboarding/envTree";

/** Rows rendered per list before "Show more". */
const ROW_PAGE = 200;

const ShowMoreRows = ({ shown, total, onShowMore }: { shown: number; total: number; onShowMore: () => void }) => {
  if (total <= shown) return null;
  const next = Math.min(ROW_PAGE, total - shown);
  return (
    <button
      onClick={onShowMore}
      className="ml-2 w-[calc(100%-0.5rem)] px-3 py-1.5 text-left text-xs text-accent hover:bg-active/50"
    >
      Show {next} more ({total - shown} not shown)
    </button>
  );
};

/** The picker sits outside the panel body so it stays put while a newly chosen repo loads. */
export const GitSourceControl = () => (
  <div className="flex flex-col h-full">
    <GitRepoPicker />
    <div className="flex-1 min-h-0 overflow-y-auto">
      <GitSourceControlBody />
    </div>
  </div>
);

const GitSourceControlBody = () => {

  const { data: repos } = useGitRepos();
  const { data: status, isLoading, refetch: refetchStatus } = useGetGitStatus();
  const { data: branches, refetch: refetchBranches } = useGetGitBranches();
  const { mutate: stageFiles } = useStageFiles();
  const { mutate: initializeGit } = useInitializeGit();
  const { mutate: cloneRepo, isPending: isCloning } = useCloneRepo();
  const { mutate: setActiveProject } = useSetActiveProject();
  const { mutate: openProject } = useOpenProject();
  const { mutate: unstageFiles } = useUnstageFiles();
  const { mutateAsync: commitAsync, isPending: isCommitting } = useCommit();
  const { mutate: discardFiles } = useDiscardFiles();
  const { mutate: addPanelTab } = useAddPanelTab();
  const { mutateAsync: pushToRemoteAsync, isPending: isPushing } = usePushToRemote();
  const { mutate: pullFromRemote, isPending: isPulling } = usePullFromRemote();
  const { triggerFetch } = useFetchRemote();
  const { data: remoteUrl, refetch: refetchRemote } = useGetGitRemote();
  const { mutateAsync: setRemoteAsync, isPending: isLinkingRemote } = useSetGitRemote();
  const [linkRemoteOpen, setLinkRemoteOpen] = useState(false);
  const [remoteInput, setRemoteInput] = useState("");
  const { mutate: stash, isPending: isStashing } = useStash();
  const { mutate: stashPop, isPending: isPopping } = useStashPop();
  const { data: stashList } = useStashList();
  const { mutateAsync: uncommitAsync, isPending: isUncommitting } = useUncommit();
  const { data: gitLog } = useGetGitLog(1);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFetchingAll, setIsFetchingAll] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stashOpen, setStashOpen] = useState(false);
  const [stashMessage, setStashMessage] = useState("");
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneToken, setCloneToken] = useState("");
  const [cloneSshKeyPath, setCloneSshKeyPath] = useState("");
  const [cloneSshPassphrase, setCloneSshPassphrase] = useState("");
  const [authMode, setAuthMode] = useState<"auto" | "token" | "ssh">("auto");
  const [clonedProjectPath, setClonedProjectPath] = useState<string | null>(null);
  const [cloneProgress, setCloneProgress] = useState<{ stage: string; progress: number } | null>(null);

  useElectronEvent<{ stage: string; progress: number }>("git:clone:progress", (data) => {
    setCloneProgress(data);
  });
  const [showToken, setShowToken] = useState(false);
  const [showSshPassphrase, setShowSshPassphrase] = useState(false);
  const [showSshAdvanced, setShowSshAdvanced] = useState(false);
  const [showCloneForm, setShowCloneForm] = useState(false);

  // Auto-detect auth mode from URL: git@ / ssh:// → ssh, https:// → keep current (don't override user's choice)
  const handleCloneUrlChange = (value: string) => {
    setCloneUrl(value);
    if (/^(git@|ssh:\/\/)/.test(value.trim()) && authMode !== "ssh") {
      setAuthMode("ssh");
    } else if (/^https?:\/\//.test(value.trim()) && authMode === "ssh") {
      setAuthMode("auto");
    }
  };
  const [commitMessage, setCommitMessage] = useState("");
  const [secretFiles, setSecretFiles] = useState<SecretFileEntry[]>([]);
  const [secretBusy, setSecretBusy] = useState<"moving" | "committing" | null>(null);
  const [stagedOpen, setStagedOpen] = useState(true);
  const [changesOpen, setChangesOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  // Bumped by "Go to current commit"; the graph selects HEAD each time it changes.
  const [revealHead, setRevealHead] = useState(0);
  const historyHeight = useCommitHistoryHeight((s) => s.height);
  // Huge change lists (e.g. an untracked node_modules) would freeze the panel if every row rendered.
  const [stagedLimit, setStagedLimit] = useState(ROW_PAGE);
  const [changesLimit, setChangesLimit] = useState(ROW_PAGE);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([triggerFetch(), refetchStatus(), refetchBranches(), refetchRemote()]);
    } catch (error: any) {
      toast.error("Refresh failed", { description: getGitErrorMessage(error) });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleFetchAll = async () => {
    setIsFetchingAll(true);
    try {
      await triggerFetch();
      await Promise.all([refetchStatus(), refetchBranches()]);
    } catch (error: any) {
      toast.error("Fetch failed", { description: getGitErrorMessage(error) });
    } finally {
      setIsFetchingAll(false);
    }
  };

  const handleFileClick = (file: string, isStaged: boolean) => {
    const currentBranch = branches?.activeBranch || status?.current || "HEAD";

    addPanelTab({
      panelId: "main",
      tab: {
        id: `diff-working-${file}-${Date.now()}`,
        type: "diff",
        title: `${currentBranch} >>> working-directory | ${file.split('/').pop() || file}`,
        source: file,
        meta: {
          baseBranch: currentBranch,
          compareBranch: "working-directory",
          filePath: file,
          isWorkingDirectory: true,
          repoPath: repos?.selected ?? null,
        },
      } as any,
    });
  };

  const handleStage = (file: string) => {
    stageFiles([file], {
      onError: (error: any) => {
        toast.error("Failed to stage file", {
          description: getGitErrorMessage(error),
        });
      },
    });
  };

  const handleUnstage = (file: string) => {
    unstageFiles([file], {
      onError: (error: any) => {
        toast.error("Failed to unstage file", {
          description: getGitErrorMessage(error),
        });
      },
    });
  };

  const handleDiscard = (file: string) => {
    const isUntracked = status?.untracked.includes(file);
    discardFiles([file], {
      onSuccess: (result: any) => {
        if (result?.canceled) return;
        toast.success(isUntracked ? "File deleted" : "Changes discarded", {
          description: isUntracked ? `Deleted ${file}` : `Discarded changes in ${file}`,
        });
      },
      onError: (error: any) => {
        toast.error("Failed to discard changes", {
          description: getGitErrorMessage(error),
        });
      },
    });
  };

  const handleStageAll = () => {
    if (!status) return;
    const unstaged = unstagedChanges;
    stageFiles(unstaged, {
      onError: (error: any) => toast.error("Failed to stage changes", { description: getGitErrorMessage(error) }),
    });
  };

  const handleDiscardAll = () => {
    if (!status) return;
    const allUnstaged = unstagedChanges;
    if (allUnstaged.length === 0) return;
    discardFiles(allUnstaged, {
      onSuccess: (result: any) => {
        if (result?.canceled) return;
        toast.success("All changes discarded");
      },
      onError: (error: any) => toast.error("Failed to discard changes", { description: getGitErrorMessage(error) }),
    });
  };

  const handleUnstageAll = () => {
    if (!status) return;
    unstageFiles(status.staged, {
      onError: (error: any) => toast.error("Failed to unstage changes", { description: getGitErrorMessage(error) }),
    });
  };

  // A repo made with Initialize has no remote, so there's nowhere to push. Link one (as
  // origin) and publish the branch to it, without going to the terminal.
  const handleLinkRemote = async () => {
    const url = remoteInput.trim();
    if (!/^(https?:\/\/|ssh:\/\/|git@)\S+$/.test(url)) {
      toast.error("That doesn't look like a repository URL", {
        description: "Use the HTTPS or SSH URL of the repo, like https://github.com/you/repo.git",
      });
      return;
    }
    try {
      await setRemoteAsync(url);
      await refetchRemote();
    } catch (error: any) {
      toast.error("Couldn't link the repository", { description: getGitErrorMessage(error) });
      return;
    }
    setRemoteInput("");
    setLinkRemoteOpen(false);
    await handlePush();
  };

  const handlePush = async () => {
    try {
      await pushToRemoteAsync();
      toast.success(status?.published ? "Pushed to remote" : "Branch published", {
        description: `Branch ${status?.current} pushed successfully`,
      });
      refetchStatus();
    } catch (error: any) {
      toast.error("Push failed", {
        description: getGitErrorMessage(error),
      });
    }
  };

  const handlePull = () => {
    pullFromRemote(undefined, {
      onSuccess: () => {
        toast.success("Pulled from remote");
      },
      onError: (error: any) => {
        toast.error("Pull failed", {
          description: getGitErrorMessage(error),
        });
      },
    });
  };

  const handleUncommit = async () => {
    try {
      await uncommitAsync();
      toast.success("Last commit undone", {
        description: "Changes moved back to staged area",
      });
    } catch (error: any) {
      toast.error("Failed to undo commit", {
        description: getGitErrorMessage(error),
      });
    }
  };

  const performCommit = async (message: string) => {
    const stagedCount = status?.staged.length ?? 0;
    try {
      await commitAsync(message);
      setCommitMessage("");
      setSecretFiles([]);
      toast.success("Changes committed", {
        description: `Committed ${stagedCount} file(s)`,
      });
    } catch (error: any) {
      toast.error("Failed to commit", {
        description: getGitErrorMessage(error),
      });
    }
  };

  const scanStagedSecrets = async (): Promise<SecretFileEntry[]> => {
    const stagedVoidFiles = (status?.staged ?? []).filter((file) => file.endsWith(".void"));
    if (stagedVoidFiles.length === 0) return [];
    const blobs = (await window.electron?.git.getStagedFiles(stagedVoidFiles, repos?.selected ?? null)) ?? [];
    const ignored = loadIgnoredSecrets();
    return blobs
      .map((blob) => ({
        path: blob.path,
        content: blob.content,
        findings: detectHardcodedSecrets(blob.content, blob.path).filter((finding) => !ignored.has(finding.fingerprint)),
      }))
      .filter((entry) => entry.findings.length > 0);
  };

  const handleCommit = async () => {
    if (!commitMessage.trim()) {
      toast.error("Commit message required", {
        description: "Please enter a commit message",
      });
      return;
    }

    if (!status?.staged.length) {
      toast.error("No staged changes", {
        description: "Stage files before committing",
      });
      return;
    }

    try {
      const findings = await scanStagedSecrets();
      if (findings.length > 0) {
        setSecretFiles(findings);
        return;
      }
    } catch {
      // Secret scanning must never block a commit when the repo read fails.
    }
    await performCommit(commitMessage);
  };

  const handleIgnoreSecret = (finding: SecretFinding) => {
    const ignored = loadIgnoredSecrets();
    ignored.add(finding.fingerprint);
    saveIgnoredSecrets(ignored);
  };

  const handleSecretCommitAnyway = async () => {
    setSecretBusy("committing");
    try {
      await performCommit(commitMessage);
    } finally {
      setSecretBusy(null);
    }
  };

  const handleMoveSecretsAndCommit = async () => {
    setSecretBusy("moving");
    try {
      const ignored = loadIgnoredSecrets();
      const activeByFile = secretFiles
        .map((entry) => ({
          ...entry,
          findings: entry.findings.filter((finding) => !ignored.has(finding.fingerprint)),
        }))
        .filter((entry) => entry.findings.length > 0);
      const nameByValue = new Map<string, string>();
      const privateVars: Record<string, string> = {};

      if (activeByFile.length === 0) {
        setSecretFiles([]);
        await performCommit(commitMessage);
        return;
      }

      await addEnvVariables((target) => {
        const existing = { ...target.existing };
        for (const entry of activeByFile) {
          for (const finding of entry.findings) {
            if (nameByValue.has(finding.value)) continue;
            const name = uniqueEnvName(existing, finding.suggestedName, finding.value);
            nameByValue.set(finding.value, name);
            privateVars[name] = finding.value;
            existing[name] = finding.value;
          }
        }
        return { publicVars: {}, privateVars };
      });

      for (const entry of activeByFile) {
        let content = entry.content;
        // Replace from the end so earlier offsets stay valid.
        for (const finding of [...entry.findings].sort((a, b) => b.start - a.start)) {
          const name = nameByValue.get(finding.value);
          if (name) content = replaceSecretWithVariable(content, finding, name);
        }
        if (content !== entry.content) {
          await window.electron?.git.updateStagedFile(entry.path, content, repos?.selected ?? null);
        }
      }
      refetchStatus();
      setSecretFiles([]);
      await performCommit(commitMessage);
    } catch (error: unknown) {
      toast.error("Couldn't move secrets", { description: getGitErrorMessage(error) });
    } finally {
      setSecretBusy(null);
    }
  };

  const getFileIcon = (file: string, status?: string) => {
    if (status === 'untracked') return <FilePlus size={14} className="text-green-500" />;
    if (status === 'deleted') return <FileX size={14} className="text-red-500" />;
    return <FileEdit size={14} className="text-blue-500" />;
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8">
        <Loader2 className="animate-spin text-comment" size={20} />
      </div>
    );
  }

  const handleClone = () => {
    const url = cloneUrl.trim();
    if (!url) {
      toast.error("Repository URL required");
      return;
    }

    const isHttps = /^https?:\/\/.+\/.+/.test(url);
    const isSsh = /^(git@[^:]+:.+\/.+|ssh:\/\/.+\/.+)/.test(url);
    const isGitProto = /^git:\/\/.+\/.+/.test(url);
    if (!isHttps && !isSsh && !isGitProto) {
      toast.error("Invalid repository URL", {
        description: "Use a valid HTTPS (https://github.com/user/repo) or SSH (git@github.com:user/repo) URL.",
      });
      return;
    }

    if (authMode === "auto" && isSsh) {
      toast.error("SSH URLs require SSH key authentication", {
        description: "Switch to 'SSH Key' mode or use an https:// URL with Auto.",
      });
      return;
    }

    if (authMode === "token" && !isHttps) {
      toast.error("Token authentication requires an HTTPS URL", {
        description: "Change the URL to https:// or switch to SSH key authentication.",
      });
      return;
    }

    if (authMode === "ssh" && !isSsh) {
      toast.error("SSH key authentication requires an SSH URL", {
        description: "Change the URL to git@host:user/repo format or switch to token authentication.",
      });
      return;
    }

    const sshKeyFile = authMode === "ssh" ? cloneSshKeyPath.trim() || undefined : undefined;

    setCloneProgress(null);
    cloneRepo(
      {
        repoUrl: url,
        token: authMode === "token" ? cloneToken.trim() || undefined : undefined,
        useSshAgent: authMode === "ssh" && !sshKeyFile ? true : undefined,
        sshKeyPath: sshKeyFile,
        sshPassphrase: sshKeyFile ? cloneSshPassphrase.trim() || undefined : undefined,
      },
      {
        onSuccess: (result) => {
          setCloneProgress(null);
          setCloneUrl("");
          setCloneToken("");
          setCloneSshKeyPath("");
          setCloneSshPassphrase("");
          setAuthMode("auto");
          setShowSshAdvanced(false);
          setShowCloneForm(false);

          if (result?.emptyRepo) {
            toast.warning("Repository is empty", {
              description: "The repo was cloned successfully but has no commits yet.",
            });
          } else if (result?.lfsWarning) {
            toast.warning("Cloned without LFS files", {
              description: "git-lfs is not installed. Run `git lfs install` then `git lfs pull` inside the repo.",
            });
          }

          if (result?.isNewProject) {
            openProject(result.clonedPath);
          } else if (result?.clonedPath) {
            setClonedProjectPath(result.clonedPath);
          }
        },
        onError: (error: any) => {
          setCloneProgress(null);
          toast.error("Clone failed", { description: getGitErrorSummary(error), duration: 8000 });
        },
      }
    );
  };

  if (!status) {
    return (
      <div className="p-4 flex flex-col gap-4">
        <Dialog open={!!clonedProjectPath} onOpenChange={(open) => { if (!open) setClonedProjectPath(null); }}>
          {!!clonedProjectPath && <div className="fixed inset-0 bg-black/50 z-40" />}
          <DialogContent className="max-w-[420px] bg-panel border border-border">
            <DialogHeader>
              <DialogTitle className="text-text">Repository cloned</DialogTitle>
              <DialogDescription className="text-comment">
                <span className="font-medium text-text">{clonedProjectPath?.split("/").pop()}</span> was cloned into the current folder. Would you like to open it as the active project?
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <button
                onClick={() => setClonedProjectPath(null)}
                className="px-3 py-1.5 text-xs rounded border border-border text-comment hover:text-text transition"
              >
                Stay here
              </button>
              <button
                onClick={() => {
                  if (clonedProjectPath) setActiveProject(clonedProjectPath);
                  setClonedProjectPath(null);
                }}
                className="px-3 py-1.5 text-xs rounded bg-accent hover:bg-accent/90 text-white transition"
              >
                Open Project
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* Header */}
        {
          !showCloneForm && (
            <div className="flex flex-col items-center gap-1 py-2">
              <GitFork size={28} className="text-comment mb-1" />
              <p className="text-xs font-medium text-text">No repository found</p>
              <p className="text-[11px] text-comment text-center leading-relaxed">
                Initialize a new repo or clone an existing one to get started.
              </p>
            </div>
          )
        }

        {!showCloneForm && (
          <>
            <button
              className="w-full bg-button-primary hover:bg-button-primary-hover rounded transition text-text text-xs px-3 py-2"
              onClick={() => initializeGit()}
            >
              Initialize Repository
            </button>

            <div className="flex items-center gap-2">
              <div className="flex-1 h-px bg-border" />
              <span className="text-[10px] text-comment">or</span>
              <div className="flex-1 h-px bg-border" />
            </div>

            <button
              className="w-full flex items-center justify-center gap-2 border border-border hover:bg-active/40 rounded transition text-text text-xs px-3 py-2"
              onClick={() => setShowCloneForm(true)}
            >
              <GitFork size={13} />
              Clone Repository
            </button>
          </>
        )}

        {showCloneForm && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-comment font-medium">Clone a repository</p>

            {/* Repository URL */}
            <input
              type="text"
              value={cloneUrl}
              onChange={(e) => handleCloneUrlChange(e.target.value)}
              onMouseDown={(e) => e.stopPropagation()}
              placeholder="https://github.com/user/repo.git"
              disabled={isCloning}
              className="w-full bg-editor border border-border rounded px-3 py-2 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 disabled:cursor-not-allowed"
            />

            {/* Auth mode selector */}
            <div className="flex gap-0.5 bg-editor border border-border rounded p-0.5">
              {(["auto", "token", "ssh"] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setAuthMode(mode)}
                  disabled={isCloning}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-1 text-[11px] py-1 rounded transition disabled:opacity-50",
                    authMode === mode ? "bg-accent text-white" : "text-comment hover:text-text",
                  )}
                >
                  {mode === "ssh" && <Key size={10} />}
                  {mode === "auto" ? "Auto" : mode === "token" ? "Access Token" : "SSH Key"}
                </button>
              ))}
            </div>

            {/* Token input */}
            {authMode === "token" && (
              <div className="relative">
                <input
                  type={showToken ? "text" : "password"}
                  value={cloneToken}
                  onChange={(e) => setCloneToken(e.target.value)}
                  onMouseDown={(e) => e.stopPropagation()}
                  placeholder="Personal access token"
                  disabled={isCloning}
                  className="w-full bg-editor border border-border rounded px-3 py-2 pr-9 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 disabled:cursor-not-allowed"
                />
                <button
                  onClick={() => setShowToken((v) => !v)}
                  disabled={isCloning}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-comment hover:text-text disabled:opacity-50"
                >
                  {showToken ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
            )}

            {/* SSH agent mode */}
            {authMode === "ssh" && (
              <div className="flex flex-col gap-2">
                <div className="flex items-start gap-2 px-3 py-2 bg-editor border border-border rounded text-[11px] text-comment leading-relaxed">
                  <Key size={12} className="mt-0.5 flex-shrink-0 text-accent" />
                  <span>
                    Uses your SSH agent. Make sure your key is loaded:{" "}
                    <code className="text-text font-mono">ssh-add ~/.ssh/id_rsa</code>
                  </span>
                </div>

                {/* Advanced: specific key file */}
                <button
                  onClick={() => setShowSshAdvanced((v) => !v)}
                  disabled={isCloning}
                  className="flex items-center gap-1 text-[11px] text-comment hover:text-text disabled:opacity-50 transition w-fit"
                >
                  <ChevronRight size={11} className={cn("transition-transform", showSshAdvanced && "rotate-90")} />
                  Use a specific key file
                </button>

                {showSshAdvanced && (
                  <>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={cloneSshKeyPath}
                        onChange={(e) => setCloneSshKeyPath(e.target.value)}
                        onMouseDown={(e) => e.stopPropagation()}
                        placeholder="~/.ssh/id_rsa"
                        disabled={isCloning}
                        className="flex-1 bg-editor border border-border rounded px-3 py-2 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 disabled:cursor-not-allowed"
                      />
                      <button
                        onClick={async () => {
                          const result = await window.electron?.dialog.openFile({
                            title: "Select SSH Private Key",
                            properties: ["openFile"],
                            filters: [{ name: "All Files", extensions: ["*"] }],
                          });
                          if (result && !result.canceled && result.filePaths[0]) {
                            setCloneSshKeyPath(result.filePaths[0]);
                          }
                        }}
                        disabled={isCloning}
                        title="Browse for SSH key"
                        className="flex-shrink-0 flex items-center justify-center px-2.5 bg-editor border border-border rounded text-comment hover:text-text hover:bg-active/40 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <FolderOpen size={13} />
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        type={showSshPassphrase ? "text" : "password"}
                        value={cloneSshPassphrase}
                        onChange={(e) => setCloneSshPassphrase(e.target.value)}
                        onMouseDown={(e) => e.stopPropagation()}
                        placeholder="Key passphrase (optional)"
                        disabled={isCloning}
                        className="w-full bg-editor border border-border rounded px-3 py-2 pr-9 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 disabled:cursor-not-allowed"
                      />
                      <button
                        onClick={() => setShowSshPassphrase((v) => !v)}
                        disabled={isCloning}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-comment hover:text-text disabled:opacity-50"
                      >
                        {showSshPassphrase ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              onClick={handleClone}
              disabled={isCloning || !cloneUrl.trim()}
              className="w-full bg-accent hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed rounded transition text-white text-xs px-3 py-2"
            >
              {isCloning ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 size={13} className="animate-spin" />
                  Cloning…
                </span>
              ) : "Clone"}
            </button>
            {isCloning && (
              <div className="flex flex-col gap-1">
                <div className="h-1 w-full bg-border rounded-full overflow-hidden">
                  {cloneProgress ? (
                    <div
                      className="h-full bg-accent rounded-full transition-all duration-300"
                      style={{ width: `${cloneProgress.progress}%` }}
                    />
                  ) : (
                    <div
                      className="h-full w-1/3 bg-accent rounded-full"
                      style={{ animation: "fileTreeProgress 1.2s ease-in-out infinite" }}
                    />
                  )}
                </div>
                <p className="text-[10px] text-comment text-center">
                  {cloneProgress
                    ? `${cloneProgress.stage} — ${cloneProgress.progress}%`
                    : "Connecting…"}
                </p>
              </div>
            )}
            <button
              onClick={() => {
                setShowCloneForm(false);
                setCloneUrl("");
                setCloneToken("");
                setCloneSshKeyPath("");
                setCloneSshPassphrase("");
                setAuthMode("auto");
                setShowSshAdvanced(false);
              }}
              disabled={isCloning}
              className="w-full flex items-center justify-center gap-1.5 text-comment hover:text-text disabled:opacity-50 disabled:cursor-not-allowed text-xs py-1.5 transition"
            >
              <X size={12} />
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  // Index and working-tree changes are independent, including partially staged files.
  const conflictedFiles = status.conflicted ?? [];
  const conflictedSet = new Set(conflictedFiles);
  // One lookup table per render; a per-row .find over status.files is quadratic.
  const entryByPath = new Map(status.files.map((entry) => [entry.path, entry]));
  const unstagedChanges = status.files
    .filter((file) => file.workingTree.trim() !== '' && !conflictedSet.has(file.path))
    .map((file) => file.path);
  const stagedChanges = status.staged.filter((f) => !conflictedSet.has(f));

  const hasConflicts = conflictedFiles.length > 0;
  const hasStagedChanges = stagedChanges.length > 0;
  const hasUnstagedChanges = unstagedChanges.length > 0;
  const hasWorkingTreeChanges = hasConflicts || hasStagedChanges || hasUnstagedChanges;
  const hasPushTarget = status.published || !!status.tracking || !!remoteUrl;
  const canPushNow = hasPushTarget && !hasWorkingTreeChanges && status.outgoing;
  const totalChanges = conflictedFiles.length + stagedChanges.length + unstagedChanges.length;

  return (
    <div className="flex flex-col h-full">
      <Dialog open={!!clonedProjectPath} onOpenChange={(open) => { if (!open) setClonedProjectPath(null); }}>
        {!!clonedProjectPath && <div className="fixed inset-0 bg-black/50 z-40" />}
        <DialogContent className="max-w-[420px] bg-[#1f2430] border border-border">
          <DialogHeader>
            <DialogTitle>Repository cloned</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-text">{clonedProjectPath?.split("/").pop()}</span> was cloned into the current folder. Would you like to open it as the active project?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              onClick={() => setClonedProjectPath(null)}
              className="px-3 py-1.5 text-xs rounded border border-border text-comment hover:text-text transition"
            >
              Stay here
            </button>
            <button
              onClick={() => {
                if (clonedProjectPath) setActiveProject(clonedProjectPath);
                setClonedProjectPath(null);
              }}
              className="px-3 py-1.5 text-xs rounded bg-accent hover:bg-accent/90 text-white transition"
            >
              Open Project
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Pre-commit hardcoded secret warning */}
      <SecretCommitWarning
        open={secretFiles.length > 0}
        files={secretFiles}
        busy={secretBusy}
        onIgnore={handleIgnoreSecret}
        onMoveAndCommit={handleMoveSecretsAndCommit}
        onCommitAnyway={handleSecretCommitAnyway}
        onCancel={() => { if (!secretBusy) setSecretFiles([]); }}
      />

      {/* Branch header */}
      <div className="px-3 py-2 border-b border-border flex-shrink-0 relative">
        <div className="flex items-center gap-2">
          <Tip label={remoteUrl || "No remote configured"} side="bottom">
            <GitBranch size={14} className="text-accent flex-shrink-0" />
          </Tip>
          <span className="text-xs font-medium text-text flex-1 truncate">{status.current}</span>

          {/* Pull — remote has commits we don't have */}
          {status.behind > 0 && (
            <Tip label={`Pull ${status.behind} commit${status.behind !== 1 ? "s" : ""} from remote`} side="bottom">
              <button
                onClick={handlePull}
                disabled={isPulling}
                className="flex items-center gap-1 text-xs bg-blue-500/15 hover:bg-blue-500/25 text-blue-400 disabled:opacity-50 disabled:cursor-not-allowed transition-colors rounded px-2 py-0.5 flex-shrink-0"
              >
                {isPulling ? <RefreshCw size={11} className="animate-spin" /> : <ArrowDown size={11} />}
                {isPulling ? "Pulling…" : `Pull ${status.behind}`}
              </button>
            </Tip>
          )}

          {/* Up to date */}
          {(status.published || !!status.tracking) && !status.outgoing && status.ahead === 0 && status.behind === 0 && (
            <span className="text-[10px] text-comment flex-shrink-0">Up to date</span>
          )}

          {/* Vertical dots menu */}
          <button
            onClick={() => setMenuOpen((o) => !o)}
            disabled={isRefreshing || isFetchingAll || isPulling}
            className="text-comment hover:text-text flex-shrink-0 p-0.5 rounded hover:bg-active/50 disabled:opacity-60"
          >
            {isRefreshing || isFetchingAll || isPulling
              ? <Loader2 size={14} className="animate-spin" />
              : <MoreVertical size={14} />}
          </button>
        </div>

        {/* Dropdown menu */}
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-2 top-8 z-50 bg-editor border border-border rounded-md shadow-lg py-1 min-w-[170px]">
              {/* Section 1: Refresh + Pull */}
              <button
                onClick={() => { setMenuOpen(false); handleRefresh(); }}
                disabled={isRefreshing}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs text-text hover:bg-accent/20 disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn("text-comment", isRefreshing && "animate-spin")} />
                Refresh
              </button>
              <button
                onClick={() => { setMenuOpen(false); handlePull(); }}
                disabled={isPulling}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs text-text hover:bg-accent/20 disabled:opacity-50"
              >
                <ArrowDown size={12} className="text-comment" />
                {isPulling ? "Pulling…" : "Pull"}
              </button>

              {/* Section 2: Stash */}
              <div className="border-t border-border my-1" />
              <button
                onClick={() => { setMenuOpen(false); setStashOpen(true); }}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs text-text hover:bg-accent/20"
              >
                <Archive size={12} className="text-comment" />
                Stash…
              </button>

              {/* Section 3: Undo Last Commit */}
              <div className="border-t border-border my-1" />
              <button
                onClick={() => { setMenuOpen(false); handleUncommit(); }}
                disabled={isUncommitting || !gitLog?.all.length}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs text-text hover:bg-accent/20 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RotateCcw size={12} className="text-comment" />
                Undo Last Commit
              </button>

              {/* Section 4: Fetch All */}
              <div className="border-t border-border my-1" />
              <button
                onClick={() => { setMenuOpen(false); handleFetchAll(); }}
                disabled={isFetchingAll}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-xs text-text hover:bg-accent/20 disabled:opacity-50"
              >
                <CloudDownload size={12} className={cn("text-comment", isFetchingAll && "animate-pulse")} />
                Fetch All
              </button>
            </div>
          </>
        )}

        {/* Stash modal */}
        {stashOpen && (
          <>
            <div className="fixed inset-0 z-40 bg-black/40" onClick={() => setStashOpen(false)} />
            <div className="fixed left-1/2 top-1/3 z-50 -translate-x-1/2 -translate-y-1/2 bg-editor border border-border rounded-lg shadow-xl w-[360px]">
              {/* Header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <div className="flex items-center gap-2">
                  <Archive size={13} className="text-accent" />
                  <span className="text-sm font-medium text-text">Stash Changes</span>
                </div>
                <button onClick={() => setStashOpen(false)} className="text-comment hover:text-text">
                  <X size={14} />
                </button>
              </div>

              {/* Stash input */}
              <div className="p-4 flex flex-col gap-2 border-b border-border">
                <input
                  type="text"
                  value={stashMessage}
                  onChange={(e) => setStashMessage(e.target.value)}
                  onMouseDown={(e) => e.stopPropagation()}
                  placeholder="Stash name (optional)"
                  className="w-full bg-bg border border-border rounded px-3 py-1.5 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      stash(stashMessage.trim() || undefined, {
                        onSuccess: () => { setStashMessage(""); toast.success("Changes stashed"); },
                        onError: (err: any) => toast.error("Stash failed", { description: getGitErrorMessage(err) }),
                      });
                    }
                  }}
                />
                <button
                  onClick={() => stash(stashMessage.trim() || undefined, {
                    onSuccess: () => { setStashMessage(""); toast.success("Changes stashed"); },
                    onError: (err: any) => toast.error("Stash failed", { description: getGitErrorMessage(err) }),
                  })}
                  disabled={isStashing}
                  className="w-full bg-accent hover:bg-accent/90 disabled:opacity-50 text-white text-xs rounded px-3 py-1.5 transition-colors"
                >
                  {isStashing ? <Loader2 size={12} className="animate-spin mx-auto" /> : "Stash"}
                </button>
              </div>

              {/* Stash list */}
              <div className="max-h-52 overflow-y-auto">
                {!stashList?.length ? (
                  <div className="px-4 py-6 text-center text-xs text-comment">No stashes</div>
                ) : (
                  stashList.map((item) => (
                    <div key={item.index} className="flex items-center gap-2 px-4 py-2 border-b border-border/50 hover:bg-active/30">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-text truncate">{item.message}</p>
                        <p className="text-[10px] text-comment">{item.date}</p>
                      </div>
                      <button
                        onClick={() => stashPop(item.index, {
                          onSuccess: () => toast.success("Stash applied"),
                          onError: (err: any) => toast.error("Pop failed", { description: getGitErrorMessage(err) }),
                        })}
                        disabled={isPopping}
                        className="flex items-center gap-1 text-[10px] bg-active hover:bg-active/70 text-text rounded px-2 py-0.5 flex-shrink-0 disabled:opacity-50 transition-colors"
                      >
                        <ArrowDownToLine size={10} />
                        Pop
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Commit input */}
      <div className="p-3 border-b border-border flex-shrink-0">
        <textarea
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          onMouseDown={(e) => e.stopPropagation()}
          placeholder="Commit message (Ctrl+Enter to commit)"
          className="w-full bg-panel border border-border rounded px-3 py-2 text-sm text-text placeholder:text-comment resize-none focus:outline-none focus:ring-1 focus:ring-accent"
          rows={3}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'Enter' && hasWorkingTreeChanges) handleCommit();
          }}
        />


        {!canPushNow ? (
          <button
            onClick={handleCommit}
            disabled={isCommitting || hasConflicts || !commitMessage.trim() || !hasStagedChanges}
            className={cn(
              "mt-2 w-full flex items-center justify-center gap-2 px-3 py-2 rounded text-sm font-medium transition-colors",
              "disabled:opacity-50 disabled:cursor-not-allowed",
              "bg-accent text-white hover:bg-accent/90"
            )}
          >
            {isCommitting ? <RefreshCw size={13} className="animate-spin" /> : <GitCommit size={13} />}
            {isCommitting ? "Committing…" : hasConflicts ? `Resolve conflicts (${conflictedFiles.length})` : `Commit (${stagedChanges.length})`}
          </button>
        ) : (
          <button
            onClick={handlePush}
            disabled={isPushing}
            className={cn(
              "mt-2 w-full flex items-center justify-center gap-2 px-3 py-2 rounded text-sm font-medium transition-colors",
              "disabled:opacity-50 disabled:cursor-not-allowed",
              "bg-accent text-white hover:bg-accent/90"
            )}
          >
            {isPushing ? <RefreshCw size={13} className="animate-spin" /> : <ArrowUp size={13} />}
            {isPushing
              ? "Pushing…"
              : status.published
                ? `Push ${status.ahead} commit${status.ahead !== 1 ? "s" : ""}`
                : "Publish branch"}
          </button>
        )}

        {/* No remote yet (e.g. right after Initialize): offer to link one, so pushing works. */}
        {!hasPushTarget && !hasConflicts && (
          linkRemoteOpen ? (
            <div className="mt-2 flex flex-col gap-1.5 p-2 rounded border border-border bg-panel">
              <span className="text-[11px] text-comment leading-snug">
                Create an empty repository on GitHub, GitLab or similar, then paste its URL. It's linked as <span className="font-mono">origin</span> and your branch is published to it.
              </span>
              <input
                autoFocus
                value={remoteInput}
                onChange={(e) => setRemoteInput(e.target.value)}
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleLinkRemote();
                  if (e.key === "Escape") setLinkRemoteOpen(false);
                }}
                placeholder="https://github.com/you/repo.git"
                className="w-full bg-editor border border-border rounded px-2 py-1.5 text-xs text-text placeholder:text-comment focus:outline-none focus:ring-1 focus:ring-accent"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => setLinkRemoteOpen(false)}
                  className="px-2 py-1 text-xs rounded text-comment hover:text-text"
                >
                  Cancel
                </button>
                <button
                  onClick={handleLinkRemote}
                  disabled={!remoteInput.trim() || isLinkingRemote || isPushing}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-xs rounded bg-accent text-white hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isLinkingRemote || isPushing ? <RefreshCw size={12} className="animate-spin" /> : <ArrowUp size={12} />}
                  Link and publish
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setLinkRemoteOpen(true)}
              className="mt-2 w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded text-xs font-medium border border-border text-comment hover:text-text hover:bg-active transition-colors"
            >
              <Link2 size={12} /> Link a remote repository
            </button>
          )
        )}

      </div>

      {/* Scrollable file lists */}
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">
        <div className="flex-1 overflow-y-auto min-h-0">
          <ConflictResolver conflicted={conflictedFiles} />

          {/* ── Staged Changes ── */}
          {stagedChanges.length > 0 && (
            <div data-scm-section>
              <div
                className="px-3 py-1.5 bg-active/30 border-b border-border flex items-center justify-between cursor-pointer select-none"
                onClick={() => setStagedOpen((o) => !o)}
              >
                <div className="flex items-center gap-1">
                  <SectionChevron open={stagedOpen} />
                  <span className="text-[10px] uppercase tracking-wide text-comment">
                    Staged ({stagedChanges.length})
                  </span>
                </div>
                <Tip label="Unstage all" side="bottom">
                  <button
                    onClick={(e) => { e.stopPropagation(); handleUnstageAll(); }}
                    className="text-comment hover:text-text"
                  >
                    <Minus size={13} />
                  </button>
                </Tip>
              </div>
              <Collapse open={stagedOpen}>
                <div>
                  {stagedChanges.slice(0, stagedLimit).map((file) => (
                    <div
                      key={file}
                      onClick={() => handleFileClick(file, true)}
                      className="ml-2 flex items-center gap-2 px-3 py-1.5 hover:bg-active/50 group cursor-pointer"
                    >
                      {getFileIcon(file, entryByPath.get(file)?.index === 'D' ? 'deleted' : undefined)}
                      <span className="text-xs text-text flex-1 truncate">{file.split('/').pop() || file}</span>
                      <Tip label="Unstage" side="bottom">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleUnstage(file);
                          }}
                          className="opacity-0 group-hover:opacity-100 text-comment hover:text-text"
                        >
                          <Minus size={13} />
                        </button>
                      </Tip>
                      <GitFileStatusBadge code={entryByPath.get(file)?.index} />
                    </div>
                  ))}
                  <ShowMoreRows shown={stagedLimit} total={stagedChanges.length} onShowMore={() => setStagedLimit((n) => n + ROW_PAGE)} />
                </div>
              </Collapse>
            </div>
          )}

          {/* ── Changes ── */}
          {unstagedChanges.length > 0 && (
            <div data-scm-section>
              <div
                className="px-3 py-1.5 bg-active/30 border-b border-border flex items-center justify-between cursor-pointer select-none"
                onClick={() => setChangesOpen((o) => !o)}
              >
                <div className="flex items-center gap-1">
                  <SectionChevron open={changesOpen} />
                  <span className="text-[10px] uppercase tracking-wide text-comment">
                    Changes ({unstagedChanges.length})
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Tip label="Stage all" side="bottom">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleStageAll(); }}
                      className="text-comment hover:text-text"
                    >
                      <Plus size={13} />
                    </button>
                  </Tip>
                  <Tip label="Discard all changes" side="bottom">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDiscardAll(); }}
                      className="text-comment hover:text-red-500"
                    >
                      <RotateCcw size={13} />
                    </button>
                  </Tip>
                </div>
              </div>
              <Collapse open={changesOpen}>
                <div>
                  {unstagedChanges.slice(0, changesLimit).map((file) => {
                    const workingTreeCode = entryByPath.get(file)?.workingTree;
                    const fileStatus = workingTreeCode === '?' ? 'untracked'
                      : workingTreeCode === 'D' ? 'deleted' : 'modified';
                    return (
                      <div
                        key={file}
                        onClick={() => handleFileClick(file, false)}
                        className="ml-2 flex items-center gap-2 px-3 py-1.5 hover:bg-active/50 group cursor-pointer"
                      >
                        {getFileIcon(file, fileStatus)}
                        <span className="text-xs text-text flex-1 truncate">{file.split('/').pop() || file}</span>
                        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1">
                          <Tip label="Stage" side="bottom">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleStage(file);
                              }}
                              className="text-comment hover:text-text"
                            >
                              <Plus size={13} />
                            </button>
                          </Tip>
                          <Tip label="Discard changes" side="bottom">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDiscard(file);
                              }}
                              className="text-comment hover:text-red-500"
                            >
                              <RotateCcw size={13} />
                            </button>
                          </Tip>
                        </div>
                        <GitFileStatusBadge code={workingTreeCode === '?' ? 'U' : workingTreeCode} />
                      </div>
                    );
                  })}
                  <ShowMoreRows shown={changesLimit} total={unstagedChanges.length} onShowMore={() => setChangesLimit((n) => n + ROW_PAGE)} />
                </div>
              </Collapse>
            </div>
          )}

          {totalChanges === 0 && (
            <div className="p-6 text-center text-comment text-sm flex flex-col items-center gap-3">
              <Check size={36} className="opacity-40" />
              <div>
                <p>No changes</p>
                <p className="text-xs mt-0.5 opacity-60">Working tree clean</p>
              </div>
            </div>
          )}
        </div>

        {/* ── Commit History ── */}
        <div className="border-t border-border flex-shrink-0 relative" data-commit-history>
          {historyOpen && <CommitHistoryResizer panelRef={historyPanelRef} />}
          <div
            className="px-3 py-1.5 bg-active/30 border-b border-border flex items-center gap-1 cursor-pointer select-none"
            onClick={() => setHistoryOpen((o) => !o)}
          >
            <SectionChevron open={historyOpen} />
            <GitCommit size={11} className="text-accent" />
            <span className="text-[10px] uppercase tracking-wide text-comment truncate min-w-0">Commit History</span>
            {historyOpen && (
              <CommitHistoryActions
                hasRemote={!!remoteUrl}
                isFetching={isFetchingAll}
                isPulling={isPulling}
                isPushing={isPushing}
                isRefreshing={isRefreshing}
                onGoToCurrent={() => setRevealHead((n) => n + 1)}
                onFetch={handleFetchAll}
                onPull={handlePull}
                onPush={handlePush}
                onRefresh={handleRefresh}
              />
            )}
          </div>
          <Collapse open={historyOpen}>
            {/* Auto size fits short histories and never takes more than 40% of the window,
                so the change lists above keep room on small screens. A dragged height
                is capped too, in case the window got smaller since. */}
            <div
              ref={historyPanelRef}
              className={cn("flex flex-col overflow-hidden border-b border-border", historyHeight === null && "max-h-[min(18rem,40vh)]")}
              style={historyHeight === null ? undefined : { height: `min(${historyHeight}px, 70vh)` }}
            >
              <GitGraph revealHead={revealHead} />
            </div>
          </Collapse>
        </div>
      </div>
    </div>
  );
};
