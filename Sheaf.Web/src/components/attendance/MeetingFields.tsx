import type { Ref } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'

/** Most characters a meeting description may have, matching the API. */
const MAX_DESCRIPTION_LENGTH = 2000

export function DescriptionField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <TextField
      label="Description (optional)"
      value={value}
      onChange={event => onChange(event.target.value)}
      multiline
      minRows={2}
      slotProps={{ htmlInput: { maxLength: MAX_DESCRIPTION_LENGTH } }}
    />
  )
}

interface SaveBarProps {
  /** The save button, which takes focus back when the "Check before saving" dialog closes. */
  ref?: Ref<HTMLButtonElement>
  label: string
  /** How many are marked present, announced as it changes. */
  count: number
  /** Shows a spinner and disables the button, so a meeting is never sent twice. */
  saving: boolean
  disabled: boolean
  onSave: () => void
  children?: React.ReactNode
}

/**
 * The meeting's save button and present count. A button, not a form submit: Enter in the name search must choose a
 * person, never save the meeting.
 */
export function SaveBar({ ref, label, count, saving, disabled, onSave, children }: SaveBarProps) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
      <Button ref={ref} variant="contained" onClick={onSave} loading={saving} disabled={disabled}>
        {label}
      </Button>
      {children}
      {/* A status region, so screen readers announce the count as people are marked. */}
      <Typography role="status" color="text.secondary">
        {count} present
      </Typography>
    </Box>
  )
}
