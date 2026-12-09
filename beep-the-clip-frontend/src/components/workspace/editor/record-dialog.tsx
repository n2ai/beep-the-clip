import { Loader, Mic, RotateCcw, Square } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useRecorder } from "@/hooks/use-recorder"
import { uploadSound, type Sound } from "@/lib/api/sounds"
import {
  MAX_SOUND_NAME,
  MAX_SOUND_SECONDS,
  measureDuration,
  normalizeAudioType,
  RECORDING_TYPES,
} from "@/lib/audio"
import { errorMessage, formatTimestamp } from "@/lib/format"

const BAR_WIDTH = 3
const BAR_GAP = 2
const COLORS = { recording: "#ef4444", done: "#60a5fa", idle: "#52525b" }

/** Peak of each of `count` equal slices, so a long recording fits the canvas. */
function bucket(levels: number[], count: number): number[] {
  if (levels.length <= count) return levels
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * levels.length) / count)
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / count))
    let peak = 0
    for (let j = from; j < to; j++) peak = Math.max(peak, levels[j])
    return peak
  })
}

function drawBars(canvas: HTMLCanvasElement, levels: number[], color: string, alignRight: boolean) {
  const context = canvas.getContext("2d")
  if (!context) return
  const ratio = window.devicePixelRatio || 1
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)

  const step = BAR_WIDTH + BAR_GAP
  const slots = Math.max(1, Math.floor(width / step))
  const bars = alignRight ? levels.slice(-slots) : bucket(levels, slots)
  const offset = alignRight ? (slots - bars.length) * step : 0

  // Faint baseline where nothing was recorded yet.
  context.fillStyle = COLORS.idle
  for (let i = 0; i < slots; i++) context.fillRect(i * step, height / 2 - 1, BAR_WIDTH, 2)

  context.fillStyle = color
  bars.forEach((level, i) => {
    const barHeight = Math.max(2, level * (height - 8))
    context.fillRect(offset + i * step, (height - barHeight) / 2, BAR_WIDTH, barHeight)
  })
}

/**
 * Record a sound with the microphone. A level meter scrolls while recording; after stopping
 * the user can listen, name it, and save it to the workspace library (or record again).
 * Mount with a new `key` each time it opens so it starts fresh.
 */
export function RecordDialog({
  workspaceId,
  defaultName,
  open,
  onOpenChange,
  onSaved,
}: {
  workspaceId: string
  defaultName: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (sound: Sound) => void
}) {
  const { state, elapsed, levelsRef, start, stop, reset } = useRecorder()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const nameId = useId()
  const micId = useId()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState("")
  const [name, setName] = useState(defaultName)
  const [progress, setProgress] = useState<number | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const saving = progress !== null
  const recording = state.phase === "recording" || state.phase === "requesting"

  // Device names are only available after microphone permission, so list again per phase.
  useEffect(() => {
    if (!open || !navigator.mediaDevices?.enumerateDevices) return
    let cancelled = false
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (!cancelled) setDevices(list.filter((device) => device.kind === "audioinput"))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, state.phase])

  // Live meter while recording, whole recording once stopped.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (state.phase === "recording") {
      let frame = 0
      const tick = () => {
        drawBars(canvas, levelsRef.current, COLORS.recording, true)
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
      return () => cancelAnimationFrame(frame)
    }
    drawBars(canvas, state.phase === "done" ? levelsRef.current : [], COLORS.done, false)
  }, [state.phase, levelsRef, open])

  function handleOpenChange(next: boolean) {
    if (saving) return
    if (!next) reset()
    onOpenChange(next)
  }

  async function save() {
    if (state.phase !== "done") return
    const trimmed = name.replace(/\s+/g, " ").trim()
    if (!trimmed) {
      setSaveError("Give the sound a name.")
      return
    }
    const type = normalizeAudioType(state.blob.type)
    const extension = RECORDING_TYPES[type]
    if (!extension) {
      setSaveError(`This browser recorded in a format that cannot be saved (${type || "unknown"}).`)
      return
    }
    setSaveError(null)
    setProgress(0)
    try {
      const duration = Math.min(MAX_SOUND_SECONDS, await measureDuration(state.blob, state.seconds))
      const file = new File([state.blob], `${trimmed}.${extension}`, { type })
      const sound = await uploadSound(workspaceId, file, trimmed, "recording", duration, setProgress)
      onSaved(sound)
    } catch (err) {
      setSaveError(errorMessage(err, "Could not save the recording."))
    } finally {
      setProgress(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record a sound</DialogTitle>
          <DialogDescription>Up to {MAX_SOUND_SECONDS} seconds. It is added to this workspace's library.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {devices.length > 1 && (
            <div className="space-y-1.5">
              <label htmlFor={micId} className="text-sm font-medium">
                Microphone
              </label>
              <select
                id={micId}
                value={deviceId}
                disabled={recording || saving}
                onChange={(event) => setDeviceId(event.target.value)}
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
              >
                <option value="">Default microphone</option>
                {devices.map((device, index) => (
                  <option key={device.deviceId || index} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="rounded-lg border border-border bg-muted/40 p-2">
            <canvas ref={canvasRef} className="h-20 w-full" aria-hidden="true" />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <p className="font-mono text-2xl font-semibold tabular-nums">{formatTimestamp(elapsed)}</p>
              <p className="text-xs text-muted-foreground">max {formatTimestamp(MAX_SOUND_SECONDS)}</p>
            </div>

            {state.phase === "recording" ? (
              <Button type="button" variant="destructive" className="gap-1.5" onClick={stop}>
                <Square className="size-3.5 fill-current" />
                Stop
              </Button>
            ) : state.phase === "requesting" ? (
              <p className="text-sm text-muted-foreground">Waiting for microphone permission…</p>
            ) : state.phase === "done" ? (
              <Button
                type="button"
                variant="outline"
                className="gap-1.5"
                disabled={saving}
                onClick={() => void start(deviceId || undefined)}
              >
                <RotateCcw className="size-3.5" />
                Record again
              </Button>
            ) : (
              <Button type="button" className="gap-1.5" onClick={() => void start(deviceId || undefined)}>
                <Mic className="size-3.5" />
                Start recording
              </Button>
            )}
          </div>

          {state.phase === "error" && (
            <p className="text-sm text-destructive" role="alert">
              {state.message}
            </p>
          )}

          {state.phase === "done" && (
            <div className="space-y-3">
              <audio src={state.url} controls className="w-full" />
              <div className="space-y-1.5">
                <label htmlFor={nameId} className="text-sm font-medium">
                  Name
                </label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={MAX_SOUND_NAME}
                  disabled={saving}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            </div>
          )}

          {saving && <p className="text-sm text-muted-foreground">Saving… {progress}%</p>}
          {saveError && (
            <p className="text-sm text-destructive" role="alert">
              {saveError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" className="gap-1.5" disabled={state.phase !== "done" || saving} onClick={save}>
            {saving && <Loader className="size-3.5 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
