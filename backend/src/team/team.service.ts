import {
  Injectable,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { AccessService, AssignmentRole } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, isUuid, requireRole, isTestAccount } from '../common/roles';

const ASSIGNMENT_ROLES: AssignmentRole[] = ['interviewer', 'hiring_manager'];

// SYS-01b: HR assigns interviewers and hiring managers to positions.
@Injectable()
export class TeamService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async listStaff(user: AuthUser) {
    requireRole(user, 'hr');

    const { data, error } = await this.access
      .admin()
      .from('profiles')
      .select('id, full_name, role')
      .in('role', ASSIGNMENT_ROLES)
      .order('full_name', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Unable to load staff');
    }

    return (data ?? []).filter(p => !isTestAccount(p.full_name));
  }

  async myPositions(user: AuthUser) {
    requireRole(user, 'hr', 'interviewer', 'hiring_manager');

    const ids =
      user.role === 'hr'
        ? await this.access.ownedPositionIds(user.id)
        : await this.access.assignedPositionIds(
            user.id,
            user.role as AssignmentRole,
          );

    if (ids.length === 0) {
      return [];
    }

    const { data, error } = await this.access
      .admin()
      .from('positions')
      .select('id, title, description, status, created_at')
      .in('id', ids)
      .order('created_at', { ascending: false });

    if (error) {
      throw new InternalServerErrorException('Unable to load positions');
    }

    return data ?? [];
  }

  async listAssignments(positionId: string, user: AuthUser) {
    requireRole(user, 'hr');
    await this.access.assertPositionAccess(positionId, user, { hrOwner: true });

    const { data, error } = await this.access
      .admin()
      .from('position_assignments')
      .select('id, user_id, assignment_role, assigned_at')
      .eq('position_id', positionId)
      .order('assigned_at', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Unable to load assignments');
    }

    const names = await this.access.getProfileNames(
      (data ?? []).map(row => row.user_id),
    );

    return (data ?? []).map(row => ({
      ...row,
      full_name: names.get(row.user_id)?.full_name ?? 'Unknown user',
    }));
  }

  async assign(
    positionId: string,
    userId: string,
    assignmentRole: string,
    user: AuthUser,
  ) {
    requireRole(user, 'hr');
    await this.access.assertPositionAccess(positionId, user, { hrOwner: true });

    if (!isUuid(userId)) {
      throw new BadRequestException('A valid user must be selected');
    }

    if (!ASSIGNMENT_ROLES.includes(assignmentRole as AssignmentRole)) {
      throw new BadRequestException(
        'Assignment role must be interviewer or hiring_manager',
      );
    }

    const names = await this.access.getProfileNames([userId]);
    const staff = names.get(userId);

    if (!staff) {
      throw new NotFoundException('User not found');
    }

    if (staff.role !== assignmentRole) {
      throw new BadRequestException(
        `This user has the ${staff.role} role and cannot be assigned as ${assignmentRole.replace('_', ' ')}`,
      );
    }

    const { data, error } = await this.access
      .admin()
      .from('position_assignments')
      .insert({
        position_id: positionId,
        user_id: userId,
        assignment_role: assignmentRole,
        assigned_by: user.id,
      })
      .select('id, user_id, assignment_role, assigned_at')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException('This user is already assigned');
    }

    if (error || !data) {
      throw new InternalServerErrorException('Unable to assign user');
    }

    await this.audit.log(user.id, 'assignment_added', 'position', positionId, {
      assignment_id: data.id,
      assigned_user_id: userId,
      assignment_role: assignmentRole,
    });

    return { ...data, full_name: staff.full_name };
  }

  async unassign(
    positionId: string,
    assignmentId: string,
    user: AuthUser,
  ) {
    requireRole(user, 'hr');
    await this.access.assertPositionAccess(positionId, user, { hrOwner: true });

    const { data, error } = await this.access
      .admin()
      .from('position_assignments')
      .delete()
      .eq('id', assignmentId)
      .eq('position_id', positionId)
      .select('id, user_id, assignment_role')
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Unable to remove assignment');
    }

    if (!data) {
      throw new NotFoundException('Assignment not found');
    }

    await this.audit.log(user.id, 'assignment_removed', 'position', positionId, {
      assignment_id: data.id,
      assigned_user_id: data.user_id,
      assignment_role: data.assignment_role,
    });

    return { message: 'Assignment removed' };
  }
}
