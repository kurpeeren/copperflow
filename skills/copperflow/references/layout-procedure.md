# Layout procedure

The order a board is laid out in and the rules each step keeps: place, set the rules, route, check,
and only then export. Each step says what the tools do by themselves and what is left to you.
(Without this skill installed, `guide { "topic": "layout-procedure" }` returns this page.)
The tool calls are in [copper.md](copper.md), the rules file in [design-rules.md](design-rules.md).

## 1. Place

Do these first, by hand, because `autoplace` leaves every part that has a position (and every locked
part) where it is:

- The board outline (`fit_board`, or `{ drawing: "case.dxf" }`) and the mounting holes (`edit_circuit`
  `add_hole`).
- What the enclosure fixes: connectors, switches, LEDs at a front panel. `set_props` `{ pcbX, pcbY,
  pcbRotation }` fixes a place; `pcbEdge` only an edge.
- Parts that must stay apart, which `autoplace` cannot tell: it places by connections only and knows
  nothing of heat or voltage. Put hot parts (regulators, power resistors) away from heat-sensitive
  ones (crystals, sensors, electrolytic capacitors), and every part of a high-voltage net in its own
  area, away from low-voltage parts and their copper.

Then `autoplace`. What it does:

- Order: the decoupling capacitors of chips already placed, the chip with most connections, then each
  time the part most tied to what is placed, every chip followed by its decoupling capacitors;
  connectors last, on the board edge nearest the parts they serve, pins inward.
