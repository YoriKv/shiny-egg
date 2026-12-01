// Single source of truth for the app-side IPC data shapes — request/result
// envelopes that cross the main ↔ renderer boundary. The main-process handlers
// (src/main/**) import these for their handler signatures; the preload bridge
// imports them for its method types; the renderer-facing contract
// (src/preload/api.d.ts) re-exports them so the renderer sees the same shapes.
//
// This file MUST stay free of Node-only AND DOM-only imports (no `node:fs`,
// `Buffer`, `process`, no `File`/`Window`) so BOTH tsconfigs can type-check it.
// Framework-owned shapes (LevelData, GfxFilesResult, Bg1RenderResult, …) live in
// `snes-framework/types`, not here — this module is for app/IPC concepts only.

import type {
  AnchorResolution,
  AramImportBudget,
  Bg1RenderResult,
  BgLayerDescriptor,
  ForeignLevelDiff,
  HeaderUsage,
  LayerCellPatch,
  LevelData,
  LevelObject,
  LevelMap16Usage,
  ObjectRenderVerdict,
  PaletteEdit,
  PatchSource,
  RomImportInventory,
  RomVersion,
  SettingAramUsage,
  SongTimeline,
  SpriteCelBounds
} from 'snes-framework/types'
import type { CollisionEntry } from 'snes-framework/collision'

// The whole-game palette catalog is framework-produced (`buildPaletteCatalog`);
// re-exported here so it rides the IPC surface alongside the app envelopes.
export type {
  PaletteCatalog,
  PaletteCatalogGroup,
  PaletteCatalogEntry,
  PaletteCatalogSwatch
} from 'snes-framework/types'

// ── Cart lifecycle ──────────────────────────────────────────────────────────

export interface FrameworkExtractArgs {
  romVersion: RomVersion
  referenceCartPath: string
}

export interface CartIdentification {
  path: string
  md5: string
  romVersion: RomVersion | null
  supported: boolean
}

// ── Settings ────────────────────────────────────────────────────────────────

export interface Settings {
  /** Folder id (under userData/projects) of the project the editor reopens
   *  on launch. Written whenever the user creates or switches projects. */
  lastProjectId?: string
  /** Which emulator Launch / Test Level drives. Absent ⇒ `'bizhawk'` (the
   *  original default). Set when the user locates an emulator or switches via
   *  the toolbar's right-click menu. */
  emulator?: EmulatorKind
  /** Absolute path to BizHawk's `EmuHawk.exe`, saved via the "Locate BizHawk"
   *  button. Until this is set (or, in dev, the `../bizhawk/EmuHawk.exe`
   *  fallback exists) the toolbar shows Locate instead of Launch / Test Level. */
  bizhawkPath?: string
  /** Absolute path to the Mesen executable (`Mesen.exe` / `Mesen` / the
   *  `Mesen.app` bundle on macOS), saved via the "Locate Mesen" button. The
   *  Mesen twin of {@link bizhawkPath}. */
  mesenPath?: string
  /** Absolute path to the Aseprite executable, saved via the Graphics panel's
   *  "Locate Aseprite" button (for opening exported `.aseprite` projects). */
  asepritePath?: string
  /** Absolute path to the YY-CHR executable, saved via the Graphics panel's
   *  "Locate YY-CHR" button (for opening exported raw CHR sheets). Settings-only —
   *  YY-CHR is portable, so there's no standard install location to probe. */
  yychrPath?: string
  /** Canvas background color (the area behind/around the level), as a `#rrggbb`
   *  hex. App-wide, set via the toolbar swatch; absent ⇒ the renderer default. */
  canvasBackgroundColor?: string
  /** Grid line color (both the per-screen and per-cell grid), as an `rgba(...)`
   *  string so the user can pick color AND opacity. App-wide, set via the
   *  toolbar swatch beside the background; absent ⇒ the renderer default. The
   *  renderer scales this alpha across the cell/screen/boundary depth tiers. */
  gridColor?: string
  /** One-time-migration marker: set the first time settings load, so the legacy
   *  pure-black canvas-background default is bumped to the new grey exactly once
   *  (a user who later re-picks black keeps it). See main/settings.ts. */
  canvasBgDefaultMigrated?: boolean
  /** Hide the "Room List — Help" entry at the bottom of the Room dropdown.
   *  App-wide, set via the checkbox in the room-list / Level Editor help
   *  dialogs; absent ⇒ shown. */
  hideRoomListHelp?: boolean
}

/** Result of the `aseprite:locate` file picker (same shape as the BizHawk one):
 *  `ok`+`path` on success; `ok:false` no `error` = cancelled; `ok:false`+`error`
 *  = the pick was rejected. */
export interface LocateAsepriteResult {
  ok: boolean
  path?: string
  error?: string
}

/** Result of the `yychr:locate` file picker (same contract as the Aseprite one). */
export interface LocateYychrResult {
  ok: boolean
  path?: string
  error?: string
}

// ── The per-project YY-CHR export (the Graphics panel's YY-CHR tab) ──────────
// Unlike the dialog-picked extract folders, the whole-cart yychr track exports to
// ONE fixed folder inside the active project (`<projectRoot>/yychr/`), and the tab
// browses it: per-sheet details + on-disk thumbnail + change status + per-file
// import. Backend: src/main/gfx-yychr-project.ts.

/** A sheet's change status vs its stored manifest checksum: `changed` = edited in
 *  YY-CHR since the last export OR import (the import write-back advances the
 *  stored hash); `missing` = deleted on disk (re-export restores it). */
export type YychrFileStatus = 'unchanged' | 'changed' | 'missing'

/** One exported sheet in the project's yychr folder (manifest row + live status). */
export interface YychrProjectFile {
  /** Folder-relative path (e.g. `bg2/f10.2bpp.gb`). */
  file: string
  /** Top-level category folder (`bg1-tileset`, `sprites`, `gsu`, …) — the tab's grouping. */
  category: string
  /** The manifest's human-readable description. */
  description: string
  kind: 'chr' | 'raw' | 'chunky' | '1bpp'
  /** chr only: the compressed blob's codec. */
  format?: 'lz2' | 'lz16'
  /** chr only: the blob's pointer-table index — the tab's within-category sort key. */
  fileId?: number
  /** Native depth (display metadata). */
  bpp: 1 | 2 | 4 | 8
  /** True blob length (the on-disk file is bank-padded beyond it). */
  sizeBytes: number
  /** Whole 8×8 tiles in the sheet (display metadata). */
  tileCount: number
  /** The CGRAM group the sheet draws with in-game (16-color rows for 4bpp,
   *  4-color groups for 2bpp), when known. The exported `.pal` is raw CGRAM
   *  order, so this is the row to select in YY-CHR's palette pane; the tab
   *  shows it as a badge and the thumbnail renders with it. Absent = unknown
   *  or per-tile (`.col`). */
  palRow?: number
  /** `palRow` is dominant/representative only — parts of the sheet may draw in
   *  other rows (sprite-assigned OBJ palettes, multi-row BG art, sibling-scene
   *  guesses). Badged `~N` with a caveat. */
  palRowApprox?: boolean
  /** Tiles use DIFFERENT rows in-game, each known per tile — no single badge
   *  applies; the thumbnail (and YY-CHR via `.col` where shipped) shows every
   *  tile's true colors. */
  multiRow?: boolean
  status: YychrFileStatus
  /** sha256 of the CURRENT on-disk bytes (null when missing) — the renderer's
   *  thumbnail cache key, so a focus refresh re-fetches only re-edited sheets. */
  hash: string | null
}

/** The YY-CHR tab's whole view: `exported` false ⇒ no export in this project yet
 *  (empty state). `changedCount` = files with unimported YY-CHR edits (drives the
 *  Import-all badge + the re-export overwrite confirm). */
export interface YychrProjectState {
  exported: boolean
  dir: string
  changedCount: number
  files: YychrProjectFile[]
}

/** Result of exporting the yychr track into the project folder. */
export type YychrProjectExportResult = { ok: true; count: number; dir: string } | { ok: false; error: string }

/** What happened to one requested sheet during a project-folder import: `imported` =
 *  edits recorded + applied; `no-op` = bytes equal base ⊕ live (nothing left to
 *  import — its status still clears); `unchanged`/`missing` = gate-skipped; `error` =
 *  read/decode/malformed-entry failure (status stays changed). */
export interface YychrImportFileOutcome {
  file: string
  outcome: 'imported' | 'no-op' | 'unchanged' | 'missing' | 'error'
  error?: string
}

/** Result of a project-folder yychr import (one file or all). `log`/`errors`/
 *  `warnings` are display lines in the Graphics panel's log shape. */
export type YychrProjectImportResult =
  | { ok: true; dir: string; imported: number; outcomes: YychrImportFileOutcome[]; log: string[]; errors: string[]; warnings: string[] }
  | { ok: false; error: string }

/** A sheet thumbnail rendered from its ON-DISK bytes (`renderedTiles` <
 *  `totalTiles` when the preview cap truncated a big sheet). RGBA, blit-ready. */
export interface YychrThumbnail {
  rgba: Uint8Array
  width: number
  height: number
  renderedTiles: number
  totalTiles: number
}

/** One row of a batch thumbnail fetch (`editor:yychrThumbnails` — the tab fetches
 *  in chunks, one IPC round trip per chunk instead of one per sheet). `thumb`
 *  null = no preview (missing file, or the Mode-7 tilemap — not pixel art). */
export interface YychrThumbnailEntry {
  file: string
  thumb: YychrThumbnail | null
}

// ── The per-project M1TE maps export (the Graphics panel's "M1TE Maps" tab) ──
// The M1TE twin of the yychr pathway: every fixed `.M1` map surface (6 overworlds
// + the icons grid + the 9 tilemap-based system screens) exports to ONE fixed
// folder inside the active project (`<projectRoot>/m1te/`), and the tab browses
// it: on-disk composed thumbnail + change status (the same sha256 gate) +
// per-file open-in-M1TE + per-file/all import. Backend: src/main/m1te-maps-project.ts.
// (The per-LEVEL BG-layer `.M1`s stay on the Extract/Import tab — they need a
// loaded level; these are the cart-static map surfaces.)

/** One exported `.M1` map session in the project's m1te folder (+ live status). */
/** One file row in a fixed project-folder export browser (the M1TE Maps /
 *  Misc Art tabs — the yychr-file twin). */
export interface GfxProjectFile {
  /** Folder-relative path (e.g. `screens/map/overworld-w0.M1`). */
  file: string
  /** Grouping key (tab-specific — e.g. `map` | `title` | `bonus` | `fonts`). */
  category: string
  description: string
  status: YychrFileStatus
  /** sha256 of the CURRENT on-disk bytes (null when missing) — the thumbnail cache key. */
  hash: string | null
}

/** A fixed project-folder export browser's whole view (the yychr-state twin). */
export interface GfxProjectState {
  exported: boolean
  dir: string
  changedCount: number
  files: GfxProjectFile[]
}

