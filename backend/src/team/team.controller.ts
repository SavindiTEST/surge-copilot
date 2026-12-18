import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Req,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { TeamService } from './team.service';

@Controller('team')
@UseGuards(AuthGuard)
export class TeamController {
  constructor(private readonly teamService: TeamService) {}

  @Get('staff')
  listStaff(@Req() request: any) {
    return this.teamService.listStaff(request.user);
  }

  @Get('my-positions')
  myPositions(@Req() request: any) {
    return this.teamService.myPositions(request.user);
  }

  @Get('positions/:positionId/assignments')
  listAssignments(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Req() request: any,
  ) {
    return this.teamService.listAssignments(positionId, request.user);
  }

  @Post('positions/:positionId/assignments')
  assign(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Body() body: { user_id: string; assignment_role: string },
    @Req() request: any,
  ) {
    return this.teamService.assign(
      positionId,
      body?.user_id,
      body?.assignment_role,
      request.user,
    );
  }

  @Delete('positions/:positionId/assignments/:assignmentId')
  unassign(
    @Param('positionId', ParseUUIDPipe) positionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Req() request: any,
  ) {
    return this.teamService.unassign(positionId, assignmentId, request.user);
  }
}
