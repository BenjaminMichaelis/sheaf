import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import NewPersonDialog from '@/components/NewPersonDialog'

describe('NewPersonDialog', () => {
  it('NewPersonDialog_NameCleared_DisablesAddAndIgnoresEnter', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(<NewPersonDialog open initialName="Nina" onClose={() => {}} onAdd={onAdd} />)

    await user.clear(screen.getByLabelText(/Name/))
    await user.type(screen.getByLabelText(/Name/), '  {Enter}')

    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    expect(onAdd).not.toHaveBeenCalled()
  })
})
