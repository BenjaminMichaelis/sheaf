import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useSingleMutate } from '@/hooks/useSingleMutate'

/** A mutation whose calls each wait until the test settles them, recording what each was sent. */
function setup() {
  const sent: string[] = []
  const settle: { succeed: () => void; fail: () => void }[] = []
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>

  const { result } = renderHook(
    () => {
      const mutation = useMutation({
        mutationFn: (value: string) =>
          new Promise<void>((resolve, reject) => {
            sent.push(value)
            settle.push({ succeed: resolve, fail: () => reject(new Error('Refused.')) })
          }),
      })

      return { send: useSingleMutate(mutation), reset: mutation.reset }
    },
    { wrapper },
  )

  // Both calls happen in one tick, as two quick clicks do, before a render could report the first as pending.
  const sendTwice = (first: string, second: string) =>
    act(() => {
      result.current.send(first)
      result.current.send(second)
    })

  const settleFirst = async (outcome: 'succeed' | 'fail') => {
    await waitFor(() => expect(settle).toHaveLength(1))

    const [first] = settle

    if (first === undefined) expect.unreachable('The first call never started.')

    await act(async () => first[outcome]())
  }

  return { send: (value: string) => act(() => result.current.send(value)), sendTwice, reset: () => act(() => result.current.reset()), settleFirst, sent }
}

describe('useSingleMutate', () => {
  it('UseSingleMutate_CalledTwiceInOneTick_SendsOnlyTheFirst', async () => {
    const { sendTwice, sent } = setup()

    await sendTwice('first', 'second')

    await waitFor(() => expect(sent).toEqual(['first']))
  })

  it.each([
    ['Succeeded', 'succeed'],
    ['Failed', 'fail'],
  ] as const)('UseSingleMutate_CalledAfterTheFirst%s_SendsAgain', async (_, outcome) => {
    const { send, settleFirst, sent } = setup()
    await send('first')

    await settleFirst(outcome)
    await send('again')

    await waitFor(() => expect(sent).toEqual(['first', 'again']))
  })

  it('UseSingleMutate_ResetWhileTheFirstRuns_SendsAgainOnceItSettles', async () => {
    const { send, reset, settleFirst, sent } = setup()
    await send('first')

    await reset()
    await settleFirst('succeed')
    await send('again')

    await waitFor(() => expect(sent).toEqual(['first', 'again']))
  })
})
