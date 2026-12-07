import { useMemo, useState, type ReactNode } from "react"
import type { Edit } from "../api"
import type { Actions } from "../use-actions"
import { Inspector } from "../Inspector"
import { LeftPanel } from "../LeftPanel"
import type { CanvasProps } from "../pcb/canvas-common"
import { autoPlacedParts } from "../pcb/auto-placed"
import { PcbCanvas } from "../pcb/PcbCanvas"
import type { View } from "../pcb/positions"
import { SchematicCanvas } from "../pcb/SchematicCanvas"
import type { Selection, SelectionChange } from "../selection"
import { FindBox } from "../FindBox"
import { findStatus } from "../find"
import type { useChecks } from "../use-checks"
import type { FindState } from "../use-find"
import type { StudioData } from "../use-studio-data"
import type { useWorkspace } from "../use-workspace"
import type { DrawingRename } from "../pcb/drawing-selection"
import type { SheetParent } from "../App"
import { BottomPanel } from "./BottomPanel"
import { ChangeView } from "./ChangeView"
import { Look3d } from "../look/Look3d"
import { useChangeView } from "../change-store"
import { ContextMenu } from "./ContextMenu"
import { DocTabs } from "./DocTabs"
import type { CommandId } from "./menus"
import { buildPageTree, type DocView } from "./page-tree"
import { onPage } from "./page-commands"
import { designOnPage, pageNames } from "./schematic-pages"
import { FilterPanel } from "./FilterPanel"
import { RouteStatus } from "./RouteStatus"
import { PlaceStatus } from "./PlaceStatus"
import { LayerPanel } from "./LayerPanel"
import { pourRows } from "../pcb/layers"
import { pourNetName } from "../pcb/pour-hit"
import { SideStrip } from "./SideStrip"
import { TerminalSlot } from "../terminal/TerminalSlot"
import { bottomNotice, canvasNotice, type CanvasNotice } from "./canvas-notice"
import { StartScreen } from "./StartScreen"
import { useContextMenu, type ContextMenuState } from "./use-context-menu"
import { rightTabIds, type LeftStrip, type RightStrip } from "./strip-state"
import { BOTTOM_PANEL_ID } from "./bottom-state"
import { stripPanelId } from "./SideStrip"
import { Splitter } from "./Splitter"
import { usePanelSizes, type PanelSplitter } from "./use-panel-sizes"
import "./workspace.css"

const LEFT_STRIP: ReadonlyArray<{ id: LeftStrip; label: string }> = [
  { id: "design", label: "Project Design" },
  { id: "library", label: "Common Library" },
]
const RIGHT_LABELS: Record<RightStrip, string> = { properties: "Properties", layer: "Layer", filter: "Filter", terminal: "Terminal" }

/** The right strip's tabs for the open document: Layer only on the PCB. */
const rightStrip = (view: View) => rightTabIds(view).map((id) => ({ id, label: RIGHT_LABELS[id] }))

export interface WorkspaceProps {
  /** The AI lock is closed: the canvas carries the lock's frame. */
  aiLocked?: boolean
  /** The AI lock's control, a band between the document tabs and the canvas. */
  lockControl?: ReactNode
  data: StudioData
  workspace: ReturnType<typeof useWorkspace>
  checks: ReturnType<typeof useChecks>
  find: FindState
  view: View
  onView(view: View): void
  /** The schematic page that is open. */
  page: string
  onPage(page: string): void
  selection: Selection
  onSelect(change: SelectionChange): void
  /** A drawing renamed in Properties: the selection follows it to its new id once its build lands; the result forgets it. */
  onRenameDrawing(rename: DrawingRename): () => void
  actions: Actions
  /** Runs a menu command, as the menu bar does. */
  run(command: CommandId): void
  /** `atOnce`: the Place button was pressed with the keyboard, so the part is added without a click on the canvas. */
  onPlace(part: string, atOnce?: boolean): void
  /** Library → Import by LCSC number…: opens the dialog. */
  onImportPart(): void
  /** Library → New part…: opens the dialog. */
  onNewPart(): void
  onOpenDocument(file: string, view: DocView, page?: string): void
  /** Opens a sub-sheet file as its own schematic: a double click on its symbol, or Properties. */
  onOpenSheet(file: string): void
  /** While a sheet file is open: the circuit it was opened from. */
  sheetParent?: SheetParent
  openChecks(): void
}

