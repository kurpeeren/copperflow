import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AGENT_NOTES, mcpConfigText, writeAgentFiles } from "../src/core/agent-files.js"
import type { DesignBuilder } from "../src/studio/live.js"
import type { Studio } from "../src/studio/server.js"
import { defaultShell, keepTail, MAX_SESSIONS, Scrollback, type Pty, type PtySpawn } from "../src/studio/terminal.js"
import { retryLostConnect, startReachableStudio } from "./helpers/reachable-studio.js"

const LAUNCH = { command: "C:/node/node.exe", args: ["C:/copperflow/dist/cli.js", "mcp"] }
const builder: DesignBuilder = { build: async () => Promise.reject(new Error("no builds here")) }

/** A pseudo-terminal that echoes what it is sent, as a shell at its prompt does. */
class FakePty implements Pty {
  readonly written: string[] = []
  size: [number, number]
  killed = false
  private data: ((data: string) => void)[] = []
  private exit: ((event: { exitCode: number }) => void)[] = []
  constructor(
    readonly file: string,
    readonly cwd: string,
    cols: number,
    rows: number,
  ) {
    this.size = [cols, rows]
  }
  onData(listener: (data: string) => void) {
    this.data.push(listener)
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exit.push(listener)
  }
  write(data: string) {
    this.written.push(data)
    this.emit(`echo:${data}`)
  }
  resize(cols: number, rows: number) {
    this.size = [cols, rows]
  }
  kill() {
    this.killed = true
  }
  emit(data: string) {
    for (const listener of this.data) listener(data)
  }
  end(exitCode: number) {
    for (const listener of this.exit) listener({ exitCode })
  }
}

let root: string
let studio: Studio
let ptys: FakePty[]
let available: boolean

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cf-studio-term-"))
  const staticDir = join(root, "static")
  await mkdir(staticDir)
  await writeFile(join(staticDir, "index.html"), "<html></html>")
  ptys = []
  available = true
  const spawn: PtySpawn = (file, _args, options) => {
    const pty = new FakePty(file, options.cwd, options.cols, options.rows)
    ptys.push(pty)
    queueMicrotask(() => pty.emit("PS> "))
    return pty
  }
  studio = await startReachableStudio({
    root,
    staticDir,
    builder,
    routeWorker: null,
    placeWorker: null,
    terminal: { spawn: async () => (available ? spawn : undefined), shell: { file: "fake-shell", args: [] }, launch: LAUNCH },
  })
})

afterEach(() => studio.close())

