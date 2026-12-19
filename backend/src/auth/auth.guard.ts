import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthService } from './auth.service';

/** The user id a token claims to be for. Not trusted until Supabase has checked the token. */
function claimedUserId(token: string): string | null {
  try {
    const { sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

    return typeof sub === 'string' && /^[0-9a-f-]{36}$/i.test(sub) ? sub : null;
  } catch {
    return null;
  }
}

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

    // The profile is read while the token is being checked, to save a trip to the database.
    // It is only used if the check passes and the ids match.
    const claimed = claimedUserId(token);
    const early = claimed ? this.authService.loadProfile(claimed, null) : null;
    early?.catch(() => undefined);

    const { data, error } = await this.supabaseService.getAdminClient().auth.getUser(token);

    if (error || !data.user) {
      throw new UnauthorizedException('Your session has expired. Please sign in again.');
    }

    const email = data.user.email ?? null;

    request.user =
      early && claimed === data.user.id
        ? { ...(await early), email }
        : await this.authService.loadProfile(data.user.id, email);
    request.accessToken = token;

    return true;
  }
}
