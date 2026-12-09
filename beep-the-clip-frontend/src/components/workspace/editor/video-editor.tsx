import { Loader, Plus, RotateCcw, Save } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { EditTimeline, type ItemsUpdate } from "@/components/workspace/editor/edit-timeline"
import { ItemInspector } from "@/components/workspace/editor/item-inspector"
import { SoundLibrary } from "@/components/workspace/editor/sound-library"
import { useEditPreview } from "@/hooks/use-edit-preview"
import { ApiError } from "@/lib/api-client"
import { editsApi } from "@/lib/api/edits"
import { soundsApi, type Sound } from "@/lib/api/sounds"
import type { FlaggedSegment, Video } from "@/lib/api/videos"
import {
  addItemAt,
  clamp,
  defaultItemsFromSegments,
  fromTemplate,
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  moveItem,
  NUDGE_SECONDS,
  removeItem,
  setItemTimes,
  toTemplate,
  updateItem,
  type EditItem,
} from "@/lib/edits"
import { errorMessage } from "@/lib/format"
import { cn } from "@/lib/utils"

const LEGEND = [
  { label: "Beep", className: "bg-amber-500" },
  { label: "Sound", className: "bg-sky-400" },
  { label: "Mute", className: "bg-zinc-500" },
  { label: "Flagged", className: "bg-amber-500/25 ring-1 ring-amber-500/40" },
]

// Presigned sound URLs last 15 minutes; refresh them well before that.
const SOUND_URL_REFRESH_MS = 10 * 60 * 1000

interface SaveError {
  message: string
  conflict: boolean
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
}