/** Result of exporting a project-folder surface set. */
export type GfxProjectExportResult = { ok: true; count: number; dir: string } | { ok: false; error: string }

/** Result of a project-folder import (one file / a selection / all changed). */
export type GfxProjectImportResult =
  | { ok: true; dir: string; changed: number; log: string[]; errors: string[]; warnings: string[] }
  | { ok: false; error: string }

/** The M1TE Maps tab's shapes — the shared project-folder types. */
export type M1teMapsFile = GfxProjectFile
export type M1teMapsState = GfxProjectState
export type M1teMapsExportResult = GfxProjectExportResult
export type M1teMapsImportResult = GfxProjectImportResult

/** The Misc Art tab's export format (PNG for any image editor, Aseprite for
 *  tilemap-aware editing — the same choice the old dialog export offered). */
export type ArtworkFormat = 'png' | 'aseprite'

/** The located Aseprite, with the version probed from `<exe> --version`. The
 *  `.aseprite` format has NO version field (aseprite/docs/ase-file-specs.md — the
 *  128-byte header carries none; Aseprite decides "minimum version to open" purely
 *  from which chunk types are present), so the only way to match our save format to
 *  the user's install is to probe the binary. The Graphics panel keys the
 *  tilemap-export gate off `supportsTilemap`: our tilemap `.aseprite` files (tileset
 *  chunk 0x2023 + tilemap layer type 2 + cel type 3) need Aseprite 1.3+, where
 *  tilemaps landed — an older Aseprite skips those chunks and opens a blank layer,
 *  corrupting the round-trip on save. */
export interface AsepriteInfo {
  path: string
  /** Dotted version from `--version` (e.g. `"1.3.17"`), or null when the probe
   *  failed / output couldn't be parsed (then `supportsTilemap` is given the benefit
   *  of the doubt — see below). */
  version: string | null
  /** Version ≥ 1.3 ⇒ tilemap export is safe to offer. A null/unparseable `version`
   *  is treated as `true` (don't punish a working install for a flaky `--version`);
   *  the gate fires only when we POSITIVELY read a pre-1.3 version. */
  supportsTilemap: boolean
}

// ── Emulator selection (BizHawk / Mesen) ─────────────────────────────────────

/** Which emulator backend Launch / Test Level drives. Both speak the same
 *  render-harness TCP protocol; they differ only in host binary + launch. */
export type EmulatorKind = 'bizhawk' | 'mesen'

/** One emulator's located status for the toolbar. `exe` is the resolved path
 *  (saved location, or a dev fallback), null when not located. */
export interface EmulatorLocation {
  kind: EmulatorKind
  exe: string | null
  located: boolean
}

/** The toolbar's single source of truth for the emulator switcher: which
 *  backend is selected, plus each backend's located status (so it can show two
 *  side-by-side Locate buttons until the selected one is located). */
export interface EmulatorState {
  selected: EmulatorKind
  bizhawk: EmulatorLocation
  mesen: EmulatorLocation
}

/** Result of the `emulator:locate` file picker (same contract as the old
 *  per-emulator locate results). */
export interface LocateEmulatorResult {
  ok: boolean
  path?: string
  error?: string
}

// ── BizHawk ─────────────────────────────────────────────────────────────────

/** One chained world-map → sub-room warp for `bizhawk.loadLevel`. After the
 *  picked translevel boots, the supervisor walks N of these in order (a deep
 *  sub-room may be reachable only by chaining several). All fields are 0..255. */
export interface BizhawkWarp {
  destLevelRecordId: number
  destX: number
  destY: number
  entranceType: number
}

/** Items to pre-load into Yoshi's egg-trail inventory when Test Level boots a
 *  level. The trail caps at 6 items (eggs + keys share the slots), so
 *  `eggs + keys` must be ≤ 6; `{ eggs: 0, keys: 0 }` is empty (a vanilla boot).
 *  The supervisor maps the counts to concrete NorSpr sprite IDs (green egg /
 *  carryable key) and the Lua harness seeds them via the between-level
 *  egg-inventory snapshot the level loader restores on entry. */
export interface TestInventory {
  /** Green eggs trailing Yoshi (0..6). */
  eggs: number
  /** Carryable keys on the trail (0..6). `eggs + keys` ≤ 6. */
  keys: number
}

/** `bizhawk.captureAt` result — a PNG screenshot of the emulator frame plus the
 *  supervisor's reply line. */
export interface CaptureAtResult {
  png: Uint8Array
  message: string
}

/** `bizhawk.applyPaletteLive` result. The draft is written into the CURRENT
 *  screen's CGRAM (the only thing we can change live — the master palette blob is
 *  in read-only ROM, so there's no cross-screen persistence; re-sync per screen). */
export interface PaletteLiveResult {
  /** False only when the emulator isn't running (the sync no-ops without booting). */
  applied: boolean
  /** The live screen we wrote to (classified from the game mode), or null when the
   *  current screen isn't one we recognise (boss / bonus / credits or a load/fade
   *  transition) — then nothing was written. */
  scene?: 'level' | 'world-map' | 'title' | 'story-cutscene' | 'storybook' | 'boot' | null
  /** Palette bytes written to the current screen's CGRAM (0 when nothing mapped). */
  bytesWritten?: number
  /** The live CurrentGameMode ($0118) byte at sync time. Present whenever the
   *  emulator was read (even when `scene` is null), so an unrecognized screen can
   *  be reported by its game mode. Undefined only when WRAM couldn't be read. */
  gamemode?: number
  /** When `scene` is null, a short reason the live screen couldn't be mapped
   *  (out-of-range world, palette-load throw, unmapped game mode). For the sync
   *  error message. */
  detail?: string
}

// ── Projects ────────────────────────────────────────────────────────────────

export interface ProjectSummary {
  /** Folder name under userData/projects; stable id, equals `name` (rename
   *  moves the folder, keeping them in sync). */
  id: string
  /** Display name; identical to `id`. */
  name: string
  /** ISO timestamps. */
  createdAt: string
  modifiedAt: string
  /** RomVersion + cart MD5 of the base extraction this project is bound to —
   *  stamped at create (or lazily on first save). Lets us refuse saving an
   *  overlay against a mismatched base. */
  romVersion?: string
  cartMd5?: string
  /** Hex level record ids the user has migrated into free-space regions (e.g.
   *  `["0x7D"]`). Both the level's tracked obj/spr blobs relocate; the region is
   *  auto-assigned first-fit. Empty/absent = none. */
  relocations?: string[]
  /** Hex level record ids the user has de-coupled (biased-sprite levels `0x19`/
   *  `0xCB`) — materialise their own sprite blob + repoint, freeing their
   *  partner to migrate. Empty/absent = none. */
  decoupled?: string[]
  /** Hex record ids of NEW-SLOT levels (`0xDA`/`0xDB` — base sentinel rows)
   *  given real data by a ROM import: their overlay blobs place into free
   *  regions and their `Ptrs:` row repoints at build. Empty/absent = none. */
  newSlots?: string[]
  /** Hex record ids of vanilla levels REMOVED from the game: at build their
   *  `Ptrs:` row repoints at the 1-byte sentinels and their owned blobs are
   *  deleted (pool boundary reclaim frees the bytes); their world-map slots
   *  were taken off the entrance tables when the removal was made.
   *  Empty/absent = none. */
  removedLevels?: string[]
}

/** The active project's free-space migration + de-couple state (both lists, so
 *  the UI refreshes the Banks panel after any toggle). Hex level ids. */
export interface RelocationState {
  relocations: string[]
  decoupled: string[]
}

/** A project plus its overlay-changed files (workRoot-relative paths). */
export interface ProjectInfo extends ProjectSummary {
  files: string[]
  /** Bound to a different cart than is currently extracted — saving blocked. */
  baseMismatch: boolean
}

export type ProjectExportResult =
  | { ok: true; savedPath: string }
  | { ok: false; canceled: true }
  | { ok: false; error: string }

export type ProjectRenameResult =
  | { ok: true; project: ProjectSummary }
  | { ok: false; error: string }

export type ProjectDeleteResult =
  | { ok: true; current: ProjectSummary }
  | { ok: false; error: string }

export interface RenameProjectArgs {
  id: string
  newName: string
}

// ── Outdated-overlay checker ─────────────────────────────────────────────────
// A project stores edits as a sparse overlay of full `.asm` file copies with
// `;@editable:<id>` regions spliced in. When the editor's base `.asm` later
// changes (code fixed outside the regions, or a new region added — e.g. the
// message-pointer table), the overlay's frozen copy drifts. The checker, on
// project launch, re-splices each genuinely-edited region onto the fresh base
// and offers a per-file upgrade (backup first). See src/main/overlay-upgrade.ts.

/** One overlay `.asm` file that has drifted from the current base. Region ids
 *  are the `;@editable:<id>` marker ids in that file. */
export interface OverlayDriftFile {
  /** workRoot-relative POSIX path, e.g. 'yi/SuperFX/Banks/Bank51.asm'. */
  file: string
  /** Regions whose content you actually changed — the upgrade keeps your edits. */
  editsPreserved: string[]
  /** Regions the base added after this overlay was written — the upgrade adopts them. */
  regionsAdded: string[]
  /** Regions removed from the base — your edits to them can't be carried over. */
  regionsDropped: string[]
}

/** Result of scanning a project's overlay `.asm` files for drift. */
export interface OverlayDriftReport {
  /** Drifted files (empty ⇒ the project is up to date). */
  files: OverlayDriftFile[]
}

export type ProjectBackupResult =
  | { ok: true; project: ProjectSummary }
  | { ok: false; error: string }

/** Result of upgrading the requested overlay files. `upgraded` lists the files
 *  actually rewritten (a no-drift or skipped file is omitted). */
export type OverlayUpgradeResult =
  | { ok: true; upgraded: string[] }
  | { ok: false; error: string; upgraded: string[] }

// ── Render requests ─────────────────────────────────────────────────────────

/** Level-header fields fed to the engine renderers. */
export interface RenderHeaderRequest {
  bgColor: number
  bg1Tileset: number
  bg2Tileset: number
  bg3Tileset: number
  spriteTileset: number
  bg1Palette: number
  bg2Palette: number
  bg3Palette: number
  spritePalette: number
  yoshiColor: number
  isWorld6: boolean
  /** header[10] LevelHeaderAnimationTileset. Selects which per-tileset
   *  animated-tile handler runs during init_tileset_animation. Optional;
   *  defaults to 0 (no per-tileset animation). */
  animationTileset?: number
  /** header[9] LevelMode. Read by some animation handlers (e.g. handler $06
   *  switches VRAM target on mode $0A boss arena). Optional; defaults to 0. */
  levelMode?: number
  /** header[11] LevelHeaderAnimationPalette. Indexes `DATA_animation_palette_ptr`
   *  (the per-frame palette-cycle handler). Used by the BG3 gfx export to flag
   *  when BG3's palette colors are animated (so the exported colors are one
   *  frame of a cycle). Optional; defaults to 0 (no per-frame palette animation). */
  animationPalette?: number
  /** Optional six-file row for the sprite tileset editor's live preview. */
  spritesetOverride?: number[]
}

