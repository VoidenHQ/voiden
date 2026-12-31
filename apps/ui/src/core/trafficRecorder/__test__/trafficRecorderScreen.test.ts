import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvTarget } from "@/core/onboarding/envTree";

vi.mock("@/core/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/core/projects/hooks", () => ({
  getProjects: vi.fn(async () => ({ activeProject: "/project", projects: ["/project"] })),
}));

type EnvPlanFn = (target: EnvTarget) => { publicVars: Record<string, string>; privateVars: Record<string, string> };
const addEnvVariables = vi.fn(async (plan: EnvPlanFn) => plan({ existing: {} } as EnvTarget));
vi.mock("@/core/onboarding/envTree", () => ({
  addEnvVariables: (plan: EnvPlanFn) => addEnvVariables(plan),
  resolveEnvTarget: () => ({ existing: {} }),
}));

import { TrafficRecorderScreen } from "../TrafficRecorderScreen";

const exchange = {
  id: "e1",
  time: Date.UTC(2026, 0, 1),
  protocol: "https",
  method: "GET",
  url: "https://api.example.com/v1/users?api_key=secret-key",
  host: "api.example.com",
  requestHeaders: { authorization: "Bearer secret-token", "content-type": "application/json" },
  requestBody: "",
  requestBodyTruncated: false,
  status: 200,
  responseHeaders: { "content-type": "application/json" },
  responseBody: '{"id":1}',
  responseBodyTruncated: false,
  durationMs: 42,
  encrypted: false,
};

function show(exchanges = [exchange]) {
  const start = vi.fn(async () => ({ status: { running: true, host: "127.0.0.1", port: 8899, url: "http://127.0.0.1:8899", filter: [], interceptHttps: false, caCert: null, error: null, count: exchanges.length }, exchanges }));
  const clear = vi.fn(async () => ({ status: { running: false, host: "127.0.0.1", port: 8899, url: null, filter: [], interceptHttps: false, caCert: null, error: null, count: 0 }, exchanges: [] }));
  const createDirectory = vi.fn(async () => "recorded");
  const createVoid = vi.fn(async (folder: string, name: string) => ({ path: `${folder}/${name}.void`, name: `${name}.void` }));
  const write = vi.fn(async (p: string, ...rest: string[]) => {
    void rest;
    return p;
  });
  const openFile = vi.fn(async () => undefined);
  (window as unknown as { electron: unknown }).electron = {
    trafficRecorder: {
      getState: async () => ({ status: { running: false, host: "127.0.0.1", port: 8899, url: null, filter: [], interceptHttps: false, caCert: null, error: null, count: exchanges.length }, exchanges }),
      start,
      stop: async () => ({ status: { running: false } }),
      clear,
      remove: async () => ({ status: {}, exchanges }),
      onExchange: () => () => {},
      onStatus: () => () => {},
    },
    env: {
      load: async () => ({ activeEnv: "default", data: { default: {} } }),
      getYamlTrees: async () => ({ public: {}, private: {} }),
      saveYamlTrees: async () => undefined,
      setActive: async () => undefined,
    },
    files: { createDirectory, createVoid, write },
    ipc: { invoke: openFile },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(TrafficRecorderScreen)));
  return { start, clear, createDirectory, createVoid, write, openFile };
}

describe("TrafficRecorderScreen", () => {
  beforeEach(() => {
    cleanup();
    addEnvVariables.mockClear();
  });
  afterEach(() => cleanup());

  it("shows recorded calls and starts the recorder with the chosen settings", async () => {
    const { start } = show();
    await waitFor(() => expect(screen.getByText(/1 call recorded/)).toBeTruthy());
    expect(screen.getByText("https://api.example.com/v1/users?api_key=secret-key")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "9000" } });
    fireEvent.change(screen.getByLabelText("Host filter"), { target: { value: "api.example.com, *.foo.com" } });
    fireEvent.click(screen.getByRole("button", { name: /Start recording/ }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ port: 9000, filter: ["api.example.com", "*.foo.com"], interceptHttps: false }));
  });

  it("saves selected calls into a recorded folder, moves secrets to private env and opens the first one", async () => {
    const { createDirectory, createVoid, write, openFile } = show();
    await waitFor(() => expect(screen.getByText(/1 call recorded/)).toBeTruthy());

    fireEvent.click(screen.getByLabelText(/Select GET https:\/\/api\.example\.com/));
    fireEvent.click(screen.getByRole("button", { name: /Save 1 as \.void/ }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(createDirectory).toHaveBeenCalledWith("/project", "recorded");
    expect(createVoid).toHaveBeenCalledWith("/project/recorded", "get-v1-users");
    const markdown = write.mock.calls[0][1] as string;
    expect(markdown).toContain("type: request");
    expect(markdown).toContain("Bearer {{apiToken}}");
    expect(markdown).toContain("type: assertions-table");
    expect(markdown).not.toContain("secret-token");
    expect(markdown).not.toContain("secret-key");

    expect(addEnvVariables).toHaveBeenCalledTimes(1);
    const plan = addEnvVariables.mock.calls[0][0];
    expect(plan({ existing: {} } as EnvTarget).privateVars).toMatchObject({ apiToken: "secret-token", apiKey: "secret-key" });
    await waitFor(() => expect(openFile).toHaveBeenCalledWith("fileLink:open", "/project/recorded/get-v1-users.void", "get-v1-users.void"));
  });

  it("leaves secrets inline when the private-env checkbox is off", async () => {
    const { write } = show();
    await waitFor(() => expect(screen.getByText(/1 call recorded/)).toBeTruthy());
    fireEvent.click(screen.getByLabelText(/Move tokens, API keys/));
    fireEvent.click(screen.getByLabelText(/Select GET https:\/\/api\.example\.com/));
    fireEvent.click(screen.getByRole("button", { name: /Save 1 as \.void/ }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][1]).toContain("Bearer secret-token");
    expect(addEnvVariables).not.toHaveBeenCalled();
  });

  it("filters the recorded list by search and clears it", async () => {
    const { clear } = show();
    await waitFor(() => expect(screen.getByText(/1 call recorded/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Search recorded calls"), { target: { value: "nope" } });
    expect(screen.getByText(/No call matches the search/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search recorded calls"), { target: { value: "users" } });
    expect(screen.getByText("https://api.example.com/v1/users?api_key=secret-key")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Clear/ }));
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(screen.getByText(/No calls recorded yet/)).toBeTruthy();
  });
});
