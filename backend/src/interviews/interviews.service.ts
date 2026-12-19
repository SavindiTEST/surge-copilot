import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AccessService, ApplicationRow, PositionRow } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, initials, isUuid, requireRole, isTestAccount } from '../common/roles';
import { stageLabel } from '../common/stages';
import { AiService } from '../ai/ai.service';
import { HireLensAiService } from '../ai/hirelens-ai.service';
import { ProfilesService } from '../intake/profiles.service';
import {
  containsHiringRecommendation,
  describeFlags,
  findPersonalCharacteristics,
  removeHiringRecommendations,
} from '../common/content-safety';

export const RUBRIC = [
  { name: 'Technical knowledge', short: 'Technical knowledge', description: 'Explains code clearly, knows why it works' },
  { name: 'Problem solving', short: 'Problem solving', description: 'Breaks a problem down and tests ideas' },
  { name: 'Communication', short: 'Communication', description: 'Clear, listens, checks understanding' },
  { name: 'Teamwork', short: 'Teamwork', description: 'Works with others, handles disagreement' },
  { name: 'Learning mindset', short: 'Learning mindset', description: 'Curious, acts on feedback' },
];

export const ANCHORS = [
  { score: 5, label: 'Exceptional', text: 'clear evidence of expert-level, with examples' },
  { score: 4, label: 'Strong', text: 'meets the bar with good examples' },
  { score: 3, label: 'Adequate', text: 'some evidence, gaps remain' },
  { score: 2, label: 'Weak', text: 'limited evidence' },
  { score: 1, label: 'No evidence', text: '' },
];

const DEFAULT_CORE = [
  { text: 'Tell us about a project you are proud of. What was your role, and what would you do differently today?', minutes: 5 },
  { text: 'How do you approach a problem you have not seen before? Walk us through a recent example.', minutes: 5 },
  { text: 'Describe a time you disagreed with a teammate about a technical decision. How was it resolved?', minutes: 5 },
];

const PLANNED_MINUTES = 45;
const INTERVIEW_STAGES = ['interview', 'manager_review', 'offer'];
/** Saved scores can be changed only while no offer or final outcome exists. */
const EDITABLE_STAGES = ['interview', 'manager_review'];
/** Notes are optional, but the database needs some text in the column. */
const NO_NOTE = '—';
export const noteText = (note: unknown) => (typeof note === 'string' && note !== NO_NOTE ? note : '');
const PACK_STAGES = ['shortlisted', 'interview', 'manager_review', 'offer'];
const SOFT_SKILL = /mentor|coach|communicat|leader|collaborat|agile|scrum|stakeholder|team/i;

export function shortCriterion(name: string): string {
  return RUBRIC.find(r => r.name === name)?.short ?? name.replace(/\s*\(.*\)$/, '');
}

interface Gap {
  key: string;
  label: string;
  tag: string;
  detail: string;
  skill: string;
  kind: 'missing' | 'partial' | 'years' | 'employment' | 'verify' | 'general';
  nice: boolean;
}

/** A pack always has at least this many tailored questions. */
const MIN_TAILORED = 3;
/** The interviewer can ask for between 1 and 20 tailored questions per generation, and generate more as often as needed. */
const MIN_REQUESTED = 1;
const MAX_REQUESTED = 20;
/** Tailored plus custom questions in one pack. */
const MAX_PACK_QUESTIONS = 50;

/** What a good answer looks like, shown under each tailored question. */
const HINTS: Record<Gap['kind'], string[]> = {
  missing: [
    'A good answer names the closest real experience and a clear plan to learn the rest.',
    'Look for sensible trade-offs, not a textbook definition.',
    'Look for a concrete first step, not only enthusiasm.',
  ],
  partial: [
    'Look for a real example, not only a definition.',
    'A good answer explains what went wrong and what they changed.',
    'Look for habits that keep the work reliable over time.',
  ],
  years: ['Look for specific trade-offs and what they would change now.', 'A good answer owns the mistake and the fix.', 'Look for detail that shows the level they work at.'],
  verify: ['Look for their own part, not the team\'s.', 'A good answer explains how they checked the result.', 'Look for a clear order of investigation and the reasons for it.'],
  employment: [],
  general: ['Look for a concrete example with a clear result.'],
};

interface QuestionRow {
  id: string;
  pack_id: string;
  question_text: string;
  question_type: 'gap' | 'custom';
  requirement_id: string | null;
  skill_name: string | null;
  sort_order: number;
  title: string | null;
  gap_label: string | null;
  minutes: number;
  follow_ups: string[];
}

