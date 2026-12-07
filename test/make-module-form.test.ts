import { describe, expect, test } from "vitest"
import { analyzeCircuit } from "../src/core/analyze.js"
import { cardProblem, makeModuleBody, makeModuleSource, moduleMatches, moduleNameProblem, portDrafts, portsLine, sourceNote, type MakeModulePreview, type ModuleCard } from "../studio/src/modules/make-module-form.js"
import { agentFilesNote, InputQueue, readEvents } from "../studio/src/terminal/terminal-session.js"
import { CUT_MAIN } from "./helpers/cut-fixture.js"

const WITH_INSTANCE = `import Filter from "./Filter.sheet"
export default () => (
  <board width="20mm" height="20mm">
    <resistor name="R1" resistance="1k" />
    <Filter name="Filter1" connections={{ VIN: "VIN" }} />
  </board>
)
`

describe("where Make module takes the module from", () => {
  const model = analyzeCircuit(CUT_MAIN)

  test("selected parts of the open circuit, each once", () => {
    expect(makeModuleSource("main.circuit.tsx", model, ["R5", "C3", "R5"])).toEqual({ file: "main.circuit.tsx", parts: ["R5", "C3"] })
  })

  test("a sub-sheet's symbol alone is that instance's sheet", () => {
    expect(makeModuleSource("main.circuit.tsx", analyzeCircuit(WITH_INSTANCE), ["Filter1"])).toEqual({ file: "main.circuit.tsx", instance: "Filter1" })
  })

  test("an open sheet with nothing selected is the sheet itself", () => {
    expect(makeModuleSource("Filter.sheet.tsx", model, [])).toEqual({ file: "Filter.sheet.tsx" })
  })

  test("otherwise it says what to do", () => {
    expect(makeModuleSource(undefined, model, [])).toEqual({ message: expect.stringMatching(/Open a circuit/) })
    expect(makeModuleSource("main.circuit.tsx", model, [])).toEqual({ message: expect.stringMatching(/Select the parts/) })
    expect(makeModuleSource("main.circuit.tsx", undefined, ["R5"])).toEqual({ message: expect.stringMatching(/Wait/) })
    expect(makeModuleSource("main.circuit.tsx", model, ["R99"])).toEqual({ message: "There is no part R99 in the circuit." })
    expect(makeModuleSource("main.circuit.tsx", analyzeCircuit(WITH_INSTANCE), ["Filter1", "R1"])).toEqual({ message: expect.stringMatching(/sub-sheet instance/) })
  })
})

describe("the dialog's card", () => {
  const preview: MakeModulePreview = { source: "selection", sheetFile: "Filter.sheet.tsx", name: "Filter", onShelf: false, ports: [{ name: "VIN", type: "power_in" }, { name: "OUT" }] }

  test("a name is a sheet's name", () => {
    expect(moduleNameProblem("RelayDriver")).toBeUndefined()
    expect(moduleNameProblem("relay")).toMatch(/capital letter/)
    expect(moduleNameProblem("Relay-Driver")).toMatch(/capital letter/)
  })

  test("the ports come from the preview, and what was typed stays when the preview changes", () => {
    expect(portDrafts(preview)).toEqual([
      { name: "VIN", type: "power_in", carries: "" },
      { name: "OUT", type: "", carries: "" },
    ])
    const typed = [{ name: "OUT", type: "output", carries: "3.3 V" }]
    expect(portDrafts(preview, typed)[1]).toEqual(typed[0])
  })

  test("it asks for what the module does and each port's type or load, as the server does", () => {
    expect(cardProblem("", [])).toMatch(/what the module does/)
    expect(cardProblem("RC filter", portDrafts(preview))).toBe("Give OUT a type or what it carries.")
    expect(cardProblem("RC filter", [{ name: "A", type: "", carries: " " }, { name: "B", type: "", carries: "" }])).toBe("Give A, B a type or what they carry.")
    expect(cardProblem("RC filter", [{ name: "OUT", type: "", carries: "3.3 V" }])).toBeUndefined()
  })

  test("the request carries the source, the trimmed card and Replace only when ticked", () => {
    const body = makeModuleBody({ file: "main.circuit.tsx", parts: ["R5"] }, "Filter", " RC filter ", [{ name: "VIN", type: "power_in", carries: " 5 V " }], false)
    expect(body).toEqual({ file: "main.circuit.tsx", parts: ["R5"], name: "Filter", does: "RC filter", ports: { VIN: { type: "power_in", carries: "5 V" } } })
    expect(makeModuleBody({ file: "a.sheet.tsx" }, "A", "x", [], true).replace).toBe(true)
  })

  test("it says what Make module will do", () => {
    expect(sourceNote(preview, { file: "main.circuit.tsx", parts: ["R5", "C3"] })).toBe("Moves 2 parts into Filter.sheet.tsx, then saves it to your shelf.")
    expect(sourceNote({ ...preview, source: "instance" }, { file: "main.circuit.tsx", instance: "Filter1" })).toBe("Saves Filter.sheet.tsx to your shelf, the sheet of Filter1.")
  })
})

