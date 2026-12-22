import { emptyBoard, readBoard, type Board, type BoardShape } from "@mark1russell7/board";
import { cornersRouter, curveOf, toSvgPath } from "@mark1russell7/highways";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { getIn, workflowGraph, type WorkflowIssue } from "@mark1russell7/workflow";
import { isRecord } from "@mark1russell7/coeval";
import { layers, layout, node } from "ireko";
import { issuesUnder } from "./model.ts";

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

/** An output in the diagram: its box, its name and its place in the document. */
export interface OutputBox {
  readonly id: string;
  /** The job that gives the output. An output of the workflow has none. */
  readonly job?: string;
  readonly name: string;
  readonly at: readonly (string | number)[];
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A need in the diagram: the SVG path of its route and the place and angle of its arrow head. */
export interface NeedRoute {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly d: string;
  readonly head: { readonly x: number; readonly y: number; readonly angle: number };
}

/** The diagram of the jobs of a workflow. */
export interface JobDiagram {
  readonly boxes: readonly JobBox[];
  /** The outputs of the jobs and of the workflow. Only the option `outputs` of `jobDiagram` gives them. */
  readonly outputs?: readonly OutputBox[];
  readonly routes: readonly NeedRoute[];
  readonly width: number;
  readonly height: number;
}

/** The size of the box of a job, from the length of its id. */
export const jobBoxSize = (id: string): { readonly width: number; readonly height: number } => ({ width: Math.max(120, Math.round(id.length * 8.4 + 40)), height: 56 });

const ROOT = "workflow:root";

/** The size of the box of an output, from the length of its name. */
const outputBoxSize = (name: string): { readonly width: number; readonly height: number } => ({ width: Math.max(64, Math.round(name.length * 7.4 + 24)), height: 28 });

/** One line of the diagram before its layout. */
interface Line {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

/**
 * This function gives the outputs of a workflow and the lines through them, from the graph of the core. A job that reads an output
 * of a need gets a line from that output. Then the line of the need goes, because the two tell the same order.
 */
function outputLines(doc: unknown, needs: readonly Line[]): { readonly nodes: readonly { readonly id: string; readonly job?: string; readonly name: string; readonly at: readonly (string | number)[] }[]; readonly lines: readonly Line[] } {
  const graph = workflowGraph(doc, { outputs: true });
  const byId = new Map(graph.nodes.map((one) => [one.id, one]));
  const nodes = graph.nodes.filter((one) => one.kind === "output").map((one) => ({ id: one.id, ...(one.job === undefined ? {} : { job: one.job }), name: one.label, at: one.at }));
  const lines = new Map<string, Line>();
  const covered = new Set<string>();
  const add = (source: string, target: string): void => void lines.set(`${source}->${target}`, { id: `${source}->${target}`, source, target });
  for (const one of nodes) if (one.job !== undefined) add(one.job, one.id);
  for (const edge of graph.edges) {
    const [from, to] = [byId.get(edge.from), byId.get(edge.to)];
    if (edge.kind !== "data" || from === undefined || to === undefined) continue;
    const reader = to.kind === "output" ? (to.job ?? to.id) : to.kind === "job" ? to.label : to.job;
    if (from.kind === "output") {
      if (reader === undefined || reader === from.job) continue;
      add(from.id, reader);
      if (from.job !== undefined) covered.add(`${from.job}->${reader}`);
    } else if (to.kind === "output" && to.job === undefined) {
      // An output of the workflow can read the result of a job, with no output of the job.
      const job = from.kind === "job" ? from.label : from.job;
      if (job !== undefined) add(job, to.id);
    }
  }
  return { nodes, lines: [...needs.filter((need) => !covered.has(need.id)), ...lines.values()] };
}

/**
 * This function lays out the jobs of a workflow. The layers of `ireko` put each job after the jobs that it needs. The
 * corner router of `highways` routes each need around the boxes.
 *
 * @param doc - The workflow document.
 * @param issues - The problems of the check, to count the errors of each job.
 * @param side - `right` for a flow from left to right, `bottom` for a flow from top to bottom.
 * @param options - The options. The option `outputs` adds a box for each output of a job and of the workflow.
 * @returns The boxes and the routes, from the origin.
 */
export function jobDiagram(doc: unknown, issues: readonly WorkflowIssue[], side: "right" | "bottom", options: { readonly outputs?: boolean } = {}): JobDiagram {
  const jobs = getIn(doc, ["value", "jobs"]);
  const entries = isRecord(jobs) ? Object.entries(jobs) : [];
  if (entries.length === 0) return { boxes: [], routes: [], width: 0, height: 0 };
  const ids = new Set(entries.map(([id]) => id));
  const needs = entries.flatMap(([id, job]) => {
    const list = getIn(job, ["value", "needs"]);
    return (Array.isArray(list) ? list : []).filter((need): need is string => typeof need === "string" && ids.has(need) && need !== id).map((need) => ({ id: `${need}->${id}`, source: need, target: id }));
  });
  const drawn = options.outputs === true ? outputLines(doc, needs) : { nodes: [], lines: needs };
  const root = layers.nested(
    ROOT,
    { side, padding: 0, header: 0, gap: 40 },
    ...entries.map(([id]) => node(id, { label: id, size: jobBoxSize(id) })),
    ...drawn.nodes.map((one) => node(one.id, { label: one.name, size: outputBoxSize(one.name) })),
  );
  const placed = layout({ root, edges: [...drawn.lines] }, { router: "orthogonal", graphRouter: cornersRouter({ name: "corners", margin: 10 }) });
  const xs = placed.nodes.filter((box) => box.id !== ROOT);
  const points = placed.edges.flatMap((edge) => edge.points);
  const minX = Math.min(...xs.map((box) => box.x), ...points.map((p) => p.x)) - 8;
  const minY = Math.min(...xs.map((box) => box.y), ...points.map((p) => p.y)) - 8;
  const maxX = Math.max(...xs.map((box) => box.x + box.width), ...points.map((p) => p.x)) + 8;
  const maxY = Math.max(...xs.map((box) => box.y + box.height), ...points.map((p) => p.y)) + 8;
  const byOutput = new Map(drawn.nodes.map((one) => [one.id, one]));
  const outputs = xs.flatMap((box): OutputBox[] => {
    const one = byOutput.get(box.id);
    return one === undefined ? [] : [{ ...one, x: box.x - minX, y: box.y - minY, w: box.width, h: box.height }];
  });
  const boxes = xs.filter((box) => !byOutput.has(box.id)).map((box) => {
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
  const routes = placed.edges.flatMap((edge): NeedRoute[] => {
    const pts = edge.points.map((p) => ({ x: p.x - minX, y: p.y - minY }));
    const end = pts[pts.length - 1];
    const before = pts[pts.length - 2];
    if (end === undefined || before === undefined) return [];
    const angle = (Math.atan2(end.y - before.y, end.x - before.x) * 180) / Math.PI;
    return [{ id: edge.id, from: edge.source, to: edge.target, d: toSvgPath(curveOf(pts, { type: "rounded", radius: 10 })), head: { ...end, angle } }];
  });
  return { boxes, ...(outputs.length === 0 ? {} : { outputs }), routes, width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) };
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
