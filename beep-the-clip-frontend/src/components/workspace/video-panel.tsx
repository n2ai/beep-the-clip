import { Loader } from "lucide-react"
import { useEffect, useState } from "react"
import { VideoStatusBadge } from "@/components/workspace/video-status"
import { videosApi, type Video, type VideoStatus } from "@/lib/api/videos"
import { errorMessage, formatDateTime, formatSize } from "@/lib/format"

const ANALYSIS_TEXT: Record<VideoStatus, string> = {
  pending: "The upload has not finished.",
  uploaded: "Waiting in the analysis queue…",
  processing: "Analyzing the video…",
  ready: "Analysis finished. Flagged segments will appear here once detection is added.",
  flagged: "Flagged segments will appear here.",
  failed: "Analysis failed.",
}

// A presigned URL lasts 15 minutes. On a playback error, fetch a fresh one this many times.
const MAX_URL_REFRESHES = 2

/** Right side of the workspace: the selected video's player and analysis state. */
export function VideoPanel({ video }: { video: Video }) {
  const canPlay = video.status !== "pending"
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshes, setRefreshes] = useState(0)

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

  function handlePlaybackError() {
    if (refreshes < MAX_URL_REFRESHES) setRefreshes((n) => n + 1)
    else setError("This video cannot be played in the browser.")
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
              key={url}
              src={url}
              controls
              preload="metadata"
              className="h-full w-full"
              onError={handlePlaybackError}
            />
          ) : (
            <Loader className="size-5 animate-spin text-white/60" aria-label="Loading video" />
          )}
        </div>

        <p className="mx-auto w-full max-w-4xl text-xs text-muted-foreground">
          {formatSize(video.file_size_bytes)} · Uploaded {formatDateTime(video.created_at)}
        </p>

        <div className="mx-auto w-full max-w-4xl rounded-lg border border-border p-4">
          <h3 className="text-sm font-medium">Analysis</h3>
          <p className="mt-1 text-sm text-muted-foreground">{ANALYSIS_TEXT[video.status]}</p>
        </div>
      </div>
    </div>
  )
}
