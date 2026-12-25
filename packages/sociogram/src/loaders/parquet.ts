// `sociogram/loaders/parquet`: a graph from Parquet files. Needs `hyparquet`.

import { parquetMetadata, parquetRead, parquetSchema, snappyUncompress, type Compressors, type FileMetaData, type SchemaElement, type SchemaTree } from "hyparquet";
import { loadColumnar, reading, type Decompress, type LoadColumnarInput, type RawColumn, type ReadColumns } from "./columnar.js";
import { chunkChecker, integer, type Unpack } from "./parquet-check.js";
import { broken, footerOf } from "./parquet-thrift.js";
import type { LoadedGraph } from "./types.js";

export type { LoadColumns, LoadedColumn, LoadedGraph, LoadIssue, LoadOptions, LoadProblem, LoadReport } from "./types.js";
export type { FetchOptions, FileSource } from "./source.js";
export type { Decompress } from "./columnar.js";

export interface LoadParquetInput extends LoadColumnarInput {
  /**
   * How to unpack files that are not packed with Snappy, by the name of the
   * codec: `compressors` of the package `hyparquet-compressors` has them all.
   */
  compressors?: { readonly [codec: string]: Decompress | undefined };
}

const FORMAT = "a Parquet";

const text = new TextDecoder();
/** JSON stays the text it is: parsing would round long numbers. */
const parsers = { jsonFromBytes: (bytes: Uint8Array | undefined) => bytes && text.decode(bytes) };

/** The codec of a column as a function; the reader picks it the same way. */
function unpacker(what: string, codec: string, compressors: LoadParquetInput["compressors"]): Unpack {
  const given = compressors?.[codec];
  if (codec !== "UNCOMPRESSED" && codec !== "SNAPPY" && given === undefined) {
    throw new RangeError(`${what} is packed with ${codec}; pass \`compressors\` from the package hyparquet-compressors`);
  }
  return (bytes, length) => {
    let out = bytes;
    if (codec !== "UNCOMPRESSED") {
      if (given) out = given(bytes, length);
      else snappyUncompress(bytes, (out = new Uint8Array(length)));
    }
    return out.length === length ? out : broken("the size of a page");
  };
}

/** The parts of the file that belong to one column, by its name. */
interface Part {
  /** The schema with only this column: the reader goes through all of it each time. */
  schema: SchemaElement[];
  tree: SchemaTree;
}

function partsOf(metadata: FileMetaData): Map<string, Part> {
  const root = parquetSchema(metadata);
  const parts = new Map<string, Part>();
  let at = 1;
  for (const tree of root.children) {
    const { name } = tree.element;
    // The reader takes the first of two with one name.
    if (!parts.has(name)) parts.set(name, { schema: [{ ...root.element, num_children: 1 }, ...metadata.schema.slice(at, at + tree.count)], tree });
    at += tree.count;
  }
  return parts;
}

function pathTo(root: SchemaTree, names: readonly string[]): SchemaTree[] {
  const path = [root];
  for (const name of names) path.push((path[path.length - 1] as SchemaTree).children.find((c) => c.element.name === name) ?? broken("the path of a column"));
  return path;
}

const readParquet =
  (given: LoadParquetInput["compressors"]): ReadColumns =>
  async (bytes, { what, allow, unpacks, pause }) => {
    const file = bytes.buffer;
    const { metadata, length, names } = await reading(what, FORMAT, () => {
      const metadata = parquetMetadata(footerOf(file));
      // A nested column has one entry here, and several chunks in the file.
      const names = [...new Set(metadata.row_groups.flatMap((g) => g.columns.map((c) => c.meta_data?.path_in_schema[0] ?? broken("a column"))))];
      return { metadata, length: integer(metadata.num_rows), names };
    });
    allow(length, names.length);
    for (const { name, logical_type } of metadata.schema) {
      // Such a value can hold the same part of itself again and again, and so on inside it.
      if (logical_type?.type === "VARIANT") throw new RangeError(`${what} has the VARIANT column "${name}", which is not supported; store it as text`);
    }

    const parts = await reading(what, FORMAT, () => partsOf(metadata));
    const values = new Map(names.map((name) => [name, new Array<unknown>(length)]));
    const compressors = given as Compressors | undefined;
    const check = chunkChecker(file, unpacks);
    let from = 0;
    for (const group of metadata.row_groups) {
      const rows = await reading(what, FORMAT, () => {
        const n = integer(group.num_rows);
        return from + n <= length ? n : broken("the number of rows");
      });
      if (rows === 0) continue;
      const chunks = new Map<string, typeof group.columns>();
      for (const chunk of group.columns) {
        const name = chunk.meta_data?.path_in_schema[0] ?? "";
        const list = chunks.get(name);
        if (list === undefined) chunks.set(name, [chunk]);
        else list.push(chunk);
      }
      // One column of one row group at a time, so the page gets its turns.
      for (const [name, columns] of chunks) {
        const start = from;
        const out = values.get(name) as unknown[];
        const part = parts.get(name);
        for (const { meta_data: column } of columns) {
          await pause();
          const unpack = unpacker(what, String(column?.codec), given);
          await reading(what, FORMAT, () => {
            if (column === undefined || part === undefined) return broken("a column");
            const root: SchemaTree = { count: 0, element: part.schema[0] as SchemaElement, children: [part.tree], path: [] };
            check(column, pathTo(root, column.path_in_schema), rows, unpack);
          });
        }
        await pause();
        await reading(what, FORMAT, () =>
          parquetRead({
            file,
            metadata: { ...metadata, schema: (part as Part).schema, num_rows: BigInt(rows), row_groups: [{ ...group, num_rows: BigInt(rows), columns }] },
            columns: [name],
            rowEnd: rows,
            compressors,
            parsers,
            onChunk({ columnData, rowStart }) {
              const end = Math.min(columnData.length, rows - rowStart);
              for (let i = 0; i < end; i++) out[start + rowStart + i] = columnData[i];
            },
          }),
        );
      }
      from += rows;
    }
    return { length, columns: names.map((name) => ({ name, values: values.get(name) as unknown[] })) };
  };

/**
 * Read a graph from Parquet files. Rows that cannot be used are left out and
 * counted in `report`. Rejects with a `RangeError` for bad input,
 * and with an `Error` when an address cannot be read.
 */
export function loadParquetGraph(input: LoadParquetInput): Promise<LoadedGraph> {
  return loadColumnar(input, "loadParquetGraph", readParquet(input?.compressors));
}