/** What both canvases take, once there is a design to draw; each adds the rings of its own view. */
function canvasProps({ data, workspace, checks, selection, onSelect, actions, onOpenSheet }: WorkspaceProps, onContextMenu: ContextMenuState["show"]): Omit<CanvasProps, "markers" | "gridStyle" | "gridStep" | "snap" | "onGridStep" | "theme" | "hoverLabels"> | undefined {
  const { build, circuit } = data
  if (!build.design || !circuit) return undefined
  return {
    design: build.design,
    buildId: build.finishedAt,
    buildStatus: build.status,
    builtMark: build.startMark,
    project: data.project,
    // Previews of moves and wires sent before this time are in the design the canvases draw.
    builtFrom: build.startedAt ? Date.parse(build.startedAt) : Number.NEGATIVE_INFINITY,
    circuit,
    actions,
    selection,
    onSelect,
    highlight: workspace.highlight,
    onHighlight: workspace.setHighlight,
    unit: workspace.unit,
    onToggleUnit: workspace.toggleUnit,
    activeViolation: checks.active,
    focus: checks.focus,
    onFocused: checks.focused,
    layers: workspace.layerVisibility,
    pickFilter: workspace.pickFilter,
    onContextMenu,
    onOpenSheet,
    onOpenProperties: (target) => {
      onSelect((current) => {
        if (target.kind === "wire") return current.onlyWire(target.id)
        return target.kind === "drawing" ? current.onlyDrawing(target.id) : current.only(target.name)
      })
      workspace.openProperties()
    },
  }
}

/** A canvas's own grid style and Grid step, the setter bound to its view, the Studio's theme and View → Hover labels. */
function gridProps(workspace: WorkspaceProps["workspace"], view: View) {
  return { gridStyle: workspace.gridStyles[view], gridStep: workspace.gridSteps[view], snap: workspace.snap, onGridStep: (step: number) => workspace.changeGridStep(view, step), theme: workspace.theme, hoverLabels: workspace.hoverLabels }
}

/** The schematic canvas's props for the open page: only that page's drawing, and what it adds goes on that page. */
function usePageCanvas(canvas: ReturnType<typeof canvasProps>, page: string) {
  const design = canvas?.design
  const actions = canvas?.actions
  const shown = useMemo(() => (design ? designOnPage(design, page) : undefined), [design, page])
  const paged = useMemo(
    () => (actions ? { ...actions, edit: (edits: Edit[], summary: string) => actions.edit(onPage(edits, page), summary), editMarked: (edits: Edit[], summary: string) => actions.editMarked(onPage(edits, page), summary) } : undefined),
    [actions, page],
  )
  return canvas && shown && paged ? { ...canvas, design: shown, actions: paged } : undefined
}

/** While a sheet is open, the circuit it came from, whose tabs go back to it. */
function parentTabs({ sheetParent, onOpenDocument }: WorkspaceProps) {
  if (!sheetParent) return {}
  return { parent: sheetParent.file, onParent: (view: DocView) => onOpenDocument(sheetParent.file, view) }
}

/** The canvas area while there is no design: the start screen, the build's error, or that it is building. */
function NoDesign({ notice, run }: { notice: CanvasNotice; run(command: CommandId): void }) {
  if (notice.kind === "start") return <StartScreen run={run} />
  return notice.kind === "text" ? <p className="empty">{notice.text}</p> : null
}

