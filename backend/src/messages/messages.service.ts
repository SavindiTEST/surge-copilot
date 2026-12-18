import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole } from '../common/roles';
import { isStage, stageLabel } from '../common/stages';
import { HireLensAiService } from '../ai/hirelens-ai.service';
import { describeFlags, findPersonalCharacteristics } from '../common/content-safety';
import { PipelineService } from '../pipeline/pipeline.service';
import { Stage, STAGE_LABELS, STAGE_TRANSITIONS } from '../common/stages';
import { initials } from '../common/roles';
import { KIND_LABELS, OutcomeKind, outcomeText, qualityChecks, Tone, TONES } from './outcome-texts';

/** Screen 29: a sent message can be taken back for this long. */
export const UNDO_MS = 30_000;

export const CHECKLIST = [
  { key: 'tone', label: 'Tone is respectful and clear' },
  { key: 'placeholders', label: 'Placeholders are correct' },
  { key: 'no_scores', label: 'No scores or AI comments included' },
  { key: 'approved_by_hr', label: 'Approved by HR' },
];

const PLACEHOLDERS = ['candidate_name', 'first_name', 'position'];
const SCORE_WORDS = /\b(score[sd]?|scoring|rank(ed|ing)?|percentile|algorithm|artificial intelligence|AI (system|model|tool)|match (score|rate))\b|\b\d{1,3}\s?%/i;

interface TemplateRow {
  id: string;
  stage: string;
  name: string;
  subject: string;
  body: string;
  is_active: boolean;
  created_by: string | null;
  sort_order: number;
  created_at: string;
}

interface MessageRow {
  id: string;
  application_id: string;
  template_id: string | null;
  stage: string;
  subject: string;
  body: string;
  status: 'draft' | 'approved' | 'sent';
  ai_drafted: boolean;
  recipient_email: string | null;
  delivery_channel: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
  checklist: Record<string, boolean> | null;
  kind?: string | null;
  tone?: string | null;
  send_after?: string | null;
  send_options?: { move?: { from: Stage; to: Stage } | null; cc?: string[] } | null;
}

