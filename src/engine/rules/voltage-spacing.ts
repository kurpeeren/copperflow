// The least spacing between conductors for the voltage between them: IPC-2221B, Table 6-1 "Electrical Conductor
// Spacing", column B2 (external conductors, uncoated, sea level to 3050 m). Read from
// https://www.protoexpress.com/blog/ipc-2221-circuit-board-design/ (the standard itself is not free to read).
// This is clearance through air only; mains products also need creepage from their own safety standard.

/** Each row: the highest voltage in it, in volts (peak, DC or AC), and the spacing it needs, in mm. */
const ROWS: readonly (readonly [number, number])[] = [
  [15, 0.1],
  [30, 0.1],
  [50, 0.6],
  [100, 0.6],
  [150, 0.6],
  [170, 1.25],
  [250, 1.25],
  [300, 1.25],
  [500, 2.5],
]

/** Above the last row: this much per volt, in mm. */
const PER_VOLT_ABOVE = 0.005

/** The spacing in mm the voltage between two conductors needs; a voltage above a row's top is in the next row. */
export function voltageSpacing(volts: number): number {
  const row = ROWS.find(([top]) => volts <= top)
  return row === undefined ? volts * PER_VOLT_ABOVE : row[1]
}
