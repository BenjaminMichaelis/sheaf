import { createContext, use, useId, type ReactNode } from 'react'
import Alert from '@mui/material/Alert'
import Button, { type ButtonProps } from '@mui/material/Button'
import Dialog, { type DialogProps } from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'

interface FormDialogContextValue {
  saving: boolean
  onClose: () => void
  description?: ReactNode
  descriptionId: string
}

const FormDialogContext = createContext<FormDialogContextValue | null>(null)

interface FormDialogProps {
  open: boolean
  /** Whether a save is under way; the dialog can't be closed until it is done. */
  saving?: boolean
  /** Text explaining what the form does, read out with the title. */
  description?: ReactNode
  maxWidth?: DialogProps['maxWidth']
  onClose: () => void
  /** Whether closing returns focus to what opened it; false when that is gone or the caller moves focus itself. */
  restoreFocus?: boolean
  /** Called once the dialog has finished closing. */
  onClosed?: () => void
  /**
   * The form, rendered only while open, so each opening starts from fresh state; give it a `key` to start again when
   * what it edits changes. It renders a {@link FormDialogBody}.
   */
  children: ReactNode
}

/**
 * A dialog holding one form (MUI's form dialog pattern: https://mui.com/material-ui/react-dialog/#form-dialogs). It is
 * named by its title, and while saving it ignores Escape and backdrop clicks so the result is never lost.
 */
export function FormDialog({ open, saving = false, description, maxWidth = 'xs', onClose, restoreFocus = true, onClosed, children }: FormDialogProps) {
  const descriptionId = useId()

  return (
    <Dialog
      open={open}
      onClose={saving ? undefined : onClose}
      fullWidth
      maxWidth={maxWidth}
      // MUI names the dialog by its DialogTitle.
      aria-describedby={description ? descriptionId : undefined}
      disableRestoreFocus={!restoreFocus}
      slotProps={{ transition: { onExited: onClosed } }}
    >
      <FormDialogContext value={{ saving, onClose, description, descriptionId }}>{open && children}</FormDialogContext>
    </Dialog>
  )
}

interface FormDialogBodyProps {
  title: ReactNode
  /** The form's fields. */
  children: ReactNode
  submitLabel: ReactNode
  submitColor?: ButtonProps['color']
  /** False while the form is incomplete, which disables submitting it. */
  canSubmit?: boolean
  /** Shown above the error, for example when someone else changed what is being edited. */
  notice?: ReactNode
  /** Why the last save was refused; hidden while saving again. */
  error?: string | null
  onSubmit: () => void
}

function useFormDialog() {
  const dialog = use(FormDialogContext)

  if (dialog === null) throw new Error('This must be inside a FormDialog.')

  return dialog
}

/** Whether the enclosing {@link FormDialog} is saving, so a form can disable its fields meanwhile. */
// eslint-disable-next-line react-refresh/only-export-components
export function useFormDialogSaving() {
  return useFormDialog().saving
}

/** The title, form, and Cancel and submit buttons of a {@link FormDialog}. */
export function FormDialogBody({ title, children, submitLabel, submitColor, canSubmit = true, notice, error, onSubmit }: FormDialogBodyProps) {
  const { saving, onClose, description, descriptionId } = useFormDialog()
  const formId = useId()

  return (
    <>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <form
          id={formId}
          onSubmit={event => {
            event.preventDefault()

            if (canSubmit && !saving) onSubmit()
          }}
        >
          <Stack spacing={2} sx={{ pt: 1 }}>
            {description && <DialogContentText id={descriptionId}>{description}</DialogContentText>}
            {children}
            {notice}
            {error && !saving && <Alert severity="error">{error}</Alert>}
          </Stack>
        </form>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" form={formId} variant="contained" color={submitColor} loading={saving} disabled={!canSubmit}>
          {submitLabel}
        </Button>
      </DialogActions>
    </>
  )
}
