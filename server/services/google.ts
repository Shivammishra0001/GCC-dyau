import { google, type calendar_v3 } from 'googleapis'
import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { makeCipher } from '../lib/crypto.js'
import { randomToken } from '../lib/ids.js'

/**
 * Google Calendar + Meet via OAuth 2.0 (per interviewer). Tokens are encrypted at rest and never
 * leave the server. Nothing here is mocked: without GOOGLE_CLIENT_ID/SECRET the integration reports
 * "not configured" and interviews are created without a calendar event.
 */
export const SCOPES = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/userinfo.email']

export const googleConfigured = (c: Config) => Boolean(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET)
const cipher = (c: Config) => makeCipher(c.TOKEN_ENCRYPTION_KEY ?? c.SESSION_SECRET)

function oauthClient(c: Config) {
  const redirect = c.GOOGLE_REDIRECT_URI ?? `${c.PUBLIC_ORIGIN ?? 'http://localhost:5173'}/api/admin/integrations/google/callback`
  return new google.auth.OAuth2(c.GOOGLE_CLIENT_ID, c.GOOGLE_CLIENT_SECRET, redirect)
}

export async function authUrl(db: Queryable, c: Config, adminId: string) {
  const state = randomToken(24)
  await db.query('INSERT INTO oauth_states (state, admin_user_id) VALUES ($1,$2)', [state, adminId])
  await db.query(`DELETE FROM oauth_states WHERE created_at < now() - interval '1 hour'`)
  return oauthClient(c).generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state })
}

export async function handleCallback(db: Queryable, c: Config, code: string, state: string) {
  const s = await db.query<{ admin_user_id: string }>('DELETE FROM oauth_states WHERE state = $1 RETURNING admin_user_id', [state])
  if (!s.rows[0]) throw new Error('Invalid or expired OAuth state')
  const client = oauthClient(c)
  const { tokens } = await client.getToken(code)
  client.setCredentials(tokens)
  const info = await google.oauth2({ version: 'v2', auth: client }).userinfo.get()
  const k = cipher(c)
  await db.query(
    `INSERT INTO calendar_connections (admin_user_id, account_email, access_token_enc, refresh_token_enc, token_expiry, scopes, status)
     VALUES ($1,$2,$3,$4,$5,$6,'connected')
     ON CONFLICT (admin_user_id) DO UPDATE SET account_email = EXCLUDED.account_email, access_token_enc = EXCLUDED.access_token_enc,
       refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, calendar_connections.refresh_token_enc), token_expiry = EXCLUDED.token_expiry, scopes = EXCLUDED.scopes, status = 'connected', last_error = NULL`,
    [s.rows[0].admin_user_id, info.data.email ?? null, k.encrypt(tokens.access_token ?? ''), tokens.refresh_token ? k.encrypt(tokens.refresh_token) : null, tokens.expiry_date ? new Date(tokens.expiry_date) : null, tokens.scope?.split(' ') ?? SCOPES],
  )
  return { adminId: s.rows[0].admin_user_id, email: info.data.email }
}

export async function getConnection(db: Queryable, adminId: string) {
  const r = await db.query('SELECT id, admin_user_id, account_email, token_expiry, scopes, calendar_id, timezone, working_hours, status, last_error, updated_at FROM calendar_connections WHERE admin_user_id = $1', [adminId])
  return r.rows[0] as { id: string; account_email: string | null; timezone: string; working_hours: { days: number[]; start: string; end: string }; calendar_id: string; status: string; last_error: string | null } | undefined
}

export async function disconnect(db: Queryable, adminId: string) {
  await db.query('DELETE FROM calendar_connections WHERE admin_user_id = $1', [adminId])
}

export async function updateConnectionPrefs(db: Queryable, adminId: string, prefs: { timezone?: string; working_hours?: unknown }) {
  await db.query('UPDATE calendar_connections SET timezone = COALESCE($2, timezone), working_hours = COALESCE($3, working_hours) WHERE admin_user_id = $1', [adminId, prefs.timezone ?? null, prefs.working_hours ? JSON.stringify(prefs.working_hours) : null])
}

async function calendarFor(db: Queryable, c: Config, adminId: string) {
  const r = await db.query('SELECT * FROM calendar_connections WHERE admin_user_id = $1', [adminId])
  const conn = r.rows[0] as { access_token_enc: string; refresh_token_enc: string | null; token_expiry: Date | null; calendar_id: string; timezone: string; working_hours: { days: number[]; start: string; end: string } } | undefined
  if (!conn) throw new Error('Interviewer has not connected Google Calendar')
  const k = cipher(c)
  const client = oauthClient(c)
  client.setCredentials({ access_token: k.decrypt(conn.access_token_enc), refresh_token: conn.refresh_token_enc ? k.decrypt(conn.refresh_token_enc) : undefined, expiry_date: conn.token_expiry ? new Date(conn.token_expiry).getTime() : undefined })
  client.on('tokens', (t) => {
    if (t.access_token) void db.query('UPDATE calendar_connections SET access_token_enc = $2, token_expiry = $3 WHERE admin_user_id = $1', [adminId, k.encrypt(t.access_token), t.expiry_date ? new Date(t.expiry_date) : null])
  })
  return { cal: google.calendar({ version: 'v3', auth: client }), conn }
}

