import { apiClient } from "@/lib/api-client"

export type SoundType = "beep" | "clip" | "mute"

export interface TemplateItemInput {
  start_time: number
  end_time: number
  sound_type: SoundType
  audio_clip_id: string | null
  clip_offset: number
  volume: number
  beep_frequency_hz: number
  segment_id: string | null
}

export interface TemplateItem extends TemplateItemInput {
  /** null for items of a default template that has not been saved yet. */
  id: string | null
}

export interface EditTemplate {
  video_id: string
  revision: number
  /** false: nothing saved yet; items are the default (one beep per flagged segment). */
  persisted: boolean
  items: TemplateItem[]
}

export const editsApi = {
  get(videoId: string): Promise<EditTemplate> {
    return apiClient.get(`/api/v1/videos/${videoId}/edit-template`)
  },

  /** Replaces every item. Fails with 409 when another tab saved after `baseRevision`. */
  save(videoId: string, baseRevision: number, items: TemplateItemInput[]): Promise<EditTemplate> {
    return apiClient.put(`/api/v1/videos/${videoId}/edit-template`, {
      base_revision: baseRevision,
      items,
    })
  },
}
