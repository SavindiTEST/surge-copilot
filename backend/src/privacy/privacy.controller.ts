import { Controller, Get, Post, Body, Param, Req, Res, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { PrivacyService } from './privacy.service';
import { RetentionService } from './retention.service';

@Controller('privacy')
@UseGuards(AuthGuard)
export class PrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly retention: RetentionService,
  ) {}

  @Get('requests')
  list(@Req() request: any) {
    return this.privacy.list(request.user);
  }

  @Post('requests')
  create(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.privacy.create(body ?? {}, request.user);
  }

  @Post('requests/:id/steps')
  step(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.privacy.step(id, body ?? {}, request.user);
  }

  @Post('requests/:id/complete')
  complete(@Param('id', ParseUUIDPipe) id: string, @Body() body: { told?: unknown }, @Req() request: any) {
    return this.privacy.complete(id, body ?? {}, request.user);
  }

  @Get('applications/:applicationId/export')
  async export(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any, @Res() response: Response) {
    const { fileName, json } = await this.privacy.exportData(id, request.user);

    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.send(json);
  }

  @Get('retention')
  retentionOverview(@Req() request: any) {
    return this.retention.overview(request.user);
  }

  @Get('retention/preview')
  retentionPreview(@Req() request: any) {
    return this.retention.preview(request.user);
  }

  @Get('retention/export')
  async retentionExport(@Req() request: any, @Res() response: Response) {
    const { fileName, csv } = await this.retention.exportCsv(request.user);

    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.send(csv);
  }

  @Post('retention/:applicationId/hold')
  hold(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.retention.hold(id, body ?? {}, request.user);
  }

  @Post('retention/:applicationId/release')
  release(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.retention.release(id, request.user);
  }

  @Post('retention/:applicationId/remind')
  remind(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: { told?: unknown }, @Req() request: any) {
    return this.retention.remind(id, body ?? {}, request.user);
  }

  @Get('retention/:applicationId/reminder')
  reminder(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.retention.reminder(id, request.user);
  }

  @Post('retention/:applicationId/extend')
  extend(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.retention.extend(id, body ?? {}, request.user);
  }

  @Post('retention/run')
  runRetention(@Req() request: any) {
    return this.retention.runForHr(request.user);
  }
}
