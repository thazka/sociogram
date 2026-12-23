// CSV and TSV text to rows, with Papa Parse.

import Papa from "papaparse";
import type { Cell } from "./columns.js";
import { turn } from "../turn.js";

/** Characters parsed between two turns of the page. */
const CHUNK = 256 * 1024;
const DELIMITERS = [",", ";", "\t", "|"];

/** The delimiter of the header line: the one of the usual four found most there, outside quotes. */
export function delimiterOf(text: string): string {
  const found = DELIMITERS.map(() => 0);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && DELIMITERS.includes(c)) {
      const at = DELIMITERS.indexOf(c);
      found[at] = (found[at] as number) + 1;
    }
  }
  return DELIMITERS[found.indexOf(Math.max(...found))] as string;
}

export function parseCsv(
  text: string,
  delimiter: string,
  maxRows: number,
  what: string,
  signal: AbortSignal | undefined,
): Promise<Cell[][]> {
  return new Promise((resolve, reject) => {
    const rows: Cell[][] = [];
    let failed = false;
    const fail = (parser: Papa.Parser, error: unknown) => {
      failed = true;
      reject(error);
      parser.abort();
    };
    Papa.parse<string[]>(text, {
      delimiter,
      chunkSize: CHUNK,
      skipEmptyLines: false, // row numbers must stay those of the file
      chunk: (result: Papa.ParseResult<string[]>, parser: Papa.Parser) => {
        if (signal?.aborted) return fail(parser, signal.reason);
        const broken = result.errors.find((e) => e.type === "Quotes");
        if (broken !== undefined) {
          return fail(parser, new RangeError(`${what}: ${broken.message}, near row ${rows.length + (broken.row ?? 0) + 1}`));
        }
        for (const row of result.data) rows.push(row);
        if (rows.length > maxRows + 2) return fail(parser, new RangeError(`${what} has more than ${maxRows} rows (maxRows)`));
        parser.pause();
        void turn().then(() => parser.resume());
      },
      complete: () => {
        if (failed) return;
        // The line break at the end of the file is not a row.
        const last = rows[rows.length - 1];
        if (last !== undefined && last.length === 1 && last[0] === "") rows.pop();
        if (rows.length > maxRows + 1) reject(new RangeError(`${what} has more than ${maxRows} rows (maxRows)`));
        else resolve(rows);
      },
    });
  });
}
