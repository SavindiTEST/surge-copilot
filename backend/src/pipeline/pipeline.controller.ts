import { Query, Controller, Get, Post, Put, Patch, Body, Param, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { BadRequestException } from '@nestjs/common';
import { PipelineService, CLOSE_REASON_LABELS } from './pipeline.service';
import { MessagesService } from '../messages/messages.service';
import { CLOSE_REASONS } from '../messages/outcome-texts';

@Controller('pipeline')
@UseGuards(AuthGuard)
export class PipelineController {
  constructor(
    private readonly pipeline: PipelineService,
    private readonly messages: MessagesService,
  ) {}

  @Get('applications/:applicationId/record')
  record(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.pipeline.record(applicationId, request.user);
  }

  /** Screen 26: close with a reason, then draft an outcome message for HR to check. */
  @Post('applications/:applicationId/close')
  async close(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { reason?: unknown; note?: unknown },
    @Req() request: any,
  ) {
    const label = typeof body?.reason === 'string' && CLOSE_REASON_LABELS.includes(body.reason) ? body.reason : null;

    if (!label) throw new BadRequestException('Choose a reason for closing');

    const note = typeof body?.note === 'string' ? body.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const before = await this.pipeline.stageOf(applicationId, request.user);
    const moved = await this.pipeline.moveStage(applicationId, 'closed', note ? `${label}. ${note}` : label, request.user);
    let kind = CLOSE_REASONS.find(r => r.label === label)!.kind;

    if (kind === 'not_shortlisted' && ['interview', 'manager_review', 'offer'].includes(before)) kind = 'not_chosen';

    const draft = await this.messages.autoDraft(applicationId, kind, request.user.id);

    return { ...moved, message_id: draft.id, message: 'Closed. An outcome message is drafted for you to check.' };
  }

  /** Screen 27 "Move to Offer": prepares the offer message to approve. The move happens when it is sent. */
  @Post('applications/:applicationId/prepare-offer')
  async prepareOffer(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    await this.pipeline.stageOf(applicationId, request.user);
    const draft = await this.messages.autoDraft(applicationId, 'offer', request.user.id);

    return { message_id: draft.id };
  }

  @Get('my-availability')
  myAvailability(@Req() request: any) {
    return this.pipeline.myAvailability(request.user);
  }

  @Put('my-availability')
  saveAvailability(@Body() body: { days?: unknown }, @Req() request: any) {
    return this.pipeline.saveAvailability(body ?? {}, request.user);
  }

  @Get('positions/:positionId')
  board(@Param('positionId', ParseUUIDPipe) positionId: string, @Req() request: any) {
    return this.pipeline.board(positionId, request.user);
  }

  @Post('applications/:applicationId/move')
  move(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { to_stage?: unknown; reason?: unknown },
    @Req() request: any,
  ) {
    return this.pipeline.moveStage(applicationId, body?.to_stage, body?.reason, request.user);
  }

  @Patch('applications/:applicationId/interview')
  interview(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { interview_at?: unknown },
    @Req() request: any,
  ) {
    return this.pipeline.setInterviewTime(applicationId, body?.interview_at, request.user);
  }

  @Get('applications/:applicationId/availability')
  availability(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Query('week') week: string, @Req() request: any) {
    return this.pipeline.availability(applicationId, week, request.user);
  }

  @Post('applications/:applicationId/book')
  book(
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: { interviewer_id?: unknown; interview_at?: unknown },
    @Req() request: any,
  ) {
    return this.pipeline.book(applicationId, body ?? {}, request.user);
  }

  @Post('applications/:applicationId/informed')
  informed(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.pipeline.informed(applicationId, request.user);
  }

  @Get('applications/:applicationId/history')
  history(@Param('applicationId', ParseUUIDPipe) applicationId: string, @Req() request: any) {
    return this.pipeline.history(applicationId, request.user);
  }
}
