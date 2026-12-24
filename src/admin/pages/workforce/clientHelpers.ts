import { admin, type ClientStatus, type ContractKind, type ContractStatus } from '../../api'
import { ApiError } from '../../../lib/api'
import { useAsync } from '../../components/ui'

export const CLIENT_STATUSES: ClientStatus[] = ['prospect', 'active', 'on_hold', 'inactive']
export const CONTRACT_KINDS: ContractKind[] = ['msa', 'sow', 'amendment', 'nda', 'other']
export const CONTRACT_STATUSES: ContractStatus[] = ['draft', 'active', 'expired', 'terminated', 'renewed']
export const kindLabels: Record<ContractKind, string> = { msa: 'Master services agreement', sow: 'Statement of work', amendment: 'Amendment', nda: 'NDA', other: 'Other' }
export const CURRENCIES = ['INR', 'AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'USD', 'EUR', 'GBP']
export const errMsg = (e: unknown, fallback = 'Something went wrong') => (e instanceof ApiError ? e.message : fallback)
/** Staff pickers: the Team list needs team.view; recruiters fall back to the interviewer list. */
export const useStaffOptions = () => useAsync(() => admin.team().catch(() => admin.interviewers()), [])
export const nul = (s: string) => (s.trim() === '' ? null : s.trim())
export const num = (s: string) => (s.trim() === '' ? null : Number(s))
