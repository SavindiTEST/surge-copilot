import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { ApplicationRow } from '../common/access.service';
import { SettingsService } from '../common/settings.service';
import { DataDeletionService } from './data-deletion.service';
import { ON_VERCEL } from '../common/runtime';

const MAX_TOTAL_MONTHS = 24;
const SOON_DAYS = 60;
export const HOLD_REASONS = ['Dispute', 'Legal claim', 'Investigation'];

function addMonths(iso: string, months: number) {
  const date = new Date(iso);
  const day = date.getUTCDate();

  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  date.setUTCDate(Math.min(day, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()));

  return date.toISOString();
}

const RUN_EVERY_MS = 12 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;

/**
 * CAN-02 / HR-12: data is deleted automatically when the stated
 * retention period ends. Runs a minute after start-up and then every
 * 12 hours. Disable with RETENTION_JOB_ENABLED=false. On the live site
 * (Vercel) timers are unreliable, so the daily cron job runs it instead.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly deletion: DataDeletionService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit() {
    if (process.env.RETENTION_JOB_ENABLED === 'false' || ON_VERCEL) {
      return;
    }

    const run = () => {
      this.runRetention().catch(error =>
        console.error(
          'Retention job failed:',
          error instanceof Error ? error.message : 'Unknown error',
        ),
      );
    };

    this.timers.push(setTimeout(run, FIRST_RUN_DELAY_MS));
    this.timers.push(setInterval(run, RUN_EVERY_MS));
  }

  onModuleDestroy() {
    this.timers.forEach(timer => clearTimeout(timer));
  }

  async preview(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);

    if (positionIds.length === 0) {
      return { expired: 0, next_due: null };
    }

    const admin = this.access.admin();
    const now = new Date().toISOString();

    const [{ count, error }, { data: next, error: nextError }] = await Promise.all([
      admin
        .from('applications')
        .select('id', { count: 'exact', head: true })
        .in('position_id', positionIds)
        .lt('retention_until', now),
      admin
        .from('applications')
        .select('retention_until')
        .in('position_id', positionIds)
        .gte('retention_until', now)
        .order('retention_until', { ascending: true })
        .limit(1),
    ]);

    if (error || nextError) {
      return { expired: 0, next_due: null };
    }

    return {
      expired: count ?? 0,
      next_due: next?.[0]?.retention_until ?? null,
    };
  }

  private isPending(a: ApplicationRow) {
    return Boolean(a.intake_batch) && !a.notice_accepted_at;
  }

  private deleteOn(a: ApplicationRow, pendingDays: number) {
    if (this.isPending(a)) return new Date(new Date(a.applied_at).getTime() + pendingDays * 864e5).toISOString();

    return a.retention_until;
  }

  /** Screen 31: totals and the "Deleting soon" list. */
  async overview(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);
    const positions = new Map((await this.access.getPositions(positionIds)).map(p => [p.id, p]));
    const applications = await this.access.applicationsForPositions(positionIds);
    const candidates = await this.access.candidatesForApplications(applications);
    const now = Date.now();
    const pendingDays = await this.settings.pendingConsentDays();
    const retention = await this.settings.retentionMonths();
    const yearStart = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1)).toISOString();
    const { data: deletedRows } = positionIds.length
      ? await this.access
          .admin()
          .from('data_requests')
          .select('id, request_type, completed_at, position_id')
          .in('position_id', positionIds)
          .eq('status', 'completed')
          .gte('completed_at', yearStart)
      : { data: [] };
    const deletedThisYear = (deletedRows ?? []).filter(r => ['retention_expiry', 'deletion'].includes(r.request_type)).length;

    const rows = applications
      .map(a => {
        const deleteOn = this.deleteOn(a, pendingDays);
        const days = deleteOn ? Math.ceil((new Date(deleteOn).getTime() - now) / 864e5) : null;
        const pending = this.isPending(a);
        const months = retention;
        const extended = a.retention_extended_months ?? 0;
        const proof = (a.retention_proof ?? []).at(-1) ?? null;
        let state: { text: string; tone: string; icon: string };
        let action: string;

        if (a.retention_hold) {
          state = { text: `On hold: ${(a.retention_hold_reason ?? 'legal').toLowerCase()}`, tone: 'b', icon: 'pauseCircle' };
          action = 'release';
        } else if (pending) {
          state = { text: a.retention_reminded_at ? 'Reminded' : 'Waiting for reply', tone: 'a', icon: 'alertCircle' };
          action = 'remind';
        } else if (extended > 0) {
          state = { text: `Agreed to ${extended} more months`, tone: 'g', icon: 'checkCircle' };
          action = 'view';
        } else {
          state = {
            text: days !== null && days <= 0 ? 'Due today' : `In ${days} day${days === 1 ? '' : 's'}`,
            tone: days !== null && days <= 30 ? 'a' : 'n',
            icon: 'alertCircle',
          };
          action = 'extend';
        }

        return {
          application_id: a.id,
          code: candidates.get(a.id)?.code ?? '—',
          name: candidates.get(a.id)?.full_name ?? '',
          position: positions.get(a.position_id)?.title ?? '',
          rule: pending ? `Pending consent, ${pendingDays} days` : `${months} months after close`,
          delete_on: deleteOn,
          days,
          hold: Boolean(a.retention_hold),
          hold_reason: a.retention_hold_reason ?? null,
          pending,
          extended_months: extended,
          months_total: months + extended,
          can_extend: !pending && !a.retention_hold && months + extended + 6 <= MAX_TOTAL_MONTHS,
          proof,
          state,
          action,
        };
      })
      .filter(r => r.delete_on && (r.hold || r.pending || r.extended_months > 0 || (r.days ?? 999) <= SOON_DAYS))
      .sort((a, b) => (a.delete_on ?? '').localeCompare(b.delete_on ?? '') || a.code.localeCompare(b.code));

    return {
      totals: {
        deleting_30: rows.filter(r => !r.hold && !r.pending && (r.days ?? 999) <= 30).length,
        on_hold: applications.filter(a => a.retention_hold).length,
        pending: applications.filter(a => this.isPending(a)).length,
        deleted_year: deletedThisYear,
      },
      rows,
      pending_days: pendingDays,
      hold_reasons: HOLD_REASONS,
      max_total_months: MAX_TOTAL_MONTHS,
    };
  }

  private async load(applicationId: string, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(applicationId)) throw new BadRequestException('Invalid candidate');

    return this.access.assertApplicationAccess(applicationId, user, { hrOwner: true });
  }

  /** Screen 31: pause deletion for a legal reason. */
  async hold(applicationId: string, body: { reason?: unknown }, user: AuthUser) {
    const { application, position } = await this.load(applicationId, user);
    const reason = HOLD_REASONS.find(r => r === body.reason);

    if (!reason) throw new BadRequestException('Choose why the CV is on hold');
    if (application.retention_hold) throw new ConflictException('This CV is already on hold');

    await this.access.admin().from('applications').update({ retention_hold: true, retention_hold_reason: reason }).eq('id', application.id);
    await this.audit.log(user.id, 'retention_hold', 'application', application.id, { position_id: position.id, reason });

    return { message: `On hold: ${reason.toLowerCase()}. Deletion is paused.` };
  }

  async release(applicationId: string, user: AuthUser) {
    const { application, position } = await this.load(applicationId, user);

    if (!application.retention_hold) throw new ConflictException('This CV is not on hold');

    await this.access.admin().from('applications').update({ retention_hold: false, retention_hold_reason: null }).eq('id', application.id);
    await this.audit.log(user.id, 'retention_released', 'application', application.id, { position_id: position.id });

    return { message: 'Hold released. Deletion restarts on the usual date.' };
  }

  /** Screen 31: the reminder HR passes on to a candidate whose consent is still pending. */
  async reminder(applicationId: string, user: AuthUser) {
    const { application, position } = await this.load(applicationId, user);

    if (!this.isPending(application)) throw new ConflictException('This candidate is not waiting on consent');

    const candidate = await this.access.candidateForApplication(application);
    const deleteOn = new Date(this.deleteOn(application, await this.settings.pendingConsentDays())!).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const text = [
      `Dear ${candidate?.full_name ?? 'candidate'},`,
      '',
      `We received your CV for the ${position.title} role. Before we read it, we need you to confirm that you have read how we use AI in hiring.`,
      '',
      `Please confirm this to us. If we do not hear from you by ${deleteOn}, we will delete your CV without reading it.`,
      '',
      'With our best wishes,',
      'The Hiring Team',
    ].join('\n');

    return { name: candidate?.full_name ?? 'the candidate', contact: candidate?.email ?? null, text };
  }

  /** HR confirms they have reminded the candidate. */
  async remind(applicationId: string, body: { told?: unknown }, user: AuthUser) {
    if (body.told !== true) throw new BadRequestException('Confirm that you have reminded the candidate');

    const { application, position } = await this.load(applicationId, user);

    if (!this.isPending(application)) throw new ConflictException('This candidate is not waiting on consent');

    const candidate = await this.access.candidateForApplication(application);

    await this.access.admin().from('applications').update({ retention_reminded_at: new Date().toISOString() }).eq('id', application.id);
    await this.audit.log(user.id, 'consent_reminder_sent', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
    });

    return { message: 'Reminder recorded' };
  }

  /** Screen 32: extend by 6 or 12 months, only with recorded agreement, never past 24 months in total. */
  async extend(
    applicationId: string,
    body: { months?: unknown; proof_name?: unknown; proof_note?: unknown; received_on?: unknown; proof_kind?: unknown },
    user: AuthUser,
  ) {
    const { application, position } = await this.load(applicationId, user);
    const months = Number(body.months);
    const name = typeof body.proof_name === 'string' ? body.proof_name.trim().slice(0, 200) : '';
    const note = typeof body.proof_note === 'string' ? body.proof_note.trim().slice(0, 1000) : '';
    const receivedOn = typeof body.received_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.received_on) ? body.received_on : null;

    if (![6, 12].includes(months)) throw new BadRequestException('Choose 6 or 12 months');
    if (!name && !note) throw new BadRequestException("Attach the candidate's agreement first");
    if (!receivedOn) throw new BadRequestException('Add the date the candidate agreed');
    if (new Date(receivedOn).getTime() > Date.now() + 864e5) throw new BadRequestException('The agreement date cannot be in the future');
    if (application.retention_hold) throw new ConflictException('Release the hold before extending');
    if (this.isPending(application)) throw new ConflictException('The candidate has not confirmed the AI-use notice yet');
    if (!application.retention_until) throw new ConflictException('This CV has no delete date');

    const base = await this.settings.retentionMonths();
    const already = application.retention_extended_months ?? 0;

    if (base + already + months > MAX_TOTAL_MONTHS) {
      throw new BadRequestException(`The total can never pass ${MAX_TOTAL_MONTHS} months. ${Math.max(0, MAX_TOTAL_MONTHS - base - already)} months are left.`);
    }

    const newDate = addMonths(application.retention_until, months);
    const proof = [
      ...(application.retention_proof ?? []),
      {
        kind: body.proof_kind === 'note' ? 'note' : 'email',
        name: name || 'Note of the candidate’s agreement',
        note,
        received_on: receivedOn,
        months,
        by: user.id,
        at: new Date().toISOString(),
      },
    ];

    await this.access
      .admin()
      .from('applications')
      .update({ retention_until: newDate, retention_extended_months: already + months, retention_proof: proof })
      .eq('id', application.id);

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'retention_extended', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      months,
      from: application.retention_until,
      to: newDate,
    });

    return { message: `Kept for ${months} more months`, delete_on: newDate };
  }

  /** Screen 31: Export list. Downloads the list and logs it. */
  async exportCsv(user: AuthUser) {
    const { rows } = await this.overview(user);
    const cell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['Candidate', 'Position', 'Rule', 'Delete on', 'State'].map(cell).join(','),
      ...rows.map(r => [r.code, r.position, r.rule, r.delete_on?.slice(0, 10), r.state.text].map(cell).join(',')),
    ];

    await this.audit.log(user.id, 'retention_list_exported', 'retention', null, { rows: rows.length });

    return { fileName: `retention-${new Date().toISOString().slice(0, 10)}.csv`, csv: lines.join('\n') };
  }

  async runForHr(user: AuthUser) {
    requireRole(user, 'hr');

    const positionIds = await this.access.ownedPositionIds(user.id);

    return this.runRetention(positionIds, user.id);
  }

  async runRetention(positionIds?: string[], actorId: string | null = null) {
    if (this.running) {
      return { deleted: 0, message: 'A retention run is already in progress' };
    }

    if (positionIds && positionIds.length === 0) {
      return { deleted: 0, message: 'No positions to check' };
    }

    this.running = true;

    try {
      const admin = this.access.admin();

      let query = admin
        .from('applications')
        .select('id, position_id, retention_until, retention_hold')
        .lt('retention_until', new Date().toISOString())
        .limit(100);

      if (positionIds) {
        query = query.in('position_id', positionIds);
      }

      const { data: expiredRows, error } = await query;

      if (error) {
        throw new Error('Unable to find expired applications');
      }

      // Records on legal hold are never deleted until the hold is released.
      const expired: { id: string; position_id: string; retention_until: string; reason?: string }[] = (
        (expiredRows ?? []) as { id: string; position_id: string; retention_until: string; retention_hold?: boolean }[]
      ).filter(a => !a.retention_hold);

      // Design v3: a CV whose consent never arrived is deleted after the grace period (screen 33).
      let pendingQuery = admin
        .from('applications')
        .select('id, position_id, retention_until, applied_at')
        .is('notice_accepted_at', null)
        .not('intake_batch', 'is', null)
        .lt('applied_at', new Date(Date.now() - (await this.settings.pendingConsentDays()) * 864e5).toISOString())
        .limit(100);

      if (positionIds) pendingQuery = pendingQuery.in('position_id', positionIds);

      const { data: pending } = await pendingQuery;

      for (const p of (pending ?? []) as { id: string; position_id: string; retention_until: string }[]) {
        if (!expired.some(e => e.id === p.id)) expired.push({ ...p, reason: 'consent' });
      }

      let deleted = 0;

      for (const application of expired ?? []) {
        const reference = `DR-${randomBytes(4).toString('hex').toUpperCase()}`;

        const { data: request, error: requestError } = await admin
          .from('data_requests')
          .insert({
            reference_code: reference,
            application_id: application.id,
            candidate_id: null,
            position_id: application.position_id,
            request_type: 'retention_expiry',
            status: 'logged',
            source: 'system',
            logged_by: actorId,
          })
          .select('id')
          .single();

        if (requestError || !request) {
          console.error('Retention: could not log request for an application');
          continue;
        }

        await this.deletion.deleteApplicationData(application.id);

        await admin
          .from('data_requests')
          .update({
            status: 'completed',
            completed_by: actorId,
            completed_at: new Date().toISOString(),
            outcome:
              application.reason === 'consent'
                ? 'Consent was not received in time. The CV was deleted without being read.'
                : `Retention period ended on ${application.retention_until}. Application data deleted automatically.`,
          })
          .eq('id', request.id);

        await this.audit.log(actorId, 'retention_deletion', 'data_request', request.id, {
          reference_code: reference,
        });

        deleted++;
      }

      return {
        deleted,
        message:
          deleted > 0
            ? `${deleted} expired application(s) deleted.`
            : 'No applications have passed their retention date.',
      };
    } finally {
      this.running = false;
    }
  }
}
