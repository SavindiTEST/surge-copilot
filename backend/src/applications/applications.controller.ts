import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApplicationsService } from './applications.service';
import { AuthGuard } from '../auth/auth.guard';

@Controller('applications')
@UseGuards(AuthGuard)
export class ApplicationsController {
  constructor(
    private readonly applicationsService: ApplicationsService,
  ) {}

  @Post(':positionId')
  apply(
    @Param('positionId', ParseUUIDPipe)
    positionId: string,
    @Body() body: {
      ai_consent: boolean;
      notice_version: string;
    },
    @Req() request: any,
  ) {
    return this.applicationsService.apply(
      positionId,
      body?.ai_consent,
      body?.notice_version,
      request.user,
      request.accessToken,
    );
  }

  @Get('mine')
  getMyApplications(@Req() request: any) {
    return this.applicationsService.getMyApplications(
      request.user,
      request.accessToken,
    );
  }
}