/** The document tabs, the open document's canvas and the bottom panel, between the side panels. */
function CenterColumn(props: WorkspaceProps & { onContextMenu: ContextMenuState["show"]; bottomSize: PanelSplitter }) {
  const { data, workspace, checks, find, view, page } = props
  const { build } = data
  const canvas = canvasProps(props, props.onContextMenu)
  const sheet = usePageCanvas(canvas, page)
  const pages = useMemo(() => pageNames(build.design), [build.design])
  // A change shown takes the canvas's place: nothing that edits is on screen while it is.
  const change = useChangeView()
  // The 3D view shows over the PCB while its tab is open; it edits nothing, so the PCB's panels stay as they are.
  const [lookOpen, setLook] = useState(false)
  const look = lookOpen && view === "pcb"
  const noticeInput = { files: data.filesListed ? data.files : undefined, build, listError: data.filesError }
  const notice = canvasNotice(noticeInput)
  return (
    <div className="center">
      <DocTabs file={data.file} view={view} pages={pages} page={page} onView={props.onView} onPage={props.onPage} look={look} onLook={setLook} {...parentTabs(props)} />
      <div className="ai-lock-band">{props.lockControl}</div>
      <section className={props.aiLocked ? "canvas ai-locked" : "canvas"} id="doc-panel" role="tabpanel" aria-labelledby={look ? "doc-tab-3d" : `doc-tab-${view}`} tabIndex={-1}>
        <NoDesign notice={notice} run={props.run} />
        {change && <ChangeView state={change} />}
        {!change && look && build.design && <Look3d design={build.design} />}
        {!change && !look && canvas && view === "pcb" && <PcbCanvas key={data.file} {...canvas} {...gridProps(workspace, "pcb")} markers={checks.markers.pcb} activeLayer={workspace.activeLayer} onActiveLayer={workspace.setActiveLayer} pourFill={workspace.pourFill} hiddenPours={workspace.hiddenPours} />}
        {!change && sheet && view === "schematic" && <SchematicCanvas key={`${data.file}
${page}`} {...sheet} {...gridProps(workspace, "schematic")} markers={checks.markers.schematic} />}
        <RouteStatus route={data.route} onCancel={() => void props.actions.cancelRoute()} />
        <PlaceStatus place={data.place} onCancel={() => void props.actions.cancelAutoplace()} />
        {find.box.open && <FindBox text={find.box.text} seq={find.box.seq} onText={find.setText} onSearch={find.search} onClose={find.close} status={findStatus(find.results.query, find.results.rows.length)} />}
      </section>
      {workspace.bottom.open && (
        <BottomPanel
          tab={workspace.bottom.tab}
          parts={data.parts}
          onPlace={props.onPlace}
          history={data.history}
          historyProblems={data.historyProblems}
          actions={props.actions}
          built={build.design !== undefined}
          buildError={bottomNotice(noticeInput)}
          rows={checks.rows}
          counts={checks.counts}
          active={checks.active}
          onPick={checks.pick}
          find={find.results}
          splitter={<Splitter edge="bottom" controls={BOTTOM_PANEL_ID} {...props.bottomSize} />}
        />
      )}
    </div>
  )
}

/** The left panel (Project Design or Common Library), once the circuit has loaded. */
function LeftSide({ data, workspace, view, page, selection, onSelect, actions, run, onPlace, onImportPart, onNewPart, onOpenDocument }: WorkspaceProps) {
  const { circuit, build, project, files, sheets, file } = data
  const pageTree = useMemo(() => buildPageTree(project, [...files, ...sheets], file, view, { names: pageNames(build.design), open: page }), [project, files, sheets, file, view, build.design, page])
  const autoPlaced = useMemo(() => autoPlacedParts(build.design, view), [build.design, view])
  if (!circuit) return null
  return (
    <LeftPanel
      circuit={circuit}
      parts={data.parts}
      onPlace={onPlace}
      onImport={onImportPart}
      onNewPart={onNewPart}
      onMakeModule={() => run("makeModule")}
      onAddModule={(module) => void actions.addModule(module, view === "schematic" ? page : undefined)}
      selection={selection}
      onSelect={onSelect}
      actions={actions}
      design={build.design}
      autoPlaced={autoPlaced}
      left={workspace.left}
      onSub={workspace.showSub}
      pageTree={pageTree}
      onOpenDocument={onOpenDocument}
      focusSearch={workspace.focusSearch}
      onSearchFocused={workspace.searchFocused}
      focusPage={workspace.focusPage}
      onPageFocused={workspace.pageFocused}
      highlight={workspace.highlight}
      onHighlight={workspace.setHighlight}
      hidden={!workspace.leftOpen}
    />
  )
}

