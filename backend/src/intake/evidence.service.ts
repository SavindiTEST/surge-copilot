import { Injectable } from '@nestjs/common';
import { AnalysedPage } from './cv-analysis.service';
import { AiCvProfile, AiEvidence } from '../ai/hirelens-ai.service';

/**
 * HR-03 / FR8 / FR9: every point of a score is backed by evidence quoted
 * from the CV. Rules find the evidence deterministically; when AI is on,
 * its proposals are accepted only if the quote exists word-for-word in the
 * visible CV text. Missing skills are shown as missing, never hidden.
 */

export type Section =
  | 'header'
  | 'summary'
  | 'experience'
  | 'projects'
  | 'skills'
  | 'education'
  | 'certifications'
  | 'other';

export type Strength = 'strong' | 'met' | 'partial' | 'missing';

export interface CvLine {
  text: string;
  page: number | null;
  section: Section;
  index: number;
}

export interface Role {
  title: string;
  company: string | null;
  start: string | null;
  end: string | null;
  line: string;
}

export interface StructuredProfile {
  full_name: string | null;
  email: string | null;
  phone: string | null;
  roles: Role[];
  education: { level: string | null; field: string | null; institution: string | null }[];
  certifications: string[];
  skills: string[];
  years_experience: number | null;
  employment_gaps: { label: string; months: number }[];
}

export interface RequirementInput {
  id: string;
  skill_name: string;
  requirement_type: 'must_have' | 'nice_to_have';
  importance: 'high' | 'medium' | 'low';
  /** HR-set points; when present they replace the importance weight. */
  points?: number | null;
}

export interface EvidenceResult {
  requirement_id: string;
  strength: Strength;
  quote: string | null;
  location: string | null;
  method: 'ai_verified' | 'rules';
  explanation: string;
}

export interface ScoreSummary {
  score: number;
  label: string;
  must_met: number;
  must_total: number;
  nice_met: number;
  nice_total: number;
}

export const SECTION_LABELS: Record<Section, string> = {
  header: 'Header',
  summary: 'Summary',
  experience: 'Experience',
  projects: 'Projects',
  skills: 'Skills',
  education: 'Education',
  certifications: 'Certifications',
  other: 'CV',
};

const SECTION_PATTERNS: [Section, RegExp][] = [
  ['experience', /^(work\s+|professional\s+|employment\s+|relevant\s+|career\s+)?(experience|employment( history)?|work history|career history)\b/i],
  ['projects', /^(key\s+|selected\s+|personal\s+)?(projects?|portfolio)\b/i],
  ['skills', /^(technical\s+|core\s+|key\s+)?(skills|competencies|technologies|tech stack|tools|expertise)\b/i],
  ['education', /^(education|qualifications|academic( background)?)\b/i],
  ['certifications', /^(certifications?|licen[cs]es|courses|training)\b/i],
  ['summary', /^(summary|profile|about( me)?|objective|personal statement|professional summary)\b/i],
];

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_RX =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DATE_PART = `(?:(${MONTH_RX})\\.?\\s+|(\\d{1,2})[/.-])?((?:19|20)\\d{2})`;
const RANGE_RX = new RegExp(
  `${DATE_PART}\\s*(?:-|–|—|to|until|till)\\s*(?:${DATE_PART}|(present|current|now|today|date|ongoing))`,
  'i',
);

const ACTION_VERBS =
  /\b(built|led|lead|designed|developed|implemented|migrated|optimi[sz]ed|delivered|owned|maintained|created|architected|deployed|automated|scaled|reduced|improved|launched|mentored|coached|wrote|shipped|managed|ran|introduced|refactored|integrated|configured|tested|documented|handled|drove|established)\b/i;

