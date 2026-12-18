import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { SettingsService, NoticeSettings, PENDING_CONSENT_DAYS } from '../common/settings.service';
import { AuthUser, initials, isStaffRole, isUuid, requireAdmin, requireRole, ROLE_LABELS } from '../common/roles';
import { frontendUrl } from '../auth/auth.service';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Capability matrix shown on the Users & roles screen (SYS-01b). */
export const PERMISSIONS = [
  { capability: 'Create positions & approve skills', hr: true, interviewer: false, hiring_manager: false, management: false },
  { capability: 'Upload CVs & view ranking', hr: true, interviewer: false, hiring_manager: false, management: false },
  { capability: 'Move pipeline stages', hr: true, interviewer: false, hiring_manager: false, management: false },
  { capability: 'Approve & send candidate messages', hr: true, interviewer: false, hiring_manager: false, management: false },
  { capability: 'Question pack, scorecard & summary', hr: false, interviewer: true, hiring_manager: false, management: false },
  { capability: 'Compare shortlist & record decision', hr: false, interviewer: false, hiring_manager: true, management: false },
  { capability: 'Dashboard & aggregated reports', hr: false, interviewer: false, hiring_manager: false, management: true },
  { capability: 'Audit log', hr: true, interviewer: false, hiring_manager: false, management: false },
  { capability: 'Users, roles & settings (admin)', hr: 'admin', interviewer: false, hiring_manager: false, management: false },
];

interface AuthListUser {
  id: string;
  email?: string;
  last_sign_in_at?: string | null;
  invited_at?: string | null;
  email_confirmed_at?: string | null;
  created_at?: string;
  banned_until?: string | null;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private async authUsers(): Promise<Map<string, AuthListUser>> {
    const result = new Map<string, AuthListUser>();

    for (let page = 1; page <= 20; page++) {
      const { data, error } = await this.access.admin().auth.admin.listUsers({ page, perPage: 1000 });

      if (error) this.access.fail('Unable to load user accounts');

      for (const u of (data?.users ?? []) as AuthListUser[]) result.set(u.id, u);

      if ((data?.users ?? []).length < 1000) break;
    }

    return result;
  }

  async users(user: AuthUser) {
    // Every HR user can see the team; only the HR manager (admin) can change it.
    requireRole(user, 'hr');

    const { data: profiles, error } = await this.access
      .admin()
      .from('profiles')
      .select('id, full_name, role, is_admin, created_at')
      .neq('role', 'candidate')
      .order('full_name', { ascending: true });

    if (error) this.access.fail('Unable to load users');

    const accounts = await this.authUsers();
    // Screen 37: which positions each person works on.
    const { data: assignments } = await this.access.admin().from('position_assignments').select('user_id, position_id');
    const { data: positionRows } = await this.access.admin().from('positions').select('id, title, status');
    const titles = new Map((positionRows ?? []).map(p => [p.id as string, p.title as string]));
    const positionsFor = (p: { id: string; role: string }) => {
      if (p.role === 'hr') return 'All';
      if (p.role === 'management') return 'All, totals only';

      const ids = [...new Set((assignments ?? []).filter(a => a.user_id === p.id && titles.has(a.position_id)).map(a => a.position_id as string))];

      if (ids.length === 0) return 'None yet';
      if (ids.length === 1) return titles.get(ids[0])!;

      return `${ids.length} positions`;
    };

    return {
      users: (profiles ?? []).map(p => {
        const account = accounts.get(p.id);
        const suspended = Boolean(account?.banned_until && Date.parse(account.banned_until) > Date.now());

        return {
          id: p.id,
          full_name: p.full_name,
          initials: initials(p.full_name),
          email: account?.email ?? null,
          role: p.role,
          role_label: p.role === 'hr' && p.is_admin ? 'HR Admin' : ROLE_LABELS[p.role] ?? p.role,
          is_admin: Boolean(p.is_admin),
          status: suspended ? 'Suspended' : account?.last_sign_in_at ? 'Active' : 'Invited',
          last_login: account?.last_sign_in_at ?? null,
          invited_at: account?.invited_at ?? account?.created_at ?? null,
          is_you: p.id === user.id,
          positions: positionsFor(p),
        };
      }),
      permissions: PERMISSIONS,
      can_edit: Boolean(user.is_admin),
    };
  }

  private parseInvite(body: Record<string, unknown>) {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const fullName = typeof body.full_name === 'string' ? body.full_name.replace(/\s+/g, ' ').trim() : '';

    if (!EMAIL_PATTERN.test(email) || email.length > 200) throw new BadRequestException('Enter a valid email address');
    if (fullName.length < 2 || fullName.length > 120) throw new BadRequestException('Enter the person\'s full name');
    if (!isStaffRole(body.role)) throw new BadRequestException('Choose HR, Interviewer, Hiring manager or Management');

    return { email, full_name: fullName, role: body.role, is_admin: body.role === 'hr' && body.is_admin === true };
  }

