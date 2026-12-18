import {
  Injectable,
  ForbiddenException,
  BadRequestException,
  InternalServerErrorException,
  ConflictException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { AuditService } from '../common/audit.service';
import { NOTICE_VERSION, retentionMonths } from '../privacy/notice';

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: AuditService,
  ) {}

  async apply(
    positionId: string,
    aiConsent: boolean,
    noticeVersion: unknown,
    user: any,
    token: string,
  ) {
    if (user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can apply for vacancies',
      );
    }

    if (typeof aiConsent !== 'boolean') {
      throw new BadRequestException(
        'AI consent choice is required',
      );
    }

    // CAN-02: the candidate must be shown the current AI-use notice.
    if (noticeVersion !== NOTICE_VERSION) {
      throw new BadRequestException(
        'Please read and acknowledge the current AI-use and data retention notice before applying',
      );
    }

    const supabase =
      this.supabaseService.getClient(token);

    const { data, error } = await supabase
      .from('applications')
      .insert({
        candidate_id: user.id,
        position_id: positionId,
        ai_consent: aiConsent,
        status: 'applied',
      })
      .select()
      .single();

    if (error?.code === '23505') {
      throw new ConflictException(
        'You have already applied for this position',
      );
    }

    if (error) {
      throw new BadRequestException(
        'Unable to submit application',
      );
    }

    const now = new Date();
    const retentionUntil = new Date(now);
    retentionUntil.setMonth(
      retentionUntil.getMonth() + retentionMonths(),
    );

    const admin = this.supabaseService.getAdminClient();

    const { data: updated, error: noticeError } = await admin
      .from('applications')
      .update({
        stage: 'applied',
        stage_updated_at: now.toISOString(),
        source: 'candidate_portal',
        notice_version: NOTICE_VERSION,
        notice_accepted_at: now.toISOString(),
        retention_until: retentionUntil.toISOString(),
      })
      .eq('id', data.id)
      .select('*')
      .single();

    if (noticeError || !updated) {
      throw new InternalServerErrorException(
        'Application saved but the notice acknowledgement could not be recorded',
      );
    }

    await admin.from('application_stage_history').insert({
      application_id: data.id,
      from_stage: null,
      to_stage: 'applied',
      reason: 'Application submitted by candidate',
      changed_by: user.id,
      changed_at: now.toISOString(),
    });

    await this.audit.log(
      user.id,
      'application_submitted',
      'application',
      data.id,
      {
        ai_consent: aiConsent,
        notice_version: NOTICE_VERSION,
        retention_until: retentionUntil.toISOString(),
      },
    );

    return updated;
  }

  async getMyApplications(
    user: any,
    token: string,
  ) {
    if (user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can access this endpoint',
      );
    }

    const supabase =
      this.supabaseService.getClient(token);

    const { data, error } = await supabase
      .from('applications')
      .select('*')
      .eq('candidate_id', user.id)
      .order('applied_at', {
        ascending: false,
      });

    if (error) {
      throw new InternalServerErrorException(
        'Unable to retrieve applications',
      );
    }

    return data;
  }
}