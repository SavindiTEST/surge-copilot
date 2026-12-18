import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { MessagesService } from './messages.service';

@Controller('messages')
@UseGuards(AuthGuard)
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get('templates')
  templates(@Req() request: any) {
    return this.messages.templates(request.user);
  }

  @Post('templates')
  createTemplate(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.messages.createTemplate(body ?? {}, request.user);
  }

  @Put('templates/:id')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.messages.updateTemplate(id, body ?? {}, request.user);
  }

  @Get('outcome-templates')
  outcomeTemplates(@Req() request: any) {
    return this.messages.outcomeTemplates(request.user);
  }

  @Put('outcome-templates/:kind')
  saveOutcomeTemplate(@Param('kind') kind: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.messages.saveOutcomeTemplate(kind, body ?? {}, request.user);
  }

  @Delete('outcome-templates/:kind')
  resetOutcomeTemplate(@Param('kind') kind: string, @Req() request: any) {
    return this.messages.resetOutcomeTemplate(kind, request.user);
  }

  @Get('recipients')
  recipients(@Req() request: any) {
    return this.messages.recipients(request.user);
  }

  @Get('drafts')
  drafts(@Req() request: any) {
    return this.messages.drafts(request.user);
  }

  @Post('drafts')
  createDraft(@Body() body: { template_id?: unknown; application_id?: unknown }, @Req() request: any) {
    return this.messages.createDraft(body ?? {}, request.user);
  }

  @Get('drafts/:id')
  getDraft(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.messages.getDraft(id, request.user);
  }

  @Patch('drafts/:id')
  updateDraft(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.messages.updateDraft(id, body ?? {}, request.user);
  }

  @Post('drafts/:id/rewrite')
  rewrite(@Param('id', ParseUUIDPipe) id: string, @Body() body: { mode?: unknown }, @Req() request: any) {
    return this.messages.rewrite(id, body?.mode, request.user);
  }

  @Post('drafts/:id/send')
  send(@Param('id', ParseUUIDPipe) id: string, @Body() body: { checklist?: unknown; move_stage?: unknown; told?: unknown }, @Req() request: any) {
    return this.messages.approveAndSend(id, body ?? {}, request.user);
  }

  @Post('drafts/:id/undo')
  undo(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.messages.undo(id, request.user);
  }
  @Post('drafts/:id/tone')
  tone(@Param('id', ParseUUIDPipe) id: string, @Body() body: { tone?: unknown }, @Req() request: any) {
    return this.messages.setTone(id, body?.tone, request.user);
  }

}