export interface RenderMap16Args {
  header: RenderHeaderRequest
  firstId?: number
  cellCount?: number
  cellsPerRow?: number
}

/** Named VRAM region for the Tiles panel inspector. `custom` lets callers pass
 *  raw offsets for things like the animated-tile slot inspector. */
export type RenderVramRegion =
  | 'all'
  | 'bg1'
  | 'bg2'
  | 'bg3'
  | 'sprite'
  | { kind: 'custom'; vramByteOffset: number; bpp: 2 | 4; tileCount?: number }

export interface RenderVramArgs {
  header: RenderHeaderRequest
  /** Region selector; default 'all' = full VRAM as 4bpp. */
  region?: RenderVramRegion
  paletteRow?: number
  tileCount?: number
  cellsPerRow?: number
}

export interface RenderGfxFilesArgs {
  header: RenderHeaderRequest
  cellsPerRow?: number
  /** Sprite palette row (0..7 = CGRAM rows 8..15). Default 0. */
  spritePaletteRow?: number
}

/** Request to fit a level's placed sprites into the six slots of one editable
 *  sprite tileset row. `files` is the current (possibly unsaved) slot mapping. */
export interface FitSpritesetFilesRequest {
  spriteNums: number[]
  spriteTileset: number
  files: number[]
  /** Per-sprite ordered graphics-file lists sourced from sprite metadata. */
  spriteFileRequirements?: Array<{ spriteNum: number; files: number[] }>
}

export interface FitSpritesetFilesResult {
  /** Slot-preserving six-file mapping after satisfying the level's needs. */
  files: number[]
  /** Distinct variable graphics files required by the placed sprites. */
  requiredFiles: number[]
  /** Requirements that cannot fit in the six-slot mapping. */
  overflowFiles: number[]
  /** Ordered multi-slot groups that conflict with locked slot assignments. */
  sequenceConflicts: number[]
}

// ── Render results ──────────────────────────────────────────────────────────

export interface RenderImage {
  /** RGBA8888 byte sequence (length = width*height*4). */
  rgba: Uint8Array
  width: number
  height: number
}

/** A rendered preview of one special markup glyph (button icon / arrow / star /
 *  …), for the Message-Text markup keyboard. `dataUrl` is a PNG of the glyph's
 *  1bpp font cell(s), white-on-transparent. Keyed by its markup `token`. */
export interface MessageGlyphPreview {
  token: string
  dataUrl: string
}

export interface DecodedLevelLayout {
  /** 32-KB Map16 ID buffer (cart `$7F:8000`). Indexed by
   *  `(lru_page << 9) + (cell_y << 5) + cell_x * 2`. */
  levelDataBuffer: Uint8Array
  /** Per-screen page mapping; sentinel $80 = unallocated. */
  screenPageMap: Uint8Array
  pageCount: number
  objectsParsed: number
  unregisteredObjects: number
  exitsParsed: number
  aborted: boolean
  overflowed: boolean
  source: { objectFile: string }
}

/** `render:levelTileUsage` result — the level's distinct Map16 blocks (usage +
 *  coverage + palette, from `levelMap16Usage`) plus a composite thumbnail of
 *  those blocks. `image` cells are row-major in `blocks` order at `cellPx` per
 *  cell, `cellsPerRow` wide — so the panel positions each block's badges from
 *  its index. */
export interface LevelTileUsage extends LevelMap16Usage {
  image: RenderImage
  cellsPerRow: number
  /** Pixel size of one Map16 cell in `image` (16). */
  cellPx: number
  /** CGRAM palette rows (0–7) the level's BG2 tilemap references (blank filler
   *  excluded). Sibling of the inherited `paletteRowsUsed` (BG1). */
  bg2PaletteRowsUsed: number[]
  /** CGRAM palette rows (0–7) the level's BG3 tilemap references; empty when the
   *  cart hides BG3 or only the empty-tile pattern is loaded. */
  bg3PaletteRowsUsed: number[]
}

/** `render:editablePalette` result — the level's BASE 512-byte CGRAM (no color
 *  edits applied), plus, per CGRAM color index, the palette-blob byte-offset
 *  that backs it (`provenance`; −1 = the interpreter never writes it ⇒ not
 *  editable). The panel applies the live edit DRAFT (held by `usePaletteEditor`)
 *  on top for display; the canvas previews the draft via `paletteOverride`. */
export interface DecodedPalette {
  cgram: Uint8Array
  provenance: Int32Array
}

export interface CollisionRenderResult {
  /** Full-extent collision overlay (4096 × 2048 px). Cells without
   *  collision-worthy metadata render as alpha=0. */
  rgba: Uint8Array
  width: number
  height: number
  /** Number of unique Map16 pages that contributed visible overlay pixels. */
  uniquePagesRendered: number
}

/** Object-drag cell-highlight: the per-cell provenance classes for the dragged
 *  object — or, for a multi-select drag, the whole group (merged in one decode).
 *  `footprint` = a target's own visible cells; `neighbor` = a tile a target
 *  stamped into an adjacent cell; `buried` = a target cell a later non-target
 *  object overdrew; `buriedNeighbor` = both. The renderer paints each a
 *  translucent color; with several targets each cell carries its last writer's
 *  class (what the decode actually renders). */
export type InfluenceClass = 'footprint' | 'neighbor' | 'buried' | 'buriedNeighbor'

export interface DecodedObjectInfluence {
  /** Absolute cells (x 0..255, y 0..127) the target object(s) touched,
   *  classified. Empty when they stamp nothing (no ported handler / command
   *  object). `mid` = the Map16 ID stamped there — lets the editor link a
   *  selected object to its blocks (Tiles "Used" view) + palette rows. */
  cells: { x: number; y: number; cls: InfluenceClass; mid: number }[]
}

/** `render:collisionTable` response — the cart's per-page `bg_type_table`
 *  plus the per-TILE pipe-entry bits (`DATA_0AEBBC`, indexed by a Map16 id's
 *  low byte; meaningful only for pages tagged `pipe-mouth`). Both cart-static.
 *  The bits let the renderer tell player-enterable mouth tiles (low-nibble
 *  direction bits set — a tile-driven screen exit) apart from plain tagged
 *  pipe terrain; see data/exit-triggers.ts for the mechanism. */
export interface CollisionTableResult {
  table: CollisionEntry[]
  pipeEntryBits: Uint8Array
}

/** `render:objectCells` response — per-object drawn-tile footprints for the
 *  editor's drawn-tiles hit-testing. `footprints[i]` = the absolute cell indices
 *  (`y * 256 + x`, 0..32767) that the object at stream index `i` in the request's
 *  `override.objects` stamped a tile into, INCLUDING cells later overwritten by a
 *  higher object (so a click can cycle through buried objects). Dense over the
 *  object list — an object that stamps nothing (command object / unported
 *  handler) gets an empty array and the editor falls back to its bounding box.
 *  The request is a plain `LevelRenderRequest` (levelRecordId + override). */
export interface ObjectCellsResponse {
  footprints: number[][]
}

/** `render:objectInfluence` request — decode `override` (the level with the
 *  dragged object(s) at their pending position) recording provenance for the
 *  objects at `targetIndices` in `override.objects` (one index for a single
 *  drag; the whole group for a multi-select drag). */
export interface ObjectInfluenceRequest {
  levelRecordId: number
  override: LevelData
  targetIndices: number[]
}

/** Token identifying the level state a layer render represents (Tier 2
 *  incremental re-render). Opaque to the renderer — it's main's
 *  decode content key. The renderer echoes the token of whatever its backing
 *  canvas currently shows back as `baseToken` on its next request, so main can
 *  diff against the EXACT state the canvas reflects (race-safe: a dropped /
 *  cancelled response never advances the renderer's token, so the next request
 *  still diffs from the right base — or falls back to a full render). */
export type LayerStateToken = string

/** A per-level layer render response: a FULL bitmap the renderer repaints its
 *  backing canvas with (first load / level / tileset / changer change, no
 *  usable base, or a too-large diff), or a sparse PATCH of only the changed
 *  cells it overwrites onto the existing backing canvas. `token` labels the
 *  state this response brings the canvas to. */
export type Bg1LayerResponse =
  | { mode: 'full'; token: LayerStateToken; full: Bg1RenderResult }
  | { mode: 'patch'; token: LayerStateToken; patch: LayerCellPatch }

export type CollisionLayerResponse =
  | { mode: 'full'; token: LayerStateToken; full: CollisionRenderResult }
  | { mode: 'patch'; token: LayerStateToken; patch: LayerCellPatch }

/** Sprite-layer render response (Tier 2 incremental, same model as bg1): a FULL
 *  RGBA the renderer repaints its backing canvas with, or a sparse PATCH of only
 *  the 16×16 cells whose composited sprite pixels changed. `bounds` (per-num cel
 *  click area / selection box) is carried in BOTH modes — it's cheap and lets a
 *  newly-placed sprite num get a correct hit-box without waiting for a full. */
export type SpriteLayerResponse =
  | { mode: 'full'; token: LayerStateToken; bounds: SpriteCelBounds[]; full: Bg1RenderResult }
  | { mode: 'patch'; token: LayerStateToken; bounds: SpriteCelBounds[]; patch: LayerCellPatch }

export interface BgLayersResult {
  /** BG2/BG3 BACKGROUND planes (priority-0 tiles), drawn behind BG1. */
  bg2: RenderImage
  bg3: RenderImage
  /** BG2/BG3 FOREGROUND planes (priority-1 tiles) drawn ABOVE BG1 (source-over),
   *  or `null` when the layer has no foreground tiles (the common case → no
   *  buffer shipped). The cart's per-tile priority bit puts these tiles in front
   *  of BG1 (e.g. 1-1's foreground flowers). Required-but-nullable: always
   *  present in the contract so the canvas + gates can't silently drop it. */
  bg2Front: RenderImage | null
  bg3Front: RenderImage | null
  /** BG3 MID plane (priority-1 water band) on BG3 screen-designation levels
   *  (tileset `$20`/`$22`): drawn IN FRONT of BG2 but BEHIND BG1. `null` on every
   *  other level. Required-but-nullable — the canvas draws it between BG2 and BG1. */
  bg3Mid: RenderImage | null
  /** Per-level backdrop. Solid form = CSS hex (CGRAM[0], header < $10).
   *  Gradient form = 1×2048 RGBA strip tiled horizontally (header >= $10,
   *  the cart's 24-stop atmospheric gradient). */
  backdrop:
    | { kind: 'solid'; css: string }
    | {
        kind: 'gradient'
        rgba: Uint8Array
        width: number
        height: number
        /** The 24 effective BGR-15 keyframes (bottom→top) the gradient was built
         *  from — for the Camera Preview's screen-relative re-banding. */
        stops: number[]
      }
  levelMode: number
  /** Per-layer approximate-color-math compositing descriptors (visibility +
   *  blend + draw role) derived from the level mode's PPU registers. YI puts
   *  BG2/BG3 on the subscreen + composites via color math for most modes, so
   *  these honour main ∪ sub membership — not just the main-screen TM bit. See
   *  `composeBgLayers` (snes-framework/scripts/engine/bg-layers-compose.ts). */
  bg2Layer: BgLayerDescriptor
  bg3Layer: BgLayerDescriptor
  regs: {
    bg2TilemapAddr: number
    bg3TilemapAddr: number
    bg2CharAddr: number
    bg3CharAddr: number
  }
  /** BG2/BG3 parallax scroll rates (raw 8.8 words from the cart rate tables at
   *  BGScrollSetting) — drives the Camera Preview's parallax offsets. */
  parallax: {
    bg2X: number
    bg2Y: number
    bg3X: number
    bg3Y: number
  }
}

