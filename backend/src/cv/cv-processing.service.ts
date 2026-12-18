import {
  Injectable,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';

import { SupabaseService } from '../supabase/supabase.service';
import { CvParserService } from './cv-parser.service';
import { CvMatchingService } from './cv-matching.service';
import { AiService } from '../ai/ai.service';

@Injectable()
export class CvProcessingService {
  constructor(
  private readonly supabaseService: SupabaseService,
  private readonly cvParserService: CvParserService,
  private readonly cvMatchingService: CvMatchingService,
  private readonly aiService: AiService,
) {}

  async processCv(
    documentId: string,
    file: Express.Multer.File,
    user: any,
    token: string,
  ) {
    if (user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can process their CVs',
      );
    }

    const client =
      this.supabaseService.getClient(token);

    const { data: document, error: documentError } =
      await client
        .from('cv_documents')
        .select('id, application_id, processing_status')
        .eq('id', documentId)
        .single();

    if (
      documentError ||
      !document ||
      document.processing_status !== 'pending'
    ) {
      throw new ForbiddenException(
        'Invalid CV document or access denied',
      );
    }

    const { data: application, error: applicationError } =
      await client
        .from('applications')
        .select('id, candidate_id, ai_consent')
        .eq('id', document.application_id)
        .eq('candidate_id', user.id)
        .single();

    if (
      applicationError ||
      !application ||
      !application.ai_consent
    ) {
      throw new ForbiddenException(
        'Application ownership or consent validation failed',
      );
    }

    const admin =
      this.supabaseService.getAdminClient();

    const { data: claimed, error: claimError } =
      await admin
        .from('cv_documents')
        .update({ processing_status: 'processing' })
        .eq('id', documentId)
        .eq('processing_status', 'pending')
        .select('id')
        .single();

    if (claimError || !claimed) {
      throw new InternalServerErrorException(
        'Unable to start CV processing',
      );
    }

    try {
      const extraction =
        await this.cvParserService.extractDocument(file);

      const parsed =
        this.cvParserService.parseCv(extraction.text);


        const aiProfile =
  !extraction.hiddenTextSuspected &&
  !parsed.suspiciousContent &&
  extraction.hiddenTextCheck !== 'not_supported_for_docx'
    ? await this.aiService.extractCvProfile(
        extraction.text,
      )
    : null;

const aiExtractionUsed = aiProfile !== null;
      const anonymisedText =
        parsed.extractedSkills.length > 0
          ? `Detected technical skills: ${
              parsed.extractedSkills.join(', ')
            }. Human verification required.`
          : 'No supported skills detected. Human review required.';

      const { data: profile, error: profileError } =
        await admin
          .from('parsed_profiles')
          .insert({
            cv_document_id: documentId,
           skills: parsed.extractedSkills,
            education: aiProfile?.education ?? [],
            work_experience: aiProfile?.work_experience ?? [],
            certifications: aiProfile?.certifications ?? [],
            anonymised_text: anonymisedText,
            is_anonymised: true,
            requires_human_review: true,
          })
          .select('id')
          .single();

      if (profileError || !profile) {
        throw new Error('Profile registration failed');
      }

      const matching =
  await this.cvMatchingService.generateMatches(
    profile.id,
    application.id,
    parsed.extractedSkills,
    aiProfile?.work_experience ?? [],
  );

      const flags = [];

      if (extraction.hiddenTextSuspected) {
        flags.push({
          cv_document_id: documentId,
          flag_type: 'hidden_text',
          description:
            'Potential hidden PDF text detected. Human investigation required.',
          severity: 'high',
          is_resolved: false,
        });
      }

      if (parsed.suspiciousContent) {
        flags.push({
          cv_document_id: documentId,
          flag_type: 'prompt_injection',
          description:
            'Potential screening manipulation detected.',
          severity: 'high',
          is_resolved: false,
        });
      }

      if (flags.length > 0) {
        const { error: flagError } =
          await admin
            .from('security_flags')
            .insert(flags);

        if (flagError) {
          throw new Error(
            'Security flag registration failed',
          );
        }
      }

      const { error: auditError } = await admin
        .from('audit_logs')
        .insert({
          user_id: user.id,
          action: 'cv_processed',
          entity_type: 'cv_document',
          entity_id: documentId,
          details: {
            profile_id: profile.id,
            ocr_required: extraction.ocrRequired,
            security_flags: flags.length,
          },
        });

      if (auditError) {
        throw new Error('Audit logging failed');
      }

      const { error: updateError } =
        await admin
          .from('cv_documents')
          .update({
            processing_status: 'completed',
            ocr_required: extraction.ocrRequired,
          })
          .eq('id', documentId);

      if (updateError) {
        throw new Error(
          'Processing status update failed',
        );
      }

      return {
        documentId,
        profileId: profile.id,
        ...parsed,
        anonymisedText,
        ocrRequired: extraction.ocrRequired,
        hiddenTextSuspected:
          extraction.hiddenTextSuspected,
        hiddenTextCheck:
          extraction.hiddenTextCheck,
        securityFlags: flags.length,
        processingMethod:
          extraction.processingMethod,
        matching,
        aiExtractionUsed,
structuredProfile: {
  skills: parsed.extractedSkills,
  education: aiProfile?.education ?? [],
  workExperience: aiProfile?.work_experience ?? [],
  certifications: aiProfile?.certifications ?? [],
},
            databaseProcessingStatus: 'completed',
      };

    } catch {
      await admin
        .from('cv_documents')
        .update({
          processing_status: 'failed',
        })
        .eq('id', documentId);

      throw new InternalServerErrorException(
        'CV processing failed',
      );
    }
  }
}