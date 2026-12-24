import { Copy, Link2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { admin, fmtDate, hasRole } from '../../api'
import { ApiError } from '../../../lib/api'
import { useAdminAuth } from '../../auth'
import { Alert, Btn, Card, F, In, Stat, Table, Td, Toggle, useAsync } from '../../components/ui'

/**
 * Personal referral links: a recruiter shares `/submit-resume?ref=<token>`; a *new* candidate who submits through it
 * is credited to that recruiter. Existing candidates keep their original credit (BUSINESS_RULES R2.1).
 */
export function ReferralsPage() {
  const { user } = useAdminAuth()
  const canSeeAll = hasRole(user, 'super_admin', 'admin', 'hr_manager')
  const canCreate = hasRole(user, 'super_admin', 'admin', 'recruiter', 'hr_manager')
  const [all, setAll] = useState(false)
  const links = useAsync(() => admin.referrals(all), [all])
  const me = useAsync(() => admin.myAttribution(), [])
  const [label, setLabel] = useState('')
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await admin.createReferral(label.trim()); setLabel(''); setMsg({ kind: 'success', text: 'Link created.' }); links.reload() } catch (x) { setMsg({ kind: 'error', text: x instanceof ApiError ? x.message : String(x) }) }
  }
  const origin = links.data?.origin || window.location.origin
  const urlFor = (token: string) => `${origin}/submit-resume?ref=${encodeURIComponent(token)}`
  const copy = async (token: string) => { try { await navigator.clipboard.writeText(urlFor(token)); setMsg({ kind: 'success', text: 'Link copied to the clipboard.' }) } catch { setMsg({ kind: 'error', text: 'Could not copy — select the link text and copy it manually.' }) } }
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-display text-2xl text-ink">Referral links</h2><p className="text-sm text-stone">Share your link; new candidates who submit a CV through it are credited to you as the sourcing recruiter.</p></div>
        <Btn variant="secondary" size="sm" onClick={() => { links.reload(); me.reload() }}><RefreshCw className="size-3.5" /> Refresh</Btn>
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {me.data && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label="Candidates I sourced" value={me.data.sourced} />
          <Stat label="Sourcing credits" value={me.data.sourcing_credits} hint="placements" />
          <Stat label="Closing credits" value={me.data.closing_credits} hint="placements" />
          <Stat label="Active links" value={me.data.active_links} />
        </div>
      )}
      {canCreate && (
        <Card title="New link">
          <form onSubmit={create} className="flex flex-wrap items-end gap-2">
            <F label="Label" hint="where you will share it, e.g. LinkedIn post, Dubai meet-up" className="min-w-64 flex-1"><In required minLength={2} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></F>
            <Btn type="submit"><Link2 className="size-3.5" /> Create</Btn>
          </form>
        </Card>
      )}
      <Card title={all ? 'All referral links' : 'My referral links'} action={canSeeAll && <Toggle checked={all} onChange={setAll} label="Show everyone's" />}>
        {links.error && <Alert>{links.error}</Alert>}
        <Table head={[...(all ? ['Recruiter'] : []), 'Label', 'Link', 'Uses', 'Created', 'Active']} empty="No links yet.">
          {links.data?.items.map((l) => (
            <tr key={l.id} className="border-t border-line">
              {all && <Td>{l.recruiter_name ?? l.recruiter_email ?? '—'}</Td>}
              <Td className="font-semibold">{l.label}</Td>
              <Td><span className="flex items-center gap-2"><code className="max-w-72 truncate text-xs">{urlFor(l.token)}</code><Btn size="sm" variant="ghost" onClick={() => copy(l.token)} aria-label={`Copy link ${l.label}`}><Copy className="size-3.5" /></Btn></span></Td>
              <Td>{l.uses}</Td>
              <Td className="text-xs text-stone">{fmtDate(l.created_at)}</Td>
              <Td><Toggle checked={l.is_active} onChange={async (v) => { try { await admin.setReferralActive(l.id, v); links.reload() } catch (x) { setMsg({ kind: 'error', text: x instanceof ApiError ? x.message : String(x) }) } }} label={l.is_active ? 'On' : 'Off'} /></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  )
}
