import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { addEffect, type LayerSummary, type VideoClipView } from '../ipc'
import { useProjectSummary } from '../state/projectStore'
import { frameIndexRound, timeUsAtFrame } from '../frames'
import { createGpu } from './gpu'
import { follow } from './tracker'
import { scan, uncertain, type Engine, type Result } from './review'
import type { Box, Frame } from './tracker'
import { openClip } from './source'
import { maskTracks } from './tracks'
import './motionMask.css'

type Props = {
  layer: LayerSummary
  clip: VideoClipView
  num: number
  den: number
  onMutated: () => Promise<void>
}

export function MotionMask(props: Props) {
  const { t } = useTranslation()
  const media = useProjectSummary()?.media.find((m) => m.id === props.clip.media_id)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="motion-launch"
        disabled={!media?.available || props.layer.locked}
        onClick={() => setOpen(true)}
      >
        {t('effects.motionMask.name')}…
      </button>
      {open &&
        media &&
        createPortal(
          <Editor
            {...props}
            path={media.path}
            close={() => setOpen(false)}
            key={[
              props.layer.id,
              props.layer.t_start_us,
              props.layer.t_end_us,
              props.clip.src_in_us,
              media.path,
            ].join(':')}
          />,
          document.body,
        )}
    </>
  )
}

