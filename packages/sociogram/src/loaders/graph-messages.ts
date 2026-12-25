// What a reading worker and the page say to each other.

import type { LoadedGraph } from "./types.js";

export type WorkerAnswer =
  /** The worker is there. A worker whose script is empty or was left out by a bundler never says so. */
  | { kind: "ready" }
  /** The graph, with its lists of texts still empty. */
  | { kind: "graph"; graph: LoadedGraph }
  /** The next texts of one of these lists. */
  | { kind: "texts"; list: number; texts: string[] }
  | { kind: "done" }
  | { kind: "error"; message: string; range: boolean; cause: string | undefined };

/** Texts per message: taking one in must fit well within a frame. */
const TEXTS = 5000;

/** Every list of texts in the graph, in an order that both sides agree on. */
function textLists({ ids, data, linkData }: LoadedGraph): string[][] {
  return [ids, data.labels, ...Object.values(data.nodeData), ...Object.values(linkData)].filter((list) => Array.isArray(list));
}

/** Send a graph in pieces. It is used up: its lists are emptied and its numbers moved. */
export function sendGraph(graph: LoadedGraph, post: (answer: WorkerAnswer, move: ArrayBuffer[]) => void): void {
  const full = textLists(graph).map((list) => list.splice(0));
  const numbers = [graph.data.edges, ...Object.values(graph.data.nodeData), ...Object.values(graph.linkData)].filter((values) => ArrayBuffer.isView(values));
  post({ kind: "graph", graph }, numbers.map((values) => values.buffer as ArrayBuffer));
  full.forEach((texts, list) => {
    for (let at = 0; at < texts.length; at += TEXTS) post({ kind: "texts", list, texts: texts.slice(at, at + TEXTS) }, []);
  });
  post({ kind: "done" }, []);
}

/** The other end of `sendGraph`: takes the pieces, and returns the graph with the last one. */
export function graphReceiver(): (answer: WorkerAnswer) => LoadedGraph | undefined {
  let graph: LoadedGraph | undefined;
  let lists: string[][] = [];
  return (answer) => {
    if (answer.kind === "graph") {
      graph = answer.graph;
      lists = textLists(graph);
    } else if (answer.kind === "texts") {
      const list = lists[answer.list] as string[];
      for (const text of answer.texts) list.push(text);
    }
    return answer.kind === "done" ? graph : undefined;
  };
}
