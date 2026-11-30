import { apiClient } from "@/lib/api-client"

export interface CensorPreset {
  id: string
  workspace_id: string
  name: string
  words: string[]
  created_at: string
  updated_at: string
}

export interface PresetInput {
  name: string
  words: string[]
}

export const presetsApi = {
  list(workspaceId: string): Promise<CensorPreset[]> {
    return apiClient.get(`/api/v1/workspaces/${workspaceId}/presets`)
  },

  create(workspaceId: string, input: PresetInput): Promise<CensorPreset> {
    return apiClient.post(`/api/v1/workspaces/${workspaceId}/presets`, input)
  },

  update(workspaceId: string, presetId: string, input: Partial<PresetInput>): Promise<CensorPreset> {
    return apiClient.patch(`/api/v1/workspaces/${workspaceId}/presets/${presetId}`, input)
  },

  remove(workspaceId: string, presetId: string): Promise<void> {
    return apiClient.delete(`/api/v1/workspaces/${workspaceId}/presets/${presetId}`)
  },
}

/**
 * Split user input into entries: commas or new lines separate entries,
 * spaces inside an entry are kept so phrases like "đồ ngốc" stay together.
 * The backend lowercases and removes duplicates.
 */
export function parseWords(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
}
