/**
 * Traffic Recorder: run a local recording proxy, review the captured calls,
 * and save the chosen ones as `.void` files with suggested assertions and
 * secrets moved to the git-ignored private environment file.
 */

import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Play, Square, Trash2, Copy, Check, ShieldAlert, Lock } from "lucide-react";
import { toast } from "@/core/components/ui/sonner";
import { getProjects } from "@/core/projects/hooks";
import { addEnvVariables, resolveEnvTarget, type EnvTrees } from "@/core/onboarding/envTree";
import { buildVoidFile, suggestFilename } from "./voidBuilder";
import type { RecordedExchange, TrafficRecorderStatus } from "../../../../electron/src/shared/trafficRecorder";
import { TRAFFIC_DEFAULT_PORT, TRAFFIC_MAX_BODY_BYTES } from "../../../../electron/src/shared/trafficRecorder";

const api = () => window.electron?.trafficRecorder;

const inputClass = "bg-editor border border-border rounded px-2 py-1 text-sm text-text outline-none focus:border-accent min-w-0";
const buttonClass = "px-2 py-1 text-xs rounded border border-border text-text hover:bg-active disabled:opacity-50";

function methodColor(method: string): string {
  return (
    ({ GET: "text-emerald-400", POST: "text-accent", PUT: "text-blue-400", PATCH: "text-blue-400", DELETE: "text-red-400" } as Record<string, string>)[
      method.toUpperCase()
    ] ?? "text-text"
  );
}

function parseFilter(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "").toLowerCase())
    .filter(Boolean);
}

/** Pick a unique base name so two calls in one save don't collide. */
function uniqueName(base: string, used: Set<string>): string {
  let name = base;
  let n = 2;
  while (used.has(name)) name = base.replace(/\.void$/, `-${n++}.void`);
  used.add(name);
  return name;
}

