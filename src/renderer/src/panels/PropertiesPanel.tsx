import { Fragment, useEffect, useMemo, useState, type Dispatch, type JSX } from 'react'
import type {
  DecodedObjectInfluence,
  LevelData,
  LevelObject,
  LevelSprite,
  ScreenExit,
  SpriteProperty
} from '../../../preload/api'
import { getLevel, roomLabel } from '../data/levels'
import { getObjectInfo, getSprite, getSpriteNeighborDeps } from '../data/obj-metadata'
import { neighborSummary } from '../data/sprite-neighbor-text'
import { parityVariantRows } from '../data/sprite-parity-variants'
import { behaviorRows } from '../data/sprite-behavior-extents'
import { capStatus } from '../data/sprite-level-caps'
import { summarizeObjectCollision, type CollisionChip } from '../data/collision-info'
import { useCollisionTableData } from '../hooks/useCollisionTableData'
import {
  encodeObjectRecord,
  objectSizeMode
} from '../data/object-record'
import { useObjectPropertyTable } from '../hooks/useObjectPropertyTable'
import {
  ENTRANCE_TYPES,
  exitFields,
  objectFields,
  spriteFields,
  type PropertyField
} from '../data/property-schema'
import { FieldRow, NumberField } from './field-widgets'
import type { LevelAction } from '../canvas/level-reducer'
import { spriteSpinDirection } from '../canvas/draw/sprite-variant-hints'
import { hasSpriteProperties } from '../data/sprite-property-fields'
import { isAutoscrollSprite } from 'snes-framework/autoscroll-model'
import { spriteTrack } from '../lib/autoscroll-edit'
import type { IncomingExit, Selection } from '../types'
import { incomingIdentity } from '../lib/warp-graph'
import { hex } from '../lib/hex'


/** Chip CSS classes: the fill class picks the overlay-matching color family;
 *  a behavioural outline group adds the dashed border in its overlay color. */
function chipClassName(chip: CollisionChip): string {
  const cls = `se-props__chip se-props__chip--${chip.fill}`
  return chip.outline ? `${cls} se-props__chip--o-${chip.outline}` : cls
}

export interface PropertiesBodyProps {
  /** The current selection (array — empty = nothing, 1 = single-entity detail,
   *  >1 = the multi-select count view). */
  selection: Selection[]
  /** Current level — resolves uid-based object/sprite/exit selections to the
   *  live entity, so a moved/edited entity shows its current values. */
  level: LevelData | null
  /** Level the canvas is currently showing — context for sprite providers. */
  currentLevelRecordId: number | null
  /** Provenance decode for the selected object (one shared fetch, owned by
   *  App — also drives the Tiles "Used" view) — the object's exact stamped
   *  cells. Feeds the Collision block. Null while loading / not an object. */
  selectedObjectInfluence: DecodedObjectInfluence | null
  /** The user's world-map level pick (anchors sub-level discovery). Its translevel
   *  is the play context's `CurrentLevelFromMap` — needed by sprite providers like
   *  the message box, whose behaviour keys off the translevel, not the sub-room. */
  rootLevelRecordId: number | null
  rootTranslevelId: number | null
  /** Dispatch field edits for the selected entity. */
  dispatchLevel: Dispatch<LevelAction>
  /** Live world-map spawn cell for the loaded level (entrance-table draft), shown
   *  + edited when a spawn is selected. Null when the level has no entrance. */
  worldMapSpawn?: { x: number; y: number } | null
  worldMapSpawnLabel?: string
  incoming?: IncomingExit[]
  /** Commit an absolute spawn cell to the entrance-table document. Absent → the
   *  spawn shows read-only. */
  onSpawnCommit?: (x: number, y: number) => void
  /** Commit an entrance-type change on an incoming marker → rewrites the source
   *  room's exit entranceType (auto-saves it; undoable). Absent → read-only. */
  onIncomingEntranceCommit?: (inc: IncomingExit, entranceType: number) => void
  /** Open the Sprite Properties window at a sprite ID (normal sprites). */
  onOpenSpriteProperties?: (num: number) => void
  /** Open the Autoscroll window at a track (autoscroll sprites 0x1CA-0x1D5). */
  onOpenAutoscroll?: (track: number) => void
}