  async invite(user: AuthUser, body: Record<string, unknown>) {
    requireAdmin(user);

    const input = this.parseInvite(body);
    const admin = this.access.admin();
    const accounts = await this.authUsers();

    if ([...accounts.values()].some(a => a.email?.toLowerCase() === input.email)) {
      throw new ConflictException('A user with this email already exists');
    }

    // Creates the account and a one-time link. Nothing is emailed: HR shares the link.
    const generated = await admin.auth.admin.generateLink({
      type: 'invite',
      email: input.email,
      options: { redirectTo: `${frontendUrl()}/auth/callback`, data: { full_name: input.full_name } },
    });

    if (generated.error || !generated.data?.user) {
      throw new BadRequestException('Unable to create the invitation. Check the email address and try again.');
    }

    const userId = generated.data.user.id;
    const link = generated.data.properties?.action_link ?? null;

    const { error } = await admin
      .from('profiles')
      .upsert({ id: userId, full_name: input.full_name, role: input.role, is_admin: input.is_admin });

    if (error) this.access.fail('The account was created but the role could not be saved. Edit the user to set the role.');

    await this.audit.log(user.id, 'user_invited', 'profile', userId, {
      email: input.email,
      role: input.role,
      is_admin: input.is_admin,
      channel: 'link',
    });

    return {
      id: userId,
      link,
      message: `Account created for ${input.email}. Share the sign-in link with them.`,
    };
  }

  /** A fresh one-time link, for a lost invitation or a forgotten password. */
  async signInLink(user: AuthUser, userId: string) {
    requireAdmin(user);

    const account = isUuid(userId) ? (await this.authUsers()).get(userId) : undefined;

    if (!account?.email) throw new NotFoundException('User not found');

    const generated = await this.access.admin().auth.admin.generateLink({
      type: 'recovery',
      email: account.email,
      options: { redirectTo: `${frontendUrl()}/auth/callback` },
    });
    const link = generated.data?.properties?.action_link;

    if (generated.error || !link) throw new BadRequestException('Unable to create a sign-in link. Try again.');

    await this.audit.log(user.id, 'sign_in_link_created', 'profile', userId, { email: account.email });

    return { link, message: `New sign-in link for ${account.email}. Older links stop working.` };
  }

  /** HR confirms they have given a colleague their sign-in link. */
  async informed(user: AuthUser, userId: string) {
    requireAdmin(user);

    const account = isUuid(userId) ? (await this.authUsers()).get(userId) : undefined;

    if (!account?.email) throw new NotFoundException('User not found');

    await this.audit.log(user.id, 'user_informed', 'profile', userId, { email: account.email });

    return { message: 'Recorded: they have been told' };
  }

