import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'
import { FormDialog, FormDialogBody } from '@/components/FormDialog'

interface HarnessProps {
  saving?: boolean
  description?: string
  error?: string | null
  initialName?: string
  onSubmit?: (name: string) => void
  onClose?: () => void
}

function NameForm({ error, initialName = '', onSubmit }: Pick<HarnessProps, 'error' | 'initialName' | 'onSubmit'>) {
  const [name, setName] = useState(initialName)

  return (
    <FormDialogBody title="Name it" submitLabel="Save" canSubmit={name.trim() !== ''} error={error} onSubmit={() => onSubmit?.(name.trim())}>
      {/* Left enabled while saving, so a test can press Enter in it then. */}
      <TextField label="Name" value={name} onChange={event => setName(event.target.value)} autoFocus />
    </FormDialogBody>
  )
}

function Harness({ saving = false, description, error = null, initialName, onSubmit, onClose = () => {} }: HarnessProps) {
  return (
    <FormDialog open saving={saving} description={description} onClose={onClose}>
      <NameForm error={error} initialName={initialName} onSubmit={onSubmit} />
    </FormDialog>
  )
}

/** A button that opens the dialog, as a page does. */
function Opener() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <FormDialog open={open} onClose={() => setOpen(false)}>
        <NameForm />
      </FormDialog>
    </>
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

  it('FormDialog_SavingWithCompleteForm_DisablesButtonsAndIgnoresEscapeAndEnter', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const onClose = vi.fn()
    render(<Harness saving initialName="Thursday" onSubmit={onSubmit} onClose={onClose} />)

    await user.keyboard('{Escape}')
    await user.type(screen.getByLabelText('Name'), '{Enter}')

    expect(onClose).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled()
  })

  it('FormDialog_IdleEscape_Closes', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)

    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('FormDialog_IdleCancel_Closes', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('FormDialog_Cancelled_ReturnsFocusToWhatOpenedIt', async () => {
    const user = userEvent.setup()
    render(<Opener />)

    await user.click(screen.getByRole('button', { name: 'Open' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it('FormDialog_ErrorWhileSavingAgain_HidesItUntilTheSaveIsDone', () => {
    const { rerender } = render(<Harness error="It was refused." />)
    expect(screen.getByRole('alert')).toHaveTextContent('It was refused.')

    rerender(<Harness saving error="It was refused." />)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
