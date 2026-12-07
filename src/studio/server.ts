import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { basename, extname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { exportHtml } from "../core/html-export.js"
import type { CanvasLoader } from "../engine/fab/picture/png.js"
import { z, ZodError } from "zod"
import {
  BUILTIN_PARTS,
  bomWithReport,
  exportFabrication,
  exportPackage,
  listParts,
  partDir,
  placePart,
  readPart,
  verifyPart,
  addMark,
  applyLayoutEdits,
  circuitPathFor,
  createCircuitFile,
  editCircuit,
  renameDesignators,
  projectPath,
  EditError,
  isInside,
  isLayoutFile,
  listCircuits,
  listSheets,
  listHistory,
  loadCircuit,
  lockParts,
  makeSubSheet,
  previewSubSheet,
  redoChange,
  removeMark,
  resolveCircuit,
  undoChange,
  unlockParts,
  updateAnnotations,
} from "../core/index.js"
import { Engine } from "../engine/engine.js"
import { setFilletRadius } from "../core/rules-edit.js"
import { readProject } from "../core/project.js"
import { boardSkeleton } from "../core/netlist.js"
import { RULES_PATH } from "../engine/rules/load.js"
import { layoutPathFor, readLayoutText, type TrackRecord } from "../core/layout-file.js"
import { lockedPartsAt, lockedStart } from "../core/layout-locks.js"
import { readIfThere } from "../core/file-writes.js"
import { unrouteEdits, unrouteSummary } from "../core/unroute.js"
import { resolveLayoutFile } from "../core/workspace.js"
import { COMMERCIAL_NOTE, importLcscPart } from "../library/import-lcsc.js"
import { writeNewPart } from "../library/new-part.js"
import { FOOTPRINT_FILE } from "../core/library.js"
import { PIN_TYPES } from "../core/pin-types.js"
import { LayoutBody } from "./layout-schema.js"
import { LiveProject, type DesignBuilder } from "./live.js"
import { changeShown } from "./change-route.js"
import { RouteRunner, routeWorkerFactory, type RouteWorkerFactory } from "./route-runner.js"
import { PlaceRunner, placeWorkerFactory, type PlaceWorkerFactory } from "./place-runner.js"
import { fitBoardEdit } from "./fit-board.js"
import { formatBoardImport, importBoard } from "../core/board-import.js"
import { formatGraphicImport, importGraphic } from "../core/graphic-import.js"
import { formatKicadImport, importKicad } from "../library/kicad/import.js"
import { watchIdle } from "./idle.js"
import { controlRoute, type StudioHost } from "./studio-control.js"
import { fileRoute } from "./file-routes.js"
import { MAX_REFERENCE_BODY, ReferenceBody, referenceRoute } from "./reference-route.js"
import { AgentActivitySchema } from "./activity-event.js"
import { projectRoot } from "./studio-note.js"
import { HttpError } from "./http-error.js"
import { checklistRefusal, datasheetPdf, partScreen, tickChecklist } from "./verify-routes.js"
import { moduleRoute } from "./module-routes.js"
import { loadPty, TerminalHost, type PtySpawn, type ShellCommand } from "./terminal.js"
import { terminalRoute } from "./terminal-routes.js"
import type { McpServerLaunch } from "../core/agent-files.js"

export interface StudioOptions {
  root: string
  /** 0 picks a free port. */
  port?: number
  /** Folder with the built browser app; defaults to dist/app. */
  staticDir?: string
  /** Open event streams allowed at once. */
  maxStreams?: number
  /** Builds the designs the viewers draw; defaults to an Engine, which the Studio stops when it closes. */
  builder?: DesignBuilder
  /**
   * Starts a router worker for each Route → Autoroute run; by default a worker thread on the built router-worker.js.
   * Null routes in the server process.
   */
  routeWorker?: RouteWorkerFactory | null
  /** Starts a placer worker for each Place → Autoplace run; null places in the server process. */
  placeWorker?: PlaceWorkerFactory | null
  /** Fetches for Library → Import by LCSC number; tests pass one that answers from fixtures. */
  fetch?: typeof fetch
  /** With onIdle: called once when no browser tab (no event stream) has been connected for this many ms in a row. */
  idleMs?: number
  onIdle?: () => void
  /** Called on an authenticated POST /api/stop; by default the Studio closes. */
  onStop?: () => void
  /** Who shows this Studio: "desktop" when the desktop app's window does; GET /api/studio says so. */
  host?: StudioHost | undefined
  /** Called on an authenticated POST /api/focus to bring the hosting window to the front; without it that route is a 404. */
  onFocus?: (() => void) | undefined
  /** Loads the canvas package the fabrication export draws its board pictures with; tests pass one that is missing, to skip them. */
  canvas?: CanvasLoader
  /** The terminal panel: starts a pseudo-terminal (node-pty by default; tests pass a fake), its shell and the MCP launch .mcp.json gets. */
  terminal?: { spawn?: () => Promise<PtySpawn | undefined>; shell?: ShellCommand; launch?: McpServerLaunch }
}

export interface Studio {
  url: string
  token: string
  /** The address to open: the token travels in the fragment, which browsers never send. */
  openUrl: string
  close(): Promise<void>
}

const DEFAULT_PORT = 4777
const DEFAULT_MAX_STREAMS = 16
const MAX_CONNECTIONS = 64
const REQUEST_TIMEOUT_MS = 15_000
const MAX_BODY_BYTES = 1024 * 1024
const HEARTBEAT_MS = 25_000
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    // The Verify screen frames the part's own datasheet PDF, fetched with the session token and shown from a blob.
    "frame-src blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
}
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
}

