import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { errorText } from '@/services/apiClient'
import { invitationsKey, revokeInvitation } from '@/services/churchQueries'

/** Revokes a pending invitation, then refreshes every invitation list so it shows what the API now holds. */
export function useRevokeInvitation(churchId: string) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()

  return useMutation({
    mutationFn: (invitationId: string) => revokeInvitation(churchId, invitationId),
    onSuccess: () => enqueueSnackbar('Invitation revoked', { variant: 'success' }),
    onError: error => enqueueSnackbar(errorText(error), { variant: 'error' }),
    // Returned, so the mutation stays pending until the lists are fresh (TanStack Query, "Invalidations from Mutations").
    onSettled: () => queryClient.invalidateQueries({ queryKey: invitationsKey(churchId) }),
  })
}
