import { useElectronEvent } from "@/core/providers";
import { loadThemeById } from "@/utils/themeLoader";
import { useEffect, useMemo, useRef, useState } from "react";

// Valid font families from SettingsScreen
export const SYSTEM_DEFAULT_FONT = "System Default";
// Mirrors the default --font-family-base stack in styles.css. Bundled Inter
// (see the "Inter (Font Family option)" @font-face) with the real macOS
// monospace stack as fallback in case the Inter webfont fails to load.
export const SYSTEM_DEFAULT_MONO_STACK = '"Inter", "SF Mono", Monaco, Menlo, Courier, monospace';
// Terminal-only fallback for "System Default" — deliberately excludes Inter.
// A terminal renders in a fixed-width character grid; forcing a proportional
// font into that grid breaks column alignment (ls output, box-drawing chars,
// progress bars, etc). The code editor can tolerate a proportional font,
// a terminal fundamentally can't.
export const TERMINAL_DEFAULT_MONO_STACK = '"SF Mono", Monaco, Menlo, Courier, monospace';
// Single source of truth — SettingsScreen.tsx imports this instead of keeping
// its own copy, so the dropdown options and the persisted-value validator
// below can never drift out of sync with each other.
export const VALID_FONT_FAMILIES = [
  SYSTEM_DEFAULT_FONT,
  "Inconsolata",
  "Geist Mono",
  "JetBrains Mono",
  "Fira Code",
  "Inter"
];
// Entries in VALID_FONT_FAMILIES that are proportional rather than monospace.
// "Inter" can be picked directly from the Font family dropdown (not just via
// System Default), but it hits the same terminal-grid problem described above
// — the terminal must fall back to TERMINAL_DEFAULT_MONO_STACK for these too.
export const PROPORTIONAL_FONT_FAMILIES = ["Inter"];

// Validation ranges
const FONT_SIZE_MIN = 10;
const FONT_SIZE_MAX = 20;
const UI_FONT_SIZE_MIN = 10;
const UI_FONT_SIZE_MAX = 16;
const AUTO_SAVE_DELAY_MIN = 0;
const AUTO_SAVE_DELAY_MAX = 1800;
const CODE_BLOCK_MAX_LINES_MIN = 25;
const CODE_BLOCK_MAX_LINES_MAX = 500;
const DEFAULT_PROJECT_DIRECTORY = "Voiden";
const CONTENT_WIDTH_MIN = 600;
const CONTENT_WIDTH_MAX = 1400;

