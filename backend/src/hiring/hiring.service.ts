import { Injectable, BadRequestException, ConflictException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { MessagesService } from '../messages/messages.service';
import { AccessService, ApplicationRow, PositionRow } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, initials, isTestAccount, isUuid, requireRole, ROLE_LABELS } from '../common/roles';
import { stageLabel } from '../common/stages';
import { ProfilesService } from '../intake/profiles.service';
import { InterviewsService, noteText, shortCriterion } from '../interviews/interviews.service';
import { findPersonalCharacteristics, describeFlags } from '../common/content-safety';

const DECISIONS = ['hire', 'on_hold', 'do_not_hire'] as const;
const DECISION_LABELS: Record<string, string> = { hire: 'Hire', on_hold: 'Hold', do_not_hire: 'Do not progress' };
const COMPARE_STAGES = ['shortlisted', 'interview', 'manager_review', 'offer', 'hired'];
const MIN_RATIONALE = 10;
export const MAIN_REASONS = ['Best interview score', 'Strongest project', 'Best fit for the team'];

/** Alphabetical by surname: a neutral order that does not nudge towards the top score. */
function bySurname(a: string, b: string) {
  const last = (n: string) => n.trim().split(/\s+/).slice(-1)[0] ?? n;
  return last(a).localeCompare(last(b)) || a.localeCompare(b);
}

