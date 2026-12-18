// HR-01 fallback: a deterministic skills list from a job description,
// used for the live preview and whenever AI is off or fails.

export interface RuleRequirement {
  skill_name: string;
  requirement_type: 'must_have' | 'nice_to_have';
  importance: 'high' | 'medium' | 'low';
}

const SKILLS: { name: string; terms: string[] }[] = [
  { name: 'React', terms: ['react', 'react.js', 'reactjs'] },
  { name: 'Node.js / TypeScript', terms: ['node.js / typescript', 'node.js/typescript'] },
  { name: 'Node.js', terms: ['node.js', 'nodejs', 'node'] },
  { name: 'TypeScript', terms: ['typescript'] },
  { name: 'JavaScript', terms: ['javascript'] },
  { name: 'Angular', terms: ['angular'] },
  { name: 'Vue.js', terms: ['vue', 'vue.js'] },
  { name: 'Next.js', terms: ['next.js', 'nextjs'] },
  { name: 'REST API design', terms: ['rest api', 'rest apis', 'restful'] },
  { name: 'GraphQL', terms: ['graphql'] },
  { name: 'PostgreSQL', terms: ['postgresql', 'postgres'] },
  { name: 'MySQL', terms: ['mysql'] },
  { name: 'MongoDB', terms: ['mongodb', 'mongo'] },
  { name: 'SQL', terms: ['sql'] },
  { name: 'Redis', terms: ['redis'] },
  { name: 'CI/CD pipelines', terms: ['ci/cd', 'cicd', 'continuous integration', 'github actions', 'jenkins'] },
  { name: 'AWS', terms: ['aws', 'amazon web services'] },
  { name: 'Azure', terms: ['azure'] },
  { name: 'GCP', terms: ['gcp', 'google cloud'] },
  { name: 'Docker', terms: ['docker'] },
  { name: 'Kubernetes', terms: ['kubernetes', 'k8s'] },
  { name: 'Terraform', terms: ['terraform'] },
  { name: 'Python', terms: ['python'] },
  { name: 'Java', terms: ['java'] },
  { name: 'C#', terms: ['c#', '.net'] },
  { name: 'Go', terms: ['golang'] },
  { name: 'PHP', terms: ['php'] },
  { name: 'HTML / CSS', terms: ['html', 'css'] },
  { name: 'Testing (Jest / Cypress)', terms: ['jest', 'cypress', 'playwright', 'unit testing', 'test automation'] },
  { name: 'Selenium', terms: ['selenium'] },
  { name: 'Figma', terms: ['figma'] },
  { name: 'User research', terms: ['user research', 'usability testing'] },
  { name: 'Power BI', terms: ['power bi'] },
  { name: 'Tableau', terms: ['tableau'] },
  { name: 'Excel', terms: ['excel'] },
  { name: 'Data visualisation', terms: ['data visualisation', 'data visualization', 'dashboards'] },
  { name: 'Statistics', terms: ['statistics', 'statistical'] },
  { name: 'Machine learning', terms: ['machine learning'] },
  { name: 'Linux', terms: ['linux'] },
  { name: 'Git', terms: ['git', 'github', 'gitlab'] },
  { name: 'Mentoring junior engineers', terms: ['mentor', 'mentoring', 'mentorship'] },
  { name: 'Agile / Scrum', terms: ['agile', 'scrum'] },
  { name: 'Stakeholder communication', terms: ['stakeholder', 'stakeholders'] },
];

const NICE_CUES = /\b(nice to have|nice-to-have|is a plus|are a plus|a plus|bonus|desirable|preferred|ideally|advantage|advantageous|familiarity|exposure to|would be great)\b/i;
const NICE_HEADING = /^(nice to have|nice-to-have|bonus|desirable|preferred|good to have|extras?)\b/i;
const MUST_HEADING = /^(you have|requirements|must have|must-have|essential|what you bring|about you|you will|responsibilities|qualifications)\b/i;

