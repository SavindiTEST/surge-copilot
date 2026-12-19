import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { AccessService, ApplicationRow } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { SettingsService } from '../common/settings.service';
import { ProfilesService } from '../intake/profiles.service';
import { AuthUser, initials, requireRole, isTestAccount } from '../common/roles';
import {
  isStage,
  POST_SHORTLIST_STAGES,
  Stage,
  STAGE_LABELS,
  STAGE_TRANSITIONS,
} from '../common/stages';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Screen 26: the reasons HR picks from when closing. */
export const CLOSE_REASON_LABELS = ['Not shortlisted after review', 'Candidate withdrew', 'Position filled', 'Consent withdrawn'];

// Keeps Sprint 1.1's `status` column meaningful for the old screens.
function legacyStatus(from: Stage, to: Stage, current: string): string {
  if (to === 'shortlisted') return 'shortlisted';
  if (to === 'screened') return 'under_review';
  if (to === 'applied') return 'applied';
  if (to === 'closed' && (from === 'applied' || from === 'screened')) return 'not_shortlisted';

  return current;
}

/** HR-07: pipeline stages, kanban and stage history. */
@Injectable()
export class PipelineService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly profiles: ProfilesService,
  ) {}

  async recordHistory(
    applicationId: string,
    fromStage: Stage | null,
    toStage: Stage,
    reason: string | null,
    userId: string | null,
  ): Promise<void> {
    const { error } = await this.access.admin().from('application_stage_history').insert({
      application_id: applicationId,
      from_stage: fromStage,
      to_stage: toStage,
      reason,
      changed_by: userId,
    });

    if (error) this.access.fail('Unable to record the stage change');
  }

  async board(positionId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true });
    const admin = this.access.admin();
    const applications = await this.access.applicationsForPositions([positionId]);
    const ids = applications.map(a => a.id);
    const [candidates, snapshots, history, evaluations, decisions] = await Promise.all([
      this.access.candidatesForApplications(applications),
      this.profiles.snapshots(applications, [position]),
      this.access.selectIn<{ application_id: string; to_stage: Stage; changed_at: string }>(
        ids,
        part => admin.from('application_stage_history').select('application_id, to_stage, changed_at').in('application_id', part) as never,
        'Unable to load stage history',
      ),
      this.access.selectIn<{ id: string; application_id: string }>(
        ids,
        part => admin.from('interview_evaluations').select('id, application_id').in('application_id', part) as never,
        'Unable to load evaluations',
      ),
      this.access.selectIn<{ application_id: string; decision: string; decided_by: string | null; created_at: string }>(
        ids,
        part => admin.from('hiring_decisions').select('application_id, decision, decided_by, created_at').in('application_id', part) as never,
        'Unable to load decisions',
      ),
    ]);
    const scores = await this.access.selectIn<{ evaluation_id: string; score: number }>(
      evaluations.map(e => e.id),
      part => admin.from('interview_scores').select('evaluation_id, score').in('evaluation_id', part) as never,
      'Unable to load scores',
    );
    const deciders = await this.access.getProfileNames(decisions.map(d => d.decided_by));
    const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });

    const statusFor = (a: ApplicationRow): { text: string; tone: 'n' | 'a' | 'g' | 'r' } => {
      const snap = snapshots.get(a.id);
      const evals = evaluations.filter(e => e.application_id === a.id);
      const decision = decisions.filter(d => d.application_id === a.id).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];

      if (a.stage === 'closed') return { text: a.consent_withdrawn_at ? 'Withdrew consent' : a.closed_reason || 'Closed', tone: 'n' };
      if (a.stage === 'hired') return { text: `Hired ${day(a.stage_updated_at)}`, tone: 'g' };
      if (decision?.decision === 'hire') return { text: `Chosen by ${deciders.get(decision.decided_by ?? '')?.full_name ?? 'the hiring manager'}`, tone: 'g' };
      if (a.stage === 'applied') return a.notice_accepted_at ? { text: 'Consent confirmed', tone: 'n' } : { text: 'Consent pending', tone: 'a' };
      if (snap?.scan?.flagged && snap.scan.status !== 'clear' && ['applied', 'screened'].includes(a.stage)) return { text: 'Hidden text flagged', tone: 'a' };
      // HR-13: warn when a candidate being considered was scored with an older list.
      if (snap?.needs_rescore) return { text: 'Score out of date', tone: 'a' };
      if (a.stage === 'screened') return { text: snap?.score?.score != null ? `Score ${snap.score.score}` : 'Being read', tone: 'n' };
      if (evals.length) {
        const ids = new Set(evals.map(e => e.id));
        const own = scores.filter(x => ids.has(x.evaluation_id));
        return { text: `Interview ${own.reduce((t, x) => t + x.score, 0)} of ${ids.size * 25}`, tone: 'n' };
      }
      if (a.interview_at) return { text: `Interview ${day(a.interview_at)}`, tone: 'n' };
      if (a.stage === 'shortlisted') {
        const when = history.filter(h => h.application_id === a.id && h.to_stage === 'shortlisted').sort((x, y) => y.changed_at.localeCompare(x.changed_at))[0];
        return { text: `Shortlisted ${day(when?.changed_at ?? a.stage_updated_at)}`, tone: 'n' };
      }
      return { text: snap?.score?.score != null ? `Score ${snap.score.score}` : STAGE_LABELS[a.stage], tone: 'n' };
    };

    const BOARD: { key: Stage; label: string; stages: Stage[] }[] = [
      { key: 'applied', label: 'Applied', stages: ['applied'] },
      { key: 'screened', label: 'Screened', stages: ['screened'] },
      { key: 'shortlisted', label: 'Shortlisted', stages: ['shortlisted'] },
      { key: 'interview', label: 'Interview', stages: ['interview', 'manager_review'] },
      { key: 'offer', label: 'Offer', stages: ['offer'] },
      { key: 'hired', label: 'Hired', stages: ['hired'] },
      { key: 'closed', label: 'Closed', stages: ['closed'] },
    ];

    const columns = BOARD.map(col => ({
      stage: col.key,
      label: col.label,
      items: applications
        .filter(a => col.stages.includes(a.stage))
        .sort((a, b) => b.stage_updated_at.localeCompare(a.stage_updated_at))
        .map(a => {
          const candidate = candidates.get(a.id);
          const revealed = this.access.isRevealed(a) && !a.consent_withdrawn_at;
          const status = statusFor(a);

          return {
            application_id: a.id,
            code: candidate?.code ?? 'C-????',
            name: revealed ? candidate?.full_name ?? null : null,
            initials: revealed ? initials(candidate?.full_name) : null,
            stage: a.stage,
            status: status.text,
            tone: status.tone,
            chosen: decisions.filter(d => d.application_id === a.id).sort((x, y) => y.created_at.localeCompare(x.created_at))[0]?.decision === 'hire',
            allowed: STAGE_TRANSITIONS[a.stage].map(to => (to === 'manager_review' ? 'interview' : to)).filter((v, i, all) => all.indexOf(v) === i),
          };
        }),
    }));

    const owned = await this.access.getPositions(await this.access.ownedPositionIds(user.id));
    const counts = await this.access.applicationsForPositions(owned.map(p => p.id));

    return {
      position: { id: position.id, title: position.title, reference: position.reference },
      positions: owned
        .filter(p => p.status !== 'draft')
        .map(p => ({ id: p.id, title: p.title, count: counts.filter(a => a.position_id === p.id).length })),
      columns,
      close_reasons: CLOSE_REASON_LABELS,
    };
  }

  /** Screen 27: everything about one candidate. */
  async record(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const admin = this.access.admin();
    const candidate = await this.access.candidateForApplication(application);
    const revealed = this.access.isRevealed(application) && !application.consent_withdrawn_at;
    const all = await this.access.applicationsForPositions([position.id]);
    const snapshots = await this.profiles.snapshots(all, [position]);
    const ranked = all
      .map(a => ({ id: a.id, score: snapshots.get(a.id)?.score?.score ?? null }))
      .filter(r => r.score !== null)
      .sort((a, b) => (b.score as number) - (a.score as number));
    const rank = ranked.findIndex(r => r.id === application.id) + 1;
    const cvScore = snapshots.get(application.id)?.score?.score ?? null;

    const [{ data: history }, { data: evaluations }, { data: decisions }, { data: messages }, { data: documents }, { data: requests }, { data: bookings }] = await Promise.all([
      admin.from('application_stage_history').select('from_stage, to_stage, reason, changed_by, changed_at').eq('application_id', application.id),
      admin.from('interview_evaluations').select('id, interviewer_id, submitted_at').eq('application_id', application.id),
      admin.from('hiring_decisions').select('decision, decided_by, main_reason, reason, created_at').eq('application_id', application.id),
      admin.from('outcome_messages').select('subject, kind, status, approved_by, sent_at').eq('application_id', application.id).eq('status', 'sent'),
      admin.from('cv_documents').select('processed_at, uploaded_at').eq('application_id', application.id),
      admin.from('data_requests').select('id, status, request_type').eq('application_id', application.id),
      admin.from('audit_logs').select('user_id, created_at, action').eq('entity_id', application.id).in('action', ['interview_booked', 'interview_scheduled']),
    ]);
    const evalIds = (evaluations ?? []).map(e => e.id);
    const [{ data: summaries }, { data: scoreRows }] = evalIds.length
      ? await Promise.all([
          admin.from('interview_summaries').select('evaluation_id, status, approved_at').in('evaluation_id', evalIds),
          admin.from('interview_scores').select('evaluation_id, score').in('evaluation_id', evalIds),
        ])
      : [{ data: [] }, { data: [] }];
    const names = await this.access.getProfileNames([
      ...(history ?? []).map(h => h.changed_by),
      ...(evaluations ?? []).map(e => e.interviewer_id),
      ...(decisions ?? []).map(d => d.decided_by),
      ...(messages ?? []).map(m => m.approved_by),
      ...(bookings ?? []).map(b => b.user_id),
    ]);
    const who = (id: string | null | undefined) => names.get(id ?? '')?.full_name ?? 'HR';

    type Event = { icon: string; title: string; detail: string; at: string };
    const events: Event[] = [];

    if (application.notice_accepted_at) {
      const source = (application.consent_source ?? 'job_advert_form').replace(/_/g, ' ');
      events.push({ icon: 'shield', title: 'Consent confirmed', detail: `${source.charAt(0).toUpperCase()}${source.slice(1)}, notice ${application.notice_version ?? 'v1'}`, at: application.notice_accepted_at });
    }
    const processed = (documents ?? []).map(d => d.processed_at ?? d.uploaded_at).filter(Boolean).sort()[0];
    if (processed && cvScore !== null) {
      events.push({ icon: 'sparkle', title: 'CV read and scored by AI', detail: `${cvScore} of 100, ranked ${rank} of ${ranked.length}`, at: processed });
    }
    for (const h of history ?? []) {
      if (!h.from_stage) continue;
      const to = h.to_stage as Stage;
      events.push({
        icon: to === 'closed' ? 'archive' : to === 'shortlisted' ? 'personAdd' : 'arrowRight',
        title: to === 'shortlisted' ? `Shortlisted by ${who(h.changed_by)}` : `Moved to ${STAGE_LABELS[to]} by ${who(h.changed_by)}`,
        detail: h.reason ?? `From ${STAGE_LABELS[h.from_stage as Stage]}`,
        at: h.changed_at,
      });
    }
    for (const b of bookings ?? []) events.push({ icon: 'calendar', title: `Interview booked by ${who(b.user_id)}`, detail: 'Name opened to HR', at: b.created_at });
    for (const e of evaluations ?? []) {
      const summary = (summaries ?? []).find(x => x.evaluation_id === e.id);
      const total = (scoreRows ?? []).filter(x => x.evaluation_id === e.id).reduce((t, x) => t + (x.score as number), 0);
      if (summary?.status === 'approved') events.push({ icon: 'verified', title: `Summary approved by ${who(e.interviewer_id)}`, detail: `${total} of 25`, at: summary.approved_at ?? e.submitted_at });
      else if (e.submitted_at) events.push({ icon: 'edit', title: `Scored by ${who(e.interviewer_id)}`, detail: `${total} of 25`, at: e.submitted_at });
    }
    for (const d of decisions ?? []) {
      events.push({
        icon: 'gavel',
        title: d.decision === 'hire' ? `Chosen by ${who(d.decided_by)}` : `${d.decision === 'on_hold' ? 'Put on hold' : 'Not progressed'} by ${who(d.decided_by)}`,
        detail: d.main_reason ?? String(d.reason).slice(0, 80),
        at: d.created_at,
      });
    }
    for (const m of messages ?? []) events.push({ icon: 'mail', title: `Candidate told by ${who(m.approved_by)}`, detail: m.subject, at: m.sent_at });

    const totals = (evaluations ?? []).map(e => (scoreRows ?? []).filter(x => x.evaluation_id === e.id).reduce((t, x) => t + (x.score as number), 0));
    const steps: Stage[] = ['applied', 'screened', 'shortlisted', 'interview', 'offer', 'hired'];
    const at = application.stage === 'manager_review' ? 'interview' : application.stage;
    const reached = (history ?? []).map(h => h.to_stage as Stage);
    const NEXT: Partial<Record<Stage, Stage>> = { applied: 'screened', screened: 'shortlisted', shortlisted: 'interview', interview: 'offer', manager_review: 'offer', offer: 'hired' };
    const next = NEXT[application.stage] ?? null;
    const open = (requests ?? []).filter(r => r.status !== 'completed');

    return {
      application_id: application.id,
      candidate: {
        code: candidate?.code ?? 'C-????',
        name: revealed ? candidate?.full_name ?? null : null,
        initials: revealed ? initials(candidate?.full_name) : null,
        email: revealed ? candidate?.email ?? null : null,
      },
      position: { id: position.id, title: position.title },
      stage: application.stage,
      stage_label: STAGE_LABELS[application.stage],
      closed_reason: application.closed_reason,
      steps: steps.map((s, i) => ({
        stage: s,
        label: STAGE_LABELS[s],
        state: at === 'closed' ? (reached.includes(s) || s === 'applied' ? 'done' : 'todo') : s === at ? 'current' : steps.indexOf(at as Stage) > i ? 'done' : 'todo',
      })),
      next: next ? { stage: next, label: STAGE_LABELS[next] } : null,
      history: events.filter(e => e.at).sort((a, b) => b.at.localeCompare(a.at)),
      scores: {
        cv: cvScore,
        interview: totals.length ? totals.reduce((a, b) => a + b, 0) : null,
        interview_max: totals.length * 25,
        list_version: snapshots.get(application.id)?.profile?.requirements_version ?? null,
      },
      data: {
        consent: application.consent_withdrawn_at ? 'withdrawn' : application.notice_accepted_at ? 'confirmed' : 'pending',
        notice_version: application.notice_version,
        kept_for: `${await this.settings.retentionMonths()} months after the position closes`,
        delete_on: application.retention_until,
        hold: application.retention_hold,
        months_total: (await this.settings.retentionMonths()) + (application.retention_extended_months ?? 0),
        open_requests: open.length,
      },
    };
  }

  async stageOf(applicationId: string, user: AuthUser): Promise<Stage> {
    requireRole(user, 'hr');

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });

    return application.stage;
  }

  async moveStage(
    applicationId: string,
    toStage: unknown,
    reason: unknown,
    user: AuthUser,
  ) {
    requireRole(user, 'hr');

    if (!isStage(toStage)) {
      throw new BadRequestException('Choose a valid stage');
    }

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });

    return this.applyMove(application, toStage, reason, user);
  }

  /**
   * HR changed their mind: a shortlisted candidate goes back to the ones waiting
   * to be picked. Only possible before the interview stage.
   */
  async removeFromShortlist(application: ApplicationRow, user: AuthUser) {
    if (application.stage !== 'shortlisted') {
      throw new BadRequestException(`This candidate is in ${STAGE_LABELS[application.stage]}, so they cannot be removed from the shortlist here`);
    }

    const now = new Date().toISOString();
    const { data, error } = await this.access
      .admin()
      .from('applications')
      .update({ stage: 'screened', status: 'under_review', stage_updated_at: now, updated_at: now, interview_at: null, interviewer_id: null })
      .eq('id', application.id)
      .eq('stage', 'shortlisted')
      .select('id')
      .maybeSingle();

    if (error) this.access.fail('Unable to update the stage');

    if (!data) {
      throw new ConflictException('This candidate was moved by someone else. Refresh and try again.');
    }

    await this.recordHistory(application.id, 'shortlisted', 'screened', 'Removed from the shortlist', user.id);

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'stage_changed', 'application', application.id, {
      position_id: application.position_id,
      candidate_code: candidate?.code,
      from_stage: 'shortlisted',
      to_stage: 'screened',
      reason: 'Removed from the shortlist',
    });

    return { message: 'Removed from the shortlist' };
  }

  async applyMove(application: ApplicationRow, toStage: Stage, reason: unknown, user: AuthUser) {
    const fromStage = application.stage;

    if (fromStage === toStage) {
      throw new BadRequestException(`Already in ${STAGE_LABELS[toStage]}`);
    }

    if (!STAGE_TRANSITIONS[fromStage].includes(toStage)) {
      const allowed = STAGE_TRANSITIONS[fromStage].map(s => STAGE_LABELS[s]).join(', ') || 'none';

      throw new BadRequestException(
        `Invalid stage move: ${STAGE_LABELS[fromStage]} → ${STAGE_LABELS[toStage]}. Allowed next stages: ${allowed}`,
      );
    }

    const cleanReason = typeof reason === 'string' ? reason.trim() : '';

    if (toStage === 'closed' && cleanReason.length < 5) {
      throw new BadRequestException('A reason (at least 5 characters) is required when closing');
    }

    if (cleanReason.length > 500) {
      throw new BadRequestException('Reason must be 500 characters or fewer');
    }

    if (
      POST_SHORTLIST_STAGES.includes(toStage) &&
      (!application.ai_consent || !application.notice_accepted_at || application.consent_withdrawn_at)
    ) {
      throw new BadRequestException(
        'Only candidates whose AI-use notice is confirmed (and not withdrawn) can be shortlisted',
      );
    }

    const now = new Date().toISOString();
    const update: Record<string, unknown> = {
      stage: toStage,
      stage_updated_at: now,
      updated_at: now,
      status: legacyStatus(fromStage, toStage, application.status),
      closed_reason: toStage === 'closed' ? cleanReason : null,
    };

    if (toStage === 'shortlisted' && !application.identity_revealed_at) {
      update.identity_revealed_at = now;
    }

    const { data, error } = await this.access
      .admin()
      .from('applications')
      .update(update)
      .eq('id', application.id)
      .eq('stage', fromStage)
      .select('id')
      .maybeSingle();

    if (error) this.access.fail('Unable to update the stage');

    if (!data) {
      throw new ConflictException('This candidate was moved by someone else. Refresh and try again.');
    }

    await this.recordHistory(application.id, fromStage, toStage, cleanReason || null, user.id);

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'stage_changed', 'application', application.id, {
      position_id: application.position_id,
      candidate_code: candidate?.code,
      from_stage: fromStage,
      to_stage: toStage,
      reason: cleanReason || null,
    });

    // Screen 34: opening a name is its own entry in the audit log.
    if (update.identity_revealed_at) {
      await this.audit.log(user.id, 'identity_revealed', 'application', application.id, {
        position_id: application.position_id,
        candidate_code: candidate?.code,
        reason: 'After shortlisting',
      });
    }

    return {
      message: `Moved to ${STAGE_LABELS[toStage]}`,
      application_id: application.id,
      from_stage: fromStage,
      to_stage: toStage,
      changed_by: user.full_name,
      changed_at: now,
    };
  }

  async setInterviewTime(applicationId: string, value: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    let interviewAt: string | null = null;

    if (value !== null && value !== '' && value !== undefined) {
      const parsed = typeof value === 'string' ? Date.parse(value) : NaN;

      if (!Number.isFinite(parsed)) throw new BadRequestException('Choose a valid date and time');

      interviewAt = new Date(parsed).toISOString();
    }

    const { error } = await this.access
      .admin()
      .from('applications')
      .update({ interview_at: interviewAt, updated_at: new Date().toISOString() })
      .eq('id', application.id);

    if (error) this.access.fail('Unable to save the interview time');

    await this.audit.log(user.id, 'interview_scheduled', 'application', application.id, {
      position_id: application.position_id,
      interview_at: interviewAt,
    });

    return { application_id: application.id, interview_at: interviewAt };
  }

  // -------------------------------------------------------------------
  // Screen 17: book an interview
  // -------------------------------------------------------------------
  /** The first day shown: `day`, or today in the UK. A weekend moves on to Monday. */
  private firstDay(day?: unknown): Date {
    const given = typeof day === 'string' && Number.isFinite(Date.parse(day)) ? new Date(day).toISOString() : null;
    const date = given?.slice(0, 10) ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const d = new Date(`${date}T00:00:00Z`);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }

  private static SLOTS = ['09:00', '10:00', '11:30', '14:00', '15:30'];

  /** A UK clock time on a date: GMT in winter, BST (UTC+1) from the last Sunday of March to the last Sunday of October. */
  private static ukTime(date: string, hhmm: string): Date {
    const utc = new Date(`${date}T${hhmm}:00Z`);
    const y = utc.getUTCFullYear();
    const lastSunday = (month: number) => {
      const d = new Date(Date.UTC(y, month + 1, 0));
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      return d.getTime();
    };
    const bst = utc.getTime() >= lastSunday(2) + 3600e3 && utc.getTime() < lastSunday(9) + 3600e3;
    return new Date(utc.getTime() - (bst ? 3600e3 : 0));
  }

  /** Ten working days starting today: what the interviewer can fill in. */
  private openDates(): string[] {
    const start = this.firstDay().getTime();

    return Array.from({ length: 14 }, (_, i) => new Date(start + i * DAY_MS))
      .filter(d => d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
      .map(d => d.toISOString().slice(0, 10));
  }

  private dayName(date: string) {
    const d = new Date(`${date}T00:00:00Z`);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

    return {
      date,
      label: date === today ? 'Today' : d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }),
      day: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    };
  }

  /** The ticked times as "person date time", or null while the table has not been created. */
  private async sharedTimes(interviewerIds: string[], from: string, to: string): Promise<Set<string> | null> {
    const { data, error } = await this.access
      .admin()
      .from('interviewer_availability')
      .select('interviewer_id, day, slot')
      .in('interviewer_id', interviewerIds)
      .gte('day', from)
      .lte('day', to);

    if (error) {
      if (['42P01', 'PGRST205'].includes(error.code)) return null;
      this.access.fail('Unable to load free times', error);
    }

    return new Set((data ?? []).map(r => `${r.interviewer_id} ${r.day} ${r.slot}`));
  }

  /** The interviewer's own page: what is ticked, what is booked, and what they ticked a week earlier. */
  async myAvailability(user: AuthUser) {
    requireRole(user, 'interviewer');

    const dates = this.openDates();
    const weekBefore = (date: string) => new Date(Date.parse(date) - 7 * DAY_MS).toISOString().slice(0, 10);
    const shared = await this.sharedTimes([user.id], weekBefore(dates[0]), dates[dates.length - 1]);
    const { data: booked } = await this.access
      .admin()
      .from('applications')
      .select('interview_at')
      .eq('interviewer_id', user.id)
      .gte('interview_at', `${dates[0]}T00:00:00.000Z`)
      .lte('interview_at', `${dates[dates.length - 1]}T23:59:59.999Z`);
    const now = Date.now();
    const ticked = (date: string, time: string) => shared?.has(`${user.id} ${date} ${time}`) ?? false;

    return {
      ready: shared !== null,
      days: dates.map(date => ({
        ...this.dayName(date),
        last_week: PipelineService.SLOTS.filter(time => ticked(weekBefore(date), time)),
        times: PipelineService.SLOTS.map(time => {
          const at = PipelineService.ukTime(date, time).getTime();

          return {
            time,
            on: ticked(date, time),
            past: at <= now,
            booked: (booked ?? []).some(b => Math.abs(Date.parse(b.interview_at) - at) < 45 * 60e3),
          };
        }),
      })),
    };
  }

  async saveAvailability(body: { days?: unknown }, user: AuthUser) {
    requireRole(user, 'interviewer');

    const dates = this.openDates();

    if (!Array.isArray(body.days)) throw new BadRequestException('Nothing to save');

    const wanted = new Map<string, string[]>();

    for (const d of body.days as { date?: unknown; times?: unknown }[]) {
      if (typeof d?.date !== 'string' || !dates.includes(d.date) || !Array.isArray(d.times) || d.times.some(t => !PipelineService.SLOTS.includes(t as string))) {
        throw new BadRequestException('Reload the page and try again');
      }

      wanted.set(d.date, d.times as string[]);
    }

    const shared = await this.sharedTimes([user.id], dates[0], dates[dates.length - 1]);

    if (!shared) throw new BadRequestException('Free times are not set up in the database yet');

    const add: { interviewer_id: string; day: string; slot: string }[] = [];
    const remove: { day: string; slots: string[] }[] = [];
    const now = Date.now();

    for (const [day, times] of wanted) {
      // Times that have passed are left as they were.
      const open = PipelineService.SLOTS.filter(time => PipelineService.ukTime(day, time).getTime() > now);
      const had = (time: string) => shared.has(`${user.id} ${day} ${time}`);
      const gone = open.filter(time => had(time) && !times.includes(time));

      add.push(...open.filter(time => !had(time) && times.includes(time)).map(slot => ({ interviewer_id: user.id, day, slot })));
      if (gone.length) remove.push({ day, slots: gone });
    }

    if (add.length) {
      const { error } = await this.access.admin().from('interviewer_availability').insert(add);
      if (error) this.access.fail('Unable to save your availability', error);
    }

    for (const { day, slots } of remove) {
      const { error } = await this.access.admin().from('interviewer_availability').delete().eq('interviewer_id', user.id).eq('day', day).in('slot', slots);
      if (error) this.access.fail('Unable to save your availability', error);
    }

    return { message: 'Your availability is saved' };
  }

  /** Interviewers and their free 45-minute slots for five working days, starting today. */
  async availability(applicationId: string, week: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const { data: staff, error: staffError } = await this.access
      .admin()
      .from('profiles')
      .select('id, full_name, role')
      .eq('role', 'interviewer');
    if (staffError) this.access.fail('Unable to load interviewers', staffError);
    const people = (staff ?? []).filter(p => !isTestAccount(p.full_name));
    const start = this.firstDay(week);
    const end = new Date(start.getTime() + 7 * 864e5);
    const { data: booked } = await this.access
      .admin()
      .from('applications')
      .select('id, interviewer_id, interview_at')
      .gte('interview_at', start.toISOString())
      .lt('interview_at', end.toISOString());
    const now = Date.now();
    // Seven calendar days from a weekday always hold exactly five working days.
    const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 864e5)).filter(
      d => d.getUTCDay() !== 0 && d.getUTCDay() !== 6,
    );
    const dates = days.map(d => d.toISOString().slice(0, 10));
    const shared = await this.sharedTimes(people.map(p => p.id), dates[0], dates[dates.length - 1]);

    const candidate = await this.access.candidateForApplication(application);

    return {
      application_id: application.id,
      position: { id: position.id, title: position.title },
      week_start: start.toISOString().slice(0, 10),
      minutes: 45,
      current: application.interview_at
        ? {
            interviewer_id: application.interviewer_id ?? null,
            interview_at: application.interview_at,
            told: await this.wasTold(application.id, application.interview_at),
            invite: this.invitation(candidate?.full_name, position.title, application.interview_at),
          }
        : null,
      days: dates.map(date => this.dayName(date)),
      interviewers: people.map(p => {
        let shares = shared === null;
        const slots = dates.map(date =>
          PipelineService.SLOTS.map(time => {
            const at = PipelineService.ukTime(date, time);
            const clash = (booked ?? []).some(
              b => b.interviewer_id === p.id && b.id !== application.id && Math.abs(Date.parse(b.interview_at) - at.getTime()) < 45 * 60e3,
            );
            const past = at.getTime() <= now;
            const ticked = shared ? shared.has(`${p.id} ${date} ${time}`) : true;
            if (ticked && !past) shares = true;
            return { time, at: at.toISOString(), free: ticked && !clash && !past, booked: clash, past };
          }),
        );
        return {
          id: p.id,
          name: p.full_name,
          role: p.role,
          free: slots.flat().filter(s => s.free).length,
          has_times: shares,
          slots,
        };
      }),
    };
  }

  /** One action: book the slot, send the invite, move the card to Interview. */
  async book(applicationId: string, body: { interviewer_id?: unknown; interview_at?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const interviewerId = String(body.interviewer_id ?? '');
    const at = typeof body.interview_at === 'string' ? Date.parse(body.interview_at) : NaN;

    if (!Number.isFinite(at)) throw new BadRequestException('Pick a free time');
    if (at < Date.now()) throw new BadRequestException('Pick a time in the future');

    const { data: person } = await this.access
      .admin()
      .from('profiles')
      .select('id, full_name, role')
      .eq('id', interviewerId)
      .maybeSingle();

    if (!person || person.role !== 'interviewer') throw new BadRequestException('Choose who will interview');

    const { data: clash } = await this.access
      .admin()
      .from('applications')
      .select('id')
      .eq('interviewer_id', interviewerId)
      .gte('interview_at', new Date(at - 44 * 60e3).toISOString())
      .lte('interview_at', new Date(at + 44 * 60e3).toISOString())
      .neq('id', application.id);

    if (clash?.length) throw new BadRequestException(`${person.full_name} is busy then. Pick another time`);

    // Only a time the interviewer ticked, unless this is the booking they already have.
    const unchanged = application.interviewer_id === interviewerId && Date.parse(application.interview_at ?? '') === at;

    if (!unchanged) {
      const date = new Date(at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
      const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/London' });
      const shared = await this.sharedTimes([interviewerId], date, date);

      if (shared && !shared.has(`${interviewerId} ${date} ${time}`)) {
        throw new BadRequestException(`${person.full_name} is not available then. Pick another time`);
      }
    }

    // The interviewer must be on the position's panel to see the pack and score sheet.
    if (person.role === 'interviewer') {
      const { data: assigned } = await this.access
        .admin()
        .from('position_assignments')
        .select('user_id')
        .eq('position_id', position.id)
        .eq('user_id', interviewerId)
        .eq('assignment_role', 'interviewer');
      if (!assigned?.length) {
        await this.access
          .admin()
          .from('position_assignments')
          .insert({ position_id: position.id, user_id: interviewerId, assignment_role: 'interviewer', assigned_by: user.id });
      }
    }

    const interviewAt = new Date(at).toISOString();
    const { error } = await this.access
      .admin()
      .from('applications')
      .update({ interview_at: interviewAt, interviewer_id: interviewerId, updated_at: new Date().toISOString() })
      .eq('id', application.id);

    if (error) this.access.fail('Unable to book the interview');

    if (application.stage !== 'interview') {
      await this.applyMove({ ...application, interview_at: interviewAt }, 'interview', null, user);
    }

    const candidate = await this.access.candidateForApplication(application);
    const when = new Date(interviewAt).toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/London',
    });
    await this.audit.log(user.id, 'interview_booked', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      interviewer: person.full_name,
      interview_at: interviewAt,
    });

    return {
      message: 'Interview booked',
      interview_at: interviewAt,
      interviewer: person.full_name,
      // The wording for HR to pass on to the candidate.
      invite: this.invitation(candidate?.full_name, position.title, interviewAt),
    };
  }

  /** HR confirms they have told the candidate when the interview is. */
  async informed(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });

    if (!application.interview_at) throw new BadRequestException('Book the interview first');

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'candidate_informed', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      about: 'interview',
      interview_at: new Date(application.interview_at).toISOString(),
    });

    return { message: 'Recorded: the candidate has been told' };
  }

  private invitation(name: string | null | undefined, title: string, interviewAt: string) {
    const when = new Date(interviewAt).toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/London',
    });

    return [
      `Dear ${name ?? 'candidate'},`,
      '',
      `Thank you for applying for the ${title} role. We would like to invite you to a 45 minute video interview on ${when} (UK time).`,
      '',
      'A link to join will follow. Please tell us if this time does not suit you.',
      '',
      'With our best wishes,',
      'The Hiring Team',
    ].join('\n');
  }

  /** Whether HR has confirmed this interview time with the candidate. */
  private async wasTold(applicationId: string, interviewAt: string) {
    const { data } = await this.access
      .admin()
      .from('audit_logs')
      .select('details')
      .eq('entity_id', applicationId)
      .eq('action', 'candidate_informed');

    return (data ?? []).some(row => Date.parse(String((row.details as { interview_at?: string })?.interview_at)) === Date.parse(interviewAt));
  }

  async history(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr', 'hiring_manager');

    await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true, hiringManager: true });

    const { data, error } = await this.access
      .admin()
      .from('application_stage_history')
      .select('id, from_stage, to_stage, reason, changed_by, changed_at')
      .eq('application_id', applicationId)
      .order('changed_at', { ascending: false });

    if (error) this.access.fail('Unable to load stage history');

    const names = await this.access.getProfileNames((data ?? []).map(r => r.changed_by));

    return (data ?? []).map(row => ({
      ...row,
      from_label: row.from_stage ? STAGE_LABELS[row.from_stage as Stage] : null,
      to_label: STAGE_LABELS[row.to_stage as Stage],
      changed_by_name: row.changed_by ? names.get(row.changed_by)?.full_name ?? 'Unknown' : 'System',
    }));
  }
}
