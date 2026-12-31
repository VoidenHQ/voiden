/* eslint-disable @typescript-eslint/no-explicit-any -- walks untyped request/ProseMirror JSON */
/**
 * Temporary per-send values.
 *
 * Lets a request send with a different header, param or body value without
 * editing the .void file. Values live in memory for the session, are keyed by
 * tab + request section, and can be discarded in one click or written back to
 * the document with Save to file.
 *
 * Treat this as the shared contract for ask-at-send variables (#719) too:
 * both produce values that stay out of the file on disk until saved.
 */

import type { Editor } from "@tiptap/core";
import { create } from "zustand";

export type TempOverrideKind =
  | "header"
  | "param"
  | "pathParam"
  | "bodyParam"
  | "body";

export interface TempOverride {
  kind: TempOverrideKind;
  /** Row key for tables; body block uid (or type#ordinal fallback) for body values. */
  key: string;
  value: string;
  /** Block type for body/bodyParam values (e.g. json_body, url-table, multipart-table). */
  nodeType?: string;
  /** 0-based position among enabled rows sharing `key`, so `?tag=a&tag=b` edits stay separate. */
  occurrence?: number;
}

export interface EditableValue {
  id: string;
  kind: TempOverrideKind;
  key: string;
  value: string;
  nodeType: string;
  label: string;
  occurrence: number;
}

const TABLE_KINDS: Partial<Record<TempOverrideKind, string>> = {
  header: "headers-table",
  param: "query-table",
  pathParam: "path-table",
};

const ROW_KINDS = new Set<TempOverrideKind>(["header", "param", "pathParam", "bodyParam"]);

const BODY_NODE_TYPES = new Set([
  "json_body",
  "xml_body",
  "yml_body",
  "html_body",
  "text_body",
]);

const BODY_LABELS: Record<string, string> = {
  json_body: "JSON body",
  xml_body: "XML body",
  yml_body: "YAML body",
  html_body: "HTML body",
  text_body: "Text body",
  "url-table": "Form body",
  "multipart-table": "Multipart body",
};

export const tempOverrideId = (override: Pick<TempOverride, "kind" | "key" | "nodeType" | "occurrence">): string => {
  const occurrence = override.occurrence ?? 0;
  if (override.kind === "bodyParam" || override.kind === "body") {
    return `${override.kind}:${override.nodeType ?? ""}:${override.key}#${occurrence}`;
  }
  return `${override.kind}:${override.key}#${occurrence}`;
};

/** Text of a JSON/ProseMirror node, including text nested in paragraphs/inline atoms. */
export function nodeText(node: any): string {
  if (!node) return "";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(nodeText).join("");
}

function tableRows(wrapper: any): any[] {
  const table = wrapper?.content?.find((n: any) => n?.type === "table");
  return Array.isArray(table?.content) ? table.content.filter((n: any) => n?.type === "tableRow") : [];
}

/** Index of the request section that contains `pos` in an editor document. */
export function sectionIndexAtPos(doc: { forEach: (fn: (node: any, offset: number) => void) => void } | null | undefined, pos: number): number {
  if (!doc || !Number.isFinite(pos)) return 0;
  let section = 0;
  doc.forEach((node, offset) => {
    if (node?.type?.name === "request-separator" && offset < pos) section++;
  });
  return section;
}

/** Top-level nodes belonging to one request section, skipping separator nodes. */
export function sectionNodes(doc: { content?: any[] } | null | undefined, sectionIndex: number): any[] {
  const nodes: any[] = [];
  let section = 0;
  for (const node of doc?.content ?? []) {
    if (node?.type === "request-separator") {
      section++;
      continue;
    }
    if (section === sectionIndex) nodes.push(node);
  }
  return nodes;
}

/** Stable key for a body block: its uid when present, else `${type}#${ordinal}`. */
export function bodyBlockKey(node: any, ordinal: number): string {
  return node?.attrs?.uid || `${node?.type}#${ordinal}`;
}

function rowHasFile(cell: any): boolean {
  if (cell?.attrs?.file) return true;
  if (!Array.isArray(cell?.content)) return false;
  return cell.content.some((child: any) =>
    child?.type === "fileLink" || (Array.isArray(child?.content) && child.content.some((c: any) => c?.type === "fileLink")),
  );
}

/**
 * The values a request section currently gets from its file, in the same
 * shape temporary overrides use. Disabled rows are not sent, so they are
 * omitted; multipart file rows are omitted because replacing the cell text
 * would drop the attachment.
 */
