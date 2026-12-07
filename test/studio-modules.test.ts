import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveCircuit } from "../src/core/workspace.js"
import { buildDesign } from "../src/engine/design.js"
import { ENGINE_FILES } from "../src/engine/engine.js"
import { collectProjectFiles } from "../src/engine/project-files.js"
import type { DesignBuilder } from "../src/studio/live.js"
import type { Studio } from "../src/studio/server.js"
import { CUT_MAIN } from "./helpers/cut-fixture.js"
import { retryLostConnect, startReachableStudio } from "./helpers/reachable-studio.js"

const FILE = "main.circuit.tsx"
const OTHER = "b/other.circuit.tsx"
const EMPTY_BOARD = `export default () => (
  <board width="30mm" height="30mm">
  </board>
)
`
const REPO_LIBRARY = fileURLToPath(new URL("../library", import.meta.url))
const builder: DesignBuilder = {
  build: async (root, file) => buildDesign(await collectProjectFiles(root, { include: ENGINE_FILES }), (await resolveCircuit(root, file)).file),
}
const KEPT = ["COPPERFLOW_MODULES", "COPPERFLOW_HOME", "COPPERFLOW_BUILTIN_LIBRARY"] as const
const before = KEPT.map((name) => process.env[name])
let root: string
let shelf: string
let home: string
let studio: Studio

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cf-studio-mod-"))
  shelf = await mkdtemp(join(tmpdir(), "cf-shelf-"))
  home = await mkdtemp(join(tmpdir(), "cf-home-"))
  process.env["COPPERFLOW_MODULES"] = shelf
  process.env["COPPERFLOW_HOME"] = home
  process.env["COPPERFLOW_BUILTIN_LIBRARY"] = join(home, "no-library")
  const staticDir = join(root, "static")
  await mkdir(staticDir)
  await writeFile(join(staticDir, "index.html"), "<html></html>")
  await writeFile(join(root, FILE), CUT_MAIN)
  await mkdir(join(root, "b"))
  await writeFile(join(root, OTHER), EMPTY_BOARD)
  studio = await startReachableStudio({ root, staticDir, builder, routeWorker: null, placeWorker: null })
})

afterEach(async () => {
  await studio.close()
  KEPT.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name]
    else process.env[name] = before[i]
  })
})

