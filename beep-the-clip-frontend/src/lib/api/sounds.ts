import { apiClient } from "@/lib/api-client"
import { uploadToS3 } from "@/lib/api/videos"

export type SoundSource = "upload" | "recording"

export interface Sound {
  id: string
  workspace_id: string
  name: string
  source: SoundSource
  content_type: string
  size_bytes: number
  duration_seconds: number | null
  status: string
  created_at: string
  /** Saved edits (in any video) that use this sound. A sound in use cannot be deleted. */
  usage_count: number
}

interface SoundUploadTicket {
  sound: Sound
  upload_url: string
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

  /** Fails with 409 while any saved edit uses the sound. */
  remove(soundId: string): Promise<void> {
    return apiClient.delete(`/api/v1/sounds/${soundId}`)
  },
}

/**
 * Add a sound to the workspace library: ask the backend for a presigned PUT, upload the file
 * straight to S3, then confirm with the measured duration.
 * `file.type` must be the exact content type to sign (for example "audio/mpeg" or "audio/webm").
 */
export async function uploadSound(
  workspaceId: string,
  file: File,
  name: string,
  source: SoundSource,
  durationSeconds: number,
  onProgress: (percent: number) => void,
): Promise<Sound> {
  const ticket = await apiClient.post<SoundUploadTicket>(`/api/v1/workspaces/${workspaceId}/sounds/upload-url`, {
    name,
    source,
    content_type: file.type,
    size_bytes: file.size,
  })
  await uploadToS3(ticket.upload_url, file, onProgress)
  return apiClient.patch<Sound>(`/api/v1/sounds/${ticket.sound.id}/confirm`, {
    duration_seconds: durationSeconds,
  })
}
