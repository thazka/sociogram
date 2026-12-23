// One result of `<sociogram-search>`. Texts of the data become text nodes only.

import type { SearchRow } from "./search.js";
import type { SearchBoxSettings } from "./search-settings.js";
import { excerpt } from "./search-text.js";

export type ResultColumns = [name: string, title: string][] | undefined;

export function resultColumns(resultFields: SearchBoxSettings["resultFields"]): ResultColumns {
  if (resultFields === undefined) return undefined;
  return Array.isArray(resultFields)
    ? (resultFields as string[]).map((name) => [name, ""])
    : Object.entries(resultFields as Record<string, string>);
}

/** What to call a node: its label, else its first value. */
export function titleOf(row: SearchRow, columns: ResultColumns): string {
  const value = row["label"] ?? (columns === undefined ? Object.entries(row).find(([k]) => k !== "index")?.[1] : row[columns[0]?.[0] ?? ""]);
  return String(value ?? `Node ${row.index}`);
}

function marked(value: string, query: string, settings: SearchBoxSettings): DocumentFragment {
  const { caseSensitive, truncateLength, highlightMatch } = settings;
  const parts = excerpt(value, query, caseSensitive, truncateLength);
  const out = document.createDocumentFragment();
  if (highlightMatch && parts.match !== "") {
    const mark = document.createElement("mark");
    mark.setAttribute("part", "match");
    mark.textContent = parts.match;
    out.append(parts.before, mark, parts.after);
  } else {
    out.append(parts.before + parts.match + parts.after);
  }
  return out;
}

export function resultItem(row: SearchRow, query: string, id: string, settings: SearchBoxSettings): HTMLLIElement {
  const item = document.createElement("li");
  item.id = id;
  item.className = "option";
  item.setAttribute("part", "option");
  item.setAttribute("role", "option");
  item.setAttribute("aria-selected", "false");
  const custom = settings.renderResult?.(row, query);
  if (custom !== undefined) {
    item.append(custom); // a string becomes a text node
    return item;
  }
  const columns = resultColumns(settings.resultFields);
  if (columns === undefined) {
    item.append(marked(titleOf(row, columns), query, settings));
    return item;
  }
  for (const [name, title] of columns) {
    const line = document.createElement("div");
    line.className = "line";
    if (title !== "") {
      const head = document.createElement("span");
      head.className = "title";
      head.textContent = `${title}: `;
      line.append(head);
    }
    line.append(marked(String(row[name] ?? ""), query, settings));
    item.append(line);
  }
  return item;
}
