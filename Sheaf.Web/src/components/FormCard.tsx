import type { ReactNode } from 'react'
import Container from '@mui/material/Container'
import Paper from '@mui/material/Paper'

/** The raised, centred card that holds a single form, such as sign-in or account settings. */
export default function FormCard({ children }: { children: ReactNode }) {
  return (
    <Container maxWidth="xs" disableGutters sx={{ mt: 4 }}>
      <Paper elevation={3} sx={{ p: 4 }}>
        {children}
      </Paper>
    </Container>
  )
}
