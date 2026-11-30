import type { QueryClient } from "@tanstack/react-query";
import { usePanelStore } from "@/core/stores/panelStore";
import { getResponsePanelPosition } from "@/core/stores/responsePanelPosition";

/** Open the response panel and activate the response tab. */
export async function showResponsePanel(queryClient: QueryClient) {
  const { setBottomActiveView, openBottomPanel, bottomPanelRef, openRightPanel } = usePanelStore.getState();

  if (getResponsePanelPosition() === "bottom") {
    // Bottom mode: always open bottom panel and switch to sidebar view
    setBottomActiveView("sidebar");
    openBottomPanel();
    bottomPanelRef?.current?.expand();
  } else {
    // Right mode: open the right panel
    openRightPanel();
  }

  // Activate the first (response) sidebar tab
  try {
    const tabs = await (window as any).electron?.sidebar?.getTabs?.("right");
    const firstTab = (tabs?.tabs as any[] | undefined)?.[0];
    if (firstTab) {
      await (window as any).electron?.sidebar?.activateTab?.("right", firstTab.id);
      queryClient.invalidateQueries({ queryKey: ["sidebar:tabs", "right"] });
    }
  } catch { /* best-effort */ }
}
