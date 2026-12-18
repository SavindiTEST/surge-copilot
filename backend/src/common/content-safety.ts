// Shared checks for fairness rules used by INT-01 (questions),
// INT-03 (interview summaries) and HR-08 (outcome messages).

interface TermRule {
  category: string;
  pattern: RegExp;
}

// Personal characteristics that must not appear in interview questions,
// interview feedback or outcome messages. Terms that are common in
// technical language (for example "race condition", "foreign key",
// "blind screening", "single sign-on") are deliberately not listed.
const PERSONAL_CHARACTERISTIC_RULES: TermRule[] = [
  {
    category: 'age',
    pattern:
      /\b(age|aged|how old|years old|young|younger|youthful|elderly|too old|too young|date of birth|retirement age|millennial|boomer)\b/i,
  },
  {
    category: 'appearance',
    pattern:
      /\b(appearance|attractive|unattractive|handsome|beautiful|ugly|good[- ]looking|overweight|skinny|tattoos?|piercings?|well[- ]dressed|makeup)\b/i,
  },
  {
    category: 'gender or sex',
    pattern:
      /\b(gender|male|female|woman|women|girl|girls|lady|ladies|gentleman|feminine|masculine|maternity|paternity|pregnan\w*)\b/i,
  },
  {
    category: 'family or marital status',
    pattern:
      /\b(married|marital|divorced|spouse|husband|wife|boyfriend|girlfriend|children|kids|childcare|family plans|plan to have)\b/i,
  },
  {
    category: 'religion',
    pattern:
      /\b(religion|religious|church|mosque|kovil|buddhist|christian|muslim|hindu|catholic|jewish)\b/i,
  },
  {
    category: 'nationality, race or ethnicity',
    pattern:
      /\b(nationality|national origin|racial|ethnic\w*|caste|accent|native speaker|foreigner|immigrant|sinhalese|tamil|burgher|skin colou?r|where are you from)\b/i,
  },
  {
    category: 'health or disability',
    pattern:
      /\b(disab\w*|handicap\w*|illness|medical condition|mental health|wheelchair|deaf)\b/i,
  },
  {
    category: 'politics',
    pattern: /\b(political views|politics|voted for|party member)\b/i,
  },
];

export interface FlaggedTerm {
  category: string;
  term: string;
}

export function findPersonalCharacteristics(
  text: string,
): FlaggedTerm[] {
  if (typeof text !== 'string' || !text.trim()) {
    return [];
  }

  const found: FlaggedTerm[] = [];
  const seen = new Set<string>();

  for (const rule of PERSONAL_CHARACTERISTIC_RULES) {
    const global = new RegExp(rule.pattern.source, 'gi');
    let match: RegExpExecArray | null;

    while ((match = global.exec(text)) !== null) {
      const term = match[0].toLowerCase();
      const key = `${rule.category}:${term}`;

      if (!seen.has(key)) {
        seen.add(key);
        found.push({ category: rule.category, term });
      }
    }
  }

  return found;
}

export function describeFlags(flags: FlaggedTerm[]): string {
  return flags
    .map(flag => `"${flag.term}" (${flag.category})`)
    .join(', ');
}

// INT-03: a summary must never recommend hiring or rejecting.
const RECOMMENDATION_PATTERN =
  /\b(recommend\w*|should (be )?(hire|hired|reject|rejected)|(do not|don't|should not) hire|must hire|hire (him|her|them|this candidate)|reject (him|her|them|this candidate)|strong (yes|no)|not a fit|good fit|perfect fit|offer (him|her|them) the (job|role)|move forward with)\b/i;

export function containsHiringRecommendation(text: string): boolean {
  return typeof text === 'string' && RECOMMENDATION_PATTERN.test(text);
}

export function removeHiringRecommendations(text: string): string {
  if (typeof text !== 'string') {
    return '';
  }

  return text
    .split(/(?<=[.!?])\s+/)
    .filter(sentence => !RECOMMENDATION_PATTERN.test(sentence))
    .join(' ')
    .trim();
}
