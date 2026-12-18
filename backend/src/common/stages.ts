// HR-07 pipeline stages (HireLens adds "Manager review").
export const STAGES = [
  'applied',
  'screened',
  'shortlisted',
  'interview',
  'manager_review',
  'offer',
  'hired',
  'closed',
] as const;

export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  applied: 'Applied',
  screened: 'Screened',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  manager_review: 'Manager review',
  offer: 'Offer',
  hired: 'Hired',
  closed: 'Closed',
};

// Forward moves plus one step back for corrections. Hired and Closed are
// final: a closed application is never silently reopened.
export const STAGE_TRANSITIONS: Record<Stage, Stage[]> = {
  applied: ['screened', 'shortlisted', 'closed'],
  screened: ['shortlisted', 'applied', 'closed'],
  shortlisted: ['interview', 'closed'],
  interview: ['manager_review', 'offer', 'shortlisted', 'closed'],
  manager_review: ['offer', 'interview', 'closed'],
  offer: ['hired', 'manager_review', 'closed'],
  hired: [],
  closed: [],
};

// The kanban shows every shortlisted candidate (HR-07).
export const KANBAN_STAGES: Stage[] = [
  'shortlisted',
  'interview',
  'manager_review',
  'offer',
  'hired',
  'closed',
];

// Interviews, comparisons and decisions are only for these stages.
export const POST_SHORTLIST_STAGES: Stage[] = [
  'shortlisted',
  'interview',
  'manager_review',
  'offer',
  'hired',
];

// Order used for funnels ("reached at least this stage").
export const FUNNEL_ORDER: Stage[] = [
  'applied',
  'screened',
  'shortlisted',
  'interview',
  'manager_review',
  'offer',
  'hired',
];

export function isStage(value: unknown): value is Stage {
  return typeof value === 'string' && (STAGES as readonly string[]).includes(value);
}

export function stageLabel(stage: string): string {
  return isStage(stage) ? STAGE_LABELS[stage] : stage;
}
