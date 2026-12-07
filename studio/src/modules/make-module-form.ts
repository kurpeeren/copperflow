// Make module and Library → Modules as plain functions: what the module is made from (the selection, a sub-sheet's
// symbol or the open sheet), the dialog's port rows and what it refuses, and a module's line in the list. Pure; plain
// TypeScript with .js imports, so the tests can run it.
import { sheetFileIn } from "../../../src/core/selectors.js"
import { cutRefusal } from "../../../src/core/sheet-cut.js"
import type { CircuitModel } from "../../../src/core/types.js"
import { CARD_LIMITS, PORT_TYPES } from "../../../src/engine/sheet-ports.js"
import type { MakeModulePreview, ModuleCard } from "../../../src/studio/module-routes.js"

export type { MakeModulePreview, ModuleCard }
export { CARD_LIMITS, PORT_TYPES }

/** What the module is made from: parts of the open circuit, one sub-sheet instance of it, or the open sheet file. */
export interface ModuleSource {
  file: string
  parts?: string[]
  instance?: string
}

const SHEET_FILE = /\.sheet\.tsx$/
/** A module's name is also its sheet's: a capital letter, then letters, digits and "_". */
const MODULE_NAME = /^[A-Z][A-Za-z0-9_]{0,63}$/
export const MODULE_NAME_HINT = "A module's name starts with a capital letter, then letters, digits and _ (RelayDriver)."
const PORTS_LINE_LIMIT = 90

/** Where Make module… takes the module from, or why it does not open. */
export function makeModuleSource(file: string | undefined, model: CircuitModel | undefined, names: readonly string[]): ModuleSource | { message: string } {
  if (!file) return { message: "Open a circuit or a sheet first." }
  const sheetOpen = SHEET_FILE.test(file)
  if (names.length === 0) return sheetOpen ? { file } : { message: "Select the parts that make the module, or a sub-sheet's symbol, first; or open a sheet." }
  if (!model) return { message: "Wait for the circuit to load, then try again." }
  const picked = [...new Set(names)]
  if (picked.length === 1 && sheetFileIn(model, picked[0] as string) !== undefined) return { file, instance: picked[0] as string }
  const refusal = cutRefusal(model, picked)
  return refusal === undefined ? { file, parts: picked } : { message: refusal }
}

export const moduleNameProblem = (name: string): string | undefined => (MODULE_NAME.test(name) ? undefined : MODULE_NAME_HINT)

/** A port as the dialog edits it: "" is no type, or nothing written. */
export interface PortDraft {
  name: string
  type: string
  carries: string
}

/** The preview's ports as rows; what the person typed already stays. */
export function portDrafts(preview: MakeModulePreview, typed: readonly PortDraft[] = []): PortDraft[] {
  return preview.ports.map((port) => typed.find((row) => row.name === port.name) ?? { name: port.name, type: port.type ?? "", carries: port.carries ?? "" })
}

/** What the card still lacks, as the server would refuse it; undefined when it can be saved. */
export function cardProblem(does: string, ports: readonly PortDraft[]): string | undefined {
  if (does.trim() === "") return "Say in one line what the module does."
  const open = ports.filter((port) => port.type === "" && port.carries.trim() === "").map((port) => port.name)
  if (open.length > 0) return `Give ${open.join(", ")} a type or what ${open.length === 1 ? "it carries" : "they carry"}.`
  return undefined
}

/** The body of POST /api/make-module. */
export function makeModuleBody(source: ModuleSource, name: string, does: string, ports: readonly PortDraft[], replace: boolean) {
  const card = Object.fromEntries(ports.map((port) => [port.name, { ...(port.type ? { type: port.type } : {}), carries: port.carries.trim() }]))
  return { ...source, name, does: does.trim(), ports: card, ...(replace ? { replace: true } : {}) }
}

/** What the dialog says it will do. */
export function sourceNote(preview: MakeModulePreview, source: ModuleSource): string {
  if (preview.source === "selection") return `Moves ${source.parts?.length ?? 0} part${source.parts?.length === 1 ? "" : "s"} into ${preview.sheetFile}, then saves it to your shelf.`
  return `Saves ${preview.sheetFile} to your shelf${preview.source === "instance" ? `, the sheet of ${source.instance}` : ""}.`
}

/** `V12 (power_in), GND (ground), CTRL (input), …`, short enough for one line. */
export function portsLine(card: ModuleCard): string {
  if (card.ports.length === 0) return "no ports"
  const all = card.ports.map((port) => (port.type ? `${port.name} (${port.type})` : port.name)).join(", ")
  return all.length > PORTS_LINE_LIMIT ? `${all.slice(0, PORTS_LINE_LIMIT - 1)}…` : all
}

export function moduleMatches(card: ModuleCard, needle: string): boolean {
  if (needle === "") return true
  return [card.name, card.does ?? "", ...card.ports.map((port) => port.name)].some((text) => text.toLowerCase().includes(needle))
}
