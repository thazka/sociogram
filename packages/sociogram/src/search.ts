// Text search over per-node columns. Pure: no engine, no DOM. The scan runs in
// slices and gives the page a turn between them, so a large graph does not
// freeze it while someone types.

export type SearchMatch = "contains" | "startsWith" | "exact";
export type SearchOrder = "relevance" | "index";

/** Per-node columns by name, one entry per node. */
export type NodeData = Readonly<Record<string, ArrayLike<unknown>>>;

export interface FindOptions {
  /** Columns to look in. Default: all of them. */
  fields?: readonly string[];
  /** Where in a value the query has to be. Default `"contains"`. */
  match?: SearchMatch;
  /** Default `false`. */
  caseSensitive?: boolean;
  /** Most results. `searchNodes` defaults to 100, `findNodes` to all. */
  limit?: number;
  /** Matches to skip. Default `0`. */
  offset?: number;
  /**
   * `"relevance"` (default): whole value, then its start, then the start of a
   * word, then anywhere; equals in node order. `"index"`: node order.
   */
  orderBy?: SearchOrder;
  /** Give up on the search; it then rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Move the camera to what was found: one match is zoomed to (zoom `3` unless
   * given), several are fitted into the view, none leaves the camera alone.
   * The selection is not changed.
   */
  reveal?: boolean | { zoom?: number; duration?: number };
}

export interface SearchOptions extends FindOptions {
  /** Columns to put in the rows. Default: all of them. */
  returnFields?: readonly string[];
}

export interface SearchRow {
  /** The node. */
  index: number;
  [field: string]: unknown;
}

export interface SearchResult {
  rows: SearchRow[];
  /** Matches before `limit` and `offset`. */
  totalCount: number;
}

export interface Column {
  name: string;
  values: ArrayLike<unknown>;
}

const MATCHES: readonly string[] = ["contains", "startsWith", "exact"];
const ORDERS: readonly string[] = ["relevance", "index"];
const KEYS: readonly string[] = ["fields", "match", "caseSensitive", "limit", "offset", "orderBy", "signal", "reveal"];
/** A slice of the scan, in milliseconds, and how often the clock is read. */
const SLICE_MS = 8;
const CHECK_EVERY = 512;

/** Lower-cased texts of a column, kept until the data changes. */
export type TextCache = WeakMap<object, (string | undefined)[]>;

export interface SearchPlan {
  query: string;
  columns: Column[];
  match: SearchMatch;
  caseSensitive: boolean;
  limit: number;
  offset: number;
  orderBy: SearchOrder;
}

function count(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (value === Number.POSITIVE_INFINITY) return value;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a whole number of at least 0`);
  }
  return value;
}

export function pick(columns: readonly Column[], names: readonly string[] | undefined, what: string): Column[] {
  if (names === undefined) return [...columns];
  if (!Array.isArray(names)) throw new RangeError(`${what} must be a list of column names`);
  return names.map((name) => {
    const column = columns.find((c) => c.name === name);
    if (column === undefined) throw new RangeError(`${what} names "${String(name)}", which is not a column`);
    return column;
  });
}

/** Check the query and options against the columns. Throws `RangeError`. */
export function planSearch(query: string, options: SearchOptions, columns: readonly Column[], limit: number, rows: boolean): SearchPlan {
  if (typeof query !== "string") throw new RangeError("the search query must be a string");
  if (typeof options !== "object" || options === null) throw new RangeError("search options must be an object");
  for (const key of Object.keys(options)) {
    if (!KEYS.includes(key) && !(rows && key === "returnFields")) throw new RangeError(`unknown search option "${key}"`);
  }
  const match = options.match ?? "contains";
  if (!MATCHES.includes(match)) throw new RangeError(`match must be one of ${MATCHES.join(", ")}`);
  const orderBy = options.orderBy ?? "relevance";
  if (!ORDERS.includes(orderBy)) throw new RangeError(`orderBy must be one of ${ORDERS.join(", ")}`);
  return {
    query,
    columns: pick(columns, options.fields, "fields"),
    match,
    caseSensitive: options.caseSensitive === true,
    limit: count(options.limit, "limit", limit),
    offset: count(options.offset, "offset", 0),
    orderBy,
  };
}

/** A value as text, or `undefined` for one that never matches. */
export function textOf(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number" && Number.isNaN(value)) return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  return String(value).normalize("NFC");
}

const IN_WORD = /[\p{L}\p{M}\p{N}]$/u;

/** How well `value` matches: 0 whole, 1 start, 2 start of a word, 3 inside, -1 not at all. */
export function score(value: string, query: string): number {
  let at = value.indexOf(query);
  if (at < 0) return -1;
  if (at === 0) return value.length === query.length ? 0 : 1;
  for (; at >= 0; at = value.indexOf(query, at + 1)) {
    if (!IN_WORD.test(value.slice(Math.max(0, at - 2), at))) return 2;
  }
  return 3;
}

/** Give the page a turn. `setTimeout` alone waits 4 ms or more once nested. */
function turn(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === "undefined") {
      setTimeout(resolve, 0);
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/**
 * The matching nodes, ordered, and the number of them. `check` runs before every
 * slice and at the end; it throws to give the search up.
 */
export async function scan(plan: SearchPlan, nodes: number, cache: TextCache, check: () => void): Promise<{ indices: Uint32Array; totalCount: number }> {
  check();
  const none = { indices: new Uint32Array(0), totalCount: 0 };
  if (plan.query.trim() === "" || plan.columns.length === 0) return none;
  const { caseSensitive } = plan;
  const normalized = plan.query.normalize("NFC");
  const query = caseSensitive ? normalized : normalized.toLowerCase();
  const best = plan.match === "exact" ? 0 : plan.match === "startsWith" ? 1 : 3;
  const sources = plan.columns.map(({ values }) => {
    if (caseSensitive) return { values, texts: undefined };
    let texts = cache.get(values);
    if (texts === undefined) cache.set(values, (texts = []));
    return { values, texts };
  });
  // One bucket per score keeps node order inside each without sorting.
  const buckets: number[][] = [[], [], [], []];
  let sliceStart = performance.now();
  for (let i = 0; i < nodes; i++) {
    if (i % CHECK_EVERY === 0 && performance.now() - sliceStart >= SLICE_MS) {
      await turn();
      check();
      sliceStart = performance.now();
    }
    let found = 4;
    for (const { values, texts } of sources) {
      let text: string | undefined;
      if (texts === undefined) {
        text = textOf(values[i]);
      } else {
        text = texts[i];
        // "" marks a value that never matches: a query is never empty.
        if (text === undefined) texts[i] = text = textOf(values[i])?.toLowerCase() ?? "";
      }
      if (text === undefined) continue;
      const s = score(text, query);
      if (s >= 0 && s <= best && s < found) found = s;
      if (found === 0) break;
    }
    if (found < 4) (buckets[plan.orderBy === "index" ? 0 : found] as number[]).push(i);
  }
  check();
  const all = buckets.flat();
  return { indices: Uint32Array.from(all), totalCount: all.length };
}
