import { Controller, Get, Post, Delete, Body, Param, Query, Req, Res, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { REPORTS, ReportsService } from './reports.service';

@Controller('reports')
@UseGuards(AuthGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('dashboard')
  dashboard(@Query('range') range: string, @Query('department') department: string, @Req() request: any) {
    return this.reports.dashboard(request.user, range, department);
  }

  @Get('catalogue')
  catalogue() {
    return REPORTS;
  }

  @Post('preview')
  preview(@Body() body: Record<string, any>, @Req() request: any) {
    return this.reports.preview(request.user, body ?? {});
  }

  @Post('export')
  async export(@Body() body: Record<string, any>, @Req() request: any, @Res() response: Response) {
    const file = await this.reports.exportReports(request.user, body ?? {});

    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.setHeader('X-Export-Id', file.id);
    response.send(file.buffer);
  }

  /** Screen 36: a GET download, so the browser saves the file. */
  @Get('download')
  async download(@Query() query: Record<string, string>, @Req() request: any, @Res() response: Response) {
    const file = await this.reports.exportReports(request.user, {
      reports: (query.reports ?? '').split(',').filter(Boolean),
      format: query.format,
      from: query.from,
      to: query.to,
      department: query.position ? `position:${query.position}` : query.department,
    });

    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.send(file.buffer);
  }

  @Get('exports')
  history(@Req() request: any) {
    return this.reports.history(request.user);
  }

  @Get('exports/:id/download')
  async redownload(@Param('id', ParseUUIDPipe) id: string, @Req() request: any, @Res() response: Response) {
    const file = await this.reports.redownload(id, request.user);

    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.send(file.buffer);
  }

  @Get('schedules')
  schedules(@Req() request: any) {
    return this.reports.schedules(request.user);
  }

  @Post('schedules')
  schedule(@Body() body: Record<string, any>, @Req() request: any) {
    return this.reports.schedule(request.user, body ?? {});
  }

  @Delete('schedules/:id')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.reports.cancelSchedule(request.user, id);
  }
}
