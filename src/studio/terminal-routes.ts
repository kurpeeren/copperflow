// The terminal panel's routes. Opening the first terminal also writes the files an agent started there reads
// (CLAUDE.md and .mcp.json, each only when the project has none). The server checks Host, Origin and the key first.
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { writeAgentFiles, type AgentFilesResult, type McpServerLaunch } from "../core/agent-files.js"
import type { TerminalHost } from "./terminal.js"

const MAX_INPUT_CHARS = 64 * 1024
const size = { cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) }
const id = z.string().max(64)
const Bodies = {
  open: z.object(size),
  input: z.object({ id, data: z.string().min(1).max(MAX_INPUT_CHARS) }),
  resize: z.object({ id, ...size }),
  close: z.object({ id }),
}

/** This copperflow's own MCP server: the program running it (Node, or the desktop app as Node) and its cli.js. */
export function ownMcpLaunch(): McpServerLaunch {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url))
  const env: Record<string, string> = process.versions["electron"] ? { ELECTRON_RUN_AS_NODE: "1" } : {}
  return { command: process.execPath, args: [cli, "mcp"], env }
}

export interface TerminalRouteContext {
  root: string
  terminals: TerminalHost
  body(): Promise<unknown>
  launch?: McpServerLaunch
}

export interface TerminalOpened {
  id: string
  shell: string
  agentFiles: AgentFilesResult
}

/** The answer to a terminal route, or undefined when the route is not one of them. The stream is served apart. */
export async function terminalRoute(route: string, context: TerminalRouteContext): Promise<unknown> {
  const { terminals } = context
  switch (route) {
    case "POST /api/terminal/open": {
      const { cols, rows } = Bodies.open.parse(await context.body())
      const opened = await terminals.open(cols, rows)
      const agentFiles = await writeAgentFiles(context.root, context.launch ?? ownMcpLaunch())
      return { ...opened, agentFiles } satisfies TerminalOpened
    }
    case "POST /api/terminal/input": {
      const body = Bodies.input.parse(await context.body())
      terminals.write(body.id, body.data)
      return { sent: body.data.length }
    }
    case "POST /api/terminal/resize": {
      const body = Bodies.resize.parse(await context.body())
      terminals.resize(body.id, body.cols, body.rows)
      return { cols: body.cols, rows: body.rows }
    }
    case "POST /api/terminal/close":
      return { closed: terminals.close(Bodies.close.parse(await context.body()).id) }
    default:
      return undefined
  }
}
