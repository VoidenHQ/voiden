type TabType = "document" | "terminal" | "settings" | "extensionDetails" | "custom" | "welcome" | "changelog" | "logs" | "projectSetup";

interface Meta {
  customTabKey?: string;
  extensionId?: string; // Which extension this tab is linked to
  shell?: string; // Terminal tabs: the shell chosen from the new-terminal menu (profile id or path)
}

export interface Tab {
  id: string;
  type: TabType|string;
  title: string;
  source: string | null;
  // For an unsaved tab: the file whose folder .env values its variables use (a replayed request)
  variablesFrom?: string;
  directory?: string | null;
  // Meta information for extension tabs
  meta?: Meta;
  // If true, this tab was opened via single-click and will be replaced by the next single-clicked file
  pending?: boolean;
}

interface Panel {
  id: string;
  type: "panel";
  tabs: Tab[];
  activeTabId: string;
}

interface PanelGroup {
  id: string;
  type: "group";
  children: Panel[];
}

export type PanelElement = Panel | PanelGroup;

interface LayoutState {
  layout: PanelElement;
  activeEnv?: string;
  activeProfile?: string;
  hidden?:boolean
  /** Repo the Source Control panel works on, when it isn't the project root. */
  selectedGitRepo?: string;
}

export interface ExtensionData {
  id: string;
  type: "core" | "community";
  name: string;
  description: string;
  author: string;
  version: string;
  enabled: boolean;
  readme: string;
  repo?: string;
  icon?: string;
  voidenVersion?: string;
  bundled?: boolean;
  installedPath?: string;
  capabilities?: any; // capabilities from manifest
  features?: string[]; // features from manifest
  dependencies?: any; // dependencies from manifest
  mainProcess?: boolean; // whether this extension has a main-process entry point
  isLocallyAvailable?: boolean; // core extensions only: true if a local bundle exists (bundled or OTA-cached)
  permissions?: string[];
  incompatibleLatestVersion?: string; // community only: a newer version exists but requires a newer Voiden
  requiredVoidenVersion?: string; // community only: the voidenVersion constraint blocking the update
}

// SIDEBAR PANELS LOGIC
// define sidebar tab types – these are the minimal bits that go in left/right sidebars
type SidebarTabType = "fileExplorer" | "settings" | "extensionBrowser" | "responsePanel" | "history" | "custom";

// a sidebar tab holds just enough info so the ui can render the appropriate icon/view,
// while extension-specific info is carried in meta (like extension id, view key, etc.)
export interface SidebarTab {
  id: string;
  type: SidebarTabType;
  meta?: Meta;
}

// a sidebar panel is just a list of tabs and an active tab indicator;
// typically, these sidebars are fixed, so rearranging/hiding them is optional
interface SidebarPanel {
  activeTabId: string;
  tabs: SidebarTab[];
}

// now, the sidebars state can be defined separately from the workspace state:
export interface SidebarsState {
  left: SidebarPanel;
  right: SidebarPanel;
}

export interface AppSettings {
  theme: "light" | "dark";
}

export interface AppState {
  id:number|null,
  activeDirectory: string | null;
  onboarding: boolean;
  directories: Record<string, LayoutState>;
  unsaved: LayoutState;
  sidebars: SidebarsState;
  showOnboarding: boolean;
  extensions: ExtensionData[];
}