function Editor({
  layer,
  clip,
  path,
  num,
  den,
  close,
  onMutated,
}: Props & { path: string; close: () => void }) {
  const { t } = useTranslation()
  const label = (key: string) => t('effects.motionMask.' + key)
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [index, setIndex] = useState(0)
  const [mode, setMode] = useState('auto')
  const [active, setActive] = useState('')
  const [pad, setPad] = useState(6)
  const [color, setColor] = useState('#111111')
  const [show, setShow] = useState(true)
  const [checked, setChecked] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [version, refresh] = useState(0)
  const start = frameIndexRound(layer.t_start_us, num, den)
  const count = frameIndexRound(layer.t_end_us, num, den) - start
  const [times] = useState(() =>
    Array.from({ length: count }, (_, i) => timeUsAtFrame(start + i, num, den) - layer.t_start_us),
  )
  const [results] = useState<Result[]>(() => Array(count).fill(undefined))
  const [anchors] = useState(() => new Set<number>())
  const [source] = useState(() => document.createElement('canvas'))
  const pixels = source.getContext('2d', { willReadFrequently: true })!
  const reader = useRef<Awaited<ReturnType<typeof openClip>> | null>(null)
  const origin = useRef<{ x: number; y: number } | null>(null)
  const stop = useRef(false)
  const history = useRef<{ results: Result[]; anchors: number[] } | null>(null)
  const gaps = busy ? [] : uncertain(results)
  const gap = gaps.find((g) => index >= g.from && index <= g.to)
  const complete = !results.includes(undefined)
  const selected = results.find((r): r is Box => !!r && r !== 'absent')

  function paint(i: number, outline?: Box) {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.drawImage(source, 0, 0)
    const b = outline ?? results[i]
    if (!b || b === 'absent') return
    if (show && !outline) {
      const x = Math.max(0, Math.min(source.width - b.width - 2 * pad, b.x - pad))
      const y = Math.max(0, Math.min(source.height - b.height - 2 * pad, b.y - pad))
      ctx.fillStyle = color
      ctx.fillRect(x, y, b.width + 2 * pad, b.height + 2 * pad)
    }
    ctx.strokeStyle = '#67ffca'
    ctx.strokeRect(b.x, b.y, b.width, b.height)
  }
  async function display(i: number, direction = 1) {
    const image = await reader.current!.read(i, direction)
    if (!canvas.current) return
    pixels.drawImage(image, 0, 0)
    setIndex(i)
    paint(i)
  }
  function gray(): Frame {
    const { width, height } = source
    const data = pixels.getImageData(0, 0, width, height).data
    const out = new Uint8Array(width * height)
    for (let j = 0; j < out.length; j++)
      out[j] = (77 * data[j * 4]! + 150 * data[j * 4 + 1]! + 29 * data[j * 4 + 2]!) >> 8
    return { width, height, pixels: out }
  }
  useEffect(() => {
    const ctrl = new AbortController()
    dialog.current!.showModal()
    void openClip(path, clip, times, ctrl.signal)
      .then(async (r) => {
        if (ctrl.signal.aborted) return
        reader.current = r
        canvas.current!.width = source.width = r.width
        canvas.current!.height = source.height = r.height
        await display(0)
        setBusy(false)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(label('decode'))
      })
    return () => {
      stop.current = true
      ctrl.abort()
      dialog.current?.close()
    }
  }, [])
  useEffect(() => {
    if (!busy) paint(index)
  }, [show, color, pad, index, version, busy])
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    stop.current = false
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setPlaying(false)
      refresh((v) => v + 1)
    }
  }
  function save() {
    history.current = { results: results.slice(), anchors: [...anchors] }
    setChecked(false)
  }
  async function track(box: Box) {
    save()
    const engine: Engine = { onFailure: () => setActive('CPU') }
    let device: Awaited<ReturnType<typeof createGpu>> | undefined
    const first = gray()
    if (mode !== 'cpu') {
      try {
        device = await createGpu()
        if (mode === 'gpu') engine.gpu = device
        else {
          const start = performance.now()
          for (let i = 0; i < 5; i++) follow(first, first, box, 12)
          const cpu = performance.now() - start
          await device.follow(first, first, box)
          const t = performance.now()
          for (let i = 0; i < 5; i++) await device.follow(first, first, box)
          if (performance.now() - t < cpu) engine.gpu = device
        }
      } catch {
        setActive('CPU')
      }
    }
    setActive(engine.gpu ? 'WebGPU' : 'CPU')
    try {
      const iterator = scan(results, anchors, index, first, box, complete, engine)
      let step = await iterator.next()
      while (!step.done && canvas.current) {
        const { i, direction } = step.value
        await display(i, direction)
        step = await iterator.next(gray())
        paint(i)
        if (i % 8 === 0) await new Promise((r) => setTimeout(r, 0))
      }
      if (canvas.current) await display(index)
      setShow(true)
    } finally {
      device?.dispose()
    }
  }
  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(
        source.width,
        Math.max(0, Math.round(((e.clientX - r.left) * source.width) / r.width)),
      ),
      y: Math.min(
        source.height,
        Math.max(0, Math.round(((e.clientY - r.top) * source.height) / r.height)),
      ),
    }
  }
  function selection(e: React.PointerEvent<HTMLCanvasElement>) {
    const a = origin.current!,
      b = point(e)
    if (selected)
      return {
        ...selected,
        x: Math.max(0, Math.min(source.width - selected.width, Math.round(b.x - selected.width / 2))),
        y: Math.max(0, Math.min(source.height - selected.height, Math.round(b.y - selected.height / 2))),
      }
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    }
  }
  function undo() {
    const old = history.current
    if (!old) return
    old.results.forEach((v, i) => (results[i] = v))
    anchors.clear()
    old.anchors.forEach((i) => anchors.add(i))
    history.current = null
    setChecked(false)
    refresh((v) => v + 1)
  }
  return (
    <dialog
      ref={dialog}
      className="motion-editor"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <b>{label('name')}</b>
        <span>
          {index + 1} / {count} · {((times[index] ?? 0) / 1e6).toFixed(2)} s
        </span>
        <button onClick={close}>×</button>
      </header>
      <canvas
        ref={canvas}
        onPointerDown={(e) => {
          if (!busy && e.isPrimary) {
            origin.current = point(e)
            e.currentTarget.setPointerCapture(e.pointerId)
          }
        }}
        onPointerMove={(e) => {
          if (origin.current) paint(index, selection(e))
        }}
        onPointerCancel={() => {
          origin.current = null
          paint(index)
        }}
        onPointerUp={(e) => {
          if (!origin.current || busy) return
          const box = selection(e)
          origin.current = null
          if (box.width >= 6 && box.height >= 6) void run(() => track(box))
          else paint(index)
        }}
      />
      <input
        type="range"
        min={0}
        max={count - 1}
        value={index}
        disabled={busy}
        onChange={(e) => {
          const i = e.target.valueAsNumber
          void run(() => display(i))
        }}
      />
      <div>
        <button
          disabled={busy && !playing}
          onClick={() => {
            if (playing) {
              stop.current = true
              return
            }
            void run(async () => {
              setPlaying(true)
              for (let i = index === count - 1 ? 0 : index; i < count && !stop.current; i++) {
                await display(i)
                await new Promise((r) => setTimeout(r, (1000 * den) / num))
              }
            })
          }}
        >
          {playing ? 'Ⅱ' : '▶'}
        </button>
        <select value={mode} disabled={busy} onChange={(e) => setMode(e.target.value)}>
          <option value="auto">Auto</option>
          <option value="cpu">CPU</option>
          <option value="gpu">WebGPU</option>
        </select>
        <span>{active}</span>
        <input
          type="color"
          disabled={busy}
          value={color}
          onChange={(e) => {
            setColor(e.target.value)
            setChecked(false)
          }}
        />
        <label>
          {label('margin')}{' '}
          <input
            type="range"
            min={0}
            max={48}
            value={pad}
            disabled={busy}
            onChange={(e) => {
              setPad(e.target.valueAsNumber)
              setChecked(false)
            }}
          />{' '}
          {pad}
        </label>
        <label>
          <input type="checkbox" checked={show} disabled={busy} onChange={() => setShow(!show)} />
          {label('show')}
        </label>
        <button disabled={busy || !history.current} onClick={undo}>
          {label('undo')}
        </button>
      </div>
      <p role="status">
        {error || (busy && !playing ? label('working') : complete ? label('review') : label('select'))}
      </p>
      <div>
        {gaps.length > 0 && (
          <button
            disabled={busy}
            onClick={() => void run(() => display((gaps.find((g) => g.from > index) ?? gaps[0]!).from))}
          >
            {label('next')} ({gaps.length})
          </button>
        )}
        {complete && (
          <button
            disabled={busy && !playing}
            onClick={() => {
              stop.current = true
              setShow(false)
              setChecked(false)
            }}
          >
            {label('miss')}
          </button>
        )}
        {complete && (
          <button
            disabled={busy}
            onClick={() => {
              save()
              for (let i = gap?.from ?? index; i <= (gap?.to ?? index); i++) {
                results[i] = 'absent'
                anchors.delete(i)
              }
              refresh((v) => v + 1)
            }}
          >
            {label('absent')} {(gap?.from ?? index) + 1}–{(gap?.to ?? index) + 1}
          </button>
        )}
        <label>
          <input
            type="checkbox"
            checked={checked}
            disabled={busy || !complete || !!gaps.length || !selected}
            onChange={() => setChecked(!checked)}
          />
          {label('checked')}
        </label>
        <button
          className="motion-save"
          disabled={busy || !checked || !complete || !!gaps.length}
          onClick={() =>
            void run(async () => {
              await addEffect(
                layer.id,
                'motionMask',
                maskTracks(results, times, source.width, source.height, pad, color),
              )
              close()
              await onMutated()
            })
          }
        >
          {label('apply')}
        </button>
      </div>
    </dialog>
  )
}
