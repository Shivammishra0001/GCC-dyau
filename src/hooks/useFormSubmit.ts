import { useCallback, useState } from 'react'
import type { SubmitResult } from '../services/forms'

/** Shared submit state machine for all public forms. */
export function useFormSubmit() {
  const [status, setStatus] = useState<'idle' | 'submitting' | 'done'>('idle')
  const [result, setResult] = useState<SubmitResult | null>(null)

  const run = useCallback(async (fn: () => Promise<SubmitResult>) => {
    setStatus('submitting')
    setResult(null)
    const r = await fn()
    setResult(r)
    setStatus('done')
    return r
  }, [])

  const reset = useCallback(() => {
    setStatus('idle')
    setResult(null)
  }, [])

  return { status, result, run, reset }
}
