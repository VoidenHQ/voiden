import React from "react";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/core/components/ui/alert-dialog";
import { useActivateSidebarTab } from "@/core/layout/hooks/useSidebar";
import { useGetExtensions } from "../hooks";
import { useRemovalBlockedStore } from "../removalBlockedStore";

// Same theme-token styling as DisableMcpDialog / UnsavedChangesDialog (alert-dialog.tsx's own defaults use unwired shadcn tokens).
const cancelClass = "rounded-md border border-border bg-transparent px-3 py-1.5 text-sm text-text hover:bg-active/50 mt-2 sm:mt-0";
const primaryClass = "rounded-md bg-button-primary px-3 py-1.5 text-sm font-medium text-bg hover:bg-button-primary-hover";

/**
 * Best effort: find the plugin's sidebar tab and bring it to the front so the user can clean up.
 * Goes through the app's activate-tab hook, which also refreshes the sidebar (a bare IPC call would not).
 */
async function openPluginSidebar(
  extensionId: string,
  activate: (arg: { sidebarId: "left" | "right"; tabId: string }) => void,
) {
  const sidebar = (window as any).electron?.sidebar;
  if (!sidebar) return;
  for (const side of ["left", "right"] as const) {
    try {
      const tabs: any[] = (await sidebar.getTabs(side))?.tabs ?? [];
      const tab = tabs.find((t) => t?.meta?.extensionId === extensionId);
      if (tab) {
        activate({ sidebarId: side, tabId: tab.id });
        return;
      }
    } catch { /* try the other side */ }
  }
}

/** Shown when removing or disabling a plugin that still has live background work (e.g. scheduled APIs). */
export const RemovalBlockedDialog: React.FC = () => {
  const { block, dismiss } = useRemovalBlockedStore();
  const { data: extensions } = useGetExtensions();
  const activateTab = useActivateSidebarTab();
  if (!block) return null;

  const name = (extensions as any[] | undefined)?.find((e) => e.id === block.extensionId)?.name ?? "this plugin";
  const what = block.label ?? "background jobs";
  const verb = block.action === "disable" ? "disabling" : "removing";

  return (
    <AlertDialog open onOpenChange={(next: boolean) => { if (!next) dismiss(); }}>
      <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
      <AlertDialogContent className="max-w-sm bg-panel border border-border rounded-lg shadow-lg text-text">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-base text-text">
            <AlertTriangle size={15} style={{ color: "var(--icon-warning)" }} className="shrink-0" />
            Active {what}
          </AlertDialogTitle>
        </AlertDialogHeader>

        <div className="text-sm text-comment mb-1">
          You have {block.count} active {what}. They keep running on your computer even after {name} is gone,
          so delete or pause them before {verb} the plugin.
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel className={cancelClass} onClick={dismiss}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={primaryClass}
            onClick={() => { const id = block.extensionId; dismiss(); void openPluginSidebar(id, activateTab.mutate); }}
          >
            Open {name}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
