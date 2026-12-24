import { adminApi, api, ApiError } from '../lib/api'

export type AdminUser = { id: string; email: string; name: string; role: Role; roles: Role[]; last_login_at: string | null }
export type JobStatus = 'draft' | 'published' | 'paused' | 'closed' | 'archived'
export type Role = 'super_admin' | 'admin' | 'recruiter' | 'interviewer' | 'viewer' | 'hr_manager' | 'operations_manager' | 'project_manager' | 'finance_manager' | 'finance_executive' | 'employee' | 'client'
export const roleLabels: Record<Role, string> = { super_admin: 'Super admin', admin: 'Admin', recruiter: 'Recruiter', interviewer: 'Interviewer', viewer: 'Viewer', hr_manager: 'HR manager', operations_manager: 'Operations manager', project_manager: 'Project manager', finance_manager: 'Finance manager', finance_executive: 'Finance executive', employee: 'Employee / contractor', client: 'Client' }
/** Portal roles hold no admin permission; their portals arrive in later phases. */
export const portalRoles: Role[] = ['employee', 'client']
export const hasRole = (u: { roles?: Role[]; role: Role } | null | undefined, ...any: Role[]) => Boolean(u && (u.roles ?? [u.role]).some((r) => any.includes(r)))
export type FeatureKey = 'hr_workspace' | 'attribution' | 'clients' | 'projects' | 'onboarding' | 'employee_portal' | 'attendance' | 'leave' | 'timesheets' | 'payroll' | 'invoicing' | 'incentives' | 'client_portal' | 'finance_workspace' | 'analytics_ai'
export type FeatureFlag = { key: FeatureKey; enabled: boolean; description: string; updated_at: string; updated_by_email: string | null }
export type LegalEntity = { id: string; code: string; name: string; country: string; state: string | null; city: string | null; address: string | null; tax_id: string | null; registration_no: string | null; currency: string; timezone: string; is_active: boolean; created_at: string; updated_at: string; scoped_users?: number }
export type LegalEntityInput = { code: string; name: string; country: string; state?: string | null; city?: string | null; address?: string | null; taxId?: string | null; registrationNo?: string | null; currency: string; timezone: string; isActive: boolean }
export type HrOverview = {
  counts: { open_requirements: number; draft_requirements: number; open_vacancies: number; new_applications: number; applications_7d: number; in_process: number; offers_open: number; hires_this_month: number; interviews_7d: number; talent_bank: number; submissions_needing_review: number; submissions_7d: number }
  mine: { my_open_applications: number; my_candidates: number; my_requirements: number; my_follow_ups_due: number }
  stages: { status: string; count: number }[]
  recentSubmissions: { reference: string; kind: string; status: string; created_at: string; candidate_id: string; full_name: string; candidate_reference: string }[]
  myInterviews: { id: string; scheduled_at: string; mode: string; round: string | null; full_name: string; job_title: string; application_id: string }[]
}
export type Weights = { mandatorySkills: number; experience: number; preferredSkills: number; projects: number; certifications: number }
export type WorkMode = 'on_site' | 'remote' | 'hybrid'
export type SalaryPeriod = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly'
export type ExtractionStatus = 'queued' | 'extracting_text' | 'analyzing' | 'structuring' | 'completed' | 'failed'
export type AdminJob = {
  id: string; slug: string; title: string; location: string; country: string; category: string | null; employment_type: string; salary_range: string | null; summary: string | null; description: string; status: JobStatus; published_at: string | null; closes_at: string | null; created_at: string; updated_at: string; application_count?: number
  department: string | null; responsibilities: string | null; required_skills: string[]; preferred_skills: string[]; min_experience_years: string | number | null; vacancies: number; assigned_recruiter_id: string | null; scoring_weights: Weights | null; ai_screening_enabled: boolean
  source_document_id: string | null; source_document_public: boolean; reviewed_by: string | null; reviewed_at: string | null; client_id?: string | null; project_id?: string | null
  company_name: string | null; company_description: string | null; company_website: string | null; company_location: string | null; work_mode: WorkMode | null
  salary_min: string | number | null; salary_max: string | number | null; salary_currency: string | null; salary_period: SalaryPeriod | null; salary_notes: string | null; max_experience_years: string | number | null
  education: string[]; certifications: string[]; languages: string[]; benefits: string[]; technologies: string[]; highlights: string[]; urgent: boolean
  // list-only extras (joined from the source document)
  extraction_status?: ExtractionStatus | null; extraction_provider?: string | null; extraction_model?: string | null; source_filename?: string | null; needs_review?: string[] | null
}
export type JobForm = {
  title: string; location: string; country: string; category?: string | null; employmentType: string; salaryRange?: string | null; summary?: string | null; description: string; closesAt?: string | null; department?: string | null; responsibilities?: string | null; requiredSkills: string[]; preferredSkills: string[]; minExperienceYears?: number | null; vacancies: number; assignedRecruiterId?: string | null; scoringWeights?: Weights | null; aiScreeningEnabled: boolean
  companyName?: string | null; companyDescription?: string | null; companyWebsite?: string | null; companyLocation?: string | null; workMode?: WorkMode | null
  salaryMin?: number | null; salaryMax?: number | null; salaryCurrency?: string | null; salaryPeriod?: SalaryPeriod | null; salaryNotes?: string | null; maxExperienceYears?: number | null
  education: string[]; certifications: string[]; languages: string[]; benefits: string[]; technologies: string[]; highlights: string[]; urgent: boolean; sourceDocumentPublic: boolean; clientId?: string | null; projectId?: string | null
}
/** Validated output of the JD extractor (server/services/jdExtraction.ts). Nulls mean "not stated in the document". */
export type JdExtraction = {
  company: { name: string | null; description: string | null; website: string | null; location: string | null; logo_reference: string | null }
  job: {
    title: string | null; department: string | null; category: string | null; employment_type: string | null; work_mode: WorkMode | null; location: string | null; country: string | null; vacancies: number | null; application_deadline: string | null; urgently_hiring: boolean | null
    salary: { minimum: number | null; maximum: number | null; currency: string | null; period: SalaryPeriod | null; fixed: boolean | null; incentives: string | null; earning_potential: string | null }
    experience: { minimum_years: number | null; maximum_years: number | null }
    summary: string | null; description: string | null; responsibilities: string[]; required_skills: string[]; preferred_skills: string[]; technologies: string[]; education: string[]; certifications: string[]; languages: string[]; benefits: string[]; highlights: string[]
  }
  uncertain_fields: string[]
  suggestions: { field: string; value: string; reason: string }[]
}
export type JobDocument = {
  id: string; job_id: string | null; original_filename: string; mime_type: string; size_bytes: number; sha256: string; text_extractor: string | null; text_length: number | null
  extraction_status: ExtractionStatus; extraction_provider: string | null; extraction_model: string | null; extraction_version: string | null; extraction_result: JdExtraction | null; needs_review: string[]; ai_error: string | null; error: string | null
  input_tokens: number | null; output_tokens: number | null; uploaded_by: string | null; completed_at: string | null; created_at: string; updated_at: string
  job?: { id: string; slug: string; title: string; status: JobStatus } | null
}
export type AdminJobDetail = AdminJob & { documents: JobDocument[] }
// ---- Scraping (candidate sourcing) ----
export type SourceStatus = 'connected' | 'not_connected' | 'authorization_required' | 'unavailable' | 'not_supported'
export type SourcingSource = { id: string; name: string; kind: 'internal' | 'external'; capabilities: { search: boolean; newProfilesSince: boolean; locationFilter: boolean; experienceFilter: boolean }; usageRestrictions: string; setupHelp: string; enabled: boolean; settings: Record<string, unknown>; lastSyncAt: string | null; status: SourceStatus; detail: string; requires: string[]; checkedAt: string; operational: boolean }
export type SearchCriteria = { titles: string[]; mandatory: string[]; preferred: string[]; synonyms: string[]; certifications: string[]; locations: { country: string | null; state: string | null; city: string | null }; experience: { min: number | null; max: number | null } }
export type RunStatus = 'queued' | 'searching' | 'normalizing' | 'matching' | 'ready_for_review' | 'completed' | 'partially_completed' | 'failed' | 'cancelled'
export type SourceProgress = { status: 'pending' | 'running' | 'done' | 'partial' | 'skipped' | 'failed'; found: number; error: string | null; detail?: string | null; started_at?: string; finished_at?: string }
export type SourcingRun = { id: string; job_id: string; job_title: string; job_slug?: string; status: RunStatus; sources: string[]; criteria?: SearchCriteria; max_results: number; progress?: Record<string, SourceProgress>; discovered: number; evaluated: number; new_matches: number; shortlisted: number; error: string | null; requested_by_email: string | null; schedule_id: string | null; started_at: string | null; finished_at: string | null; cancel_requested_at?: string | null; created_at: string }
export type MatchStatus = 'discovered' | 'reviewed' | 'shortlisted' | 'contact_approved' | 'contacted' | 'interested' | 'applied' | 'not_interested' | 'archived'
export const matchStatusLabels: Record<MatchStatus, string> = { discovered: 'Discovered', reviewed: 'Reviewed', shortlisted: 'Shortlisted', contact_approved: 'Contact approved', contacted: 'Contacted', interested: 'Interested', applied: 'Applied', not_interested: 'Not interested', archived: 'Archived' }
export type SourcingMatch = { id: string; run_id: string; job_id: string; job_title: string; status: MatchStatus; is_new: boolean; duplicate_of: string | null; needs_identity_review: boolean; identity_note: string | null; semantic: SemanticSignal | null; provider: string | null; model: string | null; evaluation_version: string | null; overall_score: string | null; evaluation_error: string | null; assigned_recruiter_id: string | null; assigned_recruiter_email: string | null; reviewed_by_email: string | null; reviewed_at: string | null; shortlisted_at: string | null; note: string | null; created_at: string; profile_id: string; source_id: string; external_id: string; candidate_id: string | null; resume_id: string | null; profile_url: string | null; name: string; headline: string | null; location: string | null; experience_years: string | number | null; skills: string[]; education: string[]; certifications: string[]; professional_summary: string | null; source_updated_at: string | null; retrieved_at: string; retention_until: string | null; usage_restrictions: string | null; has_applied: boolean }
export type SourcingMatchDetail = SourcingMatch & { evaluation: EvaluationResult | null; reviews: { id: string; action: string; from_status: string | null; to_status: string | null; note: string | null; created_at: string; reviewer_email: string | null }[]; previous_matches: { id: string; run_id: string; status: MatchStatus; overall_score: string | null; created_at: string }[] }
export type SourcingOverview = { runs: number; active: number; failed: number; partial: number; profiles: number; evaluated: number; shortlisted: number; newMatches: number; identityReview: number; lastSuccessAt: string | null; schedules: number; sources: { id: string; name: string; status: SourceStatus; operational: boolean }[] }
export type SourcingSchedule = { id: string; job_id: string; job_title: string; job_status: string; frequency: 'manual' | 'daily' | 'weekly' | 'on_new'; sources: string[]; criteria: SearchCriteria; max_results: number; enabled: boolean; last_run_at: string | null; next_run_at: string | null; created_by_email: string | null; runs: number; created_at: string }
export type ReviewAction = 'reviewed' | 'shortlisted' | 'contact_approved' | 'contacted' | 'interested' | 'not_interested' | 'archived' | 'note' | 'assign' | 'identity_confirmed'
export type AppStatus = 'new' | 'screening' | 'reviewing' | 'shortlisted' | 'interviewing' | 'interviewed' | 'offered' | 'hired' | 'rejected' | 'withdrawn' | 'on_hold'
export const appStatuses: AppStatus[] = ['new', 'screening', 'reviewing', 'shortlisted', 'interviewing', 'interviewed', 'offered', 'hired', 'rejected', 'withdrawn', 'on_hold']
export const stageLabels: Record<AppStatus, string> = { new: 'New Applications', screening: 'Resume Screening', reviewing: 'Admin Review', shortlisted: 'Shortlisted', interviewing: 'Interview Scheduled', interviewed: 'Interview Completed', offered: 'Offered', hired: 'Selected / Hired', rejected: 'Rejected', withdrawn: 'Withdrawn', on_hold: 'On Hold' }
export type AiStatus = 'pending' | 'queued' | 'processing' | 'completed' | 'failed' | 'skipped'
export type ApplicationRow = { id: string; status: AppStatus; cover_message: string | null; source: string; submitted_at: string; status_changed_at: string; job_id: string; job_title: string; job_location: string; job_slug: string; candidate_id: string; full_name: string; email: string; phone: string | null; candidate_location: string | null; headline: string | null; linkedin: string | null; resume_id: string | null; priority?: 'low' | 'normal' | 'high'; follow_up_at?: string | null; ai_status?: AiStatus; ai_score?: string | null; ai_evaluation_id?: string | null; assigned_recruiter_id?: string | null; recruiter_name?: string | null; screening_decision?: 'approved' | 'hold' | 'rejected' | null; screened_at?: string | null }
export type Decision = { id: string; decision: 'approved' | 'hold' | 'rejected'; reason: string | null; previous_status: AppStatus; new_status: AppStatus; reviewer_email: string | null; created_at: string }
export type ApplicationDetail = ApplicationRow & { history: { id: number; from_status: AppStatus | null; to_status: AppStatus; note: string | null; changed_by_email: string | null; created_at: string }[]; notes: { id: string; body: string; author_email: string | null; created_at: string }[]; interviews: Interview[]; resumes: { id: string; original_filename: string; mime_type: string; size_bytes: number; uploaded_at: string }[]; decisions: Decision[] }
export type EvidenceItem = { requirement: string; status: 'matched' | 'partial' | 'missing' | 'unverified'; evidence: string | null; note: string | null }
export type SemanticSignal = { model: string; cosine: number; score: number; version: string }
export type EvaluationResult = { overallScore: number; breakdown: Record<string, number>; matched: EvidenceItem[]; missing: EvidenceItem[]; experienceRelevance: { estimatedYears: number | null; required: number | null; summary: string }; confidence: 'low' | 'medium' | 'high'; humanVerification: string[]; interviewQuestions: string[]; summary: string; semantic?: SemanticSignal | null }
export type SimilarCandidate = { candidate_id: string; full_name: string; email: string; headline: string | null; resume_id: string; cosine: number; score: number; applied: boolean }
export type SemanticResult = { model: string; indexed: number; items: SimilarCandidate[] }
export type Evaluation = { id: string; provider: 'anthropic' | 'ollama' | 'openai_compatible' | 'deterministic'; model: string | null; evaluation_version: string; weights: Weights; overall_score: string; result: EvaluationResult; input_tokens: number | null; output_tokens: number | null; requested_by_email?: string | null; created_at: string }
export type Structured = { fullName: string | null; emails: string[]; phones: string[]; links: string[]; skills: string[]; tools: string[]; certifications: string[]; education: { summary: string }[]; experience: { summary: string }[]; projects: { summary: string }[]; achievements: string[]; totalExperienceYears: number | null }
export type Screening = { ai_status: AiStatus; ai_score: string | null; ai_evaluation_id: string | null; screening_decision: string | null; screened_at: string | null; evaluations: Evaluation[]; extraction: { status: string; extractor: string; structured: Structured | null; textLength: number } | null; aiConfigured: boolean; aiProvider: string }
export type PipelineCard = { id: string; status: AppStatus; priority: 'low' | 'normal' | 'high'; follow_up_at: string | null; ai_status: AiStatus; ai_score: string | null; submitted_at: string; status_changed_at: string; assigned_recruiter_id: string | null; recruiter_name: string | null; candidate_id: string; full_name: string; email: string; headline: string | null; job_id: string; job_title: string; job_location: string; skills: string[] | null; experience_years: string | null; resume_id: string | null; next_interview_at: string | null }
export type Interviewer = { id: string; name: string; email: string; role: Role; timezone: string; calendar_connected: boolean }
export type TeamMember = { id: string; email: string; name: string; role: Role; roles: Role[]; entity_scopes: string[]; is_active: boolean; timezone: string; last_login_at: string | null; created_at: string; open_assignments: number; upcoming_interviews: number; calendar_status: string | null }
export type AutomationSettings = { autoScreening: boolean; autoMoveToReview: boolean; notifyRecruiterOnReview: boolean; emailCandidateOnReceipt: boolean; emailCandidateOnDecision: boolean; reminderHours: number[]; weights: Weights }
export type QueueJob = { id: number; type: string; status: string; attempts: number; max_attempts: number; run_at: string; locked_at: string | null; last_error: string | null; idempotency_key: string | null; payload: Record<string, unknown>; result: unknown; created_at: string; updated_at: string }
export type Delivery = { id: string; channel: string; template_key: string; recipient: string; subject: string; status: string; provider: string | null; provider_message_id: string | null; error: string | null; related_type: string | null; related_id: string | null; sent_at: string | null; created_at: string }
export type Template = { key: string; subject: string; body_text: string; enabled: boolean; description: string | null; variables: string[]; updated_at: string }
export type IntegrationStatus = 'connected' | 'not_configured' | 'error' | 'authorization_required' | 'not_supported'
export type IntegrationField = { key: string; label: string; kind: 'text' | 'secret' | 'url' | 'number' | 'select' | 'email'; hint?: string; placeholder?: string; options?: { value: string; label: string }[]; restart?: boolean; source: 'dashboard' | 'environment' | 'default'; set: boolean; value: string | null }
export type CheckItem = { name: string; ok: boolean; detail: string }
export type CheckResult = { status: IntegrationStatus; detail: string; checks: CheckItem[] }
export type IntegrationView = { id: string; name: string; description: string; docs: string; fields: IntegrationField[]; status: IntegrationStatus; detail: string | null; checks: CheckItem[]; checkedAt: string | null; lastChangedAt: string | null; lastChangedBy: string | null }
export type IntegrationCatalog = { mode: 'db' | 'env'; dedicatedKey: boolean; integrations: IntegrationView[] }
// ---- Talent Data Bank ----
export const candidateStatuses = ['new', 'under_review', 'contacted', 'shortlisted', 'submitted_to_client', 'interview_scheduled', 'interview_completed', 'offer', 'hired', 'rejected', 'on_hold', 'archived'] as const
export type CandidateStatus = (typeof candidateStatuses)[number]
export const candidateStatusLabels: Record<CandidateStatus, string> = { new: 'New', under_review: 'Under review', contacted: 'Contacted', shortlisted: 'Shortlisted', submitted_to_client: 'Submitted to client', interview_scheduled: 'Interview scheduled', interview_completed: 'Interview completed', offer: 'Offer', hired: 'Hired', rejected: 'Rejected', on_hold: 'On hold', archived: 'Archived' }
export type TalentFilters = {
  q?: string; skills?: string[]; anySkills?: string[]; minExperience?: number; maxExperience?: number; location?: string; country?: string; designation?: string; company?: string; industry?: string; education?: string; certification?: string
  status?: CandidateStatus[]; processingStatus?: string; noticePeriod?: string[]; tags?: string[]; poolId?: string; assignedTo?: string; source?: string; hasResume?: boolean; needsReview?: boolean; updatedSince?: string; includeArchived?: boolean
  sort?: 'updated' | 'created' | 'experience' | 'name' | 'relevance'; page?: number; limit?: number
}
export type TalentCandidateRow = {
  id: string; reference: string | null; full_name: string; email: string; phone: string | null; current_designation: string | null; current_company: string | null; total_experience_years: string | null; location: string | null; city: string | null; country: string | null; preferred_location: string | null; notice_period: string | null
  candidate_status: CandidateStatus; processing_status: string; source: string | null; assigned_recruiter_id: string | null; recruiter_name: string | null; created_at: string; updated_at: string; last_processed_at: string | null
  resume_id: string | null; resume_storage_status: string | null; top_skills: string[] | null; skill_count: number; tags: string[] | null; application_count: number; has_duplicates: boolean
}
export type TalentSubmission = {
  id: string; reference: string; kind: string; source: string; status: string; scan_status: string; storage_status: string; extraction_status: string; ai_status: string; index_status: string; error: string | null; created_at: string; processed_at: string | null; answers: Record<string, unknown>
  candidate_id: string; candidate_reference: string | null; full_name: string; email: string; current_designation: string | null; total_experience_years: string | null; location: string | null; processing_status: string; job_title: string | null; resume_id: string | null; resume_storage_status: string | null
}
export type TalentOverview = {
  totals: Record<string, number>; byStatus: Record<string, number>; storage: Record<string, number>; submissions: Record<string, number>; duplicatesPending: number
  topSkills: { skill: string; count: number }[]; topLocations: { location: string; count: number }[]
  capabilities: { ai: { configured: boolean; label?: string; model?: string }; ocr: { configured: boolean; model: string | null }; scanner: { configured: boolean }; embeddings: { configured: boolean; model: string | null }; storage: { provider: string; drive: { status: string; account: string | null } | null }; worker: boolean }
}
export type TalentFilterOptions = { noticePeriods: string[]; countries: string[]; tags: { tag: string; count: number }[]; pools: { id: string; name: string }[]; recruiters: { id: string; name: string }[]; sources: string[]; statuses: readonly CandidateStatus[] }
export type TalentProfile = {
  candidate: Record<string, unknown> & { id: string; reference: string | null; full_name: string; email: string; phone: string | null; headline: string | null; location: string | null; city: string | null; country: string | null; current_designation: string | null; current_company: string | null; total_experience_years: string | null; preferred_location: string | null; notice_period: string | null; professional_summary: string | null; industries: string[]; languages: string[]; linkedin: string | null; source: string | null; candidate_status: CandidateStatus; processing_status: string; assigned_recruiter_id: string | null; recruiter_name: string | null; verified_fields: Record<string, { by: string; at: string }>; field_confidence: Record<string, { level: string; source: string }>; consent: Record<string, unknown>; retention_until: string | null; created_at: string; updated_at: string; last_processed_at: string | null; merged_into: string | null; merged_into_name: string | null }
  skills: { skill: string; original: string; kind: string; source: string; confidence: string | null }[]
  experience: { id: string; position: number; title: string | null; company: string | null; location: string | null; industry: string | null; start_date: string | null; end_date: string | null; is_current: boolean; summary: string | null; evidence: string | null; source: string }[]
  education: { id: string; institution: string | null; degree: string | null; field: string | null; year_start: number | null; year_end: number | null; source: string }[]
  certifications: { id: string; name: string; issuer: string | null; year: number | null; source: string }[]
  notes: { id: string; body: string; created_at: string; author: string | null }[]
  tags: string[]
  pools: { id: string; name: string }[]
  resumes: { id: string; version: number; is_current: boolean; original_filename: string; generated_filename: string | null; mime_type: string; size_bytes: number; sha256: string; storage_provider: string; storage_status: string; storage_error: string | null; external_file_id: string | null; external_parent_id: string | null; text_status: string; page_count: number | null; uploaded_at: string; stored_at: string | null; last_verified_at: string | null; application_id: string | null }[]
  submissions: (Omit<TalentSubmission, 'candidate_id' | 'candidate_reference' | 'full_name' | 'email' | 'current_designation' | 'total_experience_years' | 'location' | 'processing_status' | 'resume_storage_status'> & { consent: Record<string, unknown> })[]
  events: { id: number; submission_id: string | null; resume_id: string | null; stage: string; status: string; detail: string | null; model: string | null; version: string | null; duration_ms: number | null; created_at: string }[]
  statusHistory: { id: number; from_status: string | null; to_status: string; note: string | null; created_at: string; changed_by: string | null }[]
  fieldHistory: { id: number; field: string; old_value: unknown; new_value: unknown; reason: string | null; created_at: string; changed_by: string | null }[]
  duplicates: { id: string; reasons: string[]; status: string; created_at: string; other_id: string; other_name: string; other_email: string; other_reference: string | null }[]
  extraction: { resume_id: string; status: string; extractor: string; structured_by: string | null; model: string | null; extraction_version: string | null; ocr_used: boolean; confidence: Record<string, string> | null; evidence: Record<string, string | null> | null; updated_at: string; text_length: number } | null
  applications: { id: string; status: string; ai_status: string; ai_score: string | null; submitted_at: string; job_title: string; job_id: string }[]
  embedding: { model: string; created_at: string } | null
}
export type NlSearchResult = { filters: TalentFilters; source: 'ai' | 'heuristic'; model: string | null; notes: string[]; original: string; semantic: { candidate_id: string; score: number; cosine: number }[] }
export type MatchEvidence = { requirement: string; status: 'matched' | 'partial' | 'missing' | 'unverified'; evidence: string | null }
export type MatchDimension = { key: string; label: string; score: number; weight: number; evidence: MatchEvidence[]; available: boolean }
export type CandidateMatch = { candidate: { id: string; reference: string | null; full_name: string; email: string; current_designation: string | null; current_company: string | null; total_experience_years: string | null; location: string | null; country: string | null; candidate_status: CandidateStatus; notice_period: string | null; top_skills: string[] }; overall: number; dimensions: MatchDimension[]; applied: { id: string; status: string } | null; resume_id: string | null }
export type JobMatchResult = { job: { id: string; title: string; slug: string; status: string; location: string }; requirements: { mandatorySkills: string[]; preferredSkills: string[]; minExperienceYears: number | null; competencies: string[]; domain: string[] }; scanned: number; semantic: boolean; matches: CandidateMatch[] }
export type CandidateJobMatch = { job: { id: string; title: string; slug: string; status: string; location: string }; overall: number; dimensions: MatchDimension[]; applied: { id: string; status: string } | null }
export type DuplicateSide = { id: string; reference: string | null; full_name: string; email: string; phone: string | null; current_designation: string | null; location: string | null; created_at: string; merged_into: string | null; resumes: number; applications: number }
export type DuplicatePair = { id: string; reasons: string[]; status: 'pending' | 'merged' | 'dismissed'; created_at: string; resolved_at: string | null; resolved_by: string | null; a: DuplicateSide; b: DuplicateSide }
export type MergeRecord = { id: string; primary_id: string; merged_id: string; created_at: string; undone_at: string | null; merged_by: string | null; primary_name: string; primary_reference: string | null; merged_name: string | null; merged_reference: string | null }
export type ImportBatch = { id: string; kind: 'local_files' | 'drive_folder' | 'csv'; name: string; status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed'; total: number; processed: number; succeeded: number; duplicates: number; failed: number; options: { consentBasis?: string; source?: string; tags?: string[]; folderId?: string }; created_by: string | null; created_by_name: string | null; created_at: string; updated_at: string; finished_at: string | null }
export type ImportItem = { id: string; filename: string; external_file_id: string | null; metadata: Record<string, string>; size_bytes: number | null; status: 'queued' | 'processing' | 'succeeded' | 'duplicate' | 'failed' | 'cancelled'; error: string | null; candidate_id: string | null; resume_id: string | null; submission_id: string | null; created_at: string; updated_at: string; full_name: string | null; candidate_reference: string | null }
export type ImportOptionsInput = { name?: string; consentBasis: string; source?: string; tags?: string[]; poolId?: string; onExactDuplicate?: 'skip' | 'record'; sourcedBy?: string }
// ---- Workforce 360 Phase 2: ownership, referrals, placements, recruiter AI assistance ----
export const CHANNEL_LABELS: Record<string, string> = { website: 'Submit-your-CV portal', job_application: 'Job application', referral: 'Recruiter referral link', recruiter_upload: 'Recruiter upload', import: 'Bulk import', enquiry: 'Enquiry form', sourcing: 'Sourcing feed', legacy: 'Legacy record' }
export const channelLabel = (c: string | null | undefined) => (c ? (CHANNEL_LABELS[c] ?? (c.startsWith('sourcing:') ? 'Sourcing feed' : c)) : 'Unknown')
export type AttributionHistory = { id: number; field: string; kind: 'system' | 'correction' | 'reassignment' | 'merge'; from_value: string | null; to_value: string | null; from_name: string | null; to_name: string | null; reason: string | null; changed_by: string | null; changed_by_name: string | null; created_at: string }
export type PlacementStatus = 'confirmed' | 'started' | 'guarantee' | 'completed' | 'cancelled'
export type EngagementType = 'permanent' | 'contract_staffing' | 'staff_augmentation' | 'hourly' | 'daily' | 'fixed_monthly' | 'managed_services' | 'milestone'
export const engagementLabels: Record<EngagementType, string> = { permanent: 'Permanent', contract_staffing: 'Contract staffing', staff_augmentation: 'Staff augmentation', hourly: 'Hourly', daily: 'Daily', fixed_monthly: 'Fixed monthly', managed_services: 'Managed services', milestone: 'Milestone' }
export type Placement = {
  id: string; reference: string; candidate_id: string; application_id: string | null; job_id: string | null; engagement_type: EngagementType; status: PlacementStatus; placed_at: string; start_date: string | null; end_date: string | null
  sourcing_recruiter_id: string | null; closing_recruiter_id: string | null; credit_split: { sourcing: number; closing: number }; is_rehire: boolean; notes: string | null; created_by: string | null; created_at: string; updated_at: string
  candidate_name: string; candidate_reference: string | null; job_title: string | null; sourcing_recruiter_name: string | null; closing_recruiter_name: string | null; company_name: string | null
}
export type Attribution = {
  sourced_by: string | null; sourced_at: string | null; acquisition_channel: string | null; referral_link_id: string | null; assigned_recruiter_id: string | null
  sourced_by_name: string | null; sourced_by_email: string | null; sourced_by_active: boolean | null; assigned_name: string | null; assigned_email: string | null; referral_label: string | null
  history: AttributionHistory[]; placements: Placement[]
}
export type ReferralLink = { id: string; token: string; label: string; is_active: boolean; uses: number; expires_at: string | null; created_at: string; recruiter_id?: string; recruiter_name?: string; recruiter_email?: string }
export type AttributionSummary = { sourced: number; sourcing_credits: number; closing_credits: number; active_links: number }
export type CandidateAiSummary = { summary: string; strengths: string[]; gaps: string[]; suggested_roles: string[]; model: string; generated_at: string; generated_by: string }
export type InterviewQuestion = { question: string; intent: string; dimension: 'technical' | 'experience' | 'behavioural' | 'motivation' | 'logistics'; evidence: string | null }
export type QuestionSet = { id: string; application_id: string; model: string; questions: InterviewQuestion[]; generated_by: string | null; generated_by_name: string | null; created_at: string }
export type PlacementInput = { candidateId: string; applicationId?: string | null; jobId?: string | null; engagementType?: EngagementType; startDate?: string | null; closingRecruiterId?: string | null; creditSplit?: { sourcing: number; closing: number }; notes?: string | null }
// ---- Workforce 360 Phase 3: clients, contracts, rate cards, purchase orders, projects ----
const MINOR_DECIMALS: Record<string, number> = { BHD: 3, KWD: 3, OMR: 3, IQD: 3, JOD: 3, JPY: 0, KRW: 0 }
export const currencyDecimals = (c: string) => MINOR_DECIMALS[c.toUpperCase()] ?? 2
/** integer minor units → "AED 1,250.50" (mirror of server/lib/money.ts) */
export const fmtMoney = (minor: string | number | null | undefined, currency: string) => {
  if (minor == null) return '—'
  const d = currencyDecimals(currency); const n = Number(minor) / 10 ** d
  return `${currency.toUpperCase()} ${new Intl.NumberFormat(currency.toUpperCase() === 'INR' ? 'en-IN' : 'en-GB', { minimumFractionDigits: d, maximumFractionDigits: d }).format(n)}`
}
export type ClientStatus = 'prospect' | 'active' | 'on_hold' | 'inactive'
export const CONTACT_ROLES = ['authorized', 'billing', 'hiring_manager', 'timesheet_approver', 'executive'] as const
export type Client = {
  id: string; reference: string; name: string; corporate_group: string | null; industry: string | null; region: string | null; country: string | null; state: string | null; city: string | null; billing_address: string | null; website: string | null
  tax_id: string | null; registration_no: string | null; payment_terms_days: number; currency: string; status: ClientStatus; owner_id: string | null; owner_name: string | null; employer_enquiry_id: string | null; notes: string | null; created_at: string; updated_at: string
  entities: number; contacts: number; active_contracts: number; open_projects: number; open_requirements: number
}
export type ClientInput = { name: string; corporateGroup?: string | null; industry?: string | null; region?: string | null; country?: string | null; state?: string | null; city?: string | null; billingAddress?: string | null; website?: string | null; taxId?: string | null; registrationNo?: string | null; paymentTermsDays: number; currency: string; status: ClientStatus; ownerId?: string | null; notes?: string | null }
export type ClientEntity = { id: string; client_id: string; name: string; country: string | null; state: string | null; city: string | null; address: string | null; tax_id: string | null; registration_no: string | null; currency: string | null; is_billing_default: boolean; is_active: boolean }
export type ClientEntityInput = { name: string; country?: string | null; state?: string | null; city?: string | null; address?: string | null; taxId?: string | null; registrationNo?: string | null; currency?: string | null; isBillingDefault: boolean; isActive: boolean }
export type ClientContact = { id: string; client_id: string; client_entity_id: string | null; entity_name: string | null; name: string; title: string | null; email: string | null; phone: string | null; roles: string[]; is_primary: boolean; is_active: boolean }
export type ClientContactInput = { clientEntityId?: string | null; name: string; title?: string | null; email?: string | null; phone?: string | null; roles: string[]; isPrimary: boolean; isActive: boolean }
export type ClientDetail = Omit<Client, 'entities' | 'contacts'> & { entities: ClientEntity[]; contacts: ClientContact[] }
export type ContractKind = 'msa' | 'sow' | 'amendment' | 'nda' | 'other'
export type ContractStatus = 'draft' | 'active' | 'expired' | 'terminated' | 'renewed'
export type BillingCycle = 'weekly' | 'fortnightly' | 'monthly' | 'milestone' | 'on_placement'
export type RateUnit = 'hour' | 'day' | 'month' | 'milestone' | 'placement'
export type RateCardLine = { id: string; rate_card_id: string; role_title: string; level: string | null; location: string | null; unit: RateUnit; bill_rate_minor: string; cost_rate_minor: string | null; overtime_multiplier: string | null; notes: string | null; position: number }
export type RateCard = { id: string; contract_id: string; name: string; version: number; effective_from: string; effective_to: string | null; currency: string; status: 'draft' | 'active' | 'superseded'; notes: string | null; created_at: string; lines: RateCardLine[] }
export type RateCardInput = { name: string; effectiveFrom: string; currency?: string; notes?: string | null; lines: { roleTitle: string; level?: string | null; location?: string | null; unit: RateUnit; billRate: string; costRate?: string | null; overtimeMultiplier?: number | null; notes?: string | null }[] }
export type PurchaseOrder = { id: string; client_id: string; contract_id: string | null; po_number: string; amount_minor: string; consumed_minor: string; currency: string; start_date: string | null; end_date: string | null; status: 'open' | 'exhausted' | 'closed' | 'cancelled'; alert_threshold_percent: number; notes: string | null; created_at: string; client_name?: string; contract_reference?: string | null; contract_title?: string | null }
export type PurchaseOrderInput = { clientId: string; contractId?: string | null; poNumber: string; amount: string; currency: string; startDate?: string | null; endDate?: string | null; status?: PurchaseOrder['status']; alertThresholdPercent?: number; notes?: string | null }
export type Contract = {
  id: string; reference: string; client_id: string; client_entity_id: string | null; legal_entity_id: string; parent_id: string | null; kind: ContractKind; title: string; external_reference: string | null; status: ContractStatus; engagement_type: EngagementType | null
  start_date: string | null; end_date: string | null; auto_renew: boolean; renewal_notice_days: number; currency: string; payment_terms_days: number | null; billing_cycle: BillingCycle | null; timesheet_required: boolean; leave_billable: boolean; overtime_policy: string | null
  placement_fee_percent: string | null; placement_fee_minor: string | null; guarantee_days: number | null; commercial_terms: string | null; notes: string | null; document_name: string | null; created_at: string; updated_at: string
  client_name: string; client_reference: string; client_entity_name: string | null; legal_entity_code: string; legal_entity_name: string; parent_reference: string | null; parent_title: string | null; active_rate_cards: number; open_pos: number; children: number
}
export type ContractDetail = Contract & { rateCards: RateCard[]; purchaseOrders: PurchaseOrder[] }
export type ContractInput = {
  clientId: string; clientEntityId?: string | null; legalEntityId: string; parentId?: string | null; kind: ContractKind; title: string; externalReference?: string | null; status: ContractStatus; engagementType?: EngagementType | null
  startDate?: string | null; endDate?: string | null; autoRenew: boolean; renewalNoticeDays: number; currency: string; paymentTermsDays?: number | null; billingCycle?: BillingCycle | null; timesheetRequired: boolean; leaveBillable: boolean; overtimePolicy?: string | null
  placementFeePercent?: number | null; placementFee?: string | null; guaranteeDays?: number | null; commercialTerms?: string | null; notes?: string | null
}
export type ProjectStatus = 'planned' | 'active' | 'on_hold' | 'completed' | 'cancelled'
export type Project = {
  id: string; reference: string; name: string; client_id: string; client_entity_id: string | null; legal_entity_id: string; contract_id: string | null; purchase_order_id: string | null; project_manager_id: string | null; region: string | null; country: string | null; state: string | null; city: string | null
  work_location: string | null; work_mode: WorkMode | null; engagement_type: EngagementType; currency: string; holiday_calendar: string | null; start_date: string | null; end_date: string | null; status: ProjectStatus; notes: string | null; created_at: string
  client_name: string; client_reference: string; client_entity_name: string | null; legal_entity_code: string; legal_entity_name: string; contract_reference: string | null; contract_title: string | null; po_number: string | null; project_manager_name: string | null; open_requirements: number
}
export type ProjectInput = { name: string; clientId: string; clientEntityId?: string | null; legalEntityId: string; contractId?: string | null; purchaseOrderId?: string | null; projectManagerId?: string | null; region?: string | null; country?: string | null; state?: string | null; city?: string | null; workLocation?: string | null; workMode?: WorkMode | null; engagementType: EngagementType; currency: string; holidayCalendar?: string | null; startDate?: string | null; endDate?: string | null; status: ProjectStatus; notes?: string | null }
export type CommercialOutlook = { contracts: { id: string; reference: string; title: string; end_date: string; auto_renew: boolean; client_name: string; client_id: string }[]; purchaseOrders: { id: string; po_number: string; end_date: string | null; amount_minor: string; consumed_minor: string; currency: string; client_name: string; client_id: string }[]; projects: { id: string; reference: string; name: string; end_date: string; client_name: string }[] }
export type PlacementPatch = Partial<{ engagementType: EngagementType; status: PlacementStatus; startDate: string | null; endDate: string | null; closingRecruiterId: string | null; sourcingRecruiterId: string | null; creditSplit: { sourcing: number; closing: number }; notes: string | null; reason: string }>
export type TalentManualUpdate = Partial<{ full_name: string; email: string; phone: string | null; headline: string | null; location: string | null; city: string | null; country: string | null; current_designation: string | null; current_company: string | null; total_experience_years: number | null; preferred_location: string | null; notice_period: string | null; professional_summary: string | null; linkedin: string | null; industries: string[]; languages: string[]; assigned_recruiter_id: string | null }>

export type DriveStatus = {
  configured: boolean
  redirectUri: string
  rootUrl: string | null
  connection: null | { status: 'connected' | 'disconnected' | 'error' | 'revoked'; account_email: string | null; scopes: string[]; extended: boolean; root_folder_id: string | null; folders: Record<string, string>; shared_drive_id: string | null; usage: { limit: string | null; usage: string | null; usageInDrive: string | null; at: string } | null; last_upload_at: string | null; last_health_at: string | null; last_error: string | null; last_error_at: string | null; connected_by_email: string | null; updated_at: string }
  counts: { total: number; stored_in_drive: number; staged: number; uploading: number; upload_failed: number; missing: number }
  lastSync: null | { status: string; checked: number; missing: number; orphans: number; repaired: number; started_at: string; finished_at: string | null; details: Record<string, unknown> }
}
export type Integrations = { settings: IntegrationCatalog; google: { configured: boolean; redirectUri: string; connection: { account_email: string | null; timezone: string; working_hours: { days: number[]; start: string; end: string }; status: string; last_error: string | null } | null }; ai: { configured: boolean; provider: 'anthropic' | 'ollama' | 'openai_compatible' | 'none'; label: string; model: string | null; baseUrl: string | null; mode: string; setting: string; embedModel: string | null; embeddings: boolean; lightModel: string | null; lightModelEnabled: boolean }; email: { provider: string; from: string | null }; storage: { provider: string } }
export type Overview = { stats: Record<string, number>; automation: { autoScreening: boolean }; ai: { configured: boolean; model: string; provider: string }; google: { configured: boolean }; email: { provider: string }; role: Role }
export type Report = { days: number; perJob: { id: string; title: string; status: string; applications: number; shortlisted: number; hired: number; avg_score: string | null }[]; timeToReview: { avg_hours: string | null; median_hours: string | null; decided: number }; conversion: { applications: number; shortlisted: number; interviewed: number; hired: number }; timeToHire: { avg_days: string | null; hires: number }; pipeline: { status: AppStatus; count: number }[]; workload: { id: string; name: string; role: Role; open_applications: number; awaiting_review: number; upcoming_interviews: number }[]; interviews: { scheduled: number; completed: number; cancelled: number; no_show: number }; aiStatus: { ai_status: AiStatus; count: number }[] }
export type Availability = { configured: boolean; timezone?: string; workingHours?: { days: number[]; start: string; end: string }; busy: { start: string; end: string }[]; slots: { start: string; end: string }[] }
export type Candidate = { id: string; email: string; full_name: string; phone: string | null; location: string | null; headline: string | null; skills: string[]; experience: string | null; linkedin: string | null; source: string | null; created_at: string; updated_at: string; application_count?: number; last_applied_at?: string | null; latest_resume_id?: string | null }
export type CandidateDetail = Candidate & { applications: ApplicationRow[]; resumes: { id: string; original_filename: string; mime_type: string; size_bytes: number; uploaded_at: string; application_id: string | null }[] }
export type Interview = { id: string; application_id: string; scheduled_at: string; duration_min: number; mode: string; location: string | null; interviewer: string | null; interviewer_id?: string | null; interviewer_display?: string | null; round?: string; round_number?: number; timezone?: string; meet_url?: string | null; calendar_status?: 'none' | 'pending' | 'synced' | 'failed' | 'cancelled'; calendar_error?: string | null; status: 'scheduled' | 'completed' | 'cancelled' | 'no_show'; notes: string | null; full_name?: string; email?: string; job_title?: string; candidate_id?: string }
export const roundLabels: Record<string, string> = { initial_screening: 'Initial screening', technical: 'Technical', managerial: 'Managerial', hr: 'HR', final: 'Final' }
export type Enquiry = { id: string; audience?: string; full_name?: string; name?: string; company?: string; email: string; message?: string; roles?: string; details?: string | null; phone?: string | null; location?: string | null; context?: string | null; resume_id?: string | null; status: 'new' | 'in_progress' | 'closed'; created_at: string }
export type Paged<T> = { items: T[]; total: number }
export type Dashboard = { stats: Record<string, number>; recentApplications: { id: string; status: AppStatus; submitted_at: string; ai_status: AiStatus; ai_score: string | null; full_name: string; email: string; job_title: string }[]; pipeline: { status: AppStatus; count: number }[]; upcomingInterviews: { id: string; scheduled_at: string; mode: string; full_name: string; job_title: string }[] }
export type Analytics = { days: number; totals: Record<string, number>; daily: { day: string; page_views: number; visitors: number }[]; pages: { path: string; views: number }[]; sources: { source: string; visits: number }[]; devices: { device: string; visits: number }[]; countries: { country: string; visitors: number }[]; jobs: { job_id: string; title: string | null; views: number; applications: number }[]; funnel: { viewed: number; started: number; submitted: number } }
export type Activity = { id: string; actor_type: string; actor_id: string | null; actor_email: string | null; action: string; entity_type: string | null; entity_id: string | null; details: Record<string, unknown> | null; created_at: string }
export type Settings = { contactEmail: string; phoneDisplay: string; addressLines: string[]; mapLat?: number | null; mapLon?: number | null; mapLabel: string; linkedin: string; instagram: string; siteUrl: string; heroEyebrow?: string; heroHeadline?: string; heroBody?: string; announcement: string }
export type Testimonial = { id: string; quote: string; author: string; role: string | null; company: string | null; status: 'draft' | 'published' | 'archived'; sort_order: number; created_at: string }
export type CaseStudy = { id: string; slug: string; title: string; summary: string; body: string; sector: string | null; status: 'draft' | 'published' | 'archived'; published_at: string | null; created_at: string }
export type Article = { id: string; slug: string; title: string; summary: string; body: string; author: string | null; status: 'draft' | 'published' | 'archived'; published_at: string | null; created_at: string }

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export const admin = {
  login: (email: string, password: string) => adminApi.post<{ user: AdminUser; workspace: string }>('/auth/login', { email, password }),
  // ---- Workforce 360 foundation ----
  features: () => adminApi.get<{ items: FeatureFlag[] }>('/features').then((r) => r.items),
  setFeature: (key: FeatureKey, enabled: boolean) => adminApi.put<FeatureFlag>(`/features/${key}`, { enabled }),
  assignableRoles: () => adminApi.get<{ roles: Role[] }>('/team/assignable-roles').then((r) => r.roles),
  entities: (all = false) => adminApi.get<{ items: LegalEntity[] }>(`/org/entities${all ? '?all=true' : ''}`).then((r) => r.items),
  createEntity: (body: LegalEntityInput) => adminApi.post<LegalEntity>('/org/entities', body),
  updateEntity: (id: string, body: Partial<LegalEntityInput>) => adminApi.patch<LegalEntity>(`/org/entities/${id}`, body),
  setUserScopes: (id: string, entityIds: string[]) => adminApi.put<{ entityIds: string[] }>(`/org/users/${id}/scopes`, { entityIds }),
  hrOverview: () => adminApi.get<HrOverview>('/hr/overview'),
  logout: () => adminApi.post<void>('/auth/logout'),
  me: () => adminApi.get<{ user: AdminUser }>('/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) => adminApi.post<{ ok: true }>('/auth/change-password', { currentPassword, newPassword }),
  forgotPassword: (email: string) => adminApi.post<{ ok: true }>('/auth/forgot-password', { email }),
  resetPassword: (token: string, newPassword: string) => adminApi.post<{ ok: true }>('/auth/reset-password', { token, newPassword }),
  dashboard: () => adminApi.get<Dashboard>('/dashboard'),
  analytics: (days: number) => adminApi.get<Analytics>(`/analytics?days=${days}`),
  activity: (page: number, entityType?: string) => adminApi.get<Paged<Activity>>(`/activity${qs({ page, limit: 50, entityType })}`),
  notifications: () => adminApi.get<{ items: { id: string; type: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }[]; unread: number }>('/notifications'),
  readNotifications: () => adminApi.post<void>('/notifications/read-all'),
  jobs: (f: { page?: number; limit?: number; status?: string; q?: string; extraction?: string } = {}) => adminApi.get<Paged<AdminJob>>(`/jobs${qs({ limit: 25, ...f })}`),
  /** Every job (for pickers); the list endpoint is paged, so this asks for the first 100 by recency. */
  allJobs: () => adminApi.get<Paged<AdminJob>>('/jobs?limit=100').then((r) => r.items),
  job: (id: string) => adminApi.get<AdminJobDetail>(`/jobs/${id}`),
  createJob: (f: JobForm) => adminApi.post<AdminJob>('/jobs', f),
  updateJob: (id: string, f: JobForm) => adminApi.put<AdminJob>(`/jobs/${id}`, f),
  setJobStatus: (id: string, status: JobStatus) => adminApi.post<AdminJob>(`/jobs/${id}/status`, { status }),
  duplicateJob: (id: string) => adminApi.post<AdminJob>(`/jobs/${id}/duplicate`),
  deleteJob: (id: string) => adminApi.del(`/jobs/${id}`),
  // JD upload → extraction (progress states come from the server, see server/services/jobDocuments.ts)
  uploadJd: (file: File, opts: { force?: boolean; jobId?: string | null; onProgress?: (pct: number) => void; signal?: AbortSignal } = {}) =>
    new Promise<JobDocument>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', adminApi.url('/jobs/upload-jd'))
      xhr.withCredentials = true
      xhr.setRequestHeader('X-Requested-With', 'fetch')
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) opts.onProgress?.(Math.round((e.loaded / e.total) * 100)) }
      xhr.onload = () => {
        let data: { error?: string; details?: unknown } | null = null
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null } catch { data = null }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as unknown as JobDocument)
        else reject(new ApiError(xhr.status, data?.error ?? `Upload failed (${xhr.status})`, data?.details))
      }
      xhr.onerror = () => reject(new ApiError(0, 'We could not reach the server. Check your connection and try again.'))
      xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled.'))
      opts.signal?.addEventListener('abort', () => xhr.abort())
      const fd = new FormData()
      fd.set('document', file)
      if (opts.force) fd.set('force', 'true')
      if (opts.jobId) fd.set('jobId', opts.jobId)
      xhr.send(fd)
    }),
  jobDocument: (id: string) => adminApi.get<JobDocument>(`/jobs/documents/${id}`),
  jobDocumentFileUrl: (id: string) => adminApi.url(`/jobs/documents/${id}/file`),
  retryExtraction: (id: string) => adminApi.post<JobDocument>(`/jobs/documents/${id}/retry`),
  applyExtraction: (id: string, fields?: string[]) => adminApi.post<AdminJob>(`/jobs/documents/${id}/apply`, fields ? { fields } : {}),
  // semantic matching (bge-m3): ranked suggestions, never decisions
  similarCandidates: (jobId: string, limit = 20) => adminApi.get<SemanticResult>(`/jobs/${jobId}/semantic-candidates?limit=${limit}`),
  semanticCandidates: (q: string, limit = 20) => adminApi.get<SemanticResult>(`/candidates/semantic${qs({ q, limit })}`),
  indexResumes: () => adminApi.post<{ pending: number; queued: boolean }>('/candidates/semantic/index'),
  // scraping / sourcing
  sourcingOverview: () => adminApi.get<SourcingOverview>('/scraping/overview'),
  sourcingSources: (fresh = false) => adminApi.get<SourcingSource[]>(`/scraping/sources${fresh ? '?fresh=true' : ''}`),
  setSourceEnabled: (id: string, enabled: boolean) => adminApi.patch<SourcingSource[]>(`/scraping/sources/${id}`, { enabled }),
  sourcingCriteria: (jobId: string) => adminApi.post<{ criteria: SearchCriteria; source: 'model' | 'heuristic'; model: string | null; notes: string[] }>('/scraping/criteria', { jobId }),
  startSourcing: (b: { jobId: string; sources: string[]; criteria: SearchCriteria; maxResults: number }) => adminApi.post<SourcingRun>('/scraping/search', b),
  sourcingRuns: (f: { page?: number; status?: string; jobId?: string } = {}) => adminApi.get<Paged<SourcingRun>>(`/scraping/runs${qs({ limit: 25, ...f })}`),
  sourcingRun: (id: string) => adminApi.get<SourcingRun>(`/scraping/runs/${id}`),
  sourcingResults: (id: string, f: { page?: number; status?: string; source?: string; minScore?: number; q?: string; duplicates?: string } = {}) => adminApi.get<Paged<SourcingMatch>>(`/scraping/runs/${id}/results${qs({ limit: 25, ...f })}`),
  cancelSourcing: (id: string) => adminApi.post<SourcingRun>(`/scraping/runs/${id}/cancel`),
  completeSourcing: (id: string) => adminApi.post<SourcingRun>(`/scraping/runs/${id}/complete`),
  sourcingMatch: (id: string) => adminApi.get<SourcingMatchDetail>(`/scraping/matches/${id}`),
  shortlistMatch: (id: string, note?: string | null) => adminApi.post<SourcingMatchDetail>(`/scraping/matches/${id}/shortlist`, { note: note ?? null }),
  reviewMatch: (id: string, b: { action: ReviewAction; note?: string | null; recruiterId?: string | null }) => adminApi.post<SourcingMatchDetail>(`/scraping/matches/${id}/review`, b),
  sourcingShortlist: (f: { page?: number; jobId?: string; status?: string; q?: string } = {}) => adminApi.get<Paged<SourcingMatch>>(`/scraping/shortlist${qs({ limit: 25, ...f })}`),
  sourcingSchedules: () => adminApi.get<SourcingSchedule[]>('/scraping/schedules'),
  saveSchedule: (b: { id?: string; jobId: string; frequency: SourcingSchedule['frequency']; sources: string[]; criteria: SearchCriteria; maxResults: number; enabled: boolean }) => (b.id ? adminApi.put<SourcingSchedule>(`/scraping/schedules/${b.id}`, b) : adminApi.post<SourcingSchedule>('/scraping/schedules', b)),
  deleteSchedule: (id: string) => adminApi.del(`/scraping/schedules/${id}`),
  applications: (f: { page?: number; status?: string; jobId?: string; q?: string; assignedTo?: string }) => adminApi.get<Paged<ApplicationRow>>(`/applications${qs({ limit: 25, ...f })}`),
  application: (id: string) => adminApi.get<ApplicationDetail>(`/applications/${id}`),
  setApplicationStatus: (id: string, status: AppStatus, note?: string) => adminApi.post<{ status: AppStatus }>(`/applications/${id}/status`, { status, note }),
  addNote: (id: string, body: string) => adminApi.post(`/applications/${id}/notes`, { body }),
  candidates: (f: { page?: number; q?: string; jobId?: string; status?: string }) => adminApi.get<Paged<Candidate>>(`/candidates${qs({ limit: 25, ...f })}`),
  candidate: (id: string) => adminApi.get<CandidateDetail>(`/candidates/${id}`),
  updateCandidate: (id: string, body: Partial<Candidate> & { fullName: string }) => adminApi.put<Candidate>(`/candidates/${id}`, body),
  resumePreviewUrl: (id: string) => adminApi.url(`/resumes/${id}/preview`),
  resumeDownloadUrl: (id: string) => adminApi.url(`/resumes/${id}/download`),
  interviews: (f: { from?: string; to?: string; status?: string }) => adminApi.get<Interview[]>(`/interviews${qs(f)}`),
  createInterview: (body: { applicationId: string; scheduledAt: string; durationMin: number; mode: string; location?: string | null; interviewer?: string | null; notes?: string | null }) => adminApi.post<Interview>('/interviews', body),
  updateInterview: (id: string, patch: Partial<Interview>) => adminApi.patch<Interview>(`/interviews/${id}`, patch),
  feedback: (id: string) => adminApi.get<{ id: string; rating: number | null; recommendation: string | null; body: string; author_email: string | null; created_at: string }[]>(`/interviews/${id}/feedback`),
  addFeedback: (id: string, body: { rating?: number | null; recommendation?: string | null; body: string }) => adminApi.post(`/interviews/${id}/feedback`, body),
  enquiries: (kind: 'contact' | 'employer', status?: string) => adminApi.get<Enquiry[]>(`/enquiries/${kind}${qs({ status })}`),
  setEnquiryStatus: (kind: 'contact' | 'employer', id: string, status: Enquiry['status']) => adminApi.post<Enquiry>(`/enquiries/${kind}/${id}/status`, { status }),
  subscribers: () => adminApi.get<{ id: string; email: string; created_at: string; unsubscribed_at: string | null }[]>('/subscribers'),
  settings: () => adminApi.get<Settings>('/content/settings'),
  saveSettings: (s: Settings) => adminApi.put<Settings>('/content/settings', s),
  list: <T>(c: 'testimonials' | 'case-studies' | 'articles') => adminApi.get<T[]>(`/content/${c}`),
  save: <T>(c: 'testimonials' | 'case-studies' | 'articles', body: unknown, id?: string) => (id ? adminApi.put<T>(`/content/${c}/${id}`, body) : adminApi.post<T>(`/content/${c}`, body)),
  remove: (c: 'testimonials' | 'case-studies' | 'articles', id: string) => adminApi.del(`/content/${c}/${id}`),
  // ---- recruitment automation ----
  overview: () => adminApi.get<Overview>('/overview'),
  pipeline: (f: Record<string, string | number | undefined>) => adminApi.get<{ stages: AppStatus[]; sideStages: AppStatus[]; items: PipelineCard[] }>(`/pipeline${qs(f)}`),
  moveStage: (id: string, status: AppStatus, note?: string) => adminApi.post<{ status: AppStatus }>(`/pipeline/${id}/move`, { status, note }),
  assign: (id: string, body: { recruiterId?: string | null; priority?: 'low' | 'normal' | 'high'; followUpAt?: string | null }) => adminApi.post(`/pipeline/${id}/assign`, body),
  screening: (id: string) => adminApi.get<Screening>(`/applications/${id}/screening`),
  rescreen: (id: string) => adminApi.post(`/applications/${id}/screening/rerun`),
  decide: (id: string, decision: 'approved' | 'hold' | 'rejected', reason?: string) => adminApi.post<{ status: AppStatus; decision: string }>(`/applications/${id}/decision`, { decision, reason }),
  interviewers: () => adminApi.get<Interviewer[]>('/interviewers'),
  availability: (f: { interviewerId: string; from?: string; days?: number; durationMin?: number }) => adminApi.get<Availability>(`/interviews/availability${qs(f)}`),
  scheduleInterview: (body: { applicationId: string; interviewerId: string | null; scheduledAt: string; durationMin: number; mode: string; round: string; location?: string | null; notes?: string | null; timezone?: string }) => adminApi.post<Interview>('/interviews/schedule', body),
  rescheduleInterview: (id: string, scheduledAt: string) => adminApi.post<Interview>(`/interviews/${id}/reschedule`, { scheduledAt }),
  closeInterview: (id: string, status: 'cancelled' | 'no_show' | 'completed') => adminApi.post<Interview>(`/interviews/${id}/close`, { status }),
  team: () => adminApi.get<TeamMember[]>('/team'),
  createMember: (body: { email: string; name: string; role: Role; roles?: Role[]; timezone?: string }) => adminApi.post<{ id: string; tempPassword: string }>('/team', body),
  updateMember: (id: string, patch: { name?: string; role?: Role; roles?: Role[]; is_active?: boolean; timezone?: string }) => adminApi.patch<TeamMember>(`/team/${id}`, patch),
  resetMemberPassword: (id: string) => adminApi.post<{ tempPassword: string }>(`/team/${id}/reset-password`),
  integrations: () => adminApi.get<Integrations>('/integrations'),
  googleConnectUrl: () => adminApi.get<{ url: string }>('/integrations/google/connect'),
  googleDisconnect: () => adminApi.post<void>('/integrations/google/disconnect'),
  googlePrefs: (body: { timezone?: string; working_hours?: { days: number[]; start: string; end: string } }) => adminApi.put('/integrations/google/prefs', body),
  saveIntegration: (id: string, values: Record<string, string | null>) => adminApi.put<{ changed: string[]; result: CheckResult; catalog: IntegrationCatalog }>(`/integrations/${id}`, { values }),
  resetIntegration: (id: string) => adminApi.post<{ changed: string[]; result: CheckResult; catalog: IntegrationCatalog }>(`/integrations/${id}/reset`),
  testIntegration: (id: string) => adminApi.post<CheckResult>(`/integrations/${id}/test`),
  syncIntegrations: () => adminApi.post<{ results: Record<string, CheckResult>; catalog: IntegrationCatalog }>('/integrations/sync'),
  testEmail: () => adminApi.post<{ ok: true; to: string; id: string | null }>('/integrations/email/test-send'),
  // Talent Data Bank
  talentOverview: () => adminApi.get<TalentOverview>('/talent/overview'),
  talentFilterOptions: () => adminApi.get<TalentFilterOptions>('/talent/filters'),
  talentSubmissions: (f: { page?: number; status?: string; kind?: string; limit?: number }) => adminApi.get<Paged<TalentSubmission>>(`/talent/submissions${qs({ limit: 25, ...f })}`),
  talentCandidates: (filters: TalentFilters) => adminApi.post<{ items: TalentCandidateRow[]; total: number; page: number; limit: number }>('/talent/candidates/query', filters),
  talentCandidate: (id: string) => adminApi.get<TalentProfile>(`/talent/candidates/${id}`),
  talentCandidateText: (id: string, resumeId?: string) => adminApi.get<{ raw_text: string; resume_id: string }>(`/talent/candidates/${id}/text${qs({ resumeId })}`),
  talentUpdateCandidate: (id: string, patch: TalentManualUpdate) => adminApi.put<{ updated: string[]; profile: TalentProfile }>(`/talent/candidates/${id}`, patch),
  talentUnverify: (id: string, field: string) => adminApi.post<void>(`/talent/candidates/${id}/unverify`, { field }),
  talentSetStatus: (id: string, status: CandidateStatus, note?: string) => adminApi.post<{ from: CandidateStatus; to: CandidateStatus }>(`/talent/candidates/${id}/status`, { status, note }),
  talentAddNote: (id: string, body: string) => adminApi.post<{ id: string; created_at: string }>(`/talent/candidates/${id}/notes`, { body }),
  talentTag: (id: string, tag: string, remove = false) => adminApi.post<{ tag: string } | void>(`/talent/candidates/${id}/tags`, { tag, remove }),
  talentReprocess: (id: string) => adminApi.post<{ submissionId: string; jobId: number }>(`/talent/candidates/${id}/reprocess`),
  talentTranslate: (text: string, semantic = true) => adminApi.post<NlSearchResult>('/talent/search/translate', { text, semantic }),
  talentJobMatches: (jobId: string, filters?: Partial<TalentFilters>, limit?: number) => adminApi.post<JobMatchResult>(`/talent/jobs/${jobId}/matches`, { filters, limit }),
  talentCandidateJobMatches: (id: string) => adminApi.get<CandidateJobMatch[]>(`/talent/candidates/${id}/job-matches`),
  talentDuplicates: (f: { page?: number; status?: string }) => adminApi.get<Paged<DuplicatePair> & { merges: MergeRecord[] }>(`/talent/duplicates${qs({ limit: 25, ...f })}`),
  talentDismissDuplicate: (id: string) => adminApi.post<void>(`/talent/duplicates/${id}/dismiss`),
  talentMerge: (primaryId: string, duplicateId: string) => adminApi.post<{ mergeId: string }>('/talent/merge', { primaryId, duplicateId }),
  talentUndoMerge: (id: string) => adminApi.post<{ primaryId: string; mergedId: string }>(`/talent/merges/${id}/undo`),
  talentImports: () => adminApi.get<{ items: ImportBatch[] }>('/talent/imports'),
  talentImport: (id: string) => adminApi.get<ImportBatch & { items: ImportItem[] }>(`/talent/imports/${id}`),
  talentImportLocal: (fd: FormData) => api<{ id: string }>('/api/admin/talent/imports/local', { method: 'POST', form: fd }),
  talentImportDrive: (body: ImportOptionsInput & { folderId: string }) => adminApi.post<{ id: string }>('/talent/imports/drive', body),
  talentCancelImport: (id: string) => adminApi.post<void>(`/talent/imports/${id}/cancel`),
  talentDeleteCandidate: (id: string, reason: string) => adminApi.post<{ jobId: number | null; reference: string | null }>(`/talent/candidates/${id}/delete`, { reason }),
  talentPools: () => adminApi.get<{ id: string; name: string; description: string | null; created_at: string; members: number }[]>('/talent/pools'),
  talentCreatePool: (name: string, description?: string) => adminApi.post<{ id: string }>('/talent/pools', { name, description }),
  talentPoolMembership: (poolId: string, candidateId: string, member: boolean) => adminApi.post<void>(`/talent/pools/${poolId}/members`, { candidateId, member }),
  // Talent Data Bank: organisation Google Drive connection
  driveStatus: () => adminApi.get<DriveStatus>('/integrations/drive'),
  driveConnectUrl: (extended: boolean) => adminApi.get<{ url: string }>(`/integrations/drive/connect?extended=${extended ? 1 : 0}`),
  driveHealth: () => adminApi.post<{ ok: boolean; error?: string; revoked?: boolean; status: DriveStatus }>('/integrations/drive/health'),
  driveRetryUploads: () => adminApi.post<{ queued: number }>('/integrations/drive/retry-uploads'),
  driveReconcile: () => adminApi.post<{ jobId: number }>('/integrations/drive/reconcile'),
  driveDisconnect: () => adminApi.post<void>('/integrations/drive/disconnect'),
  automation: () => adminApi.get<{ settings: AutomationSettings; queue: Record<string, number>; workerEnabled: boolean }>('/automation'),
  saveAutomation: (s: AutomationSettings) => adminApi.put<AutomationSettings>('/automation', s),
  queueJobs: (f: { page?: number; status?: string; type?: string }) => adminApi.get<Paged<QueueJob>>(`/automation/jobs${qs({ limit: 50, ...f })}`),
  retryJob: (id: number) => adminApi.post<void>(`/automation/jobs/${id}/retry`),
  deliveries: (f: { page?: number; status?: string; relatedId?: string }) => adminApi.get<Paged<Delivery>>(`/communications/deliveries${qs({ limit: 50, ...f })}`),
  templates: () => adminApi.get<Template[]>('/communications/templates'),
  saveTemplate: (key: string, t: { subject: string; body_text: string; enabled: boolean }) => adminApi.put<Template>(`/communications/templates/${key}`, t),
  report: (days: number) => adminApi.get<Report>(`/reports?days=${days}`),
  // ---- Workforce 360 Phase 2 ----
  attribution: (candidateId: string) => adminApi.get<Attribution>(`/talent/candidates/${candidateId}/attribution`),
  correctOwnership: (candidateId: string, sourcedBy: string | null, reason: string) => adminApi.post<Attribution>(`/talent/candidates/${candidateId}/attribution`, { sourcedBy, reason }),
  assignCandidate: (candidateId: string, recruiterId: string | null, reason?: string) => adminApi.post<Attribution>(`/talent/candidates/${candidateId}/assign`, { recruiterId, reason }),
  myAttribution: () => adminApi.get<AttributionSummary>('/attribution/me'),
  uploadCandidateCv: (fd: FormData) => api<{ ok: true; candidateId: string; submissionId: string; reference: string; kind: 'resume' | 'update'; replay: boolean }>('/api/admin/talent/candidates/upload', { method: 'POST', form: fd }),
  referrals: (all = false) => adminApi.get<{ items: ReferralLink[]; origin: string }>(`/referrals${qs({ all: all ? 'true' : undefined })}`),
  createReferral: (label: string, expiresAt?: string | null) => adminApi.post<ReferralLink>('/referrals', { label, expiresAt: expiresAt ?? null }),
  setReferralActive: (id: string, active: boolean) => adminApi.post<ReferralLink>(`/referrals/${id}/active`, { active }),
  placements: (f: { page?: number; limit?: number; status?: PlacementStatus; recruiterId?: string }) => adminApi.get<{ items: Placement[]; total: number }>(`/placements${qs({ limit: 25, ...f })}`),
  placement: (id: string) => adminApi.get<Placement>(`/placements/${id}`),
  createPlacement: (body: PlacementInput) => adminApi.post<Placement>('/placements', body),
  updatePlacement: (id: string, patch: PlacementPatch) => adminApi.patch<Placement>(`/placements/${id}`, patch),
  candidateAiSummary: (candidateId: string) => adminApi.post<CandidateAiSummary>(`/talent/candidates/${candidateId}/summary`),
  interviewQuestions: (applicationId: string) => adminApi.get<{ items: QuestionSet[] }>(`/applications/${applicationId}/interview-questions`),
  generateInterviewQuestions: (applicationId: string) => adminApi.post<QuestionSet>(`/applications/${applicationId}/interview-questions`),
  // ---- Workforce 360 Phase 3 ----
  clients: (f: { q?: string; status?: ClientStatus; page?: number; limit?: number }) => adminApi.get<{ items: Client[]; total: number }>(`/clients${qs({ limit: 25, ...f })}`),
  clientOptions: () => adminApi.get<{ items: { id: string; name: string; reference: string; status: string; currency: string }[] }>('/clients/options'),
  clientOutlook: () => adminApi.get<CommercialOutlook>('/clients/outlook'),
  runCommercialReminders: () => adminApi.post<{ sent: number; checked: Record<string, number> }>('/clients/reminders/run'),
  client: (id: string) => adminApi.get<ClientDetail>(`/clients/${id}`),
  createClient: (body: ClientInput) => adminApi.post<ClientDetail>('/clients', body),
  createClientFromEnquiry: (enquiryId: string) => adminApi.post<ClientDetail>(`/clients/from-enquiry/${enquiryId}`),
  updateClient: (id: string, body: ClientInput) => adminApi.put<ClientDetail>(`/clients/${id}`, body),
  saveClientEntity: (clientId: string, body: ClientEntityInput, id?: string) => (id ? adminApi.put<ClientEntity>(`/clients/${clientId}/entities/${id}`, body) : adminApi.post<ClientEntity>(`/clients/${clientId}/entities`, body)),
  saveClientContact: (clientId: string, body: ClientContactInput, id?: string) => (id ? adminApi.put<ClientContact>(`/clients/${clientId}/contacts/${id}`, body) : adminApi.post<ClientContact>(`/clients/${clientId}/contacts`, body)),
  contracts: (f: { clientId?: string; status?: ContractStatus; kind?: ContractKind; expiringDays?: number; page?: number; limit?: number }) => adminApi.get<{ items: Contract[]; total: number }>(`/contracts${qs({ limit: 50, ...f })}`),
  contract: (id: string) => adminApi.get<ContractDetail>(`/contracts/${id}`),
  createContract: (body: ContractInput) => adminApi.post<ContractDetail>('/contracts', body),
  updateContract: (id: string, patch: Partial<ContractInput>) => adminApi.patch<ContractDetail>(`/contracts/${id}`, patch),
  createRateCard: (contractId: string, body: RateCardInput) => adminApi.post<ContractDetail>(`/contracts/${contractId}/rate-cards`, body),
  purchaseOrders: (f: { clientId?: string; contractId?: string; status?: PurchaseOrder['status']; page?: number; limit?: number }) => adminApi.get<{ items: PurchaseOrder[]; total: number }>(`/purchase-orders${qs({ limit: 50, ...f })}`),
  createPurchaseOrder: (body: PurchaseOrderInput) => adminApi.post<PurchaseOrder>('/purchase-orders', body),
  updatePurchaseOrder: (id: string, patch: { status?: PurchaseOrder['status']; startDate?: string | null; endDate?: string | null; alertThresholdPercent?: number; notes?: string | null }) => adminApi.patch<PurchaseOrder>(`/purchase-orders/${id}`, patch),
  projects: (f: { q?: string; clientId?: string; status?: ProjectStatus; managerId?: string; page?: number; limit?: number }) => adminApi.get<{ items: Project[]; total: number }>(`/projects${qs({ limit: 25, ...f })}`),
  projectOptions: () => adminApi.get<{ items: { id: string; name: string; reference: string; client_id: string; status: string }[] }>('/projects/options'),
  project: (id: string) => adminApi.get<Project>(`/projects/${id}`),
  createProject: (body: ProjectInput) => adminApi.post<Project>('/projects', body),
  updateProject: (id: string, patch: Partial<ProjectInput>) => adminApi.patch<Project>(`/projects/${id}`, patch),
}
export const fmtScore = (s?: string | number | null) => (s == null ? '—' : `${Math.round(Number(s))}`)

export const fmtDate = (iso?: string | null, withTime = false) => (iso ? new Date(iso).toLocaleString('en-GB', withTime ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
export const fmtBytes = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
