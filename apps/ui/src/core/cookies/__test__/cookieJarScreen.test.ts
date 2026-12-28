import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CookieJarScreen } from "../CookieJarScreen";

// 500 cookies on 50 domains, named c0..c499.
const cookies = Array.from({ length: 500 }, (_, i) => ({
  name: `c${i}`,
  value: `value-${i}`,
  domain: `host${i % 50}.example.com`,
  path: "/",
  expires: null,
  secure: false,
  httpOnly: false,
  hostOnly: true,
}));

const show = (list = cookies) => {
  (window as any).electron = {
    cookies: {
      state: async () => ({ hasProject: true, enabled: true, environmentKey: "default::", cookies: list }),
      edit: async () => undefined,
      setEnabled: async () => undefined,
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(CookieJarScreen)));
};

const rows = () => screen.queryAllByLabelText(/^Edit /).length;

// Drawing hundreds of rows in jsdom can take longer than the default 5s on a busy machine.
describe("CookieJarScreen with a large jar", { timeout: 30_000 }, () => {
  beforeEach(() => cleanup());
  afterEach(() => cleanup());

  it("draws the first 200 cookies, not all of them, so opening the tab stays fast", async () => {
    show();
    await waitFor(() => expect(rows()).toBeGreaterThan(0));
    expect(rows()).toBe(200);
    expect(screen.getByText(/Showing 200 of 500/)).toBeTruthy();
  });

  it("shows 200 more each time 'Show more' is clicked, and all of them at the end", async () => {
    show();
    await waitFor(() => expect(rows()).toBe(200));
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(rows()).toBe(400);
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(rows()).toBe(500);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });

  it("searches the whole jar, including cookies that are not drawn yet", async () => {
    show();
    await waitFor(() => expect(rows()).toBe(200));
    fireEvent.change(screen.getByLabelText("Search cookies"), { target: { value: "c499" } });
    expect(rows()).toBe(1);
    expect(screen.getByLabelText("Edit c499")).toBeTruthy();
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  it("starts again from 200 after a search is cleared", async () => {
    show();
    await waitFor(() => expect(rows()).toBe(200));
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(rows()).toBe(400);
    fireEvent.change(screen.getByLabelText("Search cookies"), { target: { value: "c1" } });
    fireEvent.change(screen.getByLabelText("Search cookies"), { target: { value: "" } });
    expect(rows()).toBe(200);
  });

  it("lists domains in alphabetical order and keeps each cookie under its domain", async () => {
    show([
      { ...cookies[0], name: "z", domain: "b.example.com" },
      { ...cookies[1], name: "y", domain: "a.example.com" },
      { ...cookies[2], name: "x", domain: "b.example.com" },
    ]);
    await waitFor(() => expect(rows()).toBe(3));
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["a.example.com", "b.example.com"]);
    const sections = [...document.querySelectorAll("section")];
    expect(sections[1].querySelectorAll("[aria-label^='Edit ']").length).toBe(2);
  });

  it("shows no 'Show more' for a small jar", async () => {
    show(cookies.slice(0, 5));
    await waitFor(() => expect(rows()).toBe(5));
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
    expect(screen.queryByText(/Showing/)).toBeNull();
  });
});
