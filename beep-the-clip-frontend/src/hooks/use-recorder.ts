import { useCallback, useEffect, useRef, useState } from "react"
import { MAX_SOUND_SECONDS } from "@/lib/audio"

// Preferred first. The backend accepts webm, mp4 (m4a) and ogg recordings.
const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]
// How often the input level is sampled for the bars.
const SAMPLE_MS = 50
// Speech rarely reaches full scale; scale the level up so the bars use their height.
const LEVEL_GAIN = 3

export type RecorderState =
  | { phase: "idle" }
  | { phase: "requesting" }
  | { phase: "recording" }
  | { phase: "done"; blob: Blob; url: string; seconds: number }
  | { phase: "error"; message: string }

function microphoneError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ""
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Microphone access was blocked. Allow it in the browser's site settings and try again."
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found."
  if (name === "NotReadableError") return "The microphone is in use by another app."
  return "Could not start the microphone."
}

/**
 * Record from the microphone with MediaRecorder, sampling the input level for a live meter.
 * `levelsRef` holds one level (0-1) per SAMPLE_MS; read it from an animation frame, not render.
 * Recording stops by itself at MAX_SOUND_SECONDS. The microphone is released when
 * recording ends, on reset(), and on unmount.
 */
export function useRecorder() {
  const [state, setState] = useState<RecorderState>({ phase: "idle" })
  const [elapsed, setElapsed] = useState(0)
  const levelsRef = useRef<number[]>([])
  const recorderRef = useRef<MediaRecorder | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)

  const release = useCallback(() => {
    releaseRef.current?.()
    releaseRef.current = null
    recorderRef.current = null
  }, [])

  const start = useCallback(
    async (deviceId?: string) => {
      release()
      levelsRef.current = []
      setElapsed(0)
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        setState({ phase: "error", message: "This browser cannot record audio." })
        return
      }
      setState({ phase: "requesting" })

      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        })
      } catch (err) {
        setState({ phase: "error", message: microphoneError(err) })
        return
      }

      const mimeType = RECORDER_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
      let recorder: MediaRecorder
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      } catch {
        stream.getTracks().forEach((track) => track.stop())
        setState({ phase: "error", message: "This browser cannot record audio." })
        return
      }

      const context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Uint8Array(analyser.fftSize)
      const chunks: Blob[] = []
      const startedAt = performance.now()
      let cancelled = false
      let released = false

      const sampler = window.setInterval(() => {
        analyser.getByteTimeDomainData(samples)
        let sum = 0
        for (const value of samples) {
          const centered = (value - 128) / 128
          sum += centered * centered
        }
        levelsRef.current.push(Math.min(1, Math.sqrt(sum / samples.length) * LEVEL_GAIN))
        const seconds = (performance.now() - startedAt) / 1000
        setElapsed(Math.min(seconds, MAX_SOUND_SECONDS))
        if (seconds >= MAX_SOUND_SECONDS && recorder.state === "recording") recorder.stop()
      }, SAMPLE_MS)

      const stopEverything = () => {
        if (released) return
        released = true
        window.clearInterval(sampler)
        stream.getTracks().forEach((track) => track.stop())
        void context.close()
      }

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      recorder.onstop = () => {
        const seconds = Math.min(MAX_SOUND_SECONDS, (performance.now() - startedAt) / 1000)
        stopEverything()
        if (cancelled) return
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" })
        if (blob.size === 0) {
          setState({ phase: "error", message: "Nothing was recorded. Try again." })
          return
        }
        setState({ phase: "done", blob, url: URL.createObjectURL(blob), seconds })
      }

      releaseRef.current = () => {
        cancelled = true
        if (recorder.state !== "inactive") recorder.stop()
        stopEverything()
      }
      recorderRef.current = recorder
      recorder.start(250)
      setState({ phase: "recording" })
    },
    [release],
  )

  const stop = useCallback(() => {
    const recorder = recorderRef.current
    if (recorder && recorder.state === "recording") recorder.stop()
  }, [])

  const reset = useCallback(() => {
    release()
    levelsRef.current = []
    setElapsed(0)
    setState({ phase: "idle" })
  }, [release])

  // Free the playback URL of a finished recording when it is replaced or discarded.
  useEffect(() => {
    if (state.phase !== "done") return
    const url = state.url
    return () => URL.revokeObjectURL(url)
  }, [state])

  // Release the microphone if the component goes away mid-recording.
  useEffect(() => release, [release])

  return { state, elapsed, levelsRef, start, stop, reset }
}
