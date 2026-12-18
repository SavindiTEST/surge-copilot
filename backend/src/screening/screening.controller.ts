import {
  Controller,
  Get,
  Patch,
  Param,
  Body,
  Req,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { ScreeningService } from './screening.service';

@Controller('screening')
@UseGuards(AuthGuard)
export class ScreeningController {
  constructor(
    private readonly screeningService: ScreeningService,
  ) {}

  @Get(':positionId')
  getBlindScreening(
    @Param('positionId', ParseUUIDPipe)
    positionId: string,
    @Req() request: any,
  ) {
    return this.screeningService.getBlindScreening(
      positionId,
      request.user,
      request.accessToken,
    );
  }

  @Patch('applications/:applicationId/status')
  updateApplicationStatus(
    @Param('applicationId', ParseUUIDPipe)
    applicationId: string,
    @Body() body: { status: string },
    @Req() request: any,
  ) {
    return this.screeningService.updateApplicationStatus(
      applicationId,
      body?.status,
      request.user,
      request.accessToken,
    );
  }
}