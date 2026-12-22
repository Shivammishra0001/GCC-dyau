import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError } from '../../lib/api'
import { admin, fmtDate, type Article, type CaseStudy, type Settings, type Testimonial } from '../api'
import { Alert, Badge, Btn, Card, F, In, Modal, Sel, Ta, Table, Td, useAsync } from '../components/ui'

export function ContentPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'settings'
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-1">
        {[['settings', 'Site settings'], ['testimonials', 'Testimonials'], ['case-studies', 'Case studies'], ['articles', 'Articles']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setParams({ tab: k })} className={`rounded-full px-3 py-1 text-xs font-semibold ${tab === k ? 'bg-ink text-white' : 'bg-white text-stone ring-1 ring-line hover:text-ink'}`}>{l}</button>
        ))}
      </div>
      {tab === 'settings' && <SettingsEditor />}
      {tab === 'testimonials' && <Collection<Testimonial> kind="testimonials" title="Testimonials" columns={[['author', 'Author'], ['quote', 'Quote']]} fields={[['quote', 'Quote', 'textarea'], ['author', 'Author', 'text'], ['role', 'Role', 'text'], ['company', 'Company', 'text'], ['sortOrder', 'Sort order', 'number']]} toForm={(t) => ({ quote: t.quote, author: t.author, role: t.role ?? '', company: t.company ?? '', sortOrder: t.sort_order, status: t.status })} />}
      {tab === 'case-studies' && <Collection<CaseStudy> kind="case-studies" title="Case studies" columns={[['title', 'Title'], ['sector', 'Sector']]} fields={[['title', 'Title', 'text'], ['sector', 'Sector', 'text'], ['summary', 'Summary', 'textarea'], ['body', 'Body', 'textarea']]} toForm={(c) => ({ title: c.title, sector: c.sector ?? '', summary: c.summary, body: c.body, status: c.status })} />}
      {tab === 'articles' && <Collection<Article> kind="articles" title="Articles" columns={[['title', 'Title'], ['author', 'Author']]} fields={[['title', 'Title', 'text'], ['author', 'Author', 'text'], ['summary', 'Summary', 'textarea'], ['body', 'Body', 'textarea']]} toForm={(a) => ({ title: a.title, author: a.author ?? '', summary: a.summary, body: a.body, status: a.status })} />}
    </div>
  )
}

function SettingsEditor() {
  const { data, error } = useAsync(() => admin.settings(), [])
  if (error) return <Alert>{error}</Alert>
  if (!data) return <p className="text-sm text-stone">Loading…</p>
  // the form owns the latest state after a save; no remount so the confirmation stays visible
  return <SettingsForm initial={data} onSaved={() => {}} />
}

function SettingsForm({ initial, onSaved }: { initial: Settings; onSaved: () => void }) {
  const [s, setS] = useState<Settings>(initial)
  const [addr, setAddr] = useState(initial.addressLines.join('\n'))
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null)
  const set = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setS({ ...s, [k]: e.target.value })
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await admin.saveSettings({ ...s, addressLines: addr.split('\n').map((l) => l.trim()).filter(Boolean), mapLat: s.mapLat ? Number(s.mapLat) : null, mapLon: s.mapLon ? Number(s.mapLon) : null })
      setMsg({ kind: 'success', text: 'Settings saved. The public site picks them up within a minute.' })
      onSaved()
    } catch (err) {
      const er = err as ApiError
      setMsg({ kind: 'error', text: er.details ? (er.details as { path: string; message: string }[]).map((d) => `${d.path}: ${d.message}`).join('; ') : er.message })
    }
  }
  return (
    <form onSubmit={save} className="grid gap-4 lg:grid-cols-2">
      <Card title="Contact details (shown in footer, Contact and Hire Talent pages)">
        <div className="grid gap-3">
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <F label="Contact email"><In type="email" value={s.contactEmail} onChange={set('contactEmail')} /></F>
          <F label="Telephone (display)"><In value={s.phoneDisplay} onChange={set('phoneDisplay')} placeholder="+91 …" /></F>
          <F label="Office address" hint="One line per row"><Ta rows={3} value={addr} onChange={(e) => setAddr(e.target.value)} /></F>
          <div className="grid grid-cols-3 gap-2"><F label="Map latitude"><In type="number" step="any" value={s.mapLat ?? ''} onChange={set('mapLat')} /></F><F label="Map longitude"><In type="number" step="any" value={s.mapLon ?? ''} onChange={set('mapLon')} /></F><F label="Map label"><In value={s.mapLabel} onChange={set('mapLabel')} /></F></div>
          <F label="LinkedIn URL"><In type="url" value={s.linkedin} onChange={set('linkedin')} /></F>
          <F label="Instagram URL"><In type="url" value={s.instagram} onChange={set('instagram')} /></F>
        </div>
      </Card>
      <div className="grid gap-4 self-start">
        <Card title="Homepage hero copy" >
          <div className="grid gap-3">
            <F label="Eyebrow" hint="Leave blank to use the default"><In value={s.heroEyebrow ?? ''} onChange={set('heroEyebrow')} /></F>
            <F label="Headline"><In value={s.heroHeadline ?? ''} onChange={set('heroHeadline')} /></F>
            <F label="Paragraph"><Ta rows={3} value={s.heroBody ?? ''} onChange={set('heroBody')} /></F>
            <F label="Site announcement" hint="Reserved for a future banner"><In value={s.announcement} onChange={set('announcement')} /></F>
            <F label="Production site URL" hint="Used for canonical and social-sharing tags"><In type="url" value={s.siteUrl} onChange={set('siteUrl')} placeholder="https://www.dyau.ai" /></F>
          </div>
        </Card>
        <Btn type="submit" className="justify-self-start">Save settings</Btn>
      </div>
    </form>
  )
}

