
import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from './supabase/supabase.service';
import { cvReaderCheck } from './intake/cv-reader-check';

@Controller()
export class AppController {
  constructor(
    private readonly supabaseService: SupabaseService,
  ) {}

  @Get()
  getProjectInfo() {
    return {
      project: 'AI-Assisted Hiring Copilot',
      sprint: 'Sprint 1.2',
      status: 'Backend running',
    };
  }

  @Get('cv-reader-health')
  async checkCvReader() {
    const result = await cvReaderCheck();

    if (!result.ok) throw new ServiceUnavailableException(`The CV reader failed: ${result.reason}`);

    return result;
  }

  @Get('health')
  healthCheck() {
    return {
      status: 'healthy',
      framework: 'NestJS',
      version: '1.0.0',
    };
  }

  @Get('supabase-health')
  async checkSupabaseConnection() {
    const supabase = this.supabaseService.getClient();

    const { error } = await supabase.auth.getSession();

    if (error) {
      throw new ServiceUnavailableException(
        'Supabase connection check failed',
      );
    }

    const response = await fetch(
      `${process.env.SUPABASE_URL}/auth/v1/health`,
      {
        headers: {
          apikey: process.env.SUPABASE_KEY!,
        },
      },
    ).catch(() => null);

    if (!response || !response.ok) {
      throw new ServiceUnavailableException(
        'Supabase connection failed',
      );
    }

    return {
      status: 'connected',
      database: 'Supabase',
    };
  }
}