describe("a module in the Library", () => {
  const card: ModuleCard = { name: "copperflow/RelayDriver", does: "12 V relay", ports: [{ name: "V12", type: "power_in" }, { name: "COM" }], parts: 7, from: "copperflow (built in)" }

  test("its ports on one line, cut when long", () => {
    expect(portsLine(card)).toBe("V12 (power_in), COM")
    expect(portsLine({ ...card, ports: [] })).toBe("no ports")
    const many = { ...card, ports: Array.from({ length: 20 }, (_, i) => ({ name: `PORT${i}`, type: "input" as const })) }
    expect(portsLine(many)).toHaveLength(90)
    expect(portsLine(many).endsWith("…")).toBe(true)
  })

  test("the search finds it by name, by what it does and by a port", () => {
    expect(moduleMatches(card, "")).toBe(true)
    expect(moduleMatches(card, "relaydriver")).toBe(true)
    expect(moduleMatches(card, "12 v")).toBe(true)
    expect(moduleMatches(card, "com")).toBe(true)
    expect(moduleMatches(card, "ldo")).toBe(false)
  })
})

describe("the terminal's page side", () => {
  test("events are read block by block; a half block waits for the next read", () => {
    const first = readEvents(`event: data\ndata: "PS> "\n\nevent: da`)
    expect(first.events).toEqual([{ event: "data", data: "PS> " }])
    const second = readEvents(`${first.rest}ta\ndata: "x"\n\n: ping\n\nevent: exit\ndata: 0\n\n`)
    expect(second).toEqual({ events: [{ event: "data", data: "x" }, { event: "exit", data: 0 }], rest: "" })
  })

  test("keys go one request at a time, in order, what came meanwhile in the next", async () => {
    const sent: string[] = []
    let release: () => void = () => undefined
    const queue = new InputQueue(
      (data) =>
        new Promise<void>((done) => {
          sent.push(data)
          release = done
        }),
      () => undefined,
    )
    queue.push("c")
    queue.push("l")
    queue.push("aude\r")
    expect(sent).toEqual(["c"])
    release()
    await new Promise((done) => setTimeout(done, 0))
    expect(sent).toEqual(["c", "laude\r"])
    release()
  })

  test("a failed send is told and the keys typed with it are dropped", async () => {
    const errors: string[] = []
    const queue = new InputQueue(async () => Promise.reject(new Error("gone")), (error) => errors.push(error.message))
    queue.push("x")
    await new Promise((done) => setTimeout(done, 0))
    expect(errors).toEqual(["gone"])
  })

  test("the note names the agent's files only when it wrote them", () => {
    expect(agentFilesNote({ agentFiles: { written: ["CLAUDE.md", ".mcp.json"], kept: [] } })).toBe("Wrote CLAUDE.md and .mcp.json so an agent started here drives the project.")
    expect(agentFilesNote({ agentFiles: { written: [], kept: ["CLAUDE.md", ".mcp.json"] } })).toBe("")
  })
})
