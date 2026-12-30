import {
  HOLD_EXTRAPOLATION,
  inIdentity,
  outIdentity,
  MAX_RESIDENT_KEYFRAMES,
  type Animated,
  type Keyframe,
} from '../../shared/keyframe'
import { EFFECT_PARAM_DECIMALS, quantize } from '../keyframe/descriptors'
import type { Result } from './review'
import type { Box } from './tracker'

export function maskTracks(
  results: Result[],
  times: number[],
  width: number,
  height: number,
  pad: number,
  color: string,
  emoji = 0,
) {
  const box = results.find((b): b is Box => !!b && b !== 'absent')
  if (!box || results.includes(null) || results.includes(undefined) || times.length !== results.length)
    throw Error('Incomplete tracking')
  function channel(values: number[]): Animated<number> {
    const keys: Keyframe<number>[] = []
    // Match quantizeEffectTrack before collapsing Hold keys and comparing
    // the published project with the submitted tracks.
    for (const [i, raw] of values.entries()) {
      const value = quantize(raw, EFFECT_PARAM_DECIMALS)
      if (keys.at(-1)?.value === value) continue
      keys.push({
        id: crypto.randomUUID(),
        t_us: times[i]!,
        value,
        in: inIdentity(),
        out: outIdentity(),
        continuity: 'Broken',
        segment: { kind: 'Hold' },
      })
    }
    if (keys.length > MAX_RESIDENT_KEYFRAMES)
      throw Error('Too many keys. Split the clip before tracking.')
    return keys.length === 1
      ? { mode: 'Static', value: keys[0]!.value }
      : { mode: 'Keyframed', value: keys, extrapolate: HOLD_EXTRAPOLATION }
  }
  const w = Math.min(width, box.width + 2 * pad),
    h = Math.min(height, box.height + 2 * pad)
  const position = (axis: 'x' | 'y', size: number, span: number) =>
    channel(
      results.map((b) =>
        b && b !== 'absent' ? Math.max(0, Math.min(size - span, b[axis] - pad)) / size : 0,
      ),
    )
  const rgb = (offset: number) => channel([parseInt(color.slice(offset, offset + 2), 16) / 255])
  return {
    x: position('x', width, w),
    y: position('y', height, h),
    width: channel([w / width]),
    height: channel([h / height]),
    red: rgb(1),
    green: rgb(3),
    blue: rgb(5),
    emoji: channel([emoji]),
    visible: channel(results.map((v) => (v === 'absent' ? 0 : 1))),
  }
}
