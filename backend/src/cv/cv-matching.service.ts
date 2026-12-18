import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';

import { AiService } from '../ai/ai.service';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class CvMatchingService {
  constructor(
  private readonly supabaseService: SupabaseService,
  private readonly aiService: AiService,
) {}

  async generateMatches(
  profileId: string,
  applicationId: string,
  extractedSkills: string[],
  workExperience: string[] = [],
) {
    const admin =
      this.supabaseService.getAdminClient();

    const { data: application, error: appError } =
      await admin
        .from('applications')
        .select('id, position_id, ai_consent')
        .eq('id', applicationId)
        .single();

    if (
      appError ||
      !application ||
      !application.ai_consent
    ) {
      throw new InternalServerErrorException(
        'Application or consent validation failed',
      );
    }

    const { data: position, error: positionError } =
      await admin
        .from('positions')
        .select('id, status')
        .eq('id', application.position_id)
        .single();

    if (
      positionError ||
      !position ||
      position.status !== 'approved'
    ) {
      throw new InternalServerErrorException(
        'Position must be approved before matching',
      );
    }

    const { data: requirements, error: reqError } =
      await admin
        .from('job_requirements')
        .select('id, skill_name, requirement_type')
        .eq('position_id', position.id)
        .eq('is_approved', true);

    if (reqError || !requirements?.length) {
      throw new InternalServerErrorException(
        'Approved requirements not available',
      );
    }

    const normalisedSkills = extractedSkills.map(
      (skill) => skill.trim().toLowerCase(),
    );

   let aiEvidenceCount = 0;
let aiAttempts = 0;

const results = [];

for (const requirement of requirements) {
  const found = normalisedSkills.includes(
    requirement.skill_name.trim().toLowerCase(),
  );

  let aiEvidence = null;

  if (
    found &&
    workExperience.length > 0 &&
    aiAttempts < 5
  ) {
    aiAttempts++;

    aiEvidence =
      await this.aiService.generateRequirementEvidence(
        requirement.skill_name,
        workExperience,
      );
  }

  if (
    aiEvidence &&
    aiEvidence.evidence.toLowerCase().includes(
      requirement.skill_name.trim().toLowerCase(),
    )
  ) {
    aiEvidenceCount++;
  } else {
    aiEvidence = null;
  }

  results.push({
    parsed_profile_id: profileId,
    requirement_id: requirement.id,

    evidence: found
      ? aiEvidence?.evidence ??
        `Detected skill: ${requirement.skill_name}`
      : null,

    evidence_status: found
      ? 'found'
      : 'unverified',

    explanation: aiEvidence
      ? 'AI-assisted experience evidence. Human verification required.'
      : found
        ? 'Skill detected during CV extraction. Human verification required.'
        : 'Skill was not detected automatically. Manual review is required.',

    reviewed_by_hr: false,
  });
}

    const { error: matchingError } =
      await admin
        .from('matching_results')
        .insert(results);

    if (matchingError) {
      throw new InternalServerErrorException(
        'Unable to save matching results',
      );
    }

    return {
      totalRequirements: results.length,

      detectedRequirements: results.filter(
        (result) =>
          result.evidence_status === 'found',
      ).length,

      unverifiedRequirements: results.filter(
        (result) =>
          result.evidence_status === 'unverified',
      ).length,

      requiresHumanReview: true,
      aiEvidenceCount,
matchingMethod: aiEvidenceCount > 0
  ? 'AI-assisted evidence and deterministic skill matching'
  : 'Deterministic skill matching',
    };
  }
}
