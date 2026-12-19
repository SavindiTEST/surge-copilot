import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import {
  AccessService,
  PositionRow,
  POSITION_COLUMNS,
  padNumber,
} from "../common/access.service";
import { AuditService } from "../common/audit.service";
import { AuthUser, initials, isUuid, requireRole, isTestAccount } from "../common/roles";
import { HireLensAiService } from "../ai/hirelens-ai.service";
import { IntakeService } from "../intake/intake.service";
import { SettingsService } from "../common/settings.service";
import { rulesRequirements } from "./requirements-rules";

const IMPORTANCE_POINTS = { high: 3, medium: 2, low: 1 } as const;

/** Splits 80 points over the must haves and 20 over the nice to haves. */
export function withDefaultPoints(items: SkillItem[]): SkillItem[] {
  for (const [type, total] of [
    ["must_have", 80],
    ["nice_to_have", 20],
  ] as const) {
    const group = items.filter((i) => i.requirement_type === type);
    if (!group.length || group.every((i) => i.points != null)) continue;
    const weights = group.map((i) => IMPORTANCE_POINTS[i.importance] ?? 2);
    const sum = weights.reduce((a, b) => a + b, 0);
    let left = total;
    group.forEach((item, index) => {
      const share =
        index === group.length - 1
          ? left
          : Math.round((weights[index] / sum) * total);
      item.points = share;
      left -= share;
    });
  }
  return items;
}

/** The few words of the job description a skill was taken from. */
export function sourcePhrase(description: string, skill: string): string | null {
  const text = description.replace(/\s+/g, " ");
  const words = skill
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length > 1 && !["or", "and", "the", "of"].includes(w));
  const clauses = text.split(/(?<=[.;!?])\s+|,\s+(?=(?:or|and)\s)/);
  for (const clause of clauses) {
    const lower = clause.toLowerCase();
    const hit = words.find((w) => lower.includes(w));
    if (!hit) continue;
    const parts = clause.replace(/[.;!?]+$/, "").split(" ");
    const at = parts.findIndex((p) => p.toLowerCase().includes(hit));
    const start = Math.max(0, at - 4);
    return parts.slice(start, Math.min(parts.length, at + 1)).join(" ").replace(/^[,\s]+|[,\s]+$/g, "");
  }
  return null;
}

export interface SkillItem {
  key: string;
  id: string | null;
  skill_name: string;
  requirement_type: "must_have" | "nice_to_have";
  importance: "high" | "medium" | "low";
  /** Points out of 100: must haves share 80, nice to haves 20. */
  points?: number | null;
  /** The phrase in the job description the skill came from. */
  source?: string | null;
}

interface VersionRow {
  id: string;
  position_id: string;
  version: number;
  status: "draft" | "approved" | "superseded";
  items: SkillItem[];
  change_summary: string | null;
  generation_method: "ai" | "rules" | "hr";
  created_by: string | null;
  created_at: string;
  updated_at: string;
  approved_by: string | null;
  approved_at: string | null;
}

const TYPES = ["must_have", "nice_to_have"];
const IMPORTANCE = ["high", "medium", "low"];
const MERGE_WINDOW_MS = 10 * 60 * 1000;

