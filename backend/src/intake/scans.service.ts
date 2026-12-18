import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { EvidenceService } from './evidence.service';
import { ProfilesService } from './profiles.service';
import type { HiddenRun } from './cv-analysis.service';
import type { ScanFinding } from './intake.service';

const REASON_LABELS: Record<string, string> = {
  white_on_white: 'white on white',
  micro_text: 'micro text',
  off_page: 'off page',
};

interface ScanRow {
  id: string;
  cv_document_id: string;
  findings: { items?: ScanFinding[]; hidden_runs?: HiddenRun[] } | null;
  flagged: boolean;
  hidden_word_count: number;
  status: string;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
}

/** HR-05: hidden-text findings, review and escalation. */
@Injectable()
export class ScansService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly evidence: EvidenceService,
    private readonly profiles: ProfilesService,
  ) {}

  private async documentsForUser(user: AuthUser) {
    const positionIds = await this.access.ownedPositionIds(user.id);
    const applications = await this.access.applicationsForPositions(positionIds);
    const documents = await this.access.selectIn<{ id: string; application_id: string; file_name: string; uploaded_at: string }>(
      applications.map(a => a.id),
      part =>
        this.access
          .admin()
          .from('cv_documents')
          .select('id, application_id, file_name, uploaded_at')
          .in('application_id', part) as never,
      'Unable to load CVs',
    );

    return { applications, documents };
  }

  async list(user: AuthUser) {
    requireRole(user, 'hr');

    const { applications, documents } = await this.documentsForUser(user);
    const scans = await this.access.selectIn<ScanRow>(
      documents.map(d => d.id),
      part => this.access.admin().from('cv_security_scans').select('*').in('cv_document_id', part) as never,
      'Unable to load scans',
    );
    const candidates = await this.access.candidatesForApplications(applications);
    const positions = new Map(
      (await this.access.getPositions([...new Set(applications.map(a => a.position_id))])).map(p => [p.id, p]),
    );
    const docMap = new Map(documents.map(d => [d.id, d]));
    const appMap = new Map(applications.map(a => [a.id, a]));

    const items = scans
      .filter(scan => scan.flagged)
      .map(scan => {
        const doc = docMap.get(scan.cv_document_id)!;
        const application = appMap.get(doc.application_id)!;
        const candidate = candidates.get(application.id);
        const findings = scan.findings?.items ?? [];

        return {
          document_id: scan.cv_document_id,
          application_id: application.id,
          cv_code: candidate?.cv_code ?? 'CV',
          code: candidate?.code ?? 'C-????',
          position_title: positions.get(application.position_id)?.title ?? '',
          found: findings.filter(f => f.found).map(f => f.label),
          hidden_words: scan.hidden_word_count,
          status: scan.status,
          created_at: scan.created_at,
        };
      })
      .sort((a, b) => (a.status === 'open' ? -1 : 1) - (b.status === 'open' ? -1 : 1) || b.created_at.localeCompare(a.created_at));

    return {
      scanned: scans.length,
      flagged: items.length,
      open: items.filter(i => i.status === 'open').length,
      neutralised: items.length,
      items,
    };
  }

  private async load(documentId: string, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(documentId)) throw new BadRequestException('Invalid CV');

    const { data: doc } = await this.access
      .admin()
      .from('cv_documents')
      .select('id, application_id, file_name, extracted_text, file_format, page_count, uploaded_at')
      .eq('id', documentId)
      .maybeSingle();

    if (!doc) throw new NotFoundException('CV not found');

    const { application, position } = await this.access.assertApplicationAccess(doc.application_id, user, {
      hrOwner: true,
    });
    const { data: scan } = await this.access
      .admin()
      .from('cv_security_scans')
      .select('*')
      .eq('cv_document_id', documentId)
      .maybeSingle();

    if (!scan) throw new NotFoundException('This CV has not been scanned yet');

    return { doc, application, position, scan: scan as ScanRow };
  }

  async detail(documentId: string, user: AuthUser) {
    const { doc, application, position, scan } = await this.load(documentId, user);
    const candidate = await this.access.candidateForApplication(application);
    const snapshot = (await this.profiles.snapshots([application], [position])).get(application.id);
    const revealed = this.access.isRevealed(application);
    const { data: profileRow } = await this.access
      .admin()
      .from('parsed_profiles')
      .select('score, score_with_hidden, years_experience, structured')
      .eq('cv_document_id', documentId)
      .order('parsed_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const institutions = ((profileRow?.structured as { education?: { institution: string | null }[] } | null)?.education ?? [])
      .map(e => e.institution)
      .filter((v): v is string => Boolean(v));
    const redact = (text: string) =>
      // Design v3: the hidden-text check always shows the CV blinded.
      this.evidence.redact(text, candidate ? [candidate.full_name] : [], institutions);

    const pages = (doc.extracted_text ?? '').split('\n\f\n').map((page: string, index: number) => ({
      page: ['pdf', 'scan'].includes(doc.file_format ?? '') ? index + 1 : null,
      lines: page.split('\n').filter(Boolean).map(redact),
    }));

    const hiddenRuns = (scan.findings?.hidden_runs ?? []).map(run => ({
      ...run,
      reason_label: REASON_LABELS[run.reason] ?? run.reason,
    }));

    const names = await this.access.getProfileNames([scan.reviewed_by]);
    const scoreUsed = snapshot?.score?.score ?? (profileRow?.score !== null && profileRow?.score !== undefined ? Number(profileRow.score) : null);

    return {
      document_id: doc.id,
      application_id: application.id,
      cv_code: candidate?.cv_code ?? 'CV',
      code: candidate?.code ?? 'C-????',
      name: revealed ? candidate?.full_name ?? null : null,
      position: { id: position.id, title: position.title },
      years_experience: profileRow?.years_experience !== null && profileRow?.years_experience !== undefined ? Number(profileRow.years_experience) : null,
      file_name: doc.file_name,
      format: doc.file_format,
      page_count: doc.page_count ?? pages.length,
      pages,
      hidden_runs: hiddenRuns,
      findings: scan.findings?.items ?? [],
      flagged: scan.flagged,
      hidden_word_count: scan.hidden_word_count,
      score_used: scoreUsed,
      score_with_hidden:
        profileRow?.score_with_hidden !== null && profileRow?.score_with_hidden !== undefined
          ? Number(profileRow.score_with_hidden)
          : scoreUsed,
      status: scan.status,
      review_note: scan.review_note,
      reviewed_by: scan.reviewed_by ? names.get(scan.reviewed_by)?.full_name ?? 'HR' : null,
      reviewed_at: scan.reviewed_at,
      has_email: Boolean(candidate?.email),
    };
  }

  async review(documentId: string, action: unknown, note: unknown, user: AuthUser) {
    const { application, scan } = await this.load(documentId, user);

    if (action !== 'reviewed' && action !== 'escalated') {
      throw new BadRequestException('Choose Mark reviewed or Escalate');
    }

    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 1000) : '';

    if (action === 'escalated' && cleanNote.length < 5) {
      throw new BadRequestException('Add a short note for the admin (at least 5 characters)');
    }

    const now = new Date().toISOString();
    const { error } = await this.access
      .admin()
      .from('cv_security_scans')
      .update({ status: action, review_note: cleanNote || null, reviewed_by: user.id, reviewed_at: now })
      .eq('id', scan.id);

    if (error) this.access.fail('Unable to save the review');

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, action === 'reviewed' ? 'scan_reviewed' : 'scan_escalated', 'cv_document', documentId, {
      position_id: application.position_id,
      cv_code: candidate?.cv_code,
      note: cleanNote || null,
    });

    return {
      message: action === 'reviewed' ? 'Marked as reviewed' : 'Escalated to the HR admin',
      status: action,
      reviewed_by: user.full_name,
      reviewed_at: now,
    };
  }

  async report(documentId: string, user: AuthUser): Promise<{ fileName: string; buffer: Buffer }> {
    const detail = await this.detail(documentId, user);

    await this.audit.log(user.id, 'scan_report_downloaded', 'cv_document', documentId, {
      cv_code: detail.cv_code,
    });

    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];

    doc.on('data', (c: Buffer) => chunks.push(c));

    const done = new Promise<Buffer>(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.fillColor('#E11D48').fontSize(10).text('HIRELENS · SECURITY SCAN REPORT');
    doc.moveDown(0.3).fillColor('#111827').fontSize(20).text(`Security scan · ${detail.cv_code}`);
    doc
      .moveDown(0.3)
      .fontSize(10)
      .fillColor('#6B7280')
      .text(`${detail.code} · ${detail.position.title} · generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    doc.moveDown();

    doc.fillColor('#111827').fontSize(13).text('Findings');
    doc.moveDown(0.3);

    for (const finding of detail.findings) {
      doc
        .fontSize(10)
        .fillColor(finding.found ? '#B91C1C' : '#047857')
        .text(`${finding.found ? 'FOUND' : 'CLEAR'}  `, { continued: true })
        .fillColor('#111827')
        .text(`${finding.label} — ${finding.detail}`);

      if (finding.excerpt) {
        doc.fillColor('#6B7280').fontSize(9).text(`“${finding.excerpt}”`, { indent: 20 });
      }

      doc.moveDown(0.3);
    }

    doc.moveDown();
    doc.fillColor('#111827').fontSize(13).text('Action taken automatically');
    doc.fontSize(10).fillColor('#374151');
    doc.text('• Hidden text removed from the text sent to the AI');
    doc.text('• Score calculated on visible content only');
    doc.text('• Flag added to the CV and the audit log');
    doc.moveDown(0.5);
    doc.text(`Score used: ${detail.score_used ?? '—'}    Score if hidden text counted: ${detail.score_with_hidden ?? '—'}`);
    doc.moveDown();

    doc.fillColor('#111827').fontSize(13).text('Review');
    doc
      .fontSize(10)
      .fillColor('#374151')
      .text(
        detail.reviewed_at
          ? `${detail.status === 'escalated' ? 'Escalated' : 'Reviewed'} by ${detail.reviewed_by} on ${detail.reviewed_at.slice(0, 10)}${detail.review_note ? ` — ${detail.review_note}` : ''}`
          : 'Not reviewed yet. A flag is never an automatic rejection — HR decides what happens next.',
      );

    doc.end();

    return { fileName: `security-scan-${detail.cv_code}.pdf`, buffer: await done };
  }
}
