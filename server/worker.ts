import type { AppContext } from './context.js'
import { deliverEmail } from './services/email.js'
import { Worker, type JobHandler, type JobType } from './services/queue.js'
import { getExtraction, heuristicStructure } from './services/extraction.js'
import { embedResumesBackfill } from './services/semantic.js'
import { runSourcing, tickSchedules } from './services/sourcing/engine.js'
import { enqueue } from './services/queue.js'
import { extractJobDocument } from './services/jobDocuments.js'
import { reconcileDrive, uploadResumeToDrive } from './services/talent/driveConnection.js'
import { importItem, runImportBatch } from './services/talent/imports.js'
import { deleteCandidatePermanently, runTalentMaintenance } from './services/talent/lifecycle.js'
import { processSubmission } from './services/talent/processing.js'
import { runCommercialReminders } from './services/clients/reminders.js'
import { evaluateApplication, processApplication, sendReminder, syncCalendar } from './services/workflow.js'

/** Registers every background job handler. Handlers are idempotent (see services/queue.ts). */
export function createWorker(ctx: AppContext, log: (m: string) => void) {
  const handlers: Partial<Record<JobType, JobHandler>> = {
    process_application: (p) => processApplication(ctx.db, ctx.config, ctx.storage, String(p.applicationId)),
    evaluate_application: async (p) => {
      const applicationId = String(p.applicationId)
      const resume = await ctx.db.query<{ id: string }>('SELECT id FROM resumes WHERE application_id = $1 ORDER BY uploaded_at DESC LIMIT 1', [applicationId])
      const ex = resume.rows[0] ? await getExtraction(ctx.db, resume.rows[0].id) : undefined
      if (!ex || ex.status !== 'completed') return processApplication(ctx.db, ctx.config, ctx.storage, applicationId, { force: true, requestedBy: (p.requestedBy as string) ?? null })
      await ctx.db.query(`UPDATE applications SET ai_status = 'processing' WHERE id = $1`, [applicationId])
      return evaluateApplication(ctx.db, ctx.config, applicationId, { text: ex.raw_text, structured: ex.structured ?? heuristicStructure(''), resumeId: resume.rows[0].id, requestedBy: (p.requestedBy as string) ?? null })
    },
    send_email: (p) => deliverEmail(ctx.db, ctx.config, String(p.deliveryId)),
    calendar_sync: (p) => syncCalendar(ctx.db, ctx.config, String(p.interviewId), p.kind as 'scheduled' | 'rescheduled' | 'cancelled'),
    interview_reminder: (p) => sendReminder(ctx.db, ctx.config, String(p.interviewId), Number(p.hours)),
    extract_job_description: (p) => extractJobDocument(ctx.db, ctx.config, ctx.storage, String(p.documentId)),
    embed_resumes: () => embedResumesBackfill(ctx.db, ctx.config),
    sourcing_run: (p) => runSourcing(ctx.db, ctx.config, String(p.runId)),
    sourcing_scheduler: () => tickSchedules(ctx.db),
    // Talent Data Bank storage: staged CV → Google Drive (retry-safe), periodic/explicit reconciliation
    upload_resume: (p) => uploadResumeToDrive(ctx.db, ctx.config, ctx.storage, String(p.resumeId)),
    storage_reconcile: (p) => reconcileDrive(ctx.db, ctx.config, (p.triggeredBy as string | undefined) ?? null),
    // Talent Data Bank pipeline: scan → text/OCR → AI extraction → normalise → profile → index (stage statuses on the submission)
    process_submission: (p) => processSubmission(ctx.db, ctx.config, ctx.storage, String(p.submissionId), { force: Boolean(p.force), requestedBy: (p.requestedBy as string | undefined) ?? null }),
    // Talent Data Bank imports: a batch fans out into one retried job per file
    import_batch: (p) => runImportBatch(ctx.db, String(p.batchId)),
    import_resume: (p) => importItem(ctx.db, ctx.config, ctx.storage, String(p.itemId)),
    // Talent Data Bank lifecycle: audited permanent deletion; daily retention housekeeping (archives only)
    delete_candidate: (p) => deleteCandidatePermanently(ctx.db, ctx.config, ctx.storage, { candidateId: String(p.candidateId), requestedBy: (p.requestedBy as string | undefined) ?? null, reason: String(p.reason ?? ''), reference: (p.reference as string | undefined) ?? null }),
    talent_maintenance: () => runTalentMaintenance(ctx.db, ctx.config),
    // Workforce 360: expiring contracts / POs / projects → notifications (one per milestone)
    commercial_reminders: () => runCommercialReminders(ctx.db),
  }
  // a model call may legitimately take AI_TIMEOUT_MS; only reclaim a 'running' job well after that
  const worker = new Worker(ctx.db, handlers, 2000, log, Math.ceil(ctx.config.AI_TIMEOUT_MS / 60_000) + 5)
  // scheduled sourcing: one idempotent tick per quarter hour (the key dedupes across restarts and instances)
  const tick = () => enqueue(ctx.db, 'sourcing_scheduler', {}, { idempotencyKey: `sourcing_scheduler:${new Date().toISOString().slice(0, 13)}:${Math.floor(new Date().getUTCMinutes() / 15)}`, maxAttempts: 1 }).catch((e) => log(`scheduler enqueue failed: ${(e as Error).message}`))
  // talent retention housekeeping: once per UTC day (idempotent key), first run shortly after boot
  const reminders = () => enqueue(ctx.db, 'commercial_reminders', {}, { idempotencyKey: `commercial_reminders:${new Date().toISOString().slice(0, 10)}`, maxAttempts: 2 }).catch((e) => log(`reminders enqueue failed: ${(e as Error).message}`))
  const maintenance = () => enqueue(ctx.db, 'talent_maintenance', {}, { idempotencyKey: `talent_maintenance:${new Date().toISOString().slice(0, 10)}`, maxAttempts: 2 }).catch((e) => log(`maintenance enqueue failed: ${(e as Error).message}`))
  const origStart = worker.start.bind(worker)
  worker.start = () => { origStart(); void tick(); setInterval(tick, 15 * 60_000).unref(); setTimeout(() => void maintenance(), 60_000).unref(); setInterval(maintenance, 6 * 60 * 60_000).unref(); setTimeout(() => void reminders(), 90_000).unref(); setInterval(reminders, 6 * 60 * 60_000).unref() }
  return worker
}