/** The hires that still stand: a later decision on the same application replaces an earlier one. */
function currentHires<T extends { application_id: string; decision: string; created_at: string }>(decisions: T[]): T[] {
  const latest = new Map<string, T>();

  for (const d of [...decisions].sort((a, b) => a.created_at.localeCompare(b.created_at))) latest.set(d.application_id, d);

  return [...latest.values()].filter(d => d.decision === 'hire').sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** HM-01 / HM-02: compare shortlisted candidates and record decisions. */
@Injectable()
export class HiringService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly profiles: ProfilesService,
    private readonly interviews: InterviewsService,
    private readonly messages: MessagesService,
  ) {}

  private async managerPositions(user: AuthUser): Promise<PositionRow[]> {
    const ids = await this.access.assignedPositionIds(user.id, 'hiring_manager');

    return (await this.access.getPositions(ids)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  /** Only interviewers' score sheets count here; other accounts and test accounts are left out. */
  private async fromInterviewers<T extends { interviewer_id: string }>(rows: T[]): Promise<T[]> {
    const people = await this.access.getProfileNames(rows.map(r => r.interviewer_id));

    return rows.filter(r => {
      const person = people.get(r.interviewer_id);

      return person?.role === 'interviewer' && !isTestAccount(person.full_name);
    });
  }

  private async decisions(applicationIds: string[]) {
    return this.access.selectIn<{
      id: string;
      application_id: string;
      decided_by: string | null;
      decision: string;
      reason: string;
      share_with_hr: boolean;
      created_at: string;
    }>(
      applicationIds,
      part =>
        this.access
          .admin()
          .from('hiring_decisions')
          .select('id, application_id, decided_by, decision, reason, share_with_hr, created_at')
          .in('application_id', part) as never,
      'Unable to load decisions',
    );
  }

  async shortlists(user: AuthUser) {
    requireRole(user, 'hiring_manager');

    const positions = await this.managerPositions(user);
    const applications = (await this.access.applicationsForPositions(positions.map(p => p.id))).filter(
      a => COMPARE_STAGES.includes(a.stage) && !a.consent_withdrawn_at,
    );
    const candidates = await this.access.candidatesForApplications(applications);
    const snapshots = await this.profiles.snapshots(applications, positions);
    const decisions = await this.decisions(applications.map(a => a.id));
    const evaluations = await this.access.selectIn<{ id: string; application_id: string }>(
      applications.map(a => a.id),
      part => this.access.admin().from('interview_evaluations').select('id, application_id').in('application_id', part) as never,
      'Unable to load evaluations',
    );

    return positions.map(position => ({
      id: position.id,
      title: position.title,
      reference: position.reference,
      department: position.department,
      candidates: applications
        .filter(a => a.position_id === position.id)
        .map(a => {
          const candidate = candidates.get(a.id);
          const latest = decisions.filter(d => d.application_id === a.id).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];

          return {
            application_id: a.id,
            code: candidate?.code ?? 'C-????',
            name: candidate?.full_name ?? 'Candidate',
            initials: initials(candidate?.full_name),
            stage: a.stage,
            stage_label: stageLabel(a.stage),
            score: snapshots.get(a.id)?.score?.score ?? null,
            interviews: evaluations.filter(e => e.application_id === a.id).length,
            decision: latest ? { decision: latest.decision, label: DECISION_LABELS[latest.decision], at: latest.created_at } : null,
          };
        })
        .sort((x, y) => (y.score ?? -1) - (x.score ?? -1)),
    }));
  }

  private async candidateColumn(application: ApplicationRow, position: PositionRow, criteria: { id: string; name: string }[]) {
    const admin = this.access.admin();
    const [candidate, requirements, { data: allEvaluations }] = await Promise.all([
      this.access.candidateForApplication(application),
      position.status === 'approved' ? this.access.getApprovedRequirements(position.id) : Promise.resolve([]),
      admin.from('interview_evaluations').select('id, interviewer_id, submitted_at').eq('application_id', application.id),
    ]);
    const evaluations = await this.fromInterviewers(allEvaluations ?? []);
    const snapshotPromise = this.profiles
      .snapshots([application], [position], new Map([[position.id, requirements]]))
      .then(map => map.get(application.id));
    const evalIds = evaluations.map(e => e.id);
    const scoresPromise = this.access.selectIn<{ evaluation_id: string; criterion_id: string; score: number; note: string }>(
      evalIds,
      part => admin.from('interview_scores').select('evaluation_id, criterion_id, score, note').in('evaluation_id', part) as never,
      'Unable to load scores',
    );
    const summariesPromise = this.access.selectIn<{
      evaluation_id: string;
      status: string;
      overall_impression: string;
      strengths: string[];
      concerns: string[];
    }>(
      evalIds,
      part =>
        admin
          .from('interview_summaries')
          .select('evaluation_id, status, overall_impression, strengths, concerns')
          .in('evaluation_id', part) as never,
      'Unable to load summaries',
    );
    const [snapshot, scores, summaries] = await Promise.all([snapshotPromise, scoresPromise, summariesPromise]);
    const approved = summaries.filter(s => s.status === 'approved');

    const ordered = [...evaluations].sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''));
    const perCriterion = criteria.map(c => {
      const values = scores.filter(s => s.criterion_id === c.id).map(s => s.score);
      // One score per interviewer, in the same order as the interviewer list.
      const byInterviewer = ordered.map(e => scores.find(s => s.evaluation_id === e.id && s.criterion_id === c.id)?.score ?? null);

      return {
        criterion_id: c.id,
        criterion: shortCriterion(c.name),
        score: values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null,
        by_interviewer: byInterviewer,
        // HM-01: the interviewer's own words, opened from the score.
        notes_by_interviewer: ordered.map(e => noteText(scores.find(s => s.evaluation_id === e.id && s.criterion_id === c.id)?.note)),
      };
    });
    const interviewerNames = await this.access.getProfileNames(ordered.map(e => e.interviewer_id));
    const total = scores.reduce((sum, s) => sum + s.score, 0);
    const valid = perCriterion.map(p => p.score).filter((s): s is number => s !== null);
    const strip = (t: string) => t.replace(/^[^:]{1,30}:\s*/, '').trim();

    const met = requirements
      .filter(r => r.requirement_type === 'must_have')
      .filter(r => ['strong', 'met'].includes(snapshot?.results.find(x => x.requirement_id === r.id)?.strength ?? 'missing'))
      .map(r => r.skill_name);

    // HM-01: an interview someone started but has not sent is unfinished too.
    const { data: drafts } = await admin.from('interview_scorecard_drafts').select('interviewer_id').eq('application_id', application.id);
    const waiting = await this.fromInterviewers(drafts ?? []);
    const unfinished = !evaluations.length || waiting.some(d => !evaluations.some(e => e.interviewer_id === d.interviewer_id));

    let summaryStatus: string;

    if (evaluations.length === 0) summaryStatus = 'not_interviewed';
    else if (approved.length === evaluations.length) summaryStatus = 'approved';
    else if (approved.length > 0) summaryStatus = 'partly_approved';
    else if (summaries.length > 0) summaryStatus = 'awaiting_approval';
    else summaryStatus = 'not_written';

    const latestInterview = [...(evaluations ?? [])].sort((a, b) => (b.submitted_at ?? '').localeCompare(a.submitted_at ?? ''))[0];

    return {
      application_id: application.id,
      code: candidate?.code ?? 'C-????',
      name: candidate?.full_name ?? 'Candidate',
      initials: initials(candidate?.full_name),
      stage: application.stage,
      stage_label: stageLabel(application.stage),
      interviewed_at: latestInterview?.submitted_at ?? null,
      interviewers: ordered.map(e => {
        const full = interviewerNames.get(e.interviewer_id)?.full_name ?? 'Interviewer';
        return { id: e.interviewer_id, name: full, initials: initials(full) };
      }),
      total,
      max_total: ordered.length * criteria.length * 5,
      ai_score: snapshot?.score?.score ?? null,
      scores: perCriterion,
      average: valid.length === criteria.length ? Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10 : null,
      interviews: evaluations?.length ?? 0,
      strengths: approved.flatMap(s => (s.strengths ?? []).map(strip)).slice(0, 4),
      concerns: approved.flatMap(s => (s.concerns ?? []).map(strip)).slice(0, 4),
      overall: approved.map(s => s.overall_impression).filter(Boolean),
      summary_status: summaryStatus,
      skill_evidence: met,
      cv_evidence: requirements.map(r => {
        const result = snapshot?.results.find(x => x.requirement_id === r.id);

        return { skill: r.skill_name, must: r.requirement_type === 'must_have', strength: result?.strength ?? 'missing', quote: result?.quote ?? null };
      }),
      unfinished,
      outdated_score: Boolean(snapshot?.needs_rescore),
      // Saved scores are enough to decide on; summaries are optional.
      incomplete: summaryStatus === 'not_interviewed',
    };
  }

  async compare(positionId: string, applicationIds: string[], user: AuthUser) {
    requireRole(user, 'hiring_manager', 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hiringManager: true, hrOwner: true });
    const all = (await this.access.applicationsForPositions([position.id])).filter(
      a => COMPARE_STAGES.includes(a.stage) && !a.consent_withdrawn_at,
    );
    const [candidates, snapshots, criteria] = await Promise.all([
      this.access.candidatesForApplications(all),
      this.profiles.snapshots(all, [position]),
      this.interviews.ensureCriteria(position.id),
    ]);

    let selected = applicationIds.filter(isUuid).filter(id => all.some(a => a.id === id));

    if (selected.length === 0) {
      const { data: evaluated } = await this.access
        .admin()
        .from('interview_evaluations')
        .select('application_id, interviewer_id')
        .in('application_id', all.map(a => a.id).length ? all.map(a => a.id) : ['00000000-0000-0000-0000-000000000000']);
      const interviewed = new Set((await this.fromInterviewers(evaluated ?? [])).map(e => e.application_id as string));

      // Interviewed people come first, then those at interview, then the best CV scores.
      const score = (id: string) => snapshots.get(id)?.score?.score ?? -1;
      const done = all.filter(a => interviewed.has(a.id)).length;

      // At least two, so there is always something to compare side by side.
      selected = [...all]
        .sort(
          (a, b) =>
            Number(interviewed.has(b.id)) - Number(interviewed.has(a.id)) ||
            Number(b.stage !== 'shortlisted') - Number(a.stage !== 'shortlisted') ||
            score(b.id) - score(a.id),
        )
        .slice(0, done ? Math.max(done, 2) : 3)
        .map(a => a.id);
    }

    selected = selected.slice(0, 4);

    const columns = (await Promise.all(selected.map(id => this.candidateColumn(all.find(a => a.id === id)!, position, criteria)))).sort((a, b) =>
      bySurname(a.name, b.name),
    );
    const chosen = currentHires(await this.decisions(all.map(a => a.id))).flatMap(d => {
      const application = all.find(a => a.id === d.application_id);
      if (!application) return [];

      return [
        {
          application_id: application.id,
          name: candidates.get(application.id)?.full_name ?? 'Candidate',
          // Once someone has joined, they can no longer be removed here.
          can_remove: application.stage !== 'hired',
          at_offer_stage: application.stage === 'offer',
        },
      ];
    });

    return {
      position: { id: position.id, title: position.title, reference: position.reference },
      criteria: criteria.map(c => ({ id: c.id, name: shortCriterion(c.name) })),
      columns,
      chosen,
      available: all.map(a => ({
        application_id: a.id,
        name: candidates.get(a.id)?.full_name ?? 'Candidate',
        code: candidates.get(a.id)?.code ?? 'C-????',
        stage_label: stageLabel(a.stage),
      })),
    };
  }

  async exportComparison(positionId: string, applicationIds: string[], user: AuthUser): Promise<{ fileName: string; csv: string }> {
    const data = await this.compare(positionId, applicationIds, user);
    const escape = (value: unknown) => {
      const text = String(value ?? '').replace(/^([=+\-@\t\r])/, "'$1");

      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const header = ['', ...data.columns.map(c => `${c.name} (${c.code})`)];
    const rows: unknown[][] = [
      ['AI match score', ...data.columns.map(c => c.ai_score ?? '')],
      ...data.criteria.map(cr => [cr.name, ...data.columns.map(c => c.scores.find(s => s.criterion_id === cr.id)?.score ?? '')]),
      ['Average', ...data.columns.map(c => c.average ?? 'incomplete')],
      ['Strengths', ...data.columns.map(c => c.strengths.join('; '))],
      ['Concerns', ...data.columns.map(c => c.concerns.join('; '))],
      ['Summary status', ...data.columns.map(c => c.summary_status.replace(/_/g, ' '))],
      ['Skill evidence', ...data.columns.map(c => c.skill_evidence.join('; '))],
    ];
    const csv = '﻿' + [header, ...rows].map(r => r.map(escape).join(',')).join('\n');

    await this.audit.log(user.id, 'comparison_exported', 'position', positionId, {
      position_id: positionId,
      candidates: data.columns.length,
    });

    return { fileName: `comparison-${data.position.reference ?? data.position.id}.csv`, csv };
  }

  async decisionForm(applicationId: string, user: AuthUser) {
    requireRole(user, 'hiring_manager');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hiringManager: true });
    const candidate = await this.access.candidateForApplication(application);
    const decisions = await this.decisions(
      (await this.access.applicationsForPositions([position.id])).map(a => a.id),
    );
    const names = await this.access.getProfileNames(decisions.map(d => d.decided_by));
    const appIds = [...new Set(decisions.map(d => d.application_id))];
    const apps = (await this.access.applicationsForPositions([position.id])).filter(a => appIds.includes(a.id));
    const records = await this.access.candidatesForApplications(apps);
    const own = decisions.filter(d => d.application_id === application.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

    return {
      application_id: application.id,
      candidate: { code: candidate?.code ?? 'C-????', name: candidate?.full_name ?? 'Candidate', initials: initials(candidate?.full_name) },
      position: { id: position.id, title: position.title, reference: position.reference },
      stage: application.stage,
      stage_label: stageLabel(application.stage),
      can_decide: ['interview', 'manager_review', 'offer'].includes(application.stage) && own?.decision !== 'hire' && own?.decision !== 'do_not_hire',
      current: own ? { decision: own.decision, label: DECISION_LABELS[own.decision], reason: own.reason, at: own.created_at } : null,
      min_rationale: MIN_RATIONALE,
      user: { name: user.full_name, role: ROLE_LABELS[user.role] },
      log: decisions
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 12)
        .map(d => ({
          id: d.id,
          candidate: records.get(d.application_id)?.full_name ?? 'Candidate',
          decision: d.decision,
          label: DECISION_LABELS[d.decision],
          by: names.get(d.decided_by ?? '')?.full_name ?? 'Unknown',
          at: d.created_at,
        })),
    };
  }

  async decide(
    applicationId: string,
    body: { decision?: unknown; rationale?: unknown; share_with_hr?: unknown; main_reason?: unknown; snapshot?: unknown },
    user: AuthUser,
  ) {
    requireRole(user, 'hiring_manager');
    const mainReason = typeof body.main_reason === 'string' && MAIN_REASONS.includes(body.main_reason) ? body.main_reason : null;

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hiringManager: true });

    if (!DECISIONS.includes(body.decision as (typeof DECISIONS)[number])) {
      throw new BadRequestException('Choose Hire, Hold or Do not progress');
    }

    const rationale = typeof body.rationale === 'string' ? body.rationale.trim() : '';

    if (rationale.length < MIN_RATIONALE) {
      throw new BadRequestException(`The rationale is required (at least ${MIN_RATIONALE} characters)`);
    }

    if (rationale.length > 3000) throw new BadRequestException('Keep the rationale under 3000 characters');

    const flags = findPersonalCharacteristics(rationale);

    if (flags.length) {
      throw new BadRequestException(`Base the decision on evidence only. Remove: ${describeFlags(flags)}`);
    }

    if (!['interview', 'manager_review', 'offer'].includes(application.stage)) {
      throw new BadRequestException('Decisions are recorded after the interview stage');
    }

    const existing = (await this.decisions([application.id])).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

    if (existing && existing.decision !== 'on_hold') {
      throw new ConflictException(`A final decision (${DECISION_LABELS[existing.decision]}) is already recorded`);
    }

    const candidate = await this.access.candidateForApplication(application);
    const positionApplications = await this.access.applicationsForPositions([position.id]);

    const shareWithHr = body.share_with_hr !== false;
    const { data, error } = await this.access
      .admin()
      .from('hiring_decisions')
      .insert([
        {
          application_id: application.id,
          decided_by: user.id,
          decision: body.decision,
          // The stored reason keeps the main reason with the manager's own words.
          reason: mainReason ? `${mainReason}. ${rationale}` : rationale,
          share_with_hr: shareWithHr,
          main_reason: mainReason,
          snapshot: await this.snapshot(application, position, body.snapshot, user),
        },
      ])
      .select('id, application_id, created_at');
    const recorded = data?.[0];

    if (error || !recorded) this.access.fail('Unable to record the decision');

    await this.audit.log(user.id, 'decision_recorded', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      decision: body.decision,
      main_reason: mainReason ?? null,
      snapshot: true,
      rationale: body.share_with_hr === false ? '(not shared with HR)' : rationale,
      basis: 'scores + summary + evidence',
    });

    // The new choice must not keep a "not chosen" draft from the earlier decision.
    if (body.decision === 'hire') await this.messages.discardUnsent(application.id, 'not_chosen', user.id).catch(() => undefined);

    // Tell HR: draft the offer, and a respectful message for the other finalists.
    if (body.decision === 'hire') {
      const hr = position.created_by;
      await this.messages.autoDraft(application.id, 'offer', hr).catch(() => undefined);

      // Someone already at the offer stage may have had an offer: HR contacts them, no automatic draft.
      const picked = new Set(currentHires(await this.decisions(positionApplications.map(a => a.id))).map(d => d.application_id));
      const others = positionApplications.filter(
        a => a.id !== application.id && !picked.has(a.id) && ['interview', 'manager_review'].includes(a.stage) && !a.consent_withdrawn_at,
      );

      for (const other of others) await this.messages.autoDraft(other.id, 'not_chosen', hr).catch(() => undefined);
    }

    return {
      message: `Decision recorded: ${DECISION_LABELS[body.decision as string]}. HR has been notified to send the outcome message.`,
      recorded: { decided_by: user.full_name, role: ROLE_LABELS[user.role], time: recorded.created_at, basis: 'scores + summary + evidence' },
    };
  }

  /** Takes someone off the chosen list. The earlier choice stays in the history. */
  async removeChoice(applicationId: string, user: AuthUser) {
    requireRole(user, 'hiring_manager');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hiringManager: true });
    const latest = (await this.decisions([application.id])).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

    if (latest?.decision !== 'hire') throw new ConflictException('This candidate is not on the chosen list. Reload the comparison');
    if (application.stage === 'hired') throw new ConflictException('This candidate has already been hired, so they cannot be removed');

    const { error } = await this.access
      .admin()
      .from('hiring_decisions')
      .insert([
        {
          application_id: application.id,
          decided_by: user.id,
          decision: 'on_hold',
          reason: 'Removed from the chosen list by the hiring manager.',
          share_with_hr: latest.share_with_hr,
          main_reason: null,
          snapshot: null,
        },
      ])
      .select('id');

    if (error) this.access.fail('Unable to remove the choice', error);

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'decision_recorded', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      decision: 'on_hold',
    });
    await this.messages.discardUnsent(application.id, 'offer', user.id).catch(() => undefined);

    // With nobody chosen any more, unsent "not chosen" drafts no longer make sense.
    const positionApplications = await this.access.applicationsForPositions([position.id]);
    const decisions = await this.decisions(positionApplications.map(a => a.id));

    if (!currentHires(decisions).length) {
      const rejected = new Set(decisions.filter(d => d.decision === 'do_not_hire').map(d => d.application_id));
      const others = positionApplications.filter(a => ['interview', 'manager_review'].includes(a.stage) && !rejected.has(a.id));

      for (const other of others) await this.messages.discardUnsent(other.id, 'not_chosen', user.id).catch(() => undefined);
    }

    return { message: 'Removed from the chosen list' };
  }

  /** HM-02: what the manager was looking at when they decided, stored with the decision. */
  private async snapshot(application: ApplicationRow, position: PositionRow, viewed: unknown, user: AuthUser) {
    const compared = Array.isArray((viewed as { compared?: unknown })?.compared)
      ? ((viewed as { compared: unknown[] }).compared.filter(x => typeof x === 'string' && isUuid(x)) as string[]).slice(0, 4)
      : [application.id];
    const ids = compared.includes(application.id) ? compared : [application.id, ...compared];
    const data = await this.compare(position.id, ids, user).catch(() => null);

    return {
      taken_at: new Date().toISOString(),
      requirements_version: position.requirements_version ?? null,
      list_version: position.requirements_version ?? null,
      candidates: (data?.columns ?? []).map(c => ({
        application_id: c.application_id,
        code: c.code,
        cv_score: c.ai_score,
        interview_total: c.total,
        interview_max: c.max_total,
        scores: c.scores.map(s => ({ criterion: s.criterion, by_interviewer: s.by_interviewer })),
        strengths: c.strengths,
        concerns: c.concerns,
        summary_status: c.summary_status,
      })),
    };
  }

  /** Screen 22: positions waiting for the manager, with the funnel and finalists. */
  async overview(user: AuthUser) {
    requireRole(user, 'hiring_manager');

    const positions = await this.managerPositions(user);
    const applications = (await this.access.applicationsForPositions(positions.map(p => p.id))).filter(a => !a.consent_withdrawn_at);
    const appIds = applications.map(a => a.id);
    const admin = this.access.admin();
    const [candidates, evaluations, decisions, owners] = await Promise.all([
      this.access.candidatesForApplications(applications),
      this.access
        .selectIn<{ id: string; application_id: string; interviewer_id: string }>(
          appIds,
          part => admin.from('interview_evaluations').select('id, application_id, interviewer_id').in('application_id', part) as never,
          'Unable to load evaluations',
        )
        .then(rows => this.fromInterviewers(rows)),
      this.decisions(appIds),
      this.access.getProfileNames(positions.map(p => p.created_by)),
    ]);
    const scores = await this.access.selectIn<{ evaluation_id: string; score: number }>(
      evaluations.map(e => e.id),
      part => admin.from('interview_scores').select('evaluation_id, score').in('evaluation_id', part) as never,
      'Unable to load scores',
    );
    const now = Date.now();
    const SHORTLIST = ['shortlisted', 'interview', 'manager_review', 'offer', 'hired'];

    const rows = positions
      .filter(p => p.status === 'approved')
      .map(position => {
        const apps = applications.filter(a => a.position_id === position.id);
        const evals = (id: string) => evaluations.filter(e => e.application_id === id);
        const interviewed = apps.filter(a => evals(a.id).length > 0);
        const shortlisted = apps.filter(a => SHORTLIST.includes(a.stage) || evals(a.id).length > 0);
        const waitingScore = apps.filter(
          a => ['interview', 'shortlisted'].includes(a.stage) && a.interview_at && Date.parse(a.interview_at) <= now && evals(a.id).length === 0,
        );
        const upcoming = apps.filter(a => a.interview_at && Date.parse(a.interview_at) > now && evals(a.id).length === 0);
        const hires = currentHires(decisions.filter(d => apps.some(a => a.id === d.application_id)));
        const finalists = interviewed
          .filter(a => ['interview', 'manager_review', 'offer', 'hired'].includes(a.stage))
          .map(a => {
            const name = candidates.get(a.id)?.full_name ?? 'Candidate';
            const ids = new Set(evals(a.id).map(e => e.id));
            const own = scores.filter(s => ids.has(s.evaluation_id));
            return {
              application_id: a.id,
              name,
              initials: initials(name),
              stage_label: stageLabel(a.stage),
              total: own.reduce((sum, s) => sum + s.score, 0),
              max_total: ids.size * 25,
            };
          })
          .sort((a, b) => bySurname(a.name, b.name));
        const toScore = waitingScore.length;
        const ready = !hires.length && finalists.length > 0 && toScore === 0 && upcoming.length === 0;

        let status: string;
        let progress: number;

        if (hires.length) {
          const names = hires.map(h => candidates.get(h.application_id)?.full_name ?? 'candidate').reverse();
          status = `Chosen: ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}`;
          progress = 100;
        } else if (ready) {
          status = 'Ready to decide';
          progress = 100;
        } else if (shortlisted.length === 0) {
          status = `${owners.get(position.created_by)?.full_name ?? 'HR'} is shortlisting`;
          progress = 20;
        } else if (toScore > 0) {
          status = `${toScore} interview${toScore === 1 ? '' : 's'} still to score`;
          progress = 40 + Math.round((40 * interviewed.length) / Math.max(1, interviewed.length + toScore));
        } else if (upcoming.length > 0) {
          status = `${upcoming.length} interview${upcoming.length === 1 ? '' : 's'} still to happen`;
          progress = 40 + Math.round((40 * interviewed.length) / Math.max(1, interviewed.length + upcoming.length));
        } else {
          status = 'Interviews being booked';
          progress = 35;
        }

        return {
          id: position.id,
          title: position.title,
          ready,
          decided: hires.length > 0,
          status,
          progress,
          funnel: {
            cvs: apps.length,
            shortlisted: shortlisted.length,
            interviewed: interviewed.length,
            for_you: finalists.length,
          },
          finalists,
        };
      });

    return { positions: rows };
  }

  /** Export the comparison as a PDF and log it. */
  async exportComparisonPdf(positionId: string, applicationIds: string[], user: AuthUser): Promise<{ fileName: string; pdf: Buffer }> {
    const data = await this.compare(positionId, applicationIds, user);
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40 });
    const chunks: Buffer[] = [];

    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.font('Helvetica-Bold').fontSize(18).text(`Compare candidates: ${data.position.title}`);
    doc.font('Helvetica').fontSize(10).fillColor('#555').text(`Exported ${new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' })}. Shown in alphabetical order. The AI does not recommend anyone.`);
    doc.moveDown(1).fillColor('#000');

    const left = 40;
    const labelW = 150;
    const colW = (doc.page.width - 80 - labelW) / Math.max(1, data.columns.length);
    const row = (label: string, values: string[], bold = false) => {
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(9.5).text(label, left, y, { width: labelW - 8 });
      let h = doc.y - y;
      values.forEach((v, i) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).text(v || '-', left + labelW + i * colW, y, { width: colW - 10 });
        h = Math.max(h, doc.y - y);
      });
      doc.y = y + h + 6;
      doc.moveTo(left, doc.y - 3).lineTo(doc.page.width - 40, doc.y - 3).strokeColor('#ddd').stroke();
    };

    row('Candidate', data.columns.map(c => `${c.name} (${c.code})`), true);
    row('CV score', data.columns.map(c => (c.ai_score === null ? '-' : String(c.ai_score))));
    row('Interviewers', data.columns.map(c => c.interviewers.map(i => i.name).join(', ')));
    for (const criterion of data.criteria) {
      row(
        criterion.name,
        data.columns.map(c => {
          const s = c.scores.find(x => x.criterion_id === criterion.id);
          const values = (s?.by_interviewer ?? []).map(v => (v === null ? '-' : String(v))).join(' / ');
          return values;
        }),
      );
    }
    row('Total', data.columns.map(c => `${c.total} of ${c.max_total}`), true);
    row('Strengths', data.columns.map(c => c.strengths.join(' ')));
    row('Concerns', data.columns.map(c => c.concerns.join(' ')));
    doc.end();

    await this.audit.log(user.id, 'comparison_exported', 'position', positionId, {
      position_id: positionId,
      candidates: data.columns.length,
      format: 'pdf',
    });

    return { fileName: `comparison-${(data.position.reference ?? data.position.title).replace(/[^\w-]+/g, '-')}.pdf`, pdf: await done };
  }

  /** HR view of decisions waiting for an outcome message. */
  async decisionsForHr(user: AuthUser) {
    requireRole(user, 'hr');

    const ids = await this.access.ownedPositionIds(user.id);
    const applications = await this.access.applicationsForPositions(ids);
    const decisions = await this.decisions(applications.map(a => a.id));
    const names = await this.access.getProfileNames(decisions.map(d => d.decided_by));

    return decisions.map(d => ({
      application_id: d.application_id,
      decision: d.decision,
      label: DECISION_LABELS[d.decision],
      rationale: d.share_with_hr ? d.reason : null,
      by: names.get(d.decided_by ?? '')?.full_name ?? 'Unknown',
      at: d.created_at,
    }));
  }
}
