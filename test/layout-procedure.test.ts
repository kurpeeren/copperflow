// skills/copperflow/references/layout-procedure.md against the code: its width and voltage tables give the numbers the
// rules module computes, the guide serves it, and the tools that place and route point to it.
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { ONE_OUNCE, widthForCurrent } from "../src/engine/checks/track-current.js"
import { DEFAULT_PROFILE, PROFILES } from "../src/engine/rules/profiles.js"
import type { FabricationProfile } from "../src/engine/rules/schema.js"
import { widthForClassCurrent } from "../src/engine/rules/track-defaults.js"
import { voltageSpacing } from "../src/engine/rules/voltage-spacing.js"
import { ROUTE_TRACK_DESCRIPTION } from "../src/mcp/copper-tools.js"
import { GUIDE_TOPICS } from "../src/mcp/guide.js"
import { AUTOPLACE_DESCRIPTION } from "../src/mcp/place-tools.js"
import { AUTOROUTE_DESCRIPTION } from "../src/mcp/route-tools.js"
import { SKILL_DIR } from "./helpers/skill-text.js"

const PAGE = "references/layout-procedure.md"
const page = () => readFile(join(SKILL_DIR, PAGE), "utf8")
const profile = PROFILES[DEFAULT_PROFILE] as FabricationProfile

/** The table rows of the page whose first cell matches `first`, as their cells. */
async function rows(first: RegExp): Promise<string[][]> {
  const lines = (await page()).split("\n").filter((line) => line.startsWith("|"))
  return lines.map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim())).filter((cells) => first.test(cells[0] ?? ""))
}

const millimetres = (cell: string) => Number(/^([\d.]+) mm$/.exec(cell)?.[1])

describe("the layout procedure", () => {
  test("its width table gives the IPC-2221 formula and the width a class with that current routes at", async () => {
    const table = await rows(/^\d+ A$/)
    expect(table.map(([current]) => current)).toEqual(["1 A", "3 A", "5 A", "10 A"])
    for (const [current, formula, routed] of table) {
      const amps = Number.parseFloat(current ?? "")
      expect(millimetres(formula ?? ""), current).toBeCloseTo(widthForCurrent(amps, ONE_OUNCE, "outer"), 2)
      expect(millimetres(routed ?? ""), current).toBe(widthForClassCurrent(amps, profile))
    }
  })

  test("its voltage table is the spacing the rules module gives at both ends of each row", async () => {
    const table = await rows(/^(\d+–\d+|above \d+)$/)
    expect(table).toHaveLength(10)
    for (const [volts, spacing] of table) {
      const above = /^above (\d+)$/.exec(volts ?? "")
      if (above) {
        const top = Number(above[1])
        expect(spacing).toBe("0.005 mm per volt")
        expect(voltageSpacing(2 * top)).toBeCloseTo(2 * top * 0.005, 9)
        continue
      }
      const [low, high] = (volts ?? "").split("–").map(Number) as [number, number]
      for (const v of [low, high]) expect(voltageSpacing(v), `${v} V`).toBe(millimetres(spacing ?? ""))
    }
  })

  test("the guide serves it, and autoplace, autoroute and route_track point to it", () => {
    expect(GUIDE_TOPICS["layout-procedure"]).toBe(PAGE)
    for (const description of [AUTOPLACE_DESCRIPTION, AUTOROUTE_DESCRIPTION, ROUTE_TRACK_DESCRIPTION]) expect(description).toContain("guide layout-procedure")
  })
})
