// Acid traps. Where two segments of one net's tracks meet at a joint on one layer (a track's own corner, or an end
// point two tracks share) at an inside angle under 90°, etchant pools in the narrow wedge between them and can eat
// the copper. Each net with such joints is one `track-acute-angle` warning naming the net, each joint's place, layer
// and angle. A 90° corner, or two 45° bends, leaves no wedge. A joint on a pad or via of its net is not counted: that
// copper fills the corner (the router leads its tracks into pad centres at any angle). Pure.
import { COPPER_LAYERS } from "../../core/layout-file.js"
import { viaSpan, type PcbTrack } from "../copper.js"
import type { Point } from "../model.js"
import type { PcbLayout } from "../pcb.js"
import { padShape, shapeDistance, type Shape } from "./geometry.js"
import { mm } from "./track-current.js"
import { violation, type Violation } from "./violation.js"

/** The smallest inside angle that is not an acid trap, in degrees. */
export const ACUTE_LIMIT = 90
const ANGLE_TOLERANCE = 1e-3
/** Points this close (in mm) are one joint. */
const JOINT_GRID = 1e-6
/** The joints a message names before it gives the count of the rest. */
const NAMED_JOINTS = 3

/** A segment leaving a joint: its direction in degrees (0 to 360) and the track it belongs to. */
interface Arm {
  angle: number
  track: string
}

interface Joint {
  net: string
  layer: PcbTrack["layer"]
  at: Point
  arms: Arm[]
}

/** The sharpest inside angle at a joint and the tracks of its two arms. */
interface Acute {
  joint: Joint
  angle: number
  tracks: string[]
}

const degrees = (from: Point, to: Point): number => ((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI + 360) % 360

/** Every joint of the tracks with a net, by net, layer and place, with the arms that leave it. */
function jointsOf(tracks: readonly PcbTrack[]): Joint[] {
  const joints = new Map<string, Joint>()
  const add = (track: PcbTrack, at: Point, to: Point) => {
    const key = `${track.net}|${track.layer}|${Math.round(at.x / JOINT_GRID)}|${Math.round(at.y / JOINT_GRID)}`
    const joint = joints.get(key) ?? { net: track.net as string, layer: track.layer, at, arms: [] }
    joints.set(key, { ...joint, arms: [...joint.arms, { angle: degrees(at, to), track: track.id }] })
  }
  for (const track of tracks) {
    if (track.net === undefined) continue
    track.points.slice(1).forEach((to, i) => {
      const from = track.points[i] as Point
      if (Math.hypot(to.x - from.x, to.y - from.y) < JOINT_GRID) return
      add(track, from, to)
      add(track, to, from)
    })
  }
  return [...joints.values()]
}

/** The smallest angle between neighbouring arms going round the joint; arms that overlap do not count as a corner. */
function sharpest(joint: Joint): Acute | undefined {
  const arms = [...joint.arms].sort((a, b) => a.angle - b.angle)
  const gaps = arms.map((arm, i) => {
    const next = arms[(i + 1) % arms.length] as Arm
    return { angle: (next.angle - arm.angle + 360) % 360, tracks: [...new Set([arm.track, next.track])] }
  })
  const corners = gaps.filter((gap) => gap.angle > ANGLE_TOLERANCE)
  const least = corners.reduce<(typeof corners)[number] | undefined>((best, gap) => (best === undefined || gap.angle < best.angle ? gap : best), undefined)
  return arms.length < 2 || least === undefined || least.angle >= ACUTE_LIMIT - ANGLE_TOLERANCE ? undefined : { joint, angle: least.angle, tracks: least.tracks }
}

const place = (acute: Acute): string =>
  `${Number(acute.angle.toFixed(1))}° at (${mm(acute.joint.at.x)}, ${mm(acute.joint.at.y)}) on ${acute.joint.layer} (${acute.tracks.join(" and ")})`

function netWarning(name: string, acutes: readonly Acute[]): Violation {
  const sorted = [...acutes].sort((a, b) => a.angle - b.angle)
  const named = sorted.slice(0, NAMED_JOINTS).map(place).join("; ")
  const rest = sorted.length > NAMED_JOINTS ? `; and ${sorted.length - NAMED_JOINTS} more` : ""
  const message =
    `${name}: tracks meet at an inside angle under ${ACUTE_LIMIT}°, an acid trap where etchant pools: ${named}${rest}. ` +
    "Make each corner 90° or two 45° bends"
  const tracks = sorted.flatMap((acute) => acute.tracks)
  return violation("track-acute-angle", "warning", message, [...new Set(tracks)], "pcb", sorted[0]?.joint.at)
}

/** A pad's or via's copper on its layers, by net. */
interface Land {
  net: string
  layers: ReadonlySet<string>
  shape: Shape
}

function landsOf(layout: PcbLayout): Land[] {
  const pads = layout.parts.flatMap((part) => part.pads).flatMap((pad): Land[] => {
    const shape = padShape(pad)
    if (pad.net === undefined || shape === undefined) return []
    return [{ net: pad.net, layers: new Set(pad.layers === "through" ? COPPER_LAYERS : [pad.layers]), shape }]
  })
  const vias = layout.vias.flatMap((via): Land[] => (via.net === undefined ? [] : [{ net: via.net, layers: viaSpan(via), shape: { core: [via.at], radius: via.diameter / 2 } }]))
  return [...pads, ...vias]
}

const onLand = (joint: Joint, lands: readonly Land[]): boolean =>
  lands.some((land) => land.net === joint.net && land.layers.has(joint.layer) && shapeDistance({ core: [joint.at], radius: 0 }, land.shape) <= JOINT_GRID)

/** One `track-acute-angle` warning per net whose tracks meet at an inside angle under 90°, off its pads and vias. */
export function trackAngleChecks(layout: PcbLayout, netName: (net: string) => string = (net) => net): Violation[] {
  const acutes = jointsOf(layout.tracks).flatMap((joint) => sharpest(joint) ?? [])
  if (acutes.length === 0) return []
  const lands = landsOf(layout)
  const byNet = new Map<string, Acute[]>()
  for (const acute of acutes.filter((one) => !onLand(one.joint, lands))) byNet.set(acute.joint.net, [...(byNet.get(acute.joint.net) ?? []), acute])
  return [...byNet].map(([net, acutes]) => netWarning(netName(net), acutes))
}
