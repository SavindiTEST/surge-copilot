import { Injectable, BadRequestException } from '@nestjs/common';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { SettingsService, ValidationThresholds } from '../common/settings.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { ProfilesService } from '../intake/profiles.service';

export function spearman(a: number[], b: number[]): number {
  const n = a.length;

  if (n < 2) return 0;

  const d2 = a.reduce((sum, rank, i) => sum + (rank - b[i]) ** 2, 0);

  return 1 - (6 * d2) / (n * (n * n - 1));
}

export function cohensKappa(a: boolean[], b: boolean[]): number {
  const n = a.length;

  if (n === 0) return 0;

  const agree = a.filter((v, i) => v === b[i]).length / n;
  const aYes = a.filter(Boolean).length / n;
  const bYes = b.filter(Boolean).length / n;
  const expected = aYes * bYes + (1 - aYes) * (1 - bYes);

  return expected === 1 ? 1 : (agree - expected) / (1 - expected);
}

function r2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** HR-09 / FR21: compare the AI ranking with experienced recruiters. */
@Injectable()
export class ValidationService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly profiles: ProfilesService,
  ) {}

  async thresholds(user: AuthUser) {
    requireRole(user, 'hr');

    return this.settings.thresholds();
  }

  async saveThresholds(user: AuthUser, body: Record<string, unknown>) {
    requireRole(user, 'hr');

    const value: ValidationThresholds = {
      spearman: Number(body.spearman),
      top_overlap: Number(body.top_overlap),
      top_k: Number(body.top_k),
      kappa: Number(body.kappa),
      max_rank_gap: Number(body.max_rank_gap),
    };

    if (!(value.spearman > 0 && value.spearman <= 1)) throw new BadRequestException('Spearman threshold must be between 0 and 1');
    if (!(Number.isInteger(value.top_k) && value.top_k >= 3 && value.top_k <= 50)) throw new BadRequestException('Top-k must be 3–50');
    if (!(Number.isInteger(value.top_overlap) && value.top_overlap >= 1 && value.top_overlap <= value.top_k)) {
      throw new BadRequestException('Top-k overlap must be between 1 and k');
    }
    if (!(value.kappa > 0 && value.kappa <= 1)) throw new BadRequestException('Kappa threshold must be between 0 and 1');
    if (!(Number.isInteger(value.max_rank_gap) && value.max_rank_gap >= 1 && value.max_rank_gap <= 100)) {
      throw new BadRequestException('Max rank gap must be 1–100');
    }

    await this.settings.set('validation_thresholds', value, user.id);
    await this.audit.log(user.id, 'thresholds_updated', 'settings', null, { ...value });

    return value;
  }

  /** Blind sample for recruiters: codes only, shuffled, no scores. */
  async sample(user: AuthUser, positionId: string, size: number) {
    requireRole(user, 'hr');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true });
    const applications = (await this.access.applicationsForPositions([position.id])).filter(a => !a.consent_withdrawn_at);
    const snapshots = await this.profiles.snapshots(applications, [position]);
    const candidates = await this.access.candidatesForApplications(applications);
    const scored = applications.filter(a => snapshots.get(a.id)?.score !== null && snapshots.get(a.id)?.score !== undefined);
    const n = Math.min(Math.max(5, Number(size) || 40), 40, scored.length);
    const picked = [...scored].sort(() => Math.random() - 0.5).slice(0, n);

    return {
      position: { id: position.id, title: position.title },
      available: scored.length,
      items: picked.map(a => {
        const structured = snapshots.get(a.id)?.profile?.structured;

        return {
          application_id: a.id,
          code: candidates.get(a.id)?.code ?? 'C-????',
          years_experience: snapshots.get(a.id)?.profile?.years_experience ?? null,
          latest_role: structured?.roles?.[0]?.title ?? null,
          skills: (snapshots.get(a.id)?.profile?.skills ?? []).slice(0, 8),
        };
      }),
    };
  }

  async run(
    user: AuthUser,
    body: { position_id?: unknown; sample?: unknown; recruiters?: unknown; notes?: unknown },
  ) {
    requireRole(user, 'hr');

    if (!isUuid(body.position_id)) throw new BadRequestException('Choose a position');

    const position = await this.access.assertPositionAccess(body.position_id, user, { hrOwner: true });
    const sample = Array.isArray(body.sample) ? body.sample.filter(isUuid) : [];

    if (sample.length < 5) throw new BadRequestException('Use a sample of at least 5 scored CVs');
    if (new Set(sample).size !== sample.length) throw new BadRequestException('The sample has duplicates');

    const applications = (await this.access.applicationsForPositions([position.id])).filter(a => sample.includes(a.id));
    const snapshots = await this.profiles.snapshots(applications, [position]);
    const candidates = await this.access.candidatesForApplications(applications);

    if (applications.length !== sample.length || applications.some(a => snapshots.get(a.id)?.score == null)) {
      throw new BadRequestException('Every CV in the sample must be scored for this position');
    }

    const recruitersInput = Array.isArray(body.recruiters) ? body.recruiters : [];

    if (recruitersInput.length < 1 || recruitersInput.length > 6) throw new BadRequestException('Add rankings from 1 to 6 recruiters');

    const recruiters = recruitersInput.map((raw, index) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const ranking = Array.isArray(r.ranking) ? r.ranking.filter(isUuid) : [];
      const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 40) : `Recruiter ${String.fromCharCode(65 + index)}`;
      const years = Number(r.years);

      if (ranking.length !== sample.length || new Set(ranking).size !== ranking.length || !ranking.every(id => sample.includes(id))) {
        throw new BadRequestException(`${label}: rank every CV in the sample exactly once`);
      }

      return { label, years: Number.isFinite(years) && years >= 0 && years <= 60 ? Math.round(years) : null, ranking };
    });

    const t = await this.settings.thresholds();
    const n = sample.length;
    // The "top" group must be a real subset of the sample, otherwise overlap and
    // kappa agree by definition (e.g. top-10 of a 5-CV sample is every CV).
    const k = Math.max(1, Math.min(t.top_k, Math.floor(n / 2)));
    const overlapTarget = Math.ceil((t.top_overlap / t.top_k) * k);

    // AI ranking of the sample = the order on the Ranked candidates screen:
    // evidence score, then earliest application first.
    const appliedAt = new Map(applications.map(a => [a.id, String(a.applied_at ?? '')]));
    const ai = [...sample].sort(
      (a, b) =>
        snapshots.get(b)!.score!.score - snapshots.get(a)!.score!.score ||
        appliedAt.get(a)!.localeCompare(appliedAt.get(b)!) ||
        a.localeCompare(b),
    );
    const aiRank = new Map(ai.map((id, i) => [id, i + 1]));

    // Consensus = order by mean recruiter rank.
    const meanRank = new Map(
      sample.map(id => [id, recruiters.reduce((s, r) => s + r.ranking.indexOf(id) + 1, 0) / recruiters.length]),
    );
    const consensus = [...sample].sort((a, b) => meanRank.get(a)! - meanRank.get(b)! || aiRank.get(a)! - aiRank.get(b)!);
    const consensusRank = new Map(consensus.map((id, i) => [id, i + 1]));

    const rho = spearman(sample.map(id => aiRank.get(id)!), sample.map(id => consensusRank.get(id)!));
    const aiTop = new Set(ai.slice(0, k));
    const consensusTop = new Set(consensus.slice(0, k));
    const overlap = [...aiTop].filter(id => consensusTop.has(id)).length;
    const kappa = cohensKappa(sample.map(id => aiTop.has(id)), sample.map(id => consensusTop.has(id)));
    const gaps = sample.map(id => ({ id, gap: Math.abs(aiRank.get(id)! - consensusRank.get(id)!) }));
    const maxGap = Math.max(...gaps.map(g => g.gap));

    const perRecruiter = recruiters.map(r => {
      const rank = new Map(r.ranking.map((id, i) => [id, i + 1]));
      const rRho = spearman(sample.map(id => aiRank.get(id)!), sample.map(id => rank.get(id)!));
      const rTop = new Set(r.ranking.slice(0, k));
      const rOverlap = [...aiTop].filter(id => rTop.has(id)).length;

      return {
        label: r.label,
        years: r.years,
        spearman: r2(rRho),
        overlap: rOverlap,
        k,
        passed: rRho >= t.spearman && rOverlap >= overlapTarget,
      };
    });

    const checks = {
      spearman: rho >= t.spearman,
      overlap: overlap >= overlapTarget,
      kappa: kappa >= t.kappa,
      max_gap: maxGap <= t.max_rank_gap,
    };
    const passed = Object.values(checks).every(Boolean);
    const codeOf = (id: string) => candidates.get(id)?.code ?? 'C-????';
    const differences = gaps
      .filter(g => g.gap >= Math.max(2, Math.ceil(t.max_rank_gap / 2)))
      .sort((a, b) => b.gap - a.gap)
      .slice(0, 10)
      .map(g => ({ code: codeOf(g.id), ai_rank: aiRank.get(g.id), consensus_rank: consensusRank.get(g.id), gap: g.gap }));
    const points = sample.map(id => ({ code: codeOf(id), ai_rank: aiRank.get(id)!, consensus_rank: consensusRank.get(id)! }));
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) : null;

    const { data, error } = await this.access
      .admin()
      .from('ranking_validations')
      .insert({
        position_id: position.id,
        top_k: k,
        recruiter_ranking: recruiters.map(r => ({ label: r.label, years: r.years, ranking: r.ranking.map(codeOf) })),
        ai_ranking: ai.map(codeOf),
        overlap_count: overlap,
        agreement_pct: Math.round((overlap / k) * 10000) / 100,
        rank_correlation: r2(rho),
        target_pct: Math.round((overlapTarget / k) * 10000) / 100,
        passed,
        differences,
        notes,
        created_by: user.id,
        recruiters: perRecruiter,
        metrics: { spearman: r2(rho), overlap, k, kappa: r2(kappa), max_gap: maxGap, checks, points, overlap_target: overlapTarget, requirements_version: position.requirements_version },
        thresholds: t,
        sample_size: n,
      })
      .select('id')
      .single();

    if (error || !data) this.access.fail('Unable to save the validation');

    await this.audit.log(user.id, 'validation_recorded', 'position', position.id, {
      position_id: position.id,
      spearman: r2(rho),
      overlap: `${overlap}/${k}`,
      kappa: r2(kappa),
      max_gap: maxGap,
      passed,
    });

    return this.latest(user, data.id);
  }

  /**
   * For each difference: the CV, the one the AI put in its place (so the two can
   * be read side by side) and a plain-words reason from the CV evidence.
   */
  private async explain(row: Record<string, any>) {
    const position = await this.access.getPosition(row.position_id);
    const applications = await this.access.applicationsForPositions([position.id]);
    const candidates = await this.access.candidatesForApplications(applications);
    const requirements = await this.access.getApprovedRequirements(position.id);
    const byCode = new Map(applications.map(a => [candidates.get(a.id)?.code, a]));
    const wanted = (row.differences ?? []).map((d: { code: string }) => byCode.get(d.code)).filter(Boolean);
    const snapshots = await this.profiles.snapshots(wanted, [position]);
    const points = (row.metrics?.points ?? []) as { code: string; ai_rank: number }[];
    const out = new Map<string, { reason: string | null; application_id: string; versus: { code: string; application_id: string } | null }>();

    for (const d of row.differences ?? []) {
      const app = byCode.get(d.code);
      if (!app) continue;

      const rival = points.find(p => p.ai_rank === d.consensus_rank && p.code !== d.code);
      const rivalApp = rival ? byCode.get(rival.code) : undefined;
      const snap = snapshots.get(app.id);
      let reason: string | null = null;

      if (snap) {
        const must = requirements.filter(r => r.requirement_type === 'must_have');
        const missing = must.filter(r => (snap.results.find(x => x.requirement_id === r.id)?.strength ?? 'missing') === 'missing');
        const partial = must.filter(r => snap.results.find(x => x.requirement_id === r.id)?.strength === 'partial');
        reason =
          d.ai_rank > d.consensus_rank
            ? missing.length
              ? `${missing[0].skill_name} not named in the words the list uses`
              : 'Fewer skills quoted than the recruiters saw'
            : partial.length
              ? 'Skills listed, but little project work'
              : 'Long CV, many keywords';
      }

      out.set(d.code, {
        reason,
        application_id: app.id,
        versus: rival && rivalApp ? { code: rival.code, application_id: rivalApp.id } : null,
      });
    }

    return out;
  }

  /** Screen 16: run the same recruiter rankings against today's AI ranking. */
  async retest(user: AuthUser, id: string) {
    requireRole(user, 'hr');

    const { data: row } = await this.access.admin().from('ranking_validations').select('*').eq('id', id).maybeSingle();
    if (!row) throw new BadRequestException('Validation run not found');

    const position = await this.access.assertPositionAccess(row.position_id, user, { hrOwner: true });
    const applications = await this.access.applicationsForPositions([position.id]);
    const candidates = await this.access.candidatesForApplications(applications);
    const idOf = new Map(applications.map(a => [candidates.get(a.id)?.code, a.id]));
    const sample = (row.ai_ranking as string[]).map(code => idOf.get(code)).filter((v): v is string => Boolean(v));
    const recruiters = ((row.recruiter_ranking ?? []) as { label: string; years: number | null; ranking: string[] }[]).map(r => ({
      label: r.label,
      years: r.years,
      ranking: r.ranking.map(code => idOf.get(code)).filter(Boolean),
    }));

    if (sample.length < 5) throw new BadRequestException('Some sample CVs were deleted. Start a new comparison.');

    const result = await this.run(user, { position_id: position.id, sample, recruiters, notes: row.notes });
    const actions = row.metrics?.actions;

    if (!actions || !result.current) return result;

    // What was done about each difference stays on record after a re-test.
    const { error } = await this.access
      .admin()
      .from('ranking_validations')
      .update({ metrics: { ...result.current.metrics, actions } })
      .eq('id', result.current.id);
    if (error) this.access.fail('Re-tested, but the recorded actions could not be copied', error);

    return this.latest(user, result.current.id);
  }

  async setAction(user: AuthUser, id: string, code: unknown, action: unknown) {
    requireRole(user, 'hr');

    const { data: row } = await this.access.admin().from('ranking_validations').select('id, position_id, metrics').eq('id', id).maybeSingle();
    if (!row) throw new BadRequestException('Validation run not found');
    await this.access.assertPositionAccess(row.position_id, user, { hrOwner: true });

    const metrics = { ...(row.metrics ?? {}), actions: { ...(row.metrics?.actions ?? {}), [String(code)]: String(action ?? '').trim().slice(0, 80) } };
    const { error } = await this.access.admin().from('ranking_validations').update({ metrics }).eq('id', id);
    if (error) this.access.fail('Unable to save the action');

    await this.audit.log(user.id, 'validation_action', 'ranking_validation', id, { code, action });

    return { message: 'Action saved' };
  }

  async latest(user: AuthUser, id?: string, positionId?: string) {
    requireRole(user, 'hr');

    const positionIds = user.is_admin
      ? ((await this.access.admin().from('positions').select('id')).data ?? []).map(p => p.id as string)
      : await this.access.ownedPositionIds(user.id);
    const rows = await this.access.selectIn<Record<string, any>>(
      positionIds,
      part =>
        this.access
          .admin()
          .from('ranking_validations')
          .select('*')
          .in('position_id', part)
          .order('created_at', { ascending: false }) as never,
      'Unable to load validations',
    );
    const sorted = rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const current = id
      ? sorted.find(r => r.id === id)
      : positionId
        ? sorted.find(r => r.position_id === positionId)
        : sorted[0];
    const explained = current ? await this.explain(current).catch(() => null) : null;
    const positions = new Map((await this.access.getPositions(positionIds)).map(p => [p.id, p]));
    const thresholds = await this.settings.thresholds();

    return {
      thresholds,
      current: current
        ? {
            id: current.id,
            position: { id: current.position_id, title: positions.get(current.position_id)?.title ?? '' },
            created_at: current.created_at,
            passed: current.passed,
            sample_size: current.sample_size ?? (current.ai_ranking as unknown[]).length,
            recruiters: current.recruiters?.length ? current.recruiters : [],
            metrics: current.metrics ?? {
              spearman: Number(current.rank_correlation),
              overlap: current.overlap_count,
              k: current.top_k,
              kappa: null,
              max_gap: null,
              points: [],
            },
            thresholds: current.thresholds && Object.keys(current.thresholds).length ? current.thresholds : thresholds,
            differences: (current.differences ?? []).map((d: { code: string }) => ({
              ...d,
              reason: explained?.get(d.code)?.reason ?? null,
              application_id: explained?.get(d.code)?.application_id ?? null,
              versus: explained?.get(d.code)?.versus ?? null,
              action: current.metrics?.actions?.[d.code] ?? null,
            })),
            recruiter_ranking: current.recruiter_ranking ?? [],
            ai_ranking: current.ai_ranking ?? [],
            requirements_version: current.metrics?.requirements_version ?? null,
            notes: current.notes,
          }
        : null,
      history: sorted.slice(0, 10).map(r => ({
        id: r.id,
        position: positions.get(r.position_id)?.title ?? '',
        created_at: r.created_at,
        passed: r.passed,
        spearman: Number(r.rank_correlation),
      })),
    };
  }
}
