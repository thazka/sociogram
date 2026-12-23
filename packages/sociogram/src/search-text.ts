// What a result of the search box shows: a text cut around what matched, with
// the matched part marked. Pure: no DOM.

export interface Excerpt {
  /** The text before the match, the match (empty if none is found) and the rest. */
  before: string;
  match: string;
  after: string;
}

/**
 * Cut `value` to at most `length` characters on each side of where `query` first
 * occurs (`0` keeps all of it). Matching is as in the search: by NFC form, and
 * ignoring case unless `caseSensitive`.
 */
export function excerpt(value: string, query: string, caseSensitive: boolean, length: number): Excerpt {
  const text = value.normalize("NFC");
  const wanted = query.normalize("NFC");
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? wanted : wanted.toLowerCase();
  // A few letters change length when lower-cased; positions would then be off.
  const at = needle === "" || haystack.length !== text.length ? -1 : haystack.indexOf(needle);
  const start = at < 0 ? 0 : at;
  const end = at < 0 ? 0 : at + needle.length;
  let before = text.slice(0, start);
  let after = text.slice(end);
  if (length > 0) {
    const head = Array.from(before);
    if (head.length > length) before = `…${head.slice(-length).join("")}`;
    const tail = Array.from(after);
    // With no match the start of the value is all there is to show.
    const room = at < 0 ? length * 2 : length;
    if (tail.length > room) after = `${tail.slice(0, room).join("")}…`;
  }
  return { before, match: text.slice(start, end), after };
}