type Field = [key: string, label: string, kind: 'text' | 'textarea' | 'number']
type Item = { id: string; status: 'draft' | 'published' | 'archived'; created_at: string; published_at?: string | null }

function Collection<T extends Item>({ kind, title, columns, fields, toForm }: { kind: 'testimonials' | 'case-studies' | 'articles'; title: string; columns: [keyof T & string, string][]; fields: Field[]; toForm: (t: T) => Record<string, string | number> }) {
  const { data, error, reload } = useAsync(() => admin.list<T>(kind), [kind])
  const [editing, setEditing] = useState<{ id?: string; form: Record<string, string | number> } | null>(null)
  const [confirm, setConfirm] = useState<T | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const blank = Object.fromEntries(fields.map(([k, , t]) => [k, t === 'number' ? 0 : ''])) as Record<string, string | number>
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    try {
      const body: Record<string, unknown> = { ...editing.form }
      for (const [k, , t] of fields) if (t === 'number') body[k] = Number(body[k])
      await admin.save(kind, body, editing.id)
      setEditing(null)
      reload()
    } catch (err) {
      const er = err as ApiError
      setMsg(er.details ? (er.details as { path: string; message: string }[]).map((d) => `${d.path}: ${d.message}`).join('; ') : er.message)
    }
  }
  return (
    <Card title={title} action={<Btn size="sm" onClick={() => setEditing({ form: { ...blank, status: 'draft' } })}>New</Btn>}>
      {error && <Alert>{error}</Alert>}
      {msg && <Alert>{msg}</Alert>}
      <Table head={[...columns.map(([, l]) => l), 'Status', 'Created', 'Actions']} empty="Nothing yet. Items appear on the public site only when published.">
        {(data ?? []).map((t) => (
          <tr key={t.id} className="hover:bg-offwhite">
            {columns.map(([k]) => <Td key={k} className="max-w-md truncate">{String(t[k] ?? '')}</Td>)}
            <Td><Badge value={t.status} /></Td>
            <Td className="text-stone">{fmtDate(t.created_at)}</Td>
            <Td><div className="flex gap-1"><Btn size="sm" variant="secondary" onClick={() => setEditing({ id: t.id, form: toForm(t) })}>Edit</Btn><Btn size="sm" variant="danger" onClick={() => setConfirm(t)}>Delete</Btn></div></Td>
          </tr>
        ))}
      </Table>
      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? `Edit ${title.toLowerCase().replace(/s$/, '')}` : `New ${title.toLowerCase().replace(/s$/, '')}`} wide>
        {editing && (
          <form onSubmit={save} className="grid gap-3">
            {fields.map(([k, l, t]) => (
              <F key={k} label={l}>{t === 'textarea' ? <Ta rows={k === 'body' ? 10 : 3} value={String(editing.form[k] ?? '')} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, [k]: e.target.value } })} /> : <In type={t === 'number' ? 'number' : 'text'} value={String(editing.form[k] ?? '')} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, [k]: e.target.value } })} />}</F>
            ))}
            <F label="Status"><Sel value={String(editing.form.status)} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, status: e.target.value } })}><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option></Sel></F>
            <div className="flex justify-end gap-2"><Btn type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Btn><Btn type="submit">Save</Btn></div>
          </form>
        )}
      </Modal>
      <Modal open={Boolean(confirm)} onClose={() => setConfirm(null)} title="Delete?">
        <p className="text-sm">This permanently deletes the item.</p>
        <div className="mt-4 flex justify-end gap-2"><Btn variant="secondary" onClick={() => setConfirm(null)}>Cancel</Btn><Btn variant="danger" onClick={() => { const t = confirm!; setConfirm(null); admin.remove(kind, t.id).then(reload) }}>Delete</Btn></div>
      </Modal>
    </Card>
  )
}