const ALIASES: Record<string, string[]> = {
  'node.js': ['node.js', 'nodejs', 'node'],
  react: ['react', 'react.js', 'reactjs'],
  javascript: ['javascript', 'js', 'es6', 'ecmascript'],
  typescript: ['typescript'],
  postgresql: ['postgresql', 'postgres', 'psql'],
  postgres: ['postgresql', 'postgres'],
  kubernetes: ['kubernetes', 'k8s'],
  'ci/cd': ['ci/cd', 'ci / cd', 'cicd', 'continuous integration', 'continuous delivery', 'continuous deployment', 'github actions', 'gitlab ci', 'jenkins', 'circleci', 'release pipeline'],
  'ci/cd pipelines': ['ci/cd', 'cicd', 'continuous integration', 'continuous delivery', 'github actions', 'gitlab ci', 'jenkins', 'circleci', 'pipelines'],
  rest: ['rest', 'restful', 'rest api', 'openapi', 'swagger'],
  'rest api': ['rest api', 'rest apis', 'restful', 'openapi', 'rest endpoints', 'rest'],
  'rest api design': ['rest api', 'rest apis', 'restful', 'openapi', 'rest endpoints', 'api design'],
  aws: ['aws', 'amazon web services', 'ec2', 'lambda', 's3'],
  gcp: ['gcp', 'google cloud'],
  azure: ['azure'],
  docker: ['docker', 'containers', 'containerised', 'containerized'],
  graphql: ['graphql', 'apollo'],
  mentoring: ['mentor', 'mentored', 'mentoring', 'mentorship', 'coached', 'coaching'],
  'mentoring junior engineers': ['mentor', 'mentored', 'mentoring', 'mentorship', 'coached', 'coaching'],
  agile: ['agile', 'scrum', 'kanban', 'sprint'],
  scrum: ['scrum', 'agile', 'sprint'],
  'agile / scrum': ['agile', 'scrum'],
  communication: ['communication', 'communicated', 'presented', 'stakeholder', 'stakeholders'],
  testing: ['testing', 'jest', 'cypress', 'playwright', 'unit test', 'unit tests', 'tdd'],
  sql: ['sql', 'mysql', 'postgresql', 'postgres', 'sqlite', 't-sql', 'pl/sql'],
  'full-stack': ['full-stack', 'full stack', 'fullstack'],
  python: ['python', 'django', 'flask', 'fastapi'],
  java: ['java', 'spring'],
  css: ['css', 'scss', 'sass', 'tailwind'],
  html: ['html', 'html5'],
  git: ['git', 'github', 'gitlab', 'bitbucket'],
  nestjs: ['nestjs', 'nest.js'],
  angular: ['angular'],
  'vue': ['vue', 'vue.js', 'vuejs'],
  mongodb: ['mongodb', 'mongo'],
  redis: ['redis'],
  terraform: ['terraform'],
  figma: ['figma'],
};

const STOP_WORDS = new Set([
  'experience', 'experienced', 'knowledge', 'of', 'in', 'with', 'and', 'or', 'the', 'a', 'an', 'skills', 'skill',
  'strong', 'good', 'solid', 'proven', 'ability', 'to', 'design', 'designing', 'development', 'developing', 'using',
  'proficiency', 'proficient', 'understanding', 'working', 'hands-on', 'familiarity', 'familiar', 'plus', 'is',
  'for', 'on', 'excellent', 'advanced', 'basic', 'deep', 'practical', 'commercial', 'professional',
]);

const KNOWN_SKILLS = [
  'JavaScript', 'TypeScript', 'React', 'Angular', 'Vue', 'Next.js', 'Node.js', 'NestJS', 'Express', 'HTML', 'CSS',
  'Tailwind', 'SQL', 'PostgreSQL', 'MySQL', 'MongoDB', 'Redis', 'GraphQL', 'REST', 'Python', 'Django', 'Flask',
  'Java', 'Spring', 'C#', '.NET', 'Go', 'Rust', 'PHP', 'Laravel', 'Ruby', 'Kotlin', 'Swift', 'Docker', 'Kubernetes',
  'AWS', 'Azure', 'GCP', 'Terraform', 'Git', 'GitHub Actions', 'Jenkins', 'CI/CD', 'Jest', 'Cypress', 'Playwright',
  'Figma', 'Agile', 'Scrum', 'Linux', 'Supabase', 'Firebase', 'Power BI', 'Tableau', 'Excel', 'Pandas', 'TensorFlow',
];