const literal = z.union([z.string().max(500), z.number(), z.boolean()])
const props = z.record(z.string().max(64), literal)
const file = z.string().min(1).max(500)
const point = z.object({ x: z.number().finite(), y: z.number().finite() })
/** A drawing prop: `points` takes a point list (the core checks which key may), every other prop a literal. */
const drawingProps = z.record(z.string().max(64), z.union([literal, z.array(point).max(1000)]))
/** setProps also takes a point (a moved label's offset) and null (removes the prop); the core checks which key may. */
const setPropValues = z.record(z.string().max(64), z.union([literal, point, z.null()]))
const EditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("setProps"), part: z.string(), props: setPropValues }),
  z.object({ kind: z.literal("removePart"), part: z.string() }),
  z.object({
    kind: z.literal("addPart"),
    tag: z.string().max(64),
    name: z.string().max(64),
    props: props.optional(),
    pinLabels: z.record(z.string().max(16), z.string().max(64)).optional(),
    importFrom: z.string().max(200).optional(),
    page: z.string().max(64).optional(),
  }),
  z.object({
    kind: z.literal("addTrace"),
    from: z.string(),
    to: z.string(),
    props: props.optional(),
    schematicRouteHints: z
      .array(z.object({ x: z.number().finite(), y: z.number().finite() }))
      .max(200)
      .optional(),
    page: z.string().max(64).optional(),
  }),
  z.object({ kind: z.literal("removeTrace"), from: z.string(), to: z.string() }),
  z.object({
    kind: z.literal("setTraceHints"),
    from: z.string(),
    to: z.string(),
    schematicRouteHints: z
      .array(z.object({ x: z.number().finite(), y: z.number().finite() }))
      .max(200),
  }),
  z.object({ kind: z.literal("addDrawing"), tag: z.string().max(64), name: z.string().max(64).optional(), props: drawingProps, page: z.string().max(64).optional() }),
  z.object({ kind: z.literal("removeDrawing"), id: z.string().max(200) }),
  z.object({ kind: z.literal("setDrawingProps"), id: z.string().max(200), props: drawingProps }),
  z.object({ kind: z.literal("movePartToPage"), part: z.string(), page: z.string().max(64) }),
  z.object({ kind: z.literal("addPage"), name: z.string().max(64) }),
  z.object({ kind: z.literal("renamePage"), from: z.string().max(64), to: z.string().max(64) }),
  z.object({ kind: z.literal("removePage"), name: z.string().max(64) }),
  z.object({ kind: z.literal("renamePort"), from: z.string().max(64), to: z.string().max(64) }),
  z.object({ kind: z.literal("setSheetSize"), width: z.number().finite().nullable().optional(), height: z.number().finite().nullable().optional() }),
  z.object({ kind: z.literal("setConnections"), part: z.string(), connections: z.record(z.string().max(64), z.string().max(64)) }),
  z.object({ kind: z.literal("addPour"), net: z.string().max(200), layer: z.string().max(16), outline: z.array(point).max(1000).optional(), props: props.optional() }),
  z.object({ kind: z.literal("setPour"), id: z.string().max(64), props: z.record(z.string().max(64), z.union([literal, z.array(point).max(1000), z.null()])) }),
  z.object({ kind: z.literal("removePour"), id: z.string().max(64) }),
  z.object({ kind: z.literal("addHole"), x: z.number().finite(), y: z.number().finite(), diameter: z.number().finite() }),
  z.object({ kind: z.literal("setHole"), id: z.string().max(64), props: z.record(z.string().max(64), z.number().finite()) }),
  z.object({ kind: z.literal("removeHole"), id: z.string().max(64) }),
  z.object({
    kind: z.literal("addSilkText"),
    text: z.string().max(200),
    x: z.number().finite(),
    y: z.number().finite(),
    layer: z.enum(["top", "bottom"]),
    height: z.number().finite().optional(),
    rotation: z.number().finite().optional(),
    name: z.string().max(200).optional(),
  }),
  z.object({ kind: z.literal("setSilkText"), id: z.string().max(64), props: z.record(z.string().max(64), z.union([literal, z.null()])) }),
  z.object({ kind: z.literal("removeSilkText"), id: z.string().max(64) }),
  z.object({ kind: z.literal("setBoardGraphic"), id: z.string().max(64), props: z.record(z.string().max(64), z.union([literal, z.null()])) }),
  z.object({ kind: z.literal("removeBoardGraphic"), id: z.string().max(64) }),
])
const Bodies = {
  // "Keep these positions" writes every auto-placed part in one request.
  edit: z.object({ file, summary: z.string().min(1).max(200), edits: z.array(EditSchema).min(1).max(500) }),
  lock: z.object({ file, parts: z.array(z.string()).min(1).max(200), locked: z.boolean() }),
  mark: z.object({
    file,
    text: z.string().min(1).max(500),
    view: z.enum(["pcb", "schematic"]).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  unmark: z.object({ file, id: z.string() }),
  undo: z.object({ id: z.string().optional() }),
  redo: z.object({ id: z.string().optional() }),
  build: z.object({ file }),
  place: z.object({ file, part: z.string().min(1).max(64), name: z.string().max(40).optional(), props: props.optional(), page: z.string().max(64).optional() }),
  verify: z.object({ id: z.string().min(1).max(64), by: z.string().min(1).max(100), against: z.string().min(1).max(300), confirm: z.string() }),
  // The Verify screen: items of verification.md ticked by their text, against the text the page showed.
  tick: z.object({ id: z.string().min(1).max(64), items: z.array(z.string().min(1).max(500)).min(1).max(2000), ticked: z.boolean(), shown: z.string().max(MAX_BODY_BYTES) }),
  // Library → Import by LCSC number: one part, written unverified.
  importPart: z.object({ lcsc: z.string().min(1).max(20), id: z.string().min(1).max(64).optional(), replace: z.boolean().optional() }),
  // Library → New part…: the part written from a datasheet; the writer checks every field again.
  createPart: z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    manufacturer: z.string().max(200).optional(),
    mpn: z.string().max(100).optional(),
    package: z.union([z.string().min(1).max(100), z.object({ file: z.literal(FOOTPRINT_FILE) }).strict()]),
    pins: z.array(z.object({ number: z.string().max(10), name: z.string().max(100), type: z.enum(PIN_TYPES), description: z.string().max(200).optional() }).strict()).min(1).max(2000),
    suppliers: z.record(z.string().max(40), z.string().max(100)).optional(),
    datasheet: z.object({ url: z.string().max(2000) }).strict().optional(),
    replace: z.boolean().optional(),
  }),
  // The Design rules panel: a radius in mm, or null for the default.
  rules: z.object({ filletRadius: z.number().nullable(), file: z.string().optional() }),
  // Route → Autoroute: the whole board, some nets, the connections of some parts, or one sub-sheet instance.
  route: z.object({
    file,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("all") }).strict(),
      z.object({ kind: z.literal("nets"), nets: z.array(z.string().min(1).max(200)).min(1).max(500) }).strict(),
      z.object({ kind: z.literal("parts"), parts: z.array(z.string().min(1).max(64)).min(1).max(500) }).strict(),
      z.object({ kind: z.literal("instance"), instance: z.string().min(1).max(200) }).strict(),
    ]),
  }),
  // Place → Autoplace: the parts nobody placed or locked, on the whole board, of some parts or of one instance.
  autoplace: z.object({
    file,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("all") }).strict(),
      z.object({ kind: z.literal("parts"), parts: z.array(z.string().min(1).max(64)).min(1).max(500) }).strict(),
      z.object({ kind: z.literal("instance"), instance: z.string().min(1).max(200) }).strict(),
    ]),
    fit: z.boolean().optional(),
  }),
  // Layout → Fit board: the rectangle round the parts, with a margin in mm.
  fitBoard: z.object({ file, margin: z.number().min(0).max(50).optional() }),
  // File → Import board (DXF, SVG or KiCad): the picked drawing's or board's file name and text.
  importBoard: z.object({ file, name: z.string().min(1).max(260), text: z.string().max(MAX_BODY_BYTES) }),
  // File → Import a drawing (SVG or DXF): the picked file's name and text, the layer, the width, whether closed outlines
  // are filled and the drawing's own name (`title`); it lands at the board's centre.
  importGraphic: z.object({ file, name: z.string().min(1).max(260), text: z.string().max(MAX_BODY_BYTES), layer: z.string().max(64), width: z.number().finite().optional(), fill: z.boolean().optional(), title: z.string().min(1).max(100).optional(), net: z.string().min(1).max(200).optional() }),
  // Route → Unroute: the router's copper among the ids, or all of it.
  unroute: z.object({ file, ids: z.array(z.string().min(1).max(32)).max(5000).optional() }),
  // Edit → Make sub-sheet: `preview` answers what it would do and writes nothing.
  makeSheet: z.object({
    file,
    name: z.string().min(1).max(64),
    parts: z.array(z.string().max(64)).max(500),
    rename: z.boolean().optional(),
    instance: z.string().max(64).optional(),
    preview: z.boolean().optional(),
  }),
  // File → New circuit: an empty circuit file with a board, written through the core as one history entry.
  newCircuit: z.object({ file: z.string().min(1).max(200).regex(/^[\w\- ./]+\.circuit\.tsx$/), width: z.number().positive().max(1000), height: z.number().positive().max(1000) }),
  // Design → Annotate designators: the parts renamed, and the layout file's nets with them, as one history entry.
  renameParts: z.object({ file, summary: z.string().min(1).max(200), mapping: z.array(z.object({ from: z.string().max(64), to: z.string().max(64) })).min(1).max(2000) }),
}

