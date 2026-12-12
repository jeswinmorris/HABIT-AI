import { useEffect, useRef } from 'react'
import { audioBus, claimLane, releaseLane, type AudioChannel } from '../core/audioBus'

/**
 * One clipped-audio player per lane, owned by the audio bus.
 *
 * This replaces what the affirmations page used to do: the list and its full-screen stage each
 * rendered an <audio> into the SAME ref, and the onPlay handler paused the clip whenever the lane
 * was not registered with the bus — which it never was, so pressing play appeared to do nothing.
 */
export type ClipPlayer = {
  /** load a resolved url and start it; false when there is nothing to play */
  play: (url?: string) => Promise<boolean>
  pause: () => void
  stop: () => void
  isPlaying: () => boolean
  element: () => HTMLAudioElement | null
  /** mount the single controlled <audio> into a host node (the native transport bar) */
  attachTo: (host: HTMLElement | null, controls?: boolean) => void
}

export function useClipPlayer(
  channel: AudioChannel,
  handlers: { onState?: (playing: boolean) => void; onEnded?: () => void } = {}
): ClipPlayer {
  const elRef = useRef<HTMLAudioElement | null>(null)
  const wantRef = useRef(false)
  const cbRef = useRef(handlers)
  cbRef.current = handlers

  if (!elRef.current && typeof window !== 'undefined') {
    const el = new Audio()
    el.preload = 'auto'
    elRef.current = el
  }

  const player: ClipPlayer = {
    async play(url?: string) {
      const el = elRef.current
      if (!el) return false
      const src = url ?? el.src
      if (!src) { cbRef.current.onState?.(false); return false }
      if (el.src !== src) { el.src = src; try { el.load() } catch {} }
      wantRef.current = true
      claimLane(channel)
      try {
        await el.play()
        cbRef.current.onState?.(true)
        return true
      } catch (e) {
        wantRef.current = false
        releaseLane(channel)
        cbRef.current.onState?.(false)
        return false
      }
    },
    pause() {
      wantRef.current = false
      try { elRef.current?.pause() } catch {}
      releaseLane(channel)
      cbRef.current.onState?.(false)
    },
    stop() {
      wantRef.current = false
      try {
        const el = elRef.current
        if (el) { el.pause(); el.currentTime = 0 }
      } catch {}
      releaseLane(channel)
      cbRef.current.onState?.(false)
    },
    isPlaying: () => !!elRef.current && !elRef.current.paused && !elRef.current.ended,
    element: () => elRef.current,
    attachTo(host?: HTMLElement | null, controls = true) {
      const el = elRef.current
      if (!el || !host) return
      el.controls = controls
      el.className = 'w-full h-8'
      if (el.parentElement !== host) host.appendChild(el)
    }
  }

  // one element, wired once; state flows back through the callbacks
  useEffect(() => {
    const el = elRef.current
    if (!el) return
    const onPlay = () => cbRef.current.onState?.(true)
    const onStop = () => { audioBus.release(channel); cbRef.current.onState?.(false) }
    const onEnded = () => { onStop(); cbRef.current.onEnded?.() }
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onStop)
    el.addEventListener('ended', onEnded)
    el.addEventListener('error', onStop)
    return () => {
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onStop)
      el.removeEventListener('ended', onEnded)
      el.removeEventListener('error', onStop)
      try { el.pause() } catch {}
      audioBus.release(channel)
    }
  }, [channel])

  // be a real lane owner: suspend when something else speaks, resume when it finishes
  useEffect(() => audioBus.register({
    channel,
    suspend: () => { try { elRef.current?.pause() } catch {} },
    maybeResume: () => { if (wantRef.current) void player.play() },
    isWanted: () => wantRef.current
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [channel])

  return player
}