// Validation function
function validateSettings(settings: UserSettings): UserSettings {
  const validated = { ...settings };

  // Validate font size
  if (typeof validated.appearance.font_size !== 'number' ||
    validated.appearance.font_size < FONT_SIZE_MIN ||
    validated.appearance.font_size > FONT_SIZE_MAX) {
    validated.appearance.font_size = 14; // Default fallback
  }

  // Validate font family
  if (!validated.appearance.font_family ||
    !VALID_FONT_FAMILIES.includes(validated.appearance.font_family)) {
    validated.appearance.font_family = SYSTEM_DEFAULT_FONT; // Default fallback
  }

  // Validate UI font size
  if (typeof validated.appearance.ui_font_size !== 'number' ||
    validated.appearance.ui_font_size < UI_FONT_SIZE_MIN ||
    validated.appearance.ui_font_size > UI_FONT_SIZE_MAX) {
    validated.appearance.ui_font_size = 13; // Default fallback
  }

  // Validate content width (0 = no limit)
  if (typeof validated.appearance.content_width !== 'number' ||
    (validated.appearance.content_width !== 0 &&
      (validated.appearance.content_width < CONTENT_WIDTH_MIN ||
        validated.appearance.content_width > CONTENT_WIDTH_MAX))) {
    validated.appearance.content_width = 860; // Default fallback
  }

  // Validate separator alignment
  if (!validated.appearance.separator_alignment ||
    !["left", "center", "right"].includes(validated.appearance.separator_alignment)) {
    validated.appearance.separator_alignment = "center"; // Default fallback
  }

  // Validate response panel position
  if (!validated.appearance.response_panel_position ||
    !["right", "bottom"].includes(validated.appearance.response_panel_position)) {
    validated.appearance.response_panel_position = "right"; // Default fallback
  }

  // Validate auto save delay
  if (validated.editor.auto_save) {
    if (typeof validated.editor.auto_save_delay !== 'number' ||
      validated.editor.auto_save_delay < AUTO_SAVE_DELAY_MIN ||
      validated.editor.auto_save_delay > AUTO_SAVE_DELAY_MAX) {
      validated.editor.auto_save_delay = 5; // Default fallback
    }
  }

  // Validate code block max lines (0 = unlimited)
  if (
    typeof validated.editor.code_block_max_lines !== 'number' ||
    (validated.editor.code_block_max_lines !== 0 &&
      (validated.editor.code_block_max_lines < CODE_BLOCK_MAX_LINES_MIN ||
        validated.editor.code_block_max_lines > CODE_BLOCK_MAX_LINES_MAX))
  ) {
    validated.editor.code_block_max_lines = 50;
  }

  if (typeof validated.editor.pending_tabs !== 'boolean') {
    validated.editor.pending_tabs = false;
  }

  if (typeof validated.editor.vim_mode !== 'boolean') {
    validated.editor.vim_mode = false;
  }

  // Validate request timeout
  if (typeof validated.requests?.timeout !== 'number' || validated.requests.timeout < 0) {
    if (!validated.requests) {
      (validated as any).requests = { disable_tls_verification: false, timeout: 300 };
    } else {
      validated.requests.timeout = 300;
    }
  }

  // Validate proxy settings
  if (!validated.proxy) {
    validated.proxy = {
      enabled: false,
      proxies: [],
    };
  }

  // Ensure proxy is an object with required fields
  if (typeof validated.proxy !== 'object') {
    validated.proxy = {
      enabled: false,
      proxies: [],
    };
  }

  // Ensure proxies is an array
  if (!Array.isArray(validated.proxy.proxies)) {
    validated.proxy.proxies = [];
  }

  // Validate each proxy config
  const beforeValidation = validated.proxy.proxies.length;
  validated.proxy.proxies = validated.proxy.proxies.filter((proxy: any) => {
    // Basic validation
    const basicValid = (
      proxy &&
      typeof proxy.id === 'string' &&
      typeof proxy.name === 'string' &&
      typeof proxy.host === 'string' &&
      typeof proxy.port === 'number' &&
      proxy.port > 0 &&
      proxy.port <= 65535 &&
      typeof proxy.auth === 'boolean'
    );

    if (!basicValid) {
      return false;
    }

    // Validate optional fields if present
    if (proxy.username !== undefined && typeof proxy.username !== 'string') {
      return false;
    }

    if (proxy.password !== undefined && typeof proxy.password !== 'string') {
      return false;
    }

    if (proxy.excludedDomains !== undefined) {
      if (!Array.isArray(proxy.excludedDomains)) {
        return false;
      }
      for (const domain of proxy.excludedDomains) {
        if (typeof domain !== 'string') {
          return false;
        }
      }
    }

    return true;
  });
  const afterValidation = validated.proxy.proxies.length;
  if (beforeValidation !== afterValidation) {
  }

  // Validate activeProxyId exists in proxies array
  if (validated.proxy.activeProxyId) {
    const activeExists = validated.proxy.proxies.some(
      (p: ProxyConfig) => p.id === validated.proxy.activeProxyId
    );
    if (!activeExists) {
      delete validated.proxy.activeProxyId;
    }
  }

  // Validate terminal settings
  if (!validated.terminal) {
    validated.terminal = {
      use_nerd_font: false,
      nerd_font_installed: false,
    };
  }

  if (typeof validated.terminal.use_nerd_font !== 'boolean') {
    validated.terminal.use_nerd_font = false;
  }

  if (typeof validated.terminal.nerd_font_installed !== 'boolean') {
    validated.terminal.nerd_font_installed = false;
  }

  if (typeof validated.terminal.default_shell !== 'string') {
    validated.terminal.default_shell = '';
  }

  // Validate update settings
  if (!validated.updates) {
    validated.updates = {
      channel: "stable",
    };
  }

  if (validated.updates.channel !== "stable" && validated.updates.channel !== "early-access") {
    validated.updates.channel = "stable";
  }

  if (!validated.cli) {
    validated.cli = {
      installed: false,
    };
  }

  if (typeof validated.cli.installed !== "boolean") {
    validated.cli.installed = false;
  }

  if (!validated.projects) {
    validated.projects = {
      default_directory: DEFAULT_PROJECT_DIRECTORY,
    };
  }

  if (typeof validated.projects.default_directory !== "string" || validated.projects.default_directory.trim() === "") {
    validated.projects.default_directory = DEFAULT_PROJECT_DIRECTORY;
  }

  // Validate history settings
  if (!validated.history) {
    validated.history = { enabled: false, retention_days: 2 };
  }

  if (typeof validated.history.enabled !== 'boolean') {
    validated.history.enabled = false;
  }

  if (
    typeof validated.history.retention_days !== 'number' ||
    validated.history.retention_days < 1 ||
    validated.history.retention_days > 90
  ) {
    validated.history.retention_days = 2;
  }

  if (!validated.developer) {
    validated.developer = { system_log: false };
  }

  if (typeof validated.developer.system_log !== 'boolean') {
    validated.developer.system_log = false;
  }

  return validated;
}