/** Per-level render request. `override` lets the renderer ship a mutated
 *  `LevelData` (live editor preview) instead of having main re-read the
 *  on-disk `.bin`. */
export interface LevelRenderRequest {
  levelRecordId: number
  override?: LevelData
  /** Pending master-palette color edits (the `usePaletteEditor` draft) to apply
   *  to CGRAM before rendering — the live in-editor preview of unsaved palette
   *  edits (the analog of `override` for level data). Applied via the per-entry
   *  provenance offset. Absent / empty ⇒ base palette. `render:cgram`,
   *  `bg1Layer`, `spriteLayer`, `bgLayers` honour it. */
  paletteOverride?: PaletteEdit[]
  /** Pending backdrop-gradient stops (24 BGR-15 colors = BASE ⊕ the
   *  `useGradientEditor` draft for THIS level's gradient table) to use in place of
   *  the ROM-read gradient — the live in-editor preview of unsaved gradient edits.
   *  Only `render:bgLayers` honours it (the backdrop layer); absent / wrong length
   *  / a solid-backdrop level ⇒ the ROM gradient. */
  gradientOverride?: number[] | null
  /** `render:bg1Layer` / `render:collisionLayer` / `render:spriteLayer` (Tier 2
   *  incremental re-render): the `token` of the state the renderer's backing canvas
   *  for this layer currently shows. Main diffs the new decode against that base's
   *  resolved-cell grid (bg1/collision) or content-signature grid (sprites) and
   *  returns a sparse PATCH; absent / unknown / a context change ⇒ a FULL render.
   *  Other handlers ignore it. */
  baseToken?: LayerStateToken
  /** Override the decode's PRNG seed (the "Refresh RNG" editor action) — re-rolls
   *  the cosmetic random-tile variants the cart picks via its HV-counter PRNG (we
   *  port it as a 16-bit LFSR). Absent ⇒ the default deterministic seed (0xACE1).
   *  `bg1Layer` / `collisionLayer` (and any other decode-backed handler) honour
   *  it; the seed-independent layers (`spriteLayer`, `bgLayers`) ignore it. */
  prngSeed?: number
  // (The sprite cel-format gate, settled palette row (SP4) and rest frame (SP3) are asm-fixed
  //  facts the engine now owns directly — sprite-render-facts.ts — so they're no longer sent.)
}

// ── Entity render-validity (picker filter) ──────────────────────────────────
// Would a picker entry render correctly in-game under the current level's
// header? Objects are probed main-side (decode alone + VRAM coverage — see
// snes-framework entity-render-validity.ts, model lessons in its header);
// sprites are a renderer-local set inclusion over obj-metadata
// `spritesetFiles`, fed by the result's `spritesetFiles`.

/** One picker-catalog candidate to probe: a std/ext object id plus its
 *  metadata default size (the synthetic probe level places it alone at that
 *  size). The catalog is renderer-owned (obj-metadata), so candidates ride
 *  the request instead of main importing renderer data. */
export interface EntityValidityCandidate {
  kind: 'std' | 'ext'
  id: number
  w: number
  h: number
}

/** `render:entityRenderValidity` request (the unified picker-catalog pass).
 *  `override` mirrors `LevelRenderRequest` (live header edits are honoured).
 *  `candidates` are the std/ext objects to verdict. `spriteNums`, when present,
 *  is the full sprite catalog: the handler warms the picker's object AND sprite
 *  thumbnail caches from the same decodes it ran for the verdicts (so the picker
 *  opens warm). Omit it for a verdicts-only run. */
export interface EntityValidityRequest {
  levelRecordId: number
  override?: LevelData
  candidates: EntityValidityCandidate[]
  spriteNums?: number[]
}

/** `render:entityRenderValidity` result. `objects`/`extended` are keyed by hex
 *  id (`"0x4A"` — the Record hex-key rule). `spritesetFiles` is the level's 6
 *  variable sprite-gfx file ids as hex strings (the same format as
 *  obj-metadata's `spritesetFiles`), so the sprite-side check stays a
 *  synchronous renderer-local set inclusion. `mode7` ⇒ PPU mode-7 arena
 *  (levelMode $09): no normal BG1 rendering — the verdict maps are empty and
 *  the picker must not gate objects on them. */
export interface EntityRenderValidity {
  objects: Record<string, ObjectRenderVerdict>
  extended: Record<string, ObjectRenderVerdict>
  spritesetFiles: string[]
  mode7: boolean
}

/** `render:pickerThumbnails` request — per-catalog-entry bitmaps under this
 *  level's header (§B5 picker thumbnails). One tab per call: pass `candidates`
 *  for the objects tab, or `spriteNums` for the sprites tab. `override` mirrors
 *  LevelRenderRequest. (The cel-format gate / settled palette / rest frame are
 *  engine-owned asm-fixed facts now — sprite-render-facts.ts — not sent.) */
export interface PickerThumbnailsRequest {
  levelRecordId: number
  override?: LevelData
  candidates?: EntityValidityCandidate[]
  spriteNums?: number[]
}

/** `render:pickerThumbnails` result — hex-id-keyed bitmaps; an ABSENT key
 *  means no faithful bitmap exists (object stamps nothing / mode-7, or a
 *  glyph-tier sprite) and the picker keeps the text-only row. */
export interface PickerThumbnails {
  objects: Record<string, RenderImage>
  extended: Record<string, RenderImage>
  sprites: Record<string, RenderImage>
}

/** A paintable tileset (has fit-metadata): numeric BG1 tileset + human label.
 *  Populates the paint panel's tileset selector. */
export interface FitTileset {
  tileset: number
  name: string
}

/** Result of "fit the sprite tileset to a level's sprites" (`render:fitSpriteset`):
 *  the best-covering stock spriteset id for `header[7]`, plus coverage. */
export interface FitSpritesetResult {
  /** Chosen stock spriteset id (0x00..0x7F) — set as header field 7. */
  spriteTileset: number
  /** Placed-sprite instances whose gfx file the chosen spriteset loads. */
  servedInstances: number
  /** Placed-sprite instances that need a variable gfx file at all. */
  gatedInstances: number
  /** Required gfx file ids the chosen spriteset still can't load (non-empty ⇒
   *  some sprites will render wrong: >6 distinct files, or no stock set fits). */
  missingFiles: number[]
}

/** The Level Header panel's per-level guide data (`render:headerGuide`): which
 *  shipped levels use each header value, plus the one per-level fact the panel's
 *  palette swatches need. */
export interface HeaderGuide {
  usage: HeaderUsage
  /** World-6 levels (sub-rooms included) load BG1 palettes from the dark table,
   *  so the BG1-palette swatch reads the catalog's `bg1-dark` group. */
  isWorld6: boolean
}

/** A painted height corner: a target surface row at a cell-corner column. */
export interface PaintCorner {
  col: number
  row: number
}

/** render:fitSurface — forward fit of a painted height curve to std objects. The
 *  fitter interpolates the slope lines between corners, decomposes each run into a
 *  representable staircase, and returns the std objects that draw it. */
export interface FitSurfaceRequest {
  /** The level being edited — the fallback base when `tileset` has no metadata. */
  levelRecordId: number
  /** Selected paint tileset (the paint panel). Picks the object palette + the
   *  representative base level used for footprint probing. */
  tileset: number
  /** Painted corners (cell-corner columns + rows); order-independent. */
  corners: PaintCorner[]
  /** Row the fitted objects fill down to (the solid body depth under the surface). */
  baseline: number
}

/** Debug object/sprite finder: which index to search. */
export type FindInstanceKind = 'sprite' | 'std' | 'ext'

/** One match from the debug instance finder — a level + cell position where the
 *  searched id appears (base-cart index data). */
export interface ObjectInstance {
  /** Data-record level id (the value `loadLevel`/navigation use). */
  levelRecordId: number
  /** Cell coords (16px units), matching the level loader's object/sprite x/y. */
  x: number
  y: number
  /** Byte offset of the record in its stream (for display/disambiguation). */
  offset: number
}

/** Result of resetting a level — deletes its overlay `.bin`(s) so it reloads
 *  from the pristine base cart. `removed` is true when an overlay actually
 *  existed (→ the built ROM is now stale and needs a rebuild). */
export type ResetLevelResult =
  | { ok: true; removed: boolean }
  | { ok: false; error: string }

/** Result of a cross-level warp-exit destination edit (the incoming-marker
 *  drag, plan §A8 #8.5). On success the source level's overlay `.bin`(s) were
 *  rewritten (auto-saved) → the built ROM is stale and needs a rebuild. */
export type SetExitDestResult = { ok: true } | { ok: false; error: string }

/** Result of a cross-level warp-exit ENTRANCE-type edit (the incoming-marker's
 *  Entrance dropdown). Same auto-save semantics as `SetExitDestResult` — on
 *  success the source level's overlay was rewritten and the built ROM is stale. */
export type SetExitEntranceResult = { ok: true } | { ok: false; error: string }

/** Result of saving an edited graphics blob (re-encode + overlay write). `file`
 *  is the overlay path written (relative to `assets/yi`). On success the built
 *  ROM is stale and needs a rebuild (gfx edits don't render live). */
export type SaveGfxEditResult =
  | { ok: true; file: string }
  | { ok: false; error: string }

/** Result of discarding a saved graphics edit. `removed` is true when an overlay
 *  blob actually existed (→ the built ROM is now stale). */
export type ResetGfxEditResult = { ok: boolean; removed?: boolean; error?: string }

/** What KIND of data an overlay-edited graphics file holds — declared by the editing
 *  pipeline that wrote it (NOT inferred at read time), so the change summary is exact:
 *    `chr`     — 8×8 CHR pixel tiles (a tileset / sprite / HUD sheet). Unit = a tile.
 *    `tilemap` — 2-byte placement words (which tile + flip + palette per cell). Unit = a cell.
 *    `raw`     — uncompressed `.bin` bytes (animation CHR, chunky icon/scenery banks). Unit = a byte. */
export type GfxEditKind = 'chr' | 'tilemap' | 'raw'

