import { useRef } from 'react'
import type { UseMutationResult } from '@tanstack/react-query'

/**
 * Starts the mutation, but ignores calls while one it started is still running. `isPending` only changes on the next
 * render, so two clicks in the same tick would otherwise both start it, sending a change twice.
 */
export function useSingleMutate<TData, TError, TVariables, TContext>({ mutateAsync }: UseMutationResult<TData, TError, TVariables, TContext>) {
  // Set on the call itself, so the second of two quick clicks sees it.
  const running = useRef(false)

  return (variables: TVariables) => {
    if (running.current) return

    running.current = true
    // Released when the call settles. A callback given to mutate would be skipped if the mutation were reset meanwhile,
    // leaving every later call ignored. The mutation's own onError reports a failure.
    mutateAsync(variables)
      .catch(() => {})
      .finally(() => {
        running.current = false
      })
  }
}
