import {
  Injectable,
  BadRequestException,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { AccessService, ApplicationRow, PositionRow, sourceLabel } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { FUNNEL_ORDER, Stage, STAGE_LABELS } from '../common/stages';
import { ON_VERCEL } from '../common/runtime';

const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const REPORTS = [
  { key: 'time_to_hire', label: 'Time-to-hire', description: 'by position and month' },
  { key: 'pipeline_funnel', label: 'Pipeline funnel', description: 'stage-by-stage conversion' },
  { key: 'source_of_hire', label: 'Source of hire', description: 'channel mix and hires' },
  { key: 'interviewer_consistency', label: 'Interviewer scoring consistency', description: 'spread of scores by interviewer' },
] as const;

type ReportKey = (typeof REPORTS)[number]['key'];

interface Dataset {
  positions: PositionRow[];
  applications: ApplicationRow[];
  history: { application_id: string; to_stage: string; changed_at: string }[];
  scores: { interviewer_id: string; score: number; submitted_at: string }[];
  names: Map<string, { full_name: string; role: string }>;
  scored: Set<string>;
}

interface Table {
  title: string;
  columns: string[];
  rows: (string | number)[][];
}

function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);

  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0] ?? 'Interviewer';
}

function round(value: number, digits = 1): number {
  const f = 10 ** digits;

  return Math.round(value * f) / f;
}

function stdDev(values: number[]): number | null {
  if (values.length < 2) return null;

  const mean = values.reduce((a, b) => a + b, 0) / values.length;

  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1));
}