- A decoupling capacitor goes beside the supply pin it serves; a crystal beside its two chip pins,
  its load capacitors on its far side; a pull-up or an LED's resistor beside its pin. Practice:
  same side as the chip, the path supply → capacitor → pin, the smallest value nearest the pin
  (https://jlcpcb.com/blog/bypass-capacitor-in-pcb-layout).
- Courtyards never overlap: it keeps 0.25 mm between them (copperflow's own gap), clear of keepouts
  and holes, and inside the board less `boardEdgeClearance` (0.2 mm in the built-in profiles, from
  https://jlcpcb.com/capabilities/pcb-capabilities, "Outline", "Routed").
- It shortens the wiring, so the parts of one signal path group by their connections. A sub-sheet
  instance is placed as one block. Grouping by function beyond that is yours: write each block as a
  sheet, or place it with `autoplace` `{ parts: [...] }` block by block.

Then review, and move with `set_props` where needed: `render` `{ file }`, and the longest connections
in `circuit_summary` `{ file, view: "board" }`. The power path (input connector → protection →
regulator → load) should be a short, straight chain; a switching regulator's input capacitor
beside its input pin.

## 2. Set the rules

Before any routing, give the nets classes with `set_rules`
(`{ rules: { netClasses: { power: { nets: ["VIN", "V5"], current: 3 } } } }`):

- **Power nets: `current`** in amperes. With no `trackWidth`, the class routes at the IPC-2221 width
  for that current (outer layer, 10 °C rise, the profile's `fabrication.copperThickness`, 1 oz =
  0.035 mm when it gives none), rounded up to 0.05 mm, and never thinner than the default class's
  0.25 mm (a net given a current is a power net) or the fabrication minimum. A written `trackWidth`
  wins, and `track-current` still warns when it is too thin. A class with an `impedance` and no
  `trackWidth` takes the impedance's width, not the current's. A port's `carries` text sets no
  width; it only feeds the `track-current` and `pour-current` warnings.
- **High-voltage nets: `voltage`**, the peak volts to other nets (a number; 230 V AC is 325 V peak).
  Its copper keeps at least the spacing in the table below from other nets' copper, everywhere:
  router, `route_track`, the clearance checks. Between two classes the larger voltage counts; nets
  of one class keep the class's spacing between each other too. A larger `clearance`, or a
  `classClearance` entry for a pair of classes, still wins.

Width for current, 1 oz copper (0.035 mm), outer layer, 10 °C rise:

| Current | IPC-2221 formula | Width a class with this `current` routes at |
|---------|------------------|---------------------------------------------|
| 1 A     | 0.30 mm          | 0.35 mm                                     |
| 3 A     | 1.37 mm          | 1.4 mm                                      |
| 5 A     | 2.77 mm          | 2.8 mm                                      |
| 10 A    | 7.19 mm          | 7.2 mm                                      |

The formula is I = 0.048 · ΔT^0.44 · A^0.725 (A in square mils), width = A / 1.378 mil for 1 oz:
https://www.protoexpress.com/blog/ipc-2221-circuit-board-design/. The class width is the formula
rounded up to 0.05 mm, so its own tracks never trip `track-current`. Up to about 0.87 A the formula
asks for 0.25 mm or less, so the class routes at the 0.25 mm floor. 10 A is better carried in a pour,
on both layers, or in thicker copper. The same page says IPC-2152 supersedes these charts; use it
when the margin is small. The width a class's `current` sets uses this outer-layer formula; on a
4-layer board a power net routed on an inner layer needs about twice that width, so give its class a
`trackWidth` or keep its tracks on the outer layers.

Spacing for voltage, IPC-2221B Table 6-1, column B2 (external conductors, uncoated, sea level to
3050 m), https://www.protoexpress.com/blog/ipc-2221-circuit-board-design/:

| Peak volts | Spacing |
|------------|---------|
| 0–15       | 0.1 mm  |
| 16–30      | 0.1 mm  |
| 31–50      | 0.6 mm  |
| 51–100     | 0.6 mm  |
| 101–150    | 0.6 mm  |
| 151–170    | 1.25 mm |
| 171–250    | 1.25 mm |
| 251–300    | 1.25 mm |
| 301–500    | 2.5 mm  |
| above 500  | 0.005 mm per volt |

A voltage above a row's top is in the next row (30.5 V needs 0.6 mm). This is clearance through air
only: mains needs creepage too, from the product's safety standard (wider gaps, slots in the board).
No check measures creepage; set the gap with `classClearance` and check it yourself.

Rules set after copper exists do not move it: `set_rules` names the tracks now narrower than their
class; `remove_copper` `{ file, nets }` and `autoroute` again.

## 3. Route

1. **Ground pours** first on a two-layer board: `edit_circuit` `add_pour` `{ net: "GND", layer: "top" }`,
   and the same on `bottom`. Keep the bottom one as whole as you can, and never route a fast signal
   across a gap in the ground under it
   (https://www.ti.com/document-viewer/lit/html/SLLA284G/GUID-70A502C2-0DE5-4A92-8C3A-BE16D8AB564C).
2. **Critical nets** you want routed before the rest (a crystal, a differential pair, a switching
   loop): `autoroute` `{ file, nets: [...] }` first.
3. **The rest:** `autoroute` `{ file }`. Power routes first by itself: nets whose class gives a
   `current` or is wider than the default class, widest first; then the others, shortest connection
   first. Each net routes at its class's width.

What the router keeps, and what `route_track` keeps when you draw by hand:

- **Clearance, edge to edge.** The router and `route_track` keep the gap the `copper-clearance` check
  needs for the two nets (class clearance, `classClearance`, voltage). So a track goes between two
  fine-pitch pads only when its width plus twice the clearance fits; `route_track` by points is
  refused otherwise, naming the gap measured and the gap needed (`Nothing was written.`). JLCPCB's
  standard minimum is 0.1 mm track and 0.1 mm gap in 1 oz
  (https://jlcpcb.com/capabilities/pcb-capabilities, "Traces"); the default class keeps 0.25 mm and
  0.2 mm. A track by points is not measured against pours: the fill is cut again round it.
- **45° corners, no acute angles.** Practice: 45° bends or arcs, never an angle under 90°
  (https://resources.altium.com/p/top-pcb-design-guidelines-every-pcb-designer-needs-to-know). The
  router moves in eight directions and never turns by 135° or more, so its own paths have no acute
  corner; its cleanup gives a 90° corner a 45° chamfer where one fits with clearance, and keeps the
  90° corner where none does. `route_track` by points draws exactly the corners you give: make each
  bend 45° yourself, or round corners with `fillet_tracks`.
- **Vias: as few as possible.** The router prices a via as 20 grid steps and its cleanup takes out a
  via where the same path fits on one layer. By hand, stay on one layer where you can.
- **Pad entry** is yours on hand-drawn tracks: the router may enter a pad from any side. Enter a pad
  from its end, along its long axis, no wider than the pad, and leave no stub.

After routing, the ground stitching is yours: add GND vias with `route_track` `{ file, at: { x, y },
net: "GND" }` so the two ground pours join each other often, at ground pads on the far layer and
along the pours' edges. A piece of fill that touches no copper of its net is dropped; a GND via in it
keeps it.

## 4. Check, then export

`check_circuit` `{ file }` (filter `copper` for every copper finding). Fix every error; read every
warning:

- `clearance`, `copper-clearance`, `short`: copper of two nets too near, or touching.
- `track-width`: a track narrower than its class or the profile's minimum.
- `track-current`, `pour-current`: a track or pour too thin for the current its net carries.
- `unrouted`: connections still missing; the board is not finished.
- `track-acute-angle`: two segments of a net's tracks meet on one layer at under 90° (an acid trap).
  A joint on a pad or via of the same net is not counted. Redraw that corner as 90° or two 45° bends.
- `silk-on-pad`, `courtyard-overlap`, `board-edge`, `keepout`: placement and silkscreen.

Look once more with `render`. Export (`export` `{ file, as: "fabrication" }`) only with 0 errors and
no `unrouted` warning.

## What stays manual

- Keeping hot parts and high-voltage parts apart from the rest while placing.
- Grouping parts by function beyond what their connections and sheets give.
- Creepage for mains: slots and gaps beyond the IPC-2221B clearance.
- Ground stitching vias between the two pours.
- 45° bends and pad entry on tracks drawn by points.