export const TrafficRecorderScreen = () => {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<TrafficRecorderStatus | null>(null);
  const [exchanges, setExchanges] = useState<RecordedExchange[]>([]);
  const [port, setPort] = useState(String(TRAFFIC_DEFAULT_PORT));
  const [filterText, setFilterText] = useState("");
  const [interceptHttps, setInterceptHttps] = useState(false);
  const [usePrivateEnv, setUsePrivateEnv] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [caCopied, setCaCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    const bridge = api();
    if (!bridge) return;
    bridge.getState().then((state: { status: TrafficRecorderStatus; exchanges: RecordedExchange[] }) => {
      if (!alive) return;
      setStatus(state.status);
      setExchanges(state.exchanges);
      setPort(String(state.status.port || TRAFFIC_DEFAULT_PORT));
      setFilterText(state.status.filter.join(", "));
      setInterceptHttps(state.status.interceptHttps);
    });
    const offExchange = bridge.onExchange((entry: RecordedExchange) => {
      setExchanges((prev) => [...prev, entry].slice(-500));
      setStatus((prev) => (prev ? { ...prev, count: prev.count + 1 } : prev));
    });
    const offStatus = bridge.onStatus((next: TrafficRecorderStatus) => {
      setStatus(next);
    });
    return () => {
      alive = false;
      offExchange?.();
      offStatus?.();
    };
  }, []);

  const filter = useMemo(() => parseFilter(filterText), [filterText]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return exchanges;
    return exchanges.filter((e) => `${e.method} ${e.url} ${e.status ?? ""}`.toLowerCase().includes(q));
  }, [exchanges, search]);

  const start = async () => {
    const bridge = api();
    if (!bridge) return;
    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      toast.error("Pick a port between 1 and 65535.");
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.start({ port: parsedPort, filter, interceptHttps });
      setStatus(result.status);
      setExchanges(result.exchanges ?? []);
      if (result.status.running) {
        toast.success(`Recording on ${result.status.url}`, {
          description: filter.length ? `Only ${filter.join(", ")}` : "All hosts",
        });
      } else if (result.status.error) {
        toast.error(result.status.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    try {
      const result = await bridge.stop();
      setStatus(result.status);
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    const bridge = api();
    if (!bridge) return;
    const result = await bridge.clear();
    setExchanges(result.exchanges ?? []);
    setSelected(new Set());
    setExpanded(null);
  };

  const remove = async (id: string) => {
    const bridge = api();
    if (!bridge) return;
    const result = await bridge.remove(id);
    setExchanges(result.exchanges ?? []);
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const copyCA = async () => {
    if (!status?.caCert) return;
    await navigator.clipboard.writeText(status.caCert);
    setCaCopied(true);
    setTimeout(() => setCaCopied(false), 1500);
  };

  const saveSelected = async () => {
    const chosen = exchanges.filter((e) => selected.has(e.id));
    if (!chosen.length) {
      toast.error("Select at least one call to save.");
      return;
    }
    const projects = await getProjects();
    const activeProject: string | undefined = projects?.activeProject;
    if (!activeProject) {
      toast.error("Open a project first.");
      return;
    }
    setBusy(true);
    try {
      const files = window.electron?.files;
      const folderName = await files?.createDirectory(activeProject, "recorded");
      if (!folderName) throw new Error("Couldn't create the recorded folder");
      const folderPath = `${activeProject}/${folderName}`;

      // Build all files first so the env names are planned against one shared set
      // — the variables the active environment already defines.
      let existingEnv: Record<string, string> = {};
      if (usePrivateEnv) {
        const env = await window.electron?.env.load();
        const profile: string | undefined = env?.activeProfile || undefined;
        const trees = ((await window.electron?.env.getYamlTrees(profile)) as EnvTrees | undefined) ?? { public: {}, private: {} };
        existingEnv = resolveEnvTarget(env, trees).existing;
      }
      // Ensure names don't collide between files saved in this batch either:
      // collect private vars as we go and seed the next file with them.
      const usedNames = new Set<string>();
      const privateBatch: Array<{ name: string; value: string }> = [];
      const outputs = chosen.map((exchange) => {
        const built = buildVoidFile(exchange, { existingEnv: { ...existingEnv, ...Object.fromEntries(privateBatch.map((v) => [v.name, v.value])) }, usePrivateEnv });
        for (const [name, value] of Object.entries(built.privateVars)) privateBatch.push({ name, value });
        return { exchange, ...built, filename: uniqueName(suggestFilename(exchange), usedNames) };
      });

      if (usePrivateEnv && privateBatch.length) {
        await addEnvVariables(() => {
          const privateVars: Record<string, string> = {};
          // Names were planned against the same environment, so each one is new;
          // re-check in case the environment changed mid-save.
          for (const { name, value } of privateBatch) privateVars[name] = value;
          return { publicVars: {}, privateVars };
        });
      }

      let firstPath: string | null = null;
      for (const out of outputs) {
        const created = await files!.createVoid(folderPath, out.filename.replace(/\.void$/, ""));
        if (!created?.path) continue;
        await files!.write(created.path, out.markdown);
        firstPath = firstPath ?? created.path;
      }

      await queryClient.invalidateQueries({ queryKey: ["files:tree"], exact: false });
      await queryClient.invalidateQueries({ queryKey: ["panel:tabs"], exact: false });
      await queryClient.invalidateQueries({ queryKey: ["tab:content"], exact: false });

      if (firstPath) {
        const name = firstPath.replace(/\\/g, "/").split("/").pop() || firstPath;
        await window.electron?.ipc?.invoke("fileLink:open", firstPath, name);
      }
      toast.success(`Saved ${outputs.length} request${outputs.length === 1 ? "" : "s"} to ${folderName}`, {
        description: privateBatch.length ? `${privateBatch.length} secret${privateBatch.length === 1 ? "" : "s"} moved to env-private.yaml.` : undefined,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the recording");
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return <div className="p-6 text-sm text-comment">Loading traffic recorder…</div>;
  }

  const allSelected = exchanges.length > 0 && selected.size === exchanges.length;
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(exchanges.map((e) => e.id)));
  };

  return (
    <div className="h-full w-full overflow-auto bg-editor text-text">
      <div className="max-w-5xl mx-auto p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex-1 min-w-[16rem]">
            <h1 className="m-0 text-lg font-semibold">Record API traffic</h1>
            <p className="text-sm text-comment">
              Point a browser, app or CLI at the local proxy. Captured calls can be saved as <span className="font-mono">.void</span> files with
              suggested assertions and secrets moved to <span className="font-mono">env-private.yaml</span>.
            </p>
          </div>
          <button
            className="px-3 py-1.5 text-sm rounded bg-button-primary hover:bg-button-primary-hover text-bg font-semibold disabled:opacity-50 flex items-center gap-1.5"
            onClick={status.running ? stop : start}
            disabled={busy}
          >
            {status.running ? <Square size={14} /> : <Play size={14} />}
            {status.running ? "Stop recording" : "Start recording"}
          </button>
        </div>

        <div className="border border-border rounded p-3 space-y-2">
          <div className="flex flex-wrap gap-3 items-end">
            <label className="flex flex-col gap-1 text-xs text-comment">
              Port
              <input
                aria-label="Port"
                className={`${inputClass} w-28`}
                value={port}
                disabled={status.running}
                onChange={(e) => setPort(e.target.value)}
                inputMode="numeric"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-comment flex-1 min-w-[14rem]">
              Only these hosts (space or comma separated; leave empty for all, use <span className="font-mono">*.example.com</span> for subdomains)
              <input
                aria-label="Host filter"
                className={`${inputClass} w-full`}
                placeholder="api.example.com, *.example.org"
                value={filterText}
                disabled={status.running}
                onChange={(e) => setFilterText(e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-sm shrink-0">
              <input type="checkbox" checked={interceptHttps} disabled={status.running} onChange={(e) => setInterceptHttps(e.target.checked)} />
              Decrypt HTTPS (needs local CA)
            </label>
          </div>
          {status.running ? (
            <p className="text-sm">
              Running at <span className="font-mono">{status.url}</span>. {status.filter.length ? `Recording ${status.filter.join(", ")}.` : "Recording every host."}
            </p>
          ) : (
            <p className="text-sm text-comment">Stopped. Set your client&apos;s HTTP proxy to the URL shown once recording starts.</p>
          )}
          {status.error && <p className="text-sm text-red-500">{status.error}</p>}
          {interceptHttps && status.caCert && (
            <div className="flex items-start gap-2.5 px-3 py-2.5 rounded border border-accent/30 bg-accent/10 text-xs leading-relaxed">
              <ShieldAlert size={15} className="shrink-0 mt-px text-accent" />
              <div className="space-y-1.5 flex-1 min-w-0">
                <p className="m-0">
                  HTTPS recording decrypts traffic with a certificate signed by a CA stored only on this computer. Nothing is installed automatically —
                  trust the CA below in your OS or browser trust store, and untrust/remove it when you&apos;re done recording.
                </p>
                <pre className="m-0 max-h-32 overflow-auto p-2 rounded bg-bg font-mono text-[10px] whitespace-pre-wrap break-all">{status.caCert}</pre>
                <button type="button" className={`${buttonClass} flex items-center gap-1`} onClick={copyCA}>
                  {caCopied ? <Check size={12} /> : <Copy size={12} />} {caCopied ? "Copied" : "Copy CA certificate"}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Search recorded calls"
            className={`${inputClass} flex-1 basis-48`}
            placeholder="Search method, URL or status"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className={buttonClass} onClick={toggleAll} disabled={exchanges.length === 0}>
            {allSelected ? "Clear selection" : "Select all"}
          </button>
          <span className="text-xs text-comment">
            {exchanges.length} call{exchanges.length === 1 ? "" : "s"} recorded
            {selected.size ? ` · ${selected.size} selected` : ""}
          </span>
          <span className="flex-1" />
          <button className={`${buttonClass} flex items-center gap-1`} onClick={clear} disabled={exchanges.length === 0}>
            <Trash2 size={12} /> Clear
          </button>
        </div>

        {exchanges.length === 0 ? (
          <p className="text-sm text-comment">No calls recorded yet. Start the recorder and send traffic through it.</p>
        ) : visible.length === 0 ? (
          <p className="text-sm text-comment">No call matches the search.</p>
        ) : (
          <div className="border border-border rounded divide-y divide-border">
            {visible.map((exchange) => {
              const isOpen = expanded === exchange.id;
              const checked = selected.has(exchange.id);
              return (
                <div key={exchange.id} className="text-sm">
                  <div className="flex items-center gap-2 px-3 py-2">
                    <input type="checkbox" checked={checked} onChange={() => toggle(exchange.id)} aria-label={`Select ${exchange.method} ${exchange.url}`} />
                    <button
                      type="button"
                      className="flex-1 min-w-0 flex items-center gap-2 text-left bg-transparent border-0 p-0"
                      onClick={() => setExpanded(isOpen ? null : exchange.id)}
                    >
                      <span className={`font-mono text-xs font-semibold shrink-0 ${methodColor(exchange.method)}`}>{exchange.method}</span>
                      <span className="font-mono text-xs truncate flex-1">{exchange.url}</span>
                      {exchange.encrypted && (
                        <span className="flex items-center gap-1 text-[11px] text-comment shrink-0" title="HTTPS was tunnelled without decryption">
                          <Lock size={11} /> encrypted
                        </span>
                      )}
                      <span className={`font-mono text-xs shrink-0 ${exchange.status && exchange.status >= 400 ? "text-red-400" : exchange.status ? "text-emerald-400" : "text-comment"}`}>
                        {exchange.status ?? "—"}
                      </span>
                      <span className="text-[11px] text-comment shrink-0 tabular-nums">{exchange.durationMs} ms</span>
                    </button>
                    <button className="p-1 text-comment hover:text-red-500" onClick={() => remove(exchange.id)} aria-label={`Remove ${exchange.method} ${exchange.url}`}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                  {isOpen && (
                    <div className="px-3 pb-3 space-y-2 border-t border-border pt-2">
                      {exchange.error && <p className="text-xs text-red-500 m-0">{exchange.error}</p>}
                      {exchange.encrypted ? (
                        <p className="text-xs text-comment m-0">HTTPS tunnel was not decrypted. Turn on &quot;Decrypt HTTPS&quot; and trust the local CA to see its details.</p>
                      ) : (
                        <>
                          <div>
                            <h3 className="text-xs font-semibold text-comment m-0 mb-1">Request headers</h3>
                            <pre className="m-0 max-h-40 overflow-auto p-2 rounded bg-bg font-mono text-[11px] whitespace-pre-wrap break-all">
                              {Object.entries(exchange.requestHeaders)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join("\n") || "(none)"}
                            </pre>
                          </div>
                          {exchange.requestBody && (
                            <div>
                              <h3 className="text-xs font-semibold text-comment m-0 mb-1">
                                Request body{exchange.requestBodyTruncated ? ` (truncated to ${TRAFFIC_MAX_BODY_BYTES / 1024} KB)` : ""}
                              </h3>
                              <pre className="m-0 max-h-48 overflow-auto p-2 rounded bg-bg font-mono text-[11px] whitespace-pre-wrap break-all">{exchange.requestBody}</pre>
                            </div>
                          )}
                          <div>
                            <h3 className="text-xs font-semibold text-comment m-0 mb-1">Response</h3>
                            <pre className="m-0 max-h-48 overflow-auto p-2 rounded bg-bg font-mono text-[11px] whitespace-pre-wrap break-all">
                              {`${exchange.status ?? "—"}\n`}
                              {Object.entries(exchange.responseHeaders)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join("\n")}
                              {exchange.responseBody ? `\n\n${exchange.responseBody}${exchange.responseBodyTruncated ? `\n… truncated to ${TRAFFIC_MAX_BODY_BYTES / 1024} KB` : ""}` : ""}
                            </pre>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 px-3 py-3 border border-border rounded bg-bg">
          <label className="flex items-start gap-2 text-xs text-comment cursor-pointer flex-1 min-w-[18rem]">
            <input type="checkbox" checked={usePrivateEnv} onChange={(e) => setUsePrivateEnv(e.target.checked)} className="mt-0.5" />
            <span>
              Move tokens, API keys, credentials and cookies to <span className="font-mono">env-private.yaml</span> (git-ignored) as{" "}
              <span className="font-mono">{"{{variables}}"}</span>.
            </span>
          </label>
          <button
            type="button"
            className="px-3 py-1.5 text-sm rounded bg-button-primary hover:bg-button-primary-hover text-bg font-semibold disabled:opacity-50"
            onClick={saveSelected}
            disabled={busy || selected.size === 0}
          >
            {selected.size === 0 ? "Select calls to save" : `Save ${selected.size} as .void`}
          </button>
        </div>
      </div>
    </div>
  );
};
