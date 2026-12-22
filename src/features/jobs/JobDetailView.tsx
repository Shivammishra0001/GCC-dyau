import { ArrowLeft, Briefcase, Building2, Clock, FileText, Globe, MapPin, Users, Wallet, Zap } from 'lucide-react'
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Reveal } from '../../components/motion/Reveal'
import { Button } from '../../components/ui/Button'
import { cn } from '../../lib/cn'
import type { PublicJob } from '../../services/jobs'
import { ApplicationForm } from './ApplicationForm'
import { formatDate, formatExperience, formatSalary, initials, salaryPeriodLabel, typeLabel, workModeLabel } from './format'

/**
 * Public job page body. One component serves the live page (/find-a-job/:id) and the admin "Preview page" for drafts
 * (`preview`), so what the admin approves is exactly what candidates see. Only fields the record has are rendered;
 * nothing is calculated or invented. The single call to action is Apply Now, which uses the existing ApplicationForm.
 */
export function JobDetailView({ job, preview = false, embedded = false }: { job: PublicJob; preview?: boolean; embedded?: boolean }) {
  const salary = formatSalary(job)
  const experience = formatExperience(job)
  const closes = formatDate(job.closes_at)
  const highlights = useMemo(() => {
    const h = [...job.highlights]
    if (job.urgent && !h.some((x) => /urgent/i.test(x))) h.unshift('Urgently hiring')
    return Array.from(new Set(h))
  }, [job.highlights, job.urgent])
  const hasCompany = Boolean(job.company_name || job.company_description || job.company_website || job.company_location)
  const metaChips = [typeLabel[job.employment_type] ?? job.employment_type, job.work_mode ? workModeLabel[job.work_mode] : null, experience].filter(Boolean) as string[]

  return (
    <section className={cn('bg-offwhite', embedded ? 'pt-2 pb-10' : 'pt-[calc(var(--header-h)+1.5rem)] pb-28 lg:pb-20')}>
      <div className={embedded ? '' : 'container-x'}>
        {!embedded && (
          <Link to="/find-a-job" className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-stone hover:text-ink">
            <ArrowLeft className="size-4" aria-hidden="true" /> All roles
          </Link>
        )}
        <div className={cn('grid gap-8 lg:grid-cols-12 lg:gap-12', !embedded && 'mt-4')}>
          <div className="min-w-0 lg:col-span-7 xl:col-span-8">
            {/* Section A — header (the only animated block: a reveal wrapping the whole page never meets its in-view threshold on a phone) */}
            <Reveal as="header" className="rounded-3xl border border-line bg-white p-6 md:p-8">
              <div className="flex items-start gap-4">
                {job.company_name && (
                  <span aria-hidden="true" className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-ink font-display text-xl text-white md:size-16">{initials(job.company_name)}</span>
                )}
                <div className="min-w-0">
                  <p className="eyebrow text-orange">{job.category ?? 'Live role'}</p>
                  <h1 className="display-md mt-2 text-ink">{job.title}</h1>
                  {job.company_name && <p className="mt-2 text-base font-semibold text-ink">{job.company_name}</p>}
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-stone"><MapPin className="size-4 text-orange" aria-hidden="true" />{job.location}{job.country && job.country !== 'To be confirmed' && !job.location.includes(job.country) ? `, ${job.country}` : ''}</p>
                </div>
              </div>
              {salary && (
                <p className="mt-5 flex items-center gap-2 font-display text-2xl text-ink md:text-[1.75rem]"><Wallet className="size-5 text-orange" aria-hidden="true" />{salary}</p>
              )}
              {metaChips.length > 0 && (
                <ul className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-stone" aria-label="Role summary">
                  {metaChips.map((c, i) => (
                    <li key={c} className="flex items-center gap-3">{i > 0 && <span aria-hidden="true" className="text-line">|</span>}<span>{c}</span></li>
                  ))}
                </ul>
              )}
              <p className="mt-4 flex items-center gap-1.5 text-xs text-stone"><Clock className="size-3.5" aria-hidden="true" />Posted {job.posted}{closes ? ` · Applications close ${closes}` : ''}</p>
            </Reveal>

            {/* Section B — salary details */}
            {(salary || job.salary_notes) && (
              <section className="mt-5 rounded-3xl border border-line bg-white p-6 md:p-8" aria-labelledby="salary-h">
                <h2 id="salary-h" className="font-display text-xl text-ink">Salary details</h2>
                <dl className="mt-4 grid gap-4 sm:grid-cols-2">
                  {salary && <Item label={job.salary_min != null && job.salary_max != null && Number(job.salary_min) !== Number(job.salary_max) ? 'Salary range' : 'Fixed salary'} value={salary} />}
                  {salaryPeriodLabel(job.salary_period) && <Item label="Salary frequency" value={salaryPeriodLabel(job.salary_period)!} />}
                  {job.salary_notes && <Item label="Additional incentives" value={job.salary_notes} className="sm:col-span-2" />}
                </dl>
              </section>
            )}

            {/* Section D — highlights */}
            {highlights.length > 0 && (
              <ul className="mt-5 flex flex-wrap gap-2" aria-label="Job highlights">
                {highlights.map((h) => (
                  <li key={h} className="inline-flex items-center gap-1.5 rounded-full bg-orange/10 px-3 py-1.5 text-sm font-semibold text-orange-deep"><Zap className="size-3.5" aria-hidden="true" />{h}</li>
                ))}
              </ul>
            )}

            {/* Section C — tabs */}
            <Tabs
              className="mt-6"
              tabs={[
                { id: 'details', label: 'Job Details', content: <JobDetailsPanel job={job} /> },
                { id: 'company', label: 'About Company', content: <CompanyPanel job={job} hasCompany={hasCompany} /> },
              ]}
            />
          </div>

          {/* Section H — the only call to action */}
          <aside id="apply" className="scroll-mt-28 self-start rounded-3xl bg-white p-6 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.3)] lg:sticky lg:top-[calc(var(--header-h)+1.5rem)] lg:col-span-5 lg:p-8 xl:col-span-4">
            <h2 className="display-sm text-ink">Apply Now</h2>
            <p className="body-sm mt-2 text-stone">Attach your CV and a consultant will be in touch.</p>
            <div className="mt-6">
              {preview ? (
                <div className="rounded-2xl border border-dashed border-line bg-offwhite p-5 text-sm text-stone" role="note">
                  <p className="font-semibold text-ink">Applications open once this job is published.</p>
                  <p className="mt-1">The existing application form (CV upload, validation, duplicate check) appears here for candidates.</p>
                </div>
              ) : (
                <ApplicationForm jobId={job.id} jobTitle={job.title} />
              )}
            </div>
          </aside>
        </div>
      </div>

      {/* Mobile sticky Apply Now */}
      <div className={cn('inset-x-0 bottom-0 z-40 border-t border-line bg-white/95 px-4 py-3 backdrop-blur lg:hidden', embedded ? 'sticky mt-6' : 'fixed pb-[max(0.75rem,env(safe-area-inset-bottom))]')}>
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink">{job.title}</p>
            {salary && <p className="truncate text-xs text-stone">{salary}</p>}
          </div>
          {preview ? (
            <Button variant="primary" className="shrink-0 whitespace-nowrap" disabled aria-disabled="true">Apply Now</Button>
          ) : (
            <Button to="#apply" variant="primary" className="shrink-0 whitespace-nowrap">Apply Now</Button>
          )}
        </div>
      </div>
    </section>
  )
}

