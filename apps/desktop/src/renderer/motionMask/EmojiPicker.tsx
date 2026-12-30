import { useTranslation } from 'react-i18next'
import { MASK_EMOJI } from '../../shared/maskEmoji'

export function EmojiPicker({ value, disabled, onChange }: {
  value: number
  disabled?: boolean
  onChange: (id: number) => void
}) {
  const { t } = useTranslation()
  return (
    <label>
      {t('effects.motionMask.params.emoji')}{' '}
      <select value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))}>
        {MASK_EMOJI.map((glyph, id) => (
          <option key={id} value={id}>{glyph || t('effects.motionMask.solid')}</option>
        ))}
      </select>
    </label>
  )
}
