import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type RefObject
} from 'react'
import type { LevelData, LevelObject, LevelSprite, PaletteEdit } from '../../preload/api'
import {
  duplicateObjectClone,
  moveToIndex,
  type LevelAction,
  type LevelState
} from './canvas/level-reducer'
import {
  CELL_PX,
  EXIT_MARKER_HALF_PX,
  INCOMING_HIT_HALF_PX,
  LEVEL_CELLS_H,
  LEVEL_CELLS_W,
  LEVEL_PX_H,
  LEVEL_PX_W,
  SCREEN_CELLS,
  SPAWN_HIT_HALF_PX,
  SPAWN_MARKER_DY,
  exitMarkerX,
  exitMarkerY,
  makeScreenIndex,
  screenCol,
  screenOf,
  screenRow,
  snapCellDelta
} from './canvas/geometry'
import { MAX_LEVEL_SPRITES, clampCell, clampGroupMove, clampObjectMove, clampObjectResize, clampSpriteMove } from './canvas/limits'
import { formatLevelId, getLevel } from './data/levels'
import { hex0x } from './lib/hex'
import type { IncomingExit, LayerVisibility, PlacementItem, Selection, WorldMapSpawn } from './types'
import { incomingIdentity } from './lib/warp-graph'
import { getRoomMetadata, useRoomMetadata } from './data/room-metadata'
import { useObjectInfluence } from './hooks/useObjectInfluence'
import { usePlacementFootprint } from './hooks/usePlacementFootprint'
import { useObjectCells } from './hooks/useObjectCells'
import { useNeighborDependencies } from './hooks/useNeighborDependencies'
import { useBehaviorProbes } from './hooks/useBehaviorProbes'
import { useEntityRenderValidity } from './hooks/useEntityRenderValidity'
import { useGeneratorThumbnails } from './hooks/useGeneratorThumbnails'
import {
  hitObjectResize,
  extentFromHandle,
  cursorForHandle,
  type ResizeHandle
} from './canvas/draw/handles'
import { objectSizeMode } from './data/object-record'
import { useObjectPropertyTable } from './hooks/useObjectPropertyTable'
import { ContextMenu, type ContextMenuItem } from './ContextMenu'
import { ReorderSlider } from './ReorderSlider'
import { Minimap } from './Minimap'

import {
  applyShiftClick,
  collectEraseHits,
  hitTestAll,
  hitTestExit,
  hitTestIncoming,
  hitTestObject,
  hitTestRect,
  hitTestSpawn,
  hitTestSprite,
  objectHitAtPoint,
  selectionKey,
  spriteHit,
  unionSelections
} from './canvas/hit-test'
import {
  INITIAL_VIEW,
  ZOOM_STEP,
  clientToWorld,
  edgeScrollPan,
  fitViewForLevel,
  focusViewFor,
  reanchorCanvasPoint,
  stepZoomPreset,
  zoomAt,
  zoomTo,
  type View
} from './canvas/view'
import { publishZoom } from './canvas/zoom-store'
import { useLevelRenderLayers } from './hooks/useLevelRenderLayers'
import { drawScene } from './canvas/draw/scene'
import { objectOutlineBoxes } from './canvas/draw/objects'
import type { CameraPreview } from './canvas/draw/camera-preview'
import { CAMERA_H, CAMERA_W, clampPanToCamera } from './canvas/parallax'
import { CameraPreviewControl } from './canvas/CameraPreviewControl'
import { persistedState } from './lib/persisted-state'
import type { AutoscrollModel } from '../../preload/api'
import { AUTOSCROLL_MAX_X, AUTOSCROLL_MAX_Y, isAutoscrollSprite } from 'snes-framework/autoscroll-model'
import { hitTestCheckpoint, type AutoscrollOverlay } from './canvas/draw/autoscroll'
import { appendMenuItems, checkpointMenuItems } from './canvas/autoscroll-menu'
import { setCheckpoint, spriteTrack, type CheckpointRef } from './lib/autoscroll-edit'
import { AUTOSCROLL_FRAME_MS, createAutoscrollPlayback, type AutoscrollPlaybackRequest } from './lib/autoscroll-playback'
import { hasSpriteProperties } from './data/sprite-property-fields'

/** Camera Preview popup settings (mask / zoom / snap) — persisted; the on/off
 *  checkbox is session-only (a transient inspection mode). */
const CAMERA_SETTINGS_STORE = persistedState<CameraPreview>('shinyEgg.cameraPreview.v1', {
  mask: false,
  zoom: 2,
  snap: 'none'
})

export interface CanvasProps {
  hasAssets: boolean
  selectedLevelRecordId: number | null
  /** Current canvas selection (an array — multi-select is length > 1, objects +
   *  sprites only; exits/incoming/spawn are always single). */
  selection: Selection[]
  onSelect: (sel: Selection[]) => void
  onJumpToLevel: (id: number) => void
  layers: LayerVisibility
  /** Entries from sibling rooms in the current sub-level graph that warp
   *  INTO this level. Filtered by App for the currently-loaded level. */
  incoming: IncomingExit[]
  /** Drag-commit of an incoming marker → edit the SOURCE exit's destX/destY in
   *  its (different) level. App writes that level's overlay (auto-save), marks
   *  the build dirty, refreshes the markers, and records a reversible undo. */
  onMoveIncoming: (incoming: IncomingExit, destX: number, destY: number) => void
  /** Level state lives in App so the toolbar's Save button can read
   *  dirty + dispatch `saved`. Canvas reads `level` and dispatches edit
   *  actions through these props. */
  levelState: LevelState
  dispatchLevel: Dispatch<LevelAction>
  /** Saved overlay edits exist that the last build doesn't include — shows a
   *  "rebuild to refresh" hint in the status bar (render decodes the last-built
   *  ROM; the user rebuilds when they want fresh graphics). */
  needsBuild: boolean
  /** Short label naming the shared bank pool(s) this level's streams live in
   *  (with used/limit bytes) — shown in the status bar. Null while the budget
   *  report is loading or for empty/special slots. See lib/level-blockers
   *  `poolSummary`. */
  poolLabel: string | null
  /** Debug object-finder camera-focus request: jump the view to a cell. The
   *  `nonce` makes a repeat jump to the same cell still fire. App changes
   *  `selectedLevelRecordId` alongside it, so a cross-level jump is handed to the load
   *  effect via `pendingFocusRef`. */
  focusRequest: { levelRecordId: number; x: number; y: number; zoom?: number; nonce: number } | null
  /** Mirror of the live camera (pan/zoom). App reads it to snapshot the view
   *  when navigating away (back/forward history); Canvas writes it on every view
   *  change. A ref so it never re-renders App. */
  cameraRef: RefObject<View>
  /** Live viewport pixel size, mirrored here (like cameraRef) so App-level paste
   *  can keep an off-screen target on-screen. */
  viewportRef: RefObject<{ w: number; h: number }>
  /** Back/forward camera restore: set the view to a stored snapshot for
   *  `levelRecordId`. Highest-priority view source on load (overrides spawn/fit);
   *  `nonce` re-fires a repeat restore to the same view. */
  cameraRequest: { levelRecordId: number; view: View; nonce: number } | null
  /** Toolbar zoom-preset pick: zoom to the absolute level about the viewport
   *  centre (keeps what the user is looking at in place). `nonce` re-fires a
   *  repeat pick of the same preset after wheel-zooming away and back. */
  zoomRequest: { zoom: number; nonce: number } | null
  /** The Add-picker's armed entity, or null when not in place mode. When set the
   *  Place tool is active: a cursor-following ghost previews it and a quiet canvas
   *  click places it at the clicked cell (via onPlaceAt) instead of selecting. */
  placement: PlacementItem | null
  /** Commit the armed entity at a cell. `keepPlacing` (Shift-click) keeps the
   *  item armed for rapid repeat placement instead of selecting the placed
   *  entity and dropping back to Select. */
  onPlaceAt: (cellX: number, cellY: number, keepPlacing: boolean) => void
  /** Right-click while placing → clear the armed item and drop back to the
   *  Select tool (mirrors Escape) instead of opening the entity context menu. */
  onCancelPlacement: () => void
  /** Region-pick mode (Graphics panel "Region" tab → BG1): a shift-drag marquee
   *  commits the dragged cell rectangle via `onRegionPicked` instead of selecting
   *  entities. */
  regionPickMode?: boolean
  onRegionPicked?: (rect: { col0: number; row0: number; cols: number; rows: number }) => void
  /** Erase tool active → a press starts a sweep that deletes every object /
   *  sprite the cursor touches. Gated by the same outline visibility as
   *  selection: objects need `bg1Outlines`, sprites need `spriteOutlines` (only
   *  what's visibly outlined is erasable). The drag accumulates targets locally
   *  and commits one batch `deleteEntities` on release (single undo + re-decode). */
  eraseTool: boolean
  /** Set Spawn tool active → a quiet left click sets / clears the Test Level
   *  spawn override (same toggle as the middle-click shortcut). When true the
   *  selection-drag branches are suppressed so every click targets the spawn. */
  spawnTool: boolean
  /** Paint tool active → left-drag paints a surface height at each cell-corner
   *  column (Shift-drag erases). The drag accumulates locally and commits one
   *  `onPaintStroke` on release, which re-fits the whole curve to std objects. */
  paintTool: boolean
  /** The committed painted curve: cell-corner column → row. Drawn as the paint
   *  overlay (with the live drag merged on top while painting). */
  paintHeights: ReadonlyMap<number, number>
  /** Commit a finished paint gesture: columns set (col→row) and columns erased. */
  onPaintStroke: (set: Array<[number, number]>, erased: number[]) => void
  /** The current Test Level spawn override IN CELL COORDS, already filtered by
   *  App to the displayed level (null when none / set on another level). Drawn
   *  as a Yoshi egg; session-only, never saved to the ROM. */
  testSpawn: { x: number; y: number } | null
  /** Place / move the spawn override to a clicked cell. */
  onSetTestSpawn: (cellX: number, cellY: number) => void
  /** Remove the spawn override (fired when a set/middle click lands on it). */
  onClearTestSpawn: () => void
  /** All live world-map spawn markers in the loaded room. An empty list means
   *  there is no wired entrance here; extract-time `level.spawn` is not used. */
  spawnOverride: WorldMapSpawn[]
  /** Commit an absolute spawn cell to the entrance-table document (the marker
   *  drag's release). One undo step; the marker follows via `spawnOverride`. */
  onSpawnCommit: (x: number, y: number, entranceIndex?: number) => void
  /** The palette color-edit DRAFT (usePaletteEditor) — fed to the render layers
   *  as `paletteOverride` so the canvas previews unsaved palette edits live (no
   *  build). See hooks/useLevelRenderLayers. */
  paletteOverride: PaletteEdit[]
  /** The current level's 24 backdrop-gradient stops (BASE ⊕ the gradient editor
   *  draft), or null for a solid-backdrop level — fed to the render layers as
   *  `gradientOverride` so the canvas previews unsaved gradient edits live. */
  gradientOverride: number[] | null
  /** Bumped on every successful build — forces the render layers to re-fetch from
   *  the freshly-built ROM (asm/palette edits only reach the pixels via a rebuild,
   *  and nothing else in the render deps changes). See hooks/useLevelRenderLayers. */
  renderRefresh: number
  /** Decode PRNG-seed override (the toolbar's "Refresh RNG" action) — re-rolls
   *  the cosmetic random-tile variants. Changing it re-fetches bg1 + collision.
   *  `undefined` ⇒ the default deterministic seed. See hooks/useLevelRenderLayers. */
  prngSeed: number | undefined
  /** App-wide canvas background color (`#rrggbb`) — also used for the level-
   *  switch wipe so that transient matches the surrounding background. */
  canvasBackground: string
  /** App-wide grid line color (rgba string, with alpha) — see draw/grid.ts. */
  gridColor: string
  /** Autoscroll paths to draw (App picks the tracks) + their edit callbacks,
   *  or null when none are shown. Nodes drag to move a checkpoint (one commit
   *  on release); right-click edits. See canvas/draw/autoscroll.ts. */
  autoscroll: CanvasAutoscroll | null
  /** A running autoscroll preview: the canvas follows the scripted camera and
   *  takes no input until it is stopped. Null = normal editing. */
  autoscrollPlayback: AutoscrollPlaybackRequest | null
  onStopAutoscroll: () => void
  /** Drop the active checkpoint (its path was hidden by a layer toggle). */
  onClearCheckpoint: () => void
  /** Open the Sprite Properties window at a sprite ID (sprite context menu). */
  onOpenSpriteProperties: (num: number) => void
  /** Open the Autoscroll window at a track (autoscroll sprite / node menu). */
  onOpenAutoscroll: (track: number) => void
}

export interface CanvasAutoscroll {
  overlay: Omit<AutoscrollOverlay, 'drag'>
  /** Commit an edited model (null = refused op; `reason` explains why). */
  onCommit: (next: AutoscrollModel | null, reason?: string) => void
  /** A quiet click on a node: make it the active checkpoint. */
  onSelectCheckpoint: (track: number, ref: CheckpointRef) => void
  onDeleteCheckpoint: (ref: CheckpointRef) => void
}

/** Mouse movement (px) past which a press becomes a drag, not a click. */
const CLICK_THRESHOLD = 4

/** Max ms between two clicks at the same spot to count as a double-click. */
const DOUBLE_CLICK_MS = 350

/**
 * The "rebuild to refresh" status hint is suppressed for now: the only editable
 * data today (level objects/sprites/exits) renders live via the override path,
 * so no cart rebuild is needed to see edits. Flip this on — scoped to the
 * relevant edits — once we have changes that DO require a rebuild (graphics,
 * palettes, asm/strings). The `needsBuild` plumbing stays wired meanwhile.
 */
