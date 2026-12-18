import { Controller, Get, Post, Put, Body, Param, Query, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { ValidationService } from './validation.service';

@Controller('validation')
@UseGuards(AuthGuard)
export class ValidationController {
  constructor(private readonly validation: ValidationService) {}

  @Get()
  latest(@Query('id') id: string, @Query('position_id') positionId: string, @Req() request: any) {
    return this.validation.latest(request.user, id || undefined, positionId || undefined);
  }

  @Post(':id/retest')
  retest(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.validation.retest(request.user, id);
  }

  @Post(':id/actions')
  action(@Param('id', ParseUUIDPipe) id: string, @Body() body: { code?: unknown; action?: unknown }, @Req() request: any) {
    return this.validation.setAction(request.user, id, body?.code, body?.action);
  }

  @Get('thresholds')
  thresholds(@Req() request: any) {
    return this.validation.thresholds(request.user);
  }

  @Put('thresholds')
  saveThresholds(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.validation.saveThresholds(request.user, body ?? {});
  }

  @Get('positions/:positionId/sample')
  sample(@Param('positionId', ParseUUIDPipe) positionId: string, @Query('size') size: string, @Req() request: any) {
    return this.validation.sample(request.user, positionId, Number(size));
  }

  @Post()
  run(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.validation.run(request.user, body ?? {});
  }
}