/** Audio edit template of one video: timeline, inspector, save, and in-browser preview. */
export function VideoEditor({
  video,
  videoElement,
  duration,
  segments,
  onSeek,
}: {
  video: Video
  videoElement: HTMLVideoElement | null
  duration: number
  segments: FlaggedSegment[]
  onSeek: (seconds: number) => void
}) {
  const [items, setItems] = useState<EditItem[]>([])
  const [revision, setRevision] = useState(0)
  const [persisted, setPersisted] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<SaveError | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const [pxPerSecond, setPxPerSecond] = useState(() =>
    clamp(Math.round(720 / Math.max(duration, 1)), MIN_PX_PER_SECOND, MAX_PX_PER_SECOND),
  )
  const [sounds, setSounds] = useState<Sound[]>([])
  const [soundUrls, setSoundUrls] = useState<Record<string, string>>({})
  const [soundsToken, setSoundsToken] = useState(0)

  useEffect(() => {
    let cancelled = false
    editsApi
      .get(video.id)
      .then((template) => {
        if (cancelled) return
        setItems(fromTemplate(template.items))
        setRevision(template.revision)
        setPersisted(template.persisted)
        setDirty(false)
        setLoadError(null)
        setSelectedKey(null)
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err, "Could not load the edits."))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [video.id, reloadToken])

  // Reload the library (and fresh preview URLs) after it changes, and before the
  // 15-minute presigned URLs used by the preview expire.
  useEffect(() => {
    const timer = window.setInterval(() => setSoundsToken((token) => token + 1), SOUND_URL_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false
    soundsApi
      .list(video.workspace_id)
      .then(async (list) => {
        if (cancelled) return
        setSounds(list)
        const pairs = await Promise.all(
          list.map((sound) =>
            soundsApi
              .playbackUrl(sound.id)
              .then((result) => [sound.id, result.url] as const)
              .catch(() => null),
          ),
        )
        if (!cancelled) setSoundUrls(Object.fromEntries(pairs.filter((pair) => pair !== null)))
      })
      .catch(() => {
        // Without the library the editor still works with beep and mute.
      })
    return () => {
      cancelled = true
    }
  }, [video.workspace_id, soundsToken])

  useEditPreview(videoElement, items, preview, soundUrls)

  const updateItems: ItemsUpdate = useCallback((update) => {
    setItems(update)
    setDirty(true)
    setSaveError(null)
  }, [])

  // Warn before leaving the page with unsaved edits.
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [dirty])

  // Space: play/pause. Delete: remove the selected edit. Arrows: nudge it. Escape: deselect.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (saving || isTyping(event.target)) return
      if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLVideoElement) return
      if (event.key === " ") {
        if (!videoElement) return
        event.preventDefault()
        if (videoElement.paused) void videoElement.play().catch(() => {})
        else videoElement.pause()
        return
      }
      if (!selectedKey) return
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault()
        updateItems((previous) => removeItem(previous, selectedKey))
        setSelectedKey(null)
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault()
        const delta = event.key === "ArrowLeft" ? -NUDGE_SECONDS : NUDGE_SECONDS
        updateItems((previous) => {
          const item = previous.find((candidate) => candidate.key === selectedKey)
          return item ? moveItem(previous, selectedKey, item.start_time + delta, duration) : previous
        })
      } else if (event.key === "Escape") {
        setSelectedKey(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [saving, selectedKey, videoElement, duration, updateItems])

  function addAtPlayhead() {
    const time = videoElement?.currentTime ?? 0
    const added = addItemAt(items, time, duration)
    if (!added) {
      // The playhead is inside an edit: select it instead.
      const existing = items.find((item) => time >= item.start_time && time < item.end_time)
      if (existing) setSelectedKey(existing.key)
      return
    }
    const created = added.find((item) => !items.some((existing) => existing.key === item.key))
    updateItems(() => added)
    if (created) setSelectedKey(created.key)
  }

  function resetToDetected() {
    if (items.length > 0 && !window.confirm("Replace all edits with one beep per flagged segment?")) return
    updateItems(() => defaultItemsFromSegments(segments))
    setSelectedKey(null)
  }

  function reload() {
    setLoading(true)
    setSaveError(null)
    setReloadToken((token) => token + 1)
  }

  async function save() {
    setSaving(true)
    setSaveError(null)
    const selected = items.find((item) => item.key === selectedKey)
    try {
      const template = await editsApi.save(video.id, revision, toTemplate(items))
      const saved = fromTemplate(template.items)
      setItems(saved)
      setRevision(template.revision)
      setPersisted(true)
      setDirty(false)
      // Saved items get server ids as keys; keep the same span selected.
      const reselected = selected
        ? saved.find((item) => item.start_time === selected.start_time && item.end_time === selected.end_time)
        : undefined
      setSelectedKey(reselected?.key ?? null)
    } catch (err) {
      setSaveError({
        message: errorMessage(err, "Could not save the edits."),
        conflict: err instanceof ApiError && err.status === 409,
      })
    } finally {
      setSaving(false)
    }
  }

  const selected = items.find((item) => item.key === selectedKey) ?? null
  const localUsage: Record<string, number> = {}
  for (const item of items) {
    if (item.sound_type === "clip" && item.audio_clip_id) {
      localUsage[item.audio_clip_id] = (localUsage[item.audio_clip_id] ?? 0) + 1
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-6">
        <Loader className="size-4 animate-spin text-muted-foreground" aria-label="Loading edits" />
      </div>
    )
  }
  if (loadError) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border p-4 text-sm">
        <p className="flex-1 text-destructive" role="alert">
          {loadError}
        </p>
        <Button size="sm" variant="outline" onClick={reload}>
          Retry
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border bg-muted p-0.5" role="group" aria-label="Playback">
          {[
            { value: true, label: "Preview edits" },
            { value: false, label: "Original" },
          ].map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={preview === option.value}
              onClick={() => setPreview(option.value)}
              className={cn(
                "rounded-md px-3 py-1 text-xs transition-colors",
                preview === option.value
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={saving}
          title="Add a beep at the current playback position (selects the edit if there is one)"
          onClick={addAtPlayhead}
        >
          <Plus className="size-3.5" />
          Beep here
        </Button>
        <Button size="sm" variant="ghost" className="gap-1.5" disabled={saving} onClick={resetToDetected}>
          <RotateCcw className="size-3.5" />
          Reset to detected
        </Button>

        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          Zoom
          <input
            type="range"
            min={MIN_PX_PER_SECOND}
            max={MAX_PX_PER_SECOND}
            value={pxPerSecond}
            onChange={(event) => setPxPerSecond(Number(event.target.value))}
            className="w-28 accent-primary"
          />
        </label>

        <Button size="sm" className="gap-1.5" disabled={!dirty || saving} onClick={save}>
          {saving ? <Loader className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
          {saving ? "Saving…" : dirty ? "Save changes" : "Saved"}
        </Button>
      </div>

      {saveError && (
        <div className="flex items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm" role="alert">
          <p className="flex-1 text-destructive">{saveError.message}</p>
          {saveError.conflict && (
            <Button size="sm" variant="outline" onClick={reload}>
              Reload latest
            </Button>
          )}
        </div>
      )}

      <EditTimeline
        duration={duration}
        pxPerSecond={pxPerSecond}
        items={items}
        segments={segments}
        sounds={sounds}
        selectedKey={selectedKey}
        video={videoElement}
        disabled={saving}
        onSelect={setSelectedKey}
        onItemsChange={updateItems}
        onSeek={onSeek}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {LEGEND.map((entry) => (
          <span key={entry.label} className="inline-flex items-center gap-1.5">
            <span className={cn("inline-block h-2.5 w-4 rounded-sm", entry.className)} />
            {entry.label}
          </span>
        ))}
        <span className="ml-auto">
          {persisted ? `Saved version ${revision}` : "Default edits from the analysis (not saved yet)"}
        </span>
      </div>

      {selected ? (
        <ItemInspector
          item={selected}
          sounds={sounds}
          segment={segments.find((segment) => segment.id === selected.segment_id)}
          onTimes={(start, end) => updateItems((previous) => setItemTimes(previous, selected.key, start, end, duration))}
          onPatch={(patch) => updateItems((previous) => updateItem(previous, selected.key, patch))}
          onDelete={() => {
            updateItems((previous) => removeItem(previous, selected.key))
            setSelectedKey(null)
          }}
        />
      ) : (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          {items.length === 0
            ? "No edits yet. Drag on the Replace track to add a beep, or use “Beep here”."
            : "Select an edit to change it. Drag to move, drag the edges to resize, drag on empty space to add one. Space plays, Delete removes, ←/→ nudge."}
        </p>
      )}

      <SoundLibrary
        workspaceId={video.workspace_id}
        sounds={sounds}
        localUsage={localUsage}
        canUse={selected !== null && !saving}
        onUse={(soundId) => {
          if (!selected) return
          updateItems((previous) =>
            updateItem(previous, selected.key, { sound_type: "clip", audio_clip_id: soundId, clip_offset: 0 }),
          )
        }}
        onChanged={() => setSoundsToken((token) => token + 1)}
      />
    </div>
  )
}
