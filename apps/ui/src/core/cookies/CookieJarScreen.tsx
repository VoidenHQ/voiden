/**
 * View, edit and clear the stored cookies of the active project and environment.
 */

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Toggle } from "@/core/cookies/Toggle";

interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: string | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: "strict" | "lax" | "none";
  hostOnly: boolean;
}

interface CookieState {
  hasProject: boolean;
  enabled: boolean;
  environmentKey: string;
  cookies: Cookie[];
}

interface Draft {
  original?: Cookie;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
}

const api = () => (window as any).electron?.cookies;

const emptyDraft: Draft = { name: "", value: "", domain: "", path: "/", secure: false };

/** "default::dev" → "dev"; no environment selected → "No environment". */
function environmentLabel(key: string): string {
  const [profile, environment] = key.split("::");
  const name = environment || "No environment";
  return profile && profile !== "default" ? `${name} (${profile})` : name;
}

const removal = (cookie: Cookie) => ({ op: "clear", name: cookie.name, domain: cookie.domain, path: cookie.path });

function saveOperations({ original, name, value, domain, path, secure }: Draft) {
  const host = domain.trim().toLowerCase();
  // A cookie that was limited to one host stays that way unless its domain is rewritten with a dot.
  const hostOnly = !host.startsWith(".") && (original ? original.hostOnly : true);
  return [
    ...(original ? [removal(original)] : []),
    {
      op: "set",
      name: name.trim(),
      value,
      path: path.trim() || "/",
      secure,
      httpOnly: original?.httpOnly,
      sameSite: original?.sameSite,
      expires: original?.expires,
      domain: host,
      hostOnly,
    },
  ];
}

const inputClass = "bg-editor border border-border rounded px-2 py-1 text-sm text-text outline-none focus:border-accent min-w-0";
const buttonClass = "px-2 py-1 text-xs rounded border border-border text-text hover:bg-active disabled:opacity-50";

