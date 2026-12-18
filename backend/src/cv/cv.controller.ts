import {
  Controller,
  Post,
  Body,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  BadRequestException,
  ForbiddenException,
  Req,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';

import { FileInterceptor } from '@nestjs/platform-express';
import { CvParserService } from './cv-parser.service';
import { CvStorageService } from './cv-storage.service';
import { CvProcessingService } from './cv-processing.service';
import { AuthGuard } from '../auth/auth.guard';

@Controller('cv')
@UseGuards(AuthGuard)
export class CvController {
  constructor(
    private readonly cvParserService: CvParserService,
    private readonly cvStorageService: CvStorageService,
    private readonly cvProcessingService: CvProcessingService,
  ) {}

  @Post('parse')
  parseCv(
    @Body() body: { text: string },
    @Req() request: any,
  ) {
    if (request.user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can use this endpoint',
      );
    }

    return this.cvParserService.parseCv(body?.text);
  }

  @Post('upload/:applicationId')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 10 * 1024 * 1024,
      },
    }),
  )
  async uploadCv(
    @Param('applicationId', ParseUUIDPipe)
    applicationId: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() request: any,
  ) {
    if (request.user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can upload CVs',
      );
    }

    if (!file) {
      throw new BadRequestException(
        'Please upload a CV file',
      );
    }

    const document =
      await this.cvStorageService.saveCv(
        applicationId,
        file,
        request.user,
        request.accessToken,
      );

    const result =
      await this.cvProcessingService.processCv(
        document.id,
        file,
        request.user,
        request.accessToken,
      );

    return {
      message: 'CV uploaded and processed successfully',
      applicationId,
      fileName: file.originalname,
      fileSize: file.size,
      ...result,
    };
  }
}