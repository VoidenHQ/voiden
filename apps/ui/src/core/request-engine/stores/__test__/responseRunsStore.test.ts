import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = new Map<string, unknown>();
vi.mock("idb-keyval", () => ({
  createStore: () => ({}),
  get: async (k: string) => disk.get(k),
  set: async (k: string, v: unknown) => void disk.set(k, structuredClone(v)),
  del: async (k: string) => void disk.delete(k),
}));

const { useResponseRunsStore, runKey } = await import("../responseRunsStore");
const { useResponseStore } = await import("../responseStore");

const doc = (body: string, status = 200) => ({
  type: "doc",
  attrs: { statusCode: status },
  content: [{ type: "response-doc", content: [{ type: "response-body", attrs: { body } }] }],
});

const flush = () => new Promise((r) => setTimeout(r, 450));

beforeEach(() => {
  disk.clear();
  useResponseRunsStore.setState({ runs: {}, nextId: {}, compareOpen: {}, tabSources: {}, lastDocs: {}, sectionIds: {}, tabCommits: {} });
});

describe("responseRunsStore persistence", () => {
  it("saves live runs per file path and loads them into a new tab", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("tab-1", "/proj/users.void");
    store.record("tab-1", 0, doc("one"));
    store.record("tab-1", 0, doc("two"));
    await flush();

    const saved = disk.get("/proj/users.void") as any;
    expect(saved.sections.default.runs.map((r: any) => r.bodyText)).toEqual(["two", "one"]);
    // The latest full response is kept too, for the response panel.
    expect(saved.sections.default.doc.content[0].content[0].attrs.body).toBe("two");

    // App restart: memory is gone, a new tab id opens the same file.
    useResponseRunsStore.setState({ runs: {}, nextId: {}, tabSources: {}, lastDocs: {}, sectionIds: {} });
    useResponseStore.setState({ responses: {} });
    await useResponseRunsStore.getState().linkTab("tab-2", "/proj/users.void");
    const runs = useResponseRunsStore.getState().runs[runKey("tab-2", 0)];
    expect(runs.map((r) => [r.id, r.bodyText])).toEqual([[2, "two"], [1, "one"]]);

    // The panel gets the last response back, with its original time.
    const restored = useResponseStore.getState().responses["tab-2"]?.[0];
    expect(restored?.responseDoc?.content?.[0]?.content?.[0]?.attrs?.body).toBe("two");
    expect(restored?.timestamp).toBe(runs[0].timestamp);

    // New runs keep counting after the saved ones.
    useResponseRunsStore.getState().record("tab-2", 0, doc("three"));
    expect(useResponseRunsStore.getState().runs[runKey("tab-2", 0)][0].id).toBe(3);
  });

  it("does not save the response that was loaded from the file", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("t", "/proj/a.void");
    store.record("t", 0, doc("from file"), "file");
    await flush();
    expect(disk.has("/proj/a.void")).toBe(false);
  });

  it("saves runs made before the tab was linked, and drops the file baseline once saved runs load", async () => {
    disk.set("/proj/b.void", { 0: [{ id: 1, timestamp: 1, source: "live", headers: [], bodyText: "old", bytes: 3, binary: false }] });
    const store = useResponseRunsStore.getState();
    store.record("t", 0, doc("file copy"), "file");
    store.record("t", 1, doc("early"));
    await store.linkTab("t", "/proj/b.void");
    await flush();

    const s = useResponseRunsStore.getState();
    expect(s.runs[runKey("t", 0)].map((r) => r.bodyText)).toEqual(["old"]);
    expect(Object.keys((disk.get("/proj/b.void") as any).sections).sort()).toEqual(["#1", "default"]);
  });

  it("forgets a request's runs on disk too", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("t", "/proj/c.void");
    store.record("t", 0, doc("x"));
    await flush();
    store.forgetRuns(runKey("t", 0));
    await flush();
    expect(disk.has("/proj/c.void")).toBe(false);
  });

  it("keeps runs with their request when requests are added or reordered", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("t", "/proj/multi.void");
    // Two requests: section 1 is "users", section 2 is "orders".
    store.noteSection("t", 1, "uid-users");
    store.record("t", 1, doc("users 1"));
    store.noteSection("t", 2, "uid-orders");
    store.record("t", 2, doc("orders 1"));
    // A new request is inserted above: "users" is now section 2, "orders" section 3.
    store.noteSection("t", 2, "uid-users");
    store.record("t", 2, doc("users 2"));

    const s = useResponseRunsStore.getState();
    expect(s.runs["t:uid-users"].map((r) => r.bodyText)).toEqual(["users 2", "users 1"]);
    expect(s.runs["t:uid-orders"].map((r) => r.bodyText)).toEqual(["orders 1"]);
    expect(runKey("t", 2)).toBe("t:uid-users");

    await flush();
    const saved = disk.get("/proj/multi.void") as any;
    expect(saved.v).toBe(3);
    expect(saved.sections["uid-users"].index).toBe(2);

    // After a restart the positions come back with the runs.
    useResponseRunsStore.setState({ runs: {}, nextId: {}, tabSources: {}, lastDocs: {}, sectionIds: {} });
    await useResponseRunsStore.getState().linkTab("t2", "/proj/multi.void");
    expect(useResponseRunsStore.getState().runs[runKey("t2", 2)].map((r) => r.bodyText)).toEqual(["users 2", "users 1"]);
  });

  it("uses one default history for a single-request file", () => {
    const store = useResponseRunsStore.getState();
    store.noteSection("t", 0, "default");
    store.record("t", 0, doc("a"));
    store.record("t", 0, doc("b"));
    expect(runKey("t", 0)).toBe("t:default");
    expect(useResponseRunsStore.getState().runs["t:default"]).toHaveLength(2);
  });

  it("moves runs saved by position onto the request's uid", async () => {
    disk.set("/proj/old.void", { v: 2, sections: { 1: { runs: [{ id: 1, timestamp: 1, source: "live", headers: [], bodyText: "old", bytes: 3, binary: false }] } } });
    const store = useResponseRunsStore.getState();
    await store.linkTab("t", "/proj/old.void");
    expect(useResponseRunsStore.getState().runs["t:#1"]).toHaveLength(1);
    store.noteSection("t", 1, "uid-x");
    store.record("t", 1, doc("new"));
    const s = useResponseRunsStore.getState();
    expect(s.runs["t:#1"]).toBeUndefined();
    expect(s.runs["t:uid-x"].map((r) => r.bodyText)).toEqual(["new", "old"]);
  });
});

