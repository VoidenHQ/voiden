import { app } from "electron";
import { joinSafeSegment } from "./safePath";
import fs from "fs/promises";
import path from "path";
import { AppState, AppSettings, PanelElement } from "src/shared/types";
import { windowManager } from "./windowManager";
import { isUsableState, repairState } from "./stateRepair";

const apiReadme = `# Voiden API Extension

## Overview

The **Voiden API Extension** provides a streamlined way for Voiden users to build and manage REST API calls through a set of configurable blocks. Each block corresponds to a component of an HTTP request, making it easier to define endpoints, headers, parameters, and body content without having to code everything from scratch. By combining these blocks, you can quickly set up and customize your API calls in a modular, low-code environment.

## Available Blocks & Usage

Below is a list of the blocks available in this extension, along with the commands used to insert them:

### 1. Endpoint

- **Slash Command**: \`/endpoint\`
- **Purpose**: Creates a block where you can add a base URL and select the request method (e.g., GET, POST, PUT, DELETE).
- **Usage**:
  1. Insert the block using the slash command.
  2. Specify the base URL (e.g., \`https://api.example.com/v1/resource\`).
  3. Select the request type.

### 2. Headers

- **Slash Command**: \`/headers\`
- **Purpose**: Creates a table where you can specify the headers for the request (e.g., \`Authorization\`, \`Content-Type\`).
- **Usage**:
  1. Insert the block using the slash command.
  2. Add rows for each header key-value pair.

### 3. Query Table

- **Slash Command**: \`/query\`
- **Purpose**: Creates a table where you can specify query parameters for the request.
- **Usage**:
  1. Insert the block using the slash command.
  2. Define each parameter name and value (e.g., \`page=2\`, \`sort=desc\`).
  3. These parameters will be appended to the endpoint URL.

### 4. Multipart Table

- **Slash Command**: \`/multipart\`
- **Purpose**: Creates a table where you can send files or shared files as multipart form-data.
- **Usage**:
  1. Insert the block using the slash command.
  2. For each row, specify the name of the field and the file to be sent.
  3. Ideal for file uploads or form submissions that require file data.

### 5. URL Table

- **Slash Command**: \`/urltable\`
- **Purpose**: Creates a table where you can send URL-encoded form data.
- **Usage**:
  1. Insert the block using the slash command.
  2. Define each key-value pair to be included in the request body as \`application/x-www-form-urlencoded\`.

### 6. JSON

- **Slash Command**: \`/json\`
- **Purpose**: Lets you specify the JSON body content for the request.
- **Usage**:
  1. Insert the block using the slash command.
  2. Enter valid JSON data (e.g., \`{"key": "value"}\`).

Once all blocks are configured, you can execute the request and get the response in response panel

---

## Feedback & Support

If you have any questions, feature requests, or need support, feel free to reach out through [email](mailto:hello@apyhub.com) or discord. We're always looking to improve the experience for everyone using the Voiden API Extension.`;

// Change the file paths as needed.
const SETTINGS_FILE = path.join(
  app.getPath("userData"),
  "voiden-settings.json",
);
const ONBOARDING_FILE = path.join(app.getPath("userData"), "onboarding.json");

/**
 * Load onboarding status from its dedicated file.
 * If the file doesn't exist (first launch), check whether any window-state
 * files already exist to distinguish a fresh install from an existing user.
 */
export async function loadOnboardingState(): Promise<boolean> {
  try {
    const data = await fs.readFile(ONBOARDING_FILE, "utf8");
    return JSON.parse(data).onboarding === true;
  } catch {
    // File missing — derive initial value from existing window states
    const stateDir = path.join(app.getPath("userData"), "window-states");
    let hasWindowState = false;
    try {
      const files = await fs.readdir(stateDir);
      hasWindowState = files.some((f) => f.endsWith(".json"));
    } catch {
      // Directory doesn't exist yet — truly fresh install
    }
    await saveOnboardingState(hasWindowState);
    return hasWindowState;
  }
}

export async function saveOnboardingState(value: boolean): Promise<void> {
  await fs.writeFile(ONBOARDING_FILE, JSON.stringify({ onboarding: value }), "utf8");
}
const AUTOSAVE_DIR = path.join(app.getPath("userData"), "autosave");

export async function loadState(skipDefault?: boolean): Promise<AppState> {
  try {
    const STATE_FILE = windowManager.getStateFilePath();
    const data = await fs.readFile(STATE_FILE, "utf8");
    const parsed: unknown = JSON.parse(data);

    // A window whose saved state lost its sidebars or layout would open blank
    // (#608). Rebuild it from the defaults, keeping the project it was on.
    if (!isUsableState(parsed)) {
      const defaults = await getDefaultState(skipDefault);
      const repaired = repairState(parsed, defaults, getDefaultLayout);
      repaired.id = windowManager.activeWindowId;
      repaired.onboarding = await loadOnboardingState();
      repaired.showOnboarding = false;
      await saveState(repaired);
      return repaired;
    }

    const state = parsed;
    state.onboarding = await loadOnboardingState();

    if (
      state.sidebars?.left &&
      !state.sidebars.left.tabs.some((tab) => tab.type === "gitSourceControl")
    ) {
      const gitSourceControlId = crypto.randomUUID();
      // Insert git tab after file explorer (index 1)
      state.sidebars.left.tabs.splice(1, 0, {
        id: gitSourceControlId,
        type: "gitSourceControl",
      });
      await saveState(state);
    }

    return state;
  } catch (err) {
    const defaultState = await getDefaultState(skipDefault);
    defaultState.id = windowManager.activeWindowId;
    defaultState.onboarding = await loadOnboardingState();
    await saveState(defaultState);
    return defaultState;
  }
}

