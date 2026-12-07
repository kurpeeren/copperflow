// The files that let an agent started in the project folder drive the project on its own: CLAUDE.md, which says how
// to work here, and .mcp.json, which connects the copperflow MCP server. Each is written only when the project has no
// such file: one the person wrote, or changed, is never touched.
import { lstat, writeFile } from "node:fs/promises"
import { join } from "node:path"

export const AGENT_NOTES_FILE = "CLAUDE.md"
export const MCP_CONFIG_FILE = ".mcp.json"
const SERVER_NAME = "copperflow"

/** How the agent's program starts the copperflow MCP server: in the project folder, which it takes as the project. */
export interface McpServerLaunch {
  command: string
  args: string[]
  env?: Record<string, string>
}

export interface AgentFilesResult {
  written: string[]
  /** Files the project had already, left as they were. */
  kept: string[]
}

export const AGENT_NOTES = `# copperflow project

This folder is a copperflow circuit project. The person has it open in the copperflow Studio, which shows every
change the moment it is written, and they may be editing the same files while you work.

Drive the project through the copperflow MCP server (\`.mcp.json\` connects it), not by editing files by hand:

1. Call \`project_status\` first. It gives PROJECT.md (intent, blocks, decisions, open items) and one line per circuit.
2. Call \`guide\` once for how to design with the tools (no topic: the whole workflow; \`guide { topic }\` for one part).
3. Read a circuit with \`circuit_summary { file }\`; change it with \`edit_circuit\`, \`new_circuit\`, \`autoplace\`,
   \`autoroute\` and the other tools. Each tool answers in a few lines: read the answers, not the files.
4. Reusable blocks are modules: \`list_modules\` shows the person's shelf and the libraries, \`use_module\` brings one
   into the board, \`save_module\` puts a described sheet on the shelf once the person approved it.
5. Finish with \`check_circuit\`, then tell the person what you changed and the change ids (\`c0012\`), so they can
   undo one step in the Studio.

Rules of this project:
- Parts the person locked stay where they are, and a mark (\`Mark <id>\`) is an instruction from them.
- A change shown as \`[undone]\` in \`recent_changes\` was rejected: do not make it again unless they ask.
- Only the person verifies a part or a module; never write that something is verified.
- Ask before ordering, exporting for fabrication or deleting a circuit.
`

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

/** The text of .mcp.json with one server, copperflow. */
export function mcpConfigText(launch: McpServerLaunch): string {
  const server = { command: launch.command, args: launch.args, ...(launch.env && Object.keys(launch.env).length > 0 ? { env: launch.env } : {}) }
  return `${JSON.stringify({ mcpServers: { [SERVER_NAME]: server } }, null, 2)}\n`
}

/** Writes CLAUDE.md and .mcp.json into the project root, each only when the project has no file of that name. */
export async function writeAgentFiles(root: string, launch: McpServerLaunch): Promise<AgentFilesResult> {
  const result: AgentFilesResult = { written: [], kept: [] }
  const files: [string, string][] = [
    [AGENT_NOTES_FILE, AGENT_NOTES],
    [MCP_CONFIG_FILE, mcpConfigText(launch)],
  ]
  for (const [name, text] of files) {
    const path = join(root, name)
    if (await exists(path)) {
      result.kept.push(name)
      continue
    }
    // "wx": a file made in the meantime is not overwritten either.
    await writeFile(path, text, { flag: "wx" }).then(
      () => result.written.push(name),
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
        result.kept.push(name)
      },
    )
  }
  return result
}
