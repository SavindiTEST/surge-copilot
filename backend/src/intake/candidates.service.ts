import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AccessService, SOURCES, sourceLabel } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { SettingsService } from '../common/settings.service';
import { AuthUser, initials, isUuid, requireRole } from '../common/roles';
import { stageLabel } from '../common/stages';
import { isAiActor, RAW_ACTIONS, unnamedActor } from '../common/audit-format';
import { needsReview } from './needs-review';
import { EvidenceService } from './evidence.service';
import { ProfilesService } from './profiles.service';
import { PipelineService } from '../pipeline/pipeline.service';

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Candidate records (no accounts), profiles, notes and AI-use notice. */
@Injectable()
export class CandidatesService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly profiles: ProfilesService,
    private readonly evidence: EvidenceService,
    private readonly pipeline: PipelineService,
  ) {}

  // -------------------------------------------------------------------
  // List
  // -------------------------------------------------------------------
  async list(user: AuthUser, filters: { position_id?: string; q?: string }) {
    requireRole(user, 'hr');

    let positionIds = await this.access.ownedPositionIds(user.id);

    if (filters.position_id) {
      if (!positionIds.includes(filters.position_id)) return { candidates: [], total: 0 };
      positionIds = [filters.position_id];
    }

    const positions = await this.access.getPositions(positionIds);
    const positionMap = new Map(positions.map(p => [p.id, p]));
    const applications = await this.access.applicationsForPositions(positionIds);
    const candidates = await this.access.candidatesForApplications(applications);
    const snapshots = await this.profiles.snapshots(applications, positions);
    const q = (filters.q ?? '').trim().toLowerCase();

    const rows = applications
      .map(application => {
        const candidate = candidates.get(application.id);
        const snapshot = snapshots.get(application.id);
        const revealed = this.access.isRevealed(application);
        const position = positionMap.get(application.position_id);

        return {
          application_id: application.id,
          code: candidate?.code ?? 'C-????',
          cv_code: candidate?.cv_code ?? null,
          name: revealed ? candidate?.full_name ?? null : null,
          revealed,
          initials: revealed ? initials(candidate?.full_name) : null,
          position: position ? { id: position.id, title: position.title, reference: position.reference } : null,
          stage: application.stage,
          stage_label: stageLabel(application.stage),
          score: snapshot?.score?.score ?? null,
          cv_status: snapshot?.document?.processing_status ?? 'none',
          flagged: Boolean(snapshot?.scan?.flagged && snapshot.scan.status === 'open'),
          notice_confirmed: Boolean(application.notice_accepted_at),
          withdrawn: Boolean(application.consent_withdrawn_at),
          source: sourceLabel(application.source),
          applied_at: application.applied_at,
        };
      })
      .filter(row =>
        !q
          ? true
          : row.code.toLowerCase().includes(q) ||
            (row.cv_code ?? '').toLowerCase().includes(q) ||
            (row.name ?? '').toLowerCase().includes(q) ||
            (row.position?.title ?? '').toLowerCase().includes(q),
      )
      .sort((a, b) => b.applied_at.localeCompare(a.applied_at));

    return { candidates: rows, total: rows.length };
  }

  // -------------------------------------------------------------------
  // Manual add (then confirm notice, then upload CV)
  // -------------------------------------------------------------------
  async create(
    body: { full_name?: unknown; email?: unknown; phone?: unknown; position_id?: unknown; source?: unknown },
    user: AuthUser,
  ) {
    requireRole(user, 'hr');

    const fullName = typeof body.full_name === 'string' ? body.full_name.replace(/\s+/g, ' ').trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';

    if (fullName.length < 2 || fullName.length > 120) throw new BadRequestException('Enter the candidate’s full name');
    if (email && !EMAIL_RX.test(email)) throw new BadRequestException('Enter a valid email address');
    if (phone.length > 40) throw new BadRequestException('Phone number is too long');
    if (!isUuid(body.position_id)) throw new BadRequestException('Choose a position');

    const position = await this.access.assertPositionAccess(body.position_id, user, { hrOwner: true });
    const source = typeof body.source === 'string' && SOURCES.includes(body.source) ? body.source : 'other';
    const months = await this.settings.retentionMonths();
    const admin = this.access.admin();

    const { data: candidate, error } = await admin
      .from('candidates')
      .insert({ full_name: fullName, name_source: 'hr', email: email || null, phone: phone || null, created_by: user.id })
      .select('id, candidate_number, full_name, name_source, email, phone')
      .single();

    if (error || !candidate) this.access.fail('Unable to add the candidate');

    const retention = new Date();
    retention.setMonth(retention.getMonth() + months);

    const { data: application, error: appError } = await admin
      .from('applications')
      .insert({
        candidate_record_id: candidate.id,
        position_id: position.id,
        status: 'applied',
        stage: 'applied',
        ai_consent: false,
        source,
        retention_until: retention.toISOString(),
      })
      .select('id')
      .single();

    if (appError || !application) this.access.fail('Unable to create the application');

    await this.pipeline.recordHistory(application.id, null, 'applied', null, user.id);

    const record = this.access.toCandidateRecord(candidate);

    await this.audit.log(user.id, 'candidate_added', 'application', application.id, {
      position_id: position.id,
      candidate_code: record.code,
      source,
    });

    return { application_id: application.id, code: record.code };
  }

  async update(applicationId: string, body: { full_name?: unknown; email?: unknown; phone?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });

    if (!application.candidate_record_id) throw new NotFoundException('Candidate record not found');

    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (body.full_name !== undefined) {
      const name = typeof body.full_name === 'string' ? body.full_name.replace(/\s+/g, ' ').trim() : '';

      if (name.length < 2 || name.length > 120) throw new BadRequestException('Enter the candidate’s full name');

      update.full_name = name;
      update.name_source = 'hr';
    }

    if (body.email !== undefined) {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

      if (email && !EMAIL_RX.test(email)) throw new BadRequestException('Enter a valid email address');

      update.email = email || null;
    }

    if (body.phone !== undefined) {
      const phone = typeof body.phone === 'string' ? body.phone.trim() : '';

      if (phone.length > 40) throw new BadRequestException('Phone number is too long');

      update.phone = phone || null;
    }

    const { error } = await this.access
      .admin()
      .from('candidates')
      .update(update)
      .eq('id', application.candidate_record_id);

    if (error) this.access.fail('Unable to update the candidate');

    await this.audit.log(user.id, 'candidate_updated', 'application', application.id, {
      position_id: application.position_id,
      fields: Object.keys(update).filter(k => k !== 'updated_at' && k !== 'name_source'),
    });

    return { message: 'Candidate details saved' };
  }

  // -------------------------------------------------------------------
  // Profile & evidence (FR6 / FR8 / FR9)
  // -------------------------------------------------------------------
  async profile(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, {
      hrOwner: true,
    });
    const candidate = await this.access.candidateForApplication(application);
    const requirements = position.status === 'approved' ? await this.access.getApprovedRequirements(position.id) : [];
    const snapshot = (
      await this.profiles.snapshots([application], [position], new Map([[position.id, requirements]]))
    ).get(application.id)!;
    const revealed = this.access.isRevealed(application);
    const structured = snapshot.profile?.structured ?? null;

    // Rank within the position (live scores).
    const others = (await this.access.applicationsForPositions([position.id])).filter(
      a => a.stage !== 'closed' && !a.consent_withdrawn_at,
    );
    const otherSnapshots = await this.profiles.snapshots(others, [position], new Map([[position.id, requirements]]));
    const ranked = others
      .map(a => ({ id: a.id, score: otherSnapshots.get(a.id)?.score?.score ?? -1 }))
      .filter(r => r.score >= 0)
      .sort((a, b) => b.score - a.score);
    const rank = ranked.findIndex(r => r.id === application.id);

    const { data: notes } = await this.access
      .admin()
      .from('application_notes')
      .select('id, note, created_by, created_at')
      .eq('application_id', application.id)
      .order('created_at', { ascending: false });

    const { data: auditRows } = await this.access
      .admin()
      .from('audit_logs')
      .select('id, user_id, action, details, created_at')
      .eq('entity_id', application.id)
      .not('action', 'in', RAW_ACTIONS)
      .order('created_at', { ascending: false })
      .limit(30);

    const docAudit = snapshot.document
      ? (
          await this.access
            .admin()
            .from('audit_logs')
            .select('id, user_id, action, details, created_at')
            .eq('entity_id', snapshot.document.id)
            .not('action', 'in', RAW_ACTIONS)
            .order('created_at', { ascending: false })
            .limit(10)
        ).data ?? []
      : [];

    const audit = [...(auditRows ?? []), ...docAudit].sort((a, b) => b.created_at.localeCompare(a.created_at));
    const names = await this.access.getProfileNames([
      ...(notes ?? []).map(n => n.created_by),
      ...audit.map(a => a.user_id),
    ]);

    const evidence = requirements.map(requirement => {
      const result = snapshot.results.find(r => r.requirement_id === requirement.id);

      return {
        requirement_id: requirement.id,
        skill_name: requirement.skill_name,
        requirement_type: requirement.requirement_type,
        importance: requirement.importance,
        points: requirement.points ?? null,
        strength: result?.strength ?? 'missing',
        quote: result?.quote ? (revealed ? result.quote : this.evidence.redact(result.quote, candidate ? [candidate.full_name] : [])) : null,
        location: result?.location ?? null,
        explanation: result?.explanation ?? (snapshot.profile ? 'No mention found in CV.' : 'CV not processed yet.'),
        method: result?.method ?? null,
      };
    });

    const roles = structured?.roles ?? [];

    return {
      application_id: application.id,
      code: candidate?.code ?? 'C-????',
      cv_code: candidate?.cv_code ?? null,
      revealed,
      candidate: revealed
        ? { name: candidate?.full_name ?? null, email: candidate?.email ?? null, phone: candidate?.phone ?? null, initials: initials(candidate?.full_name) }
        : null,
      position: { id: position.id, title: position.title, reference: position.reference, requirements_version: position.requirements_version },
      stage: application.stage,
      stage_label: stageLabel(application.stage),
      rank: rank >= 0 ? rank + 1 : null,
      ranked_total: ranked.length,
      score: snapshot.score,
      needs_rescore: snapshot.needs_rescore,
      // HR-03: parse status is Parsed, Needs review or Failed.
      needs_review:
        snapshot.document?.processing_status === 'completed' &&
        needsReview({
          ocrConfidence: snapshot.document.ocr_confidence,
          flagged: Boolean(snapshot.scan?.flagged && !['reviewed', 'clear'].includes(snapshot.scan.status)),
          skills: snapshot.profile?.skills,
          roles: snapshot.profile?.structured?.roles,
        }),
      list_version: snapshot.profile?.requirements_version ?? null,
      cv: snapshot.document
        ? {
            id: snapshot.document.id,
            file_name: snapshot.document.file_name,
            format: snapshot.document.file_format,
            status: snapshot.document.processing_status,
            attention_reason: snapshot.document.attention_reason,
            ocr_confidence: snapshot.document.ocr_confidence,
            page_count: snapshot.document.page_count,
          }
        : null,
      scan: snapshot.scan,
      structured: structured
        ? {
            roles: revealed
              ? roles.map(r => ({
                  title: r.title,
                  // Older profiles may still carry the separator after the company name.
                  company: r.company?.replace(/[\s,;:|–—-]+$/, '') || null,
                  period: [r.start, r.end].filter(Boolean).join('–'),
                }))
              : this.evidence.anonymiseRoles(roles),
            skills: snapshot.profile?.skills.length ? snapshot.profile.skills : structured.skills,
            education: structured.education.map(e => ({
              level: e.level,
              field: e.field,
              institution: revealed ? e.institution : null,
            })),
            certifications: structured.certifications,
            years_experience: structured.years_experience,
            employment_gaps: structured.employment_gaps,
          }
        : null,
      hidden_fields: revealed ? [] : ['Name', 'Photo / age / gender', 'University'],
      evidence,
      notes: (notes ?? []).map(n => ({
        id: n.id,
        note: n.note,
        created_at: n.created_at,
        author: names.get(n.created_by ?? '')?.full_name ?? 'HR',
      })),
      audit: audit.slice(0, 30).map(a => ({
        id: a.id,
        action: a.action,
        created_at: a.created_at,
        actor: a.user_id
          ? names.get(a.user_id)?.full_name ?? 'Unknown'
          : isAiActor(a as never) ? 'AI system' : unnamedActor(a as never),
        details: a.details,
      })),
      notice: {
        version: application.notice_version,
        confirmed_at: application.notice_accepted_at,
      },
      source: sourceLabel(application.source),
      applied_at: application.applied_at,
    };
  }

  async addNote(applicationId: string, note: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const text = typeof note === 'string' ? note.trim() : '';

    if (!text) throw new BadRequestException('Write a note first');
    if (text.length > 2000) throw new BadRequestException('Notes must be 2000 characters or fewer');

    const { data, error } = await this.access
      .admin()
      .from('application_notes')
      .insert({ application_id: application.id, note: text, created_by: user.id })
      .select('id, note, created_at')
      .single();

    if (error || !data) this.access.fail('Unable to save the note');

    await this.audit.log(user.id, 'note_added', 'application', application.id, {
      position_id: application.position_id,
    });

    return { ...data, author: user.full_name };
  }

  /** "View in CV": the lines around a quote, with identity redacted. */
  async excerpt(applicationId: string, requirementId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, {
      hrOwner: true,
    });
    const candidate = await this.access.candidateForApplication(application);
    const snapshot = (await this.profiles.snapshots([application], [position])).get(application.id);
    const result = snapshot?.results.find(r => r.requirement_id === requirementId);

    if (!snapshot?.document) throw new NotFoundException('No processed CV for this candidate');

    const { data: doc } = await this.access
      .admin()
      .from('cv_documents')
      .select('extracted_text, file_format')
      .eq('id', snapshot.document.id)
      .maybeSingle();

    const pages: string[] = String(doc?.extracted_text ?? '').split('\n\f\n');
    const revealed = this.access.isRevealed(application);
    const institutions = (snapshot.profile?.structured?.education ?? [])
      .map(e => e.institution)
      .filter((v): v is string => Boolean(v));
    const quoteHead = (result?.quote ?? '').replace(/…$/, '').replace(/\s*\(\d+ yrs in total\)\.?$/, '').slice(0, 50).toLowerCase();

    let pageIndex = 0;
    let lineIndex = -1;

    pages.forEach((page, p) => {
      if (lineIndex >= 0 || !quoteHead) return;

      const lines = page.split('\n');
      const found = lines.findIndex(line => line.toLowerCase().includes(quoteHead.slice(0, 30)));

      if (found >= 0) {
        pageIndex = p;
        lineIndex = found;
      }
    });

    const lines: string[] = (pages[pageIndex] ?? '').split('\n');
    const from = Math.max(0, lineIndex - 4);
    const to = Math.min(lines.length, (lineIndex >= 0 ? lineIndex : 0) + 6);
    const redact = (text: string) =>
      this.evidence.redact(text, revealed || !candidate ? [] : [candidate.full_name], revealed ? [] : institutions);

    return {
      page: ['pdf', 'scan'].includes(doc?.file_format ?? '') ? pageIndex + 1 : null,
      found: lineIndex >= 0,
      lines: lines.slice(from, to).map((text, i) => ({ text: redact(text), highlight: from + i === lineIndex })),
      quote: result?.quote ?? null,
    };
  }

  /** Screen 12/14: the whole CV text with identity always blinded. */
  async blinded(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const candidate = await this.access.candidateForApplication(application);
    const snapshot = (await this.profiles.snapshots([application], [position])).get(application.id);

    if (!snapshot?.document) throw new NotFoundException('No processed CV for this candidate');

    const { data: doc } = await this.access
      .admin()
      .from('cv_documents')
      .select('extracted_text, page_count')
      .eq('id', snapshot.document.id)
      .maybeSingle();

    const institutions = (snapshot.profile?.structured?.education ?? [])
      .map(e => e.institution)
      .filter((v): v is string => Boolean(v));
    const pages = String(doc?.extracted_text ?? '')
      .split('\n\f\n')
      .map(page => this.evidence.redact(page, candidate ? [candidate.full_name] : [], institutions));

    return { pages, page_count: doc?.page_count ?? pages.length };
  }

  /** HR-14: correct what the AI read, re-score and log every change. */
  async correct(
    applicationId: string,
    body: { fields?: Record<string, unknown>; evidence?: unknown },
    user: AuthUser,
  ) {
    requireRole(user, 'hr');

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
    const snapshot = (await this.profiles.snapshots([application], [position])).get(application.id);

    if (!snapshot?.profile) throw new BadRequestException('This CV has not been read yet');

    const admin = this.access.admin();
    const changes: { field: string; old: unknown; new: unknown }[] = [];
    const structured = { ...(snapshot.profile.structured ?? {}) } as Record<string, unknown>;
    const fields = body.fields ?? {};
    const text = (v: unknown, max = 600) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

    if (fields.skills !== undefined) {
      const list = (Array.isArray(fields.skills) ? fields.skills : String(fields.skills).split(','))
        .map(v => text(v, 60))
        .filter(Boolean)
        .slice(0, 80);
      changes.push({ field: 'Skills', old: (structured.skills as string[] | undefined)?.join(', ') ?? '', new: list.join(', ') });
      structured.skills = list;
    }

    for (const key of ['projects', 'experience'] as const) {
      if (fields[key] === undefined) continue;
      const value = text(fields[key]);
      changes.push({ field: key[0].toUpperCase() + key.slice(1), old: structured[`${key}_text`] ?? fields[`${key}_was`] ?? '', new: value });
      structured[`${key}_text`] = value;
    }

    if (changes.length) {
      const { error } = await admin
        .from('parsed_profiles')
        .update({ structured, ...(structured.skills ? { skills: structured.skills } : {}) })
        .eq('id', snapshot.profile.id);
      if (error) this.access.fail('Unable to save the corrections');
    }

    const requirements = await this.access.getApprovedRequirements(position.id);
    const STRENGTHS = ['strong', 'met', 'partial', 'missing'];

    for (const raw of Array.isArray(body.evidence) ? (body.evidence as Record<string, unknown>[]) : []) {
      const requirement = requirements.find(r => r.id === raw.requirement_id);
      const strength = String(raw.strength ?? '');
      if (!requirement || !STRENGTHS.includes(strength)) continue;

      const before = snapshot.results.find(r => r.requirement_id === requirement.id);
      const quote = raw.quote !== undefined ? text(raw.quote, 300) || null : before?.quote ?? null;
      if (before?.strength === strength && (before?.quote ?? null) === quote) continue;

      const row = {
        strength,
        evidence_status: strength === 'missing' ? 'unverified' : 'found',
        quote,
        evidence: quote,
        explanation: 'Corrected by HR after checking the original CV.',
        method: 'hr_corrected',
        reviewed_by_hr: true,
      };
      const { data: existing } = await admin
        .from('matching_results')
        .select('id')
        .eq('parsed_profile_id', snapshot.profile.id)
        .eq('requirement_id', requirement.id)
        .maybeSingle();
      const { error } = existing
        ? await admin.from('matching_results').update(row).eq('id', existing.id)
        : await admin.from('matching_results').insert({ ...row, parsed_profile_id: snapshot.profile.id, requirement_id: requirement.id });
      if (error) this.access.fail('Unable to save the corrections');

      changes.push({ field: requirement.skill_name, old: before?.strength ?? 'missing', new: strength });
    }

    if (!changes.length) return { message: 'Nothing changed', changes: 0, score: snapshot.score };

    const candidate = await this.access.candidateForApplication(application);
    const after = (await this.profiles.snapshots([application], [position])).get(application.id);

    await this.audit.log(user.id, 'cv_corrected', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      changes,
      old_score: snapshot.score?.score ?? null,
      new_score: after?.score?.score ?? null,
    });

    return {
      message: `Re-scored. ${changes.length} change${changes.length === 1 ? ' was' : 's were'} logged`,
      changes: changes.length,
      score: after?.score ?? null,
      old_score: snapshot.score?.score ?? null,
    };
  }

  // -------------------------------------------------------------------
  // AI-use notice (HR-11 / CAN-02)
  // -------------------------------------------------------------------
  async notice(user: AuthUser) {
    requireRole(user, 'hr', 'interviewer', 'hiring_manager', 'management');

    const notice = await this.settings.notice();

    const months = await this.settings.retentionMonths();
    const points = notice.points.map(p => ({ ...p, text: p.text.replace(/6[–-]12 months/, `${months} months`) }));

    return { ...notice, points, retention_months: months };
  }

  async noticePending(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);
    const positions = new Map((await this.access.getPositions(positionIds)).map(p => [p.id, p]));
    const applications = (await this.access.applicationsForPositions(positionIds)).filter(
      a => !a.notice_accepted_at && a.stage !== 'closed',
    );
    const candidates = await this.access.candidatesForApplications(applications);

    return applications.map(a => ({
      application_id: a.id,
      code: candidates.get(a.id)?.code ?? 'C-????',
      position_title: positions.get(a.position_id)?.title ?? '',
      has_email: Boolean(candidates.get(a.id)?.email),
    }));
  }

  async confirmNotice(applicationId: unknown, confirmed: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(applicationId)) throw new BadRequestException('Choose a candidate');
    if (confirmed !== true) throw new BadRequestException('Tick the confirmation first');

    const { application } = await this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });

    if (application.notice_accepted_at) throw new ConflictException('The notice is already confirmed for this candidate');

    const notice = await this.settings.notice();
    const now = new Date().toISOString();

    const { error } = await this.access
      .admin()
      .from('applications')
      .update({
        notice_version: notice.version,
        notice_accepted_at: now,
        notice_confirmed_by: user.id,
        ai_consent: true,
        updated_at: now,
      })
      .eq('id', application.id);

    if (error) this.access.fail('Unable to record the confirmation');

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'notice_confirmed', 'application', application.id, {
      position_id: application.position_id,
      candidate_code: candidate?.code,
      notice_version: notice.version,
    });

    return {
      message: 'Confirmation recorded. CV upload is unlocked.',
      record: { user: user.full_name, date: now, notice_version: notice.version },
    };
  }

  async noticeLog(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);
    const applications = (await this.access.applicationsForPositions(positionIds))
      .filter(a => a.notice_accepted_at)
      .sort((a, b) => (b.notice_accepted_at ?? '').localeCompare(a.notice_accepted_at ?? ''))
      .slice(0, 100);
    const candidates = await this.access.candidatesForApplications(applications);
    const names = await this.access.getProfileNames(applications.map(a => a.notice_confirmed_by));

    return applications.map(a => {
      const candidate = candidates.get(a.id);
      const parts = (candidate?.full_name ?? '').split(/\s+/).filter(Boolean);
      const shortName = parts.length > 1 ? `${parts[0][0]}. ${parts[parts.length - 1]}` : candidate?.full_name ?? '';
      const hr = a.notice_confirmed_by ? names.get(a.notice_confirmed_by)?.full_name ?? 'HR' : 'Candidate (Sprint 1.1 portal)';

      return {
        application_id: a.id,
        hr_user: hr,
        hr_initials: initials(hr),
        candidate: `${candidate?.cv_code ?? 'CV'} · ${this.access.isRevealed(a) ? shortName : 'identity hidden'}`,
        notice_version: a.notice_version,
        date: a.notice_accepted_at,
      };
    });
  }
}
