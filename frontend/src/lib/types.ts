import type { ChipTone } from '../ui'

export interface PositionStage {
  key: string
  label: string
  progress: number
  detail: string
}

export interface PositionSummary {
  id: string
  title: string
  reference: string | null
  department: string | null
  location: string | null
  status: string
  requirements_version: number | null
  draft_version: number | null
  closed_at: string | null
  created_at: string
  cv_count: number
  stage: PositionStage
  hiring_manager: { id: string; name: string } | null
  is_owner: boolean
}

export const POSITION_STAGE_TONES: Record<string, ChipTone> = {
  approve_skills: 'amber',
  screening: 'blue',
  interviewing: 'purple',
  under_review: 'dark',
  requirements_draft: 'grey',
  hired: 'green',
  closed: 'grey',
}

export interface ActionItem {
  key: string
  title: string
  detail: string
  priority: 'high' | 'normal'
  link: string
  count: number
}

export type Strength = 'strong' | 'met' | 'partial' | 'missing'

export const STRENGTH_TONES: Record<string, ChipTone> = {
  strong: 'green',
  met: 'green',
  partial: 'amber',
  missing: 'red',
}

export const STRENGTH_LABELS: Record<string, string> = {
  strong: 'Strong',
  met: 'Met',
  partial: 'Partial',
  missing: 'Missing',
}
