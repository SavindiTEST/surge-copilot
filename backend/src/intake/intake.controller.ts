import { Delete,
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  UploadedFiles,
  ParseUUIDPipe,
  BadRequestException,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { IntakeService } from './intake.service';
import { CandidatesService } from './candidates.service';
import { RankingService } from './ranking.service';
import { ScansService } from './scans.service';

const UPLOAD_LIMITS = { fileSize: 10 * 1024 * 1024, files: 100 };

@Controller()
@UseGuards(AuthGuard)
export class IntakeController {
  constructor(
    private readonly intake: IntakeService,
    private readonly candidates: CandidatesService,
    private readonly ranking: RankingService,
    private readonly scans: ScansService,
  ) {}

  // ---------------- Upload CVs by job role (FR3 / FR4) ----------------
  @Get('intake/positions')
  intakePositions(@Req() request: any) {
    return this.intake.intakePositions(request.user);
  }

  @Post('intake/positions/:positionId/upload')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'files', maxCount: 100 },
        { name: 'proof', maxCount: 1 },
      ],
      { limits: { ...UPLOAD_LIMITS, files: 101 } },
    ),
  )
  upload(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @UploadedFiles() uploaded: { files?: Express.Multer.File[]; proof?: Express.Multer.File[] },
    @Body() body: { source?: string; notice_confirmed?: string; consent_source?: string; emails?: string; pending?: string; batch?: string },
    @Req() request: any,
  ) {
    return this.intake.upload(positionId, uploaded?.files ?? [], body ?? {}, request.user, uploaded?.proof?.[0]);
  }

  @Post('intake/read-email')
  @UseInterceptors(FileInterceptor('file', { limits: UPLOAD_LIMITS }))
  readEmail(@UploadedFile() file: Express.Multer.File, @Req() request: any) {
    return this.intake.readEmail(file, request.user);
  }

  @Post('intake/consent/proof')
  @UseInterceptors(FileInterceptor('proof', { limits: UPLOAD_LIMITS }))
  attachProof(@UploadedFile() file: Express.Multer.File, @Body() body: { application_ids?: string }, @Req() request: any) {
    return this.intake.attachProof(body?.application_ids, file, request.user);
  }

  @Get('intake/applications/:applicationId/consent-proof')
  async proofFile(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any, @Res() response: Response) {
    const file = await this.intake.proofFile(applicationId, request.user);

    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    response.send(file.buffer);
  }

  @Get('intake/positions/:positionId/queue')
  queue(@Param('positionId', ParseUUIDPipe) positionId: string, @Query('batch') batch: string | undefined, @Req() request: any) {
    return this.intake.queueStatus(positionId, request.user, batch || undefined);
  }

  @Post('intake/positions/:positionId/check-emails')
  checkEmails(@Param('positionId', ParseUUIDPipe) positionId: string, @Body() body: { emails?: unknown }, @Req() request: any) {
    return this.intake.checkEmails(positionId, body?.emails, request.user);
  }

  @Get('intake/consent')
  consentList(@Query('batch') batch: string | undefined, @Req() request: any) {
    return this.intake.consentList(request.user, batch || undefined);
  }

  @Post('intake/consent')
  updateConsent(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.intake.updateConsent(body ?? {}, request.user);
  }

  @Post('intake/consent/confirm')
  confirmConsent(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.intake.confirmConsent(body ?? {}, request.user);
  }

  @Delete('intake/applications/:applicationId')
  removeUpload(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.intake.removeUpload(applicationId, request.user);
  }

  @Post('intake/documents/:documentId/retry')
  retry(@Param('documentId', ParseUUIDPipe) documentId: string, @Req() request: any) {
    return this.intake.retry(documentId, request.user);
  }

  @Post('intake/positions/:positionId/rescore')
  rescore(@Param('positionId', ParseUUIDPipe) positionId: string, @Req() request: any) {
    return this.intake.rescore(positionId, request.user);
  }

  // ---------------- Ranking (HR-04 / HR-06) ----------------
  @Get('intake/positions/:positionId/ranking')
  rankingList(@Param('positionId', ParseUUIDPipe) positionId: string, @Req() request: any) {
    return this.ranking.ranking(positionId, request.user);
  }

  @Post('intake/positions/:positionId/shortlist')
  shortlist(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body() body: { application_ids?: unknown; reason?: unknown },
    @Req() request: any,
  ) {
    return this.ranking.shortlist(positionId, body?.application_ids, request.user, body?.reason);
  }

  @Post('intake/positions/:positionId/unshortlist')
  unshortlist(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body() body: { application_id?: unknown },
    @Req() request: any,
  ) {
    return this.ranking.unshortlist(positionId, body?.application_id, request.user);
  }

  // ---------------- Candidates ----------------
  @Get('candidates')
  list(@Query('position_id') positionId: string, @Query('q') q: string, @Req() request: any) {
    return this.candidates.list(request.user, { position_id: positionId || undefined, q });
  }

  @Post('candidates')
  create(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.candidates.create(body ?? {}, request.user);
  }

  @Get('candidates/:applicationId')
  profile(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.candidates.profile(applicationId, request.user);
  }

  @Patch('candidates/:applicationId')
  update(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: Record<string, unknown>,
    @Req() request: any,
  ) {
    return this.candidates.update(applicationId, body ?? {}, request.user);
  }

  @Post('candidates/:applicationId/notes')
  addNote(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { note?: unknown },
    @Req() request: any,
  ) {
    return this.candidates.addNote(applicationId, body?.note, request.user);
  }

  @Get('candidates/:applicationId/blinded')
  blinded(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.candidates.blinded(applicationId, request.user);
  }

  @Post('candidates/:applicationId/corrections')
  correct(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { fields?: Record<string, unknown>; evidence?: unknown },
    @Req() request: any,
  ) {
    return this.candidates.correct(applicationId, body ?? {}, request.user);
  }

  @Get('candidates/:applicationId/excerpt/:requirementId')
  excerpt(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Param('requirementId', ParseUUIDPipe) requirementId: string,
    @Req() request: any,
  ) {
    return this.candidates.excerpt(applicationId, requirementId, request.user);
  }

  @Post('candidates/:applicationId/cv')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_LIMITS.fileSize } }))
  uploadCv(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() request: any,
  ) {
    if (!file) throw new BadRequestException('Choose a CV file');

    return this.intake.uploadForApplication(applicationId, file, request.user);
  }

  // ---------------- AI-use notice (HR-11 / CAN-02) ----------------
  @Get('notice')
  notice(@Req() request: any) {
    return this.candidates.notice(request.user);
  }

  @Get('notice/pending')
  noticePending(@Req() request: any) {
    return this.candidates.noticePending(request.user);
  }

  @Post('notice/confirm')
  confirm(@Body() body: { application_id?: unknown; confirmed?: unknown }, @Req() request: any) {
    return this.candidates.confirmNotice(body?.application_id, body?.confirmed, request.user);
  }

  @Get('notice/log')
  noticeLog(@Req() request: any) {
    return this.candidates.noticeLog(request.user);
  }

  // ---------------- Security scans (HR-05) ----------------
  @Get('scans')
  scanList(@Req() request: any) {
    return this.scans.list(request.user);
  }

  @Get('scans/:documentId')
  scan(@Param('documentId', ParseUUIDPipe) documentId: string, @Req() request: any) {
    return this.scans.detail(documentId, request.user);
  }

  @Post('scans/:documentId/review')
  review(
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body: { action?: unknown; note?: unknown },
    @Req() request: any,
  ) {
    return this.scans.review(documentId, body?.action, body?.note, request.user);
  }

  @Get('scans/:documentId/report')
  async report(
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Req() request: any,
    @Res() response: Response,
  ) {
    const { fileName, buffer } = await this.scans.report(documentId, request.user);

    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.send(buffer);
  }
}