function escapeRx(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termRx(term: string): RegExp {
  return new RegExp(`(?<![\\w.])${escapeRx(term)}(?![\\w])`, term.length <= 3 ? '' : 'i');
}

export function rulesRequirements(title: string, description: string): RuleRequirement[] {
  const text = `${description}`.replace(/\r/g, '');
  const sentences = text
    .split(/\n+|(?<=[.!?])\s+|\s+·\s+|\s+•\s+/)
    .map(s => s.trim())
    .filter(Boolean);

  // Track section context ("You have…" vs "Nice to have…").
  let context: 'must' | 'nice' | 'neutral' = 'neutral';
  const tagged = sentences.map(sentence => {
    if (NICE_HEADING.test(sentence)) context = 'nice';
    else if (MUST_HEADING.test(sentence)) context = 'must';

    return { sentence, context };
  });

  const found = new Map<string, { nice: number; must: number; count: number; first: number }>();
  const covered = new Set<string>();

  SKILLS.forEach(skill => {
    if (skill.name === 'Node.js' && found.has('Node.js / TypeScript')) return;
    if (skill.name === 'TypeScript' && found.has('Node.js / TypeScript')) return;
    if (skill.name === 'SQL' && (found.has('PostgreSQL') || found.has('MySQL'))) return;

    tagged.forEach(({ sentence, context: ctx }, index) => {
      const lower = sentence.toLowerCase();
      const hit = skill.terms.some(term => termRx(term).test(skill.name === 'Go' ? sentence : lower));

      if (!hit) return;

      const isNice = NICE_CUES.test(sentence) || ctx === 'nice';
      const entry = found.get(skill.name) ?? { nice: 0, must: 0, count: 0, first: index };

      entry.count++;
      if (isNice) entry.nice++;
      else entry.must++;

      found.set(skill.name, entry);
      skill.terms.forEach(t => covered.add(t));
    });
  });

  // "Node.js / TypeScript" written together counts once.
  if (found.has('Node.js') && found.has('TypeScript')) {
    const a = found.get('Node.js')!;
    const b = found.get('TypeScript')!;

    found.set('Node.js / TypeScript', {
      nice: a.nice + b.nice,
      must: a.must + b.must,
      count: a.count + b.count,
      first: Math.min(a.first, b.first),
    });
    found.delete('Node.js');
    found.delete('TypeScript');
  }

  const result: (RuleRequirement & { first: number })[] = [];
  const titleLower = title.toLowerCase();

  for (const [name, entry] of found) {
    const mustHave = entry.must > 0 && entry.must >= entry.nice;
    const inTitle = name
      .toLowerCase()
      .split(/\s*\/\s*|\s+/)
      .some(part => part.length > 2 && titleLower.includes(part));

    result.push({
      skill_name: name,
      requirement_type: mustHave ? 'must_have' : 'nice_to_have',
      importance: mustHave ? (entry.count >= 2 || inTitle || entry.first <= 3 ? 'high' : 'medium') : 'low',
      first: entry.first,
    });
  }

  // Years of experience ("4 years of professional full-stack experience").
  const years = text.match(/(\d{1,2})\+?\s*(?:years?|yrs?)(?:\s+of)?\s+((?:[\w-]+\s+){0,3})experience/i);

  if (years) {
    const qualifier = years[2]
      .replace(/\b(professional|commercial|relevant|proven|hands-on|of)\b/gi, '')
      .trim();

    result.push({
      skill_name: `${years[1]} years ${qualifier ? qualifier + ' ' : ''}experience`.replace(/\s+/g, ' '),
      requirement_type: 'must_have',
      importance: 'high',
      first: 999,
    });
  }

  return result
    .sort((a, b) =>
      a.requirement_type === b.requirement_type ? a.first - b.first : a.requirement_type === 'must_have' ? -1 : 1,
    )
    .slice(0, 20)
    .map(({ first: _first, ...rest }) => rest);
}
