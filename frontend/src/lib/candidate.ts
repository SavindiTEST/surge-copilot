/** Shared types and helpers for the candidate evidence and review pages. */
export interface EvidenceItem {
  requirement_id: string
  skill_name: string
  requirement_type: 'must_have' | 'nice_to_have'
  importance: 'high' | 'medium' | 'low'
  points?: number | null
  strength: 'strong' | 'met' | 'partial' | 'missing'
  quote: string | null
  location: string | null
  explanation: string | null
  method: string | null
}

export interface CandidateDetail {
  application_id: string
  code: string
  revealed: boolean
  position: { id: string; title: string; requirements_version: number }
  stage: string
  stage_label: string
  rank: number | null
  ranked_total: number
  score: { score: number; label: string; must_met: number; must_total: number; nice_met: number; nice_total: number } | null
  needs_rescore: boolean
  list_version: number | null
  needs_review: boolean
  cv: { id: string; file_name: string; format: string; status: string; ocr_confidence: number | null; page_count: number | null } | null
  scan: { cv_document_id: string; status: string; flagged: boolean; hidden_word_count: number } | null
  structured: {
    roles?: { title: string; company: string; period: string }[]
    skills?: string[]
    projects_text?: string
    experience_text?: string
    education?: { level: string | null; field: string | null; institution: string | null }[]
  } | null
  evidence: EvidenceItem[]
}

const WEIGHT = { high: 3, medium: 2, low: 1 } as const
const TOTAL = { must_have: 80, nice_to_have: 20 } as const

/** Points for each requirement: HR-set, or split by importance (80/20). */
export function pointsFor(items: EvidenceItem[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const kind of ['must_have', 'nice_to_have'] as const) {
    const group = items.filter(i => i.requirement_type === kind)
    if (group.every(i => i.points != null)) {
      group.forEach(i => out.set(i.requirement_id, i.points!))
      continue
    }
    const w = group.map(i => WEIGHT[i.importance] ?? 2)
    const sum = w.reduce((a, b) => a + b, 0)
    let left: number = TOTAL[kind]
    group.forEach((item, index) => {
      const share = index === group.length - 1 ? left : Math.round((w[index] / sum) * TOTAL[kind])
      out.set(item.requirement_id, share)
      left -= share
    })
  }
  return out
}

export const earned = (strength: string, points: number) =>
  strength === 'strong' || strength === 'met' ? points : strength === 'partial' ? Math.round(points / 2) : 0

export function strengthChip(e: EvidenceItem): { tone: 'g' | 'a' | 'r' | 'n'; label: string } {
  if (e.strength === 'strong' || e.strength === 'met') return { tone: 'g', label: 'Met' }
  if (e.strength === 'partial') return { tone: 'a', label: 'Partly met' }
  return e.quote ? { tone: 'r', label: 'Not met' } : { tone: 'n', label: 'Not found' }
}