export type ProxyConfig = {
  id: string;
  name: string;
  host: string;
  port: number;
  auth: boolean;
  username?: string;
  password?: string;
  excludedDomains?: string[]; // Domains to bypass proxy (e.g., localhost, 127.0.0.1)
};

export type UserSettings = {
  appearance: {
    theme?: string;
    font_size: number;
    font_family: string;
    ui_font_size: number;
    cursor_type: "text" | "default" | "pointer";
    code_wrap: boolean;
    content_width: number; // px, max width for document content area
    separator_alignment: "left" | "center" | "right";
    response_panel_position: "right" | "bottom";
  };
  editor: {
    auto_save: boolean;
    auto_save_delay: number; // seconds
    code_block_max_lines: number; // 0 = unlimited
    block_overview: boolean;
    pending_tabs: boolean;
    vim_mode: boolean;
  };
  requests: {
    disable_tls_verification: boolean;
    timeout: number; // seconds, 0 = no limit
  };
  proxy: {
    enabled: boolean;
    proxies: ProxyConfig[];
    activeProxyId?: string;
  };
  terminal: {
    use_nerd_font: boolean;
    nerd_font_installed: boolean;
    /** Shell for new terminals: a detected profile id, an absolute path, or "" for automatic. */
    default_shell?: string;
  };
  updates: {
    channel: "stable" | "early-access";
  };
  skills?: {
    claude: boolean;
    codex: boolean;
  };
  cli: {
    installed: boolean;
  };
  projects: {
    default_directory: string;
  };
  startup?: {
    /** Which windows to reopen when Voiden is launched (default: "all") */
    restore_windows?: "all" | "last" | "none";
  };
  history?: {
    /** Whether request history recording is enabled (default: false) */
    enabled: boolean;
    /** How many days to retain history entries (1–7, default: 2) */
    retention_days: number;
  };
  developer?: {
    /** Show the System Log tab (default: false) */
    system_log: boolean;
  };
};

function useDebounced(fn: (...a: any[]) => void, ms: number) {
  const t = useRef<any>();
  return (...a: any[]) => {
    clearTimeout(t.current);
    t.current = setTimeout(() => fn(...a), ms);
  };
}

