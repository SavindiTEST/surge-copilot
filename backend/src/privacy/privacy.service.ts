import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { stageLabel } from '../common/stages';
import { DataDeletionService } from './data-deletion.service';
import { PipelineService } from '../pipeline/pipeline.service';

const TYPES = ['copy', 'deletion', 'withdrawal'];
const TYPE_LABELS: Record<string, string> = {
  copy: 'Copy of my data',
  deletion: 'Delete my data',
  withdrawal: 'Withdraw consent',
  retention_expiry: 'Retention period ended',
};
const DUE_DAYS = 30;

interface Step {
  key: string;
  title: string;
  sub: string;
  /** Doing this step changes or removes data, so it cannot be undone. */
  final?: boolean;
}

/** Screen 30: the checklist for each request type. "told" is always last and is done by closing. */
function stepsFor(type: string, interviews: number, extended = false): Step[] {
  const checked = { key: 'checked', title: 'Request checked', sub: 'Identity confirmed' };
  const told = { key: 'told', title: 'Candidate told', sub: 'You confirm they have been told' };

  if (type === 'deletion') {
    return [
      checked,
      { key: 'cv', title: 'CV and profile deleted', sub: 'Original file, parsed profile and scores', final: true },
      { key: 'notes', title: 'Interview notes deleted', sub: interviews ? 'Scorecards, notes and summaries' : 'No interview held', final: true },
      told,
    ];
  }

  if (type === 'withdrawal') {
    return [
      checked,
      { key: 'consent', title: 'Consent withdrawn', sub: 'CV removed from ranking and AI checks', final: true },
      ...(extended ? [{ key: 'cv', title: 'Extension cancelled and CV deleted', sub: 'They had agreed to longer keeping', final: true }] : []),
      { key: 'closed', title: 'Application closed', sub: 'Moved to Closed with the reason', final: true },
      told,
    ];
  }

  return [
    checked,
    { key: 'export', title: 'Copy of data prepared', sub: 'One file: CV, profile, scores, notes and messages' },
    { ...told, sub: 'You confirm they have the file' },
  ];
}

/** What HR tells the candidate when a request is done. */
function toldText(type: string, title: string | null | undefined): string {
  const role = title ? ` for the ${title} role` : '';
  const text =
    type === 'copy'
      ? `As you asked, here is a copy of the data we hold about your application${role}. It includes your CV, the profile we read from it, your scores, interview notes and the messages to you.`
      : type === 'withdrawal'
        ? `We have recorded that you withdrew your consent${role}. Your CV is no longer used for ranking or AI checks and your application is closed.`
        : `As you asked, we have deleted your CV, the profile we read from it, your scores and any interview notes${role}. We keep only an anonymous note that the request was completed.`;

  return ['Hello,', '', text, '', 'If you have any questions, please ask us.', '', 'With our best wishes,', 'The Hiring Team'].join('\n');
}

interface RequestRow {
  id: string;
  reference_code: string;
  application_id: string | null;
  position_id: string | null;
  request_type: string;
  status: string;
  source: string;
  notes: string | null;
  logged_by: string | null;
  completed_by: string | null;
  completed_at: string | null;
  outcome: string | null;
  created_at: string;
  checklist: Record<string, { at: string; by: string }> | null;
  candidate_code: string | null;
  candidate_label: string | null;
  notify_email: string | null;
  due_at: string | null;
}

/** "Rahul Ahmed" becomes "R. Ahmed". */
function shortName(name: string | null | undefined) {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];

  return `${parts[0][0]}. ${parts[parts.length - 1]}`;
}

/**
 * HR-12 / CAN-04: candidates have no HireLens account, so they contact HR
 * and HR logs and completes the request here. Every step is audit-logged.
 */
