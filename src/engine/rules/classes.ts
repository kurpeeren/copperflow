import { diagnostic } from "../diagnostics.js"
import type { Diagnostic, Net } from "../model.js"
import { DEFAULT_CLASS } from "./profiles.js"
import type { NetClass, Rules } from "./schema.js"
import { voltageSpacing } from "./voltage-spacing.js"

/** A pattern with `*` (any run of characters) and `?` (one character), case-sensitive, over the whole name. */
function patternRegExp(pattern: string): RegExp {
  const body = [...pattern].map((char) => (char === "*" ? ".*" : char === "?" ? "." : char.replace(/[.+^${}()|[\]\\]/g, "\\$&"))).join("")
  return new RegExp(`^${body}$`, "s")
}

/** `*` alone matches every net, named or not; any other pattern matches the net's names. */
function matches(pattern: string, net: Net): boolean {
  if (pattern === "*") return true
  const expression = patternRegExp(pattern)
  return net.names.some((name) => expression.test(name))
}

const classesOf = (rules: Rules, net: Net): string[] =>
  rules.classes.filter((netClass) => netClass.patterns.some((pattern) => matches(pattern, net))).map((netClass) => netClass.name)

/** The class a net belongs to: the first one written that matches, or "default". */
export function classOfNet(rules: Rules, net: Net): string {
  return classesOf(rules, net)[0] ?? DEFAULT_CLASS.name
}

/**
 * The class of every net by net id, with the problems: one `net-class-conflict` error for each net
 * two classes claim (the first class written wins), and a warning for each pattern no net matches.
 */
export function netClasses(rules: Rules, nets: readonly Net[]): { byNet: Map<string, string>; diagnostics: Diagnostic[] } {
  const byNet = new Map<string, string>()
  const diagnostics: Diagnostic[] = []
  for (const net of nets) {
    const claimed = classesOf(rules, net)
    byNet.set(net.id, claimed[0] ?? DEFAULT_CLASS.name)
    if (claimed.length < 2) continue
    const message = `Net ${net.id.replace(/^net\./, "")} matches the net classes ${claimed.join(" and ")}; it uses ${claimed[0]}`
    diagnostics.push(diagnostic("net-class-conflict", "error", message, [net.id]))
  }
  return { byNet, diagnostics: [...diagnostics, ...unusedPatterns(rules, nets)] }
}

function unusedPatterns(rules: Rules, nets: readonly Net[]): Diagnostic[] {
  return rules.classes.flatMap((netClass) =>
    netClass.patterns
      .filter((pattern) => !nets.some((net) => matches(pattern, net)))
      .map((pattern) => diagnostic("rules", "warning", `Net class ${netClass.name}: the pattern "${pattern}" matches no net`, [netClass.name])),
  )
}

const classNamed = (rules: Rules, name: string): NetClass | undefined => rules.classes.find((netClass) => netClass.name === name)
const clearanceOf = (rules: Rules, name: string): number => classNamed(rules, name)?.clearance ?? DEFAULT_CLASS.clearance

/** The voltage between two classes' nets: the larger of the two classes' voltages, undefined when neither sets one. */
function pairVoltage(rules: Rules, classA: string, classB: string): number | undefined {
  const volts = [classNamed(rules, classA)?.voltage, classNamed(rules, classB)?.voltage].filter((v): v is number => v !== undefined)
  return volts.length === 0 ? undefined : Math.max(...volts)
}

/** The gap the voltage between two classes needs (IPC-2221B), 0 when neither sets a voltage. */
function voltageClearance(rules: Rules, classA: string, classB: string): number {
  const volts = pairVoltage(rules, classA, classB)
  return volts === undefined ? 0 : voltageSpacing(volts)
}

/**
 * The gap two classes' copper needs: the largest of their own clearances, their pair entry, the spacing the larger of
 * their voltages needs and the fabrication minimum. The router, the copper and pad checks, the pours and route_track
 * all take it from here.
 */
export function requiredClearance(rules: Rules, classA: string, classB: string): number {
  const pair = rules.classClearance
    .filter((entry) => (entry.a === classA && entry.b === classB) || (entry.a === classB && entry.b === classA))
    .map((entry) => entry.clearance)
  return Math.max(clearanceOf(rules, classA), clearanceOf(rules, classB), rules.fabrication.minClearance, voltageClearance(rules, classA, classB), ...pair)
}

/** The widest gap any two classes of the rules need, the default class among them: how far a clearance check looks. */
export function widestClearance(rules: Rules): number {
  const names = [DEFAULT_CLASS.name, ...rules.classes.map((netClass) => netClass.name)]
  return Math.max(...names.flatMap((a) => names.map((b) => requiredClearance(rules, a, b))))
}

/** " at 60 V" when the voltage between the two classes sets the gap `required`, for a message; else "". */
export function voltageWords(rules: Rules, classA: string, classB: string, required: number): string {
  const volts = pairVoltage(rules, classA, classB)
  return volts !== undefined && voltageSpacing(volts) >= required ? ` at ${volts} V` : ""
}
