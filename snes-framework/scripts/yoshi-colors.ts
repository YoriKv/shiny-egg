// Per-level Yoshi-color table editing — the `DATA_yoshi_level_colors` LUT in
// Bank02.asm: 72 `db` bytes, indexed by translevel slot (world*12+level), value =
// Yoshi color id 0..7 ($00 green, $01 light-blue, $02 yellow, $03 red, $04 pink,
// $05 cyan, $06 purple, $07 brown). The engine reads it at level load
// (Bank17 CODE_17E729: `LDX CurrentLevelFromMap; LDA DATA_yoshi_level_colors,x`)
// and the color id selects a Yoshi palette row (DATA_yoshi_palette_ptrs → a run
// in DATA_master_palette_rom_blob), so the World Map panel's dropdown previews
// the actual palette row those ids point at.
//
// Editor-owned via the `;@editable:yoshi-level-colors` region; the splice is
// byte-preserving (only a CHANGED byte's hex digits are rewritten), like
// island-tilemap.ts / world-map.ts — a no-change save round-trips to base
// byte-for-byte. Fixed length, so no byte budget.

import { findRegion } from './asm/markers.ts';
import { applyEdits } from './asm/text-literals.ts';
import { dataByteEdits, findRegionDataBytes } from './asm/data-words.ts';
import type { YoshiColorsModel } from './types.ts';

/** The asm file the table lives in (workRoot-relative). */
export const YOSHI_COLORS_FILE = 'yi/Banks/Bank02.asm';
/** The `;@editable` region wrapping the table. */
export const YOSHI_COLORS_REGION = 'yoshi-level-colors';
/** The `db` run's base label. */
export const YOSHI_COLORS_LABEL = 'DATA_yoshi_level_colors';
/** Translevel slots the table covers (6 worlds × 12 = the full 0x00..0x47 space). */
export const YOSHI_COLOR_SLOTS = 72;
/** Highest valid Yoshi color id (8 colors, 0..7). */
export const YOSHI_COLOR_MAX = 7;

export type SerializeResult = { ok: true; text: string } | { ok: false; error: string };

/** Parse the in-level table's `db` bytes into `colors[translevelId]`. Throws if
 *  the `;@editable` markers are absent. `mapColors` is filled by the caller from
 *  the separate Bank17 file ({@link parseMapYoshiColors}). */
export function parseYoshiColors(fileText: string): Pick<YoshiColorsModel, 'colors'> {
  if (!findRegion(fileText, YOSHI_COLORS_REGION)) {
    throw new Error(`Missing ;@editable:${YOSHI_COLORS_REGION} markers.`);
  }
  const bytes = findRegionDataBytes(fileText, YOSHI_COLORS_REGION, YOSHI_COLORS_LABEL);
  const colors = new Array<number>(YOSHI_COLOR_SLOTS).fill(0);
  for (const b of bytes) {
    if (b.byteOffset < YOSHI_COLOR_SLOTS) colors[b.byteOffset] = b.value;
  }
  return { colors };
}

// ── World-map Yoshi colors ──────────────────────────────────────────────────
// `DATA_map_yoshi_level_colors` in Bank17.asm: a SEPARATE per-translevel table
// picking the overworld Yoshi's 3-color palette (index into
// DATA_map_active_yoshi_color_ptr, 0..9 — its own id order, unrelated to the
// in-level color ids). CODE_17C6EC loads byte [slot] and byte [slot+1] (the next
// slot's Yoshi). Only 68 bytes: World 6's slots 8..11 have no entry.

/** The asm file the world-map table lives in (workRoot-relative). */
export const MAP_YOSHI_COLORS_FILE = 'yi/Banks/Bank17.asm';
/** The `;@editable` region wrapping the world-map table. */
export const MAP_YOSHI_COLORS_REGION = 'map-yoshi-level-colors';
/** The world-map table's friendly label. */
export const MAP_YOSHI_COLORS_LABEL = 'DATA_map_yoshi_level_colors';
/** The table's auto label (same address) — present in every symbol map,
 *  including vendored ones that predate the friendly alias. */
export const MAP_YOSHI_COLORS_AUTO_LABEL = 'DATA_17C694';
/** Translevel slots the world-map table covers (0x00..0x43). */
export const MAP_YOSHI_COLOR_SLOTS = 68;
/** Highest valid map Yoshi color id (DATA_map_active_yoshi_color_ptr has 10 entries). */
export const MAP_YOSHI_COLOR_MAX = 9;

