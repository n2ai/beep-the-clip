/**
 * Pure helpers for the audio edit template. Items never overlap (touching is allowed),
 * matching the backend rule; every function here keeps that true.
 */
import type { SoundType, TemplateItem, TemplateItemInput } from "@/lib/api/edits"
import type { FlaggedSegment } from "@/lib/api/videos"

export const MIN_ITEM_SECONDS = 0.05
export const NUDGE_SECONDS = 0.05
export const NEW_ITEM_SECONDS = 0.5
export const DEFAULT_BEEP_HZ = 1000
export const MIN_PX_PER_SECOND = 10
export const MAX_PX_PER_SECOND = 400

/** A template item in the editor, with a stable key for React and drag state. */
export interface EditItem extends TemplateItemInput {
  key: string
}

interface Span {
  min: number
  max: number
}

const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/** Millisecond precision is plenty for audio edits and keeps saved values readable. */
function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000
}

export function newKey(): string {
  return crypto.randomUUID()
}

export function sortItems<T extends { start_time: number; end_time: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.start_time - b.start_time || a.end_time - b.end_time)
}

export function fromTemplate(items: TemplateItem[]): EditItem[] {
  return sortItems(
    items.map((item) => ({
      key: item.id ?? newKey(),
      start_time: item.start_time,
      end_time: item.end_time,
      sound_type: item.sound_type,
      audio_clip_id: item.audio_clip_id,
      clip_offset: item.clip_offset,
      volume: item.volume,
      beep_frequency_hz: item.beep_frequency_hz,
      segment_id: item.segment_id,
    })),
  )
}

export function toTemplate(items: EditItem[]): TemplateItemInput[] {
  return sortItems(items).map((item) => ({
    start_time: item.start_time,
    end_time: item.end_time,
    sound_type: item.sound_type,
    audio_clip_id: item.sound_type === "clip" ? item.audio_clip_id : null,
    clip_offset: item.sound_type === "clip" ? item.clip_offset : 0,
    volume: item.volume,
    beep_frequency_hz: item.beep_frequency_hz,
    segment_id: item.segment_id,
  }))
}

export function beepItem(start: number, end: number, segmentId: string | null = null, key = newKey()): EditItem {
  return {
    key,
    start_time: round(start),
    end_time: round(end),
    sound_type: "beep",
    audio_clip_id: null,
    clip_offset: 0,
    volume: 1,
    beep_frequency_hz: DEFAULT_BEEP_HZ,
    segment_id: segmentId,
  }
}

/** Same rule as the backend default: one beep per flagged segment, overlapping ones merged. */
export function defaultItemsFromSegments(segments: FlaggedSegment[]): EditItem[] {
  const items: EditItem[] = []
  for (const segment of sortItems(segments)) {
    if (segment.end_time <= segment.start_time) continue
    const last = items[items.length - 1]
    if (last && segment.start_time < last.end_time) {
      last.end_time = Math.max(last.end_time, round(segment.end_time))
      continue
    }
    items.push(beepItem(segment.start_time, segment.end_time, segment.id))
  }
  return items
}

/** The item playing at `time` (start inclusive, end exclusive). */
export function itemAt(items: EditItem[], time: number): EditItem | null {
  return items.find((item) => time >= item.start_time && time < item.end_time) ?? null
}

/** Free space around one item: previous item's end to next item's start. */
function room(items: EditItem[], key: string, duration: number): Span {
  const sorted = sortItems(items)
  const index = sorted.findIndex((item) => item.key === key)
  const previous = index > 0 ? sorted[index - 1] : undefined
  const next = index >= 0 ? sorted[index + 1] : undefined
  return { min: previous ? previous.end_time : 0, max: next ? next.start_time : duration }
}

/** The empty gap containing `time`, or null when `time` is inside an item. */
export function gapAt(items: EditItem[], time: number, duration: number): Span | null {
  if (itemAt(items, time)) return null
  let min = 0
  let max = duration
  for (const item of items) {
    if (item.end_time <= time) min = Math.max(min, item.end_time)
    if (item.start_time >= time) max = Math.min(max, item.start_time)
  }
  return max - min >= MIN_ITEM_SECONDS ? { min, max } : null
}

