import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { collectAskVariableNames } from "@/core/request-engine/askAtSend";
import { resolveAskAtSendDialog, useAskAtSendStore } from "@/core/request-engine/askAtSendStore";
import { AskAtSendDialog } from "@/core/request-engine/components/AskAtSendDialog";

describe("collectAskVariableNames", () => {
  it("finds each distinct {{?name}} once across strings, arrays and objects", () => {
    const names = collectAskVariableNames({
      url: "https://example.com/users/{{?userId}}?code={{ ?otp }}",
      headers: [{ key: "Authorization", value: "Bearer {{?token}}" }],
      body: JSON.stringify({ otp: "{{?otp}}", userId: "{{?userId}}" }),
    });

    expect(names).toEqual(["userId", "otp", "token"]);
  });

  it("ignores plain variables and faker placeholders", () => {
    expect(collectAskVariableNames("{{HOST}} {{process.id}} {{$faker.uuid}}")).toEqual([]);
  });

  it("leaves ordinary values alone", () => {
    expect(collectAskVariableNames({ url: "https://example.com", n: 1, ok: true, empty: null })).toEqual([]);
  });
});

describe("AskAtSendDialog", () => {
  afterEach(() => {
    cleanup();
    useAskAtSendStore.setState({ request: null, lastValues: {} });
  });

  const prompt = (names: string[], prefill: Record<string, string> = {}) =>
    new Promise<Record<string, string> | null>((resolve) => {
      act(() => useAskAtSendStore.setState({ request: { names, prefill, resolve } }));
    });

  it("asks for every name and resolves the entered values", async () => {
    render(createElement(AskAtSendDialog));
    const pending = prompt(["otp", "userId"]);
    await screen.findByText("Values for this send");

    fireEvent.change(screen.getByLabelText("otp"), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText("userId"), { target: { value: "u-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await expect(pending).resolves.toEqual({ otp: "123456", userId: "u-7" });
    expect(useAskAtSendStore.getState().lastValues).toMatchObject({ otp: "123456", userId: "u-7" });
  });

  it("remembers last values to prefill the next prompt", async () => {
    useAskAtSendStore.setState({ lastValues: { otp: "old-otp" } });
    render(createElement(AskAtSendDialog));
    const pending = prompt(["otp"], { otp: "old-otp" });

    await waitFor(() => expect((screen.getByLabelText("otp") as HTMLInputElement).value).toBe("old-otp"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(pending).resolves.toBeNull();
  });

  it("resolves null when the dialog is dismissed", async () => {
    render(createElement(AskAtSendDialog));
    const pending = prompt(["otp"]);
    await screen.findByText("Values for this send");
    act(() => resolveAskAtSendDialog(null));
    await expect(pending).resolves.toBeNull();
  });
});