/** HR-08 / FR17: templates, AI drafts, HR approval, then sending. */
@Injectable()
export class MessagesService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly ai: HireLensAiService,
    private readonly pipeline: PipelineService,
  ) {}

  onModuleInit() {
    // Sends any message whose 30-second undo window has passed, even after a restart.
    this.timer = setInterval(() => void this.deliverDue().catch(() => undefined), 15_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private unknownPlaceholders(text: string): string[] {
    const found = [...text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map(m => m[1].toLowerCase());

    return [...new Set(found.filter(p => !PLACEHOLDERS.includes(p) && p !== 'position_title'))];
  }

  private validateText(subject: string, body: string) {
    if (subject.length < 3 || subject.length > 200) throw new BadRequestException('Subject must be 3–200 characters');
    if (body.length < 20 || body.length > 5000) throw new BadRequestException('Message must be 20–5000 characters');

    const unknown = this.unknownPlaceholders(`${subject} ${body}`);

    if (unknown.length) {
      throw new BadRequestException(
        `Unknown placeholder ${unknown.map(u => `{{${u}}}`).join(', ')}. Use {{first_name}}, {{candidate_name}} and {{position}}.`,
      );
    }

    const flags = findPersonalCharacteristics(`${subject} ${body}`);

    if (flags.length) throw new BadRequestException(`Remove personal characteristics: ${describeFlags(flags)}`);
  }

  private warnings(subject: string, body: string): string[] {
    const list: string[] = [];

    if (SCORE_WORDS.test(`${subject} ${body}`)) list.push('The message mentions scores, rankings or AI. Candidates should not see these.');
    if (!/\{\{\s*(candidate_name|first_name)\s*\}\}/.test(body)) list.push('The greeting has no {{first_name}} or {{candidate_name}} placeholder.');

    return list;
  }

  fill(text: string, values: { candidate_name: string; position: string }): string {
    return text
      .replace(/\{\{\s*candidate_name\s*\}\}/gi, values.candidate_name)
      .replace(/\{\{\s*first_name\s*\}\}/gi, values.candidate_name.split(/\s+/)[0])
      .replace(/\{\{\s*(position|position_title)\s*\}\}/gi, values.position);
  }

  // -------------------------------------------------------------------
  // Templates
  // -------------------------------------------------------------------
  async templates(user: AuthUser) {
    requireRole(user, 'hr');

    const { data, error } = await this.access
      .admin()
      .from('message_templates')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) this.access.fail('Unable to load templates');

    const names = await this.access.getProfileNames((data ?? []).map(t => t.created_by));

    return ((data ?? []) as TemplateRow[]).map(t => ({
      id: t.id,
      name: t.name,
      stage: t.stage,
      stage_label: stageLabel(t.stage),
      subject: t.subject.replace(/\{\{\s*position_title\s*\}\}/g, '{{position}}'),
      body: t.body.replace(/\{\{\s*position_title\s*\}\}/g, '{{position}}'),
      is_system: !t.created_by,
      created_by: t.created_by ? names.get(t.created_by)?.full_name ?? null : null,
    }));
  }

  private templateInput(body: Record<string, unknown>) {
    const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.replace(/\s+/g, ' ').trim() : '';
    const text = typeof body.body === 'string' ? body.body.replace(/\r/g, '').trim() : '';

    if (name.length < 3 || name.length > 80) throw new BadRequestException('Template name must be 3–80 characters');
    if (!isStage(body.stage)) throw new BadRequestException('Choose the stage this template is for');

    this.validateText(subject, text);

    return { name, stage: body.stage, subject, body: text };
  }

  async createTemplate(body: Record<string, unknown>, user: AuthUser) {
    requireRole(user, 'hr');

    const input = this.templateInput(body);
    const { data, error } = await this.access
      .admin()
      .from('message_templates')
      .insert({ ...input, created_by: user.id, sort_order: 100, is_active: true })
      .select('id')
      .single();

    if (error?.code === '23505') throw new ConflictException('A template with this name already exists');
    if (error || !data) this.access.fail('Unable to create the template');

    await this.audit.log(user.id, 'template_created', 'message_template', data.id, { name: input.name, stage: input.stage });

    return { id: data.id };
  }

  async updateTemplate(templateId: string, body: Record<string, unknown>, user: AuthUser) {
    requireRole(user, 'hr');

    const input = this.templateInput(body);
    const { error } = await this.access
      .admin()
      .from('message_templates')
      .update({ ...input, created_by: user.id })
      .eq('id', templateId);

    if (error?.code === '23505') throw new ConflictException('A template with this name already exists');
    if (error) this.access.fail('Unable to save the template');

    await this.audit.log(user.id, 'template_updated', 'message_template', templateId, { name: input.name });

    return { id: templateId };
  }

  // -------------------------------------------------------------------
  // Outcome templates (screen 28 "Edit templates")
  // -------------------------------------------------------------------
  private templateName(kind: OutcomeKind) {
    return `Outcome: ${KIND_LABELS[kind]}`;
  }

  /** The saved wording HR wrote for this kind, if any. Used for new Warm drafts. */
  private async savedTemplate(kind: OutcomeKind): Promise<{ id: string; subject: string; body: string } | null> {
    const { data } = await this.access
      .admin()
      .from('message_templates')
      .select('id, subject, body')
      .eq('name', this.templateName(kind))
      .eq('is_active', true)
      .maybeSingle();

    return (data as { id: string; subject: string; body: string } | null) ?? null;
  }

  async outcomeTemplates(user: AuthUser) {
    requireRole(user, 'hr');

    const kinds = Object.keys(KIND_LABELS) as OutcomeKind[];

    return Promise.all(
      kinds.map(async kind => {
        const saved = await this.savedTemplate(kind);
        const builtIn = outcomeText(kind, 'warm', { position: '{{position}}', location: null, sender: user.full_name, interviewers: [], highlight: null });

        return {
          kind,
          label: KIND_LABELS[kind],
          subject: saved?.subject ?? builtIn.subject,
          body: saved?.body ?? builtIn.body,
          custom: Boolean(saved),
        };
      }),
    );
  }

  async saveOutcomeTemplate(kind: string, body: Record<string, unknown>, user: AuthUser) {
    requireRole(user, 'hr');

    if (!(kind in KIND_LABELS)) throw new BadRequestException('Choose a message type');

    const subject = typeof body.subject === 'string' ? body.subject.replace(/\s+/g, ' ').trim() : '';
    const text = typeof body.body === 'string' ? body.body.replace(/\r/g, '').trim() : '';

    this.validateText(subject, text);

    const k = kind as OutcomeKind;
    const saved = await this.savedTemplate(k);
    const row = { name: this.templateName(k), stage: k === 'offer' ? 'offer' : 'closed', subject, body: text, created_by: user.id, is_active: true };
    const { error } = saved
      ? await this.access.admin().from('message_templates').update(row).eq('id', saved.id)
      : await this.access.admin().from('message_templates').insert({ ...row, sort_order: 50 });

    if (error) this.access.fail('Unable to save the template');

    await this.audit.log(user.id, saved ? 'template_updated' : 'template_created', 'message_template', saved?.id ?? null, { name: row.name });

    return { message: `${KIND_LABELS[k]} template saved. New drafts use it.` };
  }

  async resetOutcomeTemplate(kind: string, user: AuthUser) {
    requireRole(user, 'hr');

    if (!(kind in KIND_LABELS)) throw new BadRequestException('Choose a message type');

    const saved = await this.savedTemplate(kind as OutcomeKind);

    if (saved) {
      await this.access.admin().from('message_templates').update({ is_active: false }).eq('id', saved.id);
      await this.audit.log(user.id, 'template_updated', 'message_template', saved.id, { name: this.templateName(kind as OutcomeKind), reset: true });
    }

    return { message: 'Back to the standard wording' };
  }

  // -------------------------------------------------------------------
  // Recipients and drafts
  // -------------------------------------------------------------------
  async recipients(user: AuthUser) {
    requireRole(user, 'hr');

    const ids = await this.access.ownedPositionIds(user.id);
    const positions = new Map((await this.access.getPositions(ids)).map(p => [p.id, p]));
    const applications = (await this.access.applicationsForPositions(ids)).filter(a => !a.consent_withdrawn_at);
    const candidates = await this.access.candidatesForApplications(applications);
    const { data: decisions } = await this.access
      .admin()
      .from('hiring_decisions')
      .select('application_id, decision, created_at')
      .in('application_id', applications.map(a => a.id).slice(0, 500));

    return applications
      .map(a => {
        const candidate = candidates.get(a.id);
        const revealed = this.access.isRevealed(a);
        const decision = (decisions ?? [])
          .filter(d => d.application_id === a.id)
          .sort((x, y) => y.created_at.localeCompare(x.created_at))[0]?.decision;

        return {
          application_id: a.id,
          label: revealed ? candidate?.full_name ?? 'Candidate' : candidate?.code ?? 'Candidate',
          code: candidate?.code ?? '',
          position: positions.get(a.position_id)?.title ?? '',
          stage: a.stage,
          stage_label: stageLabel(a.stage),
          has_email: Boolean(candidate?.email),
          decision: decision ?? null,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  private async loadMessage(messageId: string, user: AuthUser) {
    if (!isUuid(messageId)) throw new BadRequestException('Invalid message');

    const { data } = await this.access.admin().from('outcome_messages').select('*').eq('id', messageId).maybeSingle();

    if (!data) throw new NotFoundException('Message not found');

    const { application, position } = await this.access.assertApplicationAccess(data.application_id, user, { hrOwner: true });

    return { message: data as MessageRow, application, position };
  }

  /** Older messages have no kind: work it out from the stage they were written for. */
  private kindOf(message: Pick<MessageRow, 'kind' | 'stage'>, application: { interview_at: string | null }): OutcomeKind | null {
    if (message.kind && message.kind in KIND_LABELS) return message.kind as OutcomeKind;
    if (message.stage === 'offer') return 'offer';
    if (message.stage === 'closed') return application.interview_at ? 'not_chosen' : 'not_shortlisted';
    return null;
  }

  /** Where a message moves the candidate when it is sent, if anywhere. */
  private moveFor(kind: string | null | undefined, stage: Stage): Stage | null {
    const target: Stage | null = kind === 'offer' ? 'offer' : kind === 'not_chosen' ? 'closed' : null;

    if (!target || target === stage) return null;

    return STAGE_TRANSITIONS[stage].includes(target) ? target : null;
  }

  private async present(message: MessageRow) {
    const application = await this.access.getApplication(message.application_id);
    const position = await this.access.getPosition(application.position_id);
    const candidate = await this.access.candidateForApplication(application);
    const revealed = this.access.isRevealed(application);
    const names = await this.access.getProfileNames([message.approved_by, message.created_by]);
    const { data: template } = message.template_id
      ? await this.access.admin().from('message_templates').select('name').eq('id', message.template_id).maybeSingle()
      : { data: null };
    const values = { candidate_name: candidate?.full_name ?? 'Candidate', position: position.title };
    const bodyFilled = this.fill(message.body, values);
    const managerIds = await this.access.positionMemberIds(position.id, 'hiring_manager');
    const managers = await this.access.getProfileNames(managerIds);
    const kind = this.kindOf(message, application);
    const move = this.moveFor(kind, application.stage);
    const pending = message.status === 'approved' && message.send_after && !message.sent_at;
    const kindLabel = kind ? KIND_LABELS[kind] : null;
    const hasBias = findPersonalCharacteristics(`${message.subject} ${message.body}`).length > 0 || SCORE_WORDS.test(`${message.subject} ${message.body}`);

    return {
      id: message.id,
      application_id: message.application_id,
      template_id: message.template_id,
      template_name: template?.name ?? kindLabel ?? stageLabel(message.stage),
      kind,
      kind_label: kindLabel ?? template?.name ?? stageLabel(message.stage),
      tone: (message.tone as Tone) ?? 'warm',
      stage: message.stage,
      candidate_stage: application.stage,
      candidate_stage_label: stageLabel(application.stage),
      to: revealed ? candidate?.full_name ?? 'Candidate' : candidate?.code ?? 'Candidate',
      initials: revealed ? initials(candidate?.full_name) : null,
      email: revealed ? candidate?.email ?? null : null,
      has_email: Boolean(candidate?.email),
      subject: message.subject,
      body: message.body,
      subject_filled: this.fill(message.subject, values),
      body_filled: bodyFilled,
      status: pending ? 'pending' : message.status,
      undo_until: pending ? message.send_after : null,
      ai_drafted: message.ai_drafted,
      edited: message.checklist?.edited === true,
      quality: qualityChecks(bodyFilled, hasBias),
      move: move ? { to: move, label: STAGE_LABELS[move] } : null,
      checklist: Object.fromEntries(CHECKLIST.map(c => [c.key, Boolean(message.checklist?.[c.key])])),
      checklist_items: CHECKLIST,
      warnings: this.warnings(message.subject, message.body),
      created_by: names.get(message.created_by ?? '')?.full_name ?? null,
      approved_by: names.get(message.approved_by ?? '')?.full_name ?? null,
      approved_at: message.approved_at,
      sent_at: message.sent_at,
      delivery_channel: message.delivery_channel,
      updated_at: message.updated_at,
      ai_enabled: Boolean(process.env.GEMINI_API_KEY),
    };
  }

  async drafts(user: AuthUser) {
    requireRole(user, 'hr');
    await this.deliverDue();

    const ids = await this.access.ownedPositionIds(user.id);
    const applications = await this.access.applicationsForPositions(ids);
    const candidates = await this.access.candidatesForApplications(applications);
    const rows = await this.access.selectIn<MessageRow>(
      applications.map(a => a.id),
      part =>
        this.access
          .admin()
          .from('outcome_messages')
          .select('*')
          .in('application_id', part) as never,
      'Unable to load messages',
    );

    const items = rows
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 300)
      .map(m => {
        const application = applications.find(a => a.id === m.application_id)!;
        const candidate = candidates.get(m.application_id);
        const revealed = this.access.isRevealed(application);
        const pending = m.status === 'approved' && m.send_after && !m.sent_at;
        const kind = this.kindOf(m, application);

        return {
          id: m.id,
          application_id: m.application_id,
          template_id: m.template_id,
          to: revealed ? candidate?.full_name ?? 'Candidate' : candidate?.code ?? 'Candidate',
          initials: revealed ? initials(candidate?.full_name) : null,
          revealed,
          kind,
          kind_label: kind ? KIND_LABELS[kind] : stageLabel(m.stage),
          stage_label: stageLabel(m.stage),
          subject: m.subject,
          status: pending ? 'pending' : m.status,
          ai_drafted: m.ai_drafted,
          updated_at: m.updated_at,
          sent_at: m.sent_at,
        };
      });

    // "Sent": one line per kind of message, with how many people received it.
    const sentGroups = new Map<string, number>();

    for (const m of items.filter(i => i.status === 'sent')) sentGroups.set(m.kind_label, (sentGroups.get(m.kind_label) ?? 0) + 1);

    const { data: invites } = await this.access
      .admin()
      .from('audit_logs')
      .select('entity_id')
      .eq('action', 'candidate_informed')
      .in('entity_id', applications.map(a => a.id).slice(0, 500));
    const received = applications.filter(a => a.notice_accepted_at).length;

    return {
      to_approve: items
        .filter(i => i.status === 'draft' || i.status === 'approved' || i.status === 'pending')
        .sort((a, b) => Number(b.kind === 'offer') - Number(a.kind === 'offer')),
      sent: [
        { label: 'Application received', count: received },
        { label: 'Interview invite', count: new Set((invites ?? []).map(i => i.entity_id)).size },
        ...[...sentGroups.entries()].map(([label, count]) => ({ label, count })),
      ].filter(g => g.count > 0),
      items,
    };
  }

  /**
   * Draft an outcome message for HR to check (never sent automatically). Uses an active
   * template for the stage if HR made one, otherwise the built-in text for the outcome.
   */
  async autoDraft(applicationId: string, kind: OutcomeKind, actorId: string | null) {
    const admin = this.access.admin();
    const { data: open } = await admin
      .from('outcome_messages')
      .select('*')
      .eq('application_id', applicationId)
      .in('status', ['draft', 'approved']);
    const application = await this.access.getApplication(applicationId);
    const existing = ((open ?? []) as MessageRow[]).find(m => this.kindOf(m, application) === kind);

    if (existing) return existing;

    const position = await this.access.getPosition(application.position_id);
    const ctx = await this.context(application.id, position.title, position.location, actorId);
    const text = (await this.savedTemplate(kind)) ?? outcomeText(kind, 'warm', ctx);
    const candidate = await this.access.candidateForApplication(application);
    const stage = kind === 'offer' ? 'offer' : 'closed';

    const { data, error } = await admin
      .from('outcome_messages')
      .insert({
        application_id: application.id,
        template_id: null,
        stage,
        subject: text.subject,
        body: text.body,
        status: 'draft',
        ai_drafted: false,
        recipient_email: candidate?.email ?? null,
        created_by: actorId,
        checklist: {},
        kind,
        tone: 'warm',
      })
      .select('*')
      .single();

    if (error || !data) this.access.fail('Unable to draft the message');

    await this.audit.log(null, 'message_drafted', 'application', application.id, {
      actor: 'rules',
      requested_by: actorId,
      position_id: position.id,
      candidate_code: candidate?.code,
      template: KIND_LABELS[kind],
    });

    return data as MessageRow;
  }

  /**
   * Removes outcome messages of one kind that HR has not recorded as told yet, because
   * the decision behind them has changed. Recorded messages are never touched.
   */
  async discardUnsent(applicationId: string, kind: OutcomeKind, actorId: string) {
    const admin = this.access.admin();
    const { data: open } = await admin
      .from('outcome_messages')
      .select('*')
      .eq('application_id', applicationId)
      .in('status', ['draft', 'approved']);
    const application = await this.access.getApplication(applicationId);
    const stale = ((open ?? []) as MessageRow[]).filter(m => this.kindOf(m, application) === kind).map(m => m.id);

    if (!stale.length) return;

    const { error } = await admin.from('outcome_messages').delete().in('id', stale).in('status', ['draft', 'approved']);

    if (error) this.access.fail('Unable to remove the old draft');

    await this.audit.log(actorId, 'message_draft_removed', 'application', applicationId, {
      position_id: application.position_id,
      template: KIND_LABELS[kind],
    });
  }

  /** Names and an approved strength used to make the draft specific to this person. */
  private async context(applicationId: string, positionTitle: string, location: string | null, actorId: string | null) {
    const admin = this.access.admin();
    const { data: evaluations } = await admin.from('interview_evaluations').select('id, interviewer_id').eq('application_id', applicationId);
    const evalIds = (evaluations ?? []).map(e => e.id);
    const { data: summaries } = evalIds.length
      ? await admin.from('interview_summaries').select('strengths, status').in('evaluation_id', evalIds).eq('status', 'approved')
      : { data: [] };
    const names = await this.access.getProfileNames([actorId, ...(evaluations ?? []).map(e => e.interviewer_id)]);
    const strength = ((summaries ?? []).flatMap(s => (s.strengths as string[]) ?? []) as string[]).find(x => !SCORE_WORDS.test(x)) ?? null;

    return {
      position: positionTitle,
      location,
      sender: names.get(actorId ?? '')?.full_name ?? 'The hiring team',
      interviewers: (evaluations ?? []).map(e => (names.get(e.interviewer_id)?.full_name ?? '').split(' ')[0]).filter(Boolean),
      highlight: strength,
    };
  }

  /** Screen 28 "Tone" and "Write again": rewrite the draft in Warm, Formal or Short. */
  async setTone(messageId: string, tone: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    if (!TONES.includes(tone as Tone)) throw new BadRequestException('Choose Warm, Formal or Short');

    const { message, application, position } = await this.loadMessage(messageId, user);

    if (message.status !== 'draft') throw new ConflictException('This message is already approved');

    let next: { subject: string; body: string } | null = null;
    let ai = false;

    const kind = this.kindOf(message, application);

    if (kind) {
      const ctx = await this.context(application.id, position.title, position.location, user.id);
      const saved = tone === 'warm' ? await this.savedTemplate(kind) : null;
      const base = saved ?? outcomeText(kind, tone as Tone, ctx);
      const rewritten = tone === 'short' || saved ? null : await this.ai.rewriteMessage(base.subject, base.body, 'warmer');

      if (
        rewritten &&
        tone === 'warm' &&
        this.unknownPlaceholders(`${rewritten.subject} ${rewritten.body}`).length === 0 &&
        findPersonalCharacteristics(rewritten.body).length === 0
      ) {
        next = rewritten;
        ai = true;
      } else {
        next = base;
      }
    } else {
      const result = await this.ai.rewriteMessage(message.subject, message.body, tone === 'short' ? 'shorter' : 'warmer');

      if (!result) throw new ServiceUnavailableException('AI rewriting is not available right now. Edit the text yourself.');

      next = result;
      ai = true;
    }

    const { data, error } = await this.access
      .admin()
      .from('outcome_messages')
      .update({
        subject: next.subject,
        body: next.body,
        tone,
        kind,
        ai_drafted: ai,
        checklist: { ...(message.checklist ?? {}), edited: false },
        updated_at: new Date().toISOString(),
      })
      .eq('id', message.id)
      .select('*')
      .single();

    if (error || !data) this.access.fail('Unable to rewrite the message');

    await this.audit.log(ai ? null : user.id, 'message_rewritten', 'application', application.id, {
      actor: ai ? 'ai_system' : undefined,
      requested_by: user.id,
      position_id: position.id,
      tone,
    });

    return this.present(data as MessageRow);
  }

  async getDraft(messageId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { message } = await this.loadMessage(messageId, user);

    return this.present(message);
  }

  async createDraft(body: { template_id?: unknown; application_id?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    if (!isUuid(body.template_id)) throw new BadRequestException('Choose a template');
    if (!isUuid(body.application_id)) throw new BadRequestException('Choose the candidate');

    const { application, position } = await this.access.assertApplicationAccess(body.application_id, user, { hrOwner: true });

    if (application.consent_withdrawn_at) throw new BadRequestException('This candidate withdrew consent');

    const { data: template } = await this.access
      .admin()
      .from('message_templates')
      .select('*')
      .eq('id', body.template_id)
      .eq('is_active', true)
      .maybeSingle();

    if (!template) throw new NotFoundException('Template not found');

    const baseSubject = String(template.subject).replace(/\{\{\s*position_title\s*\}\}/g, '{{position}}');
    const baseBody = String(template.body).replace(/\{\{\s*position_title\s*\}\}/g, '{{position}}');
    const ai = await this.ai.draftMessage(stageLabel(template.stage), baseSubject, baseBody);
    const safe =
      ai &&
      this.unknownPlaceholders(`${ai.subject} ${ai.body}`).length === 0 &&
      findPersonalCharacteristics(`${ai.subject} ${ai.body}`).length === 0 &&
      /\{\{\s*candidate_name\s*\}\}/.test(ai.body)
        ? ai
        : null;
    const candidate = await this.access.candidateForApplication(application);

    const { data, error } = await this.access
      .admin()
      .from('outcome_messages')
      .insert({
        application_id: application.id,
        template_id: template.id,
        stage: template.stage,
        subject: safe?.subject ?? baseSubject,
        body: safe?.body ?? baseBody,
        status: 'draft',
        ai_drafted: Boolean(safe),
        recipient_email: candidate?.email ?? null,
        created_by: user.id,
        checklist: {},
      })
      .select('*')
      .single();

    if (error || !data) this.access.fail('Unable to create the draft');

    await this.audit.log(safe ? null : user.id, 'message_drafted', 'application', application.id, {
      actor: safe ? 'ai_system' : undefined,
      requested_by: user.id,
      position_id: position.id,
      candidate_code: candidate?.code,
      template: template.name,
    });

    return this.present(data as MessageRow);
  }

  async updateDraft(messageId: string, body: { subject?: unknown; body?: unknown; checklist?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    const { message } = await this.loadMessage(messageId, user);

    if (message.status === 'sent') throw new ConflictException('This message was already sent');

    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const subject = typeof body.subject === 'string' ? body.subject.replace(/\s+/g, ' ').trim() : message.subject;
    const text = typeof body.body === 'string' ? body.body.replace(/\r/g, '').trim() : message.body;
    const changedText = subject !== message.subject || text !== message.body;

    if (changedText) {
      this.validateText(subject, text);
      update.subject = subject;
      update.body = text;
      update.status = 'draft';
      update.approved_by = null;
      update.approved_at = null;
      update.checklist = { ...(message.checklist ?? {}), edited: true };
    }

    if (body.checklist && typeof body.checklist === 'object') {
      const input = body.checklist as Record<string, unknown>;

      update.checklist = Object.fromEntries(CHECKLIST.map(c => [c.key, input[c.key] === true]));
    }

    const { data, error } = await this.access
      .admin()
      .from('outcome_messages')
      .update(update)
      .eq('id', message.id)
      .neq('status', 'sent')
      .select('*')
      .single();

    if (error || !data) this.access.fail('Unable to save the message');

    return this.present(data as MessageRow);
  }

  async rewrite(messageId: string, mode: unknown, user: AuthUser) {
    requireRole(user, 'hr');

    if (mode !== 'warmer' && mode !== 'shorter') throw new BadRequestException('Choose Rewrite warmer or Shorter');

    const { message, application, position } = await this.loadMessage(messageId, user);

    if (message.status === 'sent') throw new ConflictException('This message was already sent');

    const result = await this.ai.rewriteMessage(message.subject, message.body, mode);

    if (!result) throw new ServiceUnavailableException('AI rewriting is not available right now. Edit the text yourself.');

    if (this.unknownPlaceholders(`${result.subject} ${result.body}`).length || findPersonalCharacteristics(result.body).length) {
      throw new ServiceUnavailableException('The AI rewrite did not pass the checks. Edit the text yourself.');
    }

    const { data, error } = await this.access
      .admin()
      .from('outcome_messages')
      .update({
        subject: result.subject,
        body: result.body,
        ai_drafted: true,
        status: 'draft',
        approved_by: null,
        approved_at: null,
        checklist: { ...(message.checklist ?? {}), approved_by_hr: false },
        updated_at: new Date().toISOString(),
      })
      .eq('id', message.id)
      .select('*')
      .single();

    if (error || !data) this.access.fail('Unable to save the rewrite');

    await this.audit.log(null, 'message_rewritten', 'application', application.id, {
      actor: 'ai_system',
      requested_by: user.id,
      position_id: position.id,
      mode,
    });

    return this.present(data as MessageRow);
  }

  /**
   * Screen 29: approve and send. The stage moves at once; the email leaves after 30 seconds
   * unless HR presses Undo.
   */
  async approveAndSend(messageId: string, body: { checklist?: unknown; move_stage?: unknown; told?: unknown }, user: AuthUser) {
    requireRole(user, 'hr');

    if (body.told !== true) throw new BadRequestException('Confirm that you have told the candidate');

    const { message, application, position } = await this.loadMessage(messageId, user);

    if (message.status === 'sent') throw new ConflictException('This message is already confirmed');
    if (message.status === 'approved' && message.send_after) throw new ConflictException('This message is already being recorded');

    this.validateText(message.subject, message.body);

    if (SCORE_WORDS.test(`${message.subject} ${message.body}`)) {
      throw new BadRequestException('Remove scores, rankings and AI comments first');
    }

    const candidate = await this.access.candidateForApplication(application);
    const target = body.move_stage === true ? this.moveFor(this.kindOf(message, application), application.stage) : null;
    let move: { from: Stage; to: Stage } | null = null;

    if (target) {
      const reason = target === 'closed' ? 'Not chosen after interview' : 'Offer made';

      await this.pipeline.applyMove(application, target, reason, user);
      move = { from: application.stage, to: target };
    }

    const now = new Date();
    const sendAfter = new Date(now.getTime() + UNDO_MS).toISOString();
    const { error } = await this.access
      .admin()
      .from('outcome_messages')
      .update({
        status: 'approved',
        checklist: { ...(message.checklist ?? {}), ...Object.fromEntries(CHECKLIST.map(c => [c.key, true])) },
        approved_by: user.id,
        approved_at: now.toISOString(),
        send_after: sendAfter,
        send_options: { move },
        updated_at: now.toISOString(),
      })
      .eq('id', message.id)
      .neq('status', 'sent');

    if (error) this.access.fail('Unable to approve the message');

    await this.audit.log(user.id, 'message_approved', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      subject: this.fill(message.subject, { candidate_name: candidate?.full_name ?? 'Candidate', position: position.title }),
      moved_to: move?.to ?? null,
    });

    setTimeout(() => void this.deliver(message.id).catch(() => undefined), UNDO_MS + 500);

    return { message: 'Recorded. You can undo for 30 seconds.', undo_until: sendAfter, moved_to: move ? STAGE_LABELS[move.to] : null };
  }

  /** Take a message back within 30 seconds, and put the candidate back where they were. */
  async undo(messageId: string, user: AuthUser) {
    requireRole(user, 'hr');

    const { message, application, position } = await this.loadMessage(messageId, user);

    if (message.status !== 'approved' || !message.send_after) throw new ConflictException('There is nothing to undo');
    if (Date.parse(message.send_after) <= Date.now()) throw new ConflictException('Too late to undo: the confirmation is recorded');

    const { data, error } = await this.access
      .admin()
      .from('outcome_messages')
      .update({ status: 'draft', approved_by: null, approved_at: null, send_after: null, send_options: null, updated_at: new Date().toISOString() })
      .eq('id', message.id)
      .eq('status', 'approved')
      .select('id')
      .maybeSingle();

    if (error || !data) throw new ConflictException('Too late to undo: the confirmation is recorded');

    const move = message.send_options?.move;

    if (move && application.stage === move.to) {
      const now = new Date().toISOString();

      await this.access
        .admin()
        .from('applications')
        .update({ stage: move.from, stage_updated_at: now, updated_at: now, closed_reason: null })
        .eq('id', application.id);
      await this.pipeline.recordHistory(application.id, move.to, move.from, 'Undo: message taken back', user.id);
    }

    await this.audit.log(user.id, 'message_send_undone', 'application', application.id, { position_id: position.id, stage_restored: move?.from ?? null });

    return this.getDraft(message.id, user);
  }

  /** Record that HR told the candidate, once the undo time is over. Nothing is sent. */
  async deliver(messageId: string) {
    const admin = this.access.admin();
    const { data } = await admin.from('outcome_messages').select('*').eq('id', messageId).maybeSingle();
    const message = data as MessageRow | null;

    if (!message || message.status !== 'approved' || !message.send_after || Date.parse(message.send_after) > Date.now()) return;

    // Claim it first, so two runs never record the same message.
    const now = new Date().toISOString();
    const { data: claimed } = await admin
      .from('outcome_messages')
      .update({ status: 'sent', sent_at: now, updated_at: now })
      .eq('id', message.id)
      .eq('status', 'approved')
      .select('id')
      .maybeSingle();

    if (!claimed) return;

    const application = await this.access.getApplication(message.application_id);
    const position = await this.access.getPosition(application.position_id);
    const candidate = await this.access.candidateForApplication(application);
    const values = { candidate_name: candidate?.full_name ?? 'Candidate', position: position.title };
    const subject = this.fill(message.subject, values);

    await admin
      .from('outcome_messages')
      .update({ recipient_email: candidate?.email ?? null, delivery_channel: 'manual' })
      .eq('id', message.id);

    await this.audit.log(message.approved_by, 'message_sent', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      subject,
      kind: message.kind ?? null,
      approved_by_name: (await this.access.getProfileNames([message.approved_by])).get(message.approved_by ?? '')?.full_name ?? null,
      channel: 'manual',
    });
  }

  /** Catch-up for messages whose timer was lost (for example after a restart). */
  async deliverDue() {
    const { data } = await this.access
      .admin()
      .from('outcome_messages')
      .select('id, send_after')
      .eq('status', 'approved')
      .lte('send_after', new Date().toISOString());

    for (const row of data ?? []) await this.deliver(row.id as string).catch(() => undefined);
  }
}
