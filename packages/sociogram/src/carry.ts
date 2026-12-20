/**
 * Move per-item values to their new places after a change of the graph:
 * `map[old]` is the new index or -1; added items, at the end, get `added`.
 */
export function carry<T>(values: ArrayLike<T>, map: Int32Array, count: number, added: T): T[] {
  const out = new Array<T>(count).fill(added);
  for (let i = 0; i < map.length; i++) {
    const to = map[i] as number;
    if (to >= 0) out[to] = values[i] as T;
  }
  return out;
}
