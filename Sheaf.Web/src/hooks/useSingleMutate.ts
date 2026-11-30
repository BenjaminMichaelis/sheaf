import { useRef } from 'react'
import type { UseMutationResult } from '@tanstack/react-query'

/**
 * The mutation's `mutate`, but ignoring calls while one it started is still running. `isPending` only changes on the
 * next render, so two clicks in the same tick would otherwise both start it, sending a change twice.
 */
export function useSingleMutate<TData, TError, TVariables, TContext>({ mutate }: UseMutationResult<TData, TError, TVariables, TContext>) {
  // Set on the call itself, so the second of two quick clicks sees it.
  const running = useRef(false)

  return (variables: TVariables) => {
    if (running.current) return

    running.current = true
    // A callback given to mutate runs only for its latest call, which while this is set is always this one.
    mutate(variables, {
      onSettled: () => {
        running.current = false
      },
    })
  }
}
