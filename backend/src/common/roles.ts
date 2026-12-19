import { ForbiddenException } from '@nestjs/common';

// SYS-01 (Sprint 1.1) roles plus SYS-01b (Sprint 1.2) roles.
// 'candidate' stays valid in the database for Sprint 1.1 records, but
// candidates are not system users in HireLens: they cannot sign in.
export const USER_ROLES = [
  'hr',
  'candidate',
  'interviewer',
  'hiring_manager',
  'management',
] as const;

export const STAFF_ROLES = [
  'hr',
  'interviewer',
  'hiring_manager',
  'management',
] as const;

export type UserRole = (typeof USER_ROLES)[number];
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ROLE_LABELS: Record<string, string> = {
  hr: 'HR Recruiter',
  interviewer: 'Interviewer',
  hiring_manager: 'Hiring Manager',
  management: 'Management',
  candidate: 'Candidate',
};

export interface AuthUser {
  id: string;
  full_name: string;
  role: UserRole;
  is_admin?: boolean;
  email?: string | null;
}

/** Practice accounts ("Test Interviewer One" and the like) are left out of choices and name lists. */
export const isTestAccount = (fullName: string | null | undefined): boolean => /^test\b/i.test((fullName ?? '').trim());

export function isValidRole(role: unknown): role is UserRole {
  return (
    typeof role === 'string' &&
    (USER_ROLES as readonly string[]).includes(role)
  );
}

export function isStaffRole(role: unknown): role is StaffRole {
  return (
    typeof role === 'string' &&
    (STAFF_ROLES as readonly string[]).includes(role)
  );
}

export function requireRole(
  user: AuthUser,
  ...roles: UserRole[]
): void {
  if (!user || !roles.includes(user.role)) {
    throw new ForbiddenException(
      'Your role does not have access to this action',
    );
  }
}

export function requireAdmin(user: AuthUser): void {
  if (!user || user.role !== 'hr' || !user.is_admin) {
    throw new ForbiddenException(
      'Only HR admins can manage users and settings',
    );
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();

  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
