import { toast } from "@/core/components/ui/sonner";

/**
 * Copies a file dropped from outside the app into a project folder.
 * If the folder already has a file with that name, it is kept and the user can choose to replace it.
 * @param onReplaced - Called after the user replaced the existing file
 * @throws If the file could not be written
 */
export async function dropExternalFile(targetPath: string, file: File, onReplaced: () => Promise<void> | void): Promise<void> {
  const data = new Uint8Array(await file.arrayBuffer());
  const result = await window.electron?.files.drop(targetPath, file.name, data);
  if (result?.success) return;
  if (!result?.exists) throw new Error(result?.error || `Failed to upload ${file.name}`);

  toast.warning(`"${file.name}" already exists`, {
    description: "A file with this name already exists in the target folder.",
    action: {
      label: "Replace",
      onClick: async () => {
        const replaced = await window.electron?.files.drop(targetPath, file.name, data, true);
        if (replaced?.success) {
          await onReplaced();
        } else {
          toast.error("Replace failed", { description: replaced?.error ?? "Unknown error" });
        }
      },
    },
  });
}
