import { useEffect, useRef } from "react"
import type { Sound } from "@/lib/api/sounds"
import type { FlaggedSegment } from "@/lib/api/videos"
import {
  clamp,
  createItem,
  gapAt,
  moveItem,
  newKey,
  resizeItem,
  setItemTimes,
  tickStep,
  type EditItem,
} from "@/lib/edits"
import { formatTimestamp } from "@/lib/format"
import { cn } from "@/lib/utils"

export type ItemsUpdate = (update: (previous: EditItem[]) => EditItem[]) => void

type Drag =
  | { kind: "move"; key: string; grab: number }
  | { kind: "resize"; key: string; edge: "start" | "end" }
  | { kind: "create"; key: string; from: number }

// Pointer travel before a press counts as a drag (so a click only selects).
const DRAG_THRESHOLD_PX = 3

const ITEM_STYLE: Record<EditItem["sound_type"], string> = {
  beep: "bg-amber-500 text-amber-950",
  clip: "bg-sky-400 text-sky-950",
  mute: "bg-zinc-500 text-white",
}

/** Red line at the current playback position, moved every frame without re-rendering React. */
function Playhead({ video, pxPerSecond }: { video: HTMLVideoElement | null; pxPerSecond: number }) {
  const lineRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!video) return
    let frame = 0
    const tick = () => {
      if (lineRef.current) lineRef.current.style.transform = `translateX(${video.currentTime * pxPerSecond}px)`
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [video, pxPerSecond])
  return <div ref={lineRef} className="pointer-events-none absolute inset-y-0 left-0 z-20 w-0.5 bg-red-500" />
}

/**
 * Two tracks on one time axis.
 * Original: flagged segments shaded; click to seek.
 * Replace: the edit items. Drag an item to move it, drag its edges to resize,
 * drag on empty space to add a beep. Items never overlap.
 */
export function EditTimeline({
  duration,
  pxPerSecond,
  items,
  segments,
  sounds,
  selectedKey,
  video,
  disabled,
  onSelect,
  onItemsChange,
  onSeek,
}: {
  duration: number
  pxPerSecond: number
  items: EditItem[]
  segments: FlaggedSegment[]
  sounds: Sound[]
  selectedKey: string | null
  video: HTMLVideoElement | null
  disabled: boolean
  onSelect: (key: string | null) => void
  onItemsChange: ItemsUpdate
  onSeek: (seconds: number) => void
}) {
  const contentRef = useRef<HTMLDivElement>(null)
  const width = Math.max(1, Math.ceil(duration * pxPerSecond))
  const step = tickStep(pxPerSecond)
  const ticks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step)
  const soundNames = new Map(sounds.map((sound) => [sound.id, sound.name]))

  function timeAt(clientX: number): number {
    const rect = contentRef.current?.getBoundingClientRect()
    if (!rect) return 0
    return clamp((clientX - rect.left) / pxPerSecond, 0, duration)
  }

  function beginDrag(event: React.PointerEvent, drag: Drag) {
    if (event.button !== 0 || disabled) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    let moved = false

    const onMove = (moveEvent: PointerEvent) => {
      if (!moved && Math.abs(moveEvent.clientX - startX) < DRAG_THRESHOLD_PX) return
      moved = true
      const time = timeAt(moveEvent.clientX)
      if (drag.kind === "move") {
        onItemsChange((previous) => moveItem(previous, drag.key, time - drag.grab, duration))
      } else if (drag.kind === "resize") {
        onItemsChange((previous) => resizeItem(previous, drag.key, drag.edge, time, duration))
      } else {
        onItemsChange((previous) =>
          previous.some((item) => item.key === drag.key)
            ? setItemTimes(previous, drag.key, Math.min(drag.from, time), Math.max(drag.from, time), duration)
            : (createItem(previous, drag.from, time, duration, drag.key) ?? previous),
        )
      }
    }
    const onUp = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      if (drag.kind === "create" && moved) onSelect(drag.key)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  function seekFromPointer(event: React.PointerEvent) {
    if (event.button !== 0) return
    onSeek(timeAt(event.clientX))
  }

  return (
    <div className={cn("flex select-none text-xs", disabled && "pointer-events-none opacity-60")}>
      <div className="w-16 shrink-0 text-muted-foreground">
        <div className="h-5" />
        <div className="flex h-12 items-center">Original</div>
        <div className="flex h-11 items-center">Replace</div>
      </div>

      <div className="relative min-w-0 flex-1 overflow-x-auto rounded-md border border-border">
        <div ref={contentRef} className="relative" style={{ width }}>
          <Playhead video={video} pxPerSecond={pxPerSecond} />

          <div className="relative h-5 cursor-pointer border-b border-border" onPointerDown={seekFromPointer}>
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute top-0.5 border-l border-border pl-1 text-[10px] text-muted-foreground"
                style={{ left: tick * pxPerSecond }}
              >
                {formatTimestamp(tick)}
              </span>
            ))}
          </div>

          <div
            className="relative h-12 cursor-pointer border-b border-border bg-muted/40"
            onPointerDown={seekFromPointer}
            aria-label="Original audio with flagged segments"
          >
            {segments.map((segment) => (
              <div
                key={segment.id}
                title={`${formatTimestamp(segment.start_time)} ${segment.matched_text ?? ""}`}
                className="absolute inset-y-0 bg-amber-500/25"
                style={{
                  left: segment.start_time * pxPerSecond,
                  width: Math.max(2, (segment.end_time - segment.start_time) * pxPerSecond),
                }}
              />
            ))}
          </div>

          <div
            className="relative h-11 cursor-crosshair bg-muted/20"
            aria-label="Replacement track"
            onPointerDown={(event) => {
              const time = timeAt(event.clientX)
              onSelect(null)
              if (gapAt(items, time, duration)) beginDrag(event, { kind: "create", key: newKey(), from: time })
            }}
          >
            {items.map((item) => {
              const left = item.start_time * pxPerSecond
              const itemWidth = Math.max(4, (item.end_time - item.start_time) * pxPerSecond)
              const label =
                item.sound_type === "clip"
                  ? (soundNames.get(item.audio_clip_id ?? "") ?? "sound")
                  : item.sound_type
              return (
                <div
                  key={item.key}
                  role="button"
                  tabIndex={-1}
                  aria-label={`${label} ${formatTimestamp(item.start_time)} to ${formatTimestamp(item.end_time)}`}
                  aria-pressed={item.key === selectedKey}
                  className={cn(
                    "absolute top-1 bottom-1 flex cursor-grab items-center justify-center overflow-hidden rounded px-1 text-[10px] font-medium active:cursor-grabbing",
                    ITEM_STYLE[item.sound_type],
                    item.key === selectedKey && "ring-2 ring-foreground",
                  )}
                  style={{ left, width: itemWidth }}
                  onPointerDown={(event) => {
                    onSelect(item.key)
                    beginDrag(event, { kind: "move", key: item.key, grab: timeAt(event.clientX) - item.start_time })
                  }}
                >
                  <span className="pointer-events-none truncate">{label}</span>
                  {(["start", "end"] as const).map((edge) => (
                    <div
                      key={edge}
                      className={cn(
                        "absolute inset-y-0 w-1.5 cursor-ew-resize bg-black/20 hover:bg-black/40",
                        edge === "start" ? "left-0" : "right-0",
                      )}
                      onPointerDown={(event) => {
                        onSelect(item.key)
                        beginDrag(event, { kind: "resize", key: item.key, edge })
                      }}
                    />
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