@Injectable()
export class PrivacyService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly deletion: DataDeletionService,
    private readonly pipeline: PipelineService,
  ) {}

  async list(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);
    const positions = new Map((await this.access.getPositions(positionIds)).map(p => [p.id, p]));
    const rows = (
      await this.access.selectIn<RequestRow>(
        positionIds,
        part => this.access.admin().from('data_requests').select('*').in('position_id', part) as never,
        'Unable to load data requests',
      )
    ).filter(r => r.request_type !== 'retention_expiry');
    const applications = await this.access.applicationsForPositions(positionIds);
    const candidates = await this.access.candidatesForApplications(applications);
    const names = await this.access.getProfileNames(rows.flatMap(r => [r.logged_by, r.completed_by]));
    const appIds = rows.map(r => r.application_id).filter((id): id is string => Boolean(id));
    const evaluations = await this.access.selectIn<{ application_id: string }>(
      appIds,
      part => this.access.admin().from('interview_evaluations').select('application_id').in('application_id', part) as never,
      'Unable to load interviews',
    );
    const interviewCount = (appId: string | null) => evaluations.filter(e => e.application_id === appId).length;

    const items = rows
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(r => {
        const candidate = r.application_id ? candidates.get(r.application_id) : undefined;
        const checklist = r.checklist ?? {};
        const extended = Boolean(applications.find(a => a.id === r.application_id)?.retention_extended_months) || Boolean(checklist.cv);
        const steps = stepsFor(r.request_type, interviewCount(r.application_id), extended).map(step => ({
          ...step,
          done: r.status === 'completed' || Boolean(checklist[step.key]),
          done_at: checklist[step.key]?.at ?? (r.status === 'completed' ? r.completed_at : null),
        }));
        const started = steps.some(step => step.done);
        const status = r.status === 'completed' ? 'done' : started ? 'in_progress' : 'new';

        return {
          id: r.id,
          reference: r.reference_code,
          application_id: r.application_id,
          code: candidate?.code ?? r.candidate_code ?? 'Deleted',
          label: r.request_type === 'deletion' && r.status === 'completed'
            ? 'Data deleted'
            : candidate
              ? shortName(candidate.full_name)
              : r.candidate_label ?? 'Data deleted',
          position: r.position_id ? positions.get(r.position_id)?.title ?? '' : '',
          type: r.request_type,
          type_label: TYPE_LABELS[r.request_type] ?? r.request_type,
          received: r.created_at,
          due: r.due_at ?? new Date(new Date(r.created_at).getTime() + DUE_DAYS * 864e5).toISOString(),
          status,
          source: r.source,
          notes: r.request_type === 'deletion' && r.status === 'completed' ? null : r.notes,
          logged_by: names.get(r.logged_by ?? '')?.full_name ?? (r.source === 'system' ? 'System' : null),
          completed_by: names.get(r.completed_by ?? '')?.full_name ?? null,
          completed_at: r.completed_at,
          outcome: r.outcome,
          steps,
          // Who to tell and what to say, while the request is open.
          contact: r.status === 'completed' ? null : r.notify_email ?? candidate?.email ?? null,
          told_text: r.status === 'completed' ? null : toldText(r.request_type, positions.get(r.position_id ?? '')?.title),
          can_close: r.status !== 'completed' && steps.filter(step => step.key !== 'told').every(step => step.done),
        };
      });

    const open = items.filter(i => i.status !== 'done').length;

    return {
      items,
      counts: { open, completed: items.length - open, all: items.length },
      types: TYPES.map(value => ({ value, label: TYPE_LABELS[value] })),
      candidates: applications
        .filter(a => candidates.has(a.id))
        .map(a => ({
          application_id: a.id,
          code: candidates.get(a.id)!.code,
          name: candidates.get(a.id)!.full_name,
          position: positions.get(a.position_id)?.title ?? '',
        }))
        .sort((a, b) => a.code.localeCompare(b.code)),
    };
  }

  async create(body: { application_id?: unknown; request_type?: unknown; notes?: unknown; received_on?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(body.application_id)) throw new BadRequestException('Choose the candidate');
    if (!TYPES.includes(String(body.request_type))) throw new BadRequestException('Choose the request type');

    const { application, position } = await this.access.assertApplicationAccess(body.application_id, user, { hrOwner: true });
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) : '';
    const reference = `DR-${randomBytes(3).toString('hex').toUpperCase()}`;
    const candidate = await this.access.candidateForApplication(application);
    let received = new Date();

    if (typeof body.received_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.received_on)) {
      const day = new Date(`${body.received_on}T12:00:00Z`);

      if (Number.isNaN(day.getTime()) || day.getTime() > Date.now() + 864e5) throw new BadRequestException('The received date cannot be in the future');

      received = day;
    }

    const { data: open } = await this.access
      .admin()
      .from('data_requests')
      .select('id')
      .eq('application_id', application.id)
      .eq('request_type', body.request_type)
      .eq('status', 'logged');

    if ((open ?? []).length) throw new ConflictException('This request is already open for this candidate');

    const { data, error } = await this.access
      .admin()
      .from('data_requests')
      .insert({
        reference_code: reference,
        application_id: application.id,
        position_id: position.id,
        request_type: body.request_type,
        status: 'logged',
        source: 'hr',
        notes: notes || null,
        logged_by: user.id,
        checklist: {},
        candidate_code: candidate?.code ?? null,
        candidate_label: shortName(candidate?.full_name),
        created_at: received.toISOString(),
        due_at: new Date(received.getTime() + DUE_DAYS * 864e5).toISOString(),
      })
      .select('id')
      .single();

    if (error || !data) this.access.fail('Unable to log the request');

    await this.audit.log(user.id, 'data_request_created', 'data_request', data.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      request_type: body.request_type,
      reference,
    });

    return { id: data.id, reference };
  }

  private async loadRequest(requestId: string, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(requestId)) throw new BadRequestException('Invalid request');

    const { data } = await this.access.admin().from('data_requests').select('*').eq('id', requestId).maybeSingle();

    if (!data) throw new NotFoundException('Request not found');
    if (!data.position_id) throw new NotFoundException('Request not found');

    await this.access.assertPositionAccess(data.position_id, user, { hrOwner: true });

    if (data.status === 'completed') throw new ConflictException('This request is already completed');

    return data as RequestRow & { position_id: string };
  }

  /** Before anything is removed, keep what is needed to tell the candidate and to read the entry later. */
  private async keepContact<T extends RequestRow>(request: T): Promise<T> {
    if (!request.application_id || (request.notify_email && request.candidate_code)) return request;

    const application = await this.access.getApplication(request.application_id).catch(() => null);
    const candidate = application ? await this.access.candidateForApplication(application) : null;
    const patch = {
      notify_email: request.notify_email ?? candidate?.email ?? null,
      candidate_code: request.candidate_code ?? candidate?.code ?? null,
      candidate_label: request.candidate_label ?? shortName(candidate?.full_name),
    };

    await this.access.admin().from('data_requests').update(patch).eq('id', request.id);

    return { ...request, ...patch };
  }

  /** HR-16: an extended CV gets the extra deletion step when its candidate withdraws. */
  private async wasExtended(request: RequestRow) {
    if (request.request_type !== 'withdrawal') return false;
    if (request.checklist?.cv) return true;
    if (!request.application_id) return false;

    return Boolean((await this.access.getApplication(request.application_id)).retention_extended_months);
  }

  /** Screen 30: tick (or untick) one step of the checklist. Steps that remove data run when ticked. */
  async step(requestId: string, body: { step?: unknown; done?: unknown }, user: AuthUser) {
    let request = await this.loadRequest(requestId, user);
    const steps = stepsFor(request.request_type, 1, await this.wasExtended(request));
    const step = steps.find(s => s.key === body.step);
    const done = body.done !== false;
    const checklist = { ...(request.checklist ?? {}) };

    if (!step || step.key === 'told') throw new BadRequestException('Choose a step on the checklist');

    if (!done) {
      if (step.final && checklist[step.key]) throw new ConflictException('This step changed data, so it cannot be undone');

      delete checklist[step.key];
      await this.access.admin().from('data_requests').update({ checklist }).eq('id', request.id);

      return { message: 'Step unticked' };
    }

    if (checklist[step.key]) return { message: 'Already done' };

    const index = steps.indexOf(step);

    if (step.final && steps.slice(0, index).some(s => !checklist[s.key])) {
      throw new BadRequestException(`Finish “${steps.slice(0, index).find(s => !checklist[s.key])!.title}” first`);
    }

    request = await this.keepContact(request);

    if (step.final) {
      if (!request.application_id) throw new BadRequestException('The candidate data no longer exists');

      const application = await this.access.getApplication(request.application_id);

      if (step.key === 'cv') {
        await this.deletion.deleteCvData(application.id);
        if (request.request_type === 'withdrawal') {
          await this.access.admin().from('applications').update({ retention_extended_months: 0, retention_proof: [] }).eq('id', application.id);
        }
      }
      if (step.key === 'notes') await this.deletion.deleteInterviewData(application.id);

      if (step.key === 'consent') {
        const now = new Date().toISOString();

        await this.access
          .admin()
          .from('applications')
          .update({ consent_withdrawn_at: now, ai_consent: false, updated_at: now })
          .eq('id', application.id);
        await this.audit.log(user.id, 'consent_withdrawn', 'application', application.id, { position_id: request.position_id });
      }

      if (step.key === 'closed' && !['closed', 'hired'].includes(application.stage)) {
        await this.pipeline.applyMove({ ...application, consent_withdrawn_at: null }, 'closed', 'Candidate withdrew consent', user);
      }
    }

    checklist[step.key] = { at: new Date().toISOString(), by: user.id };
    await this.access.admin().from('data_requests').update({ checklist }).eq('id', request.id);
    await this.audit.log(user.id, 'data_request_step', 'data_request', request.id, {
      position_id: request.position_id,
      reference: request.reference_code,
      step: step.title,
    });

    return { message: step.title };
  }

  async exportData(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const admin = this.access.admin();
    const candidate = await this.access.candidateForApplication(application);
    const { data: documents } = await admin
      .from('cv_documents')
      .select('id, file_name, uploaded_at, extracted_text')
      .eq('application_id', application.id);
    const docIds = (documents ?? []).map(d => d.id);
    const { data: profiles } = docIds.length
      ? await admin.from('parsed_profiles').select('id, skills, education, work_experience, certifications, years_experience, parsed_at').in('cv_document_id', docIds)
      : { data: [] };
    const { data: history } = await admin
      .from('application_stage_history')
      .select('from_stage, to_stage, reason, changed_at')
      .eq('application_id', application.id)
      .order('changed_at', { ascending: true });
    const { data: evaluations } = await admin.from('interview_evaluations').select('id, submitted_at').eq('application_id', application.id);
    const evalIds = (evaluations ?? []).map(e => e.id);
    const { data: scores } = evalIds.length
      ? await admin.from('interview_scores').select('criterion_id, score, note').in('evaluation_id', evalIds)
      : { data: [] };
    const { data: summaries } = evalIds.length
      ? await admin.from('interview_summaries').select('overall_impression, strengths, concerns, status').in('evaluation_id', evalIds).eq('status', 'approved')
      : { data: [] };
    const { data: decisions } = await admin.from('hiring_decisions').select('decision, reason, created_at').eq('application_id', application.id);
    const { data: messages } = await admin.from('outcome_messages').select('subject, status, sent_at').eq('application_id', application.id).eq('status', 'sent');

    await this.audit.log(user.id, 'data_exported', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
    });

    return {
      fileName: `candidate-data-${candidate?.code ?? application.id}.json`,
      json: JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          candidate: candidate ? { reference: candidate.code, name: candidate.full_name, email: candidate.email, phone: candidate.phone } : null,
          application: {
            position: position.title,
            stage: stageLabel(application.stage),
            applied_at: application.applied_at,
            ai_notice_version: application.notice_version,
            ai_notice_confirmed_at: application.notice_accepted_at,
            retention_until: application.retention_until,
          },
          cv_documents: (documents ?? []).map(d => ({ file_name: d.file_name, uploaded_at: d.uploaded_at, text: d.extracted_text })),
          extracted_profile: profiles ?? [],
          stage_history: history ?? [],
          interview_scores: scores ?? [],
          approved_interview_summaries: summaries ?? [],
          decisions: decisions ?? [],
          messages_sent: messages ?? [],
        },
        null,
        2,
      ),
    };
  }

  /** Screen 30: HR confirms the candidate was told, which closes the request and logs it anonymously. */
  async complete(requestId: string, body: { told?: unknown }, user: AuthUser) {
    if (body.told !== true) throw new BadRequestException('Confirm that you have told the candidate');

    let request = await this.loadRequest(requestId, user);
    const steps = stepsFor(request.request_type, 1, await this.wasExtended(request));
    const checklist = { ...(request.checklist ?? {}) };
    const missing = steps.find(s => s.key !== 'told' && !checklist[s.key]);

    if (missing) throw new BadRequestException(`Finish “${missing.title}” first`);

    request = await this.keepContact(request);

    if (request.request_type === 'deletion' && request.application_id) {
      await this.deletion.deleteApplicationData(request.application_id);
    }

    const outcome = {
      copy: 'Copy of the data given to the candidate.',
      withdrawal: 'Consent withdrawn. CV removed from ranking and the application closed.',
      deletion: 'CV, profile, scores and interview notes deleted.',
    }[request.request_type as 'copy'] ?? 'Completed';

    checklist.told = { at: new Date().toISOString(), by: user.id };

    await this.access
      .admin()
      .from('data_requests')
      .update({
        status: 'completed',
        completed_by: user.id,
        completed_at: new Date().toISOString(),
        outcome: `${outcome} HR confirmed the candidate was told.`,
        checklist,
        notify_email: null,
        ...(request.request_type === 'deletion' ? { candidate_label: null, notes: null, application_id: null } : {}),
      })
      .eq('id', request.id);

    // Anonymised: the action and reference, never the person.
    await this.audit.log(user.id, 'data_request_completed', 'data_request', request.id, {
      position_id: request.position_id,
      reference: request.reference_code,
      request_type: request.request_type,
    });

    return { message: 'Request closed. Your confirmation is recorded.' };
  }
}
