// Turns raw audit_logs rows into the sentences shown on the HR home,
// notifications and the audit log screen (SYS-02 / FR23).

export interface AuditRowLike {
  id: string;
  user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditContext {
  positions: Map<string, { title: string; reference: string | null }>;
  /** application id → display label (name if revealed, otherwise code). */
  candidates: Map<string, string>;
  /** application or CV document id → candidate code, for the Target column. */
  codes?: Map<string, string>;
  users: Map<string, { full_name: string; role: string }>;
}

export const ACTION_CATEGORIES: Record<string, string[]> = {
  skills: ['skills_generated', 'skills_edited', 'skills_approved', 'skills_draft_discarded', 'position_created', 'position_updated', 'position_closed', 'position_approved'],
  screening: ['cv_uploaded', 'cv_removed', 'cv_processed', 'hidden_text_neutralised', 'cvs_rescored', 'scan_reviewed', 'scan_escalated', 'scan_report_downloaded', 'candidates_shortlisted', 'validation_recorded', 'thresholds_updated'],
  candidates: ['candidate_added', 'candidate_updated', 'note_added', 'notice_confirmed', 'candidate_informed'],
  pipeline: ['stage_changed', 'interview_scheduled'],
  interviews: ['question_pack_generated', 'question_pack_edited', 'question_pack_shared', 'question_swapped', 'core_questions_saved', 'scorecard_saved', 'evaluation_submitted', 'summary_generated', 'summary_edited', 'summary_approved', 'summary_discarded'],
  decisions: ['decision_recorded', 'comparison_exported'],
  messages: ['template_created', 'template_updated', 'message_drafted', 'message_draft_removed', 'message_rewritten', 'message_approved', 'message_sent'],
  privacy: ['data_request_created', 'data_exported', 'data_deleted', 'consent_withdrawn', 'retention_deleted', 'retention_deletion', 'data_request_completed'],
  reports: ['report_exported', 'report_scheduled', 'report_downloaded', 'audit_exported'],
  access: ['user_signed_in', 'user_signed_out', 'password_set', 'user_invited', 'role_changed', 'settings_updated', 'assignment_added', 'assignment_removed'],
};

export const CATEGORY_LABELS: Record<string, string> = {
  skills: 'Positions & skills',
  screening: 'Screening',
  candidates: 'Candidates',
  pipeline: 'Pipeline',
  interviews: 'Interviews',
  decisions: 'Decisions',
  messages: 'Messages',
  privacy: 'Privacy',
  reports: 'Reports',
  access: 'Access',
};

const LABELS: Record<string, string> = {
  user_signed_in: 'Signed in',
  user_signed_out: 'Signed out',
  application_submitted: 'Added an application',
  application_status_updated: 'Changed application status',
  cv_registered: 'Added a CV file',
  cv_retried: 'Retried reading a CV',
  password_set: 'Set password',
  user_invited: 'Invited user',
  role_changed: 'Changed role',
  settings_updated: 'Updated settings',
  assignment_added: 'Assigned to position',
  assignment_removed: 'Removed from position',
  position_created: 'Created position',
  position_updated: 'Edited position',
  position_closed: 'Closed position',
  position_approved: 'Approved skills list',
  skills_generated: 'Generated skills list',
  skills_edited: 'Edited skills list',
  skills_approved: 'Approved skills list',
  skills_draft_discarded: 'Discarded skills draft',
  cv_uploaded: 'Uploaded CV',
  cv_processed: 'Scored a CV',
  hidden_text_neutralised: 'Neutralised hidden text',
  cvs_rescored: 'Re-scored CVs',
  scan_reviewed: 'Reviewed hidden-text flag',
  scan_escalated: 'Escalated hidden-text flag',
  scan_report_downloaded: 'Downloaded scan report',
  candidates_shortlisted: 'Shortlisted candidates',
  candidate_added: 'Added candidate',
  candidate_updated: 'Edited candidate',
  note_added: 'Added note',
  notice_confirmed: 'Confirmed consent',
  stage_changed: 'Moved a candidate',
  identity_revealed: 'Opened a name',
  cv_corrected: 'Corrected a parsed field',
  retention_hold: 'Put a CV on hold',
  retention_released: 'Released a hold',
  retention_extended: 'Extended retention',
  retention_list_exported: 'Exported retention list',
  consent_reminder_sent: 'Confirmed a consent reminder',
  candidate_informed: 'Confirmed the candidate was told',
  sign_in_link_created: 'Created a sign-in link',
  user_informed: 'Confirmed a colleague was told',
  data_request_step: 'Ticked a request step',
  interview_scheduled: 'Booked an interview',
  question_pack_generated: 'Generated question pack',
  question_pack_edited: 'Edited question pack',
  question_pack_shared: 'Shared question pack',
  question_swapped: 'Swapped question',
  core_questions_saved: 'Saved core questions',
  scorecard_saved: 'Saved scorecard draft',
  evaluation_submitted: 'Submitted scores',
  summary_generated: 'Generated AI summary',
  summary_edited: 'Edited AI summary',
  summary_approved: 'Approved a summary',
  summary_discarded: 'Discarded AI summary',
  decision_recorded: 'Recorded a decision',
  message_draft_removed: 'Removed an unsent message draft',
  cv_removed: 'Removed an uploaded CV',
  comparison_exported: 'Exported comparison',
  template_created: 'Created template',
  template_updated: 'Edited template',
  message_drafted: 'Drafted message',
  message_rewritten: 'Rewrote message',
  message_approved: 'Approved message',
  message_sent: 'Confirmed a message was passed on',
  data_request_created: 'Logged data request',
  data_request_completed: 'Completed data request',
  data_exported: 'Exported candidate data',
  data_deleted: 'Deleted candidate data',
  consent_withdrawn: 'Recorded consent withdrawal',
  retention_deleted: 'Deleted data (retention)',
  retention_deletion: 'Deleted data (retention)',
  report_exported: 'Exported report',
  report_scheduled: 'Scheduled report',
  report_downloaded: 'Downloaded report',
  audit_exported: 'Exported audit log',
  validation_recorded: 'Ran ranking validation',
  thresholds_updated: 'Edited validation thresholds',
};

/**
 * The database also notes every table write as a bare INSERT, UPDATE or DELETE.
 * Those rows say nothing about who or what, so screens and exports leave them
 * out. They stay in the table. Use with .not('action', 'in', RAW_ACTIONS).
 */
export const RAW_ACTIONS = '("INSERT","UPDATE","DELETE")';

/** Recorded without a person because the app saves them by itself during an upload. */
const AUTOMATIC_ACTIONS = ['application_submitted', 'cv_registered', 'application_status_updated'];

const SIGN_IN_ACTIONS = ['user_signed_in', 'user_signed_out', 'password_set'];

const SIGNED_IN_AS: Record<string, string> = {
  hr: 'HR',
  interviewer: 'Interviewer',
  hiring_manager: 'Hiring manager',
  management: 'Management',
};

/** A sign-in whose account no longer exists: not a real login worth listing. */
export function isOrphanSignIn(row: AuditRowLike): boolean {
  return !row.user_id && SIGN_IN_ACTIONS.includes(row.action);
}

/** Who to name when an entry has no person on it. */
export function unnamedActor(row: AuditRowLike): 'System' | 'Former user' {
  const actor = row.details?.actor;

  return actor === 'rules' || actor === 'system' || AUTOMATIC_ACTIONS.includes(row.action) ? 'System' : 'Former user';
}

const CONSENT_SOURCE_TEXT: Record<string, string> = {
  job_advert_form: 'Job advert form',
  email_reply: 'Email reply',
  agency: 'Agency',
  phone_call: 'Verbal',
  email_sent: 'Email sent',
};

/** Screen 34: some actions read better with the count or the kind in the label. */
export function actionLabelFor(row: AuditRowLike): string {
  const d = row.details ?? {};

  if (row.action === 'candidates_shortlisted' && typeof d.count === 'number') return `Shortlisted ${d.count} candidate${d.count === 1 ? '' : 's'}`;
  if (row.action === 'message_sent' && str(d.kind) === 'offer') return 'Confirmed an offer was passed on';

  return actionLabel(row.action);
}

const STAGE_TEXT: Record<string, string> = {
  applied: 'Applied',
  screened: 'Screened',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  manager_review: 'Manager review',
  offer: 'Offer',
  hired: 'Hired',
  closed: 'Closed',
};

const DECISION_TEXT: Record<string, string> = {
  hire: 'Hire',
  on_hold: 'Hold',
  do_not_hire: 'Do not progress',
};

export function actionLabel(action: string): string {
  return LABELS[action] ?? action.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
}

export function actionCategory(action: string): string {
  for (const [category, actions] of Object.entries(ACTION_CATEGORIES)) {
    if (actions.includes(action)) return category;
  }

  return 'other';
}

export function isAiActor(row: AuditRowLike): boolean {
  return !row.user_id && row.details?.actor === 'ai_system';
}

export function eventId(id: string): string {
  return `evt_0x${id.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : typeof value === 'number' ? String(value) : null;
}

/** One-line detail for the table ("v3 · GraphQL moved to nice-to-have"). */
export function auditDetail(row: AuditRowLike, ctx: AuditContext): string {
  const d = row.details ?? {};
  const positionId = str(d.position_id) ?? (row.entity_type === 'position' ? row.entity_id : null);
  const position = positionId ? ctx.positions.get(positionId) : undefined;
  const candidate =
    (row.entity_type === 'application' && row.entity_id ? ctx.candidates.get(row.entity_id) : undefined) ??
    str(d.candidate_code) ??
    str(d.cv_code);

  switch (row.action) {
    case 'skills_edited':
      return [d.to_version ? `v${d.to_version}` : null, str(d.change)].filter(Boolean).join(' · ') || position?.title || '';
    case 'skills_approved':
      return `v${d.version ?? '?'} · screening unlocked${position ? ` · ${position.title}` : ''}`;
    case 'skills_generated':
      return `v${d.version ?? '?'} · ${d.count ?? 0} skills${position ? ` · ${position.title}` : ''}`;
    case 'stage_changed':
      return `${candidate ?? 'Candidate'} · ${STAGE_TEXT[String(d.from_stage)] ?? d.from_stage} → ${STAGE_TEXT[String(d.to_stage)] ?? d.to_stage}`;
    case 'hidden_text_neutralised':
      return `${str(d.cv_code) ?? 'CV'} · ${d.hidden_words ?? 0} words ignored`;
    case 'cv_uploaded':
      return `${candidate ?? 'CV'} · ${str(d.file_name) ?? ''}`.trim();
    case 'candidates_shortlisted':
      return `${d.count ?? 0} candidate${d.count === 1 ? '' : 's'}${position ? ` · ${position.title}` : ''}`;
    case 'decision_recorded':
      return str(d.main_reason)
        ? `${str(d.main_reason)}${d.snapshot ? ', snapshot saved' : ''}`
        : `${candidate ?? 'Candidate'} · ${DECISION_TEXT[String(d.decision)] ?? d.decision}`;
    case 'notice_confirmed':
      return [CONSENT_SOURCE_TEXT[String(d.consent_source)], d.notice_version ? `notice v${d.notice_version}` : null].filter(Boolean).join(', ') || `${candidate ?? 'Candidate'}`;
    case 'cv_processed':
      return d.score !== null && d.score !== undefined
        ? `${d.score} of 100${d.requirements_version ? `, skills list v${d.requirements_version}` : ''}`
        : `${candidate ?? 'CV'} · parsed`;
    case 'user_signed_in':
      return SIGNED_IN_AS[String(d.role)] ? `As ${SIGNED_IN_AS[String(d.role)]}` : '';
    case 'cv_registered':
      return /pdf/i.test(String(d.file_type)) ? 'PDF file' : /word|docx/i.test(String(d.file_type)) ? 'Word file' : '';
    case 'data_request_completed':
    case 'data_deleted':
    case 'data_copy_exported':
      return str(d.reference) ?? str(d.reference_code) ?? '';
    case 'report_downloaded':
      return str(d.filename) ?? '';
    case 'report_scheduled':
      return str(d.format)?.toUpperCase() ?? '';
    case 'audit_exported':
      return [str(d.format)?.toUpperCase(), typeof d.rows === 'number' ? `${d.rows} entr${d.rows === 1 ? 'y' : 'ies'}` : null].filter(Boolean).join(' · ');
    case 'application_status_updated':
      return str(d.new_status) ? String(d.new_status).replace(/_/g, ' ') : '';
    case 'identity_revealed':
      return str(d.reason) ?? '';
    case 'cv_corrected':
      return Array.isArray(d.changes) && d.changes.length
        ? (d.changes as unknown[]).map(c => (typeof c === 'string' ? c : str((c as Record<string, unknown>)?.text) ?? str((c as Record<string, unknown>)?.field) ?? '')).filter(Boolean).slice(0, 2).join('; ')
        : '';
    case 'retention_extended':
      return `${d.months ?? '?'} more months`;
    case 'retention_hold':
      return str(d.reason) ?? '';
    case 'data_request_step':
      return str(d.step) ?? '';
    case 'summary_approved':
      if (typeof d.total === 'number' && typeof d.max_total === 'number') return `${d.total} of ${d.max_total}`;
      return d.edit_count ? `edited ${d.edit_count}` : '';
    case 'summary_edited':
      return `${candidate ?? 'Candidate'}${d.edit_count ? ` · edited ${d.edit_count}` : ''}`;
    case 'question_pack_generated':
      return `${candidate ?? 'Candidate'} · draft`;
    case 'message_sent':
      if (str(d.approved_by_name)) return `Approved by ${str(d.approved_by_name)}`;
      return `${candidate ?? 'Candidate'} · ${str(d.subject) ?? ''}`.replace(/ · $/, '');
    case 'message_approved':
      return `${candidate ?? 'Candidate'} · ${str(d.template) ?? str(d.subject) ?? ''}`.replace(/ · $/, '');
    case 'role_changed':
      return `${str(d.target_name) ?? 'User'} · ${str(d.from_role) ?? '?'} → ${str(d.to_role) ?? '?'}`;
    case 'user_invited':
      return `${str(d.email) ?? ''} · ${str(d.role) ?? ''}`;
    case 'report_exported':
      return `${Array.isArray(d.reports) ? d.reports.length : 0} reports · ${str(d.format) ?? ''}`.toUpperCase().replace('REPORTS', 'reports');
    case 'validation_recorded':
      return `ρ ${d.spearman ?? '—'} · ${position?.title ?? ''}`.trim();
    default:
      return [candidate, position?.title].filter(Boolean).join(' · ');
  }
}

/** Change lines for the event detail panel. */
export function auditChanges(row: AuditRowLike): { op: '+' | '-' | '~'; text: string }[] {
  const d = row.details ?? {};

  if (Array.isArray(d.changes)) {
    return (d.changes as { op?: string; text?: string }[])
      .filter(c => typeof c?.text === 'string')
      .map(c => ({ op: c.op === '-' ? '-' : c.op === '+' ? '+' : '~', text: String(c.text) }));
  }

  if (row.action === 'stage_changed') {
    return [
      { op: '-', text: `stage: ${d.from_stage}` },
      { op: '+', text: `stage: ${d.to_stage}` },
    ];
  }

  if (row.action === 'role_changed') {
    return [
      { op: '-', text: `role: ${d.from_role}` },
      { op: '+', text: `role: ${d.to_role}` },
    ];
  }

  return [];
}

/** Extra key/value facts for the detail panel. */
export function auditFacts(row: AuditRowLike): { label: string; value: string }[] {
  const d = row.details ?? {};
  const facts: { label: string; value: string }[] = [];

  if (d.from_version && d.to_version) facts.push({ label: 'Version', value: `v${d.from_version} → v${d.to_version}` });
  else if (d.version) facts.push({ label: 'Version', value: `v${d.version}` });

  if (d.rescored !== undefined) facts.push({ label: 'Triggered re-score', value: `${d.rescored} CVs` });
  if (d.reason) facts.push({ label: 'Reason', value: String(d.reason) });
  if (d.rationale) facts.push({ label: 'Rationale', value: String(d.rationale) });
  if (d.score !== undefined && d.score !== null) facts.push({ label: 'Score', value: String(d.score) });
  if (d.hidden_words !== undefined) facts.push({ label: 'Hidden words', value: String(d.hidden_words) });
  if (d.notice_version) facts.push({ label: 'Notice version', value: `v${d.notice_version}` });
  if (d.note) facts.push({ label: 'Note', value: String(d.note) });
  if (d.format) facts.push({ label: 'Format', value: String(d.format).toUpperCase() });

  return facts;
}