export const STRENGTH_VALUE: Record<Strength, number> = { strong: 1, met: 0.85, partial: 0.5, missing: 0 };
const IMPORTANCE_WEIGHT: Record<string, number> = { high: 3, medium: 2, low: 1 };

function escapeRx(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termRegex(term: string): RegExp {
  const caseSensitive = term.length <= 2;

  return new RegExp(`(?<![\\w])${escapeRx(term)}(?![\\w])`, caseSensitive ? '' : 'i');
}

export function normaliseForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[^a-z0-9+#./' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function monthIndex(monthName: string | undefined, monthNumber: string | undefined, year: string): number {
  let month = 0;

  if (monthName) month = Math.max(0, MONTH_NAMES.indexOf(monthName.slice(0, 3).toLowerCase()));
  else if (monthNumber) month = Math.min(11, Math.max(0, Number(monthNumber) - 1));

  return Number(year) * 12 + month;
}

function formatMonth(index: number): string {
  return `${MONTH_LABELS[index % 12]} ${Math.floor(index / 12)}`;
}

@Injectable()
export class EvidenceService {
  // -------------------------------------------------------------------
  // Lines and sections
  // -------------------------------------------------------------------
  toLines(pages: AnalysedPage[]): CvLine[] {
    const lines: CvLine[] = [];
    let section: Section = 'header';
    let index = 0;

    for (const page of pages) {
      for (const raw of page.lines) {
        const text = raw.replace(/\s+/g, ' ').trim();

        if (!text) continue;

        const heading = text.replace(/[:\-–—|•·]+$/, '').trim();

        if (heading.length <= 40 && heading.split(' ').length <= 5) {
          const match = SECTION_PATTERNS.find(([, rx]) => rx.test(heading));

          if (match) {
            section = match[0];
            lines.push({ text, page: page.page, section, index: index++ });
            continue;
          }
        }

        if (section === 'header' && index > 8) section = 'other';

        lines.push({ text, page: page.page, section, index: index++ });
      }
    }

    return lines;
  }

  location(line: CvLine | undefined): string | null {
    if (!line) return null;

    const label = SECTION_LABELS[line.section];

    return line.page ? `p.${line.page} · ${label}` : label;
  }

  // -------------------------------------------------------------------
  // Structured profile (rules)
  // -------------------------------------------------------------------
  structure(lines: CvLine[]): StructuredProfile {
    const text = lines.map(l => l.text).join('\n');
    const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? null;
    const phone = text.match(/(?:\+?\d[\d\s().-]{7,}\d)/)?.[0]?.trim() ?? null;

    let fullName: string | null = null;

    for (const line of lines.slice(0, 6)) {
      const candidate = line.text.replace(/\b(curriculum vitae|resume|cv)\b/gi, '').trim();

      if (
        /^[A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+){1,3}$/.test(candidate) &&
        !SECTION_PATTERNS.some(([, rx]) => rx.test(candidate))
      ) {
        fullName = candidate;
        break;
      }
    }

    const experienceLines = lines.some(l => l.section === 'experience')
      ? lines.filter(l => l.section === 'experience')
      : lines;

    const roles: Role[] = [];
    const intervals: [number, number][] = [];
    const now = new Date();
    const nowIndex = now.getFullYear() * 12 + now.getMonth();

    experienceLines.forEach((line, i) => {
      const match = line.text.match(RANGE_RX);

      if (!match || roles.length >= 12) return;

      const start = monthIndex(match[1], match[2], match[3]);
      const end = match[7] ? nowIndex : monthIndex(match[4], match[5], match[6] ?? match[3]);

      if (end >= start && end - start < 50 * 12) intervals.push([start, end]);

      let remainder = line.text
        .replace(match[0], ' ')
        .replace(/[()|·•]/g, ' ')
        .replace(/\s*[-–—,;:|]+\s*$/, '')
        .replace(/^\s*[-–—,;:|]+\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (remainder.replace(/[^A-Za-z]/g, '').length < 3 && i > 0) {
        remainder = experienceLines[i - 1].text;
      }

      const parts = remainder.split(/\s+(?:at|@)\s+|\s*[,|—–]\s+|\s+-\s+/).map(p => p.trim()).filter(Boolean);

      roles.push({
        title: (parts[0] ?? remainder).slice(0, 120),
        company: parts[1]?.replace(/[\s,;:|–—-]+$/, '').slice(0, 120) || null,
        start: match[3] ? `${match[1] ? MONTH_LABELS[monthIndex(match[1], undefined, match[3]) % 12] + ' ' : ''}${match[3]}` : null,
        end: match[7] ? 'Present' : (match[6] ?? null),
        line: line.text,
      });
    });

    // Union of role periods = years of experience; gaps > 3 months.
    intervals.sort((a, b) => a[0] - b[0]);

    const merged: [number, number][] = [];

    for (const interval of intervals) {
      const last = merged[merged.length - 1];

      if (last && interval[0] <= last[1] + 1) last[1] = Math.max(last[1], interval[1]);
      else merged.push([...interval]);
    }

    const months = merged.reduce((sum, [a, b]) => sum + (b - a + 1), 0);
    const gaps: { label: string; months: number }[] = [];

    for (let i = 1; i < merged.length; i++) {
      const from = merged[i - 1][1] + 1;
      const to = merged[i][0] - 1;

      if (to - from + 1 > 3) {
        const sameYear = Math.floor(from / 12) === Math.floor(to / 12);
        const label = sameYear
          ? `Gap ${MONTH_LABELS[from % 12]}–${MONTH_LABELS[to % 12]} ${Math.floor(to / 12)}`
          : `Gap ${formatMonth(from)}–${formatMonth(to)}`;

        gaps.push({ label, months: to - from + 1 });
      }
    }

    // Skills: skills-section tokens plus known skills anywhere.
    const skills = new Map<string, string>();

    for (const line of lines.filter(l => l.section === 'skills')) {
      if (SECTION_PATTERNS.some(([, rx]) => rx.test(line.text))) continue;

      for (const token of line.text.replace(/^[^:]{1,25}:\s*/, '').split(/[,;•|·]|\s\/\s/)) {
        const clean = token.replace(/[()]/g, '').trim();

        if (clean.length >= 2 && clean.length <= 30 && clean.split(' ').length <= 4) {
          skills.set(clean.toLowerCase(), clean);
        }
      }
    }

    for (const skill of KNOWN_SKILLS) {
      if (termRegex(skill).test(text)) skills.set(skill.toLowerCase(), skill);
    }

    const education: StructuredProfile['education'] = [];

    for (const line of lines.filter(l => l.section === 'education')) {
      const level =
        line.text.match(/\b(ph\.?d|doctorate)\b/i)?.[0] ??
        line.text.match(/\b(m\.?sc|m\.?eng|mba|ma|ms|master'?s?)\b/i)?.[0] ??
        line.text.match(/\b(b\.?sc|b\.?eng|ba|bs|bachelor'?s?|b\.?tech|hons)\b/i)?.[0] ??
        line.text.match(/\b(diploma|hnd|certificate|a\/l|a-levels?)\b/i)?.[0] ??
        null;

      if (!level) continue;

      const field = line.text.match(/\b(?:in|of)\s+([A-Z][A-Za-z &]+?)(?:[,(|–—-]|\s+at\s+|$)/)?.[1]?.trim() ?? null;
      const institution =
        line.text.match(/([A-Z][\w&.'’-]*(?:\s+(?:of|and|&|[A-Z][\w&.'’-]*))*\s+(?:University|College|Institute|School|Academy|Campus))/)?.[1] ??
        line.text.match(/((?:University|College|Institute) of [A-Z][\w ]+)/)?.[1] ??
        null;

      education.push({ level: level.toUpperCase().replace(/\./g, ''), field, institution });
    }

    const certifications = lines
      .filter(l => l.section === 'certifications' && !SECTION_PATTERNS.some(([, rx]) => rx.test(l.text)))
      .map(l => l.text.slice(0, 120))
      .slice(0, 10);

    return {
      full_name: fullName,
      email,
      phone,
      roles,
      education: education.slice(0, 6),
      certifications,
      skills: [...skills.values()].slice(0, 40),
      years_experience: months > 0 ? Math.round((months / 12) * 10) / 10 : null,
      employment_gaps: gaps,
    };
  }

  /** Prefers AI facts where present, keeps rules for identity, dates and contacts. */
  mergeProfile(rules: StructuredProfile, ai: AiCvProfile | null): StructuredProfile {
    if (!ai) return rules;

    return {
      ...rules,
      roles: ai.roles.length > 0 && rules.roles.length === 0
        ? ai.roles.map(role => ({ ...role, line: `${role.title}${role.company ? ', ' + role.company : ''}` }))
        : rules.roles,
      // The AI never sees where someone studied, so the rules keep that.
      education: rules.education.length > 0 ? rules.education : ai.education.map(e => ({ ...e, institution: null })),
      certifications: ai.certifications.length > 0 ? ai.certifications : rules.certifications,
      skills: [...new Map([...ai.skills, ...rules.skills].map(s => [s.toLowerCase(), s])).values()].slice(0, 40),
    };
  }

  // -------------------------------------------------------------------
  // Evidence per requirement
  // -------------------------------------------------------------------
  private termsFor(phrase: string): { all: string[][]; aliases: string[] } {
    const key = phrase.trim().toLowerCase();
    const aliases = ALIASES[key] ?? [];
    const tokens = key
      .split(/\s+/)
      .map(t => t.replace(/^[^a-z0-9.#+/]+|[^a-z0-9.#+/]+$/g, ''))
      .filter(t => t && !STOP_WORDS.has(t) && !/^\d+\+?$/.test(t));

    const tokenAlternatives = tokens.map(token => ALIASES[token] ?? [token]);

    return { all: tokenAlternatives, aliases: aliases.length ? aliases : [] };
  }

  private sentences(lines: CvLine[]): { text: string; line: CvLine }[] {
    const out: { text: string; line: CvLine }[] = [];

    for (const line of lines) {
      for (const part of line.text.split(/(?<=[.!?])\s+(?=[A-Z])|\s+[•·]\s+/)) {
        if (part.trim()) out.push({ text: part.trim(), line });
      }
    }

    return out;
  }

  private matchesPhrase(sentence: string, phrase: string): boolean {
    const { all, aliases } = this.termsFor(phrase);

    if (aliases.some(alias => termRegex(alias).test(sentence))) return true;
    if (termRegex(phrase.trim()).test(sentence)) return true;
    if (all.length === 0) return false;

    return all.every(alternatives => alternatives.some(term => termRegex(term).test(sentence)));
  }

  private trimQuote(text: string): string {
    const clean = text.replace(/^[-•·*▪◦]\s*/, '').replace(/\s+/g, ' ').trim();

    return clean.length > 180 ? clean.slice(0, 177).replace(/\s+\S*$/, '') + '…' : clean;
  }

  private ruleEvidence(
    requirement: RequirementInput,
    lines: CvLine[],
    profile: StructuredProfile,
  ): EvidenceResult {
    const name = requirement.skill_name.trim();
    const base = { requirement_id: requirement.id, method: 'rules' as const };

    // Years-of-experience requirements compare with the role dates.
    const years = name.match(/(\d+)\s*\+?\s*(?:years?|yrs?)/i);

    if (years) {
      const required = Number(years[1]);
      const actual = profile.years_experience;
      const latest = profile.roles[0];

      if (actual === null) {
        const claim = lines.find(l => /\b\d+\+?\s*(years?|yrs?)\b/i.test(l.text));

        return {
          ...base,
          strength: claim ? 'partial' : 'missing',
          quote: claim ? this.trimQuote(claim.text) : null,
          location: this.location(claim),
          explanation: claim
            ? 'Years stated in the CV; role dates could not be read.'
            : 'No role dates found in the CV.',
        };
      }

      const strength: Strength =
        actual >= required + 2 ? 'strong' : actual >= required ? 'met' : actual >= required - 1 ? 'partial' : 'missing';
      const line = latest ? lines.find(l => l.text === latest.line) : undefined;
      const rounded = Math.floor(actual);

      return {
        ...base,
        strength,
        quote: latest ? `${this.trimQuote(latest.line)} (${rounded} yrs in total).` : `${rounded} years from role dates.`,
        location: this.location(line),
        explanation: `${actual} years of experience from role dates; ${required} required.`,
      };
    }

    const phrases = name.split(/\s*\/\s*|\s*,\s*|\s*&\s*|\s+and\s+|\s+or\s+/i).map(p => p.trim()).filter(Boolean);
    const allSentences = this.sentences(lines.filter(l => !SECTION_PATTERNS.some(([, rx]) => rx.test(l.text))));

    const perPhrase = phrases.map(phrase => {
      const hits = allSentences.filter(s => this.matchesPhrase(s.text, phrase));
      const workHits = hits.filter(h => h.line.section === 'experience' || h.line.section === 'projects');
      const strongHits = workHits.filter(h => ACTION_VERBS.test(h.text) || /\d/.test(h.text));

      let strength: Strength = 'missing';

      if (strongHits.length > 0 && hits.length >= 2) strength = 'strong';
      else if (workHits.length > 0) strength = 'met';
      else if (hits.length > 0) strength = 'partial';

      const best = strongHits[0] ?? workHits[0] ?? hits.find(h => h.line.section === 'summary') ?? hits[0];

      return { strength, best, hits: hits.length };
    });

    const found = perPhrase.filter(p => p.strength !== 'missing');
    let strength: Strength;

    if (found.length === 0) strength = 'missing';
    else if (found.length < perPhrase.length) strength = 'partial';
    else {
      const order: Strength[] = ['missing', 'partial', 'met', 'strong'];
      strength = perPhrase.reduce<Strength>(
        (min, p) => (order.indexOf(p.strength) < order.indexOf(min) ? p.strength : min),
        'strong',
      );
    }

    const best = found.sort((a, b) => STRENGTH_VALUE[b.strength] - STRENGTH_VALUE[a.strength])[0]?.best;

    const explanation =
      strength === 'missing'
        ? 'No mention found in CV.'
        : strength === 'partial'
          ? found.length < perPhrase.length
            ? `Only part of "${name}" is shown in the CV.`
            : 'Listed or mentioned briefly, without work evidence.'
          : strength === 'met'
            ? 'Shown in work experience or projects.'
            : 'Specific evidence in work experience or projects.';

    return {
      ...base,
      strength,
      quote: best ? this.trimQuote(best.text) : null,
      location: this.location(best?.line),
      explanation,
    };
  }

  /** Rules for every requirement, upgraded by verified AI evidence. */
  evidence(
    requirements: RequirementInput[],
    lines: CvLine[],
    profile: StructuredProfile,
    ai: AiEvidence[] | null,
    /** The text the AI was given, which has identity details masked. */
    seen = '',
  ): EvidenceResult[] {
    const normalisedLines = lines.map(line => ({ line, norm: normaliseForMatch(line.text) }));
    const fullNorm = normaliseForMatch(lines.map(l => l.text).join(' '));
    const seenNorm = normaliseForMatch(seen.replace(/\n/g, ' '));

    return requirements.map(requirement => {
      const rules = this.ruleEvidence(requirement, lines, profile);
      const proposal = ai?.find(e => e.requirement_id === requirement.id);

      if (!proposal || !proposal.quote) return rules;

      const quoteNorm = normaliseForMatch(proposal.quote.replace(/…|\.\.\.$/g, ''));

      if (quoteNorm.length < 8 || !(fullNorm.includes(quoteNorm) || seenNorm.includes(quoteNorm))) return rules;

      // Verified quote: AI may upgrade or confirm, never invent.
      const head = quoteNorm.slice(0, 40);
      const line = normalisedLines.find(l => l.norm.includes(head))?.line;

      if (proposal.strength === 'missing') return rules;

      return {
        requirement_id: requirement.id,
        strength: proposal.strength,
        quote: this.trimQuote(proposal.quote),
        location: this.location(line) ?? rules.location,
        method: 'ai_verified',
        explanation:
          proposal.strength === 'partial'
            ? 'Partly shown in the CV (AI proposal, quote verified).'
            : 'Quoted from the CV (AI proposal, quote verified).',
      };
    });
  }

  // -------------------------------------------------------------------
  // Score
  // -------------------------------------------------------------------
  score(
    requirements: RequirementInput[],
    strengths: Map<string, Strength>,
  ): ScoreSummary {
    let total = 0;
    let earned = 0;
    let mustMet = 0;
    let niceMet = 0;

    for (const requirement of requirements) {
      const weight =
        requirement.points != null && requirement.points >= 0
          ? requirement.points
          : (IMPORTANCE_WEIGHT[requirement.importance] ?? 2) * (requirement.requirement_type === 'must_have' ? 1.5 : 1);
      const strength = strengths.get(requirement.id) ?? 'missing';

      total += weight;
      earned += weight * STRENGTH_VALUE[strength];

      if (strength !== 'missing') {
        if (requirement.requirement_type === 'must_have') mustMet++;
        else niceMet++;
      }
    }

    const score = total > 0 ? Math.round((earned / total) * 100) : 0;

    return {
      score,
      label: this.label(score),
      must_met: mustMet,
      must_total: requirements.filter(r => r.requirement_type === 'must_have').length,
      nice_met: niceMet,
      nice_total: requirements.filter(r => r.requirement_type === 'nice_to_have').length,
    };
  }

  label(score: number): string {
    if (score >= 85) return 'Strong match';
    if (score >= 70) return 'Good match';
    if (score >= 50) return 'Partial match';

    return 'Limited match';
  }

  /** Sprint 1.1 rows have no strength: found = met, otherwise missing. */
  legacyStrength(row: { strength?: string | null; evidence_status?: string | null }): Strength {
    if (row.strength && row.strength in STRENGTH_VALUE) return row.strength as Strength;

    return row.evidence_status === 'found' ? 'met' : 'missing';
  }

  // -------------------------------------------------------------------
  // Blind view helpers
  // -------------------------------------------------------------------
  anonymiseRoles(roles: Role[]): { title: string; company: string; period: string }[] {
    const companies = new Map<string, string>();

    return roles.map(role => {
      const key = (role.company ?? role.title).toLowerCase();

      if (!companies.has(key)) companies.set(key, `Company ${String.fromCharCode(65 + companies.size)}`);

      return {
        title: role.title,
        company: companies.get(key)!,
        period: [role.start, role.end].filter(Boolean).join('–'),
      };
    });
  }

  /** Removes contact details, links, names and university names. */
  redact(text: string, names: string[] = [], institutions: string[] = []): string {
    let out = text
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '█████')
      .replace(/(?:https?:\/\/|www\.)\S+|linkedin\.com\/\S+|github\.com\/\S+/gi, '█████')
      .replace(/\+?\d[\d\s().-]{7,}\d/g, '█████');

    for (const value of [...names, ...institutions]) {
      for (const part of [value, ...value.split(/\s+/).filter(p => p.length > 2 && /^[A-Z]/.test(p))]) {
        if (part.trim().length > 2) out = out.replace(new RegExp(`\\b${escapeRx(part.trim())}\\b`, 'gi'), '█████');
      }
    }

    return out.replace(
      /([A-Z][\w&.'’-]*(?:\s+(?:of|and|&|[A-Z][\w&.'’-]*))*\s+(?:University|College|Institute|Academy|Campus))|((?:University|College|Institute) of [A-Z][\w]+(?:\s[A-Z][\w]+)*)/g,
      '█████',
    );
  }
}
