import { Loader } from "lucide-react"
import { useEffect, useRef, useState } from "react"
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

/** Right side of the workspace: the selected video's player and analysis results. */
export function VideoPanel({ video }: { video: Video }) {
  const canPlay = video.status !== "pending"
  const hasResults = video.status === "ready" || video.status === "flagged"
  const videoRef = useRef<HTMLVideoElement>(null)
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

  function seekTo(seconds: number) {
    const player = videoRef.current
    if (!player) return
    player.currentTime = seconds
    void player.play().catch(() => {
      // Autoplay can be blocked; the seek still happened.
    })
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{video.filename}</h2>
        <VideoStatusBadge status={video.status} />
      </div>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        <div className="mx-auto flex aspect-video w-full max-w-4xl items-center justify-center overflow-hidden rounded-lg bg-black">
          {!canPlay ? (
            <p className="text-sm text-white/60">{ANALYSIS_TEXT.pending}</p>
          ) : error ? (
            <p className="px-4 text-center text-sm text-white/70">{error}</p>
          ) : url ? (
            <video
              ref={videoRef}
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

        {duration && segments && segments.length > 0 && (
          <div className="mx-auto w-full max-w-4xl" aria-label="Flagged parts on the timeline">
            <div className="relative h-2 w-full rounded-full bg-border">
              {segments.map((segment) => (
                <button
                  key={segment.id}
                  type="button"
                  title={`${formatTimestamp(segment.start_time)} ${segment.matched_text ?? ""}`}
                  aria-label={`Go to ${formatTimestamp(segment.start_time)}`}
                  onClick={() => seekTo(segment.start_time)}
                  className="absolute top-0 h-2 min-w-1 rounded-full bg-amber-500 hover:bg-amber-400"
                  style={{
                    left: `${(segment.start_time / duration) * 100}%`,
                    width: `${((segment.end_time - segment.start_time) / duration) * 100}%`,
                  }}
                />
              ))}
            </div>
          </div>
        )}

        <p className="mx-auto w-full max-w-4xl text-xs text-muted-foreground">
          {formatSize(video.file_size_bytes)} · Uploaded {formatDateTime(video.created_at)}
        </p>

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
                    onClick={() => seekTo(segment.start_time)}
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