/**
 * The circuit a history entry's file builds: itself, or the circuit beside a layout file. rules.yaml builds none
 * itself: the watcher builds every circuit again when an engine file changes.
 */
const builtFrom = (file: string): string | undefined => (file === RULES_PATH ? undefined : isLayoutFile(file) ? circuitPathFor(file) : file)

/** Starts the Studio web server on 127.0.0.1. */
export async function startStudio(options: StudioOptions): Promise<Studio> {
  const root = resolve(options.root)
  const staticDir = resolve(options.staticDir ?? fileURLToPath(new URL("../app/", import.meta.url)))
  const token = randomBytes(24).toString("hex")
  const building = builderFor(options.builder)
  const live = new LiveProject(root, building.builder)
  const streams = new Set<ServerResponse>()
  const maxStreams = options.maxStreams ?? DEFAULT_MAX_STREAMS
  let port = 0
  const router = new RouteRunner({
    root,
    build: (circuit) => building.builder.build(root, circuit),
    announce: (event) => live.announce("route", event),
    nextMark: () => live.nextMark(),
    requestBuild: (circuit) => live.requestBuild(circuit),
    createWorker: options.routeWorker === null ? undefined : (options.routeWorker ?? (await routeWorkerFactory())),
  })
  const placer = new PlaceRunner({
    root,
    build: (circuit) => building.builder.build(root, circuit),
    announce: (event) => live.announce("place", event),
    nextMark: () => live.nextMark(),
    requestBuild: (circuit) => live.requestBuild(circuit),
    createWorker: options.placeWorker === null ? undefined : (options.placeWorker ?? (await placeWorkerFactory())),
  })

  const terminals = new TerminalHost({ cwd: projectRoot(root), spawn: options.terminal?.spawn ?? loadPty, ...(options.terminal?.shell ? { shell: options.terminal.shell } : {}) })

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => sendError(res, error, root))
  })
  server.requestTimeout = REQUEST_TIMEOUT_MS
  server.maxConnections = MAX_CONNECTIONS

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "Unexpected Host header")
    const origin = req.headers.origin
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
      throw new HttpError(403, "Cross-origin requests are not allowed")
    }
    const url = new URL(req.url ?? "/", `http://${host}`)
    if (!url.pathname.startsWith("/api/")) return serveStatic(url.pathname, res)

    const given = req.headers["x-copperflow-token"]
    if (typeof given !== "string" || !sameToken(given, token)) throw new HttpError(403, "Missing or wrong session token")

    /** Builds the circuit a history entry's file belongs to, when there is one. */
    const rebuild = (file: string) => {
      const circuit = builtFrom(file)
      if (circuit !== undefined) live.requestBuild(circuit)
    }
    /** The live design when it is current for the circuit file, else a fresh build. */
    const designOf = async (circuit: string) => (await live.currentDesign(circuit)) ?? (await building.builder.build(root, circuit))

    const route = `${req.method} ${url.pathname}`
    const query = (name: string) => {
      const value = url.searchParams.get(name)
      if (!value) throw new HttpError(400, `Missing ${name}`)
      return value
    }
    const stop = () => (options.onStop ?? (() => void studio.close()))()
    const control = controlRoute(route, projectRoot(root), { stop, focus: options.onFocus, host: options.host })
    if (control !== undefined) return send(res, control)
    // The Files tab: the folder as a list (JSON) and one file for the preview (JSON text, or an image's own bytes).
    const files = await fileRoute(route, url.searchParams, root)
    if (files !== undefined && "json" in files) return send(res, files.json)
    if (files !== undefined) return void res.writeHead(200, { ...SECURITY_HEADERS, ...files.headers }).end(files.bytes)
    // Library → Modules, Make module and Add to board.
    const modules = await moduleRoute(route, { root, body: () => readJson(req), build: designOf, nextMark: () => live.nextMark(), requestBuild: (file) => live.requestBuild(file) })
    if (modules !== undefined) return send(res, modules)
    // The terminal panel: a shell in the project folder; its output comes as an event stream.
    if (route === "GET /api/terminal/stream") return terminals.stream(query("id"), res, SECURITY_HEADERS)
    const terminal = await terminalRoute(route, { root: projectRoot(root), terminals, body: () => readJson(req), ...(options.terminal?.launch ? { launch: options.terminal.launch } : {}) })
    if (terminal !== undefined) return send(res, terminal)
    switch (route) {
      case "GET /api/events":
        return openEvents(res)
      // The agent's MCP process says what it is doing; every open viewer hears it as an "activity" event.
      case "POST /api/activity":
        live.announce("activity", AgentActivitySchema.parse(await readJson(req)))
        return send(res, { told: true })
      case "GET /api/circuits":
        return send(res, await listCircuits(root))
      case "GET /api/sheets":
        return send(res, await listSheets(root))
      case "GET /api/project":
        return send(res, { name: basename(root) })
      case "GET /api/project-memory":
        return send(res, { text: (await readProject(root)) ?? null })
      case "GET /api/circuit": {
        const { model, annotations, violations, file: name } = await loadCircuit(root, query("file"))
        return send(res, { file: name, model, annotations, violations })
      }
      // Builds name the file without parsing it: a file with a syntax error still has a (failed) build.
      case "GET /api/build":
        return send(res, live.getBuild((await resolveCircuit(root, query("file"))).file))
      case "GET /api/history":
        return send(res, await listHistory(root, Number(url.searchParams.get("limit") ?? 50) || 50))
      // A change shown on the board: both sides built on request, through the Studio's own engine.
      case "GET /api/change":
        return send(res, await changeShown(root, url.searchParams, building.builder))
      case "POST /api/build": {
        const body = Bodies.build.parse(await readJson(req))
        live.requestBuild((await resolveCircuit(root, body.file)).file)
        return send(res, { status: "building" }, 202)
      }
      case "POST /api/edit": {
        const body = Bodies.edit.parse(await readJson(req))
        const result = await editCircuit(root, body.file, body.edits, { author: "human", summary: body.summary, engine: { build: (_root, circuit) => designOf(circuit) } })
        // After the write and before the build it asks for: a build with a larger start mark read this change.
        const writeMark = live.nextMark()
        live.requestBuild(result.entry.file)
        return send(res, { entryId: result.entry.id, violations: result.violations, writeMark })
      }
      // The new sheet file rides on the circuit file's entry, so the build that follows reads both.
      case "POST /api/make-sheet": {
        const { file: name, preview, ...request } = Bodies.makeSheet.parse(await readJson(req))
        if (preview) return send(res, await previewSubSheet(root, name, request))
        const result = await makeSubSheet(root, name, request, { author: "human", engine: { build: (_root, circuit) => designOf(circuit) } })
        const writeMark = live.nextMark()
        live.requestBuild(result.entry.file)
        return send(res, { entryId: result.entry.id, preview: result.preview, writeMark })
      }
      case "POST /api/rename-parts": {
        const body = Bodies.renameParts.parse(await readJson(req))
        const { entry } = await renameDesignators(root, body.file, body.mapping, { author: "human", summary: body.summary, engine: { build: (_root, circuit) => designOf(circuit) } })
        const writeMark = live.nextMark()
        live.requestBuild(entry.file)
        return send(res, { entryId: entry.id, writeMark })
      }
      case "POST /api/new-circuit": {
        const body = Bodies.newCircuit.parse(await readJson(req))
        const target = projectPath(root, body.file)
        const entry = await createCircuitFile(root, target, boardSkeleton({ width: body.width, height: body.height }), { author: "human", summary: `create ${target} (empty, ${body.width} × ${body.height} mm board)` })
        live.requestBuild(entry.file)
        return send(res, { file: entry.file, entryId: entry.id })
      }
      // Copper goes to the layout file beside the circuit; the built design tells which tracks start on locked parts.
      case "POST /api/layout": {
        const body = LayoutBody.parse(await readJson(req))
        const result = await applyLayoutEdits(root, body.file, body.edits, { author: "human", summary: body.summary, design: designOf, ...(body.sheet ? { sheet: body.sheet } : {}) })
        const writeMark = live.nextMark()
        live.requestBuild(circuitPathFor(result.file))
        return send(res, { entryId: result.entry.id, created: result.created, writeMark })
      }
      // The run goes on after the answer; its progress and its end come as "route" events.
      case "POST /api/route": {
        const body = Bodies.route.parse(await readJson(req))
        if (router.running !== undefined) throw new HttpError(409, `The board of ${router.running} is being routed; cancel it or wait for it to end`)
        return send(res, { status: "routing", file: await router.start(body.file, body.scope) }, 202)
      }
      case "POST /api/route/cancel":
        return send(res, { cancelled: router.cancel() })
      // The run goes on after the answer; its progress and its end come as "place" events.
      case "POST /api/autoplace": {
        const body = Bodies.autoplace.parse(await readJson(req))
        if (placer.running !== undefined) throw new HttpError(409, `The board of ${placer.running} is being placed; cancel it or wait for it to end`)
        if (router.running !== undefined) throw new HttpError(409, `The board of ${router.running} is being routed; cancel it or wait for it to end`)
        return send(res, { status: "placing", file: await placer.start(body.file, body.scope, body.fit ?? false) }, 202)
      }
      case "POST /api/autoplace/cancel":
        return send(res, { cancelled: placer.cancel() })
      case "POST /api/fit-board": {
        const body = Bodies.fitBoard.parse(await readJson(req))
        const circuit = await resolveCircuit(root, body.file)
        const fit = fitBoardEdit(await building.builder.build(root, circuit.file), body.margin)
        if ("error" in fit) throw new HttpError(400, fit.error)
        const result = await editCircuit(root, circuit.file, [fit.edit], { author: "human", summary: fit.summary })
        const writeMark = live.nextMark()
        live.requestBuild(circuit.file)
        return send(res, { entryId: result.entry.id, summary: fit.summary, writeMark })
      }
      case "POST /api/import-board": {
        const body = Bodies.importBoard.parse(await readJson(req))
        if (/\.kicad_pcb$/i.test(body.name)) {
          // A KiCad board is a whole new circuit, named after the board file; the Studio opens it.
          const made = await importKicad(root, { kicad: body.name, text: body.text }, { author: "human", caller: "studio", engine: building.builder })
          const writeMark = live.nextMark()
          live.requestBuild(made.file)
          return send(res, { entryId: made.entry.id, summary: formatKicadImport(made).join("\n"), writeMark, file: made.file })
        }
        const circuit = await resolveCircuit(root, body.file)
        const result = await importBoard(root, circuit.file, { dxf: { name: body.name, text: body.text } }, { author: "human", engine: building.builder })
        const writeMark = live.nextMark()
        live.requestBuild(circuit.file)
        return send(res, { entryId: result.entry.id, summary: formatBoardImport(result)[0], writeMark })
      }
      case "POST /api/import-graphic": {
        const body = Bodies.importGraphic.parse(await readJson(req))
        const circuit = await resolveCircuit(root, body.file)
        const options = { source: { name: body.name, text: body.text }, layer: body.layer, width: body.width, fill: body.fill, name: body.title, net: body.net }
        const result = await importGraphic(root, circuit.file, options, { author: "human", engine: building.builder })
        const writeMark = live.nextMark()
        live.requestBuild(circuit.file)
        return send(res, { entryId: result.entry.id, summary: formatGraphicImport(result).slice(0, 2).join(" "), writeMark })
      }
      // The Layer panel's reference images: a picked image comes as base64, so this body may be larger than others.
      case "POST /api/reference": {
        const body = ReferenceBody.parse(await readJson(req, MAX_REFERENCE_BODY))
        const result = await referenceRoute(root, body)
        const writeMark = live.nextMark()
        live.requestBuild((await resolveCircuit(root, body.file)).file)
        return send(res, { ...result, writeMark })
      }
      case "POST /api/unroute": {
        const body = Bodies.unroute.parse(await readJson(req))
        const layout = await resolveLayoutFile(root, layoutNameOf(body.file))
        const source = await readIfThere(layout.path)
        const records = source === undefined ? [] : readLayoutText(source, layout.file).records
        // A router track starting on a part locked since counts as locked: it is left and named, not refused with the rest.
        const locked = await lockedPartsAt(layout.circuitPath)
        const lockedPart = locked.size === 0 ? undefined : lockedStart(locked, await designOf(layout.circuit))
        const tracks = records.filter((r): r is TrackRecord => r.t === "track")
        const { edits, skipped, kept } = unrouteEdits({ tracks, vias: records.filter((r) => r.t === "via") }, { ...(body.ids ? { ids: body.ids } : {}), ...(lockedPart ? { lockedPart: (track) => lockedPart(tracks.find((one) => one.id === track.id) as TrackRecord) } : {}) })
        if (edits.length === 0) {
          const none = body.ids ? "None of the selected copper was made by the router and unlocked; Unroute removes only that" : "The board has no unlocked router copper to remove"
          throw new HttpError(400, skipped.length === 0 ? none : `${none}: ${skipped.join("; ")}`)
        }
        const result = await applyLayoutEdits(root, layout.circuit, edits, { author: "human", summary: unrouteSummary(edits, skipped, kept.length), design: designOf })
        const writeMark = live.nextMark()
        live.requestBuild(layout.circuit)
        return send(res, { entryId: result.entry.id, summary: result.entry.summary, writeMark })
      }
      case "POST /api/lock": {
        const body = Bodies.lock.parse(await readJson(req))
        const { model } = await loadCircuit(root, body.file)
        const now = new Date().toISOString()
        const next = await updateAnnotations(root, body.file, (a) =>
          body.locked ? lockParts(a, model, body.parts, now) : unlockParts(a, body.parts),
        )
        return send(res, next)
      }
      case "POST /api/mark": {
        const { file: name, ...input } = Bodies.mark.parse(await readJson(req))
        let id = ""
        await updateAnnotations(root, name, (a) => {
          const result = addMark(a, input, new Date().toISOString())
          id = result.mark.id
          return result.annotations
        })
        return send(res, { id })
      }
      case "POST /api/unmark": {
        const body = Bodies.unmark.parse(await readJson(req))
        return send(res, await updateAnnotations(root, body.file, (a) => removeMark(a, body.id)))
      }
      case "POST /api/rules": {
        const body = Bodies.rules.parse(await readJson(req))
        const entry = await setFilletRadius(root, body.filletRadius ?? undefined, { author: "human" })
        // The write's mark, as an edit's: a build that started after it read the new radius. The open circuit is built now
        // (the watcher builds every circuit again when rules.yaml changes, but later), so the mark is met soon.
        const writeMark = live.nextMark()
        if (body.file) live.requestBuild((await loadCircuit(root, body.file)).file)
        return send(res, { entryId: entry.id, summary: entry.summary, writeMark })
      }
      case "GET /api/parts":
        return send(res, { library: await listParts(root), builtin: BUILTIN_PARTS })
      case "GET /api/part":
        return send(res, await partScreen(root, query("id")))
      case "GET /api/part-datasheet": {
        const sheet = await datasheetPdf(root, query("id"), query("file"))
        res.writeHead(200, { ...SECURITY_HEADERS, "content-type": "application/pdf", "content-disposition": `inline; filename="${sheet.name}"`, "cache-control": "no-store" })
        res.end(sheet.bytes)
        return
      }
      case "POST /api/tick": {
        const ticked = await tickChecklist(root, Bodies.tick.parse(await readJson(req)))
        if ("changed" in ticked) return sendRefusal(res, 409, "verification.md changed since the screen showed it; it shows the file as it is now", { checklist: ticked.changed })
        return send(res, ticked)
      }
      case "POST /api/place": {
        const { file: name, ...request } = Bodies.place.parse(await readJson(req))
        const result = await placePart(root, name, request, { author: "human" })
        live.requestBuild(result.entry.file)
        return send(res, { entryId: result.entry.id, name: result.name })
      }
      case "POST /api/verify": {
        const body = Bodies.verify.parse(await readJson(req))
        // The person types the id back, as in the CLI, so a stray click cannot verify a part.
        if (body.confirm.trim() !== body.id) throw new HttpError(400, `Type ${body.id} exactly to confirm`)
        // Every item of verification.md ticked for the part as it is now; the CLI's verify does not ask this.
        const open = await checklistRefusal(root, body.id)
        if (open !== undefined) throw new HttpError(400, open)
        await verifyPart(root, body.id, { by: body.by, against: body.against }, new Date().toISOString())
        return send(res, { id: body.id })
      }
      case "POST /api/import-part": {
        const body = Bodies.importPart.parse(await readJson(req))
        const now = new Date().toISOString()
        const result = await importLcscPart(root, body.lcsc, { now, replace: body.replace === true, ...(body.id ? { id: body.id } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) })
        const { id, lcsc, part, files, pads, notes } = result
        return send(res, { id, lcsc, title: part.title, pins: Object.keys(part.pins).length, pads, files, notes, terms: COMMERCIAL_NOTE })
      }
      case "POST /api/create-part": {
        const { replace, ...input } = Bodies.createPart.parse(await readJson(req))
        const result = await writeNewPart(root, input, { now: new Date().toISOString(), replace: replace === true })
        const { id, part, files, notes, verification, checklist } = result
        return send(res, { id, title: part.title, pins: Object.keys(part.pins).length, footprint: part.footprint, files, notes, verification, checklist })
      }
      case "GET /api/bom": {
        const circuit = (await loadCircuit(root, query("file"))).file
        return send(res, await bomWithReport(root, circuit, { design: await designOf(circuit) }))
      }
      case "POST /api/package": {
        const circuit = (await loadCircuit(root, Bodies.build.parse(await readJson(req)).file)).file
        return send(res, await exportPackage(root, circuit, { design: await designOf(circuit) }))
      }
      // The fabrication files go beside the circuit. Not while the router runs (it would export the board before the
      // run's copper); the export takes the design in the project's write queue, so no write lands between the two.
      case "POST /api/export": {
        const circuit = (await resolveCircuit(root, Bodies.build.parse(await readJson(req)).file)).file
        if (router.running !== undefined) throw new HttpError(409, `The board of ${router.running} is being routed; cancel it or wait for it to end before exporting`)
        const result = await exportFabrication(root, circuit, { engine: { build: (_root, file) => designOf(file) }, ...(options.canvas ? { canvas: options.canvas } : {}) })
        if (!result.written) throw new HttpError(422, `No fabrication files written: ${result.errors.join("; ")}`)
        return send(res, result)
      }
      // The design as one web page beside the circuit; written for a design with errors too, as copperflow html does.
      case "POST /api/html": {
        const circuit = (await resolveCircuit(root, Bodies.build.parse(await readJson(req)).file)).file
        return send(res, await exportHtml(root, circuit, { engine: { build: (_root, file) => designOf(file) } }))
      }
      // Undo and redo write the file too: their write mark, as an edit's, lets the keys wait for the build that read them.
      case "POST /api/undo": {
        const body = Bodies.undo.parse(await readJson(req))
        const entry = await undoChange(root, { author: "human", design: designOf, ...(body.id ? { id: body.id } : {}) })
        const writeMark = live.nextMark()
        rebuild(entry.file)
        return send(res, { entryId: entry.id, summary: entry.summary, writeMark })
      }
      case "POST /api/redo": {
        const body = Bodies.redo.parse(await readJson(req))
        const entry = await redoChange(root, { author: "human", design: designOf, ...(body.id ? { id: body.id } : {}) })
        const writeMark = live.nextMark()
        rebuild(entry.file)
        return send(res, { entryId: entry.id, summary: entry.summary, writeMark })
      }
      default:
        throw new HttpError(404, `No route ${route}`)
    }
  }

  async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      throw new HttpError(400, "Bad path")
    }
    const relative = decoded === "/" ? "index.html" : decoded.slice(1)
    const path = resolve(staticDir, relative)
    if (decoded.includes("\0") || !isInside(staticDir, path)) throw new HttpError(404, "Not found")
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, "Not found")
    const type = TYPES[extname(path)] ?? "application/octet-stream"
    res.writeHead(200, { "content-type": type, "cache-control": "no-store", ...SECURITY_HEADERS })
    const content = await readFile(path)
    res.end(content)
  }

  function openEvents(res: ServerResponse): void {
    if (streams.size >= maxStreams) throw new HttpError(429, "Too many open event streams")
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
      ...SECURITY_HEADERS,
    })
    res.write(": connected\n\n")
    streams.add(res)
    idle?.streams(streams.size)
    const unsubscribe = live.subscribe((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS)
    res.on("close", () => {
      clearInterval(heartbeat)
      unsubscribe()
      streams.delete(res)
      idle?.streams(streams.size)
    })
  }

  await new Promise<void>((done, fail) => {
    server.once("error", fail)
    server.listen(options.port ?? DEFAULT_PORT, "127.0.0.1", () => done())
  }).catch(async (error: unknown) => {
    await building.stop()
    throw error
  })
  const address = server.address()
  port = typeof address === "object" && address ? address.port : 0
  live.start()
  const idle = options.idleMs !== undefined && options.onIdle ? watchIdle(options.idleMs, options.onIdle) : undefined

  const studio: Studio = {
    url: `http://127.0.0.1:${port}`,
    token,
    openUrl: `http://127.0.0.1:${port}/#token=${token}`,
    close: async () => {
      idle?.stop()
      router.cancel()
      placer.cancel()
      terminals.closeAll()
      live.stop()
      await building.stop()
      for (const stream of streams) stream.end()
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  }
  return studio
}

