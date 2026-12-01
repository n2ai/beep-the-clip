import { Info, Upload } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { parseWords, type CensorPreset } from "@/lib/api/presets"
import {
  ALLOWED_VIDEO_TYPES,
  MAX_VIDEO_SIZE_BYTES,
  uploadToS3,
  videosApi,
  type Video,
} from "@/lib/api/videos"
import { errorMessage, formatSize } from "@/lib/format"

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; percent: number }
  | { kind: "confirming" }
  | { kind: "error"; message: string }

const lastPresetsKey = (workspaceId: string) => `beep:lastPresets:${workspaceId}`

/** Presets ticked at the last upload in this workspace, limited to ones that still exist. */
function readLastPresets(workspaceId: string, presets: CensorPreset[]): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(lastPresetsKey(workspaceId)) ?? "[]")
    if (!Array.isArray(parsed)) return []
    const known = new Set(presets.map((preset) => preset.id))
    return parsed.filter((id): id is string => typeof id === "string" && known.has(id))
  } catch {
    return []
  }
}

/**
 * Upload popup: pick an MP4, choose censor presets, add one-off words.
 * Mount with a new `key` each time it opens so the form starts fresh.
 */
export function UploadDialog({
  workspaceId,
  presets,
  open,
  onOpenChange,
  onUploaded,
}: {
  workspaceId: string
  presets: CensorPreset[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onUploaded: (video: Video) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [selected, setSelected] = useState<string[]>(() => readLastPresets(workspaceId, presets))
  const [extraText, setExtraText] = useState("")
  const [phase, setPhase] = useState<Phase>({ kind: "idle" })
  const busy = phase.kind === "uploading" || phase.kind === "confirming"

  const censorCount = new Set(
    [
      ...presets.filter((preset) => selected.includes(preset.id)).flatMap((preset) => preset.words),
      ...parseWords(extraText),
    ].map((word) => word.toLowerCase()),
  ).size

  function togglePreset(id: string) {
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))
  }

  function pickFile(picked: File | undefined) {
    if (!picked) return
    if (!ALLOWED_VIDEO_TYPES.includes(picked.type)) {
      setFile(null)
      setPhase({ kind: "error", message: "Only MP4 videos are supported." })
      return
    }
    if (picked.size > MAX_VIDEO_SIZE_BYTES) {
      setFile(null)
      setPhase({ kind: "error", message: "File is larger than 2 GB." })
      return
    }
    setFile(picked)
    setPhase({ kind: "idle" })
  }

  async function handleUpload() {
    if (!file || busy) return
    try {
      setPhase({ kind: "uploading", percent: 0 })
      const { video_id, upload_url } = await videosApi.requestUploadUrl(file, workspaceId)
      await uploadToS3(upload_url, file, (percent) => setPhase({ kind: "uploading", percent }))

      setPhase({ kind: "confirming" })
      const video = await videosApi.confirm(video_id, {
        preset_ids: selected,
        extra_words: parseWords(extraText),
      })
      localStorage.setItem(lastPresetsKey(workspaceId), JSON.stringify(selected))
      onUploaded(video)
    } catch (err) {
      setPhase({ kind: "error", message: errorMessage(err, "Upload failed.") })
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Closing mid-upload would hide progress while the PUT keeps running.
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add video</DialogTitle>
          <DialogDescription>Upload an MP4 file and choose which words to censor.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Must match ANALYSIS_LANGUAGE in the backend (app/services/video_service.py). */}
          <div className="flex gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm" role="note">
            <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="text-muted-foreground">
              Speech analysis supports <span className="font-medium text-foreground">English only</span> for
              now. Vietnamese and Swedish can't be detected automatically, so speech in those languages
              won't be analyzed correctly.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <input
              ref={inputRef}
              type="file"
              accept={ALLOWED_VIDEO_TYPES.join(",")}
              className="hidden"
              onChange={(event) => {
                pickFile(event.target.files?.[0])
                event.target.value = ""
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              Choose MP4
            </Button>
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              {file ? `${file.name} · ${formatSize(file.size)}` : "No file chosen"}
            </span>
          </div>

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-sm font-medium">Censor presets</legend>
            {presets.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No presets yet. Create one with the Presets button.
              </p>
            ) : (
              <ul className="max-h-40 space-y-1 overflow-y-auto">
                {presets.map((preset) => (
                  <li key={preset.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/60">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={selected.includes(preset.id)}
                        onChange={() => togglePreset(preset.id)}
                      />
                      <span className="min-w-0 flex-1 truncate">{preset.name}</span>
                      <span className="text-xs text-muted-foreground">{preset.words.length} words</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor="extra-words" className="text-sm font-medium">
              Extra words for this video
            </label>
            <textarea
              id="extra-words"
              value={extraText}
              disabled={busy}
              onChange={(event) => setExtraText(event.target.value)}
              placeholder="word one, word two"
              className="min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
            <p className="text-xs text-muted-foreground">
              Separate with commas or new lines. These are not saved as a preset.
            </p>
          </div>

          <p className="text-sm text-muted-foreground">{censorCount} words or phrases will be checked.</p>

          {phase.kind === "uploading" && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Uploading</span>
                <span>{phase.percent}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-border">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${phase.percent}%` }} />
              </div>
            </div>
          )}
          {phase.kind === "confirming" && <p className="text-sm text-muted-foreground">Finishing…</p>}
          {phase.kind === "error" && (
            <p className="text-sm text-destructive" role="alert">
              {phase.message}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" className="gap-1.5" disabled={!file || busy} onClick={handleUpload}>
            <Upload className="size-3.5" />
            {busy ? "Uploading…" : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