export async function saveState(state: AppState, windowId?: string): Promise<void> {
  const STATE_FILE = windowManager.getStateFilePath(windowId);
  await fs.writeFile(STATE_FILE, JSON.stringify({ ...state }, null, 2), "utf8");
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const fileExists = await fs
      .access(SETTINGS_FILE)
      .then(() => true)
      .catch(() => false);

    if (!fileExists) {
      const defaultSettings = getDefaultSettings();
      await saveSettings(defaultSettings);
      return defaultSettings;
    }

    const data = await fs.readFile(SETTINGS_FILE, "utf8");
    return JSON.parse(data) as AppSettings;
  } catch (err) {
    const defaultSettings = getDefaultSettings();
    await saveSettings(defaultSettings);
    return defaultSettings;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2), "utf8");
}

async function getDefaultState(_skipDefault?: boolean): Promise<AppState> {
  const fileExplorerId = crypto.randomUUID();
  const gitSourceControlId = crypto.randomUUID();
  const extensionBrowserId = crypto.randomUUID();
  const responsePanelId = crypto.randomUUID();
  const historyPanelId = crypto.randomUUID();
  const globalHistoryPanelId = crypto.randomUUID();

  // Fresh first window: onboarding=false triggers the modal (!onboarding → show).
  // Subsequent windows: onboarding=true skips it (user already completed onboarding).
  const isFirstWindow = windowManager.getAllWindows().length === 0;
  return {
    id: null,
    activeDirectory: null,
    onboarding: !isFirstWindow,
    showOnboarding: isFirstWindow,
    directories: {},
    unsaved: {
      layout: {
        id: "group",
        type: "group",
        children: [
          {
            id: "main",
            type: "panel",
            tabs: [],
            activeTabId: null,
          },
          {
            id: "bottom",
            type: "panel",
            tabs: [],
            activeTabId: null,
          },
        ],
      },
      activeEnv: null,
    },
    sidebars: {
      left: {
        activeTabId: fileExplorerId,
        tabs: [
          {
            id: fileExplorerId,
            type: "fileExplorer",
          },
          {
            id: gitSourceControlId,
            type: "gitSourceControl",
          },
          {
            id: extensionBrowserId,
            type: "extensionBrowser",
          },
          {
            id: globalHistoryPanelId,
            type: "globalHistory",
          },
        ],
      },
      right: {
        activeTabId: responsePanelId,
        tabs: [
          {
            id: responsePanelId,
            type: "responsePanel",
          },
          {
            id: historyPanelId,
            type: "history",
          },
        ],
      },
    },
    extensions: [],
  };
}

function getDefaultSettings(): AppSettings {
  return {
    theme: "dark",
  };
}

export function getDefaultLayout() {
  return {
    id: "group",
    type: "group",
    children: [
      {
        id: "main",
        type: "panel",
        tabs: [],
        activeTabId: null,
      },
      {
        id: "bottom",
        type: "panel",
        tabs: [],
        activeTabId: null,
      },
    ],
  } as PanelElement;
}

export async function ensureAutosaveDir() {
  try {
    await fs.mkdir(AUTOSAVE_DIR, { recursive: true });
  } catch (err) {
  }
}

// Save unsaved file content to autosave directory
export async function saveAutosaveFile(
  tabId: string,
  content: string,
): Promise<void> {
  await ensureAutosaveDir();
  const filePath = joinSafeSegment(AUTOSAVE_DIR, tabId, ".json");
  await fs.writeFile(filePath, content, "utf8");
}

// Load autosaved file content
export async function loadAutosaveFile(tabId: string): Promise<string | null> {
  try {
    const filePath = joinSafeSegment(AUTOSAVE_DIR, tabId, ".json");
    const content = await fs.readFile(filePath, "utf8");
    return content;
  } catch (err) {
    return null;
  }
}

// Delete autosaved file
export async function deleteAutosaveFile(tabId: string): Promise<void> {
  try {
    const filePath = joinSafeSegment(AUTOSAVE_DIR, tabId, ".json");
    await fs.unlink(filePath);
  } catch (err) {
    // File doesn't exist or error deleting, ignore
  }
}

// Get all autosaved tab IDs
export async function getAutosavedTabIds(): Promise<string[]> {
  try {
    await ensureAutosaveDir();
    const files = await fs.readdir(AUTOSAVE_DIR);
    return files
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.replace(".json", ""));
  } catch (err) {
    return [];
  }
}

// Clean up autosaved files that are no longer in use
export async function cleanupAutosaveFiles(
  activeTabIds: Set<string>,
): Promise<void> {
  const autosavedIds = await getAutosavedTabIds();
  for (const tabId of autosavedIds) {
    if (!activeTabIds.has(tabId)) {
      await deleteAutosaveFile(tabId);
    }
  }
}