/** The world-map table's byte run. Region-scoped when the markers exist, else a
 *  plain label scan (an overlay that predates the region still LOADS; only a
 *  save needs the markers). Accepts either label (pre-alias overlays carry only
 *  the auto name). */
function mapYoshiBytes(fileText: string) {
  const label = fileText.includes(`${MAP_YOSHI_COLORS_LABEL}:`) ? MAP_YOSHI_COLORS_LABEL : MAP_YOSHI_COLORS_AUTO_LABEL;
  return findRegionDataBytes(fileText, MAP_YOSHI_COLORS_REGION, label);
}

/** Parse the world-map table into `mapColors[translevelId]` (length
 *  {@link MAP_YOSHI_COLOR_SLOTS}). Throws if the table label is absent. */
export function parseMapYoshiColors(fileText: string): number[] {
  const colors = new Array<number>(MAP_YOSHI_COLOR_SLOTS).fill(0);
  for (const b of mapYoshiBytes(fileText)) {
    if (b.byteOffset < MAP_YOSHI_COLOR_SLOTS) colors[b.byteOffset] = b.value;
  }
  return colors;
}

/** Splice edited world-map color ids into the region (format-preserving; only
 *  changed bytes are touched, only changed slots are validated). */
export function serializeMapYoshiColors(fileText: string, mapColors: number[]): SerializeResult {
  if (!findRegion(fileText, MAP_YOSHI_COLORS_REGION)) {
    return {
      ok: false,
      error:
        `Missing ;@editable:${MAP_YOSHI_COLORS_REGION} markers — the overlay predates the editable ` +
        'world-map Yoshi-color table. Upgrade the overlay (Project menu) and retry.'
    };
  }
  const bytes = mapYoshiBytes(fileText);
  if (bytes.length !== MAP_YOSHI_COLOR_SLOTS) {
    return { ok: false, error: `World-map Yoshi-color table has ${bytes.length} bytes; expected ${MAP_YOSHI_COLOR_SLOTS} (out of date?).` };
  }
  const changes = new Map<number, number>();
  for (let i = 0; i < MAP_YOSHI_COLOR_SLOTS; i++) {
    const v = mapColors[i];
    if (v === bytes[i]!.value) continue;
    if (!Number.isInteger(v) || v! < 0 || v! > MAP_YOSHI_COLOR_MAX) {
      return { ok: false, error: `Map Yoshi color for slot 0x${i.toString(16).toUpperCase()} is ${v}; must be 0..${MAP_YOSHI_COLOR_MAX}.` };
    }
    changes.set(i, v!);
  }
  return { ok: true, text: applyEdits(fileText, dataByteEdits(bytes, changes)) };
}

/**
 * Splice the edited color ids back into the region → edited text
 * (format-preserving; only bytes whose value changed are touched). Validates
 * only CHANGED slots (0..7), so an unchanged odd base byte is never rejected.
 * Throws nothing — returns an error result the resource layer surfaces.
 */
export function serializeYoshiColors(fileText: string, model: Pick<YoshiColorsModel, 'colors'>): SerializeResult {
  if (!findRegion(fileText, YOSHI_COLORS_REGION)) {
    return {
      ok: false,
      error:
        `Missing ;@editable:${YOSHI_COLORS_REGION} markers — the overlay predates the editable ` +
        'Yoshi-color table. Upgrade the overlay (Project menu) and retry.'
    };
  }
  // Absolute-offset byte tokens (findRegionDataBytes already shifted hexStart/End
  // into the full text), so dataByteEdits → applyEdits splices the whole file.
  const bytes = findRegionDataBytes(fileText, YOSHI_COLORS_REGION, YOSHI_COLORS_LABEL);
  if (bytes.length !== YOSHI_COLOR_SLOTS) {
    return { ok: false, error: `Yoshi-color table has ${bytes.length} bytes; expected ${YOSHI_COLOR_SLOTS} (out of date?).` };
  }
  const changes = new Map<number, number>();
  for (let i = 0; i < YOSHI_COLOR_SLOTS; i++) {
    const v = model.colors[i];
    if (v === bytes[i]!.value) continue; // unchanged — never re-validate an odd base byte
    if (!Number.isInteger(v) || v < 0 || v > YOSHI_COLOR_MAX) {
      return { ok: false, error: `Yoshi color for slot 0x${i.toString(16).toUpperCase()} is ${v}; must be 0..${YOSHI_COLOR_MAX}.` };
    }
    changes.set(i, v);
  }
  return { ok: true, text: applyEdits(fileText, dataByteEdits(bytes, changes)) };
}
