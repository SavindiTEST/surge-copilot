import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { SupabaseService } from './supabase/supabase.service';

// Shared
import { AccessService } from './common/access.service';
import { AuditService } from './common/audit.service';
import { SettingsService } from './common/settings.service';

// Auth & users (SYS-01, SYS-01b)
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AuthGuard } from './auth/auth.guard';
import { AdminController } from './admin/admin.controller';
import { AdminService } from './admin/admin.service';
import { TeamController } from './team/team.controller';
import { TeamService } from './team/team.service';

// AI
import { AiController } from './ai/ai.controller';
import { AiService } from './ai/ai.service';
import { HireLensAiService } from './ai/hirelens-ai.service';

// Positions & skills (HR-01 – HR-03)
import { PositionsController } from './positions/positions.controller';
import { PositionsService } from './positions/positions.service';

// CV intake, security scan, evidence and ranking (HR-04 – HR-06).
// Replaces the Sprint 1.1 candidate portal (applications/, cv/,
// screening/), whose files are kept but no longer registered.
import { IntakeController } from './intake/intake.controller';
import { IntakeService } from './intake/intake.service';
import { CvAnalysisService } from './intake/cv-analysis.service';
import { EvidenceService } from './intake/evidence.service';
import { ProfilesService } from './intake/profiles.service';
import { CandidatesService } from './intake/candidates.service';
import { RankingService } from './intake/ranking.service';
import { ScansService } from './intake/scans.service';

// Pipeline, interviews, decisions, messages (Sprint 1.2)
import { PipelineController } from './pipeline/pipeline.controller';
import { PipelineService } from './pipeline/pipeline.service';
import { InterviewsController } from './interviews/interviews.controller';
import { InterviewsService } from './interviews/interviews.service';
import { HiringController } from './hiring/hiring.controller';
import { HiringService } from './hiring/hiring.service';
import { MessagesController } from './messages/messages.controller';
import { MessagesService } from './messages/messages.service';

// Privacy, validation, reports, governance
import { PrivacyController } from './privacy/privacy.controller';
import { PrivacyService } from './privacy/privacy.service';
import { DataDeletionService } from './privacy/data-deletion.service';
import { RetentionService } from './privacy/retention.service';
import { ValidationController } from './validation/validation.controller';
import { ValidationService } from './validation/validation.service';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';
import { GovernanceController } from './governance/governance.controller';
import { CronController } from './governance/cron.controller';
import { HomeService } from './governance/home.service';
import { AuditLogService } from './governance/audit-log.service';

@Module({
  imports: [],
  controllers: [
    AppController,
    AuthController,
    AdminController,
    TeamController,
    AiController,
    PositionsController,
    IntakeController,
    PipelineController,
    InterviewsController,
    HiringController,
    MessagesController,
    PrivacyController,
    ValidationController,
    ReportsController,
    GovernanceController,
    CronController,
  ],
  providers: [
    SupabaseService,
    AccessService,
    AuditService,
    SettingsService,
    AuthService,
    AuthGuard,
    AdminService,
    TeamService,
    AiService,
    HireLensAiService,
    PositionsService,
    IntakeService,
    CvAnalysisService,
    EvidenceService,
    ProfilesService,
    CandidatesService,
    RankingService,
    ScansService,
    PipelineService,
    InterviewsService,
    HiringService,
    MessagesService,
    PrivacyService,
    DataDeletionService,
    RetentionService,
    ValidationService,
    ReportsService,
    HomeService,
    AuditLogService,
  ],
})
export class AppModule {}
