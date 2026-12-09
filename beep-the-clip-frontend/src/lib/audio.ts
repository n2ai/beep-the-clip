/** Sound limits and browser helpers. The limits must match app/services/sound_service.py. */

export const MAX_SOUND_SECONDS = 30
// The backend allows this much rounding on top of MAX_SOUND_SECONDS.
export const DURATION_TOLERANCE_SECONDS = 0.5
export const MAX_SOUND_BYTES = 10 * 1024 * 1024
export const MAX_SOUND_NAME = 60

/** Recording formats the backend accepts, with the file extension for each. */
export const RECORDING_TYPES: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
}

/** "audio/webm;codecs=opus" -> "audio/webm" */
export function normalizeAudioType(type: string): string {
  return type.split(";", 1)[0].trim().toLowerCase()
}

/** Uploads must be mp3. Some systems report mp3 files as "audio/mp3" or with no type. */
export function isMp3(file: File): boolean {
  const type = normalizeAudioType(file.type)
  return type === "audio/mpeg" || type === "audio/mp3" || file.name.toLowerCase().endsWith(".mp3")
}

/**
 * Length in seconds, by decoding the whole file. Decoding is used instead of <audio> metadata
 * because recordings from MediaRecorder (Chrome, webm) often report an Infinity duration.
 * `fallback` is used when the browser cannot decode the file.
 */
export async function measureDuration(blob: Blob, fallback?: number): Promise<number> {
  try {
    const context = new AudioContext()
    try {
      const buffer = await context.decodeAudioData(await blob.arrayBuffer())
      return buffer.duration
    } finally {
      void context.close()
    }
  } catch {
    if (fallback !== undefined && fallback > 0) return fallback
    throw new Error("Could not read this audio file.")
  }
}

/** A default sound name from a file name: no extension, single spaces, at most 60 characters. */
export function soundNameFromFile(fileName: string): string {
  const name = fileName.replace(/\.[^.]+$/, "").replace(/\s+/g, " ").trim()
  return (name || "Sound").slice(0, MAX_SOUND_NAME)
}