function cleanText(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

/** "Engineering" → "ENG", "Data & Analytics" → "DAT". */
export function departmentCode(department: string): string {
  const letters = department.toUpperCase().replace(/[^A-Z]/g, "");

  return (letters.slice(0, 3) || "GEN").padEnd(3, "X");
}

/** HR-01 / HR-02: positions, job descriptions and the versioned skills list. */
@Injectable()
export class PositionsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly ai: HireLensAiService,
    private readonly intake: IntakeService,
    private readonly settings: SettingsService,
  ) {}

  // -------------------------------------------------------------------
  // Positions
  // -------------------------------------------------------------------
  async list(user: AuthUser, includeClosed = false) {
    requireRole(user, "hr", "interviewer", "hiring_manager", "management");

    const ids = await this.access.visiblePositionIds(user);
    const positions = (await this.access.getPositions(ids)).filter(
      (p) => includeClosed || !p.closed_at,
    );
    const [applications, versions, assignments] = await Promise.all([
      this.access.applicationsForPositions(positions.map((p) => p.id)),
      this.latestVersions(positions.map((p) => p.id)),
      this.access.selectIn<{
        position_id: string;
        user_id: string;
        assignment_role: string;
      }>(
        positions.map((p) => p.id),
        (part) =>
          this.access
            .admin()
            .from("position_assignments")
            .select("position_id, user_id, assignment_role")
            .in("position_id", part) as never,
        "Unable to load assignments",
      ),
    ]);
    const names = await this.access.getProfileNames(
      assignments.map((a) => a.user_id),
    );
    // HR-15: one retention figure, the same one the AI-use notice states.
    const months = await this.settings.retentionMonths();
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const nextStep = (
      position: { closed_at: string | null },
      key: string,
      apps: { stage: string; interview_at?: string | null }[],
    ) => {
      const n = (stages: string[]) =>
        apps.filter((a) => stages.includes(a.stage)).length;
      if (position.closed_at) {
        const d = new Date(position.closed_at).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
        });
        return n(["hired"]) ? `Filled on ${d}` : `Closed on ${d}`;
      }
      if (key === "approve_skills" || key === "requirements_draft")
        return "Approve the skills list";
      if (key === "under_review")
        return `Decide on ${plural(n(["manager_review", "offer"]), "finalist")}`;
      if (key === "interviewing") {
        const now = Date.now();
        const done = apps.filter(
          (a) =>
            a.stage === "interview" &&
            a.interview_at &&
            new Date(a.interview_at).getTime() < now,
        ).length;
        return done
          ? `Score ${plural(done, "interview")}`
          : `Finish ${plural(n(["interview"]), "interview")}`;
      }
      if (key === "hired") return "Close the position";
      if (!apps.length) return "Upload CVs";
      if (n(["shortlisted"])) return `Book ${plural(n(["shortlisted"]), "interview")}`;
      return "Shortlist candidates";
    };

    return positions
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((position) => {
        const apps = applications.filter(
          (a) => a.position_id === position.id && !a.consent_withdrawn_at,
        );
        const count = (stages: string[]) =>
          apps.filter((a) => stages.includes(a.stage)).length;
        const latest = versions.get(position.id);
        const hasDraft = Boolean(latest && latest.status === "draft");
        const hm = assignments.find(
          (a) =>
            a.position_id === position.id &&
            a.assignment_role === "hiring_manager" &&
            !isTestAccount(names.get(a.user_id)?.full_name),
        );

        let stage: {
          key: string;
          label: string;
          progress: number;
          detail: string;
        };

        if (position.closed_at) {
          stage = {
            key: "closed",
            label: "Closed",
            progress: 100,
            detail: `${count(["hired"])} hired`,
          };
        } else if (position.status !== "approved" && !hasDraft) {
          stage = {
            key: "requirements_draft",
            label: "Requirements draft",
            progress: 3,
            detail: "—",
          };
        } else if (position.status !== "approved" || hasDraft) {
          stage = {
            key: "approve_skills",
            label: "Approve skills",
            progress: 0,
            detail: "—",
          };
        } else if (count(["manager_review", "offer"]) > 0) {
          const n = count(["manager_review", "offer"]);
          stage = {
            key: "under_review",
            label: "Under review",
            progress: 80,
            detail: `${n} finalist${n === 1 ? "" : "s"}`,
          };
        } else if (count(["interview"]) > 0) {
          const n = count(["interview"]);
          stage = {
            key: "interviewing",
            label: "Interviewing",
            progress: 62,
            detail: `${n} interview${n === 1 ? "" : "s"}`,
          };
        } else if (count(["hired"]) > 0) {
          stage = {
            key: "hired",
            label: "Hired",
            progress: 95,
            detail: `${count(["hired"])} hired`,
          };
        } else {
          const n = count(["shortlisted"]);
          stage = {
            key: "screening",
            label: "Screening",
            progress: 35,
            detail: n ? `${n} shortlisted` : "Ranking CVs",
          };
        }

        return {
          id: position.id,
          title: position.title,
          reference: position.reference,
          department: position.department,
          location: position.location,
          status: position.status,
          requirements_version: position.requirements_version,
          draft_version: hasDraft ? latest!.version : null,
          closed_at: position.closed_at,
          created_at: position.created_at,
          cv_count: apps.length,
          stage,
          hiring_manager: hm
            ? {
                id: hm.user_id,
                name: names.get(hm.user_id)?.full_name ?? "Unknown",
              }
            : null,
          is_owner: position.created_by === user.id,
          retention_months: months,
          retention: position.closed_at
            ? `Ends ${new Date(new Date(position.closed_at).getTime() + months * 30.44 * 864e5).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`
            : `${months} months`,
          next_step: nextStep(position, stage.key, apps),
        };
      });
  }

  async get(positionId: string, user: AuthUser) {
    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
      interviewer: true,
      hiringManager: true,
      management: true,
    });
    const { data: all } = await this.access
      .admin()
      .from("position_assignments")
      .select("id, user_id, assignment_role")
      .eq("position_id", positionId);
    const names = await this.access.getProfileNames(
      (all ?? []).map((a) => a.user_id),
    );
    const assignments = (all ?? []).filter(
      (a) => !isTestAccount(names.get(a.user_id)?.full_name),
    );
    const hm = assignments.find(
      (a) => a.assignment_role === "hiring_manager",
    );

    return {
      ...position,
      hiring_manager: hm
        ? {
            id: hm.user_id,
            name: names.get(hm.user_id)?.full_name ?? "Unknown",
            initials: initials(names.get(hm.user_id)?.full_name),
          }
        : null,
      interviewers: assignments
        .filter((a) => a.assignment_role === "interviewer")
        .map((a) => ({
          id: a.user_id,
          assignment_id: a.id,
          name: names.get(a.user_id)?.full_name ?? "Unknown",
        })),
    };
  }

  async nextReference(department: string): Promise<string> {
    const { data, error } = await this.access
      .admin()
      .from("positions")
      .select("reference")
      .not("reference", "is", null);

    if (error) this.access.fail("Unable to suggest a reference");

    const max = (data ?? []).reduce((acc, row) => {
      const n = Number(String(row.reference).match(/(\d+)$/)?.[1] ?? 0);

      return Number.isFinite(n) && n > acc ? n : acc;
    }, 0);

    return `SG-${departmentCode(department || "GEN")}-${padNumber(max + 1)}`;
  }

  private async setHiringManager(
    positionId: string,
    managerId: string | null,
    user: AuthUser,
  ) {
    const admin = this.access.admin();

    await admin
      .from("position_assignments")
      .delete()
      .eq("position_id", positionId)
      .eq("assignment_role", "hiring_manager");

    if (!managerId) return;

    const names = await this.access.getProfileNames([managerId]);

    if (names.get(managerId)?.role !== "hiring_manager") {
      throw new BadRequestException(
        "Choose a user with the Hiring manager role",
      );
    }

    const { error } = await admin.from("position_assignments").insert({
      position_id: positionId,
      user_id: managerId,
      assignment_role: "hiring_manager",
      assigned_by: user.id,
    });

    if (error) this.access.fail("Unable to assign the hiring manager");
  }

  private validateDetails(body: Record<string, unknown>, partial: boolean) {
    const out: Record<string, unknown> = {};

    if (!partial || body.title !== undefined) {
      const title = cleanText(body.title, 120);

      if (title.length < 3)
        throw new BadRequestException("Enter a position title");

      out.title = title;
    }

    if (!partial || body.description !== undefined) {
      const description =
        typeof body.description === "string"
          ? body.description.trim().slice(0, 20000)
          : "";

      if (description.length < 30) {
        throw new BadRequestException(
          "Paste the job description (at least 30 characters)",
        );
      }

      out.description = description;
    }

    if (body.retention_months !== undefined) {
      const months = Number(body.retention_months);
      if (!Number.isInteger(months) || months < 1 || months > 24)
        throw new BadRequestException("Keep CVs for 1 to 24 months");
      out.retention_months = months;
    }

    if (body.notice_version !== undefined)
      out.notice_version = cleanText(body.notice_version, 40) || null;

    for (const field of ["department", "location"] as const) {
      if (!partial || body[field] !== undefined)
        out[field] = cleanText(body[field], 80) || null;
    }

    return out;
  }

  async create(body: Record<string, unknown>, user: AuthUser) {
    requireRole(user, "hr");

    const details = this.validateDetails(body, false);
    const managerId = body.hiring_manager_id
      ? String(body.hiring_manager_id)
      : null;

    if (managerId && !isUuid(managerId))
      throw new BadRequestException("Choose a valid hiring manager");

    let reference = cleanText(body.reference, 30).toUpperCase();

    if (reference && !/^[A-Z0-9][A-Z0-9-]{2,29}$/.test(reference)) {
      throw new BadRequestException(
        "Reference may use letters, numbers and dashes only",
      );
    }

    if (!reference)
      reference = await this.nextReference(String(details.department ?? ""));

    const insert = async (ref: string) =>
      this.access
        .admin()
        .from("positions")
        .insert({
          ...details,
          reference: ref,
          status: "draft",
          created_by: user.id,
          requirements_version: 0,
        })
        .select(POSITION_COLUMNS)
        .single();

    let { data, error } = await insert(reference);

    if (error?.code === "23505") {
      if (body.reference)
        throw new ConflictException("That reference is already used");

      ({ data, error } = await insert(
        await this.nextReference(String(details.department ?? "")),
      ));
    }

    if (error || !data) this.access.fail("Unable to create the position");

    const position = data as unknown as PositionRow;

    if (managerId) await this.setHiringManager(position.id, managerId, user);

    await this.audit.log(user.id, "position_created", "position", position.id, {
      reference: position.reference,
      title: position.title,
    });

    return position;
  }

  async update(
    positionId: string,
    body: Record<string, unknown>,
    user: AuthUser,
  ) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });
    const details = this.validateDetails(body, true);
    const changedDescription = typeof details.description === "string" && details.description !== position.description;

    if (changedDescription && position.closed_at) throw new BadRequestException("This position is closed");

    // HR-13: a new job description on an approved position needs approving again.
    if (changedDescription && position.status === "approved") {
      const versions = await this.versions(position.id);

      if (versions[versions.length - 1]?.status !== "draft") {
        const approved = [...versions].reverse().find((v) => v.status === "approved");

        await this.newVersion(position, approved ? approved.items : await this.itemsFromRows(position.id), "hr", "Job description changed", user);
      }
    }

    if (Object.keys(details).length) {
      const { error } = await this.access
        .admin()
        .from("positions")
        .update({ ...details, updated_at: new Date().toISOString() })
        .eq("id", position.id);

      if (error) this.access.fail("Unable to save the position");
    }

    if (body.hiring_manager_id !== undefined) {
      const managerId = body.hiring_manager_id
        ? String(body.hiring_manager_id)
        : null;

      if (managerId && !isUuid(managerId))
        throw new BadRequestException("Choose a valid hiring manager");

      await this.setHiringManager(position.id, managerId, user);
    }

    await this.audit.log(user.id, "position_updated", "position", position.id, {
      fields: Object.keys(details).concat(
        body.hiring_manager_id !== undefined ? ["hiring_manager"] : [],
      ),
      ...(changedDescription ? { previous_description: position.description } : {}),
    });

    return this.get(position.id, user);
  }

  async close(positionId: string, user: AuthUser) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });

    if (position.closed_at)
      throw new ConflictException("This position is already closed");

    const now = new Date().toISOString();
    const { error } = await this.access
      .admin()
      .from("positions")
      .update({ closed_at: now, updated_at: now })
      .eq("id", position.id);

    if (error) this.access.fail("Unable to close the position");

    await this.restartRetention(position.id, now);

    await this.audit.log(user.id, "position_closed", "position", position.id, {
      reference: position.reference,
    });

    return { message: "Position closed", closed_at: now };
  }

  /** HR-15: retention runs from the day the position closes, plus any agreed extension. */
  private async restartRetention(positionId: string, closedAt: string) {
    const months = await this.settings.retentionMonths();

    for (const application of await this.access.applicationsForPositions([positionId])) {
      const until = new Date(closedAt);
      until.setMonth(until.getMonth() + months + (application.retention_extended_months ?? 0));

      const { error } = await this.access.admin().from("applications").update({ retention_until: until.toISOString() }).eq("id", application.id);

      if (error) this.access.fail("The position is closed, but the delete dates could not be updated");
    }
  }

  /** Live preview while HR types the job description (no AI call). */
  preview(title: unknown, description: unknown, user: AuthUser) {
    requireRole(user, "hr");

    const text =
      typeof description === "string" ? description.slice(0, 20000) : "";

    if (text.trim().length < 30) return { items: [] };

    return { items: rulesRequirements(cleanText(title, 120), text) };
  }

  // -------------------------------------------------------------------
  // Skills list versions (HR-02)
  // -------------------------------------------------------------------
  private async versions(positionId: string): Promise<VersionRow[]> {
    const { data, error } = await this.access
      .admin()
      .from("requirement_versions")
      .select("*")
      .eq("position_id", positionId)
      .order("version", { ascending: true });

    if (error) this.access.fail("Unable to load skills-list versions");

    return ((data ?? []) as VersionRow[]).map((v) => ({
      ...v,
      items: Array.isArray(v.items) ? v.items : [],
    }));
  }

  private async latestVersions(
    positionIds: string[],
  ): Promise<Map<string, VersionRow>> {
    const rows = await this.access.selectIn<VersionRow>(
      positionIds,
      (part) =>
        this.access
          .admin()
          .from("requirement_versions")
          .select("id, position_id, version, status, created_at, updated_at")
          .in("position_id", part) as never,
      "Unable to load skills-list versions",
    );
    const latest = new Map<string, VersionRow>();

    for (const row of rows) {
      const current = latest.get(row.position_id);

      if (!current || row.version > current.version)
        latest.set(row.position_id, row);
    }

    return latest;
  }

  /** Sprint 1.1 positions have rows but no versions yet. */
  private async itemsFromRows(positionId: string): Promise<SkillItem[]> {
    const { data, error } = await this.access
      .admin()
      .from("job_requirements")
      .select(
        "id, skill_name, requirement_type, importance, points, sort_order, is_removed, created_at",
      )
      .eq("position_id", positionId)
      .eq("is_removed", false)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true });

    if (error) this.access.fail("Unable to load the skills list");

    return (data ?? []).map((row) => ({
      key: row.id,
      id: row.id,
      skill_name: row.skill_name,
      requirement_type: row.requirement_type,
      importance:
        row.importance ??
        (row.requirement_type === "must_have" ? "high" : "low"),
      points: row.points ?? null,
    }));
  }

  private normaliseItems(value: unknown): SkillItem[] {
    if (!Array.isArray(value))
      throw new BadRequestException("The skills list is missing");
    if (value.length > 40)
      throw new BadRequestException("A skills list can have up to 40 skills");

    const seen = new Set<string>();

    return value.map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const name = cleanText(item.skill_name, 80);

      if (name.length < 2)
        throw new BadRequestException("Every skill needs a name");

      const lower = name.toLowerCase();

      if (seen.has(lower))
        throw new BadRequestException(`"${name}" is listed twice`);

      seen.add(lower);

      if (!TYPES.includes(String(item.requirement_type)))
        throw new BadRequestException("Invalid skill list");

      const importance = IMPORTANCE.includes(String(item.importance))
        ? (item.importance as SkillItem["importance"])
        : item.requirement_type === "must_have"
          ? "high"
          : "low";

      return {
        key:
          typeof item.key === "string" && item.key.length <= 64
            ? item.key
            : randomUUID(),
        id: isUuid(item.id) ? item.id : null,
        skill_name: name,
        requirement_type:
          item.requirement_type as SkillItem["requirement_type"],
        importance,
        points:
          item.points === undefined || item.points === null || item.points === ""
            ? null
            : Math.max(0, Math.min(100, Math.round(Number(item.points) || 0))),
        source: cleanText(item.source, 200) || null,
      };
    });
  }

  private diff(before: SkillItem[], after: SkillItem[]): string {
    const match = (item: SkillItem, list: SkillItem[]) =>
      list.find((o) => (item.id && o.id === item.id) || o.key === item.key) ??
      list.find(
        (o) => o.skill_name.toLowerCase() === item.skill_name.toLowerCase(),
      );

    const changes: string[] = [];

    for (const item of after) {
      const old = match(item, before);

      if (!old) {
        changes.push(`added ${item.skill_name}`);
        continue;
      }

      if (old.skill_name !== item.skill_name)
        changes.push(`renamed ${old.skill_name} to ${item.skill_name}`);
      if (old.requirement_type !== item.requirement_type) {
        changes.push(
          `moved ${item.skill_name} to ${item.requirement_type === "must_have" ? "must-have" : "nice-to-have"}`,
        );
      } else if (old.importance !== item.importance) {
        changes.push(
          `set ${item.skill_name} to ${item.importance[0].toUpperCase() + item.importance.slice(1)}`,
        );
      }
    }

    for (const old of before) {
      if (!match(old, after)) changes.push(`removed ${old.skill_name}`);
    }

    if (changes.length === 0) {
      const reordered =
        before.map((i) => i.skill_name).join("|") !==
        after.map((i) => i.skill_name).join("|");

      return reordered ? "reordered skills" : "";
    }

    return changes.length > 3
      ? `${changes.slice(0, 3).join(", ")} and ${changes.length - 3} more`
      : changes.join(", ");
  }

  private diffLines(
    before: SkillItem[],
    after: SkillItem[],
  ): { op: "+" | "-" | "~"; text: string }[] {
    const match = (item: SkillItem, list: SkillItem[]) =>
      list.find((o) => (item.id && o.id === item.id) || o.key === item.key) ??
      list.find(
        (o) => o.skill_name.toLowerCase() === item.skill_name.toLowerCase(),
      );
    const lines: { op: "+" | "-" | "~"; text: string }[] = [];

    for (const item of after) {
      const old = match(item, before);

      if (!old) {
        lines.push({
          op: "+",
          text: `${item.requirement_type}: ${item.skill_name}`,
        });
      } else if (
        old.skill_name !== item.skill_name ||
        old.requirement_type !== item.requirement_type
      ) {
        lines.push({
          op: "-",
          text: `${old.requirement_type}: ${old.skill_name}`,
        });
        lines.push({
          op: "+",
          text: `${item.requirement_type}: ${item.skill_name}`,
        });
      } else if (old.importance !== item.importance) {
        lines.push({
          op: "~",
          text: `${item.skill_name}: ${old.importance} → ${item.importance}`,
        });
      }
    }

    for (const old of before) {
      if (!match(old, after))
        lines.push({
          op: "-",
          text: `${old.requirement_type}: ${old.skill_name}`,
        });
    }

    return lines.slice(0, 20);
  }

  async skills(positionId: string, user: AuthUser) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });
    const versions = await this.versions(position.id);
    const latest = versions[versions.length - 1] ?? null;
    const approved =
      [...versions].reverse().find((v) => v.status === "approved") ?? null;
    const names = await this.access.getProfileNames(
      versions.flatMap((v) => [v.created_by, v.approved_by]),
    );
    const current = latest?.status === "draft" ? latest : (approved ?? latest);
    const items = current
      ? current.items
      : await this.itemsFromRows(position.id);

    // CVs waiting for (re-)scoring against the approved list.
    const applications = (
      await this.access.applicationsForPositions([position.id])
    ).filter((a) => a.stage !== "closed" && !a.consent_withdrawn_at);
    const documents = await this.access.selectIn<{
      id: string;
      processing_status: string;
    }>(
      applications.map((a) => a.id),
      (part) =>
        this.access
          .admin()
          .from("cv_documents")
          .select("id, processing_status")
          .in("application_id", part) as never,
      "Unable to load CVs",
    );
    const profiles = await this.access.selectIn<{
      cv_document_id: string;
      requirements_version: number;
    }>(
      documents.map((d) => d.id),
      (part) =>
        this.access
          .admin()
          .from("parsed_profiles")
          .select("cv_document_id, requirements_version")
          .in("cv_document_id", part) as never,
      "Unable to load profiles",
    );
    const scoredDocs = new Set(
      profiles
        .filter(
          (p) =>
            position.status === "approved" &&
            p.requirements_version === position.requirements_version,
        )
        .map((p) => p.cv_document_id),
    );
    const waiting = documents.filter(
      (d) => d.processing_status !== "failed" && !scoredDocs.has(d.id),
    ).length;

    const nameOf = (id: string | null) =>
      id ? (names.get(id)?.full_name ?? "Unknown") : null;

    return {
      position: {
        id: position.id,
        title: position.title,
        reference: position.reference,
        description: position.description,
        status: position.status,
        requirements_version: position.requirements_version,
      },
      state:
        position.status !== "approved"
          ? "locked"
          : latest?.status === "draft"
            ? "approved_with_draft"
            : "approved",
      current: {
        version: current?.version ?? 0,
        status: current?.status ?? "draft",
        saved_at: current?.updated_at ?? null,
        saved_by: nameOf(current?.created_by ?? null),
        items,
      },
      approved: approved
        ? {
            version: approved.version,
            approved_by: nameOf(approved.approved_by),
            approved_at: approved.approved_at,
          }
        : null,
      versions: [...versions].reverse().map((v) => ({
        version: v.version,
        status: v.status,
        method: v.generation_method,
        summary: v.change_summary,
        by: nameOf(v.created_by),
        at: v.updated_at,
        approved_by: nameOf(v.approved_by),
        approved_at: v.approved_at,
        is_current: v.id === current?.id,
        items: v.items,
      })),
      waiting_cvs: waiting,
      total_cvs: documents.length,
      ai_enabled: Boolean(process.env.GEMINI_API_KEY),
    };
  }

  private async newVersion(
    position: PositionRow,
    items: SkillItem[],
    method: "ai" | "rules" | "hr",
    summary: string,
    user: AuthUser,
  ): Promise<VersionRow> {
    const admin = this.access.admin();
    const versions = await this.versions(position.id);
    const latest = versions[versions.length - 1];

    // Before the first version, keep the Sprint 1.1 rows as the base.
    const nextVersion =
      (latest?.version ?? Math.max(0, position.requirements_version)) + 1;

    if (latest?.status === "draft") {
      await admin
        .from("requirement_versions")
        .update({ status: "superseded" })
        .eq("id", latest.id);
    }

    const { data, error } = await admin
      .from("requirement_versions")
      .insert({
        position_id: position.id,
        version: nextVersion,
        status: "draft",
        items,
        change_summary: summary || null,
        generation_method: method,
        created_by: user.id,
      })
      .select("*")
      .single();

    if (error?.code === "23505")
      throw new ConflictException(
        "Someone else saved the list at the same time. Reload and try again.",
      );
    if (error || !data) this.access.fail("Unable to save the skills list");

    return data as VersionRow;
  }

  async generate(positionId: string, user: AuthUser) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });

    if (!position.description || position.description.trim().length < 30) {
      throw new BadRequestException("Paste the job description first");
    }

    const ai = await this.ai.requirementsFromDescription(
      position.title,
      position.description,
    );
    const source =
      ai && ai.length > 0
        ? ai
        : rulesRequirements(position.title, position.description);

    if (source.length === 0) {
      throw new BadRequestException(
        "No skills were found in the job description. Add them by hand on the next step.",
      );
    }

    const items: SkillItem[] = source.slice(0, 40).map((item) => ({
      key: randomUUID(),
      id: null,
      skill_name: item.skill_name,
      requirement_type: item.requirement_type,
      importance: item.importance,
      source: sourcePhrase(position.description ?? "", item.skill_name),
    }));
    withDefaultPoints(items);

    const method = ai && ai.length > 0 ? "ai" : "rules";
    const version = await this.newVersion(
      position,
      items,
      method,
      method === "ai"
        ? "AI generated from the job description"
        : "Generated from the job description",
      user,
    );

    await this.audit.log(null, "skills_generated", "position", position.id, {
      actor: method === "ai" ? "ai_system" : "rules",
      requested_by: user.id,
      version: version.version,
      count: items.length,
    });

    return this.skills(position.id, user);
  }

  async saveSkills(
    positionId: string,
    body: { items?: unknown },
    user: AuthUser,
  ) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });
    const items = this.normaliseItems(body.items);
    const versions = await this.versions(position.id);
    const latest = versions[versions.length - 1];
    const approvedVersion = [...versions]
      .reverse()
      .find((v) => v.status === "approved");
    const currentVersion =
      latest?.status === "draft" ? latest : (approvedVersion ?? latest);
    const latestItems = currentVersion
      ? currentVersion.items
      : await this.itemsFromRows(position.id);

    if (!this.diff(latestItems, items) && latestItems.length === items.length) {
      return this.skills(position.id, user);
    }

    const canMerge =
      latest &&
      latest.status === "draft" &&
      latest.generation_method === "hr" &&
      latest.created_by === user.id &&
      Date.now() - Date.parse(latest.updated_at) < MERGE_WINDOW_MS;

    let toVersion: number;
    let fromVersion: number | null;

    if (canMerge) {
      const previous = versions[versions.length - 2];
      toVersion = latest.version;
      fromVersion = previous?.version ?? null;
      const base = previous
        ? previous.items
        : await this.itemsFromRows(position.id);
      const { error } = await this.access
        .admin()
        .from("requirement_versions")
        .update({
          items,
          change_summary: this.diff(base, items) || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", latest.id)
        .eq("status", "draft");

      if (error) this.access.fail("Unable to save the skills list");
    } else {
      const created = await this.newVersion(
        position,
        items,
        "hr",
        this.diff(latestItems, items),
        user,
      );
      toVersion = created.version;
      fromVersion = currentVersion?.version ?? null;
    }

    await this.audit.log(user.id, "skills_edited", "position", position.id, {
      change: this.diff(latestItems, items),
      changes: this.diffLines(latestItems, items),
      from_version: fromVersion,
      to_version: toVersion,
    });

    return this.skills(position.id, user);
  }

  async approve(positionId: string, user: AuthUser) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });

    if (position.closed_at)
      throw new BadRequestException("This position is closed");

    let versions = await this.versions(position.id);
    let draft = versions[versions.length - 1];

    if (!draft) {
      const rows = await this.itemsFromRows(position.id);

      if (rows.length === 0)
        throw new BadRequestException(
          "Add at least one must-have skill before approving",
        );

      draft = await this.newVersion(
        position,
        rows,
        "hr",
        "Saved from the Sprint 1.1 list",
        user,
      );
      versions = await this.versions(position.id);
    }

    if (draft.status !== "draft") {
      throw new ConflictException("There are no unapproved changes to approve");
    }

    const items = this.normaliseItems(draft.items);

    if (!items.some((i) => i.requirement_type === "must_have")) {
      throw new BadRequestException(
        "Add at least one must-have skill before approving",
      );
    }

    const admin = this.access.admin();
    const { data: rows, error: rowsError } = await admin
      .from("job_requirements")
      .select("id, is_removed")
      .eq("position_id", position.id);

    if (rowsError) this.access.fail("Unable to load the skills list");

    const existing = new Set((rows ?? []).map((r) => r.id));
    const final: SkillItem[] = [];

    for (const [index, item] of items.entries()) {
      if (item.id && existing.has(item.id)) {
        const { error } = await admin
          .from("job_requirements")
          .update({
            skill_name: item.skill_name,
            requirement_type: item.requirement_type,
            importance: item.importance,
            points: item.points ?? null,
            sort_order: index,
            is_approved: true,
            is_removed: false,
          })
          .eq("id", item.id)
          .eq("position_id", position.id);

        if (error) this.access.fail("Unable to approve the skills list");

        final.push(item);
      } else {
        const { data, error } = await admin
          .from("job_requirements")
          .insert({
            position_id: position.id,
            skill_name: item.skill_name,
            requirement_type: item.requirement_type,
            importance: item.importance,
            points: item.points ?? null,
            sort_order: index,
            is_approved: true,
          })
          .select("id")
          .single();

        if (error || !data)
          this.access.fail("Unable to approve the skills list");

        final.push({ ...item, id: data.id, key: item.key });
      }
    }

    const keep = new Set(final.map((i) => i.id));
    const removed = (rows ?? [])
      .filter((r) => !keep.has(r.id) && !r.is_removed)
      .map((r) => r.id);

    if (removed.length) {
      const { error } = await admin
        .from("job_requirements")
        .update({ is_removed: true, is_approved: false })
        .in("id", removed);

      if (error) this.access.fail("Unable to approve the skills list");
    }

    const now = new Date().toISOString();

    await admin
      .from("requirement_versions")
      .update({ status: "superseded" })
      .eq("position_id", position.id)
      .eq("status", "approved");

    const { error: versionError } = await admin
      .from("requirement_versions")
      .update({
        status: "approved",
        items: final,
        approved_by: user.id,
        approved_at: now,
        updated_at: now,
      })
      .eq("id", draft.id);

    if (versionError) this.access.fail("Unable to approve the skills list");

    const { error: positionError } = await admin
      .from("positions")
      .update({
        status: "approved",
        requirements_version: draft.version,
        updated_at: now,
      })
      .eq("id", position.id);

    if (positionError) this.access.fail("Unable to unlock screening");

    const queued = await this.intake.rescorePosition(position.id, true, true);

    await this.audit.log(user.id, "skills_approved", "position", position.id, {
      version: draft.version,
      must_have: final.filter((i) => i.requirement_type === "must_have").length,
      nice_to_have: final.filter((i) => i.requirement_type === "nice_to_have")
        .length,
      rescored: queued,
    });

    return {
      message: `Skills list v${draft.version} approved. Screening unlocked${queued ? ` · ${queued} CVs queued for scoring` : ""}.`,
      version: draft.version,
      queued,
    };
  }

  async discardDraft(positionId: string, user: AuthUser) {
    requireRole(user, "hr");

    const position = await this.access.assertPositionAccess(positionId, user, {
      hrOwner: true,
    });
    const versions = await this.versions(position.id);
    const latest = versions[versions.length - 1];

    if (!latest || latest.status !== "draft")
      throw new NotFoundException("There is no draft to discard");

    await this.access
      .admin()
      .from("requirement_versions")
      .update({ status: "superseded" })
      .eq("id", latest.id);
    await this.audit.log(
      user.id,
      "skills_draft_discarded",
      "position",
      position.id,
      { version: latest.version },
    );

    return this.skills(position.id, user);
  }
}
