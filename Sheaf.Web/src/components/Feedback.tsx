import Box, { type BoxProps } from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'

/** An alert's action button, styled as MUI's Alert examples show. */
export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <Button color="inherit" size="small" onClick={onClick}>
      Retry
    </Button>
  )
}

/** A centred spinner for content that is still loading. Other props, including `sx`, go to the root Box. */
export function Loading({ sx, ...props }: BoxProps) {
  return (
    <Box {...props} sx={[{ display: 'flex', justifyContent: 'center', py: 3 }, ...(Array.isArray(sx) ? sx : [sx])]}>
      <CircularProgress aria-label="Loading" />
    </Box>
  )
}
