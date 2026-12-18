import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, initials, isStaffRole, ROLE_LABELS } from '../common/roles';

const INVALID_LOGIN = 'Invalid email or password. Please check your details and try again.';

export function frontendUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters';
  if (password.length > 72) return 'Use 72 characters or fewer';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use at least one letter and one number';

  return null;
}

/**
 * SYS-01: single sign-in for the four staff roles. The role tab chosen on
 * the login screen must match the account's role. Candidates have no
 * HireLens account and cannot sign in.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: AuditService,
  ) {}

  async loadProfile(userId: string, email: string | null): Promise<AuthUser> {
    const { data: profile, error } = await this.supabaseService
      .getAdminClient()
      .from('profiles')
      .select('id, full_name, role, is_admin')
      .eq('id', userId)
      .maybeSingle();

    if (error || !profile) {
      throw new ForbiddenException('No HireLens profile was found for this account. Ask your HR admin.');
    }

    if (!isStaffRole(profile.role)) {
      throw new ForbiddenException('Candidates do not have HireLens accounts. Please contact the recruiter directly.');
    }

    return {
      id: profile.id,
      full_name: profile.full_name,
      role: profile.role,
      is_admin: profile.role === 'hr' && Boolean(profile.is_admin),
      email,
    };
  }

  private session(
    session: { access_token: string; refresh_token: string; expires_in: number; expires_at?: number },
    user: AuthUser,
  ) {
    return {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_in: session.expires_in,
      expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + session.expires_in,
      user: this.publicUser(user),
    };
  }

  publicUser(user: AuthUser) {
    return {
      id: user.id,
      email: user.email ?? null,
      full_name: user.full_name,
      role: user.role,
      role_label: ROLE_LABELS[user.role] ?? user.role,
      is_admin: Boolean(user.is_admin),
      initials: initials(user.full_name),
    };
  }

  async login(email: unknown, password: unknown, role: unknown) {
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      throw new BadRequestException('Enter your work email and password');
    }

    if (!isStaffRole(role)) {
      throw new BadRequestException('Choose your role');
    }

    const { data, error } = await this.supabaseService.getClient().auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });

    if (error || !data.user || !data.session) {
      throw new UnauthorizedException(INVALID_LOGIN);
    }

    const user = await this.loadProfile(data.user.id, data.user.email ?? null);

    if (user.role !== role) {
      throw new ForbiddenException(
        `This account is a ${ROLE_LABELS[user.role]} account. Choose the ${ROLE_LABELS[user.role].replace('HR Recruiter', 'HR')} tab to sign in.`,
      );
    }

    await this.audit.log(user.id, 'user_signed_in', 'user', user.id, { role: user.role });

    return { message: 'Signed in', ...this.session(data.session, user) };
  }

  async refresh(refreshToken: unknown) {
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new UnauthorizedException('Your session has ended. Please sign in again.');
    }

    const { data, error } = await this.supabaseService.getClient().auth.refreshSession({ refresh_token: refreshToken });

    if (error || !data.session || !data.user) {
      throw new UnauthorizedException('Your session has ended. Please sign in again.');
    }

    const user = await this.loadProfile(data.user.id, data.user.email ?? null);

    return this.session(data.session, user);
  }

  async logout(user: AuthUser, token: string) {
    try {
      await this.supabaseService.getAdminClient().auth.admin.signOut(token, 'local');
    } catch {
      // The browser forgets the session either way.
    }

    await this.audit.log(user.id, 'user_signed_out', 'user', user.id, {});

    return { message: 'Signed out' };
  }

  async setPassword(user: AuthUser, password: unknown) {
    const problem = passwordProblem(password);

    if (problem) throw new BadRequestException(problem);

    const { error } = await this.supabaseService
      .getAdminClient()
      .auth.admin.updateUserById(user.id, { password: password as string });

    if (error) throw new BadRequestException('The password could not be saved. Try a different one.');

    await this.audit.log(user.id, 'password_set', 'user', user.id, {});

    return { message: 'Password saved. You can now sign in.' };
  }
}
