// The Studio's module routes: the shelf and the libraries as cards (Library → Modules), Make module (a selection, a
// sub-sheet or the open sheet, described and saved to the shelf) and Add to board (a module copied into the project and
// added as an instance). The server checks Host, Origin and the key before these run; the core does every write.
import { readFile } from "node:fs/promises"
import { z } from "zod"
import { editCircuit, loadCircuit, makeSubSheet, previewSubSheet } from "../core/index.js"
import { instanceEdit, sheetFileFor } from "../core/instance-requests.js"
import { allLibraryModules, isLibraryName, useLibraryModule } from "../core/library-modules.js"
import { checkModuleName, modulePartCount, saveModule, shelfModules, useModule, type ShelfModule } from "../core/modules.js"
import { cardGaps, readCard, type CardPort } from "../core/sheet-card.js"
import { resolveInRoot } from "../core/workspace.js"
import type { Design } from "../engine/design.js"
import { CARD_LIMITS, PORT_TYPES } from "../engine/sheet-ports.js"
import { HttpError } from "./http-error.js"

/** A module as Library → Modules lists it. */
export interface ModuleCard {
  /** `<Name>` on the shelf, `<library>/<Name>` in a library: what Add to board sends. */
  name: string
  does?: string
  ports: CardPort[]
  parts: number
  verifiedBy?: string
  /** "shelf", or the library's name and kind. */
  from: string
}

/** Make module: where the sheet comes from, as the dialog shows it. */
export interface MakeModulePreview {
  source: "selection" | "instance" | "sheet"
  /** The sheet file the module is saved from: the new one for a selection. */
  sheetFile: string
  name: string
  does?: string
  ports: CardPort[]
  /** The shelf has a module of this name already: saving needs replace. */
  onShelf: boolean
}

const SHEET_NAME = /^[A-Z][A-Za-z0-9_]*$/
const SHEET_FILE = /\.sheet\.tsx$/
/** Ports an added module joins to the board's net of the same name: one supply and one ground for every copy. */
const SHARED_PORT_TYPES: ReadonlySet<string> = new Set(["ground", "power_in"])
const MAX_INSTANCE_TRIES = 1000

const portChange = z.object({ type: z.enum(PORT_TYPES).optional(), carries: z.string().max(CARD_LIMITS.carries).optional() }).strict()
const MakeModuleBody = z.object({
  file: z.string().min(1).max(500),
  name: z.string().min(1).max(64),
  parts: z.array(z.string().max(64)).max(500).optional(),
  instance: z.string().max(200).optional(),
  does: z.string().max(CARD_LIMITS.does).optional(),
  ports: z.record(z.string().max(64), portChange).optional(),
  replace: z.boolean().optional(),
  preview: z.boolean().optional(),
})
const UseModuleBody = z.object({
  file: z.string().min(1).max(500),
  module: z.string().min(1).max(200),
  name: z.string().min(1).max(64).optional(),
  page: z.string().max(64).optional(),
})
type MakeModuleRequest = z.infer<typeof MakeModuleBody>

export interface ModuleRouteContext {
  root: string
  body(): Promise<unknown>
  build(file: string): Promise<Design>
  /** The server's write mark: a build that starts after a write holds it. */
  nextMark(): number
  requestBuild(circuit: string): void
}

/** After a write: its mark, with the circuit's build asked for. */
function written(context: ModuleRouteContext, circuit: string): number {
  const mark = context.nextMark()
  context.requestBuild(circuit)
  return mark
}

/** The answer to a module route, or undefined when the route is not one of them. */
export async function moduleRoute(route: string, context: ModuleRouteContext): Promise<unknown> {
  if (route === "GET /api/modules") return moduleCards()
  if (route === "POST /api/make-module") return makeModule(context, MakeModuleBody.parse(await context.body()))
  if (route === "POST /api/use-module") return addModule(context, UseModuleBody.parse(await context.body()))
  return undefined
}

const cardOf = (module: ShelfModule, from: string): ModuleCard => ({
  name: module.name,
  ...(module.card.does ? { does: module.card.does } : {}),
  ports: module.card.ports,
  parts: modulePartCount(module.text),
  ...(module.verifiedBy ? { verifiedBy: module.verifiedBy } : {}),
  from,
})

/** The shelf's modules, then every library's that can be read. */
export async function moduleCards(): Promise<ModuleCard[]> {
  const shelf = (await shelfModules()).map((module) => cardOf(module, "shelf"))
  const libraries = (await allLibraryModules()).map((module) => cardOf(module, module.from ?? module.library.name))
  return [...shelf, ...libraries]
}

/** The sheet the request makes a module of, and its card as written now (none for a selection). */
async function sourceOf(root: string, request: MakeModuleRequest): Promise<Omit<MakeModulePreview, "name" | "onShelf">> {
  if (request.parts !== undefined && request.parts.length > 0) {
    if (!SHEET_NAME.test(request.name)) throw new HttpError(400, `${request.name} cannot name a sheet: start with a capital letter and use letters, digits and "_"`)
    const preview = await previewSubSheet(root, request.file, { name: request.name, parts: request.parts })
    return { source: "selection", sheetFile: preview.file, ports: preview.ports.map((port) => ({ name: port.name })) }
  }
  let sheetFile: string
  let source: MakeModulePreview["source"]
  if (request.instance !== undefined) {
    const circuit = await loadCircuit(root, request.file)
    const instance = circuit.model.parts.find((part) => part.name === request.instance)
    if (!instance || !SHEET_NAME.test(instance.tag)) throw new HttpError(400, `${request.instance} is not a sub-sheet instance of ${circuit.file}`)
    sheetFile = sheetFileFor(circuit, instance.tag).file
    source = "instance"
  } else if (SHEET_FILE.test(request.file)) {
    sheetFile = (await loadCircuit(root, request.file)).file
    source = "sheet"
  } else {
    throw new HttpError(400, "Select the parts that make the module, or a sub-sheet, or open a sheet file")
  }
  const card = readCard(await readFile(resolveInRoot(root, sheetFile), "utf8"))
  return { source, sheetFile, ports: card.ports, ...(card.does ? { does: card.does } : {}) }
}

