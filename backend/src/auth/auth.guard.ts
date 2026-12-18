import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthService } from './auth.service';

/**
 * Verifies the Supabase access token and loads the staff profile. Every
 * HireLens API except sign-in requires it; candidates are rejected.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authorization = request.headers.authorization;

    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException('Please sign in');
    }

    const token = authorization.slice(7).trim();

    if (!token) throw new UnauthorizedException('Please sign in');

    const { data, error } = await this.supabaseService.getAdminClient().auth.getUser(token);

    if (error || !data.user) {
      throw new UnauthorizedException('Your session has expired. Please sign in again.');
    }

    request.user = await this.authService.loadProfile(data.user.id, data.user.email ?? null);
    request.accessToken = token;

    return true;
  }
}
