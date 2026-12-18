import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';

import { AiService } from './ai.service';
import { AuthGuard } from '../auth/auth.guard';

@Controller('ai')
@UseGuards(AuthGuard)
export class AiController {
  constructor(
    private readonly aiService: AiService,
  ) {}

  @Get('test')
  async testConnection(@Req() request: any) {
    if (request.user.role !== 'hr') {
      throw new ForbiddenException(
        'Only HR users can access this endpoint',
      );
    }

    return this.aiService.testConnection();
  }

  @Post('requirements')
  async generateRequirements(
    @Body() body: {
      title: string;
      description: string;
    },
    @Req() request: any,
  ) {
    if (request.user.role !== 'hr') {
      throw new ForbiddenException(
        'Only HR users can generate requirements',
      );
    }

    return this.aiService.generateRequirements(
      body?.title,
      body?.description,
    );
  }
}