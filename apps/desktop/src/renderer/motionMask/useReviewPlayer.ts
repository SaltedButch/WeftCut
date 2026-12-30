import { useEffect, useRef, useState } from 'react'
import { openClip } from './source'
import type { VideoClipView } from '../ipc'

type Reader = Awaited<ReturnType<typeof openClip>>

// The decoder reuses canvas buffers. Serialize reads and discard superseded
// seeks before touching the displayed frame, including after a pause.
export function useReviewPlayer(
  path: string, clip: VideoClipView, times: number[], frameMs: number, decodeError: string,
) {
  const [source] = useState(() => document.createElement('canvas'))
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [index, setIndex] = useState(0)
  const [target, setTarget] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const reader = useRef<Reader | null>(null)
  const generation = useRef(0)
  const queue = useRef(Promise.resolve())
  const timer = useRef<number | undefined>(undefined)

  function pause() {
    generation.current++
    window.clearTimeout(timer.current)
    setPlaying(false)
    setTarget(null)
  }

  function request(i: number, play: boolean, token: number, last = times.length - 1) {
    const start = performance.now()
    if (!play) setTarget(i)
    queue.current = queue.current.then(async () => {
      if (token !== generation.current || !reader.current) return
      const image = await reader.current.read(i, !play && i < index ? -1 : 1)
      if (token !== generation.current) return
      source.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0)
      setIndex(i)
      setReady(true)
      setTarget(null)
      if (play && i < last) {
        timer.current = window.setTimeout(
          () => request(i + 1, true, token, last), Math.max(0, frameMs - (performance.now() - start)),
        )
      } else setPlaying(false)
    }).catch(() => {
      if (token !== generation.current) return
      pause()
      setError(decodeError)
    })
  }

  function seek(i: number) {
    pause()
    setError('')
    request(Math.max(0, Math.min(times.length - 1, i)), false, generation.current)
  }

  function play(from = index === times.length - 1 ? 0 : index + 1, last = times.length - 1) {
    pause()
    setError('')
    setPlaying(true)
    request(from, true, generation.current, last)
  }

  useEffect(() => {
    const ctrl = new AbortController()
    void openClip(path, clip, times, ctrl.signal).then((r) => {
      if (ctrl.signal.aborted) return
      reader.current = r
      source.width = r.width
      source.height = r.height
      seek(0)
    }).catch(() => {
      if (!ctrl.signal.aborted) setError(decodeError)
    })
    return () => {
      generation.current++
      window.clearTimeout(timer.current)
      ctrl.abort()
      reader.current = null
    }
  }, [])

  // A correction may start while a cancelled playback read is still draining.
  async function read(i: number, direction: number) {
    await queue.current
    if (!reader.current) throw Error(decodeError)
    return reader.current.read(i, direction)
  }

  return { source, ready, error, index, target, playing, play, pause, seek, read }
}