export function PropertiesBody({
  selection,
  level,
  currentLevelRecordId,
  rootLevelRecordId,
  rootTranslevelId,
  selectedObjectInfluence,
  dispatchLevel,
  worldMapSpawn,
  worldMapSpawnLabel,
  incoming,
  onSpawnCommit,
  onIncomingEntranceCommit,
  onOpenSpriteProperties,
  onOpenAutoscroll
}: PropertiesBodyProps): JSX.Element {
  if (selection.length === 0) {
    return <p className="se-props__empty">Nothing selected.</p>
  }
  // Multi-select shows per-type counts only — no individual editing (the group
  // is edited via Delete / Ctrl+D / Ctrl+C-X-V).
  if (selection.length > 1) {
    return <MultiProps selection={selection} level={level} />
  }
  const sel = selection[0]!
  const nothing = <p className="se-props__empty">Nothing selected.</p>
  switch (sel.kind) {
    case 'object': {
      const obj = level?.objects.find((o) => o.uid === sel.uid)
      return obj ? (
        <ObjectProps
          obj={obj}
          count={level?.objects.length ?? 1}
          influence={selectedObjectInfluence}
          dispatchLevel={dispatchLevel}
        />
      ) : (
        nothing
      )
    }
    case 'sprite': {
      const spr = level?.sprites.find((s) => s.uid === sel.uid)
      // The play context's translevel = the root (world-map) level's slot;
      // CurrentLevelFromMap persists across sub-room warps, so a sub-room's own
      // (missing) translevel is irrelevant.
      const translevelId = rootTranslevelId ??
        (rootLevelRecordId !== null ? getLevel(rootLevelRecordId)?.translevelId ?? null : null)
      return spr ? (
        <SpriteProps
          spr={spr}
          count={level?.sprites.length ?? 1}
          allSprites={level?.sprites ?? []}
          dispatchLevel={dispatchLevel}
          levelRecordId={currentLevelRecordId}
          translevelId={translevelId}
          onOpenSpriteProperties={onOpenSpriteProperties}
          onOpenAutoscroll={onOpenAutoscroll}
        />
      ) : nothing
    }
    case 'exit': {
      const exit = level?.exits.find((e) => e.uid === sel.uid)
      return exit ? <ExitProps exit={exit} dispatchLevel={dispatchLevel} /> : nothing
    }
    case 'incoming': {
      const marker = incoming === undefined ? sel.incoming : incoming.find((i) =>
        incomingIdentity(i) === incomingIdentity(sel.incoming))
      return marker ? <IncomingProps incoming={marker}
        onEntranceCommit={marker.kind === 'rotating-door' ? undefined : onIncomingEntranceCommit} /> : nothing
    }
    case 'spawn': {
      const spawn = worldMapSpawn === undefined ? sel.spawn : worldMapSpawn
      return spawn ? <SpawnProps spawn={spawn} label={worldMapSpawnLabel} onCommit={onSpawnCommit} /> : nothing
    }
  }
}

/** Multi-select summary: total + a per-type breakdown (objects grouped by
 *  id/exid, sprites grouped by id) with friendly names and counts. The group is
 *  edited via the keyboard/canvas (Delete · Ctrl+D · Ctrl+C/X/V), not here. */
