import { Body, Controller, Get, Post, HttpCode, Req, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(200)
  login(@Body() body: { email?: unknown; password?: unknown; role?: unknown }) {
    return this.authService.login(body?.email, body?.password, body?.role);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: { refresh_token?: unknown }) {
    return this.authService.refresh(body?.refresh_token);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@Req() request: any) {
    return this.authService.publicUser(request.user);
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  logout(@Req() request: any) {
    return this.authService.logout(request.user, request.accessToken);
  }

  /** After an invite or a reset link: the user chooses a password. */
  @Post('set-password')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  setPassword(@Body() body: { password?: unknown }, @Req() request: any) {
    return this.authService.setPassword(request.user, body?.password);
  }
}
