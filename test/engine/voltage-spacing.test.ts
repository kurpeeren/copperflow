import { describe, expect, test } from "vitest"
import { voltageSpacing } from "../../src/engine/rules/voltage-spacing.js"

describe("the IPC-2221B spacing for a voltage (external, uncoated, sea level)", () => {
  test.each([
    [0, 0.1],
    [5, 0.1],
    [15, 0.1],
    [24, 0.1],
    [30, 0.1],
    [31, 0.6],
    [48, 0.6],
    [100, 0.6],
    [150, 0.6],
    [151, 1.25],
    [170, 1.25],
    [230, 1.25],
    [300, 1.25],
    [325, 2.5],
    [500, 2.5],
  ])("%s V needs %s mm", (volts, spacing) => {
    expect(voltageSpacing(volts)).toBe(spacing)
  })

  test("a voltage above a row's top is in the next row", () => {
    expect(voltageSpacing(30.5)).toBe(0.6)
    expect(voltageSpacing(150.5)).toBe(1.25)
  })

  test("above 500 V it is 0.005 mm per volt", () => {
    expect(voltageSpacing(600)).toBeCloseTo(3, 9)
    expect(voltageSpacing(1000)).toBeCloseTo(5, 9)
  })
})
