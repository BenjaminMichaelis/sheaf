import { useState } from 'react'
import TextField from '@mui/material/TextField'
import type { components } from '@/api/schema'
import { FormDialog, FormDialogBody } from '@/components/FormDialog'
import { splitName } from '@/utils/names'

type PersonRequest = components['schemas']['PersonRequest']

interface NewPersonDialogProps {
  open: boolean
  /** The name typed into the search, which starts the form. */
  initialName: string
  onClose: () => void
  onAdd: (person: PersonRequest) => void
}

/**
 * Collects a new person's name, with email and phone clearly optional (#188 UI-PPL-01). Nothing is saved until the
 * meeting is, and each opening starts fresh.
 */
export default function NewPersonDialog({ open, initialName, onClose, onAdd }: NewPersonDialogProps) {
  return (
    <FormDialog open={open} onClose={onClose}>
      <NewPersonForm initialName={initialName} onAdd={onAdd} />
    </FormDialog>
  )
}

function NewPersonForm({ initialName, onAdd }: Pick<NewPersonDialogProps, 'initialName' | 'onAdd'>) {
  const [name, setName] = useState(initialName)
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')

  return (
    <FormDialogBody
      title="New person"
      submitLabel="Add"
      canSubmit={name.trim() !== ''}
      onSubmit={() => onAdd({ ...splitName(name), email: email.trim() || null, phone: phone.trim() || null })}
    >
      <TextField label="Name" value={name} onChange={event => setName(event.target.value)} required autoFocus />
      <TextField label="Email (optional)" type="email" value={email} onChange={event => setEmail(event.target.value)} />
      <TextField label="Phone (optional)" type="tel" value={phone} onChange={event => setPhone(event.target.value)} />
    </FormDialogBody>
  )
}
