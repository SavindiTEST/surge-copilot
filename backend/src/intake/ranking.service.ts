import { Injectable, BadRequestException } from '@nestjs/common';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, initials, isUuid, requireRole } from '../common/roles';
import { stageLabel } from '../common/stages';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfilesService } from './profiles.service';

/**
 * HR-04 / HR-06: anonymised candidates ranked by evidence score. The AI
 * ranks; only HR can shortlist, and there is no reject action for AI.
 */
@Injectable()
export class RankingService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly profiles: ProfilesService,
    private readonly pipeline: PipelineService,
  ) {}

  async unshortlist(positionId: string, applicationId: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true });
    const application = (await this.access.applicationsForPositions([position.id])).find(a => a.id === applicationId);

    if (!application) throw new BadRequestException('That candidate does not belong to this position');

    return this.pipeline.removeFromShortlist(application, user);
  }

  async ranking(positionId: string, user: AuthUser) {
    const strongest = (
      snapshot: { results: { requirement_id: string; strength: string; quote: string | null }[] },
      ...groups: { id: string }[][]
    ) => {
      const order = ['strong', 'met', 'partial'];
      for (const level of order) {
        for (const group of groups) {
          for (const r of group) {
            const hit = snapshot.results.find(x => x.requirement_id === r.id && x.strength === level && x.quote);
            if (hit?.quote) {
              const q = hit.quote.replace(/\s+/g, ' ').trim();
              return q.length > 70 ? `${q.slice(0, 68).replace(/\s+\S*$/, '')}…` : q;
            }
          }
        }
      }
      return null;
    };

    requireRole(user, 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true });
    const requirements = position.status === 'approved' ? await this.access.getApprovedRequirements(position.id) : [];
    const applications = (await this.access.applicationsForPositions([position.id])).filter(
      a => a.stage !== 'closed' && !a.consent_withdrawn_at,
    );
    const candidates = await this.access.candidatesForApplications(applications);
    const snapshots = await this.profiles.snapshots(applications, [position], new Map([[position.id, requirements]]));

    const must = requirements.filter(r => r.requirement_type === 'must_have');
    const nice = requirements.filter(r => r.requirement_type === 'nice_to_have');
    const mustPoints = (snapshot: { results: { requirement_id: string; strength: string }[] }) =>
      must.filter(r => ['strong', 'met'].includes(snapshot.results.find(x => x.requirement_id === r.id)?.strength ?? 'missing')).length;

    const scored = applications
      .map(application => {
        const snapshot = snapshots.get(application.id)!;

        return { application, snapshot };
      })
      .filter(row => row.snapshot.score !== null)
      // Ties are ordered by must-have score, then upload time.
      .sort(
        (a, b) =>
          b.snapshot.score!.score - a.snapshot.score!.score ||
          mustPoints(b.snapshot) - mustPoints(a.snapshot) ||
          (a.snapshot.document?.uploaded_at ?? a.application.applied_at).localeCompare(
            b.snapshot.document?.uploaded_at ?? b.application.applied_at,
          ),
      );

    const rows = scored.map(({ application, snapshot }, index) => {
      const candidate = candidates.get(application.id);
      const revealed = this.access.isRevealed(application);
      const strengthOf = (id: string) => snapshot.results.find(r => r.requirement_id === id)?.strength ?? 'missing';

      return {
        application_id: application.id,
        rank: index + 1,
        code: candidate?.code ?? 'C-????',
        cv_code: candidate?.cv_code ?? null,
        revealed,
        name: revealed ? candidate?.full_name ?? null : null,
        initials: revealed ? initials(candidate?.full_name) : null,
        score: snapshot.score!.score,
        score_label: snapshot.score!.label,
        must: must.map(r => strengthOf(r.id)),
        nice: nice.map(r => strengthOf(r.id)),
        years_experience: snapshot.profile?.years_experience ?? null,
        flags: [
          ...(snapshot.scan?.flagged && snapshot.scan.status !== 'clear' ? ['hidden_text'] : []),
          ...(snapshot.needs_rescore ? ['outdated_score'] : []),
          ...(!application.notice_accepted_at ? ['notice_pending'] : []),
        ],
        evidence: strongest(snapshot, must, nice),
        hidden_text: Boolean(snapshot.scan?.flagged),
        list_version: snapshot.profile?.requirements_version ?? null,
        document_id: snapshot.document?.id ?? null,
        stage: application.stage,
        stage_label: stageLabel(application.stage),
        // Anyone not yet shortlisted can be ticked. Without recorded consent, HR confirms it first.
        can_shortlist: ['applied', 'screened'].includes(application.stage),
        needs_consent: !(application.notice_accepted_at && application.ai_consent),
      };
    });

    const unscored = applications.filter(a => snapshots.get(a.id)!.score === null);
    const processing = unscored.filter(a =>
      ['pending', 'processing'].includes(snapshots.get(a.id)!.document?.processing_status ?? ''),
    ).length;
    const attention = unscored.filter(a => snapshots.get(a.id)!.document?.processing_status === 'failed').length;

    return {
      position: {
        id: position.id,
        title: position.title,
        reference: position.reference,
        status: position.status,
        requirements_version: position.requirements_version,
      },
      must_total: must.length,
      nice_total: nice.length,
      requirements: requirements.map(r => ({ id: r.id, skill_name: r.skill_name, requirement_type: r.requirement_type })),
      total_scored: rows.length,
      processing,
      attention,
      without_cv: unscored.filter(a => !snapshots.get(a.id)!.document).length,
      candidates: rows,
    };
  }

  async shortlist(positionId: string, applicationIds: unknown, user: AuthUser, reason?: unknown) {
    requireRole(user, 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true });

    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      throw new BadRequestException('Select at least one candidate');
    }

    if (applicationIds.length > 50 || !applicationIds.every(isUuid)) {
      throw new BadRequestException('Invalid selection');
    }

    const applications = (await this.access.applicationsForPositions([position.id])).filter(a =>
      (applicationIds as string[]).includes(a.id),
    );

    if (applications.length !== applicationIds.length) {
      throw new BadRequestException('Some selected candidates do not belong to this position');
    }

    const moved: string[] = [];
    const skipped: { application_id: string; reason: string }[] = [];

    for (const application of applications) {
      try {
        await this.pipeline.applyMove(application, 'shortlisted', null, user);
        moved.push(application.id);
      } catch (error) {
        skipped.push({
          application_id: application.id,
          reason: error instanceof Error ? error.message : 'Could not be shortlisted',
        });
      }
    }

    if (moved.length > 0) {
      await this.audit.log(user.id, 'candidates_shortlisted', 'position', position.id, {
        count: moved.length,
        application_ids: moved,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : undefined,
      });
    }

    return {
      message: moved.length
        ? `${moved.length} candidate${moved.length === 1 ? '' : 's'} shortlisted. Identities are now visible to HR.`
        : 'No candidates were shortlisted',
      moved,
      skipped,
    };
  }
}
