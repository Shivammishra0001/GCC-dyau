/**
 * Removes records created by the automated test suites (and, with --all, every operational record)
 * so the dashboard shows only real activity. Keeps admin accounts that are not test accounts,
 * site settings, automation settings and email templates.
 *
 *   pnpm db:purge-test            # test rows only: jobs titled "E2E …"/"UI …", @example.com candidates/members, and their logs
 *   pnpm db:purge-test --all      # everything operational (jobs, candidates, applications, interviews, enquiries, events, logs, queue)
 */
import { readdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { createPool } from '../db/pool.js'
import { loadConfig, type Config } from '../config.js'

export async function purgeTestData(db: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> }, opts: { all?: boolean } = {}) {
  const counts: Record<string, number> = {}
  const run = async (label: string, sql: string, params: unknown[] = []) => { counts[label] = (await db.query(sql, params)).rowCount ?? 0 }
  if (opts.all) {
    await run('applications', `DELETE FROM applications`)
    await run('candidates', `DELETE FROM candidates`)
    await run('job_documents', `DELETE FROM job_documents`)
    await run('jobs', `DELETE FROM jobs`)
    await run('interviews', `DELETE FROM interviews`)
    await run('contact_enquiries', `DELETE FROM contact_enquiries`)
    await run('projects', `DELETE FROM projects`)
    await run('purchase_orders', `DELETE FROM purchase_orders`)
    await run('contracts', `DELETE FROM contracts`)
    await run('clients', `DELETE FROM clients`)
    await run('commercial_reminders', `DELETE FROM commercial_reminders`)
    await run('employer_enquiries', `DELETE FROM employer_enquiries`)
    await run('newsletter_subscribers', `DELETE FROM newsletter_subscribers`)
    await run('resumes', `DELETE FROM resumes`)
    await run('website_events', `DELETE FROM website_events`)
    await run('notifications', `DELETE FROM notifications`)
    await run('activity_logs', `DELETE FROM activity_logs`)
    await run('background_jobs', `DELETE FROM background_jobs`)
    await run('notification_deliveries', `DELETE FROM notification_deliveries`)
    await run('sourcing_runs', `DELETE FROM sourcing_runs`)
    await run('sourced_profiles', `DELETE FROM sourced_profiles`)
    await run('sourcing_schedules', `DELETE FROM sourcing_schedules`)
    await run('embeddings', `DELETE FROM embeddings`)
    await run('login_attempts', `DELETE FROM login_attempts`)
    await run('oauth_states', `DELETE FROM oauth_states`)
    await run('test_members', `DELETE FROM admin_users WHERE role <> 'super_admin' AND email::text LIKE '%@example.com'`)
    return counts
  }
  // Test rows are recognisable by the fixtures the suites use. Deleting an application cascades to history,
  // notes, resumes, extractions, evaluations, decisions and interviews.
  const testJobs = `SELECT id FROM jobs WHERE title ~ '^(E2E|UI Test|UI Node|UI )' OR source_document_id IN (SELECT id FROM job_documents WHERE original_filename ~ '^(E2E|UI)[ -]')`
  const testCandidates = `SELECT id FROM candidates WHERE email::text LIKE '%@example.com'`
  await run('applications', `DELETE FROM applications WHERE job_id IN (${testJobs}) OR candidate_id IN (${testCandidates})`)
  await run('candidates', `DELETE FROM candidates WHERE id IN (${testCandidates})`)
  await run('sourcing_runs', `DELETE FROM sourcing_runs WHERE job_id IN (${testJobs})`)
  await run('sourcing_schedules', `DELETE FROM sourcing_schedules WHERE job_id IN (${testJobs})`)
  await run('jobs', `DELETE FROM jobs WHERE id IN (${testJobs})`) // before the documents: the job match depends on source_document_id
  await run('job_documents', `DELETE FROM job_documents WHERE original_filename ~ '^(E2E|UI)[ -]'`)
  await run('test_members', `DELETE FROM admin_users WHERE role <> 'super_admin' AND email::text LIKE '%@example.com'`)
  // Phase 3 commercial rows: projects → purchase orders → contracts → clients (RESTRICT FKs), then their reminder markers
  const testClients = `SELECT id FROM clients WHERE name LIKE 'E2E %'`
  await run('test_projects', `DELETE FROM projects WHERE client_id IN (${testClients}) OR name LIKE 'E2E %'`)
  await run('test_purchase_orders', `DELETE FROM purchase_orders WHERE client_id IN (${testClients}) OR po_number LIKE 'E2E-%'`)
  await run('test_contracts', `DELETE FROM contracts WHERE client_id IN (${testClients}) OR title LIKE 'E2E %'`)
  await run('test_clients', `DELETE FROM clients WHERE id IN (${testClients})`)
  await run('test_employer_enquiries', `DELETE FROM employer_enquiries WHERE company LIKE 'E2E %'`)
  await run('commercial_reminders', `DELETE FROM commercial_reminders WHERE (entity_type = 'contract' AND entity_id NOT IN (SELECT id FROM contracts)) OR (entity_type = 'purchase_order' AND entity_id NOT IN (SELECT id FROM purchase_orders)) OR (entity_type = 'project' AND entity_id NOT IN (SELECT id FROM projects))`)
  await run('test_entities', `DELETE FROM legal_entities WHERE code LIKE 'E2E%'`)
  await run('test_referrals', `DELETE FROM referral_links WHERE label LIKE 'E2E%'`)
  await run('orphan_resumes', `DELETE FROM resumes WHERE application_id IS NULL AND candidate_id NOT IN (SELECT id FROM candidates)`)
  await run('background_jobs', `DELETE FROM background_jobs WHERE status IN ('succeeded','cancelled','dead') OR (payload->>'applicationId') IS NOT NULL AND (payload->>'applicationId')::uuid NOT IN (SELECT id FROM applications) OR (payload->>'documentId') IS NOT NULL AND (payload->>'documentId')::uuid NOT IN (SELECT id FROM job_documents)`)
  await run('notification_deliveries', `DELETE FROM notification_deliveries WHERE recipient LIKE '%@example.com' OR related_id IS NOT NULL AND related_id NOT IN (SELECT id FROM applications UNION SELECT id FROM interviews)`)
  await run('notifications', `DELETE FROM notifications WHERE link ~ '/admin/applications/' AND split_part(link, '/admin/applications/', 2)::uuid NOT IN (SELECT id FROM applications)`)
  await run('activity_logs', `DELETE FROM activity_logs WHERE (entity_type = 'application' AND entity_id NOT IN (SELECT id FROM applications)) OR (entity_type = 'job' AND entity_id NOT IN (SELECT id FROM jobs)) OR (entity_type = 'interview' AND entity_id NOT IN (SELECT id FROM interviews)) OR (entity_type = 'candidate' AND entity_id NOT IN (SELECT id FROM candidates)) OR (entity_type = 'resume' AND entity_id NOT IN (SELECT id FROM resumes)) OR (entity_type = 'admin_user' AND entity_id NOT IN (SELECT id FROM admin_users)) OR (actor_type = 'admin' AND actor_id NOT IN (SELECT id FROM admin_users))`)
  await run('website_events', `DELETE FROM website_events WHERE device = 'bot' OR (job_id IS NOT NULL AND job_id NOT IN (SELECT id FROM jobs))`)
  await run('sourced_profiles', `DELETE FROM sourced_profiles WHERE (candidate_id IS NOT NULL AND candidate_id NOT IN (SELECT id FROM candidates)) OR (source_id = 'licensed_feed' AND external_id LIKE 'e2e-%') OR NOT EXISTS (SELECT 1 FROM sourcing_matches m WHERE m.profile_id = sourced_profiles.id)`)
  await run('embeddings', `DELETE FROM embeddings WHERE (entity_type = 'resume' AND entity_id NOT IN (SELECT id FROM resumes)) OR (entity_type = 'job' AND entity_id NOT IN (SELECT id FROM jobs))`)
  await run('login_attempts', `DELETE FROM login_attempts`)
  return counts
}

