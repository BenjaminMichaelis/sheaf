import { useState } from 'react'
import ConfirmMeetingDialog from '@/components/ConfirmMeetingDialog'
import { useChurch } from '@/contexts/ChurchContext'
import type { Attendees } from './useAttendees'

interface AttendeesConfirmDialogProps {
  attendees: Attendees
  saving: boolean
  /** Called once the dialog has finished closing, to move focus back to the page. */
  onClosed: () => void
  /** Saves again with confirm, after the user has seen every warning. */
  onSaveAnyway: () => void
}

/** The "Check before saving" dialog for a meeting being recorded or corrected, wired to its attendees. */
export default function AttendeesConfirmDialog({ attendees, saving, onClosed, onSaveAnyway }: AttendeesConfirmDialogProps) {
  const { labels } = useChurch()
  const { confirmation } = attendees
  // The last warnings stay shown while the dialog fades out, rather than emptying as it closes.
  const [shown, setShown] = useState(confirmation)

  if (confirmation !== null && confirmation !== shown) setShown(confirmation)

  return (
    <ConfirmMeetingDialog
      open={confirmation !== null}
      groupLabel={labels.one.toLowerCase()}
      sameDay={shown?.sameDay ?? false}
      duplicates={shown?.duplicates ?? []}
      saving={saving}
      onClosed={onClosed}
      onUseExisting={attendees.chooseExisting}
      onSaveAnyway={onSaveAnyway}
      onClose={attendees.closeConfirmation}
    />
  )
}