/** Free/busy for an interviewer over a window; returns busy intervals in ISO. */
export async function busyIntervals(db: Queryable, c: Config, adminId: string, from: Date, to: Date) {
  const { cal, conn } = await calendarFor(db, c, adminId)
  const r = await cal.freebusy.query({ requestBody: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: conn.calendar_id }] } })
  const busy = r.data.calendars?.[conn.calendar_id]?.busy ?? []
  return { busy: busy.map((b) => ({ start: b.start!, end: b.end! })), timezone: conn.timezone, workingHours: conn.working_hours }
}

/** Suggests open slots inside working hours that do not overlap busy time or existing scheduled interviews. */
export function suggestSlots(opts: { from: Date; days: number; durationMin: number; busy: { start: string; end: string }[]; workingHours: { days: number[]; start: string; end: string }; timezone: string; stepMin?: number; limit?: number }) {
  const out: { start: string; end: string }[] = []
  const step = opts.stepMin ?? 30
  const [sh, sm] = opts.workingHours.start.split(':').map(Number)
  const [eh, em] = opts.workingHours.end.split(':').map(Number)
  const busy = opts.busy.map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()] as const)
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: opts.timezone, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' })
  const dayIndex: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  const start = new Date(opts.from)
  start.setUTCMinutes(Math.ceil(start.getUTCMinutes() / step) * step, 0, 0)
  const end = new Date(start.getTime() + opts.days * 86_400_000)
  for (let t = start.getTime(); t < end.getTime() && out.length < (opts.limit ?? 12); t += step * 60_000) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]))
    const dow = dayIndex[parts.weekday]
    const mins = Number(parts.hour === '24' ? 0 : parts.hour) * 60 + Number(parts.minute)
    if (!opts.workingHours.days.includes(dow)) continue
    if (mins < sh * 60 + sm || mins + opts.durationMin > eh * 60 + em) continue
    const slotEnd = t + opts.durationMin * 60_000
    if (busy.some(([bs, be]) => t < be && slotEnd > bs)) continue
    out.push({ start: new Date(t).toISOString(), end: new Date(slotEnd).toISOString() })
  }
  return out
}

export async function isFree(db: Queryable, c: Config, adminId: string, start: Date, end: Date, ignoreEventId?: string | null) {
  const { cal, conn } = await calendarFor(db, c, adminId)
  const r = await cal.events.list({ calendarId: conn.calendar_id, timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: true })
  const clash = (r.data.items ?? []).filter((e) => e.id !== ignoreEventId && e.status !== 'cancelled' && e.transparency !== 'transparent')
  return clash.length === 0
}

type EventInput = { interviewId: string; summary: string; description: string; start: Date; end: Date; timezone: string; attendees: string[]; location?: string | null }

/** Creates (or updates, when eventId is given) the calendar event with a Google Meet conference. Idempotent via requestId = interview id + version. */
export async function upsertEvent(db: Queryable, c: Config, adminId: string, input: EventInput, existingEventId: string | null, version: number) {
  const { cal, conn } = await calendarFor(db, c, adminId)
  const body: calendar_v3.Schema$Event = {
    summary: input.summary,
    description: input.description,
    location: input.location ?? undefined,
    start: { dateTime: input.start.toISOString(), timeZone: input.timezone },
    end: { dateTime: input.end.toISOString(), timeZone: input.timezone },
    attendees: input.attendees.map((email) => ({ email })),
    reminders: { useDefault: true },
    extendedProperties: { private: { dyauInterviewId: input.interviewId } },
  }
  if (existingEventId) {
    const r = await cal.events.patch({ calendarId: conn.calendar_id, eventId: existingEventId, conferenceDataVersion: 1, sendUpdates: 'all', requestBody: body })
    return { eventId: r.data.id!, meetUrl: r.data.hangoutLink ?? r.data.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ?? null }
  }
  // guard against duplicates if a previous attempt created the event but the DB write failed
  const existing = await cal.events.list({ calendarId: conn.calendar_id, privateExtendedProperty: [`dyauInterviewId=${input.interviewId}`], showDeleted: false })
  const found = (existing.data.items ?? []).find((e) => e.status !== 'cancelled')
  if (found?.id) return { eventId: found.id, meetUrl: found.hangoutLink ?? null }
  const r = await cal.events.insert({
    calendarId: conn.calendar_id,
    conferenceDataVersion: 1,
    sendUpdates: 'all',
    requestBody: { ...body, conferenceData: { createRequest: { requestId: `dyau-${input.interviewId}-${version}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } } },
  })
  return { eventId: r.data.id!, meetUrl: r.data.hangoutLink ?? r.data.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ?? null }
}

export async function deleteEvent(db: Queryable, c: Config, adminId: string, eventId: string) {
  const { cal, conn } = await calendarFor(db, c, adminId)
  await cal.events.delete({ calendarId: conn.calendar_id, eventId, sendUpdates: 'all' }).catch((e: { code?: number }) => {
    if (e.code !== 404 && e.code !== 410) throw e
  })
}
