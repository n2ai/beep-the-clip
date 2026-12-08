import { apiClient } from "@/lib/api-client"

export interface Sound {
  id: string
  workspace_id: string
  name: string
  source: "upload" | "recording"
  content_type: string
  size_bytes: number
  duration_seconds: number | null
  status: string
  created_at: string
  /** Edits that use this sound. A sound in use cannot be deleted. */
  usage_count: number
}

export const soundsApi = {
  /** Ready sounds of the workspace, newest first. */
  list(workspaceId: string): Promise<Sound[]> {
    return apiClient.get(`/api/v1/workspaces/${workspaceId}/sounds`)
  },

  /** Short-lived presigned GET URL (15 minutes) for listening to the sound. */
  playbackUrl(soundId: string): Promise<{ url: string; expires_in: number }> {
    return apiClient.get(`/api/v1/sounds/${soundId}/playback-url`)
  },
}