/** The card the dialog sent over the one written: a port keeps what the dialog left out. */
function mergedCard(current: Omit<MakeModulePreview, "name" | "onShelf">, request: MakeModuleRequest): { does?: string; ports: CardPort[] } {
  const ports = current.ports.map((port) => {
    const sent = request.ports?.[port.name]
    const type = sent?.type ?? port.type
    const carries = sent?.carries !== undefined ? sent.carries.trim() : port.carries
    return { name: port.name, ...(type ? { type } : {}), ...(carries ? { carries } : {}) }
  })
  const does = request.does !== undefined ? request.does.trim() : current.does
  return { ...(does ? { does } : {}), ports }
}

async function makeModule(context: ModuleRouteContext, request: MakeModuleRequest): Promise<unknown> {
  const { root } = context
  const name = checkModuleName(request.name)
  const source = await sourceOf(root, request)
  const onShelf = (await shelfModules()).some((module) => module.name === name)
  if (request.preview) return { ...source, name, onShelf } satisfies MakeModulePreview
  const card = mergedCard(source, request)
  const gaps = cardGaps(card)
  if (gaps.length > 0) throw new HttpError(400, `Say what the module does and give each port a type or what it carries: ${gaps.join(", ")} missing`)
  if (onShelf && !request.replace) throw new HttpError(409, `The shelf has a module ${name} already; tick Replace to overwrite it, or pick another name`)
  const entries: string[] = []
  let sheetFile = source.sheetFile
  if (source.source === "selection") {
    const made = await makeSubSheet(root, request.file, { name, parts: request.parts ?? [] }, { author: "human", engine: { build: (_root, circuit) => context.build(circuit) } })
    entries.push(made.entry.id)
    sheetFile = made.preview.file
    written(context, made.entry.file)
  }
  // A sheet whose card is as the dialog sent it is saved as it is: no history entry that changes nothing.
  if (JSON.stringify(card) !== JSON.stringify({ ...(source.does ? { does: source.does } : {}), ports: source.ports })) {
    const ports = Object.fromEntries(card.ports.map((port) => [port.name, { ...(port.type ? { type: port.type } : {}), carries: port.carries ?? null }]))
    const described = await editCircuit(root, sheetFile, [{ kind: "describeSheet", does: card.does ?? null, ports }], { author: "human", summary: `describe ${sheetFile} for the module ${name}` })
    entries.push(described.entry.id)
  }
  const errorsOf = async (file: string) => (await context.build(file)).diagnostics.filter((d) => d.severity === "error").map((d) => d.message)
  const message = await saveModule(root, { file: sheetFile, name, replace: request.replace === true }, errorsOf)
  const writeMark = written(context, source.source === "selection" ? request.file : sheetFile)
  return { message, sheetFile, entryIds: entries, writeMark }
}

/** The instance's name: the one asked for, else the sheet's name and the first number no part or instance has. */
function instanceName(taken: ReadonlySet<string>, sheet: string, asked: string | undefined): string {
  if (asked !== undefined) {
    if (taken.has(asked)) throw new HttpError(409, `The circuit has a part or instance ${asked} already`)
    return asked
  }
  for (let n = 1; n < MAX_INSTANCE_TRIES; n++) if (!taken.has(`${sheet}${n}`)) return `${sheet}${n}`
  throw new HttpError(409, `No free name for another ${sheet}`)
}

async function addModule(context: ModuleRouteContext, request: z.infer<typeof UseModuleBody>): Promise<unknown> {
  const { root } = context
  const before = await loadCircuit(root, request.file)
  if (SHEET_FILE.test(before.file)) throw new HttpError(400, "Open a circuit (*.circuit.tsx) to add a module to its board")
  const sheet = request.module.slice(request.module.lastIndexOf("/") + 1)
  // A taken name is refused before anything is copied, so a refused request leaves no files behind.
  if (request.name !== undefined) instanceName(new Set(before.model.parts.map((part) => part.name)), sheet, request.name)
  const copied = isLibraryName(request.module) ? await useLibraryModule(root, { module: request.module, file: before.file }, "human") : await useModule(root, { module: request.module, file: before.file })
  const circuit = await loadCircuit(root, before.file)
  const sheetFile = sheetFileFor(circuit, sheet).file
  const card = readCard(await readFile(resolveInRoot(root, sheetFile), "utf8"))
  const connections = Object.fromEntries(card.ports.filter((port) => port.type !== undefined && SHARED_PORT_TYPES.has(port.type)).map((port) => [port.name, port.name]))
  const name = instanceName(new Set(circuit.model.parts.map((part) => part.name)), sheet, request.name)
  const edit = await instanceEdit(root, circuit, { sheet, name, connections, ...(request.page ? { page: request.page } : {}) })
  const result = await editCircuit(root, circuit.file, [edit], { author: "human", summary: `add the module ${request.module} as ${name}`, engine: { build: (_root, file) => context.build(file) } })
  const joined = Object.keys(connections)
  const note = joined.length === 0 ? "No port is connected yet: wire them on the schematic." : `${joined.join(", ")} joined to the nets of the same name; wire the other ports on the schematic.`
  return { entryId: result.entry.id, instance: name, copied, note, writeMark: written(context, result.entry.file) }
}