function api(path: string, body?: unknown, signal?: AbortSignal) {
  return retryLostConnect(() =>
    fetch(`${studio.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-copperflow-token": studio.token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    }),
  )
}

async function data(response: Response) {
  const json = (await response.json()) as { ok: boolean; data?: unknown; error?: string }
  if (!json.ok) throw new Error(`${response.status} ${json.error}`)
  return json.data as any
}

/** Reads the terminal's event stream until `until` holds for what came, then stops reading. */
async function readStream(id: string, until: (text: string) => boolean): Promise<string> {
  const controller = new AbortController()
  const response = await api(`/api/terminal/stream?id=${id}`, undefined, controller.signal)
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ""
  while (!until(text)) {
    const { value, done } = await reader.read()
    if (done) break
    text += value
  }
  controller.abort()
  return text
}

describe("the terminal", () => {
  test("opens a shell in the project folder, sized as asked, and writes the agent's files there", async () => {
    const opened = await data(await api("/api/terminal/open", { cols: 100, rows: 30 }))
    expect(opened).toMatchObject({ id: expect.stringMatching(/^[0-9a-f]{16}$/), shell: "fake-shell", agentFiles: { written: ["CLAUDE.md", ".mcp.json"], kept: [] } })
    expect(ptys[0]?.size).toEqual([100, 30])
    expect(ptys[0]?.cwd.toLowerCase()).toBe((await import("node:fs")).realpathSync.native(root).toLowerCase())
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(AGENT_NOTES)
    expect(JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { copperflow: LAUNCH } })
  })

  test("streams what the shell printed before and after, and takes keys and sizes", async () => {
    const { id } = await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
    await new Promise((done) => setTimeout(done, 10))
    expect(await data(await api("/api/terminal/input", { id, data: "claude\r" }))).toEqual({ sent: 7 })
    expect(ptys[0]?.written).toEqual(["claude\r"])
    const text = await readStream(id, (seen) => seen.includes("echo:claude"))
    expect(text).toContain(`event: data\ndata: ${JSON.stringify("PS> echo:claude\r")}`)
    await data(await api("/api/terminal/resize", { id, cols: 120, rows: 40 }))
    expect(ptys[0]?.size).toEqual([120, 40])
  })

  test("says when the shell ends, and then takes no more keys", async () => {
    const { id } = await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
    const stream = readStream(id, (seen) => seen.includes("event: exit"))
    await new Promise((done) => setTimeout(done, 50))
    ptys[0]?.end(3)
    expect(await stream).toContain("event: exit\ndata: 3")
    expect((await api("/api/terminal/input", { id, data: "x" })).status).toBe(404)
    // A tab that comes back after the end still gets what the shell printed, then the end.
    const again = await readStream(id, (seen) => seen.includes("event: exit"))
    expect(again).toContain(`data: ${JSON.stringify("PS> ")}`)
    // An ended shell does not count against the limit.
    for (let i = 0; i < MAX_SESSIONS; i++) await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
  })

  test("close kills the shell; the Studio's close kills every shell", async () => {
    const first = await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
    await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
    expect(await data(await api("/api/terminal/close", { id: first.id }))).toEqual({ closed: true })
    expect(ptys.map((pty) => pty.killed)).toEqual([true, false])
    await studio.close()
    expect(ptys.map((pty) => pty.killed)).toEqual([true, true])
  })

  test(`at most ${MAX_SESSIONS} shells are open at once`, async () => {
    for (let i = 0; i < MAX_SESSIONS; i++) await data(await api("/api/terminal/open", { cols: 80, rows: 24 }))
    expect((await api("/api/terminal/open", { cols: 80, rows: 24 })).status).toBe(429)
  })

  test("opens sent all at once still start at most the limit", async () => {
    const answers = await Promise.all(Array.from({ length: MAX_SESSIONS + 3 }, () => api("/api/terminal/open", { cols: 80, rows: 24 })))
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(MAX_SESSIONS)
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(3)
    expect(ptys).toHaveLength(MAX_SESSIONS)
  })

  test("without the pty package the answer says what to install", async () => {
    available = false
    const response = await api("/api/terminal/open", { cols: 80, rows: 24 })
    expect(response.status).toBe(501)
    expect(((await response.json()) as { error: string }).error).toMatch(/@lydell\/node-pty/)
  })

  test("an unknown session, a wrong key or bad sizes are refused", async () => {
    expect((await api("/api/terminal/input", { id: "0123456789abcdef", data: "x" })).status).toBe(404)
    expect((await api("/api/terminal/stream?id=nope")).status).toBe(404)
    expect((await api("/api/terminal/open", { cols: 0, rows: 24 })).status).toBe(400)
    const wrongKey = await retryLostConnect(() => fetch(`${studio.url}/api/terminal/open`, { method: "POST", headers: { "x-copperflow-token": "x", "content-type": "application/json" }, body: "{}" }))
    expect(wrongKey.status).toBe(403)
    expect(ptys).toEqual([])
  })
})

describe("the agent's files", () => {
  test("a CLAUDE.md or .mcp.json the project has already is kept as it is", async () => {
    await writeFile(join(root, "CLAUDE.md"), "my own notes\n")
    const result = await writeAgentFiles(root, LAUNCH)
    expect(result).toEqual({ written: [".mcp.json"], kept: ["CLAUDE.md"] })
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("my own notes\n")
    expect(await writeAgentFiles(root, LAUNCH)).toEqual({ written: [], kept: ["CLAUDE.md", ".mcp.json"] })
  })

  test("the MCP launch carries its environment only when it has one", () => {
    expect(JSON.parse(mcpConfigText({ ...LAUNCH, env: {} })).mcpServers.copperflow).toEqual(LAUNCH)
    expect(JSON.parse(mcpConfigText({ ...LAUNCH, env: { ELECTRON_RUN_AS_NODE: "1" } })).mcpServers.copperflow.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" })
  })

  test("the notes name the tools an agent starts with and say nothing is verified by it", () => {
    for (const tool of ["project_status", "guide", "circuit_summary", "list_modules", "use_module", "check_circuit"]) expect(AGENT_NOTES).toContain(`\`${tool}`)
    expect(AGENT_NOTES).toMatch(/Only the person verifies/)
  })
})

describe("terminal helpers", () => {
  test("the shell is PowerShell on Windows and $SHELL elsewhere", () => {
    expect(defaultShell("win32", {})).toEqual({ file: "powershell.exe", args: ["-NoLogo"] })
    expect(defaultShell("linux", { SHELL: "/bin/zsh" })).toEqual({ file: "/bin/zsh", args: [] })
    expect(defaultShell("darwin", {})).toEqual({ file: "/bin/sh", args: [] })
  })

  test("the scrollback keeps the end and never starts inside a surrogate pair", () => {
    expect(keepTail("abcdef", 10)).toBe("abcdef")
    expect(keepTail("abcdef", 3)).toBe("def")
    const scrollback = new Scrollback(10)
    for (let i = 0; i < 1000; i++) scrollback.push(String(i % 10))
    expect(scrollback.text()).toBe("0123456789")
    scrollback.push("ab")
    expect(scrollback.text()).toBe("23456789ab")
    expect(keepTail("a😀b", 2)).toBe("b")
  })
})