function Item({ label, value, className }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs font-semibold tracking-wide text-stone uppercase">{label}</dt>
      <dd className="mt-1 text-[0.9375rem] text-ink">{value}</dd>
    </div>
  )
}

/** Accessible tabs (roving focus, arrow keys). Both panels stay in the DOM so in-page links keep working. */
function Tabs({ tabs, className }: { tabs: { id: string; label: string; content: ReactNode }[]; className?: string }) {
  const base = useId()
  const [active, setActive] = useState(tabs[0].id)
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (next === null) return
    e.preventDefault()
    setActive(tabs[next].id)
    document.getElementById(`${base}-tab-${tabs[next].id}`)?.focus()
  }
  return (
    <div className={className}>
      <div role="tablist" aria-label="Job information" className="flex gap-1 border-b border-line">
        {tabs.map((t, i) => (
          <button key={t.id} id={`${base}-tab-${t.id}`} role="tab" type="button" aria-selected={active === t.id} aria-controls={`${base}-panel-${t.id}`} tabIndex={active === t.id ? 0 : -1} onClick={() => setActive(t.id)} onKeyDown={(e) => onKey(e, i)}
            className={cn('relative -mb-px min-h-11 px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange', active === t.id ? 'text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-orange' : 'text-stone hover:text-ink')}>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={`${base}-panel-${t.id}`} role="tabpanel" aria-labelledby={`${base}-tab-${t.id}`} hidden={active !== t.id} tabIndex={0} className="pt-6 focus-visible:outline-none">
          {t.content}
        </div>
      ))}
    </div>
  )
}