function api(path: string, body?: unknown) {
  return retryLostConnect(() =>
    fetch(`${studio.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-copperflow-token": studio.token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
}

async function data(response: Response) {
  const json = (await response.json()) as { ok: boolean; data?: unknown; error?: string }
  if (!json.ok) throw new Error(`${response.status} ${json.error}`)
  return json.data as any
}

async function refusal(response: Response) {
  return { status: response.status, error: ((await response.json()) as { error: string }).error }
}

const FILTER = {
  file: FILE,
  name: "Filter",
  parts: ["R5", "C3", "R6"],
  does: "RC low-pass on the input rail",
  ports: { VIN: { type: "power_in", carries: "5 V in" }, C3_pin2: { type: "output" }, "D[0:3]": { type: "bidirectional" } },
}

describe("Library → Modules", () => {
  test("an empty shelf and no library list no modules", async () => {
    expect(await data(await api("/api/modules"))).toEqual([])
  })

  test("the built-in library's modules come as cards: what they do, their ports and parts, not verified", async () => {
    process.env["COPPERFLOW_BUILTIN_LIBRARY"] = REPO_LIBRARY
    const cards = (await data(await api("/api/modules"))) as { name: string; ports: { name: string }[]; parts: number; verifiedBy?: string; from: string; does?: string }[]
    const relay = cards.find((card) => card.name === "copperflow/RelayDriver")
    expect(relay).toMatchObject({ parts: 7, from: expect.stringContaining("copperflow"), does: expect.stringContaining("relay") })
    expect(relay?.ports.map((port) => port.name)).toEqual(["V12", "GND", "CTRL", "COM", "NO", "NC"])
    expect(relay?.verifiedBy).toBeUndefined()
  })
})

describe("Make module", () => {
  test("the preview of a selection names the new sheet and its ports and writes nothing", async () => {
    const preview = await data(await api("/api/make-module", { file: FILE, name: "Filter", parts: FILTER.parts, preview: true }))
    expect(preview).toEqual({ source: "selection", sheetFile: "Filter.sheet.tsx", name: "Filter", onShelf: false, ports: [{ name: "C3_pin2" }, { name: "D[0:3]" }, { name: "VIN" }] })
    expect(await readdir(root)).not.toContain("Filter.sheet.tsx")
    expect(await readdir(shelf)).toEqual([])
  })

  test("a module that does not say what it does, or has a port with neither type nor carries, is refused before anything is written", async () => {
    expect(await refusal(await api("/api/make-module", { ...FILTER, does: "" }))).toEqual({ status: 400, error: expect.stringMatching(/does/) })
    const gap = await refusal(await api("/api/make-module", { ...FILTER, ports: { VIN: { type: "power_in" } } }))
    expect(gap).toEqual({ status: 400, error: expect.stringMatching(/port C3_pin2/) })
    expect(await readFile(join(root, FILE), "utf8")).toBe(CUT_MAIN)
    expect(await readdir(shelf)).toEqual([])
  })

  test("a selection becomes a sub-sheet, gets its card and goes to the shelf, unverified; the list shows it", async () => {
    const made = await data(await api("/api/make-module", FILTER))
    expect(made).toMatchObject({ sheetFile: "Filter.sheet.tsx", entryIds: ["c0001", "c0002"], writeMark: expect.any(Number) })
    expect(made.message).toMatch(/Saved Filter to the shelf\. It is NOT verified/)
    expect(await readFile(join(root, FILE), "utf8")).toContain(`<Filter name="Filter1"`)
    const sheet = await readFile(join(shelf, "Filter", "Filter.sheet.tsx"), "utf8")
    expect(sheet).toContain(`does="RC low-pass on the input rail"`)
    expect(sheet).toMatch(/<port name="VIN"[^>]*type="power_in"[^>]*carries="5 V in"/)
    const cards = await data(await api("/api/modules"))
    expect(cards).toEqual([{ name: "Filter", does: "RC low-pass on the input rail", ports: expect.any(Array), parts: 3, from: "shelf" }])
  })

  test("a name the shelf has already is refused unless Replace, and the preview says so", async () => {
    await data(await api("/api/make-module", FILTER))
    const again = { file: FILE, name: "Filter", instance: "Filter1", does: "RC filter, second take", ports: {} }
    expect((await data(await api("/api/make-module", { ...again, preview: true }))).onShelf).toBe(true)
    expect(await refusal(await api("/api/make-module", again))).toEqual({ status: 409, error: expect.stringMatching(/tick Replace/) })
    const replaced = await data(await api("/api/make-module", { ...again, replace: true }))
    expect(replaced.sheetFile).toBe("Filter.sheet.tsx")
    expect(await readFile(join(shelf, "Filter", "Filter.sheet.tsx"), "utf8")).toContain("second take")
  })

  test("an open sheet file is saved as it is, its card filled from the dialog", async () => {
    await data(await api("/api/make-module", FILTER))
    const preview = await data(await api("/api/make-module", { file: "Filter.sheet.tsx", name: "Lowpass", preview: true }))
    expect(preview).toMatchObject({ source: "sheet", sheetFile: "Filter.sheet.tsx", does: "RC low-pass on the input rail" })
    expect(preview.ports.find((port: { name: string }) => port.name === "VIN")).toEqual({ name: "VIN", type: "power_in", carries: "5 V in" })
    await data(await api("/api/make-module", { file: "Filter.sheet.tsx", name: "Lowpass" }))
    expect(await readdir(shelf)).toEqual(["Filter", "Lowpass"])
  })

  test("without a selection, an instance or a sheet there is nothing to make a module of", async () => {
    expect(await refusal(await api("/api/make-module", { file: FILE, name: "Filter", preview: true }))).toEqual({ status: 400, error: expect.stringMatching(/Select the parts/) })
  })
})

describe("Add to board", () => {
  test("a shelf module is copied beside the circuit and added as an instance; its supply and ground ports join their nets", async () => {
    await data(await api("/api/make-module", FILTER))
    const added = await data(await api("/api/use-module", { file: OTHER, module: "Filter" }))
    expect(added).toMatchObject({ instance: "Filter1", entryId: "c0003", writeMark: expect.any(Number) })
    expect(added.note).toMatch(/^VIN joined/)
    expect(await readdir(join(root, "b"))).toContain("Filter.sheet.tsx")
    const text = await readFile(join(root, OTHER), "utf8")
    expect(text).toContain(`import Filter from "./Filter.sheet"`)
    expect(text).toMatch(/<Filter name="Filter1"[^>]*connections=\{\{ VIN: "VIN" \}\}/)
    const second = await data(await api("/api/use-module", { file: OTHER, module: "Filter" }))
    expect(second.instance).toBe("Filter2")
  })

  test("a library module brings its parts as data and is added with its ground and supply joined", async () => {
    process.env["COPPERFLOW_BUILTIN_LIBRARY"] = REPO_LIBRARY
    const added = await data(await api("/api/use-module", { file: OTHER, module: "copperflow/RelayDriver" }))
    expect(added.instance).toBe("RelayDriver1")
    expect(added.copied).toMatch(/NOT verified/)
    expect(await readFile(join(root, OTHER), "utf8")).toMatch(/connections=\{\{ V12: "V12", GND: "GND" \}\}/)
    expect(await readdir(join(root, "parts"))).toEqual(["AO3400A", "SRD-12VDC-SL-C"])
  })

  test("a module is added only to a circuit, and a name already used is refused", async () => {
    await data(await api("/api/make-module", FILTER))
    expect((await refusal(await api("/api/use-module", { file: "Filter.sheet.tsx", module: "Filter" }))).status).toBe(400)
    expect(await refusal(await api("/api/use-module", { file: FILE, module: "Filter", name: "R7" }))).toEqual({ status: 409, error: expect.stringMatching(/R7 already/) })
  })

  test("a refused name copies nothing into the project", async () => {
    process.env["COPPERFLOW_BUILTIN_LIBRARY"] = REPO_LIBRARY
    expect((await refusal(await api("/api/use-module", { file: FILE, module: "copperflow/RelayDriver", name: "R7" }))).status).toBe(409)
    const files = await readdir(root)
    expect(files).not.toContain("RelayDriver.sheet.tsx")
    expect(files).not.toContain("parts")
  })
})