  async importUsers(user: AuthUser, csv: unknown) {
    requireAdmin(user);

    if (typeof csv !== 'string' || !csv.trim()) throw new BadRequestException('Paste or upload a CSV with name, email, role');

    const lines = csv.replace(/^﻿/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const rows = /email/i.test(lines[0] ?? '') ? lines.slice(1) : lines;

    if (rows.length === 0) throw new BadRequestException('The CSV has no rows');
    if (rows.length > 50) throw new BadRequestException('Import up to 50 users at a time');

    const roleMap: Record<string, string> = {
      hr: 'hr', recruiter: 'hr', 'hr recruiter': 'hr', 'hr admin': 'hr',
      interviewer: 'interviewer', int: 'interviewer',
      'hiring manager': 'hiring_manager', hiring_manager: 'hiring_manager', hm: 'hiring_manager',
      management: 'management', mgmt: 'management',
    };
    const results: { line: number; email: string; ok: boolean; message: string; link?: string | null }[] = [];

    for (const [index, line] of rows.entries()) {
      const cells = line.split(',').map(c => c.replace(/^"|"$/g, '').trim());
      const [name, email, role] = cells;

      try {
        const result = await this.invite(user, {
          full_name: name,
          email,
          role: roleMap[(role ?? '').toLowerCase()] ?? role,
          is_admin: (role ?? '').toLowerCase() === 'hr admin',
        });

        results.push({ line: index + 1, email, ok: true, message: result.message, link: result.link });
      } catch (error) {
        results.push({ line: index + 1, email: email ?? '', ok: false, message: error instanceof Error ? error.message : 'Failed' });
      }
    }

    return { imported: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
  }

  async updateUser(user: AuthUser, userId: string, body: Record<string, unknown>) {
    requireAdmin(user);

    if (!isUuid(userId)) throw new BadRequestException('Invalid user');
    if (userId === user.id) throw new ForbiddenException('You cannot change your own role. Ask another HR admin.');

    const { data: profile } = await this.access
      .admin()
      .from('profiles')
      .select('id, full_name, role, is_admin')
      .eq('id', userId)
      .maybeSingle();

    if (!profile || profile.role === 'candidate') throw new NotFoundException('User not found');

    const role = body.role === undefined ? profile.role : body.role;

    if (!isStaffRole(role)) throw new BadRequestException('Choose HR, Interviewer, Hiring manager or Management');

    const isAdmin = role === 'hr' && (body.is_admin === undefined ? Boolean(profile.is_admin) : body.is_admin === true);
    const fullName = typeof body.full_name === 'string' && body.full_name.trim().length >= 2
      ? body.full_name.replace(/\s+/g, ' ').trim().slice(0, 120)
      : profile.full_name;

    const { error } = await this.access
      .admin()
      .from('profiles')
      .update({ role, is_admin: isAdmin, full_name: fullName })
      .eq('id', userId);

    if (error) this.access.fail('Unable to update the user');

    if (role !== profile.role || isAdmin !== Boolean(profile.is_admin)) {
      await this.audit.log(user.id, 'role_changed', 'profile', userId, {
        name: fullName,
        from: profile.is_admin ? 'HR Admin' : ROLE_LABELS[profile.role],
        to: isAdmin ? 'HR Admin' : ROLE_LABELS[role],
      });
    }

    return { message: `${fullName} is now ${isAdmin ? 'HR Admin' : ROLE_LABELS[role]}` };
  }

  async setSuspended(user: AuthUser, userId: string, suspended: boolean) {
    requireAdmin(user);

    if (!isUuid(userId)) throw new BadRequestException('Invalid user');
    if (userId === user.id) throw new ForbiddenException('You cannot suspend your own account');

    const { error } = await this.access
      .admin()
      .auth.admin.updateUserById(userId, { ban_duration: suspended ? '876000h' : 'none' });

    if (error) this.access.fail('Unable to update the account');

    await this.audit.log(user.id, 'role_changed', 'profile', userId, { status: suspended ? 'Suspended' : 'Active' });

    return { message: suspended ? 'Account suspended. The user can no longer sign in.' : 'Account reactivated' };
  }

  // -------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------
  async getSettings(user: AuthUser) {
    requireRole(user, 'hr');

    return {
      notice: await this.settings.notice(),
      retention_months: await this.settings.retentionMonths(),
      pending_consent_days: await this.settings.pendingConsentDays(),
      stalled_days: (await this.settings.pipeline()).stalled_days,
      thresholds: await this.settings.thresholds(),
      can_edit: Boolean(user.is_admin),
    };
  }

  async saveSettings(user: AuthUser, body: Record<string, unknown>) {
    requireAdmin(user);

    const changed: string[] = [];

    if (body.notice !== undefined) {
      const notice = body.notice as Partial<NoticeSettings>;
      const version = typeof notice?.version === 'string' ? notice.version.trim() : '';
      const points = Array.isArray(notice?.points) ? notice.points : [];

      if (!/^[0-9A-Za-z.\-]{1,20}$/.test(version)) throw new BadRequestException('Notice version must be like 1.1');
      if (points.length < 1 || points.length > 8) throw new BadRequestException('The notice needs 1–8 points');

      const clean = points.map(p => ({
        title: String(p?.title ?? '').trim().slice(0, 80),
        text: String(p?.text ?? '').trim().slice(0, 500),
      }));

      if (clean.some(p => p.title.length < 3 || p.text.length < 10)) {
        throw new BadRequestException('Every notice point needs a title and a sentence');
      }

      const current = await this.settings.notice();

      if (current.version === version && JSON.stringify(current.points) !== JSON.stringify(clean)) {
        throw new BadRequestException('Change the version number when you change the notice wording');
      }

      await this.settings.set('ai_notice', { version, points: clean }, user.id);
      changed.push(`AI-use notice v${version}`);
    }

    if (body.retention_months !== undefined) {
      const months = Number(body.retention_months);

      if (!Number.isInteger(months) || months < 6 || months > 24) throw new BadRequestException('Retention must be 6–24 months');

      await this.settings.set('retention', { months }, user.id);
      changed.push(`retention ${months} months`);
    }

    if (body.pending_consent_days !== undefined) {
      const days = Number(body.pending_consent_days);

      if (!PENDING_CONSENT_DAYS.includes(days)) throw new BadRequestException('Choose 7, 14 or 30 days');

      await this.settings.set('consent', { pending_days: days }, user.id);
      changed.push(`pending consent deleted after ${days} days`);
    }

    if (body.stalled_days !== undefined) {
      const days = Number(body.stalled_days);

      if (!Number.isInteger(days) || days < 1 || days > 60) throw new BadRequestException('Stalled threshold must be 1–60 days');

      await this.settings.set('pipeline', { stalled_days: days }, user.id);
      changed.push(`stalled after ${days} days`);
    }

    if (changed.length === 0) throw new BadRequestException('Nothing to save');

    await this.audit.log(user.id, 'settings_updated', 'settings', null, { changes: changed.join(', ') });

    return { message: `Saved: ${changed.join(', ')}` };
  }
}
