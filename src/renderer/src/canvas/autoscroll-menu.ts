// Context-menu items for the canvas autoscroll overlay: a right-clicked
// checkpoint node, or empty space beside a shown path (append). Each item runs
// one edit op (lib/autoscroll-edit.ts) and hands the result to `onCommit`.

import { AUTOSCROLL_MAX_SPEED } from 'snes-framework/autoscroll-model'
import type { ContextMenuItem } from '../ContextMenu'
import type { CanvasAutoscroll } from '../Canvas'
import { hex0x } from '../lib/hex'
import {
  checkpointAfter,
  checkpointFromCenter,
  getCheckpoint,
  insertCheckpoint,
  setCheckpoint,
  setSequenceEnd,
  setTrackStart,
  trackLabel,
  type CheckpointRef
} from '../lib/autoscroll-edit'

const NO_ROOM = 'No free bytes in the 376-byte autoscroll stream — remove a checkpoint first.'

export function checkpointMenuItems(
  as: CanvasAutoscroll,
  hit: CheckpointRef & { track: number },
  onOpenWindow: (track: number) => void
): ContextMenuItem[] {
  const model = as.overlay.model
  const c = getCheckpoint(model, hit)
  const seq = model.sequences[hit.sequence]
  if (!c || !seq) return []
  const isLast = hit.checkpoint === seq.checkpoints.length - 1
  const start = model.tracks[hit.track]
  const faster = Math.min(AUTOSCROLL_MAX_SPEED, c.speed + 1)
  const slower = Math.max(1, c.speed - 1)
  const items: ContextMenuItem[] = [
    {
      label: `Insert checkpoint after #${hit.checkpoint}`,
      onClick: () => as.onCommit(insertCheckpoint(model, hit.sequence, hit.checkpoint + 1, checkpointAfter(model, hit)!), NO_ROOM)
    },
    {
      label: `Insert checkpoint before #${hit.checkpoint}`,
      onClick: () => as.onCommit(insertCheckpoint(model, hit.sequence, hit.checkpoint, { ...c }), NO_ROOM)
    },
    {
      label: `Faster (speed ${hex0x(c.speed)} → ${hex0x(faster)})`,
      disabled: c.speed >= AUTOSCROLL_MAX_SPEED,
      onClick: () => as.onCommit(setCheckpoint(model, hit, { speed: faster }))
    },
    {
      label: `Slower (speed ${hex0x(c.speed)} → ${hex0x(slower)})`,
      disabled: c.speed <= 1,
      onClick: () => as.onCommit(setCheckpoint(model, hit, { speed: slower }))
    },
    {
      label: `Start ${trackLabel(hit.track)} here`,
      disabled: !!start && start.sequence === hit.sequence && start.checkpoint === hit.checkpoint,
      onClick: () => as.onCommit(setTrackStart(model, hit.track, hit))
    }
  ]
  if (isLast) {
    const next = seq.end === 0xff ? 0xfe : 0xff
    items.push({
      label: next === 0xfe ? 'End: return to normal scrolling (0xFE)' : 'End: lock the camera (0xFF)',
      onClick: () => as.onCommit(setSequenceEnd(model, hit.sequence, next))
    })
  }
  items.push(
    {
      label: `Delete checkpoint #${hit.checkpoint}`,
      onClick: () => as.onDeleteCheckpoint(hit)
    },
    { label: 'Open in Autoscroll window…', onClick: () => onOpenWindow(hit.track) }
  )
  return items
}

export function appendMenuItems(as: CanvasAutoscroll, wx: number, wy: number): ContextMenuItem[] {
  const model = as.overlay.model
  const at = checkpointFromCenter(wx, wy)
  return as.overlay.tracks.map((track) => {
    const t = model.tracks[track]!
    const seq = model.sequences[t.sequence]!
    const last = seq.checkpoints[seq.checkpoints.length - 1]
    return {
      label: `Append checkpoint to ${trackLabel(track)} here (X ${hex0x(at.x)}, Y ${hex0x(at.y)})`,
      onClick: () =>
        as.onCommit(insertCheckpoint(model, t.sequence, seq.checkpoints.length, { ...at, speed: last?.speed ?? 8 }), NO_ROOM)
    }
  })
}
