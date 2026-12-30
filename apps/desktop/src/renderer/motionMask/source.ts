import { CanvasSink } from 'mediabunny'
import { convertFileSrc } from '../bridge/ipc'
import { openMediaInput } from '../render/decoder/mediaInput'
import type { VideoClipView } from '../ipc'
import { contentAtUs } from '../layerTiming'

export async function openClip(path: string, clip: VideoClipView, times: number[], signal: AbortSignal) {
  const media = await openMediaInput(convertFileSrc(path), signal)
  const track = media.videoTrack
  const origin = await track.getFirstTimestamp()
  const scale = Math.min(1, 640 / Math.max(track.displayWidth, track.displayHeight))
  const width = Math.max(1, Math.round(track.displayWidth * scale)),
    height = Math.max(1, Math.round(track.displayHeight * scale))
  const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 24 })
  let base = -1
  let cache: CanvasImageSource[] = []
  return {
    width,
    height,
    async read(i: number, direction = 1) {
      signal.throwIfAborted()
      if (!cache[i - base]) {
        base = direction > 0 ? i : Math.max(0, i - 23)
        const stamps = times.slice(base, base + 24).map((t) => origin + contentAtUs(clip, t) / 1e6)
        cache = []
        for await (const sample of sink.canvasesAtTimestamps(stamps)) {
          signal.throwIfAborted()
          if (!sample) throw Error('Video frame unavailable')
          cache.push(sample.canvas)
        }
      }
      signal.throwIfAborted()
      const frame = cache[i - base]
      if (!frame) throw Error('Video frame unavailable')
      return frame
    },
  }
}