const SHOW_REBUILD_HINT = false

export function Canvas({
  hasAssets,
  selectedLevelRecordId,
  selection,
  onSelect,
  onJumpToLevel,
  layers: layersProp,
  incoming,
  onMoveIncoming,
  levelState,
  dispatchLevel,
  needsBuild,
  poolLabel,
  focusRequest,
  cameraRef,
  viewportRef,
  cameraRequest,
  zoomRequest,
  placement,
  onPlaceAt,
  onCancelPlacement,
  regionPickMode,
  onRegionPicked,
  eraseTool,
  spawnTool,
  paintTool,
  paintHeights,
  onPaintStroke,
  spawnOverride,
  onSpawnCommit,
  testSpawn,
  onSetTestSpawn,
  onClearTestSpawn,
  paletteOverride,
  gradientOverride,
  renderRefresh,
  prngSeed,
  canvasBackground,
  gridColor,
  autoscroll,
  autoscrollPlayback,
  onStopAutoscroll,
  onClearCheckpoint,
  onOpenSpriteProperties,
  onOpenAutoscroll
}: CanvasProps): JSX.Element {
  // Place mode is driven purely by an armed picker entity — `placement !== null`
  // is the single source of truth (there is no separate "place tool" flag). The
  // derived bool gates every place-vs-select branch below.
  const placing = placement !== null
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState<View>(INITIAL_VIEW)
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  // Camera Preview: on/off is session-only (a transient inspection mode); the popup
  // settings (mask / zoom / snap) persist. While on, the view zoom is pinned to the
  // chosen 1×–4×.
  const [cameraOn, setCameraOn] = useState(false)
  const [cameraSettings, setCameraSettings] = useState<CameraPreview>(() => CAMERA_SETTINGS_STORE.load())
  const [playbackFrame, setPlaybackFrame] = useState<ReturnType<typeof createAutoscrollPlayback>['frame'] | null>(null)
  const playingPreview = autoscrollPlayback !== null
  useLayoutEffect(() => {
    if (!autoscrollPlayback) {
      setPlaybackFrame(null)
      return
    }
    const playback = createAutoscrollPlayback(autoscrollPlayback)
    let previous = playback.frame
    setPlaybackFrame(previous)
    if (previous.status !== 'playing') return
    let last = performance.now()
    let elapsed = 0
    let handle = requestAnimationFrame(function tick(now) {
      // Fixed NTSC simulation steps regardless of the monitor refresh rate.
      // Limit catch-up when Chromium resumes a suspended window.
      elapsed += Math.max(0, Math.min(now - last, 250))
      last = now
      const steps = Math.floor(elapsed / AUTOSCROLL_FRAME_MS)
      elapsed -= steps * AUTOSCROLL_FRAME_MS
      playback.advance(steps)
      const next = playback.frame
      if (next.x !== previous.x || next.y !== previous.y || next.status !== previous.status) {
        setPlaybackFrame(next)
        previous = next
      }
      if (next.status === 'playing') handle = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(handle)
  }, [autoscrollPlayback])
  const roomMetadata = useRoomMetadata()
  useEffect(() => {
    CAMERA_SETTINGS_STORE.save(cameraSettings)
  }, [cameraSettings])
  const cameraOnRef = useRef(cameraOn)
  cameraOnRef.current = cameraOn || playingPreview
  // Render Only: a session-only override that hides every editor overlay (object
  // outlines, sprite outlines, exits, collision) for a clean look at the rendered
  // level — WITHOUT touching the toolbar layer toggles. It rides over `layers`
  // here (see the effective-layers memo) rather than mutating App's state, so the
  // toolbar buttons keep showing the user's real choices; flipping it off restores
  // them. Because the effective layers feed hit-testing too, the hidden overlays
  // also stop capturing clicks while Render Only is on (nothing to select behind a
  // hidden outline).
  const [renderOnly, setRenderOnly] = useState(false)
  useEffect(() => {
    if (renderOnly || layersProp.spriteOutlines === 'off') onClearCheckpoint()
  }, [onClearCheckpoint, renderOnly, layersProp.spriteOutlines])
  // Effective layer visibility: the prop, with the overlay layers forced off while
  // Render Only is active. EVERY internal consumer (drawScene + all hit-tests) reads
  // this `layers`, so the override is total and single-sourced.
  const layers = useMemo<LayerVisibility>(
    () =>
      playingPreview
        ? { ...layersProp, bg1: true, bg2: true, bg3: true, backdrop: true, sprites: true, grid: 'off', bg1Outlines: 'off', spriteOutlines: 'off', exits: false, collision: false }
        : renderOnly
        ? { ...layersProp, bg1Outlines: 'off', spriteOutlines: 'off', exits: false, collision: false }
        : layersProp,
    [renderOnly, playingPreview, layersProp]
  )
  // Space toggles Render Only; Shift+Space toggles Camera Preview. Both are
  // canvas-local view overrides, so their shortcut lives here (next to their
  // state) rather than in App's plain-key handler. Ignored while typing in a
  // field, and — since both toggles are checkboxes (INPUT) — when one holds
  // focus, so its native Space toggle still fires (a single flip, not a double).
  // Ctrl/Cmd/Alt are left alone so other chords keep working.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (playingPreview) return
      if (e.key !== ' ' && e.code !== 'Space') return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          t.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      if (e.shiftKey) setCameraOn((v) => !v)
      else setRenderOnly((v) => !v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [playingPreview])
  // Pin the view zoom to the selected 1×–4× whenever Camera Preview is on. Zoom ABOUT
  // THE VIEWPORT CENTRE (not by keeping pan) so the camera keeps the same level
  // position when the zoom changes — the camera is the viewport-centre world point,
  // and zoomAt holds that point fixed. Then lock the pan to the level bounds so the
  // camera can't sit past an edge — this covers ENABLING preview (from any prior
  // view), a zoom change, and a viewport resize, which the drag-time lock can't.
  useEffect(() => {
    if (!cameraOn) return
    setView((v) => {
      const zoomed =
        v.zoom === cameraSettings.zoom ? v : zoomAt(v, size.w / 2, size.h / 2, cameraSettings.zoom / v.zoom)
      const locked = clampPanToCamera(zoomed, size, LEVEL_PX_W, LEVEL_PX_H)
      return locked.panX === zoomed.panX && locked.panY === zoomed.panY
        ? zoomed
        : { ...zoomed, panX: locked.panX, panY: locked.panY }
    })
  }, [cameraOn, cameraSettings.zoom, view.zoom, size])
  const level = levelState.level
  // Selection derivations. `primary` (the sole element when exactly one thing is
  // selected; null while multi) drives the single-entity interactions — move /
  // resize / links / context-menu / arrow nudge. The uid sets drive the draw
  // highlight, so a multi-select lights up every selected object/sprite.
  const primary = selection.length === 1 ? selection[0]! : null
  const selObjUids = useMemo(
    () => new Set(selection.flatMap((s) => (s.kind === 'object' ? [s.uid] : []))),
    [selection]
  )
  const selSprUids = useMemo(
    () => new Set(selection.flatMap((s) => (s.kind === 'sprite' ? [s.uid] : []))),
    [selection]
  )
  // Live reorder PREVIEW (reorder slider): the entity moved to its pending
  // stream position, fed to the render layers WITHOUT committing — so the draw
  // order updates while dragging but the undo step lands once, on release. The
  // index is throttled by the slider, so a continuous drag re-decodes at most
  // once per window. `moveToIndex` returns the same slice ref when nothing moved,
  // preserving structural sharing: an object preview re-fetches only bg1 +
  // collision (header/sprites slices untouched); a sprite preview only the
  // sprite layer.
  const [previewReorder, setPreviewReorder] = useState<{
    kind: 'object' | 'sprite'
    uid: number
    index: number
  } | null>(null)
  const renderLevel = useMemo(() => {
    if (!level || !previewReorder) return level
    if (previewReorder.kind === 'object') {
      const objects = moveToIndex(level.objects, previewReorder.uid, previewReorder.index)
      return objects === level.objects ? level : { ...level, objects }
    }
    const sprites = moveToIndex(level.sprites, previewReorder.uid, previewReorder.index)
    return sprites === level.sprites ? level : { ...level, sprites }
  }, [level, previewReorder])

  // Per-level render layers (bg1 / sprite / bg2-3 / collision) — RGBA results +
  // ready-to-draw ImageBitmaps, re-fetched on every level/edit. Fed `renderLevel`
  // so the reorder preview shows live. See hooks/useLevelRenderLayers.
  const {
    bg1Canvas,
    spriteCanvas,
    spriteBounds,
    bgLayers,
    collisionCanvas,
    renderVersion
  } = useLevelRenderLayers(renderLevel, paletteOverride, renderRefresh, canvasBackground, prngSeed, gradientOverride)
  const [loadError, setLoadError] = useState<string | null>(null)
  // Hover preview — objects show a chartreuse box; cel-backed sprites a
  // size-matched chartreuse box, marker/flag sprites a chartreuse ring.
  // Exits don't have a hover state (the cyan diamond is already prominent
  // enough; adding more visual noise around it doesn't help recognition).
  const [hovered, setHovered] = useState<LevelObject | null>(null)
  // CSS cursor when hovering a resize handle on the selected object (e.g.
  // `nwse-resize`); null otherwise → the className-based cursor applies.
  const [resizeCursor, setResizeCursor] = useState<string | null>(null)
  const [hoveredSprite, setHoveredSprite] = useState<LevelSprite | null>(null)
  // Exit / spawn / incoming hover is boolean only — they don't get a visual
  // hover state, but we still want the cursor to flip to `pointer`.
  const [hoveredExit, setHoveredExit] = useState<boolean>(false)
  const [hoveredSpawn, setHoveredSpawn] = useState<boolean>(false)
  const [hoveredIncoming, setHoveredIncoming] = useState<boolean>(false)
  // Cursor cell (level x/y) for the bottom-right coordinate readout. Null when
  // the cursor is off the canvas or outside the level extent.
  const [cursorCell, setCursorCell] = useState<{ x: number; y: number } | null>(null)
  // Place-mode ghost target: the cell the armed entity's preview follows. Only
  // non-null while placing AND the cursor is over the level, so the draw effect
  // stays quiet (no per-cell redraw) outside place mode. Cleared when place mode
  // ends and on pointer-leave.
  const [previewCell, setPreviewCell] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!placing) setPreviewCell(null)
  }, [placing])

  // Press state — kept in a ref so mousemove doesn't re-render. `moved`
  // flips to true once the press passes CLICK_THRESHOLD; that gates both
  // pan-vs-click classification and the actual view update.
  //
  // Drag modes: `pan` (default — moves the camera), `moveObj` (press inside a
  // selected object's box → translate it), and `moveSprite` (press on a
  // selected sprite → translate it). The mousedown handler picks the mode; the
  // mousemove + mouseup handlers dispatch by `kind`.
  type DragState =
    | {
        kind: 'pan'
        startX: number
        startY: number
        basePan: { x: number; y: number }
        moved: boolean
      }
    | {
        kind: 'moveObj'
        startX: number
        startY: number
        objUid: number
        moved: boolean
      }
    | {
        kind: 'moveSprite'
        startX: number
        startY: number
        sprUid: number
        moved: boolean
      }
    | {
        kind: 'moveExit'
        startX: number
        startY: number
        exitUid: number
        moved: boolean
      }
    | {
        kind: 'resizeObj'
        startX: number
        startY: number
        objUid: number
        handle: ResizeHandle
        moved: boolean
      }
    | {
        // Drag an incoming marker → move where a sibling room's exit lands the
        // player in THIS level. Identity is the source (level, screen) pair;
        // base is the current landing cell. Commit edits the source exit.
        kind: 'moveIncoming'
        startX: number
        startY: number
        sourceLevelRecordId: number
        sourceScreenIndex: number
        baseX: number
        baseY: number
        moved: boolean
      }
    | {
        // Drag the world-map spawn marker → move where Yoshi enters the level
        // from the overworld. Base is the spawn cell at grab time; commit edits
        // the entrance-table document (NOT the level reducer — same shape as
        // moveIncoming). Preview rides a Canvas-local overlay; release commits.
        kind: 'moveSpawn'
        entranceIndex?: number
        startX: number
        startY: number
        baseX: number
        baseY: number
        moved: boolean
      }
    | {
        // Drag an autoscroll checkpoint node (Bank03 document, not the level
        // reducer). Base is the checkpoint's stored cell; preview rides
        // `checkpointDrag`; release commits one undo step.
        kind: 'moveCheckpoint'
        track: number
        ref: CheckpointRef
        startX: number
        startY: number
        baseX: number
        baseY: number
        moved: boolean
      }
    | {
        // Erase sweep: accumulate every object/sprite uid the cursor passes over
        // (objUids/sprUids mutated in place across mousemoves — authoritative for
        // the commit) and batch-delete on release. A plain click works too: the
        // press point is collected up front. `erasePreview` mirrors these sets so
        // the marked entities visibly vanish before the commit.
        kind: 'erase'
        startX: number
        startY: number
        objUids: Set<number>
        sprUids: Set<number>
        moved: boolean
      }
    | {
        // Paint sweep: accumulate a height per cell-corner column the cursor passes
        // (set) or, with Alt, columns to clear (erased). `paintDrag` mirrors them so
        // the overlay updates live; on release one `onPaintStroke` re-fits the curve.
        kind: 'paint'
        startX: number
        startY: number
        set: Map<number, number>
        erased: Set<number>
        erasing: boolean
        lastCol: number | null
        moved: boolean
      }
    | {
        // Shift-drag marquee (box-select). Below the threshold it's a shift-click
        // (toggle / add-next-in-stack); past it, every object/sprite intersecting
        // the box is unioned into the selection on release.
        kind: 'marquee'
        startX: number
        startY: number
        moved: boolean
      }
    | {
        // Multi-select drag-to-move: a press on any selected entity translates the
        // WHOLE group by one shared, group-clamped delta. Commit on release is a
        // single `moveEntities` (one undo step + one re-decode). Below the
        // threshold it falls through to a quiet click (collapse to single-select).
        kind: 'moveGroup'
        startX: number
        startY: number
        objUids: Set<number>
        sprUids: Set<number>
        moved: boolean
      }
  const dragRef = useRef<DragState | null>(null)
  const [isPanning, setIsPanning] = useState(false)
  // Live preview of an in-progress object-move drag. Stored in state (not
  // a ref) so the draw effect re-runs as the cell delta changes. `null`
  // outside of a moveObj drag.
  const [moveOverlay, setMoveOverlay] = useState<{
    kind: 'object' | 'sprite'
    uid: number
    dx: number
    dy: number
  } | null>(null)
  // Live preview of an in-progress object-resize drag — the pending signed
  // extents. `null` outside a resizeObj drag.
  const [resizeOverlay, setResizeOverlay] = useState<{
    uid: number
    w: number
    h: number
  } | null>(null)
  // Erase-tool live preview: object/sprite uids the current sweep has marked for
  // deletion. Drives the draw effect to hide them before commit. `null` outside
  // an erase drag.
  const [erasePreview, setErasePreview] = useState<{
    objUids: Set<number>
    sprUids: Set<number>
  } | null>(null)
  // Paint-tool live stroke: columns set/erased so far this drag (mirrors the
  // drag ref). Drives the overlay to show the in-progress curve. `null` when not
  // painting; the committed curve is `paintHeights` (a prop).
  const [paintDrag, setPaintDrag] = useState<{
    set: Map<number, number>
    erased: Set<number>
    erasing: boolean
  } | null>(null)
  // Live shift-drag marquee box in WORLD pixels (normalized). Drives the draw
  // effect to show the selection rectangle; `null` outside a marquee drag. The
  // committed selection is computed in onUp from the drag's start/end client
  // points (not this state), so there's no read-after-set race.
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null
  )
  // Mirrors for the mouseup commit handler (attached via addEventListener with refs).
  const marqueeRef = useRef(marquee)
  marqueeRef.current = marquee
  const regionPickRef = useRef(regionPickMode)
  regionPickRef.current = regionPickMode
  const onRegionPickedRef = useRef(onRegionPicked)
  onRegionPickedRef.current = onRegionPicked
  // Live multi-select move overlay: the group's uid sets + the current shared
  // cell delta. Drives the draw effect to shadow every member at its pending
  // position; `null` outside a moveGroup drag. The commit re-derives the delta in
  // onUp from the same inputs, so preview == commit.
  const [groupMove, setGroupMove] = useState<{
    objUids: Set<number>
    sprUids: Set<number>
    dx: number
    dy: number
  } | null>(null)
  // Live spawn-marker drag preview: the pending spawn cell. Drives the draw
  // effect to move the marker; `null` outside a moveSpawn drag. Commit on release
  // reads this back (preview == commit), then calls onSpawnCommit.
  const [spawnDragOverlay, setSpawnDragOverlay] = useState<WorldMapSpawn | null>(null)
  // Live autoscroll-checkpoint drag preview (moveCheckpoint); null otherwise.
  const [checkpointDrag, setCheckpointDrag] = useState<AutoscrollOverlay['drag']>(null)
  const checkpointDragRef = useRef(checkpointDrag)
  checkpointDragRef.current = checkpointDrag
  const autoscrollRef = useRef(autoscroll)
  autoscrollRef.current = autoscroll
  // Context menu for an autoscroll node / empty space beside a shown path.
  const [autoscrollMenu, setAutoscrollMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null)
  // Object-drag cell-highlight: per-cell provenance (footprint/neighbour/buried)
  // for the dragged object(s) at their pending position — single move/resize OR a
  // multi-select group move (one decode for the whole group). Null otherwise.
  const dragInfluence = useObjectInfluence(level, moveOverlay, resizeOverlay, groupMove)
  // Place-tool footprint preview: the armed OBJECT's footprint decoded ONCE per
  // item/size, then translated to the cursor cell locally (no IPC on move) — the
  // same green tint a dragged object shows, previewing where a click will land.
  // Objects only (sprites have no decode footprint). Mutually exclusive with a
  // drag, so the two feed one `influence` value the scene draws.
  const placeItem = useMemo(
    () =>
      placement && placement.kind === 'object'
        ? { num: placement.num, exnum: placement.exnum, w: placement.w, h: placement.h }
        : null,
    [placement]
  )
  const placeFootprint = usePlacementFootprint(level, placeItem, previewCell)
  const influence = dragInfluence ?? placeFootprint
  // Per-object drawn-tile footprints (uid → cell set) for hit-testing: an object's
  // clickable region is its drawn tiles, not its bounding box. Fetched + cached
  // per object-state change (useObjectCells); null until the first fetch resolves,
  // where hit-testing falls back to bounding boxes.
  const objectFootprints = useObjectCells(level)
  // Extended objects encode no W/H, so their nominal box is a meaningless 1×1.
  // Derive an anchor-relative outline box from each ext object's drawn-tile
  // footprint so its outline (and gfx-missing badge) match the tiles it stamps;
  // applied to the live anchor in drawObjects, so it tracks move-drags. Memoised
  // on the committed level + footprints (both stable during a drag).
  const objOutlineBoxes = useMemo(
    () => objectOutlineBoxes(level?.objects ?? [], objectFootprints),
    [level, objectFootprints]
  )
  // Per-sprite neighbour-dependency status (rail/slime/pair/pipe etc.) for the
  // always-on error badge + selected-sprite overlay. Rides the Sprite-Editing
  // layer; recomputed per edit-commit (see the hook).
  const neighborStatus = useNeighborDependencies(level, layers.spriteOutlines !== 'off')
  // Probe-derived behavior geometry (chain lengths, march tracks, rail traces)
  // for the selected-sprite overlay — measured against the live level data, so
  // it tracks both sprite drags and terrain edits.
  const behaviorProbes = useBehaviorProbes(level, layers.spriteOutlines !== 'off')
  // Render-validity for the loaded level (gfx-missing markers on placed
  // entities). Header-keyed + main-side cached, so it refetches only on a
  // level/header change — not per edit commit.
  const renderValidity = useEntityRenderValidity(level, renderRefresh)
  // Cached enemy thumbnails for the generator badges (purple square + spawned-enemy
  // icon). Header-keyed + main-side cached (same thumbnail LRU as the picker).
  const generatorThumbs = useGeneratorThumbnails(level)
  // Right-click context menu — anchored at viewport coords, acting on the hit
  // object/sprite/exit. `null` when closed.
  const [ctxMenu, setCtxMenu] = useState<{
    x: number
    y: number
    kind: 'object' | 'sprite' | 'exit'
    uid: number
  } | null>(null)
  // Stream-index slider popover (context-menu "Change paint order…"). Seeded
  // with the entity's current position; throttles its reorder dispatches so a
  // continuous slide re-renders the level once per window, not per tick.
  const [reorderPopover, setReorderPopover] = useState<{
    x: number
    y: number
    kind: 'object' | 'sprite'
    uid: number
    index: number
    max: number
  } | null>(null)
  // The cart's standard-object property table → each object's `sizeMode`, which
  // gates which resize handles exist. Cached singleton; null until first fetch
  // (→ permissive 'wh' so handles aren't wrongly hidden before it loads).
  const propTable = useObjectPropertyTable()
  // Live preview of an exit screen-drag: the target screen + whether the drop
  // is legal (free screen, or the exit's own). `null` outside a moveExit drag.
  const [exitDrag, setExitDrag] = useState<{
    uid: number
    screen: number
    valid: boolean
  } | null>(null)
  // Live preview of an in-progress incoming-marker drag: the dragged marker's
  // target landing cell. `key` = `${sourceLevelRecordId}:${sourceScreenIndex}` (matches
  // the marker identity). `null` outside a moveIncoming drag.
  const [incomingOverlay, setIncomingOverlay] = useState<{
    key: string
    x: number
    y: number
  } | null>(null)
  // Live refs so the global mouseup handler can read current values.
  const levelRef = useRef(level)
  levelRef.current = level
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const viewRef = useRef(view)
  viewRef.current = view
  const sizeRef = useRef(size)
  sizeRef.current = size
  const incomingRef = useRef(incoming)
  incomingRef.current = incoming

  // Minimap click/drag → centre the main camera on the picked level world-pixel,
  // preserving the current zoom. (focusViewFor works in cells and resets zoom to
  // a default; the minimap wants raw pixels and the user's current zoom kept.)
  const navigateToWorldPixel = useCallback((worldX: number, worldY: number): void => {
    setView((v) => {
      const next = {
        zoom: v.zoom,
        panX: sizeRef.current.w / 2 - worldX * v.zoom,
        panY: sizeRef.current.h / 2 - worldY * v.zoom
      }
      // In Camera Preview the pan is locked to the level, so a minimap jump near an
      // edge clamps the camera the same way a drag does (box + level stay in sync)
      // rather than parking the level under a stuck box.
      if (!cameraOnRef.current) return next
      const locked = clampPanToCamera(next, sizeRef.current, LEVEL_PX_W, LEVEL_PX_H)
      return { ...next, panX: locked.panX, panY: locked.panY }
    })
  }, [])
  const spriteBoundsRef = useRef(spriteBounds)
  spriteBoundsRef.current = spriteBounds
  const objectFootprintsRef = useRef(objectFootprints)
  objectFootprintsRef.current = objectFootprints
  const moveOverlayRef = useRef(moveOverlay)
  moveOverlayRef.current = moveOverlay
  const resizeOverlayRef = useRef(resizeOverlay)
  resizeOverlayRef.current = resizeOverlay
  const exitDragRef = useRef(exitDrag)
  exitDragRef.current = exitDrag
  const incomingOverlayRef = useRef(incomingOverlay)
  incomingOverlayRef.current = incomingOverlay
  const onMoveIncomingRef = useRef(onMoveIncoming)
  onMoveIncomingRef.current = onMoveIncoming
  const spawnDragOverlayRef = useRef(spawnDragOverlay)
  spawnDragOverlayRef.current = spawnDragOverlay
  const spawnOverrideRef = useRef(spawnOverride)
  spawnOverrideRef.current = spawnOverride
  const onSpawnCommitRef = useRef(onSpawnCommit)
  onSpawnCommitRef.current = onSpawnCommit
  const onPaintStrokeRef = useRef(onPaintStroke)
  onPaintStrokeRef.current = onPaintStroke
  const placingRef = useRef(placing)
  placingRef.current = placing
  const onPlaceAtRef = useRef(onPlaceAt)
  onPlaceAtRef.current = onPlaceAt
  const spawnToolRef = useRef(spawnTool)
  spawnToolRef.current = spawnTool
  const testSpawnRef = useRef(testSpawn)
  testSpawnRef.current = testSpawn
  const onSetTestSpawnRef = useRef(onSetTestSpawn)
  onSetTestSpawnRef.current = onSetTestSpawn
  const onClearTestSpawnRef = useRef(onClearTestSpawn)
  onClearTestSpawnRef.current = onClearTestSpawn

  // Set / clear the per-session Test Level spawn override at a client point.
  // A click landing on the existing egg marker removes it; anywhere else (re)places
  // it at that cell. Ref-backed so both the Set Spawn tool's left-click (in the
  // mouseup handler) and the middle-click shortcut (in onMouseDown) share one
  // implementation without stale-closure or dep churn.
  const toggleTestSpawnAt = useCallback((clientX: number, clientY: number): void => {
    const wrap = wrapRef.current
    if (!wrap) return
    const rect = wrap.getBoundingClientRect()
    const v = viewRef.current
    const { x: wx, y: wy } = clientToWorld(v, clientX - rect.left, clientY - rect.top)
    const mark = testSpawnRef.current
    if (mark) {
      const mx = (mark.x + 0.5) * CELL_PX
      const my = (mark.y + SPAWN_MARKER_DY + 0.5) * CELL_PX
      if (Math.abs(wx - mx) <= SPAWN_HIT_HALF_PX && Math.abs(wy - my) <= SPAWN_HIT_HALF_PX) {
        onClearTestSpawnRef.current()
        return
      }
    }
    // The clicked cell is where the egg draws: Yoshi's FEET. Store the head
    // cell above it (SPAWN_MARKER_DY), which is what the cart's warp loader takes.
    onSetTestSpawnRef.current(
      Math.max(0, Math.min(255, Math.floor(wx / CELL_PX))),
      Math.max(0, Math.min(127, Math.floor(wy / CELL_PX) - SPAWN_MARKER_DY))
    )
  }, [])
  const toggleTestSpawnRef = useRef(toggleTestSpawnAt)
  toggleTestSpawnRef.current = toggleTestSpawnAt

  // When the user double-clicks a warp exit, stash the destination cell so
  // the load effect can pan the new level to center on the entry point
  // instead of using the default fit-to-objects view. The ref is the
  // hand-off channel between the click handler and the async level loader.
  const pendingFocusRef = useRef<{
    levelRecordId: number
    x: number
    y: number
    /** Optional zoom override (object-finder jumps zoom in); default 1. */
    zoom?: number
  } | null>(null)

  // Back/forward restore: a full camera snapshot to apply once `levelRecordId` loads.
  // Highest priority in the load effect (overrides spawn/fit). Hand-off channel
  // between the cameraRequest effect and the async loader, like pendingFocusRef.
  const pendingCameraRef = useRef<{ levelRecordId: number; view: View } | null>(null)

  // Mirror the live camera up to App (for navigate-away snapshots) without
  // re-rendering it — App holds the ref. The zoom additionally goes to the
  // zoom store, whose only subscriber is the toolbar ZoomMenu (its live
  // percent display) — still no App re-render per wheel tick.
  useEffect(() => {
    cameraRef.current = view
    publishZoom(view.zoom)
  }, [view, cameraRef])

  // Cycle state: when a click lands on a stack of multiple selectables, each
  // subsequent click at the same spot advances through the stack. The `key`
  // is a stable hash of the hits list; a click at a different overlap resets
  // the cycle to position 0.
  const cycleRef = useRef<{ key: string; index: number } | null>(null)

  // Click history for double-click detection. We don't use the browser's
  // native `dblclick` event because it fires AFTER both mouseups — by then
  // our single-click cycle has already advanced. Instead we time-check in
  // the mouseup handler and short-circuit the cycle if it's a double.
  const lastClickRef = useRef<{ x: number; y: number; time: number } | null>(null)

  // Reset view + load level (parse .bin for outlines) whenever the
  // selected level changes. BizHawk is NOT auto-told to load the same
  // level — user requests that explicitly via the BizHawk menu's
  // "Load Level" button. This keeps EmuHawk paused/quiet by default.
  useEffect(() => {
    setHovered(null)
    setHoveredSprite(null)
    setHoveredExit(false)
    setHoveredSpawn(false)
    setHoveredIncoming(false)
    setCursorCell(null)
    onSelect([])
    cycleRef.current = null
    setMoveOverlay(null)
    setGroupMove(null)
    if (selectedLevelRecordId === null) {
      dispatchLevel({ type: 'load', data: null })
      setLoadError(null)
      setView(INITIAL_VIEW)
      return
    }
    let cancelled = false
    setLoadError(null)
    window.shinyEgg.editor
      .loadResource({ kind: 'level', recordId: selectedLevelRecordId })
      .then((data) => {
        if (cancelled) return
        dispatchLevel({ type: 'load', data })
        // View-anchor priority on level load:
        //   0. Back/forward restore — the stored camera for this exact view,
        //      beats everything (the user is replaying their trail).
        //   1. Exit-jump / finder destination (set by the dbl-click / finder) —
        //      most specific intent otherwise.
        //   2. World-map spawn flag — "you start here" for direct dropdown picks.
        //   3. Bounding-box fit — fallback for sub-rooms with no spawn.
        const restore = pendingCameraRef.current
        const focus = pendingFocusRef.current
        const playable = !data.empty && !data.special
        if (restore && restore.levelRecordId === data.recordId) {
          setView(restore.view)
        } else if (focus && focus.levelRecordId === data.recordId && playable) {
          setView(focusViewFor(focus.x, focus.y, sizeRef.current, focus.zoom))
        } else if (playable && spawnOverrideRef.current.length > 0) {
          const spawn = spawnOverrideRef.current[0]
          setView(focusViewFor(spawn.x, spawn.y, sizeRef.current))
        } else {
          setView(fitViewForLevel(data))
        }
        pendingFocusRef.current = null
        pendingCameraRef.current = null
      })
      .catch((err: Error) => {
        if (!cancelled) {
          dispatchLevel({ type: 'load', data: null })
          setLoadError(err.message)
        }
      })
    return () => {
      cancelled = true
    }
  }, [selectedLevelRecordId, onSelect])

  // Debug object-finder focus: jump the camera to a requested cell. If that
  // level is already loaded, focus now; otherwise hand off via pendingFocusRef
  // (App changed selectedLevelRecordId in the same tick, so the load effect applies
  // it). Mirrors the warp-jump path in jumpToLevelAt.
  useEffect(() => {
    if (!focusRequest) return
    if (levelRef.current && levelRef.current.recordId === focusRequest.levelRecordId) {
      setView(focusViewFor(focusRequest.x, focusRequest.y, sizeRef.current, focusRequest.zoom))
    } else {
      pendingFocusRef.current = {
        levelRecordId: focusRequest.levelRecordId,
        x: focusRequest.x,
        y: focusRequest.y,
        zoom: focusRequest.zoom
      }
    }
  }, [focusRequest])

  // Back/forward camera restore: apply the stored view now if that level is
  // already loaded, else hand it to the load effect (App changed selectedLevelRecordId
  // in the same tick). Mirrors the focusRequest path.
  useEffect(() => {
    if (!cameraRequest) return
    if (levelRef.current && levelRef.current.recordId === cameraRequest.levelRecordId) {
      setView(cameraRequest.view)
    } else {
      pendingCameraRef.current = { levelRecordId: cameraRequest.levelRecordId, view: cameraRequest.view }
    }
  }, [cameraRequest])

  // Toolbar zoom-preset pick: jump to the absolute zoom about the viewport
  // centre, so what the user is looking at stays put. Ignored while Camera
  // Preview pins the zoom (same rule as wheel-zoom — the pin effect would
  // immediately snap it back anyway).
  useEffect(() => {
    if (!zoomRequest) return
    if (cameraOnRef.current) return
    setView((v) => zoomTo(v, sizeRef.current.w / 2, sizeRef.current.h / 2, zoomRequest.zoom))
  }, [zoomRequest])

  // Track wrapper size so the canvas backing store stays crisp at any DPR.
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = (): void => {
      const r = el.getBoundingClientRect()
      const next = { w: Math.round(r.width), h: Math.round(r.height) }
      viewportRef.current = next // mirror for App-level paste (see useLevelKeyboardShortcuts)
      setSize(next)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [viewportRef])

  // Render loop: redraws on view/level/size change.
  useEffect(() => {
    const cam = playingPreview ? playbackFrame : null
    const zoom = Math.max(1, Math.min(cameraSettings.zoom, Math.floor(size.w / CAMERA_W), Math.floor(size.h / CAMERA_H)))
    const displayView = cam ? {
      zoom,
      panX: size.w / 2 - (cam.x + CAMERA_W / 2) * zoom,
      panY: size.h / 2 - (cam.y + CAMERA_H / 2) * zoom
    } : view
    drawScene(canvasRef.current, {
      size, view: displayView, level, layers, gridColor, bg1Canvas, spriteCanvas, collisionCanvas, bgLayers,
      spriteBounds, neighborStatus, behaviorProbes, generatorThumbs, renderValidity, influence, objOutlineBoxes, objectFootprints, hovered, hoveredSprite, hoveredSpawn, selObjUids, selSprUids, primary, propTable,
      incoming, testSpawn: cam ? null : testSpawn, spawnOverride: spawnOverride.map((s) =>
        spawnDragOverlay && spawnDragOverlay.entranceIndex === s.entranceIndex ? spawnDragOverlay : s),
      paintTool: !cam && paintTool, paintHeights, moveOverlay, resizeOverlay, groupMove, erasePreview,
      exitDrag, incomingOverlay, marquee, paintDrag,
      placementPreview: !cam && placement && previewCell ? { item: placement, x: previewCell.x, y: previewCell.y } : null,
      cameraPreview: cam ? { ...cameraSettings, zoom, mask: true } : cameraOn ? cameraSettings : null,
      cameraPosition: cam,
      renderOnly: renderOnly || playingPreview,
      autoscroll: autoscroll ? { ...autoscroll.overlay, drag: checkpointDrag } : null
    })
  }, [
    view,
    level,
    bg1Canvas,
    spriteCanvas,
    spriteBounds,
    bgLayers,
    collisionCanvas,
    renderVersion,
    hovered,
    hoveredSprite,
    hoveredSpawn,
    primary,
    selObjUids,
    selSprUids,
    moveOverlay,
    resizeOverlay,
    influence,
    objOutlineBoxes,
    objectFootprints,
    neighborStatus,
    behaviorProbes,
    generatorThumbs,
    renderValidity,
    exitDrag,
    incomingOverlay,
    propTable,
    size,
    layers,
    gridColor,
    incoming,
    testSpawn,
    spawnOverride,
    spawnDragOverlay,
    autoscroll,
    checkpointDrag,
    erasePreview,
    marquee,
    groupMove,
    paintTool,
    paintHeights,
    paintDrag,
    placement,
    previewCell,
    cameraOn,
    cameraSettings,
    playingPreview,
    playbackFrame,
    renderOnly,
    roomMetadata
  ])

  /**
   * Common "follow this connection" path. If the destination is the same
   * level we're already viewing (self-loop / "incoming from this room
   * itself" edge case), apply the camera move directly because the load
   * effect won't re-fire. Otherwise hand off via pendingFocusRef so the
   * load effect applies focus once the level finishes loading.
   */
  const jumpToLevelAt = useCallback(
    (destLevelRecordId: number, x: number, y: number): void => {
      if (levelRef.current && levelRef.current.recordId === destLevelRecordId) {
        setView(focusViewFor(x, y, sizeRef.current))
      } else {
        pendingFocusRef.current = { levelRecordId: destLevelRecordId, x, y }
        onJumpToLevel(destLevelRecordId)
      }
    },
    [onJumpToLevel]
  )

  // NOTE: this pointer-interaction machinery (DragState, onMouseDown, the
  // window-level mousemove/mouseup effect, the live-preview overlays) stays in
  // the component on purpose — a `useCanvasDrag` hook would be line-relocation,
  // not decoupling. The ~18 mirror refs (levelRef/viewRef/sizeRef/…) are SHARED
  // with the hover handler + toggleTestSpawnAt, and onMouseDown bundles press
  // classification + the click-cycle selection + double-click detection (not
  // just "drag start"), so a hook would need ~18 params + 5 shared refs and
  // return ~7 values with the coupling intact. Any change here needs a real
  // in-app smoke test of drag / resize / selection-cycle / double-click —
  // typecheck won't catch logic regressions in this test-free code.
  // Mouse events. Left-press classification:
  //   1. Cursor on the currently-selected object's outline → `moveObj`
  //      drag (translates the object).
  //   2. Otherwise → `pan` drag (camera). Past the click threshold it
  //      pans the view; below the threshold mouseup treats it as a
  //      click-to-select.
  const onMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      // Middle-click: set / clear the Test Level spawn override anywhere,
      // regardless of the active tool. preventDefault stops the OS autoscroll
      // cursor. Left button continues into the select / drag / pan logic.
      if (e.button === 1) {
        e.preventDefault()
        toggleTestSpawnRef.current(e.clientX, e.clientY)
        return
      }
      if (e.button !== 0) return
      // Erase tool: a left press starts a delete-sweep. Collect whatever sits
      // under the press point now (so a plain click with no drag still erases),
      // then accumulate more as the cursor moves; commit on release. Returns
      // early — erase never falls through to selection-move / pan.
      if (eraseTool) {
        const objUids = new Set<number>()
        const sprUids = new Set<number>()
        const wrap = wrapRef.current
        if (wrap) {
          const rect = wrap.getBoundingClientRect()
          const hit = collectEraseHits(
            level,
            view,
            layers,
            incomingRef.current,
            spriteBoundsRef.current,
            objectFootprintsRef.current,
            rect,
            e.clientX,
            e.clientY
          )
          hit.objUids.forEach((u) => objUids.add(u))
          hit.sprUids.forEach((u) => sprUids.add(u))
        }
        dragRef.current = {
          kind: 'erase',
          startX: e.clientX,
          startY: e.clientY,
          objUids,
          sprUids,
          moved: false
        }
        setErasePreview({ objUids: new Set(objUids), sprUids: new Set(sprUids) })
        setIsPanning(true)
        return
      }
      // Paint tool: a left press starts a surface-height sweep at cell corners.
      // Shift = erase columns. Set the column under the press now; accumulate more
      // on move; commit (one re-fit) on release. Returns early (so Shift here never
      // falls through to the marquee box-select below).
      if (paintTool) {
        const erasing = e.shiftKey
        const set = new Map<number, number>()
        const erased = new Set<number>()
        let lastCol: number | null = null
        const wrap = wrapRef.current
        if (wrap) {
          const rect = wrap.getBoundingClientRect()
          const col = Math.max(0, Math.min(255, Math.round((e.clientX - rect.left - view.panX) / view.zoom / CELL_PX)))
          const row = Math.max(0, Math.min(127, Math.round((e.clientY - rect.top - view.panY) / view.zoom / CELL_PX)))
          if (erasing) erased.add(col)
          else set.set(col, row)
          lastCol = col
        }
        dragRef.current = { kind: 'paint', startX: e.clientX, startY: e.clientY, set, erased, erasing, lastCol, moved: false }
        setPaintDrag({ set: new Map(set), erased: new Set(erased), erasing })
        setIsPanning(true)
        return
      }
      // Shift (in Select mode): start a marquee box-select. Below the click
      // threshold it resolves to a shift-click (toggle / add-next-in-stack) in
      // the mouseup handler; past it, the box's contents union into the selection.
      // Returns early so shift never moves a selection or pans.
      if (e.shiftKey && !placing && !spawnTool) {
        dragRef.current = { kind: 'marquee', startX: e.clientX, startY: e.clientY, moved: false }
        setIsPanning(true)
        return
      }
      // Multi-select drag-to-move: a (non-shift) press that lands on ANY selected
      // object/sprite drags the whole group. A press elsewhere falls through to
      // pan; a quiet (no-drag) press collapses to single-select in mouseup.
      if (!placing && !spawnTool && selection.length > 1 && level) {
        const wrap = wrapRef.current
        if (wrap) {
          const rect = wrap.getBoundingClientRect()
          const onSelected = hitTestAll(
            level, view, layers, incomingRef.current, rect, e.clientX, e.clientY, spriteBoundsRef.current, objectFootprintsRef.current
          ).some(
            (h) =>
              (h.kind === 'object' && selObjUids.has(h.uid)) ||
              (h.kind === 'sprite' && selSprUids.has(h.uid))
          )
          if (onSelected) {
            dragRef.current = {
              kind: 'moveGroup',
              startX: e.clientX,
              startY: e.clientY,
              objUids: selObjUids,
              sprUids: selSprUids,
              moved: false
            }
            // Arm the group overlay at a ZERO delta on press so the object members'
            // footprint tint shows on click+hold (after useObjectInfluence's short
            // reveal delay — see moveObj above).
            setGroupMove({ objUids: selObjUids, sprUids: selSprUids, dx: 0, dy: 0 })
            setIsPanning(true)
            return
          }
        }
      }
      // Grab an autoscroll checkpoint node (shown paths only). Checked before the
      // selection drags: nodes sit on top of everything they overlap.
      if (!placing && !spawnTool && autoscroll && layers.spriteOutlines !== 'off' && wrapRef.current) {
        const rect = wrapRef.current.getBoundingClientRect()
        const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
        const hit = hitTestCheckpoint({ ...autoscroll.overlay, drag: null }, wx, wy, view.zoom)
        const c = hit ? autoscroll.overlay.model.sequences[hit.sequence]?.checkpoints[hit.checkpoint] : undefined
        if (hit && c) {
          dragRef.current = {
            kind: 'moveCheckpoint',
            track: hit.track,
            ref: { sequence: hit.sequence, checkpoint: hit.checkpoint },
            startX: e.clientX,
            startY: e.clientY,
            baseX: c.x,
            baseY: c.y,
            moved: false
          }
          setIsPanning(true)
          return
        }
      }
      // Drag-move when the press lands on the (single) selected object's box or
      // the selected sprite's marker. Exit / spawn selections fall through to pan.
      // The Set Spawn tool (like Place) suppresses the drag branches so every
      // quiet click targets the spawn override instead of moving a selection.
      const sel = primary
      if (!placing && !spawnTool && sel && sel.kind === 'object' && level) {
        const o = level.objects.find((obj) => obj.uid === sel.uid)
        const wrap = wrapRef.current
        if (o && wrap) {
          const rect = wrap.getBoundingClientRect()
          const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
          // Resize grabs take precedence over the move-box — they sit on the
          // box edges/corner. Gated by the object's sizeMode (extended objects
          // have no W/H → no grab → falls through to move). 'detailed' grabs the
          // drawn handle squares; 'render' draws none, so it grabs a thin band
          // along the free edges instead (the hover cursor is the only hint).
          const handle = hitObjectResize(
            o, objectSizeMode(o.num, o.exnum, propTable), wx, wy, view.zoom, layers.bg1Outlines
          )
          if (handle) {
            dragRef.current = {
              kind: 'resizeObj',
              startX: e.clientX,
              startY: e.clientY,
              objUid: o.uid!,
              handle,
              moved: false
            }
            // Arm the resize overlay at the CURRENT extents on press so the
            // footprint tint shows on click+hold (after useObjectInfluence's short
            // reveal delay — see moveObj above).
            setResizeOverlay({ uid: o.uid!, w: o.w, h: o.h })
            setIsPanning(true)
            return
          }
          // Move-grab uses the SAME drawn-tiles hit region as select/hover (falling
          // back to the bounding box for command / no-gfx objects), so you grab the
          // object to move it exactly where you can click to select it.
          if (objectHitAtPoint(o, objectFootprintsRef.current, wx, wy)) {
            dragRef.current = {
              kind: 'moveObj',
              startX: e.clientX,
              startY: e.clientY,
              objUid: o.uid!,
              moved: false
            }
            // Arm the move overlay at a ZERO delta on press so the footprint tint
            // (useObjectInfluence) shows on click+hold, not only once dragged. The
            // hook holds the tint back briefly so a quick click-to-cycle through
            // stacked objects never flashes it.
            setMoveOverlay({ kind: 'object', uid: o.uid!, dx: 0, dy: 0 })
            setIsPanning(true)
            return
          }
        }
      }
      if (!placing && !spawnTool && sel && sel.kind === 'sprite' && level) {
        const s = level.sprites.find((spr) => spr.uid === sel.uid)
        const wrap = wrapRef.current
        if (s && wrap) {
          const rect = wrap.getBoundingClientRect()
          const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
          // Grab anywhere on the sprite's hit region (cel box for cel-backed
          // sprites, marker square otherwise) — matches hitTestSprite.
          if (spriteHit(s, wx, wy, spriteBounds)) {
            dragRef.current = {
              kind: 'moveSprite',
              startX: e.clientX,
              startY: e.clientY,
              sprUid: s.uid!,
              moved: false
            }
            setIsPanning(true)
            return
          }
        }
      }
      if (!placing && sel && sel.kind === 'exit' && level) {
        const exit = level.exits.find((ex) => ex.uid === sel.uid)
        const wrap = wrapRef.current
        if (exit && wrap) {
          const rect = wrap.getBoundingClientRect()
          const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
          const cx = exitMarkerX(exit.screenIndex)
          const cy = exitMarkerY(exit.screenIndex)
          if (Math.abs(wx - cx) <= EXIT_MARKER_HALF_PX && Math.abs(wy - cy) <= EXIT_MARKER_HALF_PX) {
            dragRef.current = {
              kind: 'moveExit',
              startX: e.clientX,
              startY: e.clientY,
              exitUid: exit.uid!,
              moved: false
            }
            setIsPanning(true)
            return
          }
        }
      }
      if (!placing && sel && sel.kind === 'incoming' && sel.incoming.kind !== 'rotating-door') {
        // Drag the selected incoming marker — match it in the live array by its
        // (source level, source screen) identity so we grab it where it's drawn.
        const key = incomingIdentity(sel.incoming)
        const inc = incomingRef.current.find(
          (i) => incomingIdentity(i) === key
        )
        const wrap = wrapRef.current
        if (inc && wrap) {
          const rect = wrap.getBoundingClientRect()
          const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
          const mx = (inc.destX + 0.5) * CELL_PX
          const my = (inc.destY + 0.5) * CELL_PX
          if (Math.abs(wx - mx) <= INCOMING_HIT_HALF_PX && Math.abs(wy - my) <= INCOMING_HIT_HALF_PX) {
            dragRef.current = {
              kind: 'moveIncoming',
              startX: e.clientX,
              startY: e.clientY,
              sourceLevelRecordId: inc.sourceLevelRecordId,
              sourceScreenIndex: inc.sourceScreenIndex,
              baseX: inc.destX,
              baseY: inc.destY,
              moved: false
            }
            setIsPanning(true)
            return
          }
        }
      }
      // Drag the world-map spawn marker (when selected). Grab at its EFFECTIVE
      // position (the entrance-table draft overrides the base), so a moved-then-
      // regrabbed marker still hits. Commit goes to the entrance-table document on
      // release (moveIncoming shape). Suppressed under Place / Set-Spawn tools.
      if (!placing && !spawnTool && sel && sel.kind === 'spawn' && level) {
        const eff = spawnOverride.find((s) => s.entranceIndex === sel.spawn.entranceIndex)
        const wrap = wrapRef.current
        if (eff && wrap) {
          const rect = wrap.getBoundingClientRect()
          if (hitTestSpawn(level, view, layers, rect, e.clientX, e.clientY, eff)) {
            dragRef.current = {
              kind: 'moveSpawn',
              entranceIndex: eff.entranceIndex,
              startX: e.clientX,
              startY: e.clientY,
              baseX: eff.x,
              baseY: eff.y,
              moved: false
            }
            setIsPanning(true)
            return
          }
        }
      }
      dragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        basePan: { x: view.panX, y: view.panY },
        moved: false
      }
      setIsPanning(true)
    },
    [view.panX, view.panY, view.zoom, primary, selection, selObjUids, selSprUids, level, placing, spawnTool, eraseTool, paintTool, layers, propTable, spawnOverride, autoscroll]
  )

  useEffect(() => {
    if (!isPanning) return
    const wrap = wrapRef.current
    // Pan updates are coalesced to one per animation frame. A high-Hz mouse
    // fires mousemove far more often than the display refreshes, and each pan
    // setView re-runs the full canvas redraw; rAF collapses a burst of moves to
    // the latest position — at most one redraw per frame. Other drag kinds
    // already self-throttle (cell-snapped overlay state behind equality guards),
    // so only pan needs this. These locals are scoped to this effect run, i.e.
    // one drag session (isPanning gates the effect). The stash is the latest
    // CURSOR point, not a pan: the target is derived from the drag's basePan at
    // apply time, so a wheel zoom that rebases basePan in between is honoured.
    let panFrame = 0
    let panCursor: { x: number; y: number } | null = null
    const applyPan = (): void => {
      panFrame = 0
      const d = dragRef.current
      if (!panCursor || !d || d.kind !== 'pan') return
      let x = d.basePan.x + panCursor.x - d.startX
      let y = d.basePan.y + panCursor.y - d.startY
      // Camera Preview locks the pan to the level: the drawn box is already
      // clamped, so hold the pan at the same limit rather than let the level keep
      // scrolling under a stuck box. Zoom is pinned in preview, so viewRef's zoom
      // is the live one.
      if (cameraOnRef.current) {
        const locked = clampPanToCamera(
          { panX: x, panY: y, zoom: viewRef.current.zoom },
          sizeRef.current,
          LEVEL_PX_W,
          LEVEL_PX_H
        )
        x = locked.panX
        y = locked.panY
      }
      // Write through (as autoScroll + the wheel handler do) so a wheel zoom
      // before the next render reads this pan, not the pre-pan one.
      viewRef.current = { ...viewRef.current, panX: x, panY: y }
      setView(viewRef.current)
    }
    // Edge auto-scroll for every drag except pan: while the cursor sits in the
    // canvas edge band (or past it), a rAF loop scrolls the view and replays the
    // last mousemove so the dragged preview / sweep follows the scrolled world.
    // Each tick shifts the drag's client-space start point by the same pan delta,
    // which keeps its world anchor fixed, so every kind's `clientX - startX`
    // delta (and onUp's re-derivation from it) stays world-correct.
    let lastMove: MouseEvent | null = null
    let scrollFrame = 0
    let scrollLastT = 0
    const autoScroll = (t: number): void => {
      scrollFrame = 0
      const d = dragRef.current
      if (!d || d.kind === 'pan' || !d.moved || !wrap || !lastMove) return
      const rect = wrap.getBoundingClientRect()
      const v = viewRef.current
      // First tick of a run has no previous timestamp: assume one 60 Hz frame.
      // Cap dt so a stalled frame can't lurch the view.
      const dt = scrollLastT ? Math.min(50, t - scrollLastT) : 16
      let { panX, panY } = edgeScrollPan(
        v,
        sizeRef.current,
        lastMove.clientX - rect.left,
        lastMove.clientY - rect.top,
        dt
      )
      if (cameraOnRef.current) {
        const locked = clampPanToCamera({ panX, panY, zoom: v.zoom }, sizeRef.current, LEVEL_PX_W, LEVEL_PX_H)
        panX = locked.panX
        panY = locked.panY
      }
      const sx = panX - v.panX
      const sy = panY - v.panY
      if (sx === 0 && sy === 0) {
        // Out of the band or at the level edge: stop until the next mousemove.
        scrollLastT = 0
        return
      }
      scrollLastT = t
      d.startX += sx
      d.startY += sy
      // Write through so the replayed onMove (and the next tick) see the new pan
      // before React re-renders.
      viewRef.current = { ...v, panX, panY }
      setView(viewRef.current)
      onMove(lastMove) // re-samples at the new pan and schedules the next tick
    }
    const onMove = (e: MouseEvent): void => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (!d.moved && (Math.abs(dx) > CLICK_THRESHOLD || Math.abs(dy) > CLICK_THRESHOLD)) {
        d.moved = true
      }
      if (!d.moved) return
      if (d.kind !== 'pan') {
        lastMove = e
        if (!scrollFrame) scrollFrame = requestAnimationFrame(autoScroll)
      }
      if (d.kind === 'pan') {
        // Stash the latest cursor; apply at most once per frame (see applyPan).
        panCursor = { x: e.clientX, y: e.clientY }
        if (!panFrame) panFrame = requestAnimationFrame(applyPan)
      } else if (d.kind === 'moveObj') {
        // Snap pixel delta to integer cells via current zoom, then clamp to the
        // level's bounds so the preview never crosses the boundary. The commit
        // reads this clamped overlay back, so release == dispatched.
        let { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const dragObj = levelRef.current?.objects.find((o) => o.uid === d.objUid)
        if (dragObj) {
          const c = clampObjectMove(dragObj, cellDx, cellDy, levelRef.current?.header)
          cellDx = c.dx
          cellDy = c.dy
        }
        setMoveOverlay((cur) =>
          cur && cur.kind === 'object' && cur.uid === d.objUid && cur.dx === cellDx && cur.dy === cellDy
            ? cur
            : { kind: 'object', uid: d.objUid, dx: cellDx, dy: cellDy }
        )
      } else if (d.kind === 'moveSprite') {
        // moveSprite — same snap + clamp against the sprite's point bounds.
        let { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const dragSpr = levelRef.current?.sprites.find((s) => s.uid === d.sprUid)
        if (dragSpr) {
          const c = clampSpriteMove(dragSpr, cellDx, cellDy)
          cellDx = c.dx
          cellDy = c.dy
        }
        setMoveOverlay((cur) =>
          cur && cur.kind === 'sprite' && cur.uid === d.sprUid && cur.dx === cellDx && cur.dy === cellDy
            ? cur
            : { kind: 'sprite', uid: d.sprUid, dx: cellDx, dy: cellDy }
        )
      } else if (d.kind === 'resizeObj') {
        // resizeObj — drag the free edge/corner to a grid line; the anchor stays
        // fixed so crossing it flips the extent's sign (negative size). Clamp to
        // bounds; the commit reads this overlay back so release == dispatched.
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const { x: wx, y: wy } = clientToWorld(viewRef.current, e.clientX - rect.left, e.clientY - rect.top)
        const o = levelRef.current?.objects.find((obj) => obj.uid === d.objUid)
        if (!o) return
        const ext = extentFromHandle(o, d.handle, wx, wy)
        const c = clampObjectResize(o, ext.w, ext.h, levelRef.current?.header)
        setResizeOverlay((cur) =>
          cur && cur.uid === d.objUid && cur.w === c.w && cur.h === c.h
            ? cur
            : { uid: d.objUid, w: c.w, h: c.h }
        )
      } else if (d.kind === 'moveExit') {
        // moveExit — snap to the screen under the cursor; valid unless another
        // exit already occupies it (one exit per screen).
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const { x: wx, y: wy } = clientToWorld(viewRef.current, e.clientX - rect.left, e.clientY - rect.top)
        const col = Math.max(0, Math.min(15, Math.floor(wx / (SCREEN_CELLS * CELL_PX))))
        const row = Math.max(0, Math.min(7, Math.floor(wy / (SCREEN_CELLS * CELL_PX))))
        const screen = makeScreenIndex(col, row)
        const occupied = (levelRef.current?.exits ?? []).some(
          (x) => x.uid !== d.exitUid && x.screenIndex === screen
        )
        setExitDrag((cur) =>
          cur && cur.uid === d.exitUid && cur.screen === screen && cur.valid === !occupied
            ? cur
            : { uid: d.exitUid, screen, valid: !occupied }
        )
      } else if (d.kind === 'moveIncoming') {
        // moveIncoming — snap the landing cell to the grid, clamped to the
        // level extent (x 0..255, y 0..127). Commit reads this overlay back.
        const { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const { x: nx, y: ny } = clampCell(d.baseX + cellDx, d.baseY + cellDy)
        const key = `${d.sourceLevelRecordId}:${d.sourceScreenIndex}`
        setIncomingOverlay((cur) =>
          cur && cur.key === key && cur.x === nx && cur.y === ny
            ? cur
            : { key, x: nx, y: ny }
        )
      } else if (d.kind === 'moveSpawn') {
        // moveSpawn — snap the spawn cell to the grid, clamped to the level extent
        // (x 0..255, y 0..127). Commit reads this overlay back on release.
        const { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const { x: nx, y: ny } = clampCell(d.baseX + cellDx, d.baseY + cellDy)
        setSpawnDragOverlay((cur) => (cur && cur.x === nx && cur.y === ny ? cur :
          { x: nx, y: ny, entranceIndex: d.entranceIndex }))
      } else if (d.kind === 'moveCheckpoint') {
        // Checkpoints are 16-px cells of the camera position; clamp to the
        // camera-safe range (hex entry in the window can go further).
        const { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const nx = Math.max(0, Math.min(AUTOSCROLL_MAX_X, d.baseX + cellDx))
        const ny = Math.max(0, Math.min(AUTOSCROLL_MAX_Y, d.baseY + cellDy))
        setCheckpointDrag((cur) => (cur && cur.x === nx && cur.y === ny ? cur : { ref: d.ref, x: nx, y: ny }))
      } else if (d.kind === 'erase') {
        // Sweep: add whatever the cursor is now over to the kill set. Mutate the
        // drag's sets in place (authoritative for the commit) and mirror them to
        // erasePreview when they grow, so the marked entities vanish from view.
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const hit = collectEraseHits(
          levelRef.current,
          viewRef.current,
          layers,
          incomingRef.current,
          spriteBoundsRef.current,
          objectFootprintsRef.current,
          rect,
          e.clientX,
          e.clientY
        )
        let added = false
        for (const u of hit.objUids) if (!d.objUids.has(u)) { d.objUids.add(u); added = true }
        for (const u of hit.sprUids) if (!d.sprUids.has(u)) { d.sprUids.add(u); added = true }
        if (added) setErasePreview({ objUids: new Set(d.objUids), sprUids: new Set(d.sprUids) })
      } else if (d.kind === 'paint') {
        // Sample the cell-corner column under the cursor; interpolate columns
        // between the last sample and now so a fast drag paints no gaps. Mutate
        // the drag's set/erased in place; mirror to paintDrag for the overlay.
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const v = viewRef.current
        const curCol = Math.max(0, Math.min(255, Math.round((e.clientX - rect.left - v.panX) / v.zoom / CELL_PX)))
        const curRow = Math.max(0, Math.min(127, Math.round((e.clientY - rect.top - v.panY) / v.zoom / CELL_PX)))
        const from = d.lastCol == null ? curCol : d.lastCol
        const fromRow = d.lastCol == null ? curRow : d.set.get(d.lastCol) ?? curRow
        const lo = Math.min(from, curCol), hi = Math.max(from, curCol)
        let changed = false
        for (let c = lo; c <= hi; c++) {
          if (d.erasing) {
            if (!d.erased.has(c)) { d.erased.add(c); d.set.delete(c); changed = true }
          } else {
            const t = from === curCol ? 1 : (c - from) / (curCol - from)
            const r = Math.round(fromRow + (curRow - fromRow) * t)
            if (d.set.get(c) !== r || d.erased.has(c)) { d.set.set(c, r); d.erased.delete(c); changed = true }
          }
        }
        d.lastCol = curCol
        d.moved = true
        if (changed) setPaintDrag({ set: new Map(d.set), erased: new Set(d.erased), erasing: d.erasing })
      } else if (d.kind === 'marquee') {
        // Update the live box (world px). The committed selection is computed in
        // onUp from the start/end client points, so this is draw-only.
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const { x: x0, y: y0 } = clientToWorld(viewRef.current, d.startX - rect.left, d.startY - rect.top)
        const { x: x1, y: y1 } = clientToWorld(viewRef.current, e.clientX - rect.left, e.clientY - rect.top)
        setMarquee((cur) =>
          cur && cur.x0 === x0 && cur.y0 === y0 && cur.x1 === x1 && cur.y1 === y1
            ? cur
            : { x0, y0, x1, y1 }
        )
      } else if (d.kind === 'moveGroup') {
        // Snap the pixel delta to integer cells, then clamp the WHOLE group
        // rigidly so it can't shear at a boundary. onUp re-derives the same delta.
        const { cellDx, cellDy } = snapCellDelta(dx, dy, viewRef.current.zoom)
        const lvl = levelRef.current
        const objs = lvl ? lvl.objects.filter((o) => o.uid != null && d.objUids.has(o.uid)) : []
        const sprs = lvl ? lvl.sprites.filter((s) => s.uid != null && d.sprUids.has(s.uid)) : []
        const c = clampGroupMove(objs, sprs, cellDx, cellDy, levelRef.current?.header)
        setGroupMove((cur) =>
          cur && cur.dx === c.dx && cur.dy === c.dy
            ? cur
            : { objUids: d.objUids, sprUids: d.sprUids, dx: c.dx, dy: c.dy }
        )
      }
    }
    // Tear down a finished drag/click: clear the pending-drag ref + pan flag and
    // every preview overlay (only the active one is set — the rest are no-ops).
    const endDrag = (): void => {
      dragRef.current = null
      setIsPanning(false)
      setMoveOverlay(null)
      setGroupMove(null)
      setResizeOverlay(null)
      setExitDrag(null)
      setIncomingOverlay(null)
      setSpawnDragOverlay(null)
      setCheckpointDrag(null)
      setPaintDrag(null)
      setErasePreview(null)
      setMarquee(null)
    }
    const onUp = (e: MouseEvent): void => {
      // Flush any pending pan frame so release lands exactly on the last cursor
      // position rather than dropping the final move to a cancelled rAF.
      if (panFrame) {
        cancelAnimationFrame(panFrame)
        applyPan()
      }
      const d = dragRef.current
      // moveObj drag commit: dispatch the edit. Mousemove already snapped
      // the cell delta to the overlay; read it back so the committed
      // value matches what the user saw on release.
      if (d && d.kind === 'moveObj' && d.moved) {
        const overlay = moveOverlayRef.current
        if (
          overlay &&
          overlay.kind === 'object' &&
          overlay.uid === d.objUid &&
          (overlay.dx !== 0 || overlay.dy !== 0)
        ) {
          dispatchLevel({ type: 'moveObject', uid: d.objUid, dx: overlay.dx, dy: overlay.dy })
          // Selection is uid-based, so the highlight + properties panel follow
          // the moved entity automatically — no re-push needed.
        }
        endDrag()
        return
      }
      if (d && d.kind === 'moveSprite' && d.moved) {
        const overlay = moveOverlayRef.current
        if (
          overlay &&
          overlay.kind === 'sprite' &&
          overlay.uid === d.sprUid &&
          (overlay.dx !== 0 || overlay.dy !== 0)
        ) {
          dispatchLevel({ type: 'moveSprite', uid: d.sprUid, dx: overlay.dx, dy: overlay.dy })
        }
        endDrag()
        return
      }
      if (d && d.kind === 'moveGroup' && d.moved) {
        // Re-derive the shared, group-clamped delta from the final cursor
        // position (same inputs as the overlay → commit matches the preview) and
        // commit one batched moveEntities. Selection is uid-based, so it follows.
        const { cellDx, cellDy } = snapCellDelta(e.clientX - d.startX, e.clientY - d.startY, viewRef.current.zoom)
        const lvl = levelRef.current
        const objs = lvl ? lvl.objects.filter((o) => o.uid != null && d.objUids.has(o.uid)) : []
        const sprs = lvl ? lvl.sprites.filter((s) => s.uid != null && d.sprUids.has(s.uid)) : []
        const c = clampGroupMove(objs, sprs, cellDx, cellDy, levelRef.current?.header)
        if (c.dx !== 0 || c.dy !== 0) {
          dispatchLevel({
            type: 'moveEntities',
            objectUids: [...d.objUids],
            spriteUids: [...d.sprUids],
            dx: c.dx,
            dy: c.dy
          })
        }
        endDrag()
        return
      }
      if (d && d.kind === 'resizeObj' && d.moved) {
        // Commit the previewed extents (mousemove already clamped them). Patch
        // only the axis this handle controls so a single-axis (edge) resize
        // leaves the locked dimension exactly as-is (including a legitimate
        // size-0 axis).
        const ov = resizeOverlayRef.current
        if (ov && ov.uid === d.objUid) {
          const patch =
            d.handle === 'edgeW'
              ? { w: ov.w }
              : d.handle === 'edgeH'
                ? { h: ov.h }
                : { w: ov.w, h: ov.h }
          dispatchLevel({ type: 'setObjectFields', uid: d.objUid, patch })
        }
        endDrag()
        return
      }
      if (d && d.kind === 'moveExit' && d.moved) {
        const od = exitDragRef.current
        const orig = levelRef.current?.exits.find((x) => x.uid === d.exitUid)?.screenIndex
        if (od && od.uid === d.exitUid && od.valid && od.screen !== orig) {
          dispatchLevel({ type: 'setExitFields', uid: d.exitUid, patch: { screenIndex: od.screen } })
        }
        endDrag()
        return
      }
      if (d && d.kind === 'moveIncoming' && d.moved) {
        // Commit the cross-level dest edit (App writes the source level's
        // overlay + records a reversible undo). Skip a same-cell drop.
        const ov = incomingOverlayRef.current
        const key = `${d.sourceLevelRecordId}:${d.sourceScreenIndex}`
        if (ov && ov.key === key && (ov.x !== d.baseX || ov.y !== d.baseY)) {
          const inc = incomingRef.current.find(
            (i) => incomingIdentity(i) === key
          )
          if (inc) onMoveIncomingRef.current(inc, ov.x, ov.y)
        }
        endDrag()
        return
      }
      if (d && d.kind === 'moveSpawn' && d.moved) {
        // Commit the spawn edit to the entrance-table document (App records one
        // undo step; the marker follows via spawnOverride). Skip a same-cell drop.
        const ov = spawnDragOverlayRef.current
        if (ov && (ov.x !== d.baseX || ov.y !== d.baseY)) {
          onSpawnCommitRef.current(ov.x, ov.y, d.entranceIndex)
        }
        endDrag()
        return
      }
      // Autoscroll node: a drag commits the moved checkpoint (one undo step); a
      // quiet click makes it the active checkpoint. Never falls into selection.
      if (d && d.kind === 'moveCheckpoint') {
        const as = autoscrollRef.current
        const ov = checkpointDragRef.current
        if (as) {
          as.onSelectCheckpoint(d.track, d.ref)
          if (d.moved && ov && (ov.x !== d.baseX || ov.y !== d.baseY)) {
            as.onCommit(setCheckpoint(as.overlay.model, d.ref, { x: ov.x, y: ov.y }))
          }
        }
        endDrag()
        return
      }
      // Paint sweep commit: hand the painted/erased columns to App, which merges
      // them into the curve and re-fits to std objects (one undo + re-decode).
      if (d && d.kind === 'paint') {
        const set = [...d.set.entries()]
        const erased = [...d.erased]
        if (set.length > 0 || erased.length > 0) onPaintStrokeRef.current(set, erased)
        endDrag()
        return
      }
      // Erase sweep commit: one batch delete of every uid the sweep marked
      // (accumulated in onMouseDown + onMove). Covers a plain click (press point
      // collected up front) and a drag alike — one commit = a single undo step +
      // one render re-decode.
      if (d && d.kind === 'erase') {
        const objectUids = [...d.objUids]
        const spriteUids = [...d.sprUids]
        if (objectUids.length > 0 || spriteUids.length > 0) {
          dispatchLevel({ type: 'deleteEntities', objectUids, spriteUids })
          // Drop just the erased entities from the selection (keep the rest).
          const next = selectionRef.current.filter(
            (s) =>
              !((s.kind === 'object' && d.objUids.has(s.uid)) ||
                (s.kind === 'sprite' && d.sprUids.has(s.uid)))
          )
          if (next.length !== selectionRef.current.length) onSelect(next)
        }
        endDrag()
        return
      }
      // Marquee / shift-click commit. A box-select (moved) unions the contained
      // objects/sprites into the selection; a quiet shift-click toggles or adds
      // the next hit in the stack (multi-select is object/sprite only, so the
      // base drops any single exit/incoming/spawn first).
      if (d && d.kind === 'marquee') {
        // Region pick (Graphics "Region" tab → BG1): commit the dragged cell
        // rectangle instead of unioning entities.
        if (regionPickRef.current && d.moved) {
          const m = marqueeRef.current
          if (m && onRegionPickedRef.current) {
            const a = clampCell(Math.floor(Math.min(m.x0, m.x1) / CELL_PX), Math.floor(Math.min(m.y0, m.y1) / CELL_PX))
            const b = clampCell(Math.floor(Math.max(m.x0, m.x1) / CELL_PX), Math.floor(Math.max(m.y0, m.y1) / CELL_PX))
            onRegionPickedRef.current({ col0: a.x, row0: a.y, cols: b.x - a.x + 1, rows: b.y - a.y + 1 })
          }
          cycleRef.current = null
          lastClickRef.current = null
          endDrag()
          return
        }
        if (wrap) {
          const rect = wrap.getBoundingClientRect()
          const base = selectionRef.current.filter(
            (s) => s.kind === 'object' || s.kind === 'sprite'
          )
          if (d.moved) {
            const found = hitTestRect(
              levelRef.current, viewRef.current, layers, rect,
              d.startX, d.startY, e.clientX, e.clientY, spriteBoundsRef.current, objectFootprintsRef.current
            )
            onSelect(unionSelections(base, found))
          } else {
            const hits = hitTestAll(
              levelRef.current, viewRef.current, layers, incomingRef.current, rect,
              e.clientX, e.clientY, spriteBoundsRef.current, objectFootprintsRef.current
            ).filter((h) => h.kind === 'object' || h.kind === 'sprite')
            onSelect(applyShiftClick(base, hits))
          }
        }
        cycleRef.current = null
        lastClickRef.current = null
        endDrag()
        return
      }
      // Quiet press = click. Build the hit stack, classify single vs double,
      // and either jump (double-click on warp exit) or cycle the selection.
      // A `moveObj` press that never crossed the drag threshold falls
      // through here too — clicking inside a selected object should
      // still cycle to the next selectable in the stack at that point.
      if (d && !d.moved && wrap) {
        const rect = wrap.getBoundingClientRect()
        // Set Spawn tool: a quiet left click sets / clears the spawn override
        // (same toggle as the middle-click shortcut). Takes precedence over
        // selection so the click never also picks an entity.
        if (spawnToolRef.current) {
          toggleTestSpawnRef.current(e.clientX, e.clientY)
          lastClickRef.current = null
          endDrag()
          return
        }
        // Place mode: a quiet click drops the armed entity at the cell. Shift-click
        // keeps the item armed (rapid repeat placement) instead of selecting the
        // placed entity and dropping back to Select.
        if (placingRef.current) {
          const { x: wx, y: wy } = clientToWorld(viewRef.current, e.clientX - rect.left, e.clientY - rect.top)
          onPlaceAtRef.current(
            Math.max(0, Math.min(255, Math.floor(wx / CELL_PX))),
            Math.max(0, Math.min(127, Math.floor(wy / CELL_PX))),
            e.shiftKey
          )
          lastClickRef.current = null
          endDrag()
          return
        }
        const hits = hitTestAll(
          levelRef.current,
          viewRef.current,
          layers,
          incomingRef.current,
          rect,
          e.clientX,
          e.clientY,
          spriteBoundsRef.current,
          objectFootprintsRef.current,
          spawnOverrideRef.current
        )
        const now = Date.now()
        const lc = lastClickRef.current
        const isDouble =
          !!lc &&
          now - lc.time < DOUBLE_CLICK_MS &&
          Math.abs(e.clientX - lc.x) <= CLICK_THRESHOLD &&
          Math.abs(e.clientY - lc.y) <= CLICK_THRESHOLD

        if (isDouble) {
          // Double-click → "follow the connection". Prioritize outgoing
          // warp exits (the natural in-game flow); fall back to incoming
          // markers (editor-only reverse navigation — "go to the room that
          // points here"). Selection stays put — only the camera moves.
          const exitHit = hits.find((h) => h.kind === 'exit')
          const exit =
            exitHit?.kind === 'exit'
              ? levelRef.current?.exits.find((e) => e.uid === exitHit.uid)
              : undefined
          if (exit && exit.variant === 'warp') {
            jumpToLevelAt(exit.destLevelRecordId, exit.destX, exit.destY)
            lastClickRef.current = null
            endDrag()
            return
          }
          const incomingHits = hits.filter(
            (h): h is { kind: 'incoming'; incoming: IncomingExit } =>
              h.kind === 'incoming'
          )
          const selectedIncoming = selectionRef.current.find((s) => s.kind === 'incoming')
          const incHit = (selectedIncoming?.kind === 'incoming' ? incomingHits.find((h) =>
            incomingIdentity(h.incoming) === incomingIdentity(selectedIncoming.incoming)) : undefined) ?? incomingHits[0]
          if (incHit) {
            // Source exit lives at the screen-center of its sourceScreenIndex.
            // Convert to cell coords for focusViewFor (which adds the half-cell
            // bias internally), so we land on the diamond marker.
            const idx = incHit.incoming.sourceScreenIndex
            const col = screenCol(idx)
            const row = screenRow(idx)
            jumpToLevelAt(incHit.incoming.sourceLevelRecordId, col * 16 + 7.5, row * 16 + 7.5)
            lastClickRef.current = null
            endDrag()
            return
          }
        }

        if (hits.length === 0) {
          onSelect([])
          cycleRef.current = null
        } else {
          // Plain click → single-select, cycling through the stack on repeat.
          const key = hits.map(selectionKey).join('|')
          const prev = cycleRef.current
          const nextIndex = prev && prev.key === key ? (prev.index + 1) % hits.length : 0
          cycleRef.current = { key, index: nextIndex }
          onSelect([hits[nextIndex]!])
        }
        lastClickRef.current = { x: e.clientX, y: e.clientY, time: now }
      }
      endDrag()
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (panFrame) cancelAnimationFrame(panFrame)
      if (scrollFrame) cancelAnimationFrame(scrollFrame)
    }
  }, [isPanning, layers, onSelect, jumpToLevelAt])

  // Wheel zoom is attached via addEventListener with passive:false so we can
  // preventDefault and stop the page from scrolling/zooming under us. React's
  // synthetic onWheel binds as passive in React 17+, which makes
  // preventDefault a no-op and logs a console warning.
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const handler = (e: WheelEvent): void => {
      e.preventDefault()
      // Zoom is pinned in Camera Preview — wheel-zoom is disabled there.
      if (cameraOnRef.current) return
      const rect = wrap.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      // Chromium remaps Shift+wheel to a horizontal scroll (deltaX carries the
      // motion, deltaY = 0), so read whichever axis moved.
      const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX
      if (delta === 0) return
      // Shift+wheel snaps to the next/previous preset zoom (the toolbar
      // dropdown's stops); plain wheel is the continuous ZOOM_STEP factor.
      const v = viewRef.current
      const next = e.shiftKey
        ? zoomTo(v, cx, cy, stepZoomPreset(v.zoom, delta < 0 ? 1 : -1))
        : zoomAt(v, cx, cy, delta < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)
      if (next.zoom === v.zoom) return
      // Mid-drag zoom: drags measure `clientX - startX` against a client-space
      // start point, which a zoom would silently rescale. Re-anchor the start to
      // the same world point under the new view; the cursor's own world point is
      // fixed by zoomTo, so the drag's world delta (and preview) is unchanged.
      // A pan drag instead rebases basePan so its next move continues from the
      // zoomed pan rather than snapping back to the pre-zoom one.
      const d = dragRef.current
      if (d) {
        if (d.kind === 'pan') {
          d.basePan = { x: next.panX - (e.clientX - d.startX), y: next.panY - (e.clientY - d.startY) }
        } else {
          const s = reanchorCanvasPoint(v, next, d.startX - rect.left, d.startY - rect.top)
          d.startX = s.x + rect.left
          d.startY = s.y + rect.top
        }
      }
      // Write through so a drag mousemove before the next render (and the next
      // wheel tick) sees the zoomed view.
      viewRef.current = next
      setView(next)
    }
    wrap.addEventListener('wheel', handler, { passive: false })
    return () => wrap.removeEventListener('wheel', handler)
  }, [])

  // Hover detection while not dragging. Object + sprite hovers are tracked
  // independently so both can highlight simultaneously when stacked.
  const onMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (isPanning) return
      const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
      const lvl = levelRef.current
      const v = viewRef.current
      // Cursor level cell (shared by the bottom-right readout + the place-mode
      // ghost) — null when off-grid. Identity-preserving: this runs at mousemove
      // rate, and a fresh {x,y} per move would re-render the whole component even
      // while the cell is unchanged — return the previous object so React bails.
      const { x: cwx, y: cwy } = clientToWorld(v, e.clientX - rect.left, e.clientY - rect.top)
      const ccx = Math.floor(cwx / CELL_PX)
      const ccy = Math.floor(cwy / CELL_PX)
      const onGrid = !!lvl && ccx >= 0 && ccx < LEVEL_CELLS_W && ccy >= 0 && ccy < LEVEL_CELLS_H
      setCursorCell((prev) => {
        if (!onGrid) return null
        return prev && prev.x === ccx && prev.y === ccy ? prev : { x: ccx, y: ccy }
      })
      // Place mode: the armed ghost follows the cursor and is the ONLY highlight —
      // suppress entity hover / resize-cursor so nothing competes with the preview,
      // and skip the selection hit-tests (a placing click never selects).
      if (placingRef.current) {
        setPreviewCell((prev) => {
          if (!onGrid) return null
          return prev && prev.x === ccx && prev.y === ccy ? prev : { x: ccx, y: ccy }
        })
        setHovered(null)
        setHoveredSprite(null)
        setHoveredExit(false)
        setHoveredSpawn(false)
        setHoveredIncoming(false)
        setResizeCursor(null)
        return
      }
      setHovered(hitTestObject(lvl, v, layers, rect, e.clientX, e.clientY, objectFootprintsRef.current))
      setHoveredSprite(hitTestSprite(lvl, v, layers, rect, e.clientX, e.clientY, spriteBoundsRef.current))
      setHoveredExit(hitTestExit(lvl, v, layers, rect, e.clientX, e.clientY))
      setHoveredSpawn(
        hitTestSpawn(lvl, v, layers, rect, e.clientX, e.clientY, spawnOverrideRef.current)
      )
      setHoveredIncoming(
        hitTestIncoming(lvl, v, layers, incomingRef.current, rect, e.clientX, e.clientY)
      )
      // Resize-grab hover → cursor hint (single selected object only): the
      // handle squares in 'detailed', the free-edge bands in 'render'.
      let rc: string | null = null
      if (primary?.kind === 'object' && lvl) {
        const o = lvl.objects.find((ob) => ob.uid === primary.uid)
        if (o) {
          const { x: wx, y: wy } = clientToWorld(v, e.clientX - rect.left, e.clientY - rect.top)
          const handle = hitObjectResize(
            o, objectSizeMode(o.num, o.exnum, propTable), wx, wy, v.zoom, layers.bg1Outlines
          )
          if (handle) rc = cursorForHandle(handle, o)
        }
      }
      setResizeCursor(rc)
    },
    [isPanning, layers, primary, propTable]
  )

  // Right-click → select the hit object/sprite/exit and open the context menu at
  // the cursor. Empty space closes any open menu.
  const onContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      // While the Place tool is armed, right-click cancels it (clear the armed
      // item + drop back to Select) rather than opening the entity context menu.
      if (placing) {
        setCtxMenu(null)
        onCancelPlacement()
        return
      }
      const wrap = wrapRef.current
      if (!wrap || !levelRef.current) return
      const rect = wrap.getBoundingClientRect()
      setAutoscrollMenu(null)
      // Autoscroll nodes win over entities (they're drawn on top).
      const as = autoscroll && layers.spriteOutlines !== 'off' ? autoscroll : null
      if (as) {
        const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
        const hit = hitTestCheckpoint({ ...as.overlay, drag: null }, wx, wy, view.zoom)
        if (hit) {
          setCtxMenu(null)
          as.onSelectCheckpoint(hit.track, hit)
          setAutoscrollMenu({ x: e.clientX, y: e.clientY, items: checkpointMenuItems(as, hit, onOpenAutoscroll) })
          return
        }
      }
      const hits = hitTestAll(
        levelRef.current,
        viewRef.current,
        layers,
        incomingRef.current,
        rect,
        e.clientX,
        e.clientY,
        spriteBoundsRef.current,
        objectFootprintsRef.current
      )
      const hit = hits.find(
        (h) => h.kind === 'object' || h.kind === 'sprite' || h.kind === 'exit'
      )
      if (!hit || (hit.kind !== 'object' && hit.kind !== 'sprite' && hit.kind !== 'exit')) {
        setCtxMenu(null)
        // Empty space beside a shown path → append a checkpoint there.
        if (as && as.overlay.tracks.length > 0) {
          const { x: wx, y: wy } = clientToWorld(view, e.clientX - rect.left, e.clientY - rect.top)
          setAutoscrollMenu({ x: e.clientX, y: e.clientY, items: appendMenuItems(as, wx, wy) })
        }
        return
      }
      onSelect([{ kind: hit.kind, uid: hit.uid } as Selection])
      setCtxMenu({ x: e.clientX, y: e.clientY, kind: hit.kind, uid: hit.uid })
    },
    [layers, onSelect, placing, onCancelPlacement, autoscroll, view, onOpenAutoscroll]
  )

  // Context-menu items for the targeted entity. Duplicate + Delete for all;
  // objects + sprites also get reorder (stream index = paint / overlap order).
  const buildCtxItems = (
    kind: 'object' | 'sprite' | 'exit',
    uid: number,
    x: number,
    y: number
  ): ContextMenuItem[] => {
    const openReorder = (k: 'object' | 'sprite'): void => {
      const list = (k === 'object' ? levelState.level?.objects : levelState.level?.sprites) ?? []
      const i = list.findIndex((e) => e.uid === uid)
      if (i >= 0) setReorderPopover({ x, y, kind: k, uid, index: i, max: list.length - 1 })
    }
    const items: ContextMenuItem[] = [
      {
        label: 'Duplicate',
        shortcut: 'Ctrl+D',
        onClick: () => {
          const newUid = levelState.nextUid
          if (kind === 'object') {
            // Refused (source not loader-safe): keep the current selection.
            if (!levelState.level || !duplicateObjectClone(levelState.level, uid)) return
            dispatchLevel({ type: 'duplicateObject', uid })
          } else if (kind === 'sprite') dispatchLevel({ type: 'duplicateSprite', uid })
          else dispatchLevel({ type: 'duplicateExit', uid })
          onSelect([{ kind, uid: newUid } as Selection])
        }
      }
    ]
    if (kind === 'object') {
      const objs = levelState.level?.objects ?? []
      const idx = objs.findIndex((o) => o.uid === uid)
      items.push(
        {
          label: 'Update index',
          disabled: objs.length < 2,
          onClick: () => openReorder('object')
        },
        {
          label: 'Bring forward',
          shortcut: '+',
          disabled: idx < 0 || idx >= objs.length - 1,
          onClick: () => dispatchLevel({ type: 'reorderObject', uid, delta: 1 })
        },
        {
          label: 'Send back',
          shortcut: '-',
          disabled: idx <= 0,
          onClick: () => dispatchLevel({ type: 'reorderObject', uid, delta: -1 })
        }
      )
    } else if (kind === 'sprite') {
      const sprs = levelState.level?.sprites ?? []
      const idx = sprs.findIndex((s) => s.uid === uid)
      const num = sprs[idx]?.num
      if (num !== undefined && hasSpriteProperties(num)) {
        items.push({ label: `Sprite Properties (${hex0x(num, 3)})…`, onClick: () => onOpenSpriteProperties(num) })
      }
      if (num !== undefined && isAutoscrollSprite(num)) {
        items.push({ label: `Edit Autoscroll (${hex0x(num, 3)})…`, onClick: () => onOpenAutoscroll(spriteTrack(num)) })
      }
      items.push(
        {
          label: 'Update index',
          disabled: sprs.length < 2,
          onClick: () => openReorder('sprite')
        },
        {
          label: 'Bring forward',
          shortcut: '+',
          disabled: idx < 0 || idx >= sprs.length - 1,
          onClick: () => dispatchLevel({ type: 'reorderSprite', uid, delta: 1 })
        },
        {
          label: 'Send back',
          shortcut: '-',
          disabled: idx <= 0,
          onClick: () => dispatchLevel({ type: 'reorderSprite', uid, delta: -1 })
        }
      )
    }
    items.push({
      label: 'Delete',
      shortcut: 'Del',
      onClick: () => {
        if (kind === 'object') dispatchLevel({ type: 'deleteObject', uid })
        else if (kind === 'sprite') dispatchLevel({ type: 'deleteSprite', uid })
        else dispatchLevel({ type: 'deleteExit', uid })
        onSelect([])
      }
    })
    return items
  }

  const resetView = useCallback(
    () => setView(fitViewForLevel(level)),
    [level]
  )

  const levelInfo =
    selectedLevelRecordId !== null ? getLevel(selectedLevelRecordId) : undefined
  const status = buildStatusLine(levelInfo, level, loadError, hasAssets, poolLabel, selectedLevelRecordId)

  // Bottom-right readout: cursor level cell, OR — while shift-dragging a marquee —
  // the box's end corner + its width/height in cells (the selection-size measure).
  let coordsText: string | null = null
  if (marquee) {
    const end = clampCell(Math.floor(marquee.x1 / CELL_PX), Math.floor(marquee.y1 / CELL_PX))
    const w = Math.round(Math.abs(marquee.x1 - marquee.x0) / CELL_PX)
    const h = Math.round(Math.abs(marquee.y1 - marquee.y0) / CELL_PX)
    coordsText = `x ${end.x}  ·  y ${end.y}  ·  w ${w}  ·  h ${h}`
  } else if (cursorCell) {
    coordsText = `x ${cursorCell.x}  ·  y ${cursorCell.y}  ·  screen ${hex0x(screenOf(cursorCell.x, cursorCell.y))}`
  }

  return (
    <div
      ref={wrapRef}
      className={
        'se-canvas' +
        (placing ? ' is-placing' : '') +
        (isPanning ? ' is-panning' : '') +
        (eraseTool ? ' is-erasing' : '') +
        (paintTool ? ' is-painting' : '') +
        (marquee ? ' is-marquee' : '') +
        (!isPanning &&
        (hovered || hoveredSprite || hoveredExit || hoveredSpawn || hoveredIncoming)
          ? ' is-pickable'
          : '')
      }
      style={resizeCursor ? { cursor: resizeCursor } : undefined}
      onMouseDown={playingPreview ? undefined : onMouseDown}
      onMouseMove={playingPreview ? undefined : onMouseMove}
      onContextMenu={playingPreview ? undefined : onContextMenu}
      onMouseLeave={() => {
        setHovered(null)
        setHoveredSprite(null)
        setHoveredExit(false)
        setHoveredSpawn(false)
        setHoveredIncoming(false)
        setResizeCursor(null)
        setCursorCell(null)
        setPreviewCell(null)
      }}
    >
      <canvas ref={canvasRef} className="se-canvas__el" />
      {!playingPreview && <Minimap
        bg1Canvas={bg1Canvas}
        renderVersion={renderVersion}
        view={view}
        viewportSize={size}
        onNavigate={navigateToWorldPixel}
      />}
      {!playingPreview && ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildCtxItems(ctxMenu.kind, ctxMenu.uid, ctxMenu.x, ctxMenu.y)}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {!playingPreview && autoscrollMenu && (
        <ContextMenu
          x={autoscrollMenu.x}
          y={autoscrollMenu.y}
          items={autoscrollMenu.items}
          onClose={() => setAutoscrollMenu(null)}
        />
      )}
      {reorderPopover && (
        <ReorderSlider
          x={reorderPopover.x}
          y={reorderPopover.y}
          kind={reorderPopover.kind}
          uid={reorderPopover.uid}
          index={reorderPopover.index}
          max={reorderPopover.max}
          onPreview={(kind, uid, index) => setPreviewReorder({ kind, uid, index })}
          onCommit={(kind, uid, index) => {
            dispatchLevel(
              kind === 'object'
                ? { type: 'setObjectIndex', uid, index }
                : { type: 'setSpriteIndex', uid, index }
            )
            setPreviewReorder(null)
          }}
          onClose={() => setReorderPopover(null)}
        />
      )}

      {/* Empty / loading / error overlays — drawn over the canvas, not on it */}
      {!level && !loadError && <CanvasEmpty hasAssets={hasAssets} />}
      {loadError && <CanvasMessage tone="error">{loadError}</CanvasMessage>}
      {level?.empty && (
        <CanvasMessage tone="dim">
          No level data: the asm pointer references no extracted .bin file
          for this slot (either an unbacked slot in the framework, or both
          .bins were empty placeholders).
        </CanvasMessage>
      )}
      {level?.special && (
        <CanvasMessage tone="dim">
          {levelInfo?.name ?? 'Level'} is hardcoded in the game engine; not
          parsed from the standard level format.
        </CanvasMessage>
      )}

      {/* Bottom-left status strip */}
      <div className="se-canvas__status">
        {status}
        {SHOW_REBUILD_HINT && needsBuild && (
          <span className="se-canvas__status-warn"> · rebuild to refresh</span>
        )}
      </div>

      {/* Bottom-right cursor coords / marquee size readout */}
      {!playingPreview && level && !level.empty && !level.special && coordsText && (
        <div className="se-canvas__coords">{coordsText}</div>
      )}

      {/* Top-right view controls: Render Only + Camera Preview (left) + Reset view (right) */}
      <div className="se-canvas__viewbtns">
        {playingPreview ? (
          <>
            <span className="se-canvas__autoscroll-status">
              {playbackFrame?.status === 'locked' ? 'Finished · camera locks here'
                : playbackFrame?.status === 'released' ? 'Finished · player regains camera control'
                : playbackFrame?.status === 'stalled' ? 'Stopped · zero checkpoint speed'
                : playbackFrame?.status === 'negative-speed' ? 'Stopped · negative checkpoint speed'
                : 'Playing autoscroll'}
            </span>
            <button type="button" className="se-canvas__reset" onClick={onStopAutoscroll} title="Return to the editor (Esc)">
              {!playbackFrame || playbackFrame.status === 'playing' ? 'Stop preview' : 'Back to editor'}
            </button>
          </>
        ) : <>
        {level && !level.empty && !level.special && (
          <label
            className={`se-canvas__renderonly${renderOnly ? ' is-active' : ''}`}
            title="Hide all editor overlays (object / sprite outlines, exits, collision) for a clean look at the rendered level, without changing the layer toggles (Space)"
          >
            <input
              type="checkbox"
              checked={renderOnly}
              onChange={(e) => setRenderOnly(e.target.checked)}
            />
            Render Only
          </label>
        )}
        {level && !level.empty && !level.special && (
          <CameraPreviewControl
            enabled={cameraOn}
            onEnabledChange={setCameraOn}
            settings={cameraSettings}
            onSettingsChange={setCameraSettings}
          />
        )}
        {(view.panX !== INITIAL_VIEW.panX ||
          view.panY !== INITIAL_VIEW.panY ||
          view.zoom !== INITIAL_VIEW.zoom) && (
          <button type="button" className="se-canvas__reset" onClick={resetView} title="Reset view">
            Reset view
          </button>
        )}
        </>}
      </div>
    </div>
  )
}

