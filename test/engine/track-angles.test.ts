// Acid traps: two segments of one net's tracks that meet at a joint on one layer at an inside angle under 90° are a
// `track-acute-angle` warning naming the net, the place and the angle.
import { describe, expect, test } from "vitest"
import { buildDesign } from "../../src/engine/design.js"
import type { Point } from "../../src/engine/model.js"

const MAIN = "main.circuit.tsx"
const LAYOUT = "main.circuit.layout.json"

const BOARD = `export default () => (
  <board width="40mm" height="40mm">
    <resistor name="R1" resistance="1k" footprint="0603" pcbX={-15} pcbY={-15} />
    <resistor name="R2" resistance="1k" footprint="0603" pcbX={15} pcbY={-15} />
    <trace from="R1.pin1" to="net.A" />
    <trace from="R2.pin1" to="net.A" />
    <trace from="R1.pin2" to="net.B" />
    <trace from="R2.pin2" to="net.B" />
  </board>
)
`

const track = (id: string, points: readonly Point[], net = "A", layer = "top") =>
  JSON.stringify({ t: "track", id, net: `net.${net}`, layer, width: 0.25, points, locked: false, by: "human" })

const acute = (tracks: readonly string[]) => buildDesign({ [MAIN]: BOARD, [LAYOUT]: `${tracks.join("\n")}\n` }, MAIN).violations.filter((v) => v.code === "track-acute-angle")

describe("track-acute-angle", () => {
  test("a corner inside one track at 45° is a warning naming the net, the place and the angle", () => {
    const found = acute([
      track("t0001", [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 0, y: 4 },
      ]),
    ])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ severity: "warning", items: ["t0001"], view: "pcb", at: { x: 4, y: 0 } })
    expect(found[0]?.message).toContain("A")
    expect(found[0]?.message).toContain("45°")
    expect(found[0]?.message).toContain("(4, 0)")
    expect(found[0]?.message).toContain("top")
  })

  test("two tracks that share an end point at an acute angle are one warning with both tracks", () => {
    const found = acute([
      track("t0001", [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
      ]),
      track("t0002", [
        { x: 0, y: 3 },
        { x: 4, y: 0 },
      ]),
    ])
    expect(found).toHaveLength(1)
    expect(found[0]?.items).toEqual(["t0001", "t0002"])
    expect(found[0]?.message).toContain("36.9°")
  })

  test("90° and 135° corners, a straight run and a T are not acute", () => {
    expect(
      acute([
        track("t0001", [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: 4 },
          { x: 6, y: 6 },
          { x: 10, y: 6 },
        ]),
        track("t0002", [
          { x: 0, y: -5 },
          { x: 4, y: -5 },
        ]),
        track("t0003", [
          { x: 4, y: -5 },
          { x: 8, y: -5 },
        ]),
        track("t0004", [
          { x: 4, y: -5 },
          { x: 4, y: -9 },
        ]),
      ]),
    ).toEqual([])
  })

  test("tracks on other layers or of other nets do not meet", () => {
    expect(
      acute([
        track("t0001", [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
        ]),
        track("t0002", [{ x: 0, y: 4 }, { x: 4, y: 0 }], "A", "bottom"),
        track("t0003", [{ x: 0, y: 4 }, { x: 4, y: 0 }], "B"),
      ]),
    ).toEqual([])
  })

  test("a joint on a pad or via of the net is not counted: their copper fills the corner", () => {
    const pad = buildDesign({ [MAIN]: BOARD }, MAIN)
      .pcb.parts.flatMap((part) => part.pads)
      .find((one) => one.id === "R1#1") as { x: number; y: number }
    const at = { x: pad.x, y: pad.y }
    const via = JSON.stringify({ t: "via", id: "v0001", net: "net.A", at: { x: 4, y: 0 }, drill: 0.3, diameter: 0.6, layers: ["top", "bottom"], locked: false, by: "human" })
    expect(
      acute([
        track("t0001", [{ x: at.x + 4, y: at.y }, at]),
        track("t0002", [{ x: at.x + 4, y: at.y + 3 }, at]),
        track("t0003", [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 0, y: 4 },
        ]),
        via,
      ]),
    ).toEqual([])
    expect(acute([track("t0001", [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }], "B")])).toHaveLength(1)
  })

  test("several acute joints of one net are one warning that names each", () => {
    const found = acute([
      track("t0001", [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 0, y: 4 },
        { x: 4, y: 4 },
      ]),
    ])
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("(4, 0)")
    expect(found[0]?.message).toContain("(0, 4)")
  })
})