/** The exact change an overlay-edited graphics file carries vs the pristine base — computed
 *  by the editing pipeline at write time (the `saveGfxEdit` / `saveRawChrEdit` chokepoint
 *  diffs the new blob against the base in `unitBytes` strides), so the "Changed graphics"
 *  inventory reports a real count rather than guessing. Absent on edits made before this was
 *  tracked (those fall back to no change detail). */
export interface GfxEditChange {
  kind: GfxEditKind
  /** Units (per {@link kind}) that differ from base. */
  changedUnits: number
  /** Total units in the file (so the UI can show "N of M"). */
  totalUnits: number
  /** The diff stride that defines a unit (CHR tile = 16/32, tilemap word = 2, raw = 1). */
  unitBytes: number
  /** What the file maps to, supplied by the writing pipeline when it knows (e.g. "World map
   *  terrain (world 0, BG1)") — the authoritative source for files `gfxFileRole` can't classify
   *  from level data (per-world tilemaps, BG2/BG3 tilemap files). Folded into the "Maps to" detail. */
  role?: string
}

/** One overlay-edited graphics file in the active project (the "Changed graphics"
 *  list / per-file reset). `file` is the overlay path relative to `assets/yi` —
 *  the reset target. */
export interface GfxEditEntry {
  file: string
  /** Human label (e.g. "Gfx file 0x38 (LZ2)" or an animation-CHR description). */
  label: string
  /** A compressed gfx blob vs the shared raw animation CHR. */
  kind: 'compressed' | 'raw-chr'
  bytes: number
  /** The exact change vs base (tiles repainted / cells re-placed / bytes changed), recorded
   *  by the pipeline that wrote the edit. Absent for edits that predate change tracking. */
  change?: GfxEditChange
}

/** What a graphics file maps back to — the role(s) it's loaded as across the cart
 *  (e.g. "BG1 tileset", "Sprite sheet", "Title screen — logo"). The expandable
 *  detail for the "Changed graphics" list. Empty when it can't be classified. */
export interface GfxFileRole {
  roles: string[]
}

/** A Map16 sub-tile descriptor — one 8×8 quadrant of a Map16 block (the structured
 *  Map16 editor's unit). Structurally the engine `Map16SubTile`. */
export interface Map16SubTileEdit {
  /** 10-bit tile index into BG1 VRAM (relative to the BG1 char base). */
  tileIndex: number
  /** BG palette row 0..7. */
  paletteRow: number
  hflip: boolean
  vflip: boolean
  priority: boolean
}

/** Result of rendering a Map16 block to a 16×16 bitmap (the editor's live preview). */
export interface Map16BlockPreview {
  rgba: Uint8Array
  width: number
  height: number
}

/** Options for exporting graphics PNGs (the Graphics panel). All optional. */
/** Which sub-track(s) of the graphics export to write. `metasprites` includes the
 *  GSU glyphs; `worldmap` covers the overworld map char sheets + world-map / level
 *  icons + terrain / ground; `systemscreens` covers the boot / title / storybook
 *  char sheets + the title logo / island / scenery + storybook scene. (`worldmap` +
 *  `systemscreens` are the two halves of what used to be a single `screens` track.) */
export type GfxExportTrack = 'metasprites' | 'worldmap' | 'systemscreens' | 'bosses' | 'fonts' | 'yychr'

export interface ExportGfxOptions {
  /** Limit the export to these tracks. */
  tracks?: GfxExportTrack[]
  /** `aseprite` writes the assembled screens / metasprites as indexed Aseprite
   *  projects instead of PNGs. The title island's Aseprite export is a COMBINED
   *  tilemap: one file edits pixels, placement, AND added tiles together (assumes
   *  Manual tileset mode — see gfx-png-import.ts). `m1te2` (World Map track only)
   *  writes the overworld (one `.M1` per world, BG1+BG2+BG3) + a combined icons
   *  `.M1` (all per-level icons in level order + marker + castle) as M1TE2 sessions
   *  instead of the PNG/Aseprite map outputs. Default `png`. */
  format?: 'png' | 'aseprite' | 'm1te2'
  /** Sprite id → friendly name; NAMES the metasprite PNGs (does not limit them). */
  spriteNames?: Record<number, string>
}

/** Result of exporting the current level's graphics to PNGs (the Graphics panel).
 *  `canceled` when the folder dialog was dismissed. */
export type ExportGfxResult =
  | { ok: true; count: number; dir: string }
  | { ok: false; error: string }
  | { canceled: true }

// ── BG region export/import (src/main/bg-region-io.ts) ──────────────────────

/** Which BG layer a region export targets. */
export type BgRegionLayer = 1 | 2 | 3

/** Export file format for a region. `png` = the flat sheet (pixels). `aseprite` = the
 *  **8×8-CHR pixel** tilemap project (the foundational pixel unit — one Aseprite tile =
 *  one 8×8 CHR, so the cart's CHR sharing is visible; all layers). `aseprite-layout` =
 *  the **16×16-WORD placement** tilemap for BG2/BG3 only (rearrange which tile goes where;
 *  8×8 placement is impossible in 16×16 tile mode — see docs/graphics-editing). BG1
 *  has no static tilemap placement (that's the level editor), so it rejects
 *  `aseprite-layout`. `m1te2` = an M1TE2 `.M1` session file (any BG layer) bundling the
 *  layer's tilemap + CHR + palette for editing in M1TE2 — one `.M1` for the whole layer
 *  (M1TE2 v2 holds up to 64×64). Round-trips (CHR pixels + tilemap words + palette). */
export type BgRegionFormat = 'png' | 'aseprite' | 'aseprite-layout' | 'm1te2'

/** A rectangle of BG1 level cells (16×16 px each), in absolute level coords.
 *  Ignored for BG2/BG3 (the whole tilemap is exported). */
export interface BgRegionRect {
  col0: number
  row0: number
  cols: number
  rows: number
}

/** Renderer → main args for a region export (header is passed separately). */
export interface BgRegionExportArgs {
  layer: BgRegionLayer
  /** Required for BG1 (the selected level rectangle); ignored for BG2/BG3. */
  rect?: BgRegionRect
  /** The loaded level — its decode backs the BG1 positioned grid + its header
   *  colors every layer. */
  level: LevelData
  /** Output format. Defaults to `png`; `aseprite` = 8×8 pixel tilemap; `aseprite-layout`
   *  = 16×16-word placement (BG2/BG3 only). */
  format?: BgRegionFormat
}

export type BgRegionExportResult =
  | { ok: true; file: string; cells: number; dir: string; /** Non-fatal notice (e.g. a BG1 M1TE area cropped to 16×16). */ warning?: string }
  | { ok: false; error: string }
  | { canceled: true }

/** An exported `.M1` session file in a tracked export folder, with its BG layer
 *  parsed from the filename (`bg2-region*.M1` → 2) — for the Graphics panel's list
 *  of clickable "open in M1TE" entries under each folder. */
export interface M1ExportFile {
  file: string
  layer: 1 | 2 | 3
}

/** Per-region detail line for the import log. */
export interface RegionImportLogEntry {
  file: string
  layer: BgRegionLayer
  source: 'png' | 'aseprite' | 'm1te2'
  /** Tile edits sliced from this region. */
  tiles: number
  /** Opaque pixels whose color was in no slot of their cell's palette row. */
  mismatches: number
  conflicts: number
}

export type BgRegionImportResult =
  | {
      ok: true
      dir: string
      applied: number
      /** Tilemap WORDS rewritten by the index-based placement diff (BG2/BG3 cells whose
       *  Aseprite tile-index / flip changed — `diffBgRegionPlacement`, NOT a pixel compare).
       *  Counted apart from `applied` so a placement-only import still marks the build dirty. */
      repositioned: number
      conflicts: number
      regions: number
      mismatches: number
      /** Palette colors written back to the master palette blob. */
      paletteChanged: number
      perRegion: RegionImportLogEntry[]
      log: string[]
      errors: string[]
      /** Advisory notices (shown amber), e.g. the export was written by a newer shiny-egg. */
      warnings: string[]
    }
  | { ok: false; error: string }
  | { canceled: true }

/** Result of the unified "import this folder" — auto-detects the all-graphics PNG
 *  manifest AND any BG-region files, runs both, and merges into one log. */
export type ImportGraphicsResult =
  | {
      ok: true
      dir: string
      /** Files (gfx + palette) changed — drives the build-dirty mark. */
      changed: number
      /** Master-palette colors written back (e.g. a recolor imported from M1TE / a
       *  swatch). Non-zero ⇒ the renderer reloads its palette draft so the live preview
       *  reflects the import (the edits were persisted behind the edit-session's back). */
      paletteChanged: number
      /** Pre-formatted log lines for display (gfx counts + region log). */
      log: string[]
      /** Hard failures — a file couldn't be imported. Shown red. */
      errors: string[]
      /** Advisory side-effect notices: the import succeeded, but an edit reached
       *  data shared with other sprites / levels / worlds (the master palette blob,
       *  shared CHR tiles/glyphs, the all-worlds map icons). Shown amber, not red. */
      warnings: string[]
    }
  | { ok: false; error: string }
  | { canceled: true }

// ── Vanilla-level removal (src/main/level-removal.ts) ───────────────────────

/** A requested record a removal refused, with the human-readable why. */
export interface RemovalBlocked {
  recordId: number
  reason: string
}

/** Dry-run impact of removing a set of records — drives the confirm dialog. */
export interface RemovalPreview {
  ok: true
  /** Records that will actually be removed (validated subset of the request). */
  recordIds: number[]
  blocked: RemovalBlocked[]
  /** World-map slots that will be marked unused (main + midway index words). */
  translevels: number[]
  /** Kept entrance records whose unlock will be redirected at their own slot. */
  unlockRewires: number
  /** Bytes the build's pool reclaim frees (0 when no pool map yet). */
  freedBytes: number
  /** Owned bytes that stay resident (shared slices / non-reclaimable pools). */
  residualBytes: number
  /** Warp/minibattle exits in KEPT levels pointing into a removed record —
   *  they'd land on the empty sentinel, so the dialog warns about them. */
  incomingWarps: { sourceRecordId: number; destRecordId: number; screenIndex: number }[]
}
export type RemovalPreviewResult = RemovalPreview | { ok: false; error: string }

export type RemoveLevelsResult =
  | { ok: true; removed: number[]; blocked: RemovalBlocked[]; worldMapChanged: boolean }
  | { ok: false; error: string }

/** The "remove all vanilla" candidate set + why the rest are kept. */
export interface RemovableVanillaLevels {
  recordIds: number[]
  /** Kept: have overlay changes (edited / imported), incl. new-slot rooms. */
  keptEdited: number[]
  /** Kept: engine-referenced outside the map/warp flow. */
  keptProtected: number[]
  /** Kept: warp-reachable from an edited or protected level. */
  keptWarpReachable: number[]
}

/** One removed level, for the "Restore levels" modal list. */
export interface RemovedLevelEntry {
  recordId: number
  /** Friendly name (best-effort, from the baked catalog; absent for sub-rooms). */
  name?: string
}