function CanvasEmpty({ hasAssets }: { hasAssets: boolean }): JSX.Element {
  return (
    <div className="se-canvas__empty">
      <p className="se-canvas__hint">
        {hasAssets
          ? 'Pick a level from the menu bar to begin.'
          : 'Use the reference cart menu (top right corner) to extract assets from a reference cart to begin.'}
      </p>
    </div>
  )
}

function CanvasMessage({
  children,
  tone
}: {
  children: React.ReactNode
  tone: 'dim' | 'error'
}): JSX.Element {
  return (
    <div className={`se-canvas__message is-${tone}`}>{children}</div>
  )
}

function buildStatusLine(
  levelInfo: ReturnType<typeof getLevel>,
  level: LevelData | null,
  loadError: string | null,
  hasAssets: boolean,
  poolLabel: string | null,
  selectedLevelRecordId: number | null
): string {
  if (loadError) return `error · ${loadError}`
  if (selectedLevelRecordId === null) return hasAssets ? 'no level selected' : 'no assets extracted'
  // Slot label: the catalog slot ("1-3") for a playable level; the record id
  // ("0x3D") for a warp-reached sub-room (not in the catalog, so getLevel →
  // undefined — which used to fall through to "no level selected").
  const name = getRoomMetadata(selectedLevelRecordId)?.name
  const slot = name ? `${name} (${formatLevelId(selectedLevelRecordId)})` :
    levelInfo?.slot ?? formatLevelId(selectedLevelRecordId)
  if (!level) return `loading ${slot}…`
  if (level.empty) return `${slot} · empty slot`
  if (level.special) return `${slot} · hardcoded level`
  // Sprite count carries its engine limit (current/max) — the level-data
  // sprite cap is the 255-entry stage-ID space (see canvas/limits.ts). Flag
  // an over-limit count so a level that won't track all its sprites is
  // visible at a glance.
  const spriteCount = level.sprites.length
  const spriteToken =
    spriteCount > MAX_LEVEL_SPRITES
      ? `${spriteCount} / ${MAX_LEVEL_SPRITES} sprites (over limit!)`
      : `${spriteCount} / ${MAX_LEVEL_SPRITES} sprites`
  // The shared-pool label (which bank pool this level's streams draw on +
  // used/limit bytes) appears once the budget report loads; omitted otherwise.
  const poolToken = poolLabel ? `  ·  ${poolLabel}` : ''
  return (
    `${slot}  ·  ${level.objects.length} objects  ·  ` +
    `${spriteToken}  ·  ${level.exits.length} exits${poolToken}`
  )
}
