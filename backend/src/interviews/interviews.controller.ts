import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { InterviewsService } from './interviews.service';

@Controller('interviews')
@UseGuards(AuthGuard)
export class InterviewsController {
  constructor(private readonly interviews: InterviewsService) {}

  @Get('mine')
  mine(@Req() request: any) {
    return this.interviews.mine(request.user);
  }

  // INT-01 question pack
  @Get(':applicationId/pack')
  pack(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.pack(id, request.user);
  }

  @Post(':applicationId/pack/generate')
  generate(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.interviews.generatePack(id, request.user, body?.count, body?.mode);
  }

  @Post(':applicationId/pack/questions')
  addQuestion(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.interviews.addQuestion(id, body ?? {}, request.user);
  }

  @Post(':applicationId/pack/share')
  share(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.sharePack(id, request.user);
  }

  @Patch('questions/:questionId')
  updateQuestion(@Param('questionId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.interviews.updateQuestion(id, body ?? {}, request.user);
  }

  @Delete('questions/:questionId')
  deleteQuestion(@Param('questionId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.deleteQuestion(id, request.user);
  }

  @Post('questions/:questionId/swap')
  swap(@Param('questionId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.swapQuestion(id, request.user);
  }

  @Get('positions/:positionId/core-questions')
  core(@Param('positionId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.getCoreQuestions(id, request.user);
  }

  @Put('positions/:positionId/core-questions')
  saveCore(@Param('positionId', ParseUUIDPipe) id: string, @Body() body: { questions?: unknown }, @Req() request: any) {
    return this.interviews.saveCoreQuestions(id, body ?? {}, request.user);
  }

  // INT-02 scorecard
  @Get(':applicationId/scorecard')
  scorecard(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.scorecard(id, request.user);
  }

  @Post(':applicationId/scorecard/start')
  start(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.startTimer(id, request.user);
  }

  @Put(':applicationId/scorecard/draft')
  saveDraft(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: { scores?: unknown }, @Req() request: any) {
    return this.interviews.saveDraft(id, body ?? {}, request.user);
  }

  @Post(':applicationId/scorecard/reopen')
  reopen(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.reopen(id, request.user);
  }

  @Post(':applicationId/scorecard/submit')
  submit(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: { scores?: unknown }, @Req() request: any) {
    return this.interviews.submit(id, body ?? {}, request.user);
  }

  // INT-03 summary
  @Get(':applicationId/summary')
  summary(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.summary(id, request.user);
  }

  @Post(':applicationId/summary/generate')
  generateSummary(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.generateSummary(id, request.user);
  }

  @Put(':applicationId/summary')
  editSummary(@Param('applicationId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.interviews.editSummary(id, body ?? {}, request.user);
  }

  @Post(':applicationId/summary/approve')
  approveSummary(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.approveSummary(id, request.user);
  }

  @Delete(':applicationId/summary')
  discardSummary(@Param('applicationId', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.interviews.discardSummary(id, request.user);
  }
}