export function collectEditableValues(
  doc: any,
  sectionIndex = 0,
): EditableValue[] {
  const values: EditableValue[] = [];
  const occurrences = new Map<string, number>();
  let bodyOrdinal = 0;

  const nextOccurrence = (kind: TempOverrideKind, key: string, nodeType: string) => {
    const base = `${kind}:${nodeType}:${key}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    return occurrence;
  };

  for (const node of sectionNodes(doc, sectionIndex)) {
    const typeName = typeof node?.type === "string" ? node.type : node?.type?.name;
    if (!typeName) continue;

    for (const [kind, tableType] of Object.entries(TABLE_KINDS) as [TempOverrideKind, string][]) {
      if (typeName !== tableType) continue;
      for (const row of tableRows(node)) {
        if (row?.attrs?.disabled === true) continue;
        const cells = Array.isArray(row?.content) ? row.content : [];
        const key = nodeText(cells[0]).trim();
        const value = nodeText(cells[1]);
        if (!key || !value) continue;
        const occurrence = nextOccurrence(kind, key, typeName);
        values.push({
          id: tempOverrideId({ kind, key, nodeType: typeName, occurrence }),
          kind,
          key,
          value,
          nodeType: typeName,
          label: key,
          occurrence,
        });
      }
    }

    if (typeName === "url-table" || typeName === "multipart-table") {
      for (const row of tableRows(node)) {
        if (row?.attrs?.disabled === true) continue;
        const cells = Array.isArray(row?.content) ? row.content : [];
        const key = nodeText(cells[0]).trim();
        if (!key) continue;
        if (typeName === "multipart-table" && rowHasFile(cells[1])) continue;
        const value = nodeText(cells[1]);
        if (!value) continue;
        const occurrence = nextOccurrence("bodyParam", key, typeName);
        values.push({
          id: tempOverrideId({ kind: "bodyParam", key, nodeType: typeName, occurrence }),
          kind: "bodyParam",
          key,
          value,
          nodeType: typeName,
          label: `${BODY_LABELS[typeName] ?? typeName} · ${key}`,
          occurrence,
        });
      }
    }

    if (BODY_NODE_TYPES.has(typeName)) {
      const blockKey = bodyBlockKey(node, bodyOrdinal);
      bodyOrdinal++;
      if (typeof node?.attrs?.body !== "string") continue;
      values.push({
        id: tempOverrideId({ kind: "body", key: blockKey, nodeType: typeName }),
        kind: "body",
        key: blockKey,
        value: node.attrs.body,
        nodeType: typeName,
        label: BODY_LABELS[typeName] ?? typeName,
        occurrence: 0,
      });
    }
  }
  return values;
}

function upsertRow(request: any, listKey: string, override: TempOverride, caseInsensitive: boolean): void {
  if (!Array.isArray(request[listKey])) request[listKey] = [];
  const rows = request[listKey] as any[];
  const sameKey = (k: unknown) => {
    const a = String(k ?? "");
    const b = override.key;
    return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  };
  const occurrence = override.occurrence ?? 0;
  let seen = 0;
  const index = rows.findIndex((row) => {
    if (!row || !sameKey(row.key)) return false;
    if (seen === occurrence) return true;
    seen++;
    return false;
  });
  if (index >= 0) {
    rows[index] = { ...rows[index], value: override.value, enabled: true };
    return;
  }
  rows.push(
    override.kind === "bodyParam"
      ? { key: override.key, value: override.value, type: "text", enabled: true, omitIfUnresolved: false }
      : { key: override.key, value: override.value, enabled: true, omitIfUnresolved: false },
  );
}

/**
 * Applies temporary overrides to a built request in place, right after the
 * plugin handlers have built it. Values still go through {{env}} / {{data}} /
 * {{process}} resolution afterwards like any other request value.
 */
export function applyTempOverrides(request: any, overrides: TempOverride[] | undefined): void {
  if (!request || !overrides?.length) return;
  for (const override of overrides) {
    if (override.kind === "body") {
      request.body = override.value;
      continue;
    }
    if (!ROW_KINDS.has(override.kind)) continue;
    switch (override.kind) {
      case "header":
        upsertRow(request, "headers", override, true);
        break;
      case "param":
        upsertRow(request, "params", override, false);
        break;
      case "pathParam":
        upsertRow(request, "path_params", override, false);
        break;
      case "bodyParam":
        upsertRow(request, "body_params", override, false);
        break;
    }
  }
}

/**
 * Writes temporary overrides into the editor document (not the file — the
 * caller saves the file afterwards). Only the targeted section is touched.
 * Returns true if the document changed.
 */
export function saveOverridesToDocument(editor: Editor, sectionIndex: number, overrides: TempOverride[]): boolean {
  if (!overrides.length) return false;
  const byId = new Map(overrides.map((o) => [tempOverrideId(o), o]));
  const { doc, schema } = editor.state;
  const edits: Array<{ pos: number; kind: "cell" | "body"; value: string }> = [];

  let section = 0;
  let bodyOrdinal = 0;
  const occurrences = new Map<string, number>();
  doc.forEach((node, offset) => {
    if (node.type.name === "request-separator") {
      section++;
      return;
    }
    if (section !== sectionIndex) return;

    const tableKind = (Object.keys(TABLE_KINDS) as TempOverrideKind[]).find(
      (kind) => TABLE_KINDS[kind] === node.type.name,
    );
    const isFormTable = node.type.name === "url-table" || node.type.name === "multipart-table";

    if (tableKind || isFormTable) {
      const table = node.firstChild;
      if (!table || table.type.name !== "table") return;
      const kind: TempOverrideKind = tableKind ?? "bodyParam";
      table.forEach((row, rowOffset) => {
        if (row.type.name !== "tableRow") return;
        if (row.attrs?.disabled === true) return;
        const rowPos = offset + 1 + 1 + rowOffset;
        const key = nodeText(row.child(0)?.toJSON()).trim();
        const valueCell = row.child(1);
        const valueText = nodeText(valueCell?.toJSON());
        if (!key || !valueText) return;
        if (node.type.name === "multipart-table" && rowHasFile(valueCell?.toJSON())) return;
        const base = `${kind}:${node.type.name}:${key}`;
        const occurrence = occurrences.get(base) ?? 0;
        occurrences.set(base, occurrence + 1);
        const override = byId.get(
          tempOverrideId({ kind, key, nodeType: node.type.name, occurrence }),
        );
        if (!override) return;
        let cellOffset = 0;
        row.forEach((cell, _off, cellIndex) => {
          if (cellIndex === 1) {
            if (nodeText(cell.toJSON()) !== override.value) {
              edits.push({ pos: rowPos + 1 + cellOffset, kind: "cell", value: override.value });
            }
          }
          cellOffset += cell.nodeSize;
        });
      });
      return;
    }

    if (BODY_NODE_TYPES.has(node.type.name)) {
      const key = bodyBlockKey({ type: node.type.name, attrs: node.attrs }, bodyOrdinal);
      bodyOrdinal++;
      const override = byId.get(tempOverrideId({ kind: "body", key, nodeType: node.type.name }));
      if (override && node.attrs.body !== override.value) {
        edits.push({ pos: offset, kind: "body", value: override.value });
      }
    }
  });

  if (!edits.length) return false;
  // Descending positions so earlier replacements don't shift later ones.
  edits.sort((a, b) => b.pos - a.pos);

  let tr = editor.state.tr;
  for (const edit of edits) {
    const node = tr.doc.nodeAt(edit.pos);
    if (!node) continue;
    if (edit.kind === "cell") {
      if (node.type.name !== "tableCell" && node.type.name !== "tableHeader") continue;
      const paragraph = schema.nodes.paragraph.create(null, edit.value ? schema.text(edit.value) : undefined);
      tr = tr.replaceWith(edit.pos + 1, edit.pos + node.nodeSize - 1, paragraph);
    } else {
      tr = tr.setNodeMarkup(edit.pos, undefined, { ...node.attrs, body: edit.value });
    }
  }
  editor.view.dispatch(tr);
  return true;
}

interface TempValuesState {
  /** tabId → sectionId → override id → override */
  byTab: Record<string, Record<string, Record<string, TempOverride>>>;
  setOverride: (tabId: string, sectionId: string, override: TempOverride) => void;
  removeOverride: (tabId: string, sectionId: string, id: string) => void;
  clearSection: (tabId: string, sectionId: string) => void;
}

export const useTempValuesStore = create<TempValuesState>((set) => ({
  byTab: {},
  setOverride: (tabId, sectionId, override) =>
    set((state) => {
      const id = tempOverrideId(override);
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...(state.byTab[tabId] ?? {}),
            [sectionId]: {
              ...(state.byTab[tabId]?.[sectionId] ?? {}),
              [id]: override,
            },
          },
        },
      };
    }),
  removeOverride: (tabId, sectionId, id) =>
    set((state) => {
      const tab = state.byTab[tabId];
      const section = tab?.[sectionId];
      if (!section || !(id in section)) return state;
      const nextSection = { ...section };
      delete nextSection[id];
      const nextTab = { ...tab, [sectionId]: nextSection };
      if (Object.keys(nextSection).length === 0) delete nextTab[sectionId];
      const nextByTab = { ...state.byTab, [tabId]: nextTab };
      if (Object.keys(nextTab).length === 0) delete nextByTab[tabId];
      return { byTab: nextByTab };
    }),
  clearSection: (tabId, sectionId) =>
    set((state) => {
      const tab = state.byTab[tabId];
      if (!tab || !(sectionId in tab)) return state;
      const nextTab = { ...tab };
      delete nextTab[sectionId];
      const nextByTab = { ...state.byTab, [tabId]: nextTab };
      if (Object.keys(nextTab).length === 0) delete nextByTab[tabId];
      return { byTab: nextByTab };
    }),
}));

export function getTempOverrides(tabId: string, sectionId: string): TempOverride[] {
  const section = useTempValuesStore.getState().byTab[tabId]?.[sectionId];
  return section ? Object.values(section) : [];
}