function JobDetailsPanel({ job }: { job: PublicJob }) {
  const roleRows: [string, ReactNode][] = [
    ['Work location', job.location],
    ['Department', job.department],
    ['Job category', job.category],
    ['Employment type', typeLabel[job.employment_type] ?? job.employment_type],
    ['Work mode', job.work_mode ? workModeLabel[job.work_mode] : null],
    ['Openings', job.vacancies && job.vacancies > 1 ? `${job.vacancies} positions` : null],
    ['Applications close', formatDate(job.closes_at)],
  ]
  const description = job.description ?? ''
  const showResponsibilities = Boolean(job.responsibilities && !description.includes(job.responsibilities.split('\n')[0].replace(/^-\s*/, '').slice(0, 40)))
  const experience = formatExperience(job)
  return (
    <div className="grid gap-5">
      {/* Section E — description */}
      <Block title="Job description" icon={FileText}>
        {job.summary && <p className="lede text-ink">{job.summary}</p>}
        <Expandable>
          <RichText text={description} />
        </Expandable>
      </Block>
      {showResponsibilities && (
        <Block title="Responsibilities" icon={Briefcase}>
          <RichText text={job.responsibilities!} />
        </Block>
      )}
      {/* Section F — role */}
      <Block title="Job role" icon={Briefcase}>
        <dl className="grid gap-4 sm:grid-cols-2">
          {roleRows.filter(([, v]) => v).map(([k, v]) => <Item key={k} label={k} value={v} />)}
        </dl>
      </Block>
      {/* Section G — requirements */}
      {(experience || job.education.length || job.required_skills.length || job.preferred_skills.length || job.technologies.length || job.languages.length || job.certifications.length) ? (
        <Block title="Job requirements" icon={Users}>
          <dl className="grid gap-5">
            {experience && <Item label="Experience" value={experience} />}
            {job.education.length > 0 && <Item label="Education" value={<ListOrText items={job.education} />} />}
            {job.required_skills.length > 0 && <Item label="Required skills" value={<Chips items={job.required_skills} tone="ink" />} />}
            {job.preferred_skills.length > 0 && <Item label="Preferred qualifications" value={<Chips items={job.preferred_skills} />} />}
            {job.technologies.length > 0 && <Item label="Technologies" value={<Chips items={job.technologies} />} />}
            {job.languages.length > 0 && <Item label="Languages" value={job.languages.join(', ')} />}
            {job.certifications.length > 0 && <Item label="Certifications" value={<ListOrText items={job.certifications} />} />}
          </dl>
        </Block>
      ) : null}
      {job.benefits.length > 0 && (
        <Block title="Benefits" icon={Wallet}>
          <ListOrText items={job.benefits} />
        </Block>
      )}
    </div>
  )
}