function csvCell(value: unknown): string {
  const text = String(value ?? '').replace(/^([=+\-@\t\r])/, "'$1");

  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** MGT-01 / MGT-02: aggregated dashboard and exports. No personal data. */
@Injectable()
export class ReportsService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    // On the live site (Vercel) the daily cron job runs the schedules instead.
    if (process.env.REPORT_SCHEDULER_ENABLED === 'false' || ON_VERCEL) return;

    this.timer = setInterval(() => this.runSchedules().catch(() => undefined), 6 * 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private parseRange(range: string | undefined, from?: string, to?: string): { from: Date; to: Date; months: number } {
    const end = to && !Number.isNaN(Date.parse(to)) ? new Date(`${to.slice(0, 10)}T23:59:59Z`) : new Date();

    if (from && !Number.isNaN(Date.parse(from))) {
      const start = new Date(`${from.slice(0, 10)}T00:00:00Z`);

      if (start > end) throw new BadRequestException('"From" must be before "To"');

      const months = Math.max(1, Math.round((end.getTime() - start.getTime()) / (30 * DAY_MS)));

      return { from: start, to: end, months };
    }

    if (range === '30d') return { from: new Date(end.getTime() - 30 * DAY_MS), to: end, months: 1 };

    // Screen 35: "Last 6 months" runs from the first day of the month, e.g. 1 July to 18 December.
    const months = range === '12m' ? 12 : range === '3m' ? 3 : 6;

    return { from: new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - (months - 1), 1)), to: end, months };
  }

  private async dataset(department: string | undefined): Promise<Dataset> {
    const admin = this.access.admin();
    let positions = await this.access.selectAll<PositionRow>(
      (from, to) => admin.from('positions').select('id, title, department, created_at, closed_at, status, reference').range(from, to) as never,
      'Unable to load positions',
    );

    if (department?.startsWith('position:')) positions = positions.filter(p => p.id === department.slice(9));
    else if (department && department !== 'all') positions = positions.filter(p => (p.department ?? 'Other') === department);

    const applications = await this.access.applicationsForPositions(positions.map(p => p.id));
    const history = await this.access.selectIn<{ application_id: string; to_stage: string; changed_at: string }>(
      applications.map(a => a.id),
      part => admin.from('application_stage_history').select('application_id, to_stage, changed_at').in('application_id', part) as never,
      'Unable to load stage history',
    );
    const evaluations = await this.access.selectIn<{ id: string; interviewer_id: string; submitted_at: string }>(
      applications.map(a => a.id),
      part => admin.from('interview_evaluations').select('id, interviewer_id, submitted_at').in('application_id', part) as never,
      'Unable to load evaluations',
    );
    const scoreRows = await this.access.selectIn<{ evaluation_id: string; score: number }>(
      evaluations.map(e => e.id),
      part => admin.from('interview_scores').select('evaluation_id, score').in('evaluation_id', part) as never,
      'Unable to load scores',
    );
    const evalMap = new Map(evaluations.map(e => [e.id, e]));
    const docs = await this.access.selectIn<{ id: string; application_id: string; processing_status: string }>(
      applications.map(a => a.id),
      part => admin.from('cv_documents').select('id, application_id, processing_status').in('application_id', part) as never,
      'Unable to load CVs',
    );

    return {
      positions,
      applications,
      history,
      scores: scoreRows.map(s => ({
        interviewer_id: evalMap.get(s.evaluation_id)!.interviewer_id,
        submitted_at: evalMap.get(s.evaluation_id)!.submitted_at,
        score: s.score,
      })),
      names: await this.access.getProfileNames(evaluations.map(e => e.interviewer_id)),
      scored: new Set(docs.filter(d => d.processing_status === 'completed').map(d => d.application_id)),
    };
  }

  private reached(application: ApplicationRow, data: Dataset): Set<Stage> {
    const reached = new Set<Stage>(['applied']);
    const currentIndex = FUNNEL_ORDER.indexOf(application.stage as Stage);

    if (currentIndex >= 0) FUNNEL_ORDER.slice(0, currentIndex + 1).forEach(s => reached.add(s));

    for (const h of data.history) {
      if (h.application_id !== application.id) continue;

      const index = FUNNEL_ORDER.indexOf(h.to_stage as Stage);

      if (index >= 0) FUNNEL_ORDER.slice(0, index + 1).forEach(s => reached.add(s));
    }

    if (data.scored.has(application.id)) reached.add('screened');

    return reached;
  }

  private hires(data: Dataset, from: Date, to: Date) {
    return data.applications
      .filter(a => a.stage === 'hired')
      .map(a => {
        const at = data.history.find(h => h.application_id === a.id && h.to_stage === 'hired')?.changed_at ?? a.stage_updated_at;

        return { application: a, at: new Date(at), days: (Date.parse(at) - Date.parse(a.applied_at)) / DAY_MS };
      })
      .filter(h => h.at >= from && h.at <= to && h.days >= 0);
  }

  private metrics(data: Dataset, from: Date, to: Date) {
    const inRange = data.applications.filter(a => new Date(a.applied_at) >= from && new Date(a.applied_at) <= to);
    const hires = this.hires(data, from, to);
    const shortlisted = inRange.filter(a => this.reached(a, data).has('shortlisted')).length;
    const scores = data.scores.filter(s => new Date(s.submitted_at) >= from && new Date(s.submitted_at) <= to);
    const byInterviewer = new Map<string, number[]>();

    for (const s of scores) byInterviewer.set(s.interviewer_id, [...(byInterviewer.get(s.interviewer_id) ?? []), s.score]);

    const spreads = [...byInterviewer.entries()]
      .map(([id, values]) => ({ id, name: shortName(data.names.get(id)?.full_name ?? 'Interviewer'), sd: stdDev(values), n: values.length }))
      .filter(x => x.sd !== null) as { id: string; name: string; sd: number; n: number }[];

    return {
      inRange,
      hires,
      timeToHire: hires.length ? Math.round(hires.reduce((s, h) => s + h.days, 0) / hires.length) : null,
      applications: inRange.length,
      shortlistRate: inRange.length ? round((shortlisted / inRange.length) * 100) : null,
      spreads: spreads.sort((a, b) => a.sd - b.sd),
      spread: spreads.length ? round(spreads.reduce((s, x) => s + x.sd, 0) / spreads.length, 2) : null,
    };
  }

  async departments(user: AuthUser) {
    requireRole(user, 'management', 'hr');

    const { data } = await this.access.admin().from('positions').select('department');

    return [...new Set((data ?? []).map(d => (d.department as string | null) ?? 'Other'))].sort();
  }

  async dashboard(user: AuthUser, range: string, department: string) {
    requireRole(user, 'management');

    const { from, to, months } = this.parseRange(range);
    const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));
    const data = await this.dataset(department);
    const current = this.metrics(data, from, to);
    const previous = this.metrics(data, prevFrom, from);

    // Monthly time-to-hire.
    const series: { label: string; value: number | null }[] = [];
    const end = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
    const monthCount = Math.max(months, 1) === 1 ? 4 : Math.max(months, 1);

    for (let i = monthCount - 1; i >= 0; i--) {
      const start = monthCount === 4 && months === 1
        ? new Date(to.getTime() - (i + 1) * 7 * DAY_MS)
        : new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
      const stop = monthCount === 4 && months === 1
        ? new Date(to.getTime() - i * 7 * DAY_MS)
        : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const hires = this.hires(data, start, stop);

      series.push({
        label: months === 1 ? `W${4 - i}` : MONTHS[start.getUTCMonth()],
        value: hires.length ? Math.round(hires.reduce((s, h) => s + h.days, 0) / hires.length) : null,
      });
    }

    const funnel = FUNNEL_ORDER.filter(s => s !== 'manager_review').map(stage => ({
      stage,
      label: STAGE_LABELS[stage],
      count: current.inRange.filter(a => this.reached(a, data).has(stage)).length,
    }));

    const sources = new Map<string, { applications: number; hires: number }>();

    for (const a of current.inRange) {
      const label = sourceLabel(a.source);
      const entry = sources.get(label) ?? { applications: 0, hires: 0 };

      entry.applications++;
      if (a.stage === 'hired') entry.hires++;
      sources.set(label, entry);
    }

    const totalApps = current.inRange.length || 1;

    // Screen 35 headline numbers: CVs, hires, offers and whether everyone got a reply.
    const offers = current.inRange.filter(a => this.reached(a, data).has('offer')).length;
    const finished = current.inRange.filter(a => a.stage === 'closed' || a.stage === 'hired');
    const sent = await this.access.selectIn<{ application_id: string }>(
      finished.map(a => a.id),
      part => this.access.admin().from('outcome_messages').select('application_id').in('application_id', part).eq('status', 'sent') as never,
      'Unable to load messages',
    );
    const replied = new Set(sent.map(m => m.application_id));
    const repliedCount = finished.filter(a => a.stage === 'hired' || replied.has(a.id)).length;
    const hireSources = new Map<string, number>();

    for (const h of current.hires) hireSources.set(sourceLabel(h.application.source), (hireSources.get(sourceLabel(h.application.source)) ?? 0) + 1);

    const firstMonth = series.find(x => x.value !== null) ?? null;
    const positionsWithCvs = new Set(current.inRange.map(a => a.position_id)).size;

    return {
      headline: {
        time_to_hire: current.timeToHire,
        compared_with: firstMonth && firstMonth !== series[series.length - 1] ? { label: firstMonth.label, value: firstMonth.value } : null,
        cvs: current.applications,
        positions: positionsWithCvs,
        hires: current.hires.length,
        offers,
        replied_pct: finished.length ? Math.round((repliedCount / finished.length) * 100) : null,
        finished: finished.length,
      },
      hire_sources: [...hireSources.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
      positions: (((await this.access.admin().from('positions').select('id, title, status')).data ?? []) as { id: string; title: string; status: string }[])
        .filter(p => p.status !== 'draft')
        .map(p => ({ id: p.id, title: p.title }))
        .sort((a, b) => a.title.localeCompare(b.title)),
      range: { from: from.toISOString(), to: to.toISOString(), key: range || '6m' },
      department: department || 'all',
      kpis: {
        time_to_hire: current.timeToHire,
        time_to_hire_delta: current.timeToHire !== null && previous.timeToHire !== null ? current.timeToHire - previous.timeToHire : null,
        applications: current.applications,
        applications_delta_pct: previous.applications ? round(((current.applications - previous.applications) / previous.applications) * 100, 0) : null,
        shortlist_rate: current.shortlistRate,
        shortlist_rate_delta: current.shortlistRate !== null && previous.shortlistRate !== null ? round(current.shortlistRate - previous.shortlistRate) : null,
        interviewer_spread: current.spread,
      },
      time_to_hire_series: series,
      funnel,
      interviewer_consistency: current.spreads.map(s => ({ name: s.name, sd: round(s.sd, 2), scores: s.n })),
      sources: [...sources.entries()]
        .map(([label, v]) => ({ label, pct: round((v.applications / totalApps) * 100, 0), applications: v.applications, hires: v.hires }))
        .sort((a, b) => b.pct - a.pct),
      departments: await this.departments(user),
    };
  }

  // -------------------------------------------------------------------
  // Exports (MGT-02)
  // -------------------------------------------------------------------
  private async tables(reports: ReportKey[], from: Date, to: Date, department: string | undefined): Promise<Table[]> {
    const data = await this.dataset(department);
    const m = this.metrics(data, from, to);
    const tables: Table[] = [];

    for (const key of reports) {
      if (key === 'time_to_hire') {
        tables.push({
          title: 'Time-to-hire',
          columns: ['Position', 'Department', 'Avg days', 'Hires'],
          rows: data.positions
            .map(p => {
              const hires = m.hires.filter(h => h.application.position_id === p.id);

              return [p.title, p.department ?? 'Other', hires.length ? Math.round(hires.reduce((s, h) => s + h.days, 0) / hires.length) : '—', hires.length] as (string | number)[];
            })
            .filter(r => r[3] !== 0 || data.applications.some(a => a.position_id === data.positions.find(p => p.title === r[0])?.id)),
        });
      } else if (key === 'pipeline_funnel') {
        const stages = FUNNEL_ORDER.filter(s => s !== 'manager_review');
        const counts = stages.map(stage => m.inRange.filter(a => this.reached(a, data).has(stage)).length);

        tables.push({
          title: 'Pipeline funnel',
          columns: ['Stage', 'Candidates', 'Conversion from previous'],
          rows: stages.map((stage, i) => [
            stage === 'interview' ? 'Interviewed' : STAGE_LABELS[stage],
            counts[i],
            i === 0 ? '—' : counts[i - 1] ? `${round((counts[i] / counts[i - 1]) * 100, 0)}%` : '—',
          ]),
        });
      } else if (key === 'source_of_hire') {
        const sources = new Map<string, { a: number; h: number }>();

        for (const a of m.inRange) {
          const label = sourceLabel(a.source);
          const e = sources.get(label) ?? { a: 0, h: 0 };

          e.a++;
          if (a.stage === 'hired') e.h++;
          sources.set(label, e);
        }

        tables.push({
          title: 'Source of hire',
          columns: ['Channel', 'Applications', 'Share', 'Hires'],
          rows: [...sources.entries()]
            .sort((x, y) => y[1].a - x[1].a)
            .map(([label, v]) => [label, v.a, `${round((v.a / (m.inRange.length || 1)) * 100, 0)}%`, v.h]),
        });
      } else if (key === 'interviewer_consistency') {
        tables.push({
          title: 'Interviewer scoring consistency',
          columns: ['Interviewer', 'Scores given', 'Std. deviation'],
          rows: m.spreads.map((s, i) => [`Interviewer ${i + 1}`, s.n, round(s.sd, 2)]),
        });
      }
    }

    return tables;
  }

  private parseReports(value: unknown): ReportKey[] {
    const keys = Array.isArray(value) ? value.filter(v => REPORTS.some(r => r.key === v)) : [];

    if (keys.length === 0) throw new BadRequestException('Select at least one report');

    return [...new Set(keys)] as ReportKey[];
  }

  async preview(user: AuthUser, body: { reports?: unknown; from?: string; to?: string; department?: string }) {
    requireRole(user, 'management');

    const reports = this.parseReports(body.reports);
    const { from, to } = this.parseRange(undefined, body.from, body.to);
    const [table] = await this.tables([reports[0]], from, to, body.department);

    return { ...table, rows: table.rows.slice(0, 12), total_rows: table.rows.length };
  }

  private csv(table: Table): string {
    return '﻿' + [table.columns, ...table.rows].map(r => r.map(csvCell).join(',')).join('\n');
  }

  private async pdf(tables: Table[], from: Date, to: Date, department: string): Promise<Buffer> {
    const scopeTitle = department.startsWith('position:')
      ? ((await this.access.admin().from('positions').select('title').eq('id', department.slice(9)).maybeSingle()).data?.title as string | undefined)
      : undefined;
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];

    doc.on('data', (c: Buffer) => chunks.push(c));

    const done = new Promise<Buffer>(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.fillColor('#E11D48').fontSize(10).text('HIRELENS · HIRING REPORT');
    doc.moveDown(0.3).fillColor('#111827').fontSize(18).text('Hiring report');
    doc
      .fontSize(10)
      .fillColor('#6B7280')
      .text(`${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)} · ${department === 'all' ? 'All positions' : department.startsWith('position:') ? scopeTitle ?? 'One position' : department} · totals only, no personal data`);

    for (const table of tables) {
      doc.moveDown(1.2).fillColor('#111827').fontSize(13).text(table.title);
      doc.moveDown(0.4);

      const width = (doc.page.width - 100) / table.columns.length;
      const drawRow = (cells: (string | number)[], bold: boolean) => {
        const y = doc.y;

        cells.forEach((cell, i) => {
          doc
            .font(bold ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(9)
            .fillColor(bold ? '#6B7280' : '#111827')
            .text(String(cell), 50 + i * width, y, { width: width - 6 });
        });
        doc.moveDown(0.6);

        if (doc.y > doc.page.height - 80) doc.addPage();
      };

      drawRow(table.columns, true);
      table.rows.forEach(r => drawRow(r, false));

      if (table.rows.length === 0) doc.font('Helvetica').fontSize(9).fillColor('#6B7280').text('No data in this range.', 50);

      doc.font('Helvetica');
    }

    doc.end();

    return done;
  }

  async exportReports(
    user: AuthUser | null,
    body: { reports?: unknown; from?: string; to?: string; department?: string; format?: string },
    scheduled = false,
    record = true,
  ): Promise<{ fileName: string; contentType: string; buffer: Buffer; id: string }> {
    if (user) requireRole(user, 'management');

    const reports = this.parseReports(body.reports);
    const format = body.format === 'pdf' ? 'pdf' : body.format === 'both' ? 'both' : 'csv';
    const { from, to } = this.parseRange(undefined, body.from, body.to);
    const department = body.department || 'all';
    const tables = await this.tables(reports, from, to, department);
    const stamp = to.toISOString().slice(0, 10);
    const base = reports.length === 1 ? reports[0] : 'hiring_reports';

    let fileName: string;
    let contentType: string;
    let buffer: Buffer;

    if (format === 'csv') {
      // One file Excel can open: each section under its own title.
      fileName = `${base}_${stamp}.csv`;
      contentType = 'text/csv; charset=utf-8';
      buffer = Buffer.from(
        tables.length === 1 ? this.csv(tables[0]) : '\ufeff' + tables.map(t => `${csvCell(t.title)}\n${this.csv(t).replace(/^\ufeff/, '')}`).join('\n\n'),
        'utf8',
      );
    } else if (format === 'pdf') {
      fileName = `${base}_${stamp}.pdf`;
      contentType = 'application/pdf';
      buffer = await this.pdf(tables, from, to, department);
    } else {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const JSZip = require('jszip');
      const zip = new JSZip();

      tables.forEach((t, i) => zip.file(`${reports[i]}_${stamp}.csv`, this.csv(t)));

      if (format === 'both') zip.file(`${base}_${stamp}.pdf`, await this.pdf(tables, from, to, department));

      fileName = `${base}_${stamp}.zip`;
      contentType = 'application/zip';
      buffer = await zip.generateAsync({ type: 'nodebuffer' });
    }

    if (!record) return { fileName, contentType, buffer, id: '' };

    const { data, error } = await this.access
      .admin()
      .from('report_exports')
      .insert({
        reports,
        format: format === 'csv' ? 'csv' : 'pdf',
        range_from: from.toISOString().slice(0, 10),
        range_to: to.toISOString().slice(0, 10),
        department,
        filename: fileName,
        scheduled,
        created_by: user?.id ?? null,
      })
      .select('id')
      .single();

    if (error || !data) this.access.fail('Unable to record the export');

    await this.audit.log(user?.id ?? null, 'report_exported', 'report_export', data.id, {
      actor: user ? undefined : 'system',
      reports,
      format,
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      department,
      scheduled,
    });

    return { fileName, contentType, buffer, id: data.id };
  }

  async history(user: AuthUser) {
    requireRole(user, 'management');

    const { data, error } = await this.access
      .admin()
      .from('report_exports')
      .select('id, reports, format, range_from, range_to, department, filename, scheduled, created_at')
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) this.access.fail('Unable to load exports');

    return data ?? [];
  }

  async redownload(exportId: string, user: AuthUser) {
    requireRole(user, 'management');

    if (!isUuid(exportId)) throw new BadRequestException('Invalid export');

    const { data } = await this.access.admin().from('report_exports').select('*').eq('id', exportId).maybeSingle();

    if (!data) throw new NotFoundException('Export not found');

    const format = String(data.filename).endsWith('.zip') && data.format === 'pdf' ? 'both' : data.format;
    const result = await this.exportReports(
      user,
      { reports: data.reports, from: data.range_from, to: data.range_to, department: data.department, format },
      false,
      false,
    );

    await this.audit.log(user.id, 'report_downloaded', 'report_export', exportId, { filename: data.filename });

    return { ...result, fileName: data.filename };
  }

  async schedules(user: AuthUser) {
    requireRole(user, 'management');

    const { data } = await this.access
      .admin()
      .from('report_schedules')
      .select('id, reports, format, department, active, last_run_at, created_at')
      .eq('created_by', user.id)
      .eq('active', true);

    return data ?? [];
  }

  async schedule(user: AuthUser, body: { reports?: unknown; format?: string; department?: string }) {
    requireRole(user, 'management');

    const reports = this.parseReports(body.reports);
    const format = ['csv', 'pdf', 'both'].includes(String(body.format)) ? body.format : 'csv';
    const { data, error } = await this.access
      .admin()
      .from('report_schedules')
      .insert({ reports, format, department: body.department || 'all', created_by: user.id, active: true })
      .select('id')
      .single();

    if (error || !data) this.access.fail('Unable to schedule the report');

    await this.audit.log(user.id, 'report_scheduled', 'report_schedule', data.id, { reports, format });

    return { message: 'Scheduled monthly. Each export will appear under Recent exports.' };
  }

  async cancelSchedule(user: AuthUser, scheduleId: string) {
    requireRole(user, 'management');

    await this.access.admin().from('report_schedules').update({ active: false }).eq('id', scheduleId).eq('created_by', user.id);

    return { message: 'Schedule cancelled' };
  }

  async runSchedules() {
    const { data } = await this.access.admin().from('report_schedules').select('*').eq('active', true);
    const now = new Date();

    for (const schedule of data ?? []) {
      const last = schedule.last_run_at ? new Date(schedule.last_run_at) : null;

      if (last && last.getUTCMonth() === now.getUTCMonth() && last.getUTCFullYear() === now.getUTCFullYear()) continue;

      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
      await this.exportReports(
        null,
        {
          reports: schedule.reports,
          from: from.toISOString().slice(0, 10),
          to: to.toISOString().slice(0, 10),
          department: schedule.department,
          format: schedule.format,
        },
        true,
      );

      await this.access.admin().from('report_schedules').update({ last_run_at: now.toISOString() }).eq('id', schedule.id);
    }
  }
}