/** INT-01 / INT-02 / INT-03: question packs, rubric scoring, AI summaries. */
@Injectable()
export class InterviewsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly aiService: AiService,
    private readonly ai: HireLensAiService,
    private readonly profiles: ProfilesService,
  ) {}

  // -------------------------------------------------------------------
  // Shared helpers
  // -------------------------------------------------------------------
  private async assertInterviewer(applicationId: string, user: AuthUser, allowHr = false) {
    if (!isUuid(applicationId)) throw new BadRequestException('Invalid candidate');

    requireRole(user, ...(allowHr ? (['interviewer', 'hr'] as const) : (['interviewer'] as const)));

    const { application, position } = await this.access.assertApplicationAccess(applicationId, user, {
      interviewer: true,
      hrOwner: allowHr,
    });

    if (application.consent_withdrawn_at) throw new ForbiddenException('This candidate withdrew consent');

    return { application, position };
  }

  async ensureCriteria(positionId: string) {
    const admin = this.access.admin();
    const { data, error } = await admin
      .from('rubric_criteria')
      .select('id, name, description, sort_order')
      .eq('position_id', positionId)
      .order('sort_order', { ascending: true });

    if (error) this.access.fail('Unable to load the rubric');

    if (data && data.length > 0) return data;

    const { data: created, error: insertError } = await admin
      .from('rubric_criteria')
      .insert(RUBRIC.map((r, i) => ({ position_id: positionId, name: r.name, description: r.description, sort_order: i })))
      .select('id, name, description, sort_order');

    if (insertError || !created) this.access.fail('Unable to create the rubric');

    return created.sort((a, b) => a.sort_order - b.sort_order);
  }

  async coreQuestions(positionId: string) {
    const admin = this.access.admin();
    const { data, error } = await admin
      .from('position_core_questions')
      .select('id, question_text, minutes, sort_order')
      .eq('position_id', positionId)
      .order('sort_order', { ascending: true });

    if (error) this.access.fail('Unable to load core questions');

    if (data && data.length > 0) return data;

    const { data: created, error: insertError } = await admin
      .from('position_core_questions')
      .insert(DEFAULT_CORE.map((q, i) => ({ position_id: positionId, question_text: q.text, minutes: q.minutes, sort_order: i })))
      .select('id, question_text, minutes, sort_order');

    if (insertError || !created) this.access.fail('Unable to create core questions');

    return created.sort((a, b) => a.sort_order - b.sort_order);
  }

  private async gapsFor(
    application: ApplicationRow,
    position: PositionRow,
  ): Promise<{ gaps: Gap[]; verify: Gap[]; score: number | null }> {
    const requirements = position.status === 'approved' ? await this.access.getApprovedRequirements(position.id) : [];
    const snapshot = (await this.profiles.snapshots([application], [position], new Map([[position.id, requirements]]))).get(
      application.id,
    );
    const gaps: Gap[] = [];
    const verify: Gap[] = [];
    const order = { high: 0, medium: 1, low: 2 } as const;

    const sorted = [...requirements].sort(
      (a, b) =>
        (a.requirement_type === b.requirement_type ? 0 : a.requirement_type === 'must_have' ? -1 : 1) ||
        order[a.importance] - order[b.importance],
    );

    for (const requirement of sorted) {
      const strength = snapshot?.results.find(r => r.requirement_id === requirement.id)?.strength ?? 'missing';

      if (strength === 'strong' || strength === 'met') {
        // Claims shown in the CV are still worth confirming with a specific example.
        if (requirement.requirement_type === 'must_have') {
          verify.push({
            key: requirement.id,
            label: `Confirm ${requirement.skill_name} depth`,
            // "verify:" marks a question that confirms a CV claim rather than a gap.
            tag: `verify:${requirement.skill_name}`.slice(0, 60),
            detail: 'Must-have skill shown in the CV — ask for one specific example to confirm depth and ownership',
            skill: requirement.skill_name,
            kind: 'verify',
            nice: false,
          });
        }

        continue;
      }

      const name = requirement.skill_name;
      const nice = requirement.requirement_type === 'nice_to_have';
      const years = /\d+\s*\+?\s*(years?|yrs?)/i.test(name);

      if (years) {
        gaps.push({ key: requirement.id, label: `Under ${name.toLowerCase()}`, tag: 'experience depth', detail: name, skill: name, kind: 'years', nice });
      } else if (strength === 'missing') {
        const soft = SOFT_SKILL.test(name);

        gaps.push({
          key: requirement.id,
          label: soft ? `No ${name.toLowerCase()} evidence` : `No ${name} on CV`,
          tag: name.length > 22 ? name.split(/\s+/).slice(0, 2).join(' ').toLowerCase() : name,
          detail: `${nice ? 'Nice-to-have' : 'Must-have'} skill not found in the CV`,
          skill: name,
          kind: 'missing',
          nice,
        });
      } else {
        gaps.push({
          key: requirement.id,
          label: `${name} unclear`,
          tag: `${name.split(/\s+/)[0]} ownership`.toLowerCase().replace(/^(\w)/, c => c),
          detail: `${nice ? 'Nice-to-have' : 'Must-have'} skill only partly shown in the CV`,
          skill: name,
          kind: 'partial',
          nice,
        });
      }
    }

    for (const employment of snapshot?.profile?.structured?.employment_gaps ?? []) {
      gaps.push({
        key: `employment-${employment.label}`,
        label: employment.label,
        tag: 'employment gap',
        detail: 'Shown for context only. No question is generated about employment gaps.',
        skill: '',
        kind: 'employment',
        nice: false,
      });
    }

    return { gaps, verify, score: snapshot?.score?.score ?? null };
  }

  private templateQuestions(gap: Gap, variant = 0) {
    const skill = gap.skill;
    const sets: Record<Gap['kind'], { title: string; question: string }[]> = {
      missing: [
        {
          title: gap.nice ? `${skill} (nice-to-have)` : skill,
          question: `Your CV doesn't mention ${skill}. Tell me about the closest experience you have, and how you would get productive with it in this role.`,
        },
        {
          title: gap.nice ? `${skill} (nice-to-have)` : skill,
          question: `How would you decide whether ${skill} is the right choice for a new feature? Walk me through the trade-offs you would weigh.`,
        },
        {
          title: gap.nice ? `${skill} (nice-to-have)` : skill,
          question: `Describe a time you had to learn a tool or technique quickly to deliver something. What did you do in the first week?`,
        },
      ],
      partial: [
        { title: skill, question: `Walk me through a piece of work involving ${skill} that you owned end to end — what happened when something went wrong?` },
        { title: skill, question: `What is the hardest problem you have solved with ${skill}? What would you do differently today?` },
        { title: skill, question: `How do you make sure work involving ${skill} stays reliable as the team and the code grow?` },
      ],
      years: [
        { title: 'Technical depth', question: 'Tell me about the most complex system you have worked on. What were the hardest trade-offs, and what would you change today?' },
        { title: 'Technical depth', question: 'Describe a technical decision you made that turned out to be wrong. How did you notice, and what did you do?' },
        { title: 'Technical depth', question: 'Which part of your recent work best shows the level you are working at now? Take me through it in detail.' },
      ],
      verify: [
        { title: skill, question: `Your CV mentions ${skill}. Pick one piece of work where you used it and walk me through your own part, step by step.` },
        { title: skill, question: `What is the most difficult problem you have solved with ${skill}? How did you know your solution worked?` },
        { title: skill, question: `Imagine you inherit a ${skill} codebase that keeps causing problems. What would you look at first, and why?` },
      ],
      employment: [],
      general: [
        { title: 'Recent work', question: 'Take me through a recent piece of work you are proud of. What was your own part, and what was the result?' },
        { title: 'Ownership', question: 'Tell me about a time something you built did not work as planned. How did you find out, and what did you do next?' },
        { title: 'Learning', question: 'What is something you learned recently that changed how you work? How did you put it into practice?' },
        { title: 'Collaboration', question: 'Describe a time you needed help from someone outside your team to finish a task. How did you approach it?' },
        { title: 'Feedback', question: 'Tell me about a piece of feedback on your work that you disagreed with at first. What did you do with it?' },
        { title: 'Priorities', question: 'Describe a time you had more work than you could finish. How did you decide what to do first?' },
        { title: 'Quality', question: 'How do you check your own work before you hand it over? Give me a recent example.' },
        { title: 'Explaining', question: 'Explain a technical idea from your recent work as if I had never heard of it.' },
        { title: 'Debugging', question: 'Walk me through the last problem you had to debug. How did you narrow it down?' },
        { title: 'Planning', question: 'How do you break a large task into smaller pieces? Use a recent piece of work as the example.' },
        { title: 'Ambiguity', question: 'Tell me about a task where the requirements were unclear. What did you do to make them clear?' },
        { title: 'Improvement', question: 'What is one thing you changed in how your team worked that made a difference? How did you know it helped?' },
        { title: 'Deadlines', question: 'Describe a time a deadline was at risk. What did you do, and who did you tell?' },
        { title: 'Curiosity', question: 'What is a tool or technique you explored on your own time recently? What did you build or try with it?' },
        { title: 'Trade-offs', question: 'Tell me about a time you chose a simpler solution over a more complete one. Why, and how did it turn out?' },
        { title: 'Mistakes', question: 'Tell me about a mistake you made at work or on a project. What did you learn, and what do you do differently now?' },
      ],
    };
    // Extra angles come from the general set, so a big pack on few topics does not repeat itself.
    const own = gap.kind === 'general' ? [] : sets[gap.kind];
    const list = [...own, ...sets.general];
    let picked = list[variant % list.length];

    // A general angle asked about a named skill, so each skill gets its own wording.
    if (variant % list.length >= own.length && skill && gap.kind !== 'general') {
      picked = { title: skill, question: `Thinking about ${skill}: ${picked.question.charAt(0).toLowerCase()}${picked.question.slice(1)}` };
    }

    return {
      title: picked.title.slice(0, 60),
      question: picked.question,
      minutes: gap.kind === 'years' ? 12 : gap.nice ? 7 : 8,
      follow_ups: ['What would you do differently now?', 'How did you know it worked?'],
    };
  }

  private withinHour(at: string | null) {
    return at !== null && Date.parse(at) - Date.now() <= 60 * 60 * 1000;
  }

  // -------------------------------------------------------------------
  // My interviews
  // -------------------------------------------------------------------
  async mine(user: AuthUser) {
    requireRole(user, 'interviewer');

    const positionIds = await this.access.assignedPositionIds(user.id, 'interviewer');
    const positions = new Map((await this.access.getPositions(positionIds)).map(p => [p.id, p]));
    // A booked interview belongs to the person booked for it.
    const applications = (await this.access.applicationsForPositions(positionIds)).filter(
      a => (PACK_STAGES.includes(a.stage) || a.stage === 'hired') && (!a.interviewer_id || a.interviewer_id === user.id),
    );
    const candidates = await this.access.candidatesForApplications(applications);
    const appIds = applications.map(a => a.id);
    const admin = this.access.admin();

    const owners = await this.access.getProfileNames([...positions.values()].map(p => p.created_by));
    const packs = await this.access.selectIn<{ id: string; application_id: string; generation_method: string; shared_at: string | null; updated_at: string }>(
      appIds,
      part => admin.from('interview_question_packs').select('id, application_id, generation_method, shared_at, updated_at').in('application_id', part) as never,
      'Unable to load packs',
    );
    const { data: evaluations } = await admin
      .from('interview_evaluations')
      .select('id, application_id, submitted_at')
      .eq('interviewer_id', user.id);
    const { data: drafts } = await admin
      .from('interview_scorecard_drafts')
      .select('application_id, updated_at')
      .eq('interviewer_id', user.id);
    const evalIds = (evaluations ?? []).map(e => e.id);
    const summaries = await this.access.selectIn<{ evaluation_id: string; status: string; updated_at: string }>(
      evalIds,
      part => admin.from('interview_summaries').select('evaluation_id, status, updated_at').in('evaluation_id', part) as never,
      'Unable to load summaries',
    );
    const scores = await this.access.selectIn<{ evaluation_id: string; score: number }>(
      evalIds,
      part => admin.from('interview_scores').select('evaluation_id, score').in('evaluation_id', part) as never,
      'Unable to load scores',
    );

    const packIds = packs.map(p => p.id);
    const questionRows = await this.access.selectIn<{ pack_id: string }>(
      packIds,
      part => admin.from('interview_questions').select('pack_id').in('pack_id', part) as never,
      'Unable to load questions',
    );
    const coreCounts = new Map<string, number>();
    for (const positionId of positions.keys()) coreCounts.set(positionId, (await this.coreQuestions(positionId)).length);
    const now = Date.now();

    const rows = applications.map(application => {
      const candidate = candidates.get(application.id);
      const position = positions.get(application.position_id);
      const pack = packs.find(p => p.application_id === application.id);
      const evaluation = (evaluations ?? []).find(e => e.application_id === application.id);
      const draft = (drafts ?? []).find(d => d.application_id === application.id);
      const summary = evaluation ? summaries.find(s => s.evaluation_id === evaluation.id) : undefined;
      const evalScores = evaluation ? scores.filter(s => s.evaluation_id === evaluation.id) : [];

      // Interviews stay blind until an hour before they start.
      const at = application.interview_at ? Date.parse(application.interview_at) : null;
      const revealed = at !== null && at - now <= 60 * 60 * 1000 && !application.consent_withdrawn_at;
      const owner = position ? owners.get(position.created_by)?.full_name ?? null : null;

      return {
        application_id: application.id,
        code: candidate?.code ?? 'C-????',
        name: revealed ? candidate?.full_name ?? 'Candidate' : null,
        initials: revealed ? initials(candidate?.full_name) : null,
        revealed,
        minutes: PLANNED_MINUTES,
        shortlisted_by: owner,
        meeting_url: `https://meet.jit.si/HireLens-${application.id.slice(0, 8)}-${(candidate?.code ?? 'interview').replace(/\W/g, '')}`,
        question_count: pack ? questionRows.filter(q => q.pack_id === pack.id).length + (coreCounts.get(application.position_id) ?? 0) : 0,
        position: position ? { id: position.id, title: position.title, reference: position.reference } : null,
        stage: application.stage,
        stage_label: stageLabel(application.stage),
        interview_at: application.interview_at,
        pack: pack ? { status: pack.shared_at ? 'shared' : 'draft', method: pack.generation_method, updated_at: pack.updated_at } : null,
        scorecard: evaluation
          ? {
              status: 'submitted',
              at: evaluation.submitted_at,
              average: evalScores.length ? Math.round((evalScores.reduce((s, x) => s + x.score, 0) / evalScores.length) * 10) / 10 : null,
            }
          : draft
            ? { status: 'draft', at: draft.updated_at, average: null }
            : { status: 'not_started', at: null, average: null },
        summary: summary ? { status: summary.status, at: summary.updated_at } : null,
        can_score: INTERVIEW_STAGES.includes(application.stage),
      };
    });

    return rows.sort((a, b) => (a.interview_at ?? '9999').localeCompare(b.interview_at ?? '9999'));
  }

  // -------------------------------------------------------------------
  // Question pack (INT-01)
  // -------------------------------------------------------------------
  private async packRow(applicationId: string) {
    const { data, error } = await this.access
      .admin()
      .from('interview_question_packs')
      .select('*')
      .eq('application_id', applicationId)
      .maybeSingle();

    if (error) this.access.fail('Unable to load the question pack');

    return data as {
      id: string;
      application_id: string;
      position_id: string;
      requirements_fingerprint: string;
      generation_method: string;
      generated_by: string | null;
      shared_at: string | null;
      shared_by: string | null;
      created_at: string;
      updated_at: string;
    } | null;
  }

  async pack(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user, true);
    const candidate = await this.access.candidateForApplication(application);
    const { gaps, verify, score } = await this.gapsFor(application, position);
    const core = await this.coreQuestions(position.id);
    const pack = await this.packRow(application.id);
    const requirements = position.status === 'approved' ? await this.access.getApprovedRequirements(position.id) : [];

    let questions: QuestionRow[] = [];

    if (pack) {
      const { data } = await this.access
        .admin()
        .from('interview_questions')
        .select('*')
        .eq('pack_id', pack.id)
        .order('sort_order', { ascending: true });

      questions = (data ?? []) as QuestionRow[];
    }

    const tailoredMinutes = questions.reduce((s, q) => s + (q.minutes || 0), 0);
    const coreMinutes = core.reduce((s, q) => s + (q.minutes || 0), 0);
    const names = await this.access.getProfileNames([pack?.shared_by ?? null]);
    const customCount = questions.filter(q => q.question_type === 'custom').length;
    const gapCount = questions.filter(q => q.question_type === 'gap').length;
    const askable = gaps.filter(g => g.kind !== 'employment').length;
    const countMax = Math.max(MIN_REQUESTED, Math.min(MAX_REQUESTED, MAX_PACK_QUESTIONS - customCount));
    const moreMax = Math.max(0, Math.min(MAX_REQUESTED, MAX_PACK_QUESTIONS - questions.length));
    const suggested = Math.max(MIN_TAILORED, Math.min(4, askable));

    return {
      application_id: application.id,
      candidate: {
        code: candidate?.code ?? 'C-????',
        // Interviewers see the name from an hour before the interview; HR follows the reveal rules.
        name: (user.role === 'interviewer' ? this.withinHour(application.interview_at) : this.access.isRevealed(application)) ? candidate?.full_name ?? null : null,
        initials: initials(candidate?.full_name),
        interview_at: application.interview_at,
        score,
        stage: application.stage,
        stage_label: stageLabel(application.stage),
      },
      position: { id: position.id, title: position.title, reference: position.reference },
      // Strengths to verify (kind "verify") come last; the page shows them as "Met".
      gaps: [...gaps, ...verify].map(g => ({ key: g.key, label: g.label, kind: g.kind, detail: g.detail, skill: g.skill })),
      pack: pack
        ? {
            id: pack.id,
            status: pack.shared_at ? 'shared' : 'draft',
            method: pack.generation_method,
            shared_at: pack.shared_at,
            shared_by: pack.shared_by ? names.get(pack.shared_by)?.full_name ?? null : null,
            outdated: pack.requirements_fingerprint !== this.access.requirementsFingerprint(requirements),
            updated_at: pack.updated_at,
          }
        : null,
      questions: questions.map(q => {
        const gap = [...gaps, ...verify].find(g => g.key === q.requirement_id);
        const kind: Gap['kind'] = gap?.kind ?? (q.gap_label === 'general' || !q.requirement_id ? 'general' : 'partial');
        const hints = HINTS[kind].length ? HINTS[kind] : HINTS.general;
        const row = q as QuestionRow & { ai_written?: boolean; edited?: boolean };

        return {
        id: q.id,
        type: q.question_type,
        kind: q.question_type === 'custom' ? 'custom' : kind,
        skill: q.skill_name,
        ai: q.question_type === 'gap' && row.ai_written === true,
        edited: row.edited === true,
        hint: q.question_type === 'gap' ? hints[0] : null,
        title: q.title ?? (q.question_type === 'custom' ? 'Your question' : q.skill_name ?? 'Question'),
        gap_label: q.gap_label,
        question: q.question_text,
        minutes: q.minutes,
        follow_ups: Array.isArray(q.follow_ups) ? q.follow_ups : [],
        };
      }),
      core: core.map(q => ({ id: q.id, question: q.question_text, minutes: q.minutes })),
      timing: { planned: PLANNED_MINUTES, used: tailoredMinutes + coreMinutes },
      question_count: {
        min: MIN_REQUESTED,
        max: countMax,
        // Last generated size if there is one, otherwise a size that fits the gaps found.
        default: Math.min(countMax, gapCount || suggested),
        /** How many more can be added without replacing anything. */
        more_max: moreMax,
        pack_max: MAX_PACK_QUESTIONS,
      },
      can_edit: user.role === 'interviewer' && PACK_STAGES.includes(application.stage),
      ai_enabled: this.ai.assistEnabled(),
    };
  }

  /**
   * mode "replace" (default) rewrites the tailored questions; mode "more" keeps them and adds
   * new ones from fresh angles, so the interviewer can keep asking for more.
   */
  async generatePack(applicationId: string, user: AuthUser, requestedCount?: unknown, mode: unknown = 'replace') {
    const adding = mode === 'more';
    const { application, position } = await this.assertInterviewer(applicationId, user);

    if (!PACK_STAGES.includes(application.stage)) {
      throw new BadRequestException('Question packs are for shortlisted candidates');
    }

    const { gaps, verify } = await this.gapsFor(application, position);
    const askable = gaps.filter(g => g.kind !== 'employment');
    const admin = this.access.admin();
    const existing = await this.packRow(application.id);
    let current: QuestionRow[] = [];

    if (existing) {
      const { data } = await admin.from('interview_questions').select('*').eq('pack_id', existing.id).order('sort_order', { ascending: true });

      current = (data ?? []) as QuestionRow[];
    }

    if (adding && !existing) throw new BadRequestException('Generate the question pack first');

    const customCount = current.filter(q => q.question_type === 'custom').length;
    const keptGap = adding ? current.filter(q => q.question_type === 'gap') : [];
    const room = MAX_PACK_QUESTIONS - customCount - keptGap.length;

    if (room < 1) throw new BadRequestException(`A pack can hold up to ${MAX_PACK_QUESTIONS} questions. Remove some first.`);

    // How many tailored questions to write: the interviewer's choice, or the old default.
    const ceiling = Math.max(MIN_REQUESTED, Math.min(MAX_REQUESTED, room));
    let target: number;

    if (requestedCount === undefined || requestedCount === null || requestedCount === '') {
      target = Math.max(MIN_TAILORED, Math.min(4, askable.length));
    } else {
      const parsed = Number(requestedCount);

      if (!Number.isInteger(parsed) || parsed < MIN_REQUESTED || parsed > MAX_REQUESTED) {
        throw new BadRequestException(`Choose between ${MIN_REQUESTED} and ${MAX_REQUESTED} questions`);
      }

      target = parsed;
    }

    target = Math.min(target, ceiling);

    // Gaps first, then strengths to verify; when more questions are wanted than there are
    // topics, go round the topics again and ask each from a different angle.
    const pool: Gap[] = [...askable, ...verify];

    if (pool.length === 0) {
      pool.push({ key: 'general', label: 'General experience', tag: 'general', detail: 'No specific gap against the skills list', skill: '', kind: 'general', nice: false });
    }

    // When adding, carry on round the topics from where the kept questions stopped.
    const offset = keptGap.length;
    const slots = Array.from({ length: target }, (_, i) => {
      const index = offset + i;

      return {
        gap: pool[index % pool.length],
        variant: Math.floor(index / pool.length),
        key: `${pool[index % pool.length].key}::${Math.floor(index / pool.length)}`,
      };
    });
    const requirements = position.status === 'approved' ? await this.access.getApprovedRequirements(position.id) : [];
    const fingerprint = this.access.requirementsFingerprint(requirements);

    const aiQuestions = await this.ai.tailoredQuestions(
      position.title,
      slots.map(s => ({
        key: s.key,
        label: s.gap.label,
        detail: s.gap.detail,
        kind: s.gap.kind === 'verify' ? 'verify' : 'gap',
        angle: s.variant + 1,
      })),
      keptGap.map(q => q.question_text),
    );
    const method = aiQuestions ? 'ai' : 'template';

    const used = new Set<string>(keptGap.map(q => q.question_text));
    const drafted = slots.map(({ gap, variant, key }) => {
      const proposal = aiQuestions?.find(q => q.key === key);
      let template = this.templateQuestions(gap, variant);

      // Never put the same template question in a pack twice.
      for (let step = 1; used.has(template.question) && step < 40; step++) {
        template = this.templateQuestions(gap, variant + step);
      }

      const text = proposal?.question ?? template.question;
      const flags = findPersonalCharacteristics(text);
      const safe = flags.length === 0 && proposal && !used.has(proposal.question) ? proposal : undefined;

      // Every template wording is already in the pack: leave this one out rather than repeat it.
      if (!safe && used.has(template.question)) return null;

      used.add(safe ? safe.question : template.question);

      return {
        question_text: safe ? safe.question : template.question,
        question_type: 'gap' as const,
        ai_written: Boolean(safe),
        edited: false,
        requirement_id: isUuid(gap.key) ? gap.key : null,
        skill_name: gap.skill || null,
        sort_order: 0,
        title: (safe?.title ?? template.title).slice(0, 60),
        gap_label: gap.tag,
        minutes: safe?.minutes ?? template.minutes,
        follow_ups: safe?.follow_ups?.length ? safe.follow_ups : template.follow_ups,
      };
    });
    const built = drafted
      .filter((q): q is NonNullable<typeof q> => q !== null)
      .map((q, i) => ({ ...q, sort_order: offset + i }));

    if (built.length === 0) {
      throw new BadRequestException('Every question for these gaps is already in the pack. Edit or remove some, or add your own.');
    }

    let pack = existing;
    const now = new Date().toISOString();

    if (pack) {
      if (!adding) await admin.from('interview_questions').delete().eq('pack_id', pack.id).eq('question_type', 'gap');
      await admin
        .from('interview_question_packs')
        .update({
          requirements_fingerprint: fingerprint,
          generation_method: method,
          generated_by: user.id,
          shared_at: null,
          shared_by: null,
          updated_at: now,
        })
        .eq('id', pack.id);
    } else {
      const { data, error } = await admin
        .from('interview_question_packs')
        .insert({
          application_id: application.id,
          position_id: position.id,
          requirements_fingerprint: fingerprint,
          generation_method: method,
          generated_by: user.id,
        })
        .select('*')
        .single();

      if (error?.code === '23505') return this.pack(application.id, user);
      if (error || !data) this.access.fail('Unable to create the question pack');

      pack = data;
    }

    if (built.length) {
      const custom = current.filter(q => q.question_type === 'custom');
      const { error: insertError } = await admin.from('interview_questions').insert(built.map(q => ({ ...q, pack_id: pack!.id })));

      if (insertError) this.access.fail('Unable to save the questions');

      // Keep the interviewer's own questions after the tailored ones.
      for (const [index, row] of custom.entries()) {
        await admin.from('interview_questions').update({ sort_order: offset + built.length + index }).eq('id', row.id);
      }
    }

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(null, 'question_pack_generated', 'application', application.id, {
      actor: method === 'ai' ? 'ai_system' : 'rules',
      requested_by: user.id,
      position_id: position.id,
      candidate_code: candidate?.code,
      questions: built.length,
      requested: target,
      mode: adding ? 'more' : 'replace',
    });

    return this.pack(application.id, user);
  }

  private async questionAccess(questionId: string, user: AuthUser) {
    if (!isUuid(questionId)) throw new BadRequestException('Invalid question');

    const { data } = await this.access
      .admin()
      .from('interview_questions')
      .select('*, interview_question_packs!inner(application_id)')
      .eq('id', questionId)
      .maybeSingle();

    if (!data) throw new NotFoundException('Question not found');

    const applicationId = (data as { interview_question_packs: { application_id: string } }).interview_question_packs.application_id;
    const { application, position } = await this.assertInterviewer(applicationId, user);

    return { question: data as QuestionRow, application, position };
  }

  private validateQuestion(body: Record<string, unknown>, partial: boolean) {
    const out: Record<string, unknown> = {};

    if (!partial || body.question !== undefined) {
      const text = typeof body.question === 'string' ? body.question.replace(/\s+/g, ' ').trim() : '';

      if (text.length < 10 || text.length > 1000) throw new BadRequestException('Write a question of 10–1000 characters');

      const flags = findPersonalCharacteristics(text);

      if (flags.length) {
        throw new BadRequestException(`Ask about skills and experience only. Remove: ${describeFlags(flags)}`);
      }

      out.question_text = text;
    }

    if (!partial || body.title !== undefined) {
      const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, 60) : '';

      out.title = title || 'Your question';
    }

    if (body.minutes !== undefined) {
      const minutes = Number(body.minutes);

      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new BadRequestException('Minutes must be 1–60');

      out.minutes = minutes;
    }

    if (body.follow_ups !== undefined) {
      if (!Array.isArray(body.follow_ups)) throw new BadRequestException('Invalid follow-ups');

      const followUps = body.follow_ups
        .filter((f): f is string => typeof f === 'string')
        .map(f => f.trim())
        .filter(Boolean)
        .slice(0, 5);

      for (const f of followUps) {
        const flags = findPersonalCharacteristics(f);

        if (flags.length) throw new BadRequestException(`Ask about skills and experience only. Remove: ${describeFlags(flags)}`);
      }

      out.follow_ups = followUps;
    }

    return out;
  }

  private async touchPack(packId: string, user: AuthUser, applicationId: string, positionId: string, what: string) {
    await this.access
      .admin()
      .from('interview_question_packs')
      .update({ updated_at: new Date().toISOString(), shared_at: null, shared_by: null })
      .eq('id', packId);

    await this.audit.log(user.id, 'question_pack_edited', 'application', applicationId, { position_id: positionId, change: what });
  }

  async addQuestion(applicationId: string, body: Record<string, unknown>, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const pack = await this.packRow(application.id);

    if (!pack) throw new BadRequestException('Generate the question pack first');

    const fields = this.validateQuestion(body, false);
    const { count } = await this.access.admin().from('interview_questions').select('id', { count: 'exact', head: true }).eq('pack_id', pack.id);

    if ((count ?? 0) >= MAX_PACK_QUESTIONS) throw new BadRequestException(`A pack can hold up to ${MAX_PACK_QUESTIONS} questions`);

    const { error } = await this.access.admin().from('interview_questions').insert({
      pack_id: pack.id,
      question_type: 'custom',
      sort_order: count ?? 0,
      minutes: 5,
      follow_ups: [],
      ...fields,
    });

    if (error) this.access.fail('Unable to add the question');

    await this.touchPack(pack.id, user, application.id, position.id, 'added a question');

    return this.pack(application.id, user);
  }

  async updateQuestion(questionId: string, body: Record<string, unknown>, user: AuthUser) {
    const { question, application, position } = await this.questionAccess(questionId, user);
    const fields = this.validateQuestion(body, true);

    if (Object.keys(fields).length === 0) return this.pack(application.id, user);

    const changed = fields.question_text !== undefined && fields.question_text !== question.question_text;
    const { error } = await this.access
      .admin()
      .from('interview_questions')
      .update(changed ? { ...fields, edited: true } : fields)
      .eq('id', question.id);

    if (error) this.access.fail('Unable to save the question');

    await this.touchPack(question.pack_id, user, application.id, position.id, 'edited a question');

    return this.pack(application.id, user);
  }

  async deleteQuestion(questionId: string, user: AuthUser) {
    const { question, application, position } = await this.questionAccess(questionId, user);

    await this.access.admin().from('interview_questions').delete().eq('id', question.id);
    await this.touchPack(question.pack_id, user, application.id, position.id, 'removed a question');

    return this.pack(application.id, user);
  }

  async swapQuestion(questionId: string, user: AuthUser) {
    const { question, application, position } = await this.questionAccess(questionId, user);

    if (question.question_type !== 'gap') throw new BadRequestException('Only tailored questions can be swapped');

    const { gaps, verify } = await this.gapsFor(application, position);
    const gap =
      [...gaps, ...verify].find(g => g.key === question.requirement_id) ??
      (question.gap_label === 'general'
        ? ({ key: 'general', label: 'General experience', tag: 'general', detail: '', skill: '', kind: 'general', nice: false } as Gap)
        : ({ key: question.requirement_id ?? 'gap', label: question.gap_label ?? '', tag: question.gap_label ?? '', detail: '', skill: question.skill_name ?? 'this skill', kind: 'partial', nice: false } as Gap));

    let next: { title: string; question: string; minutes: number; follow_ups: string[] } | null = null;
    const proposal = await this.ai.alternativeQuestion(position.title, { key: gap.key, label: gap.label, detail: gap.detail }, question.question_text);

    if (proposal && findPersonalCharacteristics(proposal.question).length === 0 && proposal.question !== question.question_text) {
      next = { title: proposal.title, question: proposal.question, minutes: proposal.minutes, follow_ups: proposal.follow_ups };
    } else {
      const variants = [0, 1, 2, 3]
        .map(v => this.templateQuestions(gap, v))
        .filter((v, i, all) => all.findIndex(x => x.question === v.question) === i);
      const current = variants.findIndex(v => v.question === question.question_text);

      next = variants[(current + 1) % variants.length];

      if (next.question === question.question_text) next = null;
    }

    if (!next) throw new BadRequestException('No alternative question is available');

    await this.access
      .admin()
      .from('interview_questions')
      .update({ question_text: next.question, title: next.title.slice(0, 60), minutes: next.minutes, follow_ups: next.follow_ups, ai_written: Boolean(proposal && next.question === proposal.question), edited: false })
      .eq('id', question.id);

    await this.touchPack(question.pack_id, user, application.id, position.id, 'swapped a question');

    return this.pack(application.id, user);
  }

  async sharePack(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const pack = await this.packRow(application.id);

    if (!pack) throw new BadRequestException('Generate the question pack first');

    const now = new Date().toISOString();

    await this.access.admin().from('interview_question_packs').update({ shared_at: now, shared_by: user.id }).eq('id', pack.id);

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'question_pack_shared', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
    });

    return { message: 'Shared with the interview panel', shared_at: now };
  }

  async saveCoreQuestions(positionId: string, body: { questions?: unknown }, user: AuthUser) {
    requireRole(user, 'hr', 'interviewer');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true, interviewer: true });

    if (!Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > 8) {
      throw new BadRequestException('Keep between 1 and 8 core questions');
    }

    const questions = body.questions.map((raw, index) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const text = typeof item.question === 'string' ? item.question.replace(/\s+/g, ' ').trim() : '';
      const minutes = Number(item.minutes ?? 5);

      if (text.length < 10 || text.length > 1000) throw new BadRequestException('Each core question needs 10–1000 characters');

      const flags = findPersonalCharacteristics(text);

      if (flags.length) throw new BadRequestException(`Ask about skills and experience only. Remove: ${describeFlags(flags)}`);

      return {
        position_id: position.id,
        question_text: text,
        minutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 5,
        sort_order: index,
        created_by: user.id,
      };
    });

    const admin = this.access.admin();

    await admin.from('position_core_questions').delete().eq('position_id', position.id);

    const { error } = await admin.from('position_core_questions').insert(questions);

    if (error) this.access.fail('Unable to save core questions');

    await this.audit.log(user.id, 'core_questions_saved', 'position', position.id, { position_id: position.id, count: questions.length });

    return (await this.coreQuestions(position.id)).map(q => ({ id: q.id, question: q.question_text, minutes: q.minutes }));
  }

  async getCoreQuestions(positionId: string, user: AuthUser) {
    requireRole(user, 'hr', 'interviewer');

    const position = await this.access.assertPositionAccess(positionId, user, { hrOwner: true, interviewer: true });

    return (await this.coreQuestions(position.id)).map(q => ({ id: q.id, question: q.question_text, minutes: q.minutes }));
  }

  // -------------------------------------------------------------------
  // Scorecard (INT-02)
  // -------------------------------------------------------------------
  private async evaluation(applicationId: string, interviewerId: string) {
    const { data } = await this.access
      .admin()
      .from('interview_evaluations')
      .select('id, submitted_at')
      .eq('application_id', applicationId)
      .eq('interviewer_id', interviewerId)
      .maybeSingle();

    return data as { id: string; submitted_at: string } | null;
  }

  async scorecard(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const candidate = await this.access.candidateForApplication(application);
    const criteria = await this.ensureCriteria(position.id);
    const evaluation = await this.evaluation(application.id, user.id);
    const admin = this.access.admin();

    let entries: Record<string, { score: number | null; note: string }> = {};
    let startedAt: string | null = null;

    if (evaluation) {
      const { data } = await admin.from('interview_scores').select('criterion_id, score, note').eq('evaluation_id', evaluation.id);

      for (const row of data ?? []) entries[row.criterion_id] = { score: row.score, note: noteText(row.note) };
    } else {
      const { data: draft } = await admin
        .from('interview_scorecard_drafts')
        .select('scores, started_at, updated_at')
        .eq('application_id', application.id)
        .eq('interviewer_id', user.id)
        .maybeSingle();

      entries = (draft?.scores as typeof entries) ?? {};
      startedAt = draft?.started_at ?? null;
    }

    const scored = criteria.map(c => entries[c.id]?.score).filter((s): s is number => typeof s === 'number');
    const summaryRow = evaluation ? await this.summaryRow(evaluation.id) : null;

    return {
      application_id: application.id,
      candidate: { code: candidate?.code ?? 'C-????', name: candidate?.full_name ?? null, initials: initials(candidate?.full_name) },
      summary_status: summaryRow?.status ?? null,
      // Saved scores stay open until a summary is approved or an offer is under way.
      locked: summaryRow?.status === 'approved' || (Boolean(evaluation) && !EDITABLE_STAGES.includes(application.stage)),
      position: { id: position.id, title: position.title },
      criteria: criteria.map(c => ({
        id: c.id,
        name: c.name,
        short: shortCriterion(c.name),
        description: c.description,
        score: entries[c.id]?.score ?? null,
        note: entries[c.id]?.note ?? '',
      })),
      anchors: ANCHORS,
      average: scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null,
      status: evaluation ? 'submitted' : Object.keys(entries).length ? 'draft' : 'not_started',
      submitted_at: evaluation?.submitted_at ?? null,
      started_at: startedAt,
      interview_at: application.interview_at,
      can_score: INTERVIEW_STAGES.includes(application.stage),
    };
  }

  private parseEntries(criteria: { id: string }[], value: unknown, requireAll: boolean) {
    const input = (value ?? {}) as Record<string, { score?: unknown; note?: unknown }>;
    const entries: Record<string, { score: number | null; note: string }> = {};

    for (const criterion of criteria) {
      const raw = input[criterion.id];
      const score = raw?.score === null || raw?.score === undefined ? null : Number(raw.score);
      const note = typeof raw?.note === 'string' ? raw.note.trim().slice(0, 1000) : '';

      if (score !== null && (!Number.isInteger(score) || score < 1 || score > 5)) {
        throw new BadRequestException('Scores must be whole numbers from 1 to 5');
      }

      if (requireAll && score === null) throw new BadRequestException('Score every criterion before submitting');

      const flags = findPersonalCharacteristics(note);

      if (flags.length) {
        throw new BadRequestException(`Rate the evidence you heard, not impressions. Remove: ${describeFlags(flags)}`);
      }

      if (score !== null || note) entries[criterion.id] = { score, note };
    }

    return entries;
  }

  async saveDraft(applicationId: string, body: { scores?: unknown }, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);

    if (!INTERVIEW_STAGES.includes(application.stage)) throw new BadRequestException('Move the candidate to Interview first');
    if (await this.evaluation(application.id, user.id)) throw new ConflictException('Scores are already submitted and locked');

    const criteria = await this.ensureCriteria(position.id);
    const entries = this.parseEntries(criteria, body.scores, false);
    const now = new Date().toISOString();
    const { error } = await this.access
      .admin()
      .from('interview_scorecard_drafts')
      .upsert(
        { application_id: application.id, interviewer_id: user.id, scores: entries, updated_at: now },
        { onConflict: 'application_id,interviewer_id' },
      );

    if (error) this.access.fail('Unable to save the draft');

    return { message: 'Draft saved', saved_at: now };
  }

  async startTimer(applicationId: string, user: AuthUser) {
    const { application } = await this.assertInterviewer(applicationId, user);

    if (await this.evaluation(application.id, user.id)) return { started_at: null };

    const admin = this.access.admin();
    const { data: existing } = await admin
      .from('interview_scorecard_drafts')
      .select('started_at')
      .eq('application_id', application.id)
      .eq('interviewer_id', user.id)
      .maybeSingle();

    if (existing) return { started_at: existing.started_at };

    const now = new Date().toISOString();

    await admin.from('interview_scorecard_drafts').insert({ application_id: application.id, interviewer_id: user.id, scores: {}, started_at: now });

    return { started_at: now };
  }

  async submit(applicationId: string, body: { scores?: unknown }, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);

    if (!INTERVIEW_STAGES.includes(application.stage)) throw new BadRequestException('Move the candidate to Interview first');
    if (await this.evaluation(application.id, user.id)) throw new ConflictException('Scores are already submitted and locked');

    const criteria = await this.ensureCriteria(position.id);
    const entries = this.parseEntries(criteria, body.scores, true);
    const admin = this.access.admin();

    const { data: evaluation, error } = await admin
      .from('interview_evaluations')
      .insert({ application_id: application.id, interviewer_id: user.id })
      .select('id, submitted_at')
      .single();

    if (error?.code === '23505') throw new ConflictException('Scores are already submitted and locked');
    if (error || !evaluation) this.access.fail('Unable to submit the scores');

    const { error: scoreError } = await admin.from('interview_scores').insert(
      criteria.map(c => ({ evaluation_id: evaluation.id, criterion_id: c.id, score: entries[c.id].score, note: entries[c.id].note || NO_NOTE })),
    );

    if (scoreError) {
      await admin.from('interview_evaluations').delete().eq('id', evaluation.id);
      this.access.fail('Unable to submit the scores');
    }

    await admin.from('interview_scorecard_drafts').delete().eq('application_id', application.id).eq('interviewer_id', user.id);

    const values = criteria.map(c => entries[c.id].score as number);
    const average = Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(user.id, 'evaluation_submitted', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      scores: Object.fromEntries(criteria.map(c => [shortCriterion(c.name), entries[c.id].score])),
      average,
    });

    return { message: 'Scores saved', average, submitted_at: evaluation.submitted_at };
  }

  /**
   * Screen 20: "Scores lock once the summary is approved." Saved scores are never updated in
   * place, so changing them before approval moves them back to a draft and removes the
   * unapproved summary; the scores are saved again when the summary is rewritten.
   */
  async reopen(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const evaluation = await this.evaluation(application.id, user.id);

    if (!evaluation) return this.scorecard(application.id, user);

    const summary = await this.summaryRow(evaluation.id);

    if (summary?.status === 'approved') throw new ConflictException('Scores are locked because the summary is approved');
    // Reopening removes the saved scores, so it must not happen where they cannot be saved again.
    if (!EDITABLE_STAGES.includes(application.stage)) throw new ConflictException('Scores are locked at this stage');

    const admin = this.access.admin();
    const { data: rows } = await admin.from('interview_scores').select('criterion_id, score, note').eq('evaluation_id', evaluation.id);
    const scores = Object.fromEntries((rows ?? []).map(r => [r.criterion_id, { score: r.score, note: noteText(r.note) }]));
    const now = new Date().toISOString();

    const { error } = await admin
      .from('interview_scorecard_drafts')
      .upsert({ application_id: application.id, interviewer_id: user.id, scores, updated_at: now }, { onConflict: 'application_id,interviewer_id' });

    if (error) this.access.fail('Unable to reopen the scores');

    if (summary) await admin.from('interview_summaries').delete().eq('id', summary.id);
    await admin.from('interview_scores').delete().eq('evaluation_id', evaluation.id);
    await admin.from('interview_evaluations').delete().eq('id', evaluation.id);

    await this.audit.log(user.id, 'scores_reopened', 'application', application.id, { position_id: position.id });

    return this.scorecard(application.id, user);
  }

  // -------------------------------------------------------------------
  // AI summary (INT-03)
  // -------------------------------------------------------------------
  private async summaryRow(evaluationId: string) {
    const { data } = await this.access
      .admin()
      .from('interview_summaries')
      .select('*')
      .eq('evaluation_id', evaluationId)
      .maybeSingle();

    return data as {
      id: string;
      overall_impression: string;
      strengths: string[];
      concerns: string[];
      evidence: string[];
      status: 'draft' | 'approved';
      generation_method: string;
      flagged_terms: unknown[];
      edited_by_interviewer: boolean;
      edit_count: number;
      approved_at: string | null;
      updated_at: string;
    } | null;
  }

  private async scoredNotes(evaluationId: string, positionId: string) {
    const criteria = await this.ensureCriteria(positionId);
    const { data } = await this.access.admin().from('interview_scores').select('criterion_id, score, note').eq('evaluation_id', evaluationId);

    return criteria
      .map(c => {
        const row = (data ?? []).find(s => s.criterion_id === c.id);

        return row ? { criterion: shortCriterion(c.name), score: row.score as number, note: noteText(row.note) } : null;
      })
      .filter((x): x is { criterion: string; score: number; note: string } => Boolean(x));
  }

  async summary(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const candidate = await this.access.candidateForApplication(application);
    const evaluation = await this.evaluation(application.id, user.id);

    if (!evaluation) {
      return {
        application_id: application.id,
        candidate: { code: candidate?.code ?? 'C-????', name: candidate?.full_name ?? null },
        position: { id: position.id, title: position.title },
        submitted: false,
        scores: [],
        notes: [],
        summary: null,
        ai_enabled: this.ai.assistEnabled(),
      };
    }

    const notes = await this.scoredNotes(evaluation.id, position.id);
    const summary = await this.summaryRow(evaluation.id);
    const managerIds = await this.access.positionMemberIds(position.id, 'hiring_manager');
    const managerNames = await this.access.getProfileNames(managerIds);

    return {
      application_id: application.id,
      candidate: { code: candidate?.code ?? 'C-????', name: candidate?.full_name ?? null },
      hiring_managers: managerIds.map(id => managerNames.get(id)?.full_name).filter(name => name && !isTestAccount(name)),
      max_total: notes.length * 5,
      position: { id: position.id, title: position.title },
      submitted: true,
      scores: notes.map(n => ({ criterion: n.criterion, score: n.score })),
      notes: notes.map(n => ({ criterion: n.criterion, note: n.note })),
      summary: summary
        ? {
            overall_impression: summary.overall_impression,
            strengths: summary.strengths ?? [],
            concerns: summary.concerns ?? [],
            evidence: summary.evidence ?? [],
            status: summary.status,
            method: summary.generation_method,
            // INT-03: comments about age, appearance and the like are flagged for review.
            flags: summary.flagged_terms?.length ? describeFlags(summary.flagged_terms as Parameters<typeof describeFlags>[0]) : null,
            edit_count: summary.edit_count ?? 0,
            approved_at: summary.approved_at,
            updated_at: summary.updated_at,
          }
        : null,
      ai_enabled: this.ai.assistEnabled(),
    };
  }

  private templateSummary(notes: { criterion: string; score: number; note: string }[]) {
    const average = notes.reduce((s, n) => s + n.score, 0) / notes.length;
    const best = [...notes].sort((a, b) => b.score - a.score)[0];
    const worst = [...notes].sort((a, b) => a.score - b.score)[0];
    const clause = (text: string) => text.split(/[.;]/)[0].trim();
    const line = (n: { criterion: string; score: number; note: string }) => `${n.criterion}: ${clause(n.note) || `scored ${n.score} of 5`}`;
    const noted = notes.filter(n => n.note);

    return {
      overall_impression: `Average score ${average.toFixed(1)} across ${notes.length} criteria. Highest score in ${best.criterion.toLowerCase()}; lowest in ${worst.criterion.toLowerCase()}.`,
      strengths: notes.filter(n => n.score >= 4).map(line),
      concerns: notes.filter(n => n.score <= 3).map(line),
      evidence: noted
        .filter(n => n.score >= 4)
        .slice(0, 3)
        .map(n => clause(n.note).split(/\s+/).slice(0, 6).join(' ')),
    };
  }

  private cleanList(value: unknown, max = 8): string[] {
    if (!Array.isArray(value)) return [];

    return value
      .filter((v): v is string => typeof v === 'string')
      .map(v => v.replace(/\s+/g, ' ').trim().slice(0, 400))
      .filter(Boolean)
      .slice(0, max);
  }

  async generateSummary(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const evaluation = await this.evaluation(application.id, user.id);

    if (!evaluation) throw new BadRequestException('Submit your scores first');

    const existing = await this.summaryRow(evaluation.id);

    if (existing?.status === 'approved') throw new ConflictException('This summary is approved and can no longer change');

    const notes = await this.scoredNotes(evaluation.id, position.id);
    // With nothing written there is nothing for the AI to summarise: it would have to make things up.
    const noted = notes.filter(n => n.note);
    const ai = noted.length ? await this.aiService.summariseInterviewNotes(noted) : null;
    const allNotes = notes.map(n => n.note.toLowerCase()).join(' ');

    const draft = ai
      ? {
          overall_impression: removeHiringRecommendations(ai.overall_impression),
          strengths: ai.strengths.map(removeHiringRecommendations).filter(Boolean),
          concerns: ai.concerns.map(removeHiringRecommendations).filter(Boolean),
          // Evidence must be phrases the interviewer actually wrote.
          evidence: ai.evidence
            .map(e => e.replace(/^[^:]{1,30}:\s*/, '').replace(/^["“]|["”]$/g, '').trim())
            .filter(e => e.length >= 3 && allNotes.includes(e.toLowerCase())),
        }
      : this.templateSummary(notes);

    if (!draft.overall_impression) Object.assign(draft, this.templateSummary(notes));
    if (draft.evidence.length === 0) draft.evidence = this.templateSummary(notes).evidence;

    const flagged = findPersonalCharacteristics(
      [draft.overall_impression, ...draft.strengths, ...draft.concerns, ...draft.evidence].join(' '),
    );
    const method = ai ? 'ai' : 'template';
    const admin = this.access.admin();
    const now = new Date().toISOString();
    const row = {
      evaluation_id: evaluation.id,
      overall_impression: draft.overall_impression,
      strengths: draft.strengths,
      concerns: draft.concerns,
      evidence: draft.evidence,
      status: 'draft',
      generation_method: method,
      flagged_terms: flagged,
      edited_by_interviewer: false,
      edit_count: 0,
      updated_at: now,
    };

    const { error } = existing
      ? await admin.from('interview_summaries').update(row).eq('id', existing.id).eq('status', 'draft')
      : await admin.from('interview_summaries').insert(row);

    if (error) this.access.fail('Unable to save the summary');

    const candidate = await this.access.candidateForApplication(application);

    await this.audit.log(null, 'summary_generated', 'application', application.id, {
      actor: method === 'ai' ? 'ai_system' : 'rules',
      requested_by: user.id,
      position_id: position.id,
      candidate_code: candidate?.code,
    });

    return this.summary(application.id, user);
  }

  async editSummary(applicationId: string, body: Record<string, unknown>, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const evaluation = await this.evaluation(application.id, user.id);
    const existing = evaluation ? await this.summaryRow(evaluation.id) : null;

    if (!existing) throw new NotFoundException('Generate the summary first');
    if (existing.status === 'approved') throw new ConflictException('This summary is approved and can no longer change');

    const overall = typeof body.overall_impression === 'string' ? body.overall_impression.replace(/\s+/g, ' ').trim().slice(0, 1500) : '';
    const strengths = this.cleanList(body.strengths);
    const concerns = this.cleanList(body.concerns);
    const evidence = this.cleanList(body.evidence, 12);
    const all = [overall, ...strengths, ...concerns, ...evidence].join(' ');

    if (overall.length < 10) throw new BadRequestException('Write an overall impression (at least 10 characters)');

    if (containsHiringRecommendation(all)) {
      throw new BadRequestException('A summary cannot recommend hiring or rejecting. The decision belongs to the hiring manager.');
    }

    const flags = findPersonalCharacteristics(all);

    if (flags.length) throw new BadRequestException(`Remove personal characteristics: ${describeFlags(flags)}`);

    const { error } = await this.access
      .admin()
      .from('interview_summaries')
      .update({
        overall_impression: overall,
        strengths,
        concerns,
        evidence,
        edited_by_interviewer: true,
        edit_count: (existing.edit_count ?? 0) + 1,
        flagged_terms: [],
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .eq('status', 'draft');

    if (error) this.access.fail('Unable to save the summary');

    await this.audit.log(user.id, 'summary_edited', 'application', application.id, {
      position_id: position.id,
      edit_count: (existing.edit_count ?? 0) + 1,
    });

    return this.summary(application.id, user);
  }

  async approveSummary(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const evaluation = await this.evaluation(application.id, user.id);
    const existing = evaluation ? await this.summaryRow(evaluation.id) : null;

    if (!existing) throw new NotFoundException('Generate the summary first');
    if (existing.status === 'approved') throw new ConflictException('This summary is already approved');

    const all = [existing.overall_impression, ...(existing.strengths ?? []), ...(existing.concerns ?? [])].join(' ');

    if (containsHiringRecommendation(all)) throw new BadRequestException('Remove the hire / reject recommendation before approving');

    const flags = findPersonalCharacteristics(all);

    if (flags.length) throw new BadRequestException(`Remove personal characteristics before approving: ${describeFlags(flags)}`);

    const now = new Date().toISOString();

    await this.access
      .admin()
      .from('interview_summaries')
      .update({ status: 'approved', approved_at: now, updated_at: now })
      .eq('id', existing.id);

    const candidate = await this.access.candidateForApplication(application);
    const { data: scored } = await this.access.admin().from('interview_scores').select('score').eq('evaluation_id', evaluation!.id);
    const scores = (scored ?? []).map(r => Number(r.score)).filter(n => Number.isFinite(n));

    await this.audit.log(user.id, 'summary_approved', 'application', application.id, {
      position_id: position.id,
      candidate_code: candidate?.code,
      total: scores.length ? scores.reduce((a, b) => a + b, 0) : null,
      max_total: scores.length * 5,
      edit_count: existing.edit_count ?? 0,
    });

    return { message: 'Summary approved. It is now visible to HR and the hiring manager.', approved_at: now };
  }

  async discardSummary(applicationId: string, user: AuthUser) {
    const { application, position } = await this.assertInterviewer(applicationId, user);
    const evaluation = await this.evaluation(application.id, user.id);
    const existing = evaluation ? await this.summaryRow(evaluation.id) : null;

    if (!existing) throw new NotFoundException('There is no summary to discard');
    if (existing.status === 'approved') throw new ConflictException('An approved summary cannot be discarded');

    await this.access.admin().from('interview_summaries').delete().eq('id', existing.id);
    await this.audit.log(user.id, 'summary_discarded', 'application', application.id, { position_id: position.id });

    return this.summary(application.id, user);
  }
}
