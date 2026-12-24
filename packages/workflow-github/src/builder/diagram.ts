import { emptyBoard, readBoard, type Board, type BoardShape } from "@mark1russell7/board";
import { cornersRouter, curveOf, toSvgPath } from "@mark1russell7/highways";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { type Catalog, getIn, jobOutputs, outputTypesOfCatalog, typeLabel, workflowGraph, type WorkflowIssue } from "@mark1russell7/workflow";
import { isRecord } from "@mark1russell7/coeval";
import { layers, layout, node } from "ireko";
import { issuesUnder, type Path } from "./model.ts";

/*
 * The diagram of the jobs and its board. This module imports `ireko` and `highways`, which are large. Thus the page
 * imports it only when a workflow has a job.
 */

/** A job in the diagram: its box and its counts. */
export interface JobBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly steps: number;
  readonly errors: number;
}

/** A need in the diagram: the SVG path of its route and the place and angle of its arrow head. */
export interface NeedRoute {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly d: string;
  readonly head: { readonly x: number; readonly y: number; readonly angle: number };
}

/** An output in the diagram: its box, its name, its type and its path in the document. An output of the workflow has no job. */
export interface OutputBox {
  readonly id: string;
  readonly job?: string;
  readonly name: string;
  readonly type?: string;
  readonly at: Path;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A step that called a workflow, for a diagram of a run: the id of its node, its job and its name. */
export interface CallStep {
  readonly id: string;
  readonly job: string;
  readonly label: string;
}

/** A call step in the diagram: its box. */
export interface CallBox extends CallStep {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The diagram of the jobs of a workflow. */
export interface JobDiagram {
  readonly boxes: readonly JobBox[];
  readonly routes: readonly NeedRoute[];
  /** The outputs of the jobs and of the workflow. Only a diagram with the values has them. */
  readonly outputs?: readonly OutputBox[];
  /** The routes of the values: from a job to its output, and from an output to each job or output that reads it. */
  readonly flows?: readonly NeedRoute[];
  /** The steps that called a workflow. Only the diagram of a run with such a call has them. */
  readonly calls?: readonly CallBox[];
  /** The routes from a job to each of its call steps. */
  readonly callRoutes?: readonly NeedRoute[];
  readonly width: number;
  readonly height: number;
}

/** The size of the box of a job, from the length of its id. */
export const jobBoxSize = (id: string): { readonly width: number; readonly height: number } => ({ width: Math.max(120, Math.round(id.length * 8.4 + 40)), height: 56 });

const ROOT = "workflow:root";

/** The size of the box of a call step, from the length of its name. The second line holds a state and a count of runs. */
const callBoxSize = (label: string): { readonly width: number; readonly height: number } => ({ width: Math.max(140, Math.round(label.length * 8.4 + 40)), height: 50 });

/** The size of the box of an output, from the length of its words. */
const outputBoxSize = (text: string): { readonly width: number; readonly height: number } => ({ width: Math.max(72, Math.round(text.length * 7 + 28)), height: 30 });

/** This function gives the words in the box of an output: its name and its type. */
export const outputWords = (output: { readonly name: string; readonly type?: string }): string => (output.type === undefined ? output.name : `${output.name} · ${output.type}`);

/** An edge of the diagram: a need of a job, or a value that moves through an output. */
interface Link {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

/**
 * This function gives the outputs of a workflow and the edges of their values, by job. The graph of the workflow has the
 * edges by step, thus each step becomes its job. Two steps of a job that read one output give one edge.
 */
function valuesOf(doc: unknown, catalog: Catalog): { readonly outputs: readonly Omit<OutputBox, "x" | "y" | "w" | "h">[]; readonly links: readonly Link[] } {
  const graph = workflowGraph(doc, { outputs: true });
  const types = new Map(jobOutputs(doc, outputTypesOfCatalog(catalog)).map((output) => [JSON.stringify([output.job, output.name]), output.type]));
  const outputs = graph.nodes.filter((item) => item.kind === "output").map((item) => {
    const name = String(item.at[item.at.length - 1]);
    const type = item.job === undefined ? undefined : types.get(JSON.stringify([item.job, name]));
    return { id: item.id, ...(item.job === undefined ? {} : { job: item.job }), name, ...(type === undefined ? {} : { type: typeLabel(type) }), at: item.at };
  });
  const known = new Set(outputs.map((output) => output.id));
  // The box of a node of the graph: an output keeps its id, and a step gives its job.
  const place = new Map(graph.nodes.flatMap((item): [string, string][] => (item.kind === "output" ? [[item.id, item.id]] : item.kind === "job" ? [[item.id, String(item.at[2])]] : item.job === undefined ? [] : [[item.id, item.job]])));
  const links = new Map<string, Link>();
  for (const edge of graph.edges) {
    if (edge.kind !== "data" || !(known.has(edge.from) || known.has(edge.to))) continue;
    const source = place.get(edge.from);
    const target = place.get(edge.to);
    if (source !== undefined && target !== undefined && source !== target) links.set(`${source}=>${target}`, { id: `${source}=>${target}`, source, target });
  }
  return { outputs, links: [...links.values()] };
}

/**
 * This function lays out the jobs of a workflow. The layers of `ireko` put each job after the jobs that it needs. The
 * corner router of `highways` routes each need around the boxes.
 *
 * @param doc - The workflow document.
 * @param issues - The problems of the check, to count the errors of each job.
 * @param side - `right` for a flow from left to right, `bottom` for a flow from top to bottom.
 * @param values - The catalog of procedures, for a diagram with the values: each output is a box, and each value that moves
 * through it is a route. Without it, the diagram has only the jobs and their needs.
 * @param calls - The steps that called a workflow, for the diagram of a run. Each one is a box with a route from its job.
 * @returns The boxes and the routes, from the origin.
 */
export function jobDiagram(doc: unknown, issues: readonly WorkflowIssue[], side: "right" | "bottom", values?: Catalog, calls: readonly CallStep[] = []): JobDiagram {
  const jobs = getIn(doc, ["value", "jobs"]);
  const entries = isRecord(jobs) ? Object.entries(jobs) : [];
  if (entries.length === 0) return { boxes: [], routes: [], width: 0, height: 0 };
  const ids = new Set(entries.map(([id]) => id));
  const needs = entries.flatMap(([id, job]) => {
    const list = getIn(job, ["value", "needs"]);
    return (Array.isArray(list) ? list : []).filter((need): need is string => typeof need === "string" && ids.has(need) && need !== id).map((need) => ({ id: `${need}->${id}`, source: need, target: id }));
  });
  const { outputs, links } = values === undefined ? { outputs: [], links: [] } : valuesOf(doc, values);
  const outputById = new Map(outputs.map((output) => [output.id, output]));
  const callById = new Map(calls.filter((call) => ids.has(call.job)).map((call) => [call.id, call]));
  const callLinks = [...callById.values()].map((call): Link => ({ id: `${call.job}~>${call.id}`, source: call.job, target: call.id }));
  const root = layers.nested(
    ROOT,
    { side, padding: 0, header: 0, gap: 40 },
    ...entries.map(([id]) => node(id, { label: id, size: jobBoxSize(id) })),
    ...outputs.map((output) => node(output.id, { label: output.name, size: outputBoxSize(outputWords(output)) })),
    ...[...callById.values()].map((call) => node(call.id, { label: call.label, size: callBoxSize(call.label) })),
  );
  const placed = layout({ root, edges: [...needs, ...links, ...callLinks] }, { router: "orthogonal", graphRouter: cornersRouter({ name: "corners", margin: 10 }) });
  const xs = placed.nodes.filter((box) => box.id !== ROOT);
  const points = placed.edges.flatMap((edge) => edge.points);
  const minX = Math.min(...xs.map((box) => box.x), ...points.map((p) => p.x)) - 8;
  const minY = Math.min(...xs.map((box) => box.y), ...points.map((p) => p.y)) - 8;
  const maxX = Math.max(...xs.map((box) => box.x + box.width), ...points.map((p) => p.x)) + 8;
  const maxY = Math.max(...xs.map((box) => box.y + box.height), ...points.map((p) => p.y)) + 8;
  const boxes = xs.filter((box) => !outputById.has(box.id) && !callById.has(box.id)).map((box) => {
    const steps = getIn(jobs, [box.id, "value", "steps"]);
    return {
      id: box.id,
      x: box.x - minX,
      y: box.y - minY,
      w: box.width,
      h: box.height,
      steps: Array.isArray(steps) ? steps.length : 0,
      errors: issuesUnder(issues, ["value", "jobs", box.id]).filter((issue) => issue.level === "error").length,
    };
  });
  const all = placed.edges.flatMap((edge): NeedRoute[] => {
    const pts = edge.points.map((p) => ({ x: p.x - minX, y: p.y - minY }));
    const end = pts[pts.length - 1];
    const before = pts[pts.length - 2];
    if (end === undefined || before === undefined) return [];
    const angle = (Math.atan2(end.y - before.y, end.x - before.x) * 180) / Math.PI;
    return [{ id: edge.id, from: edge.source, to: edge.target, d: toSvgPath(curveOf(pts, { type: "rounded", radius: 10 })), head: { ...end, angle } }];
  });
  const size = { width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) };
  const isCall = new Set(callLinks.map((link) => link.id));
  const routes = isCall.size === 0 ? all : all.filter((route) => !isCall.has(route.id));
  const called =
    isCall.size === 0
      ? {}
      : {
          calls: xs.flatMap((box): CallBox[] => {
            const call = callById.get(box.id);
            return call === undefined ? [] : [{ ...call, x: box.x - minX, y: box.y - minY, w: box.width, h: box.height }];
          }),
          callRoutes: all.filter((route) => isCall.has(route.id)),
        };
  if (values === undefined) return { boxes, routes, ...called, ...size };
  const isValue = new Set(links.map((link) => link.id));
  return {
    boxes,
    routes: routes.filter((route) => !isValue.has(route.id)),
    outputs: xs.flatMap((box): OutputBox[] => {
      const output = outputById.get(box.id);
      return output === undefined ? [] : [{ ...output, x: box.x - minX, y: box.y - minY, w: box.width, h: box.height }];
    }),
    flows: routes.filter((route) => isValue.has(route.id)),
    ...called,
    ...size,
  };
}

/** The longest id of a board shape, and its characters. */
const BOARD_ID_MAX = 40;
const BOARD_ID = /^[A-Za-z0-9_-]+$/;

/**
 * This function gives a board id from a prefix and a key. The id is the prefix and the key when they fit. Else the id
 * is the prefix, the start of the key and 8 hex characters of the SHA-256 of the key. A taken id gets the hash of the
 * key and a count. Thus the same key gives the same id in each export, in each order of the jobs.
 */
function boardId(prefix: string, key: string, taken: Set<string>): string {
  const plain = `${prefix}${key}`;
  let id = plain.length <= BOARD_ID_MAX && BOARD_ID.test(plain) ? plain : undefined;
  for (let count = 0; id === undefined || taken.has(id); count++) {
    const hash = sha256Hex(count === 0 ? key : `${key}\n${String(count)}`).slice(0, 8);
    const room = BOARD_ID_MAX - prefix.length - hash.length - 1;
    id = `${prefix}${key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, room)}-${hash}`;
  }
  taken.add(id);
  return id;
}

/**
 * This function gives the diagram of the jobs as a board document: a box for each job and an arrow for each need. A
 * board editor opens it, and a person can add notes to it. The id of a box is `job-` and the job id, and the id of an
 * arrow is `need-` and its two jobs. An id that is longer than 40 characters gets a short hash.
 *
 * @param title - The title of the board.
 * @param diagram - The diagram of the jobs.
 * @returns The board, checked by `readBoard`.
 */
export function jobsBoard(title: string, diagram: JobDiagram): Board {
  const base = emptyBoard(title.slice(0, 200) || "Workflow");
  const layer = base.layers[0]?.id ?? "main";
  const taken = new Set<string>();
  // the sorted order gives the same ids in each order of the jobs, also when two ids get the same short form
  const boxId = new Map([...diagram.boxes].map((box) => box.id).sort().map((id) => [id, boardId("job-", id, taken)]));
  const shapes: BoardShape[] = diagram.boxes.map((box) => ({
    id: boxId.get(box.id) ?? box.id,
    layer,
    kind: "box",
    rect: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) },
    outline: "rounded",
    text: box.id,
  }));
  [...diagram.routes].sort((a, b) => (a.from === b.from ? (a.to < b.to ? -1 : 1) : a.from < b.from ? -1 : 1)).forEach((route) => {
    const from = boxId.get(route.from);
    const to = boxId.get(route.to);
    if (from !== undefined && to !== undefined) shapes.push({ id: boardId("need-", `${route.from}-${route.to}`, taken), layer, kind: "arrow", from: { shape: from }, to: { shape: to }, head: "arrow" });
  });
  const read = readBoard({ ...base, shapes });
  if (read.tag === "err") throw new Error(`The board of the jobs is not valid: ${JSON.stringify(read.error)}`);
  return read.value;
}
