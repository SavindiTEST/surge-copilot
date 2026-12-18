import { Controller, Get, Post, Patch, Put, Body, Param, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { AdminService } from './admin.service';

@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('users')
  users(@Req() request: any) {
    return this.admin.users(request.user);
  }

  @Post('users/invite')
  invite(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.admin.invite(request.user, body ?? {});
  }

  @Post('users/import')
  import(@Body() body: { csv?: unknown }, @Req() request: any) {
    return this.admin.importUsers(request.user, body?.csv);
  }

  @Patch('users/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() request: any) {
    return this.admin.updateUser(request.user, id, body ?? {});
  }

  @Post('users/:id/link')
  link(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.admin.signInLink(request.user, id);
  }

  @Post('users/:id/informed')
  informed(@Param('id', ParseUUIDPipe) id: string, @Req() request: any) {
    return this.admin.informed(request.user, id);
  }

  @Post('users/:id/suspend')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: { suspended?: unknown }, @Req() request: any) {
    return this.admin.setSuspended(request.user, id, body?.suspended !== false);
  }

  @Get('settings')
  settings(@Req() request: any) {
    return this.admin.getSettings(request.user);
  }

  @Put('settings')
  saveSettings(@Body() body: Record<string, unknown>, @Req() request: any) {
    return this.admin.saveSettings(request.user, body ?? {});
  }
}