function MultiProps({
  selection,
  level
}: {
  selection: Selection[]
  level: LevelData | null
}): JSX.Element {
  const objs = selection
    .flatMap((s) => (s.kind === 'object' ? [s.uid] : []))
    .map((uid) => level?.objects.find((o) => o.uid === uid))
    .filter((o): o is LevelObject => !!o)
  const sprs = selection
    .flatMap((s) => (s.kind === 'sprite' ? [s.uid] : []))
    .map((uid) => level?.sprites.find((s) => s.uid === uid))
    .filter((s): s is LevelSprite => !!s)

  // Group objects by (num, exnum); sprites by num. Insertion order = first seen.
  const objGroups = new Map<string, { label: string; count: number }>()
  for (const o of objs) {
    const key = `${o.num}:${o.exnum ?? ''}`
    const existing = objGroups.get(key)
    if (existing) {
      existing.count++
    } else {
      const id = o.num === 0 && o.exnum !== undefined ? `ext 0x${hex(o.exnum)}` : `0x${hex(o.num)}`
      const name = getObjectInfo(o.num, o.exnum).name
      objGroups.set(key, { label: name ? `${id} · ${name}` : id, count: 1 })
    }
  }
  const sprGroups = new Map<number, { label: string; count: number }>()
  for (const s of sprs) {
    const existing = sprGroups.get(s.num)
    if (existing) {
      existing.count++
    } else {
      const name = getSprite(s.num).name
      sprGroups.set(s.num, { label: name ? `0x${hex(s.num)} · ${name}` : `0x${hex(s.num)}`, count: 1 })
    }
  }

  return (
    <dl className="se-props__list">
      <dt>Selection</dt>
      <dd>
        {objs.length + sprs.length} entities — {objs.length} object
        {objs.length === 1 ? '' : 's'}, {sprs.length} sprite{sprs.length === 1 ? '' : 's'}
      </dd>
      {objGroups.size > 0 && (
        <>
          <dt>Objects ({objs.length})</dt>
          <dd className="se-props__count-list">
            {[...objGroups.values()].map((g) => (
              <div key={g.label} className="se-props__count-row">
                <span className="se-props__count-label" title={g.label}>{g.label}</span>
                <span className="se-props__count">×{g.count}</span>
              </div>
            ))}
          </dd>
        </>
      )}
      {sprGroups.size > 0 && (
        <>
          <dt>Sprites ({sprs.length})</dt>
          <dd className="se-props__count-list">
            {[...sprGroups.values()].map((g) => (
              <div key={g.label} className="se-props__count-row">
                <span className="se-props__count-label" title={g.label}>{g.label}</span>
                <span className="se-props__count">×{g.count}</span>
              </div>
            ))}
          </dd>
        </>
      )}
      <dt>Edit</dt>
      <dd className="se-props__desc">
        Group: drag/arrows move · +/− reorder · Del · Ctrl+D · Ctrl+C/X/V. Fields
        &amp; resize need single-select.
      </dd>
    </dl>
  )
}

// NumberField / EnumField / LevelRefField / FieldRow live in ./field-widgets
// (shared with the Level Header panel).

/** Render an entity's editable property descriptors as labelled rows. Each
 *  commit dispatches the entity-family `setFields` action with the descriptor's
 *  semantic patch — encoding stays the serializer's job. */
function PropertyFields<E>({
  entity,
  fields,
  onPatch
}: {
  entity: E
  fields: PropertyField<E>[]
  onPatch: (p: Partial<E>) => void
}): JSX.Element {
  return (
    <>
      {fields
        .filter((f) => !f.showIf || f.showIf(entity))
        .map((f) => (
          <FieldRow
            key={f.key}
            label={f.label}
            field={f.field}
            value={f.get(entity)}
            hint={f.hint}
            onCommit={(v) => onPatch(f.patch(v))}
          />
        ))}
    </>
  )
}

