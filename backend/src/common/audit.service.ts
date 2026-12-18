import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';

// SYS-02: every important Sprint 1.2 action is written to audit_logs.
@Injectable()
export class AuditService {
  constructor(
    private readonly supabaseService: SupabaseService,
  ) {}

  async log(
    userId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const { error } = await this.supabaseService
      .getAdminClient()
      .from('audit_logs')
      .insert({
        user_id: userId,
        action,
        entity_type: entityType,
        entity_id: entityId,
        details,
      });

    if (error) {
      console.error('Audit logging failed:', action, error.code);

      throw new InternalServerErrorException(
        'The action could not be recorded in the audit log',
      );
    }
  }
}