export function useSettings() {
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (settings?.appearance?.font_size) {
      document.documentElement.style.setProperty(
        "--font-size-base",
        `${settings.appearance.font_size}px`
      );
    }
  }, [settings?.appearance?.font_size]);

  useEffect(() => {
    if (settings?.appearance?.font_family) {
      const cssFont = settings.appearance.font_family === SYSTEM_DEFAULT_FONT
        ? SYSTEM_DEFAULT_MONO_STACK
        : `"${settings.appearance.font_family}", monospace`;
      document.documentElement.style.setProperty("--font-family-base", cssFont);
      document.documentElement.style.setProperty("--font-family-mono", cssFont);
    }
  }, [settings?.appearance?.font_family]);

  useEffect(() => {
    if (settings?.appearance?.ui_font_size) {
      document.documentElement.style.setProperty(
        "--font-size-ui",
        `${settings.appearance.ui_font_size}px`
      );
    }
  }, [settings?.appearance?.ui_font_size]);

  useEffect(() => {
    const width = settings?.appearance?.content_width;
    if (width != null) {
      document.documentElement.style.setProperty(
        "--prose-max-width",
        width === 0 ? "100%" : `${width}px`
      );
    }
  }, [settings?.appearance?.content_width]);

  // Drives where the width-capped content column sits horizontally —
  // consumed by any width-capped editor surface (VoidenEditor, CodeEditor,
  // markdown preview) via margin-left/margin-right, same left/center/right
  // value as the request-separator label alignment.
  useEffect(() => {
    const alignment = settings?.appearance?.separator_alignment;
    if (alignment) {
      document.documentElement.style.setProperty("--content-align-ml", alignment === "left" ? "0" : "auto");
      document.documentElement.style.setProperty("--content-align-mr", alignment === "right" ? "0" : "auto");
    }
  }, [settings?.appearance?.separator_alignment]);

  useEffect(() => {
    let cancelled = false;
    window.electron?.userSettings.get().then((s) => {
      if (!cancelled) {
        const validatedSettings = validateSettings(s);
        setSettings(validatedSettings);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveImmediate = async (patch: Partial<UserSettings>) => {
    // Deep merge patch with current settings
    const currentSettings = settings || {} as UserSettings;
    const mergedSettings = {
      ...currentSettings,
      appearance: { ...currentSettings.appearance, ...patch.appearance },
      editor: { ...currentSettings.editor, ...patch.editor },
      requests: { ...currentSettings.requests, ...patch.requests },
      proxy: { ...currentSettings.proxy, ...patch.proxy },
      terminal: { ...currentSettings.terminal, ...patch.terminal },
      updates: { ...currentSettings.updates, ...patch.updates },
      skills: { ...currentSettings.skills, ...patch.skills },
      cli: { ...currentSettings.cli, ...patch.cli },
      projects: { ...currentSettings.projects, ...patch.projects },
      startup: { ...currentSettings.startup, ...patch.startup },
      history: { ...currentSettings.history, ...patch.history },
      developer: { ...currentSettings.developer, ...patch.developer },
    };
    const validatedSettings = validateSettings(mergedSettings as UserSettings);

    const next = await window.electron?.userSettings.set(validatedSettings);
    setSettings(next);
  };

  const save = useDebounced(saveImmediate, 250);

  const reset = async () => {
    const next = await window.electron?.userSettings.reset();
    setSettings(next);
  };

  useElectronEvent("settings:changed", async () => {
    const settings: UserSettings = await window.electron?.userSettings.get()
    const validatedSettings = validateSettings(settings);
    setSettings(validatedSettings);
    if (settings && settings.appearance && settings.appearance.theme) {
      await loadThemeById(settings.appearance.theme);
    }
  });

  const onChange = (callback?: (next: UserSettings) => void) => {
    const off = window.electron?.userSettings.onChange((raw: UserSettings) => {
      const validated = validateSettings(raw);
      setSettings(validated);
      callback?.(validated);
    });
    return typeof off === "function" ? off : () => { };
  };

  return { settings, loading, save, saveImmediate, reset, setSettings, onChange };
}
