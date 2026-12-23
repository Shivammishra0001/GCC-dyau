# Resume Storage

CVs are the most sensitive data the site handles. Rules enforced in code (`server/services/resumes.ts`, `server/storage/index.ts`, `server/routes/public.ts`):

1. **Accepted:** `.pdf`, `.doc`, `.docx`; extension **and** magic-number must agree (PDF header, OLE header for .doc, ZIP header for .docx). A renamed executable is rejected with HTTP 400.
2. **Size:** `RESUME_MAX_MB` (default 5, hard cap 10 in the DB check constraint). Multer rejects larger uploads with 413.
3. **Naming:** files are stored under a random 128-bit key; the original filename is kept only as metadata.
4. **Location:** never under `public/` or any web-served directory. There is **no public URL** for a resume, ever.
5. **Access:** `/api/admin/resumes/:id/preview` (inline) and `/download` (attachment) require an admin session, send `Cache-Control: private, no-store`, `nosniff` and a sandboxing CSP, and write a `resume.previewed` / `resume.downloaded` activity-log entry.
6. **Metadata in PostgreSQL** (`resumes`): id, candidate id, application id, original filename, provider, storage key, MIME type, size, SHA-256 checksum, scan status, upload time.
7. **Malware scanning:** not wired (no scanner available in the environment). `scan_status` is reserved; integrate ClamAV or a cloud scanner in `storeResume()` and set it to `clean`/`infected`.

## Providers (`RESUME_STORAGE_PROVIDER`)
| Provider | Where bytes live | Use when | Trade-offs |
|---|---|---|---|
| `local` (default) | `RESUME_STORAGE_DIR` (`storage/resumes`, mode 0600, gitignored) | development; single VM with a persistent disk | **Not durable on PaaS** (DigitalOcean App Platform has an ephemeral filesystem — files vanish on redeploy) |
| `db` | `resume_blobs.data` (BYTEA) | PaaS without object storage; modest volumes | included in DB backups; each read loads the file into memory; DB grows by file size; keep `RESUME_MAX_MB` small (≤5) |
| `s3` | private S3-compatible bucket (DigitalOcean Spaces, AWS S3, MinIO) | production at any scale | needs bucket + keys; objects are written with `ACL: private` and AES-256 server-side encryption; the API streams bytes, no presigned public links |

### S3 / Spaces configuration
```
RESUME_STORAGE_PROVIDER=s3
RESUME_STORAGE_BUCKET=dyau-resumes
RESUME_STORAGE_REGION=blr1                     # Spaces region, or AWS region
RESUME_STORAGE_ENDPOINT=https://blr1.digitaloceanspaces.com   # omit for AWS S3
RESUME_STORAGE_ACCESS_KEY=…
RESUME_STORAGE_SECRET_KEY=…
```
Create the bucket **private** (no public listing, no CDN), restrict the key to that bucket, and enable versioning or lifecycle rules for retention.

## Retention
Decide a retention period with legal advice (candidate data law in India's DPDP Act and, for international candidates, GDPR). Deleting a candidate row cascades to `resumes` metadata; add a scheduled job that also removes the underlying object/blob (`storage.remove(key)`) — not yet automated.


## `google_drive` (Talent Data Bank, 23 Dec 2026)
Organisation-level Google Drive connection managed under Admin → Integrations. CVs are staged in PostgreSQL (`resume_blobs`) and uploaded by the `upload_resume` job (idempotent via `appProperties {resumeId, sha256}`); keys are `gdrive:<fileId>`. A storage router keeps older `local`/`db`/`s3` keys readable after switching provider. Minimum scope `drive.file`; optional extended `drive` scope for importing from arbitrary folders. Details, folder layout, reconcile and deletion semantics: `docs/TALENT_DATA_BANK.md` §5.
