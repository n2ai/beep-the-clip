import { apiClient } from "@/lib/api-client"

// MP4 only: Rekognition needs H.264 MP4/MOV and Transcribe does not accept MOV.
export const ALLOWED_VIDEO_TYPES = ["video/mp4"]

// Must match MAX_FILE_SIZE_BYTES in the backend (2 GB).
export const MAX_VIDEO_SIZE_BYTES = 2 * 1024 * 1024 * 1024

export type VideoStatus = "pending" | "uploaded" | "processing" | "ready" | "flagged" | "failed"

// Statuses that can still change on their own, so the list keeps polling.
// "pending" is excluded: an abandoned upload stays pending until the daily cleanup.
export const ACTIVE_STATUSES: VideoStatus[] = ["uploaded", "processing"]

export interface UploadUrlResponse {
  video_id: string
  upload_url: string
  s3_key: string
}

export interface Video {
  id: string
  workspace_id: string
  filename: string
  s3_key: string
  status: VideoStatus
  duration_seconds: number | null
  file_size_bytes: number | null
  content_type: string
  created_at: string
  updated_at: string
}

export interface FlaggedSegment {
  id: string
  start_time: number
  end_time: number
  matched_text: string | null
  violation_type: "censored_word" | "masked_by_transcribe" | string
  confidence: number
  source: string
}

export interface ConfirmOptions {
  preset_ids: string[]
  extra_words: string[]
}

export interface PlaybackUrl {
  url: string
  expires_in: number
}

export const videosApi = {
  listForWorkspace(workspaceId: string): Promise<Video[]> {
    return apiClient.get(`/api/v1/workspaces/${workspaceId}/videos`)
  },

  requestUploadUrl(file: File, workspaceId: string): Promise<UploadUrlResponse> {
    return apiClient.post("/api/v1/videos/upload-url", {
      workspace_id: workspaceId,
      filename: file.name,
      content_type: file.type,
      file_size_bytes: file.size,
    })
  },

  confirm(videoId: string, options: ConfirmOptions): Promise<Video> {
    return apiClient.patch(`/api/v1/videos/${videoId}/confirm`, options)
  },

  /** Flagged segments of the latest completed analysis, in time order. */
  segments(videoId: string): Promise<FlaggedSegment[]> {
    return apiClient.get(`/api/v1/videos/${videoId}/segments`)
  },

  /** Short-lived presigned GET URL for the <video> element (15 minutes). */
  playbackUrl(videoId: string): Promise<PlaybackUrl> {
    return apiClient.get(`/api/v1/videos/${videoId}/playback-url`)
  },
}

/**
 * PUT the file straight to S3 using the presigned URL.
 * XMLHttpRequest is used instead of fetch because fetch has no upload progress events.
 */
export function uploadToS3(
  uploadUrl: string,
  file: File,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", uploadUrl)
    // Content-Type must match the value the backend signed into the URL.
    xhr.setRequestHeader("Content-Type", file.type)

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`Upload failed (S3 responded ${xhr.status}).`))
    }
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and the bucket CORS settings."))
    xhr.onabort = () => reject(new Error("Upload cancelled."))

    xhr.send(file)
  })
}
