import { useEffect } from "react"
import { itemAt, sortItems, type EditItem } from "@/lib/edits"

// Peak level of the preview beep (0-1). A full-scale sine is unpleasantly loud.
const BEEP_LEVEL = 0.2
// Fade in/out so starting and stopping the beep does not click.
const RAMP_SECONDS = 0.01

/**
 * Plays the edit template over the original video in the browser.
 *
 * Inside an item the <video> element is muted, and a beep (Web Audio oscillator) or a
 * library sound (a separate <audio> element) plays instead. Nothing reads the video's
 * audio data, so this works without CORS on the bucket. Timing follows animation frames
 * (about 16 ms); the exported Edited file is exact.
 *
 * `soundUrls` maps sound id to a playback URL. Volume above 1 plays at 1 in the preview.
 */
export function useEditPreview(
  video: HTMLVideoElement | null,
  items: EditItem[],
  enabled: boolean,
  soundUrls: Record<string, string>,
) {
  useEffect(() => {
    if (!video || !enabled) return
    const player = video
    const sorted = sortItems(items)
    const soundPlayers = new Map<string, HTMLAudioElement>()
    let context: AudioContext | null = null
    let active: { key: string; stop: () => void } | null = null
    let mutedByPreview = false
    let frame = 0

    function audioContext(): AudioContext {
      context ??= new AudioContext()
      void context.resume()
      return context
    }

    function startBeep(item: EditItem): () => void {
      const ctx = audioContext()
      const oscillator = ctx.createOscillator()
      oscillator.frequency.value = item.beep_frequency_hz
      const gain = ctx.createGain()
      const now = ctx.currentTime
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(BEEP_LEVEL * item.volume, now + RAMP_SECONDS)
      oscillator.connect(gain).connect(ctx.destination)
      oscillator.start(now)
      return () => {
        const at = ctx.currentTime
        gain.gain.cancelScheduledValues(at)
        gain.gain.setValueAtTime(gain.gain.value, at)
        gain.gain.linearRampToValueAtTime(0, at + RAMP_SECONDS)
        oscillator.stop(at + RAMP_SECONDS * 2)
      }
    }

    function startSound(item: EditItem, position: number): () => void {
      const soundId = item.audio_clip_id
      const url = soundId ? soundUrls[soundId] : undefined
      if (!soundId || !url) return () => {}
      let sound = soundPlayers.get(soundId)
      if (!sound) {
        sound = new Audio(url)
        sound.preload = "auto"
        soundPlayers.set(soundId, sound)
      }
      const element = sound
      // A sound shorter than its span simply ends, leaving silence (the original stays muted).
      element.currentTime = item.clip_offset + Math.max(0, position - item.start_time)
      element.volume = Math.min(1, item.volume)
      void element.play().catch(() => {
        // Autoplay can be blocked until the user interacts; the original is still muted.
      })
      return () => element.pause()
    }

    function stopActive() {
      active?.stop()
      active = null
    }

    function restoreOriginal() {
      if (mutedByPreview) {
        player.muted = false
        mutedByPreview = false
      }
    }

    function tick() {
      const now = player.currentTime
      const item = player.paused || player.seeking ? null : itemAt(sorted, now)
      if ((item?.key ?? null) !== (active?.key ?? null)) {
        stopActive()
        if (item) {
          // Respect a mute the user set themselves: only undo the mute we added.
          if (!player.muted) {
            player.muted = true
            mutedByPreview = true
          }
          const stop =
            item.sound_type === "beep"
              ? startBeep(item)
              : item.sound_type === "clip"
                ? startSound(item, now)
                : () => {}
          active = { key: item.key, stop }
        } else {
          restoreOriginal()
        }
      }
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      stopActive()
      restoreOriginal()
      soundPlayers.forEach((sound) => {
        sound.pause()
        sound.removeAttribute("src")
      })
      void context?.close()
    }
  }, [video, items, enabled, soundUrls])
}