/** The layout file a request names: itself, or the one beside a circuit file. */
function layoutNameOf(file: string): string {
  if (isLayoutFile(file)) return file
  try {
    return layoutPathFor(file)
  } catch (error) {
    throw new HttpError(400, (error as Error).message)
  }
}

/** The given builder, or a new engine that the Studio owns and so stops when it closes. */
function builderFor(given: DesignBuilder | undefined): { builder: DesignBuilder; stop(): Promise<void> } {
  if (given) return { builder: given, stop: async () => undefined }
  const engine = new Engine()
  return { builder: engine, stop: () => engine.stop() }
}

function send(res: ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...SECURITY_HEADERS })
  res.end(JSON.stringify({ ok: true, data }))
}

/** A refusal that carries data for the page, such as the file as it is now. */
function sendRefusal(res: ServerResponse, status: number, error: string, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...SECURITY_HEADERS })
  res.end(JSON.stringify({ ok: false, error, data }))
}

function sendError(res: ServerResponse, error: unknown, root: string): void {
  // Node system errors (EPERM, ENOENT, ...) carry a string code and paths; they are not user errors.
  const unexpected = !(error instanceof EditError) && typeof (error as { code?: unknown })?.code === "string"
  if (unexpected) console.error("copperflow studio:", error)
  const status = unexpected
    ? 500
    : error instanceof HttpError
      ? error.status
      : error instanceof EditError
        ? { locked: 409, readonly: 409, not_found: 404, invalid: 400, parse: 400 }[error.code]
        : 400
  const message = unexpected
    ? "Internal error; see the terminal running copperflow studio"
    : error instanceof ZodError
      ? error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")
      : (error as Error).message.split(root).join(".")
  if (res.headersSent) {
    res.end()
    return
  }
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...SECURITY_HEADERS })
  res.end(JSON.stringify({ ok: false, error: message }))
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new HttpError(413, "Request body is too large")
    chunks.push(chunk as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