/** Local storage only: delete resume files whose database row no longer exists. */
export async function removeOrphanResumeFiles(db: { query: (sql: string) => Promise<{ rows: { storage_key: string }[] }> }, config: Config) {
  if (config.RESUME_STORAGE_PROVIDER !== 'local') return 0
  const keep = new Set((await db.query('SELECT storage_key FROM resumes UNION ALL SELECT storage_key FROM job_documents')).rows.map((r) => r.storage_key))
  const dir = path.resolve(config.RESUME_STORAGE_DIR)
  let removed = 0
  for (const f of await readdir(dir).catch(() => [] as string[])) {
    if (f.startsWith('.') || keep.has(f)) continue
    await unlink(path.join(dir, f)).catch(() => {})
    removed++
  }
  return removed
}

const isMain = process.argv[1] && /purge-test-data\.(ts|js)$/.test(process.argv[1])
if (isMain) {
  const config = loadConfig()
  const db = createPool(config)
  purgeTestData(db, { all: process.argv.includes('--all') }).then(async (counts) => {
    for (const [k, v] of Object.entries(counts)) console.log(`${k.padEnd(24)} ${v} removed`)
    console.log(`${'resume_files'.padEnd(24)} ${await removeOrphanResumeFiles(db, config)} removed`)
    await db.end()
  }).catch(async (e) => { console.error(e); await db.end(); process.exit(1) })
}
