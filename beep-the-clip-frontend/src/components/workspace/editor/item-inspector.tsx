import { Trash2 } from "lucide-react"
import { useId } from "react"
import { Button } from "@/components/ui/button"
import type { SoundType } from "@/lib/api/edits"
import type { Sound } from "@/lib/api/sounds"
import type { FlaggedSegment } from "@/lib/api/videos"
import { changeSoundType, type EditItem } from "@/lib/edits"
import { formatTimestamp } from "@/lib/format"
import { cn } from "@/lib/utils"

const TYPES: { value: SoundType; label: string }[] = [
  { value: "beep", label: "Beep" },
  { value: "clip", label: "Sound" },
  { value: "mute", label: "Mute" },
]

const FIELD =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"

/** Number input that applies its value on blur or Enter, and resets when the item changes. */
function NumberField({
  label,
  value,
  step,
  min,
  max,
  onCommit,
}: {
  label: string
  value: number
  step: number
  min?: number
  max?: number
  onCommit: (value: number) => void
}) {
  const id = useId()
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <input
        // Re-mount when the stored value changes, so the field shows the clamped result.
        key={value}
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        max={max}
        defaultValue={Number(value.toFixed(3))}
        className={FIELD}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur()
        }}
        onBlur={(event) => {
          const parsed = Number.parseFloat(event.currentTarget.value)
          if (Number.isFinite(parsed) && parsed !== value) onCommit(parsed)
          else event.currentTarget.value = String(Number(value.toFixed(3)))
        }}
      />
    </div>
  )
}

/** Settings of the selected edit item. */
export function ItemInspector({
  item,
  sounds,
  segment,
  onTimes,
  onPatch,
  onDelete,
}: {
  item: EditItem
  sounds: Sound[]
  segment: FlaggedSegment | undefined
  onTimes: (start: number, end: number) => void
  onPatch: (patch: Partial<EditItem>) => void
  onDelete: () => void
}) {
  const soundSelectId = useId()
  const volumeId = useId()
  const span = item.end_time - item.start_time
  const sound = item.audio_clip_id ? sounds.find((candidate) => candidate.id === item.audio_clip_id) : undefined
  const remaining = sound?.duration_seconds != null ? sound.duration_seconds - item.clip_offset : null

  let note: string | null = null
  if (item.sound_type === "clip" && !sound) note = "This sound is no longer in the library. Pick another one."
  else if (remaining !== null && remaining > span + 0.01)
    note = `The sound is longer than this edit and will be cut at ${formatTimestamp(item.end_time)}.`
  else if (remaining !== null && remaining < span - 0.01)
    note = "The sound is shorter than this edit. The rest stays silent."

  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">Selected edit</h3>
          <p className="text-xs text-muted-foreground">
            {formatTimestamp(item.start_time)}–{formatTimestamp(item.end_time)} · original audio is muted here
          </p>
        </div>
        {segment && (
          <p className="text-right text-xs text-muted-foreground">
            Matched “{segment.matched_text ?? "—"}” · {Math.round(segment.confidence)}%
          </p>
        )}
      </div>

      <div className="inline-flex rounded-lg border border-border bg-muted p-0.5" role="group" aria-label="Replace with">
        {TYPES.map((type) => {
          const unavailable = type.value === "clip" && sounds.length === 0
          return (
            <button
              key={type.value}
              type="button"
              disabled={unavailable}
              title={unavailable ? "Add a sound to the library first" : undefined}
              aria-pressed={item.sound_type === type.value}
              onClick={() => onPatch(changeSoundType(item, type.value, sounds[0]?.id ?? null))}
              className={cn(
                "rounded-md px-3 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                item.sound_type === type.value
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {type.label}
            </button>
          )
        })}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <NumberField label="Start (s)" value={item.start_time} step={0.01} min={0} onCommit={(v) => onTimes(v, item.end_time)} />
        <NumberField label="End (s)" value={item.end_time} step={0.01} min={0} onCommit={(v) => onTimes(item.start_time, v)} />

        {item.sound_type === "beep" && (
          <NumberField
            label="Beep pitch (Hz)"
            value={item.beep_frequency_hz}
            step={50}
            min={200}
            max={4000}
            onCommit={(v) => onPatch({ beep_frequency_hz: Math.round(Math.min(4000, Math.max(200, v))) })}
          />
        )}

        {item.sound_type === "clip" && (
          <>
            <div className="space-y-1">
              <label htmlFor={soundSelectId} className="text-xs text-muted-foreground">
                Sound
              </label>
              <select
                id={soundSelectId}
                className={FIELD}
                value={item.audio_clip_id ?? ""}
                onChange={(event) => onPatch({ audio_clip_id: event.target.value })}
              >
                {!sound && <option value="">Missing sound</option>}
                {sounds.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                    {option.duration_seconds != null ? ` (${formatTimestamp(option.duration_seconds)})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <NumberField
              label="Start sound at (s)"
              value={item.clip_offset}
              step={0.01}
              min={0}
              onCommit={(v) => onPatch({ clip_offset: Math.max(0, v) })}
            />
          </>
        )}

        {item.sound_type !== "mute" && (
          <div className="space-y-1">
            <label htmlFor={volumeId} className="text-xs text-muted-foreground">
              Volume {Math.round(item.volume * 100)}%
            </label>
            <input
              id={volumeId}
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={item.volume}
              onChange={(event) => onPatch({ volume: Number(event.target.value) })}
              className="h-8 w-full accent-primary"
            />
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className={cn("text-xs", note ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
          {note ?? (item.volume > 1 ? "Volume above 100% plays at 100% in the preview." : "")}
        </p>
        <Button type="button" variant="destructive" size="sm" className="gap-1.5" onClick={onDelete}>
          <Trash2 className="size-3.5" />
          Delete edit
        </Button>
      </div>
    </div>
  )
}
