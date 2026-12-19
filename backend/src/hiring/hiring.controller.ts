import { Controller, Get, Post, Body, Param, Query, Req, Res, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { HiringService } from './hiring.service';

function ids(value: unknown): string[] {
  return typeof value === 'string' && value ? value.split(',').map(s => s.trim()).filter(Boolean).slice(0, 4) : [];
}

@Controller('hiring')
@UseGuards(AuthGuard)
export class HiringController {
  constructor(private readonly hiring: HiringService) {}

  @Get('shortlists')
  shortlists(@Req() request: any) {
    return this.hiring.shortlists(request.user);
  }

  @Get('positions/:positionId/compare')
  compare(@Param('positionId', ParseUUIDPipe) positionId: string, @Query('ids') q: string, @Req() request: any) {
    return this.hiring.compare(positionId, ids(q), request.user);
  }

  @Get('overview')
  overview(@Req() request: any) {
    return this.hiring.overview(request.user);
  }

  @Get('positions/:positionId/compare/pdf')
  async exportPdf(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Query('ids') q: string,
    @Req() request: any,
    @Res() response: Response,
  ) {
    const { fileName, pdf } = await this.hiring.exportComparisonPdf(positionId, ids(q), request.user);

    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.send(pdf);
  }

  @Get('positions/:positionId/compare/export')
  async export(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Query('ids') q: string,
    @Req() request: any,
    @Res() response: Response,
  ) {
    const { fileName, csv } = await this.hiring.exportComparison(positionId, ids(q), request.user);

    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.send(csv);
  }

  @Get('decisions/:applicationId')
  form(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.hiring.decisionForm(applicationId, request.user);
  }

  @Post('decisions/:applicationId/remove')
  removeChoice(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.hiring.removeChoice(applicationId, request.user);
  }

  @Post('decisions/:applicationId')
  decide(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { decision?: unknown; rationale?: unknown; share_with_hr?: unknown; main_reason?: unknown; snapshot?: unknown; replaces?: unknown },
    @Req() request: any,
  ) {
    return this.hiring.decide(applicationId, body ?? {}, request.user);
  }

  @Get('hr-decisions')
  hrDecisions(@Req() request: any) {
    return this.hiring.decisionsForHr(request.user);
  }
}