export type RestoreLevelsResult =
  | { ok: true; restored: number[]; worldMapChanged: boolean }
  | { ok: false; error: string }

/** A pointer slot that can host a freshly created level: a REMOVED vanilla
 *  record (its row + base map wiring come back around the new data). The free
 *  sentinel rows (`0xDA`/`0xDB`) are deliberately NOT offered — only existing
 *  level slots are creatable, keeping the slot list to rooms the game already
 *  shipped (the sentinel machinery itself stays: ROM import uses it). */
export interface CreatableSlot {
  recordId: number
  /** The slot's former level name (best-effort; absent for sub-rooms). */
  name?: string
}

export type CreateLevelResult =
  | { ok: true; recordId: number; worldMapChanged: boolean }
  | { ok: false; error: string }

// ── Per-sprite-type computed properties ──────────────────────────────────────
// Read-only, explanatory fields shown in the Properties panel for sprites with
// special behaviour — derived from the sprite + level context, not stored. A
// main-side registry (src/main/sprite-properties.ts) maps sprite num → provider.

/** One computed read-only property row (label + display value). */
export interface SpriteProperty {
  label: string
  value: string
  /** Mouse-over explanation of what the property means / how it's derived. */
  tooltip?: string
}

/** Context for computing a sprite's properties: the sprite (num + cell x/y) plus
 *  the level it's in (record id, and the translevel of the world-map level it's
 *  reached from — some behaviour, e.g. the message box, keys off the translevel). */
export interface SpritePropertiesRequest {
  /** Record id of the loaded level the sprite is in (may be a sub-room). */
  levelRecordId: number | null
  /** Translevel of the world-map level this play context belongs to (the root
   *  level's slot — `CurrentLevelFromMap` persists across sub-room warps). Null
   *  when unresolved. */
  translevelId: number | null
  /** 9-bit sprite num. */
  num: number
  /** Sprite cell X (0..255, 16-px cells). */
  x: number
  /** Sprite cell Y (0..127, 16-px cells). */
  y: number
}

// ── Custom patches (post-build binary patch layer) ──────────────────────────

/** A patch in the active project's local set — toggled on/off per project.
 *  Lightweight: no chunk bytes. */
export interface PatchSummary {
  id: string
  name: string
  description?: string
  /** Source credit shown below the description in the tooltip. */
  attribution?: string
  /** Where it originated: copied from the prepackaged catalog, or imported. */
  source: PatchSource
  romVersionAuthored?: RomVersion
  /** Number of contiguous byte-write chunks (from the current `.ips`). */
  chunkCount: number
  /** Total bytes the patch writes (from the current `.ips`). */
  totalBytes: number
  /** Number of build-time asm edits — distinct ROM write regions in the patch's
   *  asm (`org` / `%patchcode` / `%patchdata` / legacy `freecode`/`freedata`). */
  asmCount: number
  /** Enabled (applied at build) for the active project. */
  enabled: boolean
}

/** A prepackaged (built-in) patch in the editor's catalog — added into a project
 *  on demand (enabled by default once added). */
export interface PrepackagedPatch {
  id: string
  name: string
  /** Group heading for the catalog list (e.g. "Skips and Speedups"). Absent →
   *  grouped under "Other". */
  category?: string
  description?: string
  /** Source credit shown below the description in the tooltip. */
  attribution?: string
  romVersionAuthored?: RomVersion
  chunkCount: number
  totalBytes: number
  /** Number of build-time asm edits — distinct ROM write regions in the patch's
   *  asm (`org` / `%patchcode` / `%patchdata` / legacy `freecode`/`freedata`). */
  asmCount: number
  /** Already copied into the active project. */
  added: boolean
}

/** A resolved chunk in a patch preview — where it lands + how it resolved
 *  against the current build's symbols. No raw bytes. */
export interface PatchPreviewChunk {
  /** Resolved absolute PC offset (label address + delta, else the stored offset). */
  offset: number
  length: number
  resolvedVia: 'label' | 'absolute'
  label?: string
}

/** Preview of applying one patch against the active project's current build —
 *  surfaces label-resolution + any overlaps before a build. */
export interface PatchPreview {
  id: string
  chunks: PatchPreviewChunk[]
  /** Human-readable advisories (unresolved labels, version mismatch, out-of-bounds). */
  warnings: string[]
  /** Byte ranges where this patch overlaps other enabled patches. */
  conflicts: Array<{ offset: number; length: number; patchIds: string[] }>
}

/** Result of importing an `.ips` / `.bps` / `.asm` into the active project.
 *  `notes` carries any conversion advisories (asar `.asm` import rewrites the
 *  source — e.g. `freecode` → the reserved patch pool — and reports what it
 *  changed; `.bps` import reports the diff-vs-cart conversion). */
export type PatchImportResult =
  | { ok: true; patch: PatchSummary; notes?: string[] }
  | { ok: false; error: string }

/** Generic patch-mutation result (enable/disable/reorder/remove). */
export type PatchMutationResult = { ok: true } | { ok: false; error: string }

/** The asm-patch pool size (KB) reserved off the SuperFX free region, plus its UI
 *  bounds. Bigger reserves more room for hand-authored asm; smaller leaves more
 *  free-region space for level-data migration. Only matters when ≥1 asm patch is
 *  enabled (it's carved at build time then). */
export interface PatchPoolSettings {
  /** Current configured size (KB), clamped to [minKB, maxKB] and snapped to stepKB. */
  kb: number
  /** Minimum selectable size (KB). */
  minKB: number
  /** Maximum selectable size (KB). */
  maxKB: number
  /** Selectable increment (KB) — 0.25 (256 B), so fractional sizes are allowed. */
  stepKB: number
}

/** On-disk locations for hand-authoring patches: the framework asm source (look up
 *  labels + addresses) and the active project's build symbol files (the
 *  label→address mapping, regenerated on every build). Absolute paths. */
export interface PatchAuthoringPaths {
  /** The framework asm source tree (`<framework>/yi`). */
  asmDir: string
  /** The active project's build output dir (where its `.sym` lands), or null when
   *  no project is active. */
  symDir: string | null
  /** The project build's symbol files (main + superfx) that currently exist on
   *  disk; empty until the project has been built at least once. */
  symFiles: string[]
}

// ── ROM import (read a modified/built cart back into overlays) ──────────────
// Renderer-facing report for the "import from a third-party ROM" feature. Wraps
// the framework's RomAnalysis (anchors + per-record diff) with app-side context:
// friendly level names + whether the active project already overlays each level.

/** One changed record in the import report: the framework diff plus app context. */
export interface RomImportLevel extends ForeignLevelDiff {
  /** Friendly level name (best-effort, from the base catalog). */
  name?: string
  /** True when the active project ALREADY has an overlay for this level —
   *  importing overwrites the user's edits (the "warnings" the UI surfaces). */
  hasOverlayConflict: boolean
  /** Set when this level's block is RESOLVABLE by a layout toggle: `migrate`
   *  (0x7D — free-space migration gives it a self-contained obj copy) or
   *  `decouple` (0x19/0xCB — materialise their own sprite blob). The dialog's
   *  "unblock imports" option makes such levels selectable and the apply pass
   *  flips the toggle before writing. Absent for genuinely-blocked records
   *  (0x38, 0xBF/0xD0, clobbered slots). */
  unblockAction?: 'migrate' | 'decouple'
  /** A brand-NEW level: this record has no base level data (a sentinel `Ptrs:`
   *  row — `0xDA`/`0xDB`) and the hack put a real level there. Importing writes
   *  the overlay blobs and the build places them in free space + repoints the
   *  row. */
  isNew?: boolean
}

/** Master-palette color changes detected in the foreign cart. */
export interface RomImportPalette {
  /** BGR-15 words that differ from the base blob. */
  changedWords: number
  /** Of those, how many you've already edited in this project (overwrite warning). */
  conflicts: number
}

/** Level-name string changes detected in the foreign cart. */
export interface RomImportNames {
  /** Names that will import (well-formed, line-structure matches the base entry). */
  changed: number
  /** Foreign names skipped — garbage/clobbered, a line-count mismatch, or a slot
   *  with no editable base entry. */
  skipped: number
  /** The changed text doesn't fit the asm region's budget even after growing it
   *  into bank $51's free tail (or it uses an unsupported glyph) — can't apply. */
  overBudget: boolean
  /** The project already has name edits that importing would rebuild over. */
  hasConflict: boolean
  /** Bytes the imported text runs past the vanilla region — claimed from bank
   *  $51's free tail at build time, exactly as the hack did in its own ROM.
   *  0 when it fits the vanilla region. */
  spillBytes: number
  /** Free-tail bytes still available to THIS region after that spill (already net
   *  of relocated level data, the asm-patch pool, and the sibling text region). */
  spillFreeBytes: number
}

/** Message-box text changes detected in the foreign cart. Like {@link RomImportNames}
 *  but with two extra outcomes specific to messages: foreign messages shared across
 *  pointer slots that we import once (`duplicates`), and slots the hack deleted
 *  (pointer `$0000`) that we blank to match (`blanked`). */
export interface RomImportMessages extends RomImportNames {
  /** Shared foreign messages imported once instead of duplicated (dedup fallback,
   *  only when the full import would overflow the message budget even with free
   *  space). */
  duplicates: number
  /** Slots the hack deleted (pointer `$0000`) that we blanked to match its layout. */
  blanked: number
}

/** World-map entrance-table changes detected in the foreign cart. The importer
 *  covers exactly what the world-map editor edits: the main entrance records
 *  (spawn coords, the level a tile plays, progression target) and the midway/
 *  checkpoint records. The translevel→record INDEX tables aren't editable, so a
 *  hack that re-indexed the world map isn't imported (out of scope, like the
 *  level-placement importer's other detect-only diffs). */
export interface RomImportWorldMap {
  /** Main-entrance records whose 4 fields differ from base (spawn / level
   *  remap / progression target). */
  entrances: number
  /** Midway/checkpoint records that differ from base. */
  midway: number
  /** Translevel→record INDEX words remapped (which entrance record a world-map
   *  slot uses — main + midway tables). */
  indexRemaps: number
  /** Foreign index words skipped (address a record our fixed tables lack). */
  indexSkipped: number
  /** The project already has world-map overlay edits importing would layer over. */
  hasConflict: boolean
}

/** Backdrop-gradient stop changes detected in the foreign cart (the 16 BG color
 *  gradients). Like {@link RomImportPalette} but for gradient stops. */
export interface RomImportGradient {
  /** Gradient stops (BGR-15 words) that differ from base. */
  changedStops: number
  /** Of those, how many you've already edited in this project (overwrite warning). */
  conflicts: number
}

/** Per-level Yoshi-color changes detected in the foreign cart
 *  (`DATA_yoshi_level_colors` + the world-map `DATA_map_yoshi_level_colors`: one
 *  color id per translevel slot each). */