function replaceItem(items: EditItem[], key: string, change: (item: EditItem) => EditItem): EditItem[] {
  return items.map((item) => (item.key === key ? change(item) : item))
}

/** Move an item, keeping its length, without crossing its neighbours. */
export function moveItem(items: EditItem[], key: string, start: number, duration: number): EditItem[] {
  const target = items.find((item) => item.key === key)
  if (!target) return items
  const { min, max } = room(items, key, duration)
  const length = target.end_time - target.start_time
  const newStart = round(clamp(start, min, Math.max(min, max - length)))
  return replaceItem(items, key, (item) => ({ ...item, start_time: newStart, end_time: round(newStart + length) }))
}

/** Drag one edge of an item. The other edge stays; the item keeps its minimum length. */
export function resizeItem(
  items: EditItem[],
  key: string,
  edge: "start" | "end",
  time: number,
  duration: number,
): EditItem[] {
  const target = items.find((item) => item.key === key)
  if (!target) return items
  const { min, max } = room(items, key, duration)
  return replaceItem(items, key, (item) =>
    edge === "start"
      ? { ...item, start_time: round(clamp(time, min, item.end_time - MIN_ITEM_SECONDS)) }
      : { ...item, end_time: round(clamp(time, item.start_time + MIN_ITEM_SECONDS, max)) },
  )
}

/** Set both edges at once (typed values), clamped to the item's free space. */
export function setItemTimes(
  items: EditItem[],
  key: string,
  start: number,
  end: number,
  duration: number,
): EditItem[] {
  if (!items.some((item) => item.key === key)) return items
  const { min, max } = room(items, key, duration)
  const newStart = round(clamp(start, min, max - MIN_ITEM_SECONDS))
  const newEnd = round(clamp(end, newStart + MIN_ITEM_SECONDS, max))
  return replaceItem(items, key, (item) => ({ ...item, start_time: newStart, end_time: newEnd }))
}

/** A beep spanning from..to, limited to the gap that contains `from`. Null if there is no room. */
export function createItem(
  items: EditItem[],
  from: number,
  to: number,
  duration: number,
  key = newKey(),
): EditItem[] | null {
  const gap = gapAt(items, from, duration)
  if (!gap) return null
  const start = clamp(Math.min(from, to), gap.min, gap.max)
  const end = clamp(Math.max(from, to), gap.min, gap.max)
  if (end - start < MIN_ITEM_SECONDS) return null
  return sortItems([...items, beepItem(start, end, null, key)])
}

/** A beep of NEW_ITEM_SECONDS at `time` (shorter if the gap is smaller). Null if `time` is inside an item. */
export function addItemAt(items: EditItem[], time: number, duration: number, key = newKey()): EditItem[] | null {
  const gap = gapAt(items, time, duration)
  if (!gap) return null
  let start = time
  let end = Math.min(time + NEW_ITEM_SECONDS, gap.max)
  if (end - start < MIN_ITEM_SECONDS) {
    end = gap.max
    start = Math.max(gap.min, end - NEW_ITEM_SECONDS)
  }
  return createItem(items, start, end, duration, key)
}

export function updateItem(items: EditItem[], key: string, patch: Partial<EditItem>): EditItem[] {
  return replaceItem(items, key, (item) => ({ ...item, ...patch, key: item.key }))
}

export function removeItem(items: EditItem[], key: string): EditItem[] {
  return items.filter((item) => item.key !== key)
}

export function changeSoundType(item: EditItem, soundType: SoundType, fallbackSoundId: string | null): Partial<EditItem> {
  if (soundType === "clip") {
    return { sound_type: "clip", audio_clip_id: item.audio_clip_id ?? fallbackSoundId, clip_offset: item.clip_offset }
  }
  return { sound_type: soundType, audio_clip_id: null, clip_offset: 0 }
}

/** Ruler tick spacing in seconds so labels are at least `minGapPx` apart. */
export function tickStep(pxPerSecond: number, minGapPx = 64): number {
  return TICK_STEPS.find((step) => step * pxPerSecond >= minGapPx) ?? TICK_STEPS[TICK_STEPS.length - 1]
}