function CompanyPanel({ job, hasCompany }: { job: PublicJob; hasCompany: boolean }) {
  if (!hasCompany) {
    return (
      <Block title="About the company" icon={Building2}>
        <p className="text-[0.9375rem] leading-relaxed text-stone">The hiring company is shared with shortlisted candidates by their Dyau consultant.</p>
      </Block>
    )
  }
  const site = job.company_website ? (/^https?:\/\//i.test(job.company_website) ? job.company_website : `https://${job.company_website}`) : null
  return (
    <Block title={job.company_name ?? 'About the company'} icon={Building2}>
      <dl className="grid gap-4">
        {job.company_description && <Item label="About" value={<RichText text={job.company_description} />} />}
        {job.company_location && <Item label="Location" value={job.company_location} />}
        {site && <Item label="Website" value={<a href={site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-orange underline-offset-4 hover:underline"><Globe className="size-4" aria-hidden="true" />{job.company_website!.replace(/^https?:\/\//i, '')}</a>} />}
      </dl>
    </Block>
  )
}

function Block({ title, icon: Icon, children }: { title: string; icon: typeof FileText; children: ReactNode }) {
  return (
    <section className="rounded-3xl border border-line bg-white p-6 md:p-8">
      <h2 className="flex items-center gap-2 font-display text-xl text-ink"><Icon className="size-5 text-orange" aria-hidden="true" />{title}</h2>
      <div className="mt-4 grid gap-4">{children}</div>
    </section>
  )
}

function Chips({ items, tone = 'sand' }: { items: string[]; tone?: 'sand' | 'ink' }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map((s) => <li key={s} className={cn('rounded-full px-3 py-1 text-sm', tone === 'ink' ? 'bg-ink text-white' : 'bg-sand text-ink')}>{s}</li>)}
    </ul>
  )
}

/** Long lists collapse to the first eight with a working "Show all" control. */
function ListOrText({ items }: { items: string[] }) {
  const [all, setAll] = useState(false)
  const visible = all ? items : items.slice(0, 8)
  return (
    <div>
      <ul className="grid gap-1.5 text-[0.9375rem] text-ink">
        {visible.map((s) => <li key={s} className="flex gap-2"><span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-orange" />{s}</li>)}
      </ul>
      {items.length > 8 && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="mt-2 text-sm font-semibold text-orange underline-offset-4 hover:underline">{all ? 'Show less' : `Show all ${items.length}`}</button>
      )}
    </div>
  )
}

/** Collapsed description with a real Show More / Show Less control (only when the text is long enough to need one). */
function Expandable({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const text = typeof children === 'object' && children && 'props' in (children as { props?: { text?: string } }) ? ((children as { props: { text?: string } }).props.text ?? '') : ''
  const long = text.length > 700 || text.split('\n').length > 12
  return (
    <div>
      <div id={id} className={cn('relative transition-[max-height]', long && !open && 'max-h-64 overflow-hidden')}>
        {children}
        {long && !open && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-white to-transparent" />}
      </div>
      {long && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={id} className="mt-3 inline-flex min-h-10 items-center text-sm font-semibold text-orange underline-offset-4 hover:underline">{open ? 'Show less' : 'Show more'}</button>
      )}
    </div>
  )
}

/**
 * Renders plain text as paragraphs, headings and bullet lists. Input is text, never HTML, so nothing from a PDF or a
 * model can inject markup: React escapes every string here.
 */
export function RichText({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text])
  return (
    <div className="grid gap-3 text-[0.9375rem] leading-relaxed text-stone">
      {blocks.map((b, i) => {
        if (b.type === 'heading') return <h3 key={i} className="mt-2 text-base font-semibold text-ink">{b.text}</h3>
        if (b.type === 'list') return (
          <ul key={i} className="grid gap-1.5">
            {b.items.map((it, j) => <li key={j} className="flex gap-2"><span aria-hidden="true" className="mt-2.5 size-1.5 shrink-0 rounded-full bg-orange" />{it}</li>)}
          </ul>
        )
        return <p key={i}>{b.text}</p>
      })}
    </div>
  )
}

type Blk = { type: 'heading'; text: string } | { type: 'paragraph'; text: string } | { type: 'list'; items: string[] }
const BULLET = /^\s*(?:[-•*▪◦●■►]|\d{1,2}[.)])\s+/
function parseBlocks(text: string): Blk[] {
  const out: Blk[] = []
  let para: string[] = []
  const flush = () => { if (para.length) { out.push({ type: 'paragraph', text: para.join(' ') }); para = [] } }
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim()
    if (!line) { flush(); continue }
    if (BULLET.test(line)) {
      flush()
      const last = out[out.length - 1]
      const item = line.replace(BULLET, '').trim()
      if (last?.type === 'list') last.items.push(item)
      else out.push({ type: 'list', items: [item] })
      continue
    }
    const isHeading = /^#{1,3}\s+/.test(line) || (line.length <= 60 && !/[.!?,;]$/.test(line) && (/:$/.test(line) || /^(key\s+)?(responsibilities|requirements|qualifications|benefits|perks|about|summary|overview|skills|experience|education|what (we|you)|who you are|the role|nice to have|duties|job (summary|description))\b/i.test(line) || (/^[A-Z][A-Za-z&/ ]+$/.test(line) && line.split(' ').length <= 6)))
    if (isHeading) { flush(); out.push({ type: 'heading', text: line.replace(/^#{1,3}\s+/, '').replace(/:$/, '') }); continue }
    para.push(line)
  }
  flush()
  return out
}
