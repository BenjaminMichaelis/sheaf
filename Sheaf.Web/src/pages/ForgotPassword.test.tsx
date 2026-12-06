import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { json, mockApi, renderApp } from '@/test/renderApp'
import ForgotPassword from './ForgotPassword'

describe('ForgotPassword', () => {
  it('ForgotPassword_EmailSubmitted_RequestsLinkAndSaysItWasSent', async () => {
    const requested: string[] = []
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/forgot-password': async request => {
        // SAFETY: the page sends an EmailRequest.
        requested.push(((await request.json()) as { email: string }).email)

        return new Response(null, { status: 202 })
      },
    })

    const { user } = renderApp(<ForgotPassword />)
    await user.click(screen.getByLabelText(/^Email/))
    await user.paste('ada@example.org')
    await user.click(screen.getByTestId('send-link-button'))

    expect(await screen.findByTestId('link-sent')).toHaveTextContent('ada@example.org')
    expect(requested).toEqual(['ada@example.org'])
  })

  it('ForgotPassword_TooManyRequests_KeepsFormAndSaysWhy', async () => {
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/forgot-password': () => new Response('Too many requests. Try again later.', { status: 429 }),
    })

    const { user } = renderApp(<ForgotPassword />)
    await user.click(screen.getByLabelText(/^Email/))
    await user.paste('ada@example.org')
    await user.click(screen.getByTestId('send-link-button'))

    expect(await screen.findByText('Too many requests. Try again later.')).toBeInTheDocument()
    expect(screen.queryByTestId('link-sent')).not.toBeInTheDocument()
  })
})
