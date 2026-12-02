// The width and via a track drawn by hand (the Studio's track tool, the agent's route_track) gets: the net's class from
// rules.yaml when one claims it, else the design rules' default class, never below the fabrication profile's minimums
// (the copper checks require them, so copper drawn with the defaults never fails its own check).
import { ONE_OUNCE, widthForCurrent } from "../checks/track-current.js"
import type { Net } from "../model.js"
import { classOfNet } from "./classes.js"
import { DEFAULT_CLASS } from "./profiles.js"
import type { FabricationProfile, NetClass, Rules } from "./schema.js"

/** A via's drill and diameter in mm. */
export interface ViaSize {
  drill: number
  diameter: number
}

const classFor = (rules: Rules, net: Net): NetClass => rules.classes.find((one) => one.name === classOfNet(rules, net)) ?? DEFAULT_CLASS

/** The width in mm: the net class's, else the default class's, raised to the fabrication minimum when below it. */
export const trackWidth = (rules: Rules, net: Net): number => Math.max(classFor(rules, net).trackWidth, rules.fabrication.minTrackWidth)

/** Rounds to a thousandth of a micrometre, so 0.3 + 2 × 0.18 is 0.66, not 0.6599999999999999. */
const toNanometre = (mm: number): number => Math.round(mm * 1e6) / 1e6

/** The step a width for a current is rounded up to, in mm. */
export const CURRENT_WIDTH_STEP = 0.05

/**
 * The width in mm a class that gives its current and no trackWidth routes with: the IPC-2221 width for that current on
 * an outer layer with a 10 °C rise in the board's copper (1 oz when the profile gives none), the formula the
 * track-current check uses, rounded up to 0.05 mm. A net given a current is a power net, so it never routes thinner
 * than the default class's width (an ordinary signal), nor below the fabrication minimum.
 */
export function widthForClassCurrent(amps: number, fabrication: FabricationProfile): number {
  const need = widthForCurrent(amps, fabrication.copperThickness ?? ONE_OUNCE, "outer")
  const steps = Math.ceil(toNanometre(need / CURRENT_WIDTH_STEP))
  return Math.max(toNanometre(steps * CURRENT_WIDTH_STEP), DEFAULT_CLASS.trackWidth, fabrication.minTrackWidth)
}

function ringSafe(rules: Rules, via: ViaSize): ViaSize {
  const drill = Math.max(via.drill, rules.fabrication.minDrill)
  return { drill, diameter: Math.max(via.diameter, toNanometre(drill + 2 * rules.fabrication.minAnnularRing)) }
}

/**
 * The via's drill and diameter in mm: the net class's, else the default class's; the drill is raised to the fabrication
 * profile's minimum drill, and the diameter grows to the drill plus its minimum annular ring on both sides, so a via
 * placed this way never fails the drill or ring check.
 */
export const viaSize = (rules: Rules, net: Net): ViaSize => ringSafe(rules, classFor(rules, net).via)

/** The via placed on no net: the default class's, raised and grown like viaSize. */
export const defaultVia = (rules: Rules): ViaSize => ringSafe(rules, DEFAULT_CLASS.via)

/** The fillet radius when rules.yaml sets none, in mm. */
export const DEFAULT_FILLET_RADIUS = 1

/** The largest fillet radius the Design rules panel takes, in mm: anything larger is a typing slip on any board. */
export const MAX_FILLET_RADIUS = 50

/** The radius Fillet tracks rounds corners with: rules.yaml's fabrication.filletRadius, else 1 mm. A track's width is its floor. */
export const filletRadius = (rules: Rules): number => rules.fabrication.filletRadius ?? DEFAULT_FILLET_RADIUS