/** The right panel: Properties, the Layer panel (PCB only) or the Filter panel, once the circuit has loaded. Properties stays mounted behind the Layer tab, so its open sections are kept. */
function RightSide({ data, workspace, checks, selection, onSelect, onRenameDrawing, actions, run, openChecks, view, onOpenSheet, sheetParent }: WorkspaceProps) {
  if (!data.circuit) return null
  const { right } = workspace
  const layerOpen = right.open && right.active === "layer"
  const filterOpen = right.open && right.active === "filter"
  const terminalOpen = right.open && right.active === "terminal"
  const keepouts = data.build.design?.pcb.board?.keepouts ?? []
  const design = data.build.design
  const pours = design ? pourRows(design.pcb.board?.pours ?? [], (net) => pourNetName(design, net), workspace.hiddenPours) : []
  return (
    <>
      <Inspector
        circuit={data.circuit}
        build={data.build}
        parts={data.parts}
        openView={view}
        selection={selection}
        onSelect={onSelect}
        onRenameDrawing={onRenameDrawing}
        actions={actions}
        run={run}
        counts={checks.counts}
        onShowChecks={openChecks}
        hidden={!right.open || right.active !== "properties"}
        focusField={workspace.focusField}
        onFieldFocused={workspace.fieldFocused}
        onOpenSheet={onOpenSheet}
        parentDesign={sheetParent?.design}
      />
      {layerOpen && <LayerPanel visibility={workspace.layerVisibility} filter={workspace.layerFilter} hasKeepouts={keepouts.length > 0} boardLayers={design?.pcb.board?.layers ?? 2} onFilter={workspace.setLayerFilter} onToggle={workspace.toggleLayerShown} active={workspace.activeLayer} onActive={workspace.setActiveLayer} pours={pours} onTogglePour={workspace.togglePourShown} references={design?.references} actions={actions} />}
      {filterOpen && <FilterPanel view={view} filter={workspace.pickFilter} onToggle={workspace.togglePickable} />}
      {/* Mounted behind the other tabs once opened, so its shell and what it shows stay while another tab is open. */}
      <TerminalSlot open={terminalOpen} />
    </>
  )
}

/** The row under the toolbar: the strips at the edges, the side panels, and the centre column. */
export function Workspace(props: WorkspaceProps) {
  const { data, workspace, selection, onSelect } = props
  const contextMenu = useContextMenu({ circuit: data.circuit, design: data.build.design, selection, onSelect, run: props.run, openProperties: workspace.openProperties, edit: props.actions.edit, onHighlight: workspace.setHighlight })
  // The side panels exist once the circuit has loaded, and show while their strips have them open.
  const loaded = Boolean(data.circuit)
  const open = { left: workspace.leftOpen && loaded, right: workspace.right.open && loaded }
  const sizes = usePanelSizes(open)
  return (
    <main className="workspace" ref={sizes.root} style={sizes.style}>
      <SideStrip side="left" tabs={LEFT_STRIP} active={workspace.left.strip} open={workspace.left.open} onClick={workspace.clickLeft} onSelect={workspace.selectLeft} />
      <LeftSide {...props} />
      {open.left && <Splitter edge="left" controls={stripPanelId("left")} {...sizes.left} />}
      <CenterColumn {...props} onContextMenu={contextMenu.show} bottomSize={sizes.bottom} />
      {open.right && <Splitter edge="right" controls={stripPanelId("right")} {...sizes.right} />}
      <RightSide {...props} />
      <SideStrip side="right" tabs={rightStrip(props.view)} active={workspace.right.active} open={workspace.right.open} onClick={workspace.clickRight} onSelect={workspace.selectRight} />
      {contextMenu.open && <ContextMenu entries={contextMenu.open.entries} at={contextMenu.open.at} onRun={contextMenu.runItem} onClose={contextMenu.close} />}
    </main>
  )
}
