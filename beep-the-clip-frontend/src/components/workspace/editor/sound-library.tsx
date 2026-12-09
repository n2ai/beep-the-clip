import { Loader, Mic, Play, Square, Trash2, Upload } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { RecordDialog } from "@/components/workspace/editor/record-dialog"
import { soundsApi, uploadSound, type Sound } from "@/lib/api/sounds"
import {
  DURATION_TOLERANCE_SECONDS,
  isMp3,
  MAX_SOUND_BYTES,
  MAX_SOUND_SECONDS,
  measureDuration,
  soundNameFromFile,
} from "@/lib/audio"
import { errorMessage, formatTimestamp } from "@/lib/format"

interface Notice {
  text: string
  error: boolean
}

/**
 * The workspace's sound library: upload an mp3, record with the microphone, listen,
 * use a sound for the selected edit, and delete sounds no edit uses.
 */
export function SoundLibrary({
  workspaceId,
  sounds,
  localUsage,
  canUse,
  onUse,
  onChanged,
}: {
  workspaceId: string
  sounds: Sound[]
  /** Unsaved edits in this editor that use each sound, by sound id. */
  localUsage: Record<string, number>
  /** An edit is selected, so a sound can be applied to it. */
  canUse: boolean
  onUse: (soundId: string) => void
  /** The library changed on the server; reload it. */
  onChanged: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [uploadPercent, setUploadPercent] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [recordOpen, setRecordOpen] = useState(false)
  const [recordKey, setRecordKey] = useState(0)
  const uploading = uploadPercent !== null

  async function togglePlay(sound: Sound) {
    const player = audioRef.current
    if (!player) return
    if (playingId === sound.id) {
      player.pause()
      return
    }
    try {
      // A fresh URL each time: presigned URLs expire after 15 minutes.
      const { url } = await soundsApi.playbackUrl(sound.id)
      player.src = url
      await player.play()
      setPlayingId(sound.id)
    } catch (err) {
      setNotice({ text: errorMessage(err, "Could not play the sound."), error: true })
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    setNotice(null)
    if (!isMp3(file)) return setNotice({ text: "Only MP3 files can be uploaded.", error: true })
    if (file.size > MAX_SOUND_BYTES) return setNotice({ text: "Sound files can be at most 10 MB.", error: true })

    let duration: number
    try {
      duration = await measureDuration(file)
    } catch (err) {
      return setNotice({ text: errorMessage(err, "Could not read this audio file."), error: true })
    }
    if (duration > MAX_SOUND_SECONDS + DURATION_TOLERANCE_SECONDS) {
      return setNotice({
        text: `This sound is ${duration.toFixed(1)} s long. The limit is ${MAX_SOUND_SECONDS} s.`,
        error: true,
      })
    }

    const name = soundNameFromFile(file.name)
    setUploadPercent(0)
    try {
      // Always sign as audio/mpeg, whatever type the system reported for the mp3.
      const mp3 = new File([file], file.name, { type: "audio/mpeg" })
      await uploadSound(workspaceId, mp3, name, "upload", Math.min(duration, MAX_SOUND_SECONDS), setUploadPercent)
      setNotice({ text: `Added “${name}”.`, error: false })
      onChanged()
    } catch (err) {
      setNotice({ text: errorMessage(err, "Could not upload the sound."), error: true })
    } finally {
      setUploadPercent(null)
    }
  }

  async function handleDelete(sound: Sound) {
    if (!window.confirm(`Delete “${sound.name}” from the library?`)) return
    setDeletingId(sound.id)
    setNotice(null)
    try {
      if (playingId === sound.id) audioRef.current?.pause()
      await soundsApi.remove(sound.id)
      onChanged()
    } catch (err) {
      setNotice({ text: errorMessage(err, "Could not delete the sound."), error: true })
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-border p-4" aria-label="Sound library">
      <audio ref={audioRef} className="hidden" onEnded={() => setPlayingId(null)} onPause={() => setPlayingId(null)} />
      <input
        ref={fileRef}
        type="file"
        accept=".mp3,audio/mpeg"
        className="hidden"
        onChange={(event) => {
          void handleFile(event.target.files?.[0])
          event.target.value = ""
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h3 className="text-sm font-medium">Sound library</h3>
          <p className="text-xs text-muted-foreground">Shared by every video in this workspace. Up to {MAX_SOUND_SECONDS} s each.</p>
        </div>
        <Button
          size="sm"
          className="gap-1.5"
          disabled={uploading}
          onClick={() => {
            setRecordKey((key) => key + 1)
            setRecordOpen(true)
          }}
        >
          <Mic className="size-3.5" />
          Record
        </Button>
        <Button size="sm" variant="outline" className="gap-1.5" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Loader className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
          {uploading ? `Uploading ${uploadPercent}%` : "Upload MP3"}
        </Button>
      </div>

      {notice && (
        <p className={notice.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"} role={notice.error ? "alert" : "status"}>
          {notice.text}
        </p>
      )}

      {sounds.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sounds yet. Record one or upload an MP3.</p>
      ) : (
        <ul className="divide-y divide-border">
          {sounds.map((sound) => {
            const local = localUsage[sound.id] ?? 0
            const inUse = sound.usage_count > 0 || local > 0
            const usage =
              sound.usage_count > 0
                ? `used by ${sound.usage_count} saved edit${sound.usage_count === 1 ? "" : "s"}`
                : local > 0
                  ? "used by unsaved edits"
                  : "not used"
            const playing = playingId === sound.id
            return (
              <li key={sound.id} className="flex items-center gap-2 py-1.5">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={playing ? `Stop ${sound.name}` : `Play ${sound.name}`}
                  onClick={() => void togglePlay(sound)}
                >
                  {playing ? <Square className="size-3.5 fill-current" /> : <Play className="size-3.5" />}
                </Button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{sound.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {sound.duration_seconds != null ? formatTimestamp(sound.duration_seconds) : "—"} ·{" "}
                    {sound.source === "recording" ? "recorded" : "uploaded"} · {usage}
                  </p>
                </div>
                {canUse && (
                  <Button size="xs" variant="outline" onClick={() => onUse(sound.id)}>
                    Use for selected
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${sound.name}`}
                  title={inUse ? "In use. Change the edits that use it first." : "Delete"}
                  disabled={inUse || deletingId === sound.id}
                  onClick={() => void handleDelete(sound)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}

      <RecordDialog
        key={recordKey}
        workspaceId={workspaceId}
        defaultName={`Recording ${sounds.filter((sound) => sound.source === "recording").length + 1}`}
        open={recordOpen}
        onOpenChange={setRecordOpen}
        onSaved={(sound) => {
          setRecordOpen(false)
          setNotice({ text: `Added “${sound.name}”.`, error: false })
          onChanged()
        }}
      />
    </section>
  )
}
