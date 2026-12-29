import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }));
vi.mock("@/core/components/ui/sonner", () => ({ toast }));

import { dropExternalFile } from "../dropExternalFile";

const file = { name: "login.void", arrayBuffer: async () => new ArrayBuffer(3) } as File;
const drop = vi.fn();

describe("dropExternalFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as any).electron = { files: { drop } };
  });

  it("throws when the file could not be written", async () => {
    drop.mockResolvedValue({ success: false, exists: false, error: "EACCES" });
    await expect(dropExternalFile("/project", file, vi.fn())).rejects.toThrow("EACCES");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("asks before replacing a file with the same name", async () => {
    const onReplaced = vi.fn();
    drop.mockResolvedValueOnce({ success: false, exists: true, error: "EEXIST" });
    await dropExternalFile("/project", file, onReplaced);
    expect(drop).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(onReplaced).not.toHaveBeenCalled();

    drop.mockResolvedValueOnce({ success: true });
    await toast.warning.mock.calls[0][1].action.onClick();
    expect(drop).toHaveBeenLastCalledWith("/project", "login.void", expect.any(Uint8Array), true);
    expect(onReplaced).toHaveBeenCalledTimes(1);
  });

  it("says so when replacing fails", async () => {
    drop.mockResolvedValueOnce({ success: false, exists: true, error: "EEXIST" });
    await dropExternalFile("/project", file, vi.fn());
    drop.mockResolvedValueOnce({ success: false, exists: false, error: "EISDIR" });
    await toast.warning.mock.calls[0][1].action.onClick();
    expect(toast.error).toHaveBeenCalledWith("Replace failed", { description: "EISDIR" });
  });
});
