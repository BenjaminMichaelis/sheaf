import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import TextField from '@mui/material/TextField'
import { FormDialog, FormDialogBody } from '@/components/FormDialog'

interface HarnessProps {
  saving?: boolean
  description?: string
  error?: string | null
  onSubmit?: (name: string) => void
  onClose?: () => void
}

function NameForm({ error, onSubmit }: Pick<HarnessProps, 'error' | 'onSubmit'>) {
  const [name, setName] = useState('')

  return (
    <FormDialogBody title="Name it" submitLabel="Save" canSubmit={name.trim() !== ''} error={error} onSubmit={() => onSubmit?.(name.trim())}>
      <TextField label="Name" value={name} onChange={event => setName(event.target.value)} autoFocus />
    </FormDialogBody>
  )
}

function Harness({ saving = false, description, error = null, onSubmit, onClose = () => {} }: HarnessProps) {
  return (
    <FormDialog open saving={saving} description={description} onClose={onClose}>
      <NameForm error={error} onSubmit={onSubmit} />
    </FormDialog>
  )
}

describe('FormDialog', () => {
  it('FormDialog_WithDescription_IsNamedByItsTitleAndDescribedByIt', () => {
    render(<Harness description="It is shown to everyone." />)

    const dialog = screen.getByRole('dialog', { name: 'Name it' })
    expect(dialog).toHaveAccessibleDescription('It is shown to everyone.')
  })

  it('FormDialog_EnterInAField_SubmitsTheForm', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText('Name'), ' Thursday {Enter}')

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Thursday')
  })

  it('FormDialog_Incomplete_DisablesSaveAndIgnoresEnter', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText('Name'), '   {Enter}')

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('FormDialog_Saving_IgnoresEscapeAndDisablesCancelAndSave', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness saving onClose={onClose} />)

    await user.keyboard('{Escape}')

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled()
  })

  it('FormDialog_Idle_ClosesOnEscapeAndCancel', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)

    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('FormDialog_ErrorWhileSavingAgain_HidesItUntilTheSaveIsDone', async () => {
    const { rerender } = render(<Harness error="It was refused." />)
    expect(screen.getByRole('alert')).toHaveTextContent('It was refused.')

    rerender(<Harness saving error="It was refused." />)

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})