export interface RomImportYoshiColors {
  /** Slots (summed over both tables) whose Yoshi color id differs from base. */
  changed: number
  /** Of those, how many you've already edited in this project (overwrite warning). */
  conflicts: number
}

/** Title-screen tilemap PLACEMENT changes detected in the foreign cart — shared
 *  by the title-island (Bank57) and title-logo (Bank0F) tilemaps. */
export interface RomImportTilemap {
  /** Cells whose tile differs from base. */
  changedCells: number
  /** Of those, how many you've already edited in this project (overwrite warning). */
  conflicts: number
}

/** Cutscene glyph-line text changes (intro story / ending text) detected in the
 *  foreign cart. Mirrors {@link RomImportNames}: only entries whose binary form
 *  matches the editable model import; layout-control / special-glyph / relocated
 *  entries are skipped rather than risk corruption. */
export interface RomImportGlyphText {
  /** Entries that will import (cleanly decodable, line structure matches base). */
  changed: number
  /** Entries skipped — unreadable, structurally complex, or relocated by the hack. */
  skipped: number
  /** The changed text doesn't fit the asm region's fixed byte budget. */
  overBudget: boolean
  /** The project already has edits to this region that importing would rebuild over. */
  hasConflict: boolean
}

/** Graphics changes detected in the foreign cart — compressed GFX sheets plus raw
 *  CHR banks ($52–$56: animation tiles, world-map icons, sprite/dynamic-body gfx). */
export interface RomImportGfx {
  /** Compressed sheets whose decompressed tiles differ from base (importable). */
  changed: number
  /** Raw-CHR `.bin` files (banks $52–$56) that differ from base (importable). */
  rawFiles: number
  /** Sheets that changed but couldn't be safely imported (resized / un-decodable /
   *  un-sized lz16) — surfaced so partial coverage is never silent. */
  skipped: number
  /** Of the changed sheets/files, how many you've already gfx-edited in this project. */
  conflicts: number
}

/** Result of analysing a picked foreign cart against the project's base. */
export type RomImportReport =
  | {
      ok: true
      foreignPath: string
      foreignMd5: string
      /** Foreign cart looks V1.0-derived (engine constants validate). */
      baseDerived: boolean
      /** Level-data pointer table resolved (level import is possible). */
      levelPtrsResolved: boolean
      anchors: AnchorResolution[]
      levels: RomImportLevel[]
      counts: {
        changed: number
        full: number
        rawOnly: number
        /** Genuine import problems only (clobbered/abandoned slots, engine-driven
         *  records) — EXCLUDES levels the hack merely emptied (see `emptied`). */
        blocked: number
        /** Levels the hack cleanly emptied/removed (a normal non-error state —
         *  removed from the project by default, not something to investigate). */
        emptied: number
        conflicts: number
      }
      palette: RomImportPalette
      names: RomImportNames
      messages: RomImportMessages
      worldMap: RomImportWorldMap
      /** Backdrop-gradient stop changes (16 BG color gradients). */
      gradient: RomImportGradient
      /** Per-level Yoshi-color changes (DATA_yoshi_level_colors). */
      yoshiColors: RomImportYoshiColors
      /** Title-island tilemap placement changes (Bank57 Mode-7 cells). */
      islandTilemap: RomImportTilemap
      /** Title-logo tilemap placement changes (Bank0F BG cells). */
      logoTilemap: RomImportTilemap
      /** Intro storybook text changes (Bank0F). */
      introStory: RomImportGlyphText
      /** Ending/epilogue text changes (Bank0D). */
      endingText: RomImportGlyphText
      /** Compressed-graphics (GFX sheet) changes. */
      graphics: RomImportGfx
      /** Detect-only diff inventory — EVERY differing byte by cart structure,
       *  including the categories the importer doesn't apply (graphics, Map16,
       *  collision, code …). Absent when the pointer table didn't resolve. */
      inventory?: RomImportInventory
    }
  | { ok: false; error: string }

/** Which categories/records the user chose to apply. */
export interface RomImportSelection {
  /** Record IDs to import (subset of the report's full/raw-only levels). */
  recordIds: number[]
  /** Import the master-palette color changes. */
  palette: boolean
  /** Import the level-name string changes. */
  names: boolean
  /** Import the message-box text changes. */
  messages: boolean
  /** Import the world-map entrance + midway record changes. */
  worldMap: boolean
  /** Import the backdrop-gradient stop changes. */
  gradient: boolean
  /** Import the per-level Yoshi-color changes. */
  yoshiColors: boolean
  /** Import the title-island tilemap placement changes. */
  islandTilemap: boolean
  /** Import the title-logo tilemap placement changes. */
  logoTilemap: boolean
  /** Import the intro storybook text changes. */
  introStory: boolean
  /** Import the ending/epilogue text changes. */
  endingText: boolean
  /** Import the compressed-graphics (GFX sheet) changes. */
  graphics: boolean
  /** Pre-emptively resolve resolvable import blocks for the selected records
   *  (set 0x7D's free-space migration / de-couple 0x19/0xCB) before writing,
   *  so their levels import instead of failing the save gate. */
  unblock?: boolean
}

/** Result of applying a ROM import to the active project's overlay. */
export type RomImportApplyResult =
  | {
      ok: true
      /** Records successfully written to the overlay. */
      applied: number
      full: number
      rawOnly: number
      /** Records that failed to write, with why. */
      failed: Array<{ recordId: number; error: string }>
      /** Migration awareness: imported levels the hack had relocated that were
       *  auto-marked migrated (their new sizes overflow their home pools — the
       *  build's layout pass will place them in the free regions). `warning` is
       *  set when pools still don't fit (no eligible candidate / regions full). */
      migration: { applied: number; recordIds: number[]; warning?: string }
      /** Pre-emptive unblock outcome (when `unblock` was selected): the records
       *  whose layout toggles were flipped so their import could proceed. */
      unblocked: { migrated: number[]; decoupled: number[] }
      /** Brand-new levels imported into sentinel slots (`0xDA`/`0xDB`). */
      newSlots: number[]
      /** Palette apply outcome (when selected). */
      palette: { applied: boolean; words: number; error?: string }
      /** Level-name apply outcome (when selected). */
      names: { applied: boolean; changed: number; error?: string }
      /** Message-box text apply outcome (when selected). `changed` counts text
       *  edits; `blanked` counts slots blanked to match the hack's deletions. */
      messages: { applied: boolean; changed: number; blanked: number; error?: string }
      /** World-map entrance/midway/index apply outcome (when selected). */
      worldMap: { applied: boolean; entrances: number; midway: number; indexRemaps: number; error?: string }
      /** Backdrop-gradient apply outcome (when selected). */
      gradient: { applied: boolean; stops: number; error?: string }
      /** Per-level Yoshi-color apply outcome (when selected). */
      yoshiColors: { applied: boolean; changed: number; error?: string }
      /** Title-island tilemap apply outcome (when selected). */
      islandTilemap: { applied: boolean; cells: number; error?: string }
      /** Title-logo tilemap apply outcome (when selected). */
      logoTilemap: { applied: boolean; cells: number; error?: string }
      /** Intro-story text apply outcome (when selected). */
      introStory: { applied: boolean; changed: number; error?: string }
      /** Ending text apply outcome (when selected). */
      endingText: { applied: boolean; changed: number; error?: string }
      /** Graphics apply outcome (when selected) — `files` = compressed sheets,
       *  `rawFiles` = raw-CHR `.bin`s (banks $52–$56) written. */
      graphics: { applied: boolean; files: number; rawFiles: number; error?: string }
      /** Levels the hack itself emptied/removed, taken out of the project by
       *  default (their bytes free up at the next build). Drives the editor's
       *  navigate-away when the open level was among them. */
      emptiedRemoved: { removed: number[]; error?: string }
    }
  | { ok: false; error: string }

// ── GBA cart import (Super Mario Advance 3 → SNES YI) ───────────────────────
// Import a sublevel out of an SMA3 (U) GBA cart and overwrite a SNES record in
// the active project. SMA3 is a port of YI, so the level-data formats are nearly
// identical (engine: snes-framework/gba-import); the app orchestrator is
// src/main/gba-import.ts.

/** One importable sublevel found in the GBA cart (analyse view). */
export interface GbaImportSublevel {
  /** GBA sublevel id (also the default SNES record id, since the id spaces
   *  align for ported content). */
  sublevelId: number
  objects: number
  sprites: number
  exits: number
  /** GBA camera sprites dropped (no SNES equivalent). */
  spritesDropped: number
  /** Advynia custom objects dropped. */
  objectsDropped: number
  /** Distinct warning kinds for this sublevel (e.g. `camera-sprite-dropped`). */
  warnings: string[]
}

/** Result of analysing a picked GBA cart. */
export type GbaImportReport =
  | {
      ok: true
      /** Absolute path of the analysed cart (echoed into the apply selection). */
      filePath: string
      /** GBA internal title + game code + whole-ROM CRC32 (hex string). */
      title: string
      gameCode: string
      crc32: string
      sublevels: GbaImportSublevel[]
    }
  | { ok: false; error: string }

/** Selection to apply: each pair overwrites a SNES record with a GBA sublevel. */
export interface GbaImportApplySelection {
  /** GBA cart path (must match the analysed cart). */
  filePath: string
  items: Array<{ sublevelId: number; targetRecordId: number }>
}

/** Result of applying a GBA import to the active project's overlay. */
export type GbaImportApplyResult =
  | {
      ok: true
      /** Sublevels written, with their human-readable conversion warnings. */
      applied: Array<{ sublevelId: number; targetRecordId: number; warnings: string[] }>
      /** Targets that failed to write, with why. */
      failed: Array<{ targetRecordId: number; error: string }>
    }
  | { ok: false; error: string }

// ── Audio panel (audio:* IPC) ───────────────────────────────────────────────
// Browse/audition surface over the built ROM's audio (music settings, song
// slots, SFX ids) + .spc synthesis. See docs/plan-audio-panel.md.

/** One music setting (level-header field-13 value 0x00-0x0F, or an engine
 *  context 0x10-0x13 the header can't express). Settings sharing a
 *  `blockSetRow` play identical audio (same uploaded modules). */
export interface AudioSettingUi {
  /** Setting value (0x00-0x13). */
  setting: number
  name: string
  /** True for the free header values (0x0E/0x0F) — producer-stamped so the
   *  renderer never sniffs the display name. */
  unused: boolean
  /** Row index into the block-set table — the dedupe key for the browser. */
  blockSetRow: number
  /** Display names of the modules uploaded by this setting, in upload order. */
  modules: string[]
  /** Song slot auto-played on entry (0 = none recorded). */
  initSongId: number
  /** Songs playable from this setting's composed baseline (1-based slots,
   *  display names per the community OST track structure — see
   *  snes-framework/scripts/audio/catalog.ts SONG_NAMES). `deleted` = the user
   *  removed this slot's song from the module (freed its bytes; it plays
   *  silence until restored or re-imported). */
  songs: Array<{ slotId: number; name: string; deleted?: boolean }>
  /** Block id of the setting's song module (for per-song delete/restore);
   *  absent for engine-only rows. */
  songBlockId?: number
  /** recordIds of backed level records whose header field 13 selects this
   *  setting (empty for non-header settings). */
  usedByLevels: number[]
  /** ROM byte size of the row's song module (absent for engine-only rows —
   *  the title music lives inside the driver image). ARAM-side usage lives
   *  in the audio:aramUsage result (the Songs-tab diagram). */
  songModuleBytes?: number
}