export const CookieJarScreen = () => {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  // Changes each time the form is opened, so it remounts and takes focus (scrolling it into view).
  const [formKey, setFormKey] = useState(0);

  const openForm = (next: Draft | null) => {
    setError("");
    setDraft(next);
    setFormKey((key) => key + 1);
  };

  // Requests and scripts change the jar from outside this screen.
  const { data } = useQuery<CookieState>({
    queryKey: ["cookies:state"],
    queryFn: () => api().state(),
    refetchInterval: 1500,
  });

  const run = async (action: () => Promise<unknown>) => {
    try {
      setError("");
      await action();
      await queryClient.invalidateQueries({ queryKey: ["cookies:state"] });
      return true;
    } catch (e: any) {
      // Electron wraps errors from the main process in its own wording.
      setError(String(e?.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
      return false;
    }
  };

  const apply = (operations: unknown[]) => run(() => api().edit(operations));

  if (!data) return null;
  if (!data.hasProject) return <div className="p-6 text-sm text-comment">Open a project to see its cookies.</div>;

  const query = search.trim().toLowerCase();
  const shown = data.cookies.filter((c) => !query || `${c.domain} ${c.name}`.toLowerCase().includes(query));
  const domains = [...new Set(shown.map((c) => c.domain))].sort();

  const submit = async () => {
    if (!draft) return;
    if (!draft.name.trim() || !draft.domain.trim()) {
      setError("A cookie needs a name and a domain.");
      return;
    }
    if (await apply(saveOperations(draft))) setDraft(null);
  };

  const field = (key: "name" | "value" | "domain" | "path", placeholder: string, grow = "flex-1") => (
    <input
      aria-label={placeholder}
      autoFocus={key === (draft?.original ? "value" : "domain")}
      className={`${inputClass} ${grow}`}
      placeholder={placeholder}
      value={draft?.[key] ?? ""}
      onChange={(e) => setDraft((d) => (d ? { ...d, [key]: e.target.value } : d))}
      onKeyDown={(e) => e.key === "Enter" && submit()}
    />
  );

  return (
    <div className="h-full w-full overflow-auto bg-editor text-text">
      <div className="max-w-4xl mx-auto p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex-1 min-w-[14rem]">
            <h1 className="m-0 text-lg font-semibold">Cookies</h1>
            <p className="text-sm text-comment">
              Environment: {environmentLabel(data.environmentKey)}. Saved on this computer in .voiden/cookies.json.
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm shrink-0">
            Use cookie jar in this project
            <Toggle checked={data.enabled} onChange={(v) => run(() => api().setEnabled(v))} />
          </label>
        </div>

        {!data.enabled && (
          <p className="text-sm text-comment border border-border rounded p-3">
            The cookie jar is off. Requests and scripts neither use stored cookies nor save new ones.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Search cookies"
            className={`${inputClass} flex-1 basis-48`}
            placeholder="Search by domain or name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className={`${buttonClass} flex items-center gap-1`} onClick={() => openForm({ ...emptyDraft })}>
            <Plus size={12} /> Add cookie
          </button>
          <button
            className={buttonClass}
            disabled={data.cookies.length === 0}
            onClick={() => {
              if (!confirmClear) return setConfirmClear(true);
              setConfirmClear(false);
              apply([{ op: "clear" }]);
            }}
            onBlur={() => setConfirmClear(false)}
          >
            {confirmClear ? `Click again to delete ${data.cookies.length}` : "Clear all"}
          </button>
        </div>

        {draft && (
          <div key={formKey} className="border border-border rounded p-3 space-y-2">
            <div className="flex gap-2">
              {field("domain", "Domain (api.example.com)")}
              {field("path", "Path", "w-32")}
            </div>
            <div className="flex gap-2">
              {field("name", "Name", "w-48")}
              {field("value", "Value")}
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={draft.secure} onChange={(e) => setDraft({ ...draft, secure: e.target.checked })} />
                Secure (HTTPS only)
              </label>
              <span className="flex-1" />
              <button className={buttonClass} onClick={() => openForm(null)}>Cancel</button>
              <button className={buttonClass} onClick={submit}>Save cookie</button>
            </div>
          </div>
        )}

        {error && <p className="text-sm text-red-500">{error}</p>}

        {domains.length === 0 && (
          <p className="text-sm text-comment">
            {data.cookies.length === 0 ? "No cookies yet. They appear here when a response sets one." : "No cookie matches the search."}
          </p>
        )}

        {domains.map((domain) => (
          <section key={domain} className="border border-border rounded">
            <div className="flex items-center justify-between px-3 py-2 border-b border-border">
              <h2 className="m-0 text-sm font-medium break-all">{domain}</h2>
              <button className={buttonClass} onClick={() => apply([{ op: "clear", domain }])}>Clear domain</button>
            </div>
            {shown.filter((c) => c.domain === domain).map((cookie) => (
              <div key={`${cookie.path} ${cookie.name}`} className="flex items-start gap-3 px-3 py-2 text-sm border-b border-border last:border-b-0">
                <span className="w-1/4 min-w-[5rem] max-w-[10rem] shrink-0 break-all font-medium">{cookie.name}</span>
                <span className="flex-1 min-w-0">
                  <span className="block break-all font-mono text-xs">{cookie.value}</span>
                  <span className="block break-words text-xs text-comment">
                    {[
                      `Path ${cookie.path}`,
                      cookie.expires ? `Expires ${new Date(cookie.expires).toLocaleString()}` : "Session",
                      !cookie.hostOnly && "Includes subdomains",
                      cookie.secure && "Secure",
                      cookie.httpOnly && "HttpOnly",
                      cookie.sameSite && `SameSite ${cookie.sameSite}`,
                    ].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <button
                  aria-label={`Edit ${cookie.name}`}
                  className="p-1 text-comment hover:text-text"
                  onClick={() => openForm({ original: cookie, name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, secure: cookie.secure })}
                >
                  <Pencil size={14} />
                </button>
                <button aria-label={`Delete ${cookie.name}`} className="p-1 text-comment hover:text-red-500" onClick={() => apply([removal(cookie)])}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
};
