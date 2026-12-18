import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { bearerMatches } from '../common/runtime';
import { IntakeService } from '../intake/intake.service';
import { RetentionService } from '../privacy/retention.service';
import { ReportsService } from '../reports/reports.service';

/**
 * Live site (Vercel) only. Vercel calls this once a day (see vercel.json)
 * with "Authorization: Bearer <CRON_SECRET>". It replaces the in-process
 * timers a normal server uses:
 * - CAN-02 / HR-12: delete data whose retention period has ended
 * - MGT-02: send scheduled management reports that are due
 * - FR4: resume CV processing that a stopped function left unfinished
 */
@Controller('cron')
export class CronController {
  constructor(
    private readonly intake: IntakeService,
    private readonly retention: RetentionService,
    private readonly reports: ReportsService,
  ) {}

  @Get('daily')
  async daily(@Headers('authorization') authorization?: string) {
    if (!bearerMatches(authorization, process.env.CRON_SECRET)) {
      throw new UnauthorizedException();
    }

    const [retention, reports, processing] = await Promise.allSettled([
      this.retention.runRetention(),
      this.reports.runSchedules(),
      this.intake.resumePending(),
    ]);
    const outcome = (result: PromiseSettledResult<unknown>) =>
      result.status === 'fulfilled' ? 'ok' : result.reason instanceof Error ? result.reason.message : 'failed';

    return {
      retention: outcome(retention),
      reports: outcome(reports),
      processing: outcome(processing),
    };
  }
}