function ObjectProps({
  obj,
  count,
  influence,
  dispatchLevel
}: {
  obj: LevelObject
  /** Total objects in the level — the stream-index upper bound. */
  count: number
  /** Provenance decode for this object (shared fetch, owned by App). */
  influence: DecodedObjectInfluence | null
  dispatchLevel: Dispatch<LevelAction>
}): JSX.Element {
  const isExtended = obj.num === 0 && obj.exnum !== undefined
  const info = getObjectInfo(obj.num, obj.exnum)

  // Cart property table → this object's size mode (which W/H it encodes) and
  // its live record bytes. Cached fetch (per-cart static).
  const propTable = useObjectPropertyTable()
  const sizeMode = objectSizeMode(obj.num, obj.exnum, propTable)
  const rawBytes = encodeObjectRecord(obj, sizeMode)

  // Collision block: join the object's provenance cells (exact stamps, live —
  // the influence decode runs with `override: level`) against the cart's
  // collision table + pipe-entry bits (shared cache, refreshed with the build).
  const collisionData = useCollisionTableData()
  const collision = useMemo(
    () => summarizeObjectCollision(influence, collisionData),
    [influence, collisionData]
  )

  return (
    <dl className="se-props__list">
      <dt>Kind</dt>
      <dd><span className="se-props__id-kind">Object</span></dd>
      <dt>Name</dt>
      <dd>{info.name || '—'}</dd>
      <dt>Category</dt>
      <dd>
        <span className={`se-props__cat se-props__cat--${info.category}`}>
          {info.category}
        </span>
      </dd>
      {info.desc && (
        <>
          <dt>Description</dt>
          <dd className="se-props__desc">{info.desc}</dd>
        </>
      )}
      <dt>Type</dt>
      <dd>
        <span className="se-props__id-kind">{isExtended ? 'Extended' : 'Standard'}</span>
      </dd>
      <PropertyFields
        entity={obj}
        fields={objectFields(obj, sizeMode)}
        onPatch={(p) => dispatchLevel({ type: 'setObjectFields', uid: obj.uid!, patch: p })}
      />
      <dt>Collision</dt>
      <dd className="se-props__collision">
        {collision === null ? (
          '…'
        ) : collision.cellsStamped === 0 && collision.cellsBuried === 0 ? (
          <span className="se-props__collision-none">
            Stamps no tiles — command / marker object.
          </span>
        ) : (
          <>
            <div className="se-props__collision-chips">
              {collision.chips.map((chip) => (
                <span key={chip.key} className={chipClassName(chip)} title={chip.tooltip}>
                  {chip.label} <span className="se-props__chip-count">×{chip.count}</span>
                </span>
              ))}
            </div>
            {collision.cellsBuried > 0 && (
              <div className="se-props__collision-note">
                {collision.cellsBuried} {collision.cellsBuried === 1 ? 'cell' : 'cells'} overdrawn
                by later objects
              </div>
            )}
            <details className="se-props__collision-detail">
              <summary>
                {collision.perPage.length} {collision.perPage.length === 1 ? 'page' : 'pages'} ·{' '}
                {collision.cellsStamped} {collision.cellsStamped === 1 ? 'cell' : 'cells'}
              </summary>
              <ul>
                {collision.perPage.map((p) => (
                  <li key={p.key} title={p.tooltip}>
                    <code>0x{hex(p.page)}</code> ×{p.count} — {p.description}
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </dd>
      <dt>Index</dt>
      <dd>
        {/* Editing the index moves the object to that absolute stream position
            (= paint order) and shifts the others to fit — same as the reorder
            slider / +/- shortcuts. */}
        <NumberField
          value={obj.index}
          min={0}
          max={Math.max(0, count - 1)}
          onCommit={(v) => dispatchLevel({ type: 'setObjectIndex', uid: obj.uid!, index: v })}
        />
      </dd>
      <dt>Raw</dt>
      <dd className="se-props__raw">{rawBytes.map((b) => hex(b)).join(' ')}</dd>
    </dl>
  )
}

function IncomingProps({
  incoming,
  onEntranceCommit
}: {
  incoming: IncomingExit
  /** Commit an entrance-type change → rewrites the source exit's entranceType.
   *  Absent → the entrance shows read-only. */
  onEntranceCommit?: (inc: IncomingExit, entranceType: number) => void
}): JSX.Element {
  const screen = `${incoming.sourceScreenIndex & 0x0f},${(incoming.sourceScreenIndex >> 4) & 0x0f}`
  return (
    <dl className="se-props__list">
      <dt>Kind</dt>
      <dd><span className="se-props__id-kind">{incoming.kind === 'rotating-door'
        ? `Rotating door ${(incoming.doorIndex ?? 0) + 1} entrance (table-defined)` : 'Incoming entrance'}</span></dd>
      <dt>From level</dt>
      <dd>
        {roomLabel(incoming.sourceLevelRecordId)}
      </dd>
      <dt>From screen</dt>
      <dd>
        0x{hex(incoming.sourceScreenIndex)} (col,row {screen})
      </dd>
      <dt>Lands at</dt>
      <dd>{incoming.destX}, {incoming.destY}</dd>
      {/* Entrance type — edits the SOURCE room's exit entranceType (the value
          twin of the drag-to-move-landing-cell). Auto-saves + undoable like the
          drag; read-only display when no commit handler is wired. */}
      {onEntranceCommit ? (
        <FieldRow
          label="Entrance"
          field={{ kind: 'enum', options: ENTRANCE_TYPES }}
          value={incoming.entranceType}
          hint="How the player arrives — the entry animation/spawn state. Writes back to the source room's exit (auto-saves it; undoable)."
          onCommit={(v) => onEntranceCommit(incoming, v)}
        />
      ) : (
        <>
          <dt>Entrance</dt>
          <dd>0x{hex(incoming.entranceType)}</dd>
        </>
      )}
      <dt>Hint</dt>
      <dd className="se-props__desc">
        Drag to move where the player lands; set <strong>Entrance</strong> to
        change how they arrive — both edit the source room&apos;s exit.
        Double-click to jump to the source room.
      </dd>
    </dl>
  )
}

function SpawnProps({
  spawn,
  label,
  onCommit
}: {
  /** Effective spawn cell — the world-map draft when editing (so live edits show
   *  here), else the selection's base position. */
  spawn: { x: number; y: number }
  label?: string
  /** Commit an absolute spawn cell to the entrance-table document. Absent when
   *  the document isn't available (no project / not loaded) → read-only. */
  onCommit?: (x: number, y: number) => void
}): JSX.Element {
  return (
    <dl className="se-props__list">
      <dt>Kind</dt>
      <dd><span className="se-props__id-kind">World-map spawn</span></dd>
      {label && <><dt>Stage</dt><dd>{label}</dd></>}
      {onCommit ? (
        <>
          <FieldRow
            label="Spawn X"
            field={{ kind: 'num', min: 0, max: 255 }}
            value={spawn.x}
            hint="Entrance X in 16-px cells (×16 → pixel). Previews live on the canvas marker."
            onCommit={(v) => onCommit(v, spawn.y)}
          />
          <FieldRow
            label="Spawn Y"
            field={{ kind: 'num', min: 0, max: 255 }}
            value={spawn.y}
            hint="Entrance Y in 16-px cells (×16 → pixel). Previews live on the canvas marker."
            onCommit={(v) => onCommit(spawn.x, v)}
          />
        </>
      ) : (
        <>
          <dt>Position</dt>
          <dd>{spawn.x}, {spawn.y}</dd>
        </>
      )}
      <dt>Source</dt>
      {/* DATA_map_level_entrances is the auto-name at $17:F471; its current friendly label
          is YI_LevelDataPtrsAndEntranceData_DATA_map_level_entrances. Kept as
          the address-name here because it reads better in user-facing prose. */}
      <dd className="se-props__desc">
        Yoshi materializes at this cell when entering the level from the world map
        (<code>DATA_map_level_entrances</code> in the framework asm). Edits preview
        live here + on the canvas marker; <strong>Test Level</strong> to verify
        in-game. Also editable per-slot in the <strong>World Map</strong> panel.
      </dd>
    </dl>
  )
}

function SpriteProps({
  spr,
  count,
  allSprites,
  dispatchLevel,
  levelRecordId,
  translevelId,
  onOpenSpriteProperties,
  onOpenAutoscroll
}: {
  spr: LevelSprite
  /** Total sprites in the level — the stream-index upper bound. */
  count: number
  /** The level's full sprite list — feeds the engine instance-cap counter. */
  allSprites: LevelSprite[]
  dispatchLevel: Dispatch<LevelAction>
  /** Loaded level + play-context translevel — fed to per-sprite-type providers. */
  levelRecordId: number | null
  translevelId: number | null
  onOpenSpriteProperties?: (num: number) => void
  onOpenAutoscroll?: (track: number) => void
}): JSX.Element {
  const info = getSprite(spr.num)
  const neighborDeps = getSpriteNeighborDeps(spr.num)
  const spin = spriteSpinDirection(spr)
  return (
    <dl className="se-props__list">
      {/* Primary — identity + the core editable fields (id, position, stream
          order). These are always present and lead the panel. */}
      <dt>Kind</dt>
      <dd><span className="se-props__id-kind">Sprite</span></dd>
      <dt>Name</dt>
      <dd>{info.name || '—'}</dd>
      <dt>Category</dt>
      <dd>
        <span className={`se-props__cat se-props__cat--${info.category}`}>
          {info.category}
        </span>
      </dd>
      <PropertyFields
        entity={spr}
        fields={spriteFields(spr)}
        onPatch={(p) => dispatchLevel({ type: 'setSpriteFields', uid: spr.uid!, patch: p })}
      />
      <dt>Index</dt>
      <dd>
        {/* Editing the index moves the sprite to that absolute stream position
            (= overlap/draw order) and shifts the others to fit. */}
        <NumberField
          value={spr.index}
          min={0}
          max={Math.max(0, count - 1)}
          onCommit={(v) => dispatchLevel({ type: 'setSpriteIndex', uid: spr.uid!, index: v })}
        />
      </dd>

      {/* Global per-ID editors: the sprite-ID property tables (normal sprites)
          and the autoscroll track (autoscroll sprites). Both edit cart-wide
          data, not this placement. */}
      {(hasSpriteProperties(spr.num) && onOpenSpriteProperties) || (isAutoscrollSprite(spr.num) && onOpenAutoscroll) ? (
        <>
          <dt>Global</dt>
          <dd className="se-props__actions">
            {hasSpriteProperties(spr.num) && onOpenSpriteProperties && (
              <button
                type="button"
                className="se-banks__act"
                onClick={() => onOpenSpriteProperties(spr.num)}
                title="Edit this sprite ID's property tables (hitbox, contact, terrain, despawn, palette, gravity …). Changes apply to EVERY sprite of this ID in every level, and the sprite's own code may override them."
              >
                Sprite Properties…
              </button>
            )}
            {isAutoscrollSprite(spr.num) && onOpenAutoscroll && (
              <button
                type="button"
                className="se-banks__act"
                onClick={() => onOpenAutoscroll(spriteTrack(spr.num))}
                title="Edit this autoscroll track's checkpoints (shared by every level that places this sprite)"
              >
                Edit Autoscroll…
              </button>
            )}
          </dd>
        </>
      ) : null}

      {/* Level-data dependencies this sprite needs placed nearby — listed
          directly below the primary fields (no section divider). */}
      {neighborDeps.length > 0 && (
        <>
          <dt>Neighbours</dt>
          {/* Placed level data this sprite needs. `required` deps are verified
              on-canvas (red badge if missing); `info` deps aren't auto-checkable
              (keyhole tile / a Key from a connected sub-room) so they're shown
              for reference only. */}
          <dd className="se-props__count-list">
            {neighborDeps.map((d, i) => (
              <div
                key={i}
                className="se-props__count-row"
                title={d.cls === 'tile-behavior' ? `${d.designerRule} — ${d.failureMode}` : `${d.designerRule} — if absent: ${d.failureMode}`}
              >
                <span className="se-props__count-label">{neighborSummary(d)}</span>
                <span className="se-props__count">{d.enforce ? 'required' : 'info'}</span>
              </div>
            ))}
          </dd>
        </>
      )}

      {/* Sprite-specific — derived spin direction + per-sprite-type computed
          values (e.g. the message box's resolved message). Renders its own
          section divider only when it has content. */}
      <SpriteSpecificProps
        spin={spin}
        num={spr.num}
        x={spr.x}
        y={spr.y}
        allSprites={allSprites}
        levelRecordId={levelRecordId}
        translevelId={translevelId}
      />
    </dl>
  )
}

/** The "Sprite-specific" section: per-sprite-type behaviour that only applies to
 *  some sprites — the placement-derived spin direction plus read-only computed
 *  properties (e.g. the message box's derived message ID/text). The computed set
 *  is fetched main-side per selection (it may read cart/asm data). Renders the
 *  section divider + rows only when there's at least one row (spin or a computed
 *  property); otherwise nothing, so a sprite with neither leaves no orphan header.
 *  The dt/dd pairs slot straight into the parent `dl`. */
function SpriteSpecificProps({
  spin,
  num,
  x,
  y,
  allSprites,
  levelRecordId,
  translevelId
}: {
  /** Placement-derived rotation direction, or null for non-spinning sprites. */
  spin: 'cw' | 'ccw' | null
  num: number
  x: number
  y: number
  /** Full sprite list — the instance-cap counter's denominator. */
  allSprites: LevelSprite[]
  levelRecordId: number | null
  translevelId: number | null
}): JSX.Element | null {
  const variantRows = parityVariantRows(num, x, y)
  const extentRows = behaviorRows(num, x, y)
  const cap = capStatus(num, allSprites)
  const [props, setProps] = useState<SpriteProperty[]>([])
  useEffect(() => {
    let cancelled = false
    setProps([])
    void window.shinyEgg.editor
      .spriteProperties({ levelRecordId, translevelId, num, x, y })
      .then((p) => {
        if (!cancelled) setProps(p)
      })
      .catch(() => {
        if (!cancelled) setProps([])
      })
    return () => {
      cancelled = true
    }
  }, [num, x, y, levelRecordId, translevelId])

  if (!spin && variantRows.length === 0 && extentRows.length === 0 && !cap && props.length === 0) return null
  return (
    <>
      <dt className="se-props__section">Sprite-specific</dt>
      {spin && (
        <>
          {/* Read-only: spin direction is derived from the sprite's X-cell parity
              (no stored byte), so it tracks the X field above and matches the
              on-outline badge. To flip it, nudge the sprite one column. */}
          <dt title="Auto-rotation direction, derived from the sprite's X-cell parity — nudge it one column to flip. Visual CW/CCW is a best-effort guess.">Spin</dt>
          <dd>{spin === 'cw' ? 'Clockwise' : 'Counterclockwise'}</dd>
        </>
      )}
      {/* Read-only placement-parity variants (data/sprite-parity-variants.ts):
          behaviour picked by the spawn cell's X/Y parity — direction phases,
          spawn payloads, generator modes… Tracks the X/Y fields above. */}
      {variantRows.map((r, i) => (
        <Fragment key={`pv${i}`}>
          <dt title={r.hint}>{r.label}</dt>
          <dd title={r.hint}>{r.value}</dd>
        </Fragment>
      ))}
      {/* Read-only behavior geometry (data/sprite-behavior-extents.ts): trigger
          zones, patrol extents, orbits, runtime-snap anchors — the textual twin
          of the canvas's selection overlay. */}
      {extentRows.map((r, i) => (
        <Fragment key={`bx${i}`}>
          <dt title={r.hint}>{r.label}</dt>
          <dd title={r.hint}>{r.value}</dd>
        </Fragment>
      ))}
      {/* Engine instance limit (data/sprite-level-caps.ts). 'placement' caps
          (non-resetting counters) are warning-grade when exceeded; 'alive'
          guards (cleared on despawn) are info-only — extra placements are a
          normal pattern (left/right spawn-point pairs, sequential machines). */}
      {cap && cap.cap.kind === 'placement' && (
        <>
          <dt title={cap.cap.cite}>Instance cap</dt>
          <dd
            className={cap.exceeded ? 'se-props__cap--exceeded' : undefined}
            title={cap.cap.cite}
          >
            {cap.count}/{cap.cap.max} placed{cap.exceeded ? ' — extras may not spawn' : ''}
          </dd>
        </>
      )}
      {cap && cap.cap.kind === 'alive' && (
        <>
          <dt title={[cap.cap.note, cap.cap.cite].filter(Boolean).join('\n\n')}>Active limit</dt>
          <dd title={[cap.cap.note, cap.cap.cite].filter(Boolean).join('\n\n')}>
            {cap.cap.max === 1 ? '1 at a time' : `${cap.cap.max} at a time`} · {cap.count} placed
            {cap.count > cap.cap.max ? ' — extras take turns spawning' : ''}
          </dd>
        </>
      )}
      {props.map((p, i) => (
        <Fragment key={i}>
          <dt title={p.tooltip}>{p.label}</dt>
          <dd className="se-props__computed" title={p.tooltip}>
            {p.value}
          </dd>
        </Fragment>
      ))}
    </>
  )
}

function ExitProps({
  exit,
  dispatchLevel
}: {
  exit: ScreenExit
  dispatchLevel: Dispatch<LevelAction>
}): JSX.Element {
  const dest = exit.variant === 'warp' ? getLevel(exit.destLevelRecordId) : undefined
  return (
    <dl className="se-props__list">
      <dt>Kind</dt>
      <dd>
        <span className="se-props__id-kind">
          {exit.variant === 'warp' ? 'Screen Exit · Warp' : 'Screen Exit · Minibattle'}
        </span>
      </dd>
      {/* Variant toggle (E2): converts the record's payload wholesale (the
          reducer maps dest ↔ return geometry; serializer encodes by byte1
          range). */}
      <dd className="se-props__variant-row">
        <button
          type="button"
          className="se-props__variant-toggle"
          onClick={() =>
            dispatchLevel({
              type: 'setExitVariant',
              uid: exit.uid!,
              variant: exit.variant === 'warp' ? 'minibattle' : 'warp'
            })
          }
          title={
            exit.variant === 'warp'
              ? 'Convert to a minibattle exit (enters a 2-player minigame room; the dest cell becomes the return point).'
              : 'Convert to a warp exit (the return point becomes the destination).'
          }
        >
          {exit.variant === 'warp' ? 'Convert to Minibattle' : 'Convert to Warp'}
        </button>
      </dd>
      {exit.variant === 'warp' && (
        <>
          <dt>Destination</dt>
          <dd className="se-props__desc">{dest ? `${dest.slot} ${dest.name}` : '—'}</dd>
        </>
      )}
      <PropertyFields
        entity={exit}
        fields={exitFields(exit)}
        onPatch={(p) => dispatchLevel({ type: 'setExitFields', uid: exit.uid!, patch: p })}
      />
      {exit.variant === 'warp' && (
        <>
          <dt>Hint</dt>
          <dd className="se-props__desc">Double-click the marker to jump.</dd>
        </>
      )}
    </dl>
  )
}
