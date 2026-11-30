import { ArrowLeft, Film, Loader, Plus, Tags } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { PresetsDialog } from "@/components/workspace/presets-dialog"
import { UploadDialog } from "@/components/workspace/upload-dialog"
import { VideoPanel } from "@/components/workspace/video-panel"
import { VideoStatusBadge } from "@/components/workspace/video-status"
import { presetsApi, type CensorPreset } from "@/lib/api/presets"
import { ACTIVE_STATUSES, videosApi, type Video } from "@/lib/api/videos"
import { workspacesApi, type Workspace } from "@/lib/api/workspaces"
import { errorMessage, formatDate } from "@/lib/format"
import { cn } from "@/lib/utils"

const POLL_INTERVAL_MS = 3000
const selectedVideoKey = (workspaceId: string) => `beep:selectedVideo:${workspaceId}`

export default function WorkspacePage() {
  const { id } = useParams()
  if (!id) return null
  // A new key per workspace resets all state when navigating between workspaces.
  return <WorkspaceView key={id} workspaceId={id} />
}

function WorkspaceView({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate()
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [videos, setVideos] = useState<Video[] | null>(null)
  const [videosError, setVideosError] = useState<string | null>(null)
  const [presets, setPresets] = useState<CensorPreset[]>([])
  const [presetsError, setPresetsError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    localStorage.getItem(selectedVideoKey(workspaceId)),
  )
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadKey, setUploadKey] = useState(0)
  const [presetsOpen, setPresetsOpen] = useState(false)

  const refreshVideos = useCallback(async () => {
    try {
      const list = await videosApi.listForWorkspace(workspaceId)
      setVideos(list)
      setVideosError(null)
    } catch (err) {
      setVideosError(errorMessage(err, "Failed to load videos."))
    }
  }, [workspaceId])

  const refreshPresets = useCallback(async () => {
    try {
      const list = await presetsApi.list(workspaceId)
      setPresets(list)
      setPresetsError(null)
    } catch (err) {
      setPresetsError(errorMessage(err, "Failed to load presets."))
    }
  }, [workspaceId])

  // Initial load. refreshVideos/refreshPresets are for later reloads (polling, after edits).
  useEffect(() => {
    let cancelled = false
    workspacesApi
      .get(workspaceId)
      .then((ws) => {
        if (!cancelled) setWorkspace(ws)
      })
      .catch((err) => {
        if (!cancelled) setWorkspaceError(errorMessage(err, "Failed to load workspace."))
      })
    videosApi
      .listForWorkspace(workspaceId)
      .then((list) => {
        if (!cancelled) setVideos(list)
      })
      .catch((err) => {
        if (!cancelled) setVideosError(errorMessage(err, "Failed to load videos."))
      })
    presetsApi
      .list(workspaceId)
      .then((list) => {
        if (!cancelled) setPresets(list)
      })
      .catch((err) => {
        if (!cancelled) setPresetsError(errorMessage(err, "Failed to load presets."))
      })
    return () => {
      cancelled = true
    }
  }, [workspaceId])

  // Poll every 3 seconds while a video is still queued or being analyzed.
  const hasActive = videos?.some((video) => ACTIVE_STATUSES.includes(video.status)) ?? false
  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => void refreshVideos(), POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [hasActive, refreshVideos])

  // The saved selection may point at a video that no longer exists; fall back to the newest.
  const selected = videos?.find((video) => video.id === selectedId) ?? videos?.[0] ?? null

  function selectVideo(id: string) {
    setSelectedId(id)
    localStorage.setItem(selectedVideoKey(workspaceId), id)
  }

  function openUpload() {
    setUploadKey((key) => key + 1)
    setUploadOpen(true)
  }

  function handleUploaded(video: Video) {
    setUploadOpen(false)
    selectVideo(video.id)
    void refreshVideos()
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to dashboard"
          onClick={() => navigate("/dashboard")}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <Separator orientation="vertical" className="h-5" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-medium">
            {workspace?.title ?? (workspaceError ? "Workspace unavailable" : "Loading…")}
          </h1>
          {workspaceError && <p className="text-xs text-destructive">{workspaceError}</p>}
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <aside className="flex w-72 shrink-0 flex-col border-r border-border">
          <div className="flex gap-2 border-b border-border p-3">
            <Button size="sm" className="flex-1 gap-1.5" onClick={openUpload}>
              <Plus className="size-4" />
              Add video
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setPresetsOpen(true)}>
              <Tags className="size-3.5" />
              Presets
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {videos === null && !videosError && (
              <div className="flex justify-center py-10">
                <Loader className="size-4 animate-spin text-muted-foreground" aria-label="Loading videos" />
              </div>
            )}
            {videosError && (
              <p className="px-2 py-4 text-sm text-destructive" role="alert">
                {videosError}
              </p>
            )}
            {videos?.length === 0 && (
              <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                No videos yet. Add one to start.
              </p>
            )}
            <ul className="space-y-1">
              {videos?.map((video) => {
                const isSelected = video.id === selected?.id
                return (
                  <li key={video.id}>
                    <button
                      type="button"
                      onClick={() => selectVideo(video.id)}
                      aria-current={isSelected ? "true" : undefined}
                      className={cn(
                        "w-full rounded-md px-2.5 py-2 text-left transition-colors",
                        isSelected ? "bg-muted" : "hover:bg-muted/60",
                      )}
                    >
                      <p className="truncate text-sm font-medium">{video.filename}</p>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <VideoStatusBadge status={video.status} />
                        <span className="text-xs text-muted-foreground">{formatDate(video.created_at)}</span>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>

          {presetsError && (
            <p className="border-t border-border px-3 py-2 text-xs text-destructive" role="alert">
              {presetsError}
            </p>
          )}
        </aside>

        <section className="flex-1 overflow-hidden">
          {selected ? (
            <VideoPanel key={selected.id} video={selected} />
          ) : (
            videos !== null && (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <div className="rounded-full bg-muted p-4">
                  <Film className="size-6 text-muted-foreground" />
                </div>
                <p className="text-sm text-muted-foreground">Select a video, or add a new one.</p>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={openUpload}>
                  <Plus className="size-4" />
                  Add video
                </Button>
              </div>
            )
          )}
        </section>
      </div>

      <UploadDialog
        key={uploadKey}
        workspaceId={workspaceId}
        presets={presets}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onUploaded={handleUploaded}
      />
      <PresetsDialog
        workspaceId={workspaceId}
        presets={presets}
        open={presetsOpen}
        onOpenChange={setPresetsOpen}
        onChanged={refreshPresets}
      />
    </div>
  )
}
