import type { QueryClient } from "@tanstack/react-query";

/** Reloads the content of every open tab that shows a file. */
export function invalidateAllPanelTabContent(queryClient: QueryClient) {
  for (const panelId of ["main", "right"]) {
    const panelTabs = queryClient.getQueryData<{ tabs: { id: string; source: string | null }[]; activeTabId: string }>(["panel:tabs", panelId]);
    for (const tab of panelTabs?.tabs ?? []) {
      if (tab.source) {
        queryClient.invalidateQueries({ queryKey: ["tab:content", panelId, tab.id] });
      }
    }
  }
}
