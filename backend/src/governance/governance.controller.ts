import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { requireRole } from '../common/roles';
import { HomeService } from './home.service';
import { AuditLogService, AuditFilters } from './audit-log.service';

@Controller()
@UseGuards(AuthGuard)
export class GovernanceController {
  constructor(
    private readonly home: HomeService,
    private readonly auditLog: AuditLogService,
  ) {}

  @Get('home')
  homePage(@Req() request: any) {
    return this.home.home(request.user);
  }

  @Get('nav-counts')
  navCounts(@Req() request: any) {
    return this.home.navCounts(request.user);
  }

  @Get('notifications')
  notifications(@Req() request: any) {
    return this.home.notifications(request.user);
  }

  @Get('search')
  search(@Query('q') q: string, @Req() request: any) {
    return this.home.search(request.user, q);
  }

  @Get('audit')
  audit(@Query() query: AuditFilters, @Req() request: any) {
    return this.auditLog.list(request.user, query ?? {});
  }

  @Get('audit/export')
  async exportAudit(@Query() query: AuditFilters, @Req() request: any, @Res() response: Response) {
    if (query?.format === 'pdf') {
      const pdf = await this.auditLog.exportPdf(request.user, query ?? {});

      response.setHeader('Content-Type', 'application/pdf');
      response.setHeader('Content-Disposition', `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.pdf"`);
      response.send(pdf);
      return;
    }

    const csv = await this.auditLog.exportCsv(request.user, query ?? {});

    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
    response.send(csv);
  }
}
