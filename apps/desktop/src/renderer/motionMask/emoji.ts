import { MASK_EMOJI } from '../../shared/maskEmoji'

// Rasterize once per glyph in each renderer. Neither the video nor the glyph
// leaves the device. A missing font never removes the opaque backing.
const glyphs = new Map<number, HTMLCanvasElement>()
export function emojiCanvas(value: number) {
  const id = Math.round(value)
  const glyph = MASK_EMOJI[id]
  if (!glyph) return null
  const cached = glyphs.get(id)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.font = '300px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif'
  ctx.fillStyle = 'white'
  const m = ctx.measureText(glyph)
  const w = m.actualBoundingBoxRight + m.actualBoundingBoxLeft
  const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent
  const scale = 368 / Math.max(w, h, 1)
  ctx.translate(192, 192)
  ctx.scale(scale, scale)
  ctx.fillText(glyph, m.actualBoundingBoxLeft - w / 2, m.actualBoundingBoxAscent - h / 2)
  glyphs.set(id, canvas)
  return canvas
}

export function paintMask(ctx: CanvasRenderingContext2D, x: number, y: number,
  width: number, height: number, color: string, emoji: number) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, width, height)
  const icon = emojiCanvas(emoji)
  const size = Math.min(width, height)
  if (icon && size > 0) ctx.drawImage(icon, x + (width - size) / 2, y + (height - size) / 2, size, size)
}