describe("old version runs (#641)", () => {
  it("tags an old version's runs with its commit and never saves them", async () => {
    const store = useResponseRunsStore.getState();
    store.setTabCommit("commit-tab", "abc1234");
    store.record("commit-tab", 0, doc("old"));
    await flush();

    expect(useResponseRunsStore.getState().runs[runKey("commit-tab", 0)][0].commit).toBe("abc1234");
    expect(disk.size).toBe(0);
  });

  it("borrows the current file's runs from an open tab without changing them", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("file-tab", "/proj/users.void");
    store.record("file-tab", 0, doc("current one"));
    store.record("file-tab", 0, doc("current two"));
    await flush();
    const before = structuredClone(disk.get("/proj/users.void"));

    store.setTabCommit("commit-tab", "abc1234");
    await store.borrowFileRuns("commit-tab", "default", "/proj/users.void");
    store.record("commit-tab", 0, doc("old"));

    const runs = useResponseRunsStore.getState().runs[runKey("commit-tab", 0)];
    expect(runs.map((r) => [r.id, r.bodyText, r.commit ?? null, r.current ?? null])).toEqual([
      [3, "old", "abc1234", null],
      [2, "current two", null, true],
      [1, "current one", null, true],
    ]);
    // The current file's own runs and saved data are untouched.
    expect(useResponseRunsStore.getState().runs[runKey("file-tab", 0)].every((r) => !r.current && !r.commit)).toBe(true);
    await flush();
    expect(disk.get("/proj/users.void")).toEqual(before);
  });

  it("reads the current file's saved runs when it isn't open, and refreshes them on re-run", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("file-tab", "/proj/users.void");
    store.record("file-tab", 0, doc("saved"));
    await flush();
    useResponseRunsStore.setState({ runs: {}, nextId: {}, tabSources: {}, lastDocs: {}, sectionIds: {} });

    store.setTabCommit("commit-tab", "abc1234");
    await store.borrowFileRuns("commit-tab", "default", "/proj/users.void");
    store.record("commit-tab", 0, doc("old 1"));
    await store.borrowFileRuns("commit-tab", "default", "/proj/users.void");
    store.record("commit-tab", 0, doc("old 2"));

    const runs = useResponseRunsStore.getState().runs[runKey("commit-tab", 0)];
    // Borrowed once, not twice; ids stay unique.
    expect(runs.map((r) => r.bodyText)).toEqual(["old 2", "old 1", "saved"]);
    expect(new Set(runs.map((r) => r.id)).size).toBe(3);
  });

  it("keeps a current-file run made in the old version's tab when it runs again", async () => {
    const store = useResponseRunsStore.getState();
    await store.linkTab("file-tab", "/proj/users.void");
    store.record("file-tab", 0, doc("saved"));
    await flush();

    store.setTabCommit("commit-tab", "abc1234");
    await store.borrowFileRuns("commit-tab", "default", "/proj/users.void");
    store.record("commit-tab", 0, doc("old"));
    // "Compare with current": the current file runs in the same tab.
    store.setTabCommit("commit-tab", null);
    store.record("commit-tab", 0, doc("now"));
    store.setTabCommit("commit-tab", "abc1234");
    await store.borrowFileRuns("commit-tab", "default", "/proj/users.void");

    const runs = useResponseRunsStore.getState().runs[runKey("commit-tab", 0)];
    expect(runs.map((r) => [r.bodyText, r.commit ?? null, !!r.current, !!r.borrowed])).toEqual([
      ["now", null, true, false],
      ["old", "abc1234", false, false],
      ["saved", null, true, true],
    ]);
    await flush();
    // Still nothing saved for the old version's tab; the file's own record is unchanged.
    expect((disk.get("/proj/users.void") as any).sections.default.runs.map((r: any) => r.bodyText)).toEqual(["saved"]);
  });
});
