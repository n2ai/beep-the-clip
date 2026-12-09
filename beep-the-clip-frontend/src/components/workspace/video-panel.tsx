import { Loader } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { VideoEditor } from "@/components/workspace/editor/video-editor"
import { VideoStatusBadge } from "@/components/workspace/video-status"
import { videosApi, type FlaggedSegment, type Video, type VideoStatus } from "@/lib/api/videos"
import { errorMessage, formatDateTime, formatSize, formatTimestamp } from "@/lib/format"
import { cn } from "@/lib/utils"

const ANALYSIS_TEXT: Record<VideoStatus, string> = {
  pending: "The upload has not finished.",
  uploaded: "Waiting in the analysis queue…",
  processing: "Transcribing and checking the speech…",
  ready: "No censored words were found.",
  flagged: "These parts contain censored words.",
  failed: "Analysis failed.",
}

const VIOLATION_LABEL: Record<string, string> = {
  censored_word: "Censored word",
  masked_by_transcribe: "Masked by Transcribe",
}

// A presigned URL lasts 15 minutes. On a playback error, fetch a fresh one this many times.
const MAX_URL_REFRESHES = 2

/** Right side of the workspace: the selected video's player, audio editor and analysis results. */
export function VideoPanel({ video }: { video: Video }) {
  const canPlay = video.status !== "pending"
  const hasResults = video.status === "ready" || video.status === "flagged"
  // State, not a ref: the editor and preview must re-run when a new <video> element mounts.
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null)
  // Same element, for imperative seeking from event handlers (state values must not be mutated).
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element
    setVideoElement(element)
  }, [])
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshes, setRefreshes] = useState(0)
  const [duration, setDuration] = useState<number | null>(null)
  const [segments, setSegments] = useState<FlaggedSegment[] | null>(null)
  const [segmentsError, setSegmentsError] = useState<string | null>(null)

  useEffect(() => {
    if (!canPlay) return
    let cancelled = false
    videosApi
      .playbackUrl(video.id)
      .then((result) => {
        if (!cancelled) setUrl(result.url)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, "Could not load the video."))
      })
    return () => {
      cancelled = true
    }
  }, [video.id, canPlay, refreshes])

  // Fetch segments once the analysis has finished. The parent re-renders this panel with
  // the new status while polling, so this runs again when the status changes.
  useEffect(() => {
    if (!hasResults) return
    let cancelled = false
    videosApi
      .segments(video.id)
      .then((list) => {
        if (!cancelled) setSegments(list)
      })
      .catch((err) => {
        if (!cancelled) setSegmentsError(errorMessage(err, "Could not load the results."))
      })
    return () => {
      cancelled = true
    }
  }, [video.id, hasResults])

  function handlePlaybackError() {
    if (refreshes < MAX_URL_REFRESHES) setRefreshes((n) => n + 1)
    else setError("This video cannot be played in the browser.")
  }

  function seek(seconds: number) {
    const player = videoRef.current
    if (player) player.currentTime = seconds
  }

  function seekAndPlay(seconds: number) {
    seek(seconds)
    void videoRef.current?.play().catch(() => {
      // Autoplay can be blocked; the seek still happened.
    })
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{video.filename}</h2>
        <VideoStatusBadge status={video.status} />
      </div>

      {/* Fixed top part: the player never scrolls, so scrolled content cannot show above or behind it. */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-4 pt-4 pb-3">
        <div className="mx-auto flex aspect-video max-h-[40vh] w-full max-w-4xl items-center justify-center overflow-hidden rounded-lg bg-black">
          {!canPlay ? (
            <p className="text-sm text-white/60">{ANALYSIS_TEXT.pending}</p>
          ) : error ? (
            <p className="px-4 text-center text-sm text-white/70">{error}</p>
          ) : url ? (
            <video
              ref={attachVideo}
              key={url}
              src={url}
              controls
              preload="metadata"
              className="h-full w-full"
              onError={handlePlaybackError}
              onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || null)}
            />
          ) : (
            <Loader className="size-5 animate-spin text-white/60" aria-label="Loading video" />
          )}
        </div>

        <p className="mx-auto w-full max-w-4xl text-xs text-muted-foreground">
          {formatSize(video.file_size_bytes)} · Uploaded {formatDateTime(video.created_at)}
        </p>
      </div>

      {/* Scrolling bottom part: edits and analysis. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">

        {hasResults && duration && segments && (
          <section className="mx-auto w-full max-w-4xl rounded-lg border border-border p-4" aria-label="Audio edits">
            <h3 className="mb-3 text-sm font-medium">Edits</h3>
            <VideoEditor
              video={video}
              videoElement={videoElement}
              duration={duration}
              segments={segments}
              onSeek={seek}
            />
          </section>
        )}

        <div className="mx-auto w-full max-w-4xl rounded-lg border border-border p-4">
          <h3 className="text-sm font-medium">Analysis</h3>
          <p className="mt-1 text-sm text-muted-foreground">{ANALYSIS_TEXT[video.status]}</p>

          {segmentsError && (
            <p className="mt-2 text-sm text-destructive" role="alert">
              {segmentsError}
            </p>
          )}
          {hasResults && segments === null && !segmentsError && (
            <Loader className="mt-3 size-4 animate-spin text-muted-foreground" aria-label="Loading results" />
          )}
          {segments && segments.length > 0 && (
            <ul className="mt-3 divide-y divide-border">
              {segments.map((segment) => (
                <li key={segment.id}>
                  <button
                    type="button"
                    onClick={() => seekAndPlay(segment.start_time)}
                    className="flex w-full items-center gap-3 px-1 py-2 text-left text-sm hover:bg-muted/60"
                  >
                    <span className="w-24 shrink-0 font-mono text-xs text-muted-foreground">
                      {formatTimestamp(segment.start_time)}–{formatTimestamp(segment.end_time)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {segment.matched_text ?? "—"}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-xs",
                        segment.violation_type === "masked_by_transcribe"
                          ? "text-muted-foreground"
                          : "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {VIOLATION_LABEL[segment.violation_type] ?? segment.violation_type}
                    </span>
                    <span className="w-12 shrink-0 text-right text-xs text-muted-foreground">
                      {Math.round(segment.confidence)}%
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