/** One extra voice a multi-voice SFX arms behind its primary id. After arming,
 *  the engine reads the $3EBA remap table and re-dispatches the nonzero value
 *  as a NEW sound id on its own priority voice; `chain` is that walk.
 *
 *  Most partners are driver-internal: ids 0xB0-0xCA, which nothing in the cart
 *  can queue (the 65816/GSU sound paths top out at 0xA2, and 0xC0+ aren't
 *  accepted as queue values at all) and which carry no SoundIDs name, so they
 *  exist only under their parent. A few chains instead reuse an ordinary named
 *  sound as their second voice — in the shipped cart 0x74 BossExplosion pulls
 *  in 0x30, 0x81 BigBooPop pulls in 0x48, 0x82 BossFalling pulls in 0x7D —
 *  and those partners keep their own list row too. `name` distinguishes the
 *  two cases. */
export interface AudioSfxChainEntryUi {
  /** The partner's own sound id. */
  id: number
  /** Its SoundIDs name when the id is also an ordinary named sound; undefined
   *  for the driver-internal 0xB0-0xCA partners, which have no name. */
  name?: string
  /** Voice it claims (0-7; the priority byte's high nibble). */
  voice: number
  /** Its own $0EB0 priority byte — contention is per-voice, so a partner can
   *  lose its voice while the parent keeps playing. */
  priority: number
  /** False when the chain slot holds an arm-and-end placeholder script (no
   *  audible content) rather than a real voice. */
  audible: boolean
}

export interface AudioSfxUi {
  /** Queue value for the SFX dispatcher (named ids run 0x01-0xA2; the engine
   *  accepts 0x01-0xBF — 0xC0+ are driver commands, not SFX). */
  id: number
  /** Name from the framework's SoundIDs constants (e.g. "Coin"). */
  name: string
  /** Voice the one-shot plays on (0-7; the priority byte's high nibble). */
  voice: number
  /** Raw priority byte from the engine's $0EB0 table — same-voice contention
   *  is decided by comparing these. */
  priority: number
  /** Extra voices this SFX arms through the remap chain, in dispatch order —
   *  empty for the single-voice majority. Playing this id plays them too, so
   *  they are shown on the parent's row rather than as list entries of their
   *  own. See AudioSfxChainEntryUi. */
  chain: AudioSfxChainEntryUi[]
}

export interface AudioCatalogUi {
  settings: AudioSettingUi[]
  sfx: AudioSfxUi[]
  /** The 20 upload modules (DATA_SPC_ptr block ids + display names) — the
   *  Sets tab's row-editor vocabulary. */
  blocks: Array<{ blockId: number; name: string; module: string; kind: 'engine' | 'samples' | 'songs' }>
}

/** Catalog fetch result — `ok: false` covers "no built ROM yet". */
export type AudioCatalogResult = { ok: true; catalog: AudioCatalogUi } | { ok: false; error: string }

/** Synthesized .spc for the in-editor player. */
export type AudioComposeSpcResult = { ok: true; spc: ArrayBuffer } | { ok: false; error: string }

/** Decoded + timed song for the Sequence inspector (timeline shape from
 *  snes-framework/audio's sequence-timeline). */
export type AudioDecodeSongResult =
  | { ok: true; name: string; timeline: SongTimeline }
  | { ok: false; error: string }

/** One exported file in the project's audio-export folder. SFX are editable
 *  MML .txt scripts; samples are .brr + decoded .wav pairs (the listing
 *  carries the playable .wav; the raw .brr sits alongside on disk). */
export interface AudioExportFileUi {
  /** Path relative to the export root (`sfx/…`, `samples/<Bank>/…`). */
  rel: string
  /** File name (with extension). */
  name: string
  /** Friendly instrument name (samples only, where attested — catalog
   *  SAMPLE_DISPLAY_NAMES, community-sourced). */
  label?: string
  /** Sample bank dir name (samples only). */
  bank?: string
  bytes: number
  kind: 'sfx' | 'sample'
  /** SFX only: the sound id (from the file-name prefix) — what ▶ plays. */
  sfxId?: number
  /** Samples only: bytes differ from the export-time manifest checksum
   *  (i.e. edited externally, import will pick it up). */
  changed?: boolean
  /** Samples only: a project override (imported edit) is in effect. */
  overlay?: boolean
}

/** One sample's outcome from an import run (mirrors the framework's
 *  SampleImportItem — see snes-framework/scripts/audio/sample-import.ts). */
export interface AudioImportItemUi {
  bank: string
  wav: string
  file: string
  action: 'unchanged' | 'reverted' | 'import' | 'rejected'
  message?: string
  warnings: string[]
  /** Same-size edits preview instantly; resized ones need the next build. */
  sameSize?: boolean
}

export type AudioImportResult =
  | { ok: true; imported: number; reverted: number; items: AudioImportItemUi[] }
  | { ok: false; error: string }

/** State of the fixed per-project export folder (`<projectRoot>/audio/`). */
export type AudioExportStateResult =
  | { ok: true; dir: string; files: AudioExportFileUi[] }
  | { ok: false; error: string }

/** Outcome of an export-all run. */
export type AudioExportRunResult =
  | { ok: true; written: number; dir: string }
  | { ok: false; error: string }

/** One candidate song found in an import file (a populated $FF90 slot that
 *  decodes; degenerate slots — template leftovers, empty pointers — carry
 *  ok: false so the UI can hide them behind a count). */
export interface AudioImportSongCandidateUi {
  /** 1-based song-pointer-table slot. */
  slot: number
  ok: boolean
  /** Set when another slot shares the same pointer (retail alias slots). */
  aliasOf?: number
  noteEvents: number
  seqBytes: number
  error?: string
  /** Instrument-table rows the song needs (of the 48-row table). */
  instrumentRows?: number
  /** MML only — sizes from the trial build, mapping onto the ARAM sections
   *  the Songs-tab diagram draws: custom BRR bytes/count and $3C00
   *  directory slots the module carries. */
  sampleBytes?: number
  sampleCount?: number
  dirSlots?: number
}

/** One importable file in `<projectRoot>/audio/import/`: a YI-driver .spc
 *  snapshot (this editor's exports or emulator captures) or an MML source
 *  (.mml/.txt — AddmusicK package or AddMusicY dialect, compiled in). */
export interface AudioImportSongFileUi {
  /** Path relative to the export root (`import/<name>`). */
  rel: string
  name: string
  bytes: number
  /** Parses AND runs the YI driver (spc) / compiles + fits budgets (mml);
   *  false files show `error` instead. */
  ok: boolean
  error?: string
  /** ID666 title (.spc) or #spc #title (mml), when tagged. */
  title?: string
  /** File kind — absent means 'spc' (pre-MML entries). */
  kind?: 'spc' | 'mml'
  /** MML only: detected dialect. */
  dialect?: 'amk' | 'amy'
  /** MML only: the port report — every approximation/drop the compiler
   *  applied (empty = clean translation). */
  report?: string[]
  candidates: AudioImportSongCandidateUi[]
}

/** A replaceable song module — the import's target choices. */
export interface AudioImportTargetUi {
  /** DATA_SPC_ptr block id. */
  blockId: number
  /** Display name (e.g. "flower-garden songs"). */
  name: string
  /** Module identifier (e.g. "flowergarden"). */
  module: string
  /** Song slots the retail module patches (a whole-module import repoints
   *  all of them — a stale slot would hang the driver in-game; a
   *  slot-targeted MML import merges into one and keeps the rest). */
  slots: number[]
  /** Display name per slot (parallel to `slots` — what a slot-targeted
   *  import would replace or preserve). */
  slotNames: string[]
  /** Slot choice is mandatory (the title target: its module is the engine
   *  image — whole-module replacement isn't offered). */
  slotRequired?: boolean
  /** Representative music setting that uploads this module — what preview /
   *  play compose against. */
  setting: number
  /** Music-setting names that upload this module (where the song is heard). */
  usedBy: string[]
  /** Set when an imported song currently replaces this module (overlay blob
   *  present; source/title/targetSlots from the import metadata when
   *  recorded — targetSlots = the slots repointed at the imported song: one
   *  for a slot-targeted merge, all of `slots` for a whole-module import;
   *  absent on imports made before it was stamped). */
  imported?: { source?: string; title?: string; targetSlots?: number[]; moduleBytes: number; baseBytes: number }
  /** ARAM space a whole-module replace can claim here (dodging the set's
   *  resident sample banks). Absent on slot-mandatory targets (title). */
  budgetReplace?: AramImportBudget
  /** ARAM space a slot-targeted merge can claim (also dodging the module's
   *  current content — its other songs keep their bytes). */
  budgetSlot?: AramImportBudget
}

export type AudioSongImportStateResult =
  | {
      ok: true
      dir: string
      files: AudioImportSongFileUi[]
      targets: AudioImportTargetUi[]
      /** Remaining audio-region growth budget (bytes; V1.0's free tail minus
       *  every overlay's net growth). */
      freeBytes: number
    }
  | { ok: false; error: string }

/** Outcome of importing (or reverting) a song into the project. */
export type AudioSongImportRunResult =
  | { ok: true; moduleBytes: number; targetRetailBytes: number; freeBytes: number; warnings: string[] }
  | { ok: false; error: string }

/** A composed try-out .spc for one (import file, source slot, target module)
 *  pick: target set baseline minus the replaced module, plus the extracted
 *  module. `moduleBytes` vs `targetRetailBytes` is the ROM-budget signal
 *  (larger modules need the free-space growth pass to actually write). */
export type AudioSongImportPreviewResult =
  | { ok: true; spc: ArrayBuffer; warnings: string[]; moduleBytes: number; targetRetailBytes: number }
  | { ok: false; error: string }

/** Per-music-set ARAM section usage (one entry per block-set row, computed
 *  from the composed baseline with any imported overlay module applied) —
 *  the Songs-tab usage diagram's data. Shape from the framework
 *  (snes-framework/scripts/audio/aram-usage.ts). */
export type AudioAramUsageResult =
  | { ok: true; rows: SettingAramUsage[] }
  | { ok: false; error: string }

/** Editor-only project data. Stored beside project.json, never in ROM overlays.
 *  Unknown fields are preserved so additional metadata can be introduced later. */
export interface RoomMetadata {
  name?: string
  notes?: string
  [key: string]: unknown
}

export interface ProjectEditorMetadata {
  version: 1
  rooms: Record<string, RoomMetadata>
  [key: string]: unknown
}

export type RoomMetadataPatch = Pick<RoomMetadata, 'name' | 'notes'>
