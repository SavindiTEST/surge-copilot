/**
 * Screens 26, 28 and 29: built-in outcome messages, three tones, and the automatic
 * "Before you send" quality checks. Used when no matching template exists and AI is off.
 */
export type OutcomeKind = 'offer' | 'not_chosen' | 'not_shortlisted' | 'withdrew' | 'position_filled' | 'consent_withdrawn';
export type Tone = 'warm' | 'formal' | 'short';

export const TONES: Tone[] = ['warm', 'formal', 'short'];

export const KIND_LABELS: Record<OutcomeKind, string> = {
  offer: 'Offer',
  not_chosen: 'Not chosen after interview',
  not_shortlisted: 'Not shortlisted',
  withdrew: 'Candidate withdrew',
  position_filled: 'Position filled',
  consent_withdrawn: 'Consent withdrawn',
};

/** Close reasons on screen 26, and the message each one drafts. */
export const CLOSE_REASONS: { label: string; kind: OutcomeKind }[] = [
  { label: 'Not shortlisted after review', kind: 'not_shortlisted' },
  { label: 'Candidate withdrew', kind: 'withdrew' },
  { label: 'Position filled', kind: 'position_filled' },
  { label: 'Consent withdrawn', kind: 'consent_withdrawn' },
];

export interface DraftContext {
  position: string;
  sender: string;
  interviewers?: string[];
  highlight?: string | null;
  location?: string | null;
}

function list(names: string[]) {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A plain sentence from an approved summary strength, for the offer. */
function highlightSentence(text?: string | null) {
  const clean = (text ?? '').replace(/^[^:]{1,30}:\s*/, '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  if (clean.length < 8) return 'We enjoyed hearing about your work and the choices behind it.';
  return `What stood out to us: ${clean.charAt(0).toLowerCase()}${clean.slice(1)}.`;
}

export function outcomeText(kind: OutcomeKind, tone: Tone, ctx: DraftContext): { subject: string; body: string } {
  const met = ctx.interviewers?.length ? `meet ${list(ctx.interviewers)}` : 'meet us';
  const where = ctx.location ? ` in ${ctx.location}` : '';
  const greeting = tone === 'formal' ? 'Dear {{candidate_name}},' : 'Hi {{first_name}},';
  const signoff = tone === 'formal' ? `Yours sincerely,\n${ctx.sender}\nSurge Global` : `Kind regards,\n${ctx.sender}\nSurge Global`;
  const p = (...parts: string[]) => [greeting, ...parts, signoff].join('\n\n');

  switch (kind) {
    case 'offer':
      return {
        subject: 'We would like to offer you the job',
        body:
          tone === 'short'
            ? p(`We would like to offer you the role of {{position}}${where}.`, 'I will call you tomorrow to go through the details. There is no need to decide before then.')
            : p(
                `Thank you for taking the time to ${met}. ${highlightSentence(ctx.highlight)}`,
                `We would like to offer you the role of {{position}}${where}.`,
                tone === 'formal'
                  ? 'I will telephone you tomorrow to discuss the details and answer any questions. You do not need to make a decision before then.'
                  : 'I will call you tomorrow to go through the details and answer your questions. There is no need to decide before then.',
              ),
      };
    case 'not_chosen':
      return {
        subject: 'Your application for {{position}}',
        body:
          tone === 'short'
            ? p('Thank you for interviewing with us. We have decided not to offer you the {{position}} role this time, because another candidate showed more of the experience the role needs right now.', 'You are welcome to apply for future roles with us.')
            : p(
                `Thank you for taking the time to ${met} for the {{position}} role. After careful thought, we have decided not to offer you the role this time.`,
                'The decision was close. We chose a candidate whose interview showed more of the experience this role needs right now.',
                tone === 'formal'
                  ? 'We will keep your details in line with our privacy notice, and we would welcome a future application from you.'
                  : 'We will keep your details in line with our privacy notice, and you are very welcome to apply for future roles with us.',
              ),
      };
    case 'not_shortlisted':
      return {
        subject: 'Your application for {{position}}',
        body:
          tone === 'short'
            ? p('Thank you for applying. We will not be taking your application for {{position}} further, because other applications matched the skills list more closely.', 'You are welcome to apply for future roles.')
            : p(
                'Thank you for applying for the {{position}} role. After reviewing every application against the same skills list, we will not be taking yours further this time.',
                'Other applications showed more of the must-have skills for this role.',
                tone === 'formal'
                  ? 'We will keep your details in line with our privacy notice, and we would welcome a future application from you.'
                  : 'We will keep your details in line with our privacy notice, and you are welcome to apply for future roles.',
              ),
      };
    case 'withdrew':
      return {
        subject: 'Your application for {{position}}',
        body: p(
          'Thank you for letting us know that you would like to withdraw your application for the {{position}} role. We have closed it, because you asked us to.',
          tone === 'short' ? 'You are welcome to apply again in future.' : 'We will keep your details only as long as our privacy notice says, and you are welcome to apply again in future.',
        ),
      };
    case 'position_filled':
      return {
        subject: 'Your application for {{position}}',
        body: p(
          'Thank you for your interest in the {{position}} role. The position has now been filled, so we have closed your application.',
          tone === 'short' ? 'You are welcome to apply for future roles.' : 'We will keep your details in line with our privacy notice, and you are welcome to apply for future roles with us.',
        ),
      };
    case 'consent_withdrawn':
      return {
        subject: 'Your application for {{position}}',
        body: p(
          'We have received your request to withdraw your consent, so we have closed your application for the {{position}} role.',
          'Your CV and personal data will be deleted in line with our privacy notice. You do not need to do anything else.',
        ),
      };
  }
}

const COLD = /\b(unfortunately you (were|are) unsuccessful|rejected|reject(ion)?|not good enough|failed|unsuitable|regret to inform)\b/i;
const OUTCOME = /\b(offer|not (to )?offer|not be taking|closed|withdraw|filled|decided|invite)\b/i;
const REASON = /\b(because|as |since|stood out|showed|chose|matched|asked us|filled|request)\b/i;
const NEXT = /\b(will|next|call|contact|welcome to apply|do not need|no need|apply (again|for future))\b/i;

/** Screen 28: four plain checks, worked out from the text itself. */
export function qualityChecks(body: string, hasBias: boolean) {
  const sentences = body
    .replace(/^(hi|dear) [^\n]*\n+/i, '')
    .split(/(?<=[.!?])\s+/)
    .slice(0, 3)
    .join(' ');

  return [
    { key: 'outcome_first', label: 'Says the outcome in the first lines', ok: OUTCOME.test(sentences) },
    { key: 'real_reason', label: 'Gives a real reason', ok: REASON.test(body) },
    { key: 'next_steps', label: 'Says what happens next', ok: NEXT.test(body) },
    { key: 'no_bias', label: 'No biased or cold wording', ok: !hasBias && !COLD.test(body) },
  ];
}
