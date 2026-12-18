import { Injectable } from "@nestjs/common";
import { AccessService } from "../common/access.service";
import { SettingsService } from "../common/settings.service";
import { AuthUser, initials, requireRole } from "../common/roles";
import { stageLabel } from "../common/stages";
import { ProfilesService } from "../intake/profiles.service";
import { PositionsService } from "../positions/positions.service";
import { AuditLogService } from "./audit-log.service";

const DAY_MS = 86_400_000;

function relativeDay(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY_MS);

  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;

  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function consentBatch(apps: { source: string }[]): string {
  const counts = new Map<string, number>();

  for (const a of apps) counts.set(a.source, (counts.get(a.source) ?? 0) + 1);

  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const label: Record<string, string> = {
    linkedin: "Batch from the LinkedIn advert",
    careers_page: "Batch from the careers page",
    candidate_portal: "Batch from the careers page",
    referral: "Batch of referrals",
    job_board: "Batch from the job boards",
    agency: "Batch from an agency",
  };

  return label[top ?? ""] ?? "Not parsed until confirmed";
}

function draftPositions(
  drafts: { application_id: string }[],
  applications: { id: string; position_id: string }[],
  positions: { id: string; title: string }[],
): string {
  const ids = new Set(
    drafts.map((d) => applications.find((a) => a.id === d.application_id)?.position_id).filter(Boolean),
  );
  const titles = positions.filter((p) => ids.has(p.id)).map((p) => p.title);

  return titles.length === 1 ? titles[0] : titles.length ? `${titles.length} positions` : "Drafts ready to check";
}

export interface ActionItem {
  key: string;
  title: string;
  detail: string;
  priority: "high" | "normal";
  link: string;
  count: number;
}

/** HR home (SYS-01 / HR-02 / HR-05), search, notifications, nav counts. */
@Injectable()
export class HomeService {
  constructor(
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly profiles: ProfilesService,
    private readonly positionsService: PositionsService,
    private readonly auditLog: AuditLogService,
  ) {}

  private async hrData(user: AuthUser) {
    const positionIds = await this.access.ownedPositionIds(user.id);
    const [positions, allApplications] = await Promise.all([
      this.access.getPositions(positionIds),
      this.access.applicationsForPositions(positionIds),
    ]);
    const applications = allApplications.filter((a) => !a.consent_withdrawn_at);

    return { positionIds, positions, applications };
  }

  /** HR data and the positions list, loaded in parallel. */
  private async hrOverview(user: AuthUser) {
    const [data, list] = await Promise.all([
      this.hrData(user),
      this.positionsService.list(user),
    ]);

    return { ...data, list };
  }

  async actions(
    user: AuthUser,
    preloaded?: Awaited<ReturnType<HomeService["hrOverview"]>>,
  ): Promise<ActionItem[]> {
    requireRole(user, "hr");

    const { positions, applications, list } =
      preloaded ?? (await this.hrOverview(user));
    const items: ActionItem[] = [];
    const admin = this.access.admin();

    for (const position of list.filter(
      (p) => p.stage.key === "approve_skills",
    )) {
      const waiting = position.cv_count;

      items.push({
        key: `skills-${position.id}`,
        title: "Approve the skills list",
        detail: `${position.title}, drafted ${relativeDay(position.created_at)}`,
        priority: waiting > 0 ? "high" : "normal",
        link: `/hr/positions/${position.id}/skills`,
        count: 1,
      });
    }

    const active = applications.filter((a) => a.stage !== "closed");
    const appIds = applications.map((a) => a.id);
    const [snapshots, drafts, { stalled_days }] = await Promise.all([
      this.profiles.snapshots(active, positions),
      this.access.selectIn<{ id: string; status: string; application_id: string }>(
        appIds,
        (part) =>
          admin
            .from("outcome_messages")
            .select("id, status, application_id")
            .in("application_id", part)
            .in("status", ["draft", "approved"]) as never,
        "Unable to load messages",
      ),
      this.settings.pipeline(),
    ]);
    const flagged = active.filter((a) => {
      const scan = snapshots.get(a.id)?.scan;

      return scan?.flagged && scan.status === "open";
    });

    if (flagged.length) {
      items.push({
        key: "flagged",
        title: `Check hidden text in ${flagged.length} CV${flagged.length === 1 ? "" : "s"}`,
        detail: `${positions.find((p) => p.id === flagged[0].position_id)?.title ?? "A position"}, flagged for you`,
        priority: "high",
        link: flagged.length === 1 ? `/hr/candidates/${flagged[0].id}/hidden-text` : `/hr/positions/${flagged[0].position_id}/ranking?filter=flagged`,
        count: flagged.length,
      });
    }

    const outdated = active.filter((a) => snapshots.get(a.id)?.needs_rescore);

    if (outdated.length) {
      const position = positions.find((p) => p.id === outdated[0].position_id);
      const from = snapshots.get(outdated[0].id)?.profile?.requirements_version;

      items.push({
        key: "rescore",
        title: `${outdated.length} CV${outdated.length === 1 ? "" : "s"} need re-scoring`,
        detail: position
          ? `Skills list changed (v${from ?? "?"} → v${position.requirements_version})`
          : "Skills list changed",
        priority: "normal",
        link: position
          ? `/hr/positions/${position.id}/ranking?filter=rescore`
          : "/hr/rankings",
        count: outdated.length,
      });
    }

    const attention = active.filter(
      (a) => snapshots.get(a.id)?.document?.processing_status === "failed",
    );

    if (attention.length) {
      items.push({
        key: "attention",
        title: `${attention.length} CV${attention.length === 1 ? "" : "s"} need attention`,
        detail: "Unreadable, damaged or protected files",
        priority: "normal",
        link: `/hr/progress?position=${attention[0].position_id}`,
        count: attention.length,
      });
    }

    if (drafts.length) {
      items.push({
        key: "messages",
        title: `Approve ${drafts.length} outcome message${drafts.length === 1 ? "" : "s"}`,
        detail: draftPositions(drafts, applications, positions),
        priority: "normal",
        link: "/hr/messages",
        count: drafts.length,
      });
    }

    const pendingNotice = active.filter((a) => !a.notice_accepted_at);

    if (pendingNotice.length) {
      items.push({
        key: "notice",
        title: `Confirm consent for ${pendingNotice.length} CV${pendingNotice.length === 1 ? "" : "s"}`,
        detail: consentBatch(pendingNotice),
        priority: "high",
        link: "/hr/consent",
        count: pendingNotice.length,
      });
    }

    const stalled = active.filter(
      (a) =>
        ["shortlisted", "interview", "manager_review", "offer"].includes(
          a.stage,
        ) &&
        Date.now() - Date.parse(a.stage_updated_at) > stalled_days * DAY_MS,
    );

    if (stalled.length) {
      items.push({
        key: "stalled",
        title: `${stalled.length} candidate${stalled.length === 1 ? "" : "s"} stalled`,
        detail: `No stage change for more than ${stalled_days} days`,
        priority: "normal",
        link: `/hr/pipeline?position=${stalled[0].position_id}`,
        count: stalled.length,
      });
    }

    const ORDER = ["flagged", "notice", "skills", "messages", "attention", "rescore", "stalled"];
    const rank = (i: ActionItem) => ORDER.indexOf(i.key.startsWith("skills-") ? "skills" : i.key);

    return items.sort((a, b) => rank(a) - rank(b));
  }

  async home(user: AuthUser) {
    requireRole(user, "hr");

    const overview = await this.hrOverview(user);
    const { positions, applications, list } = overview;
    const now = Date.now();

    const open = positions.filter((p) => !p.closed_at);
    const active = applications.filter(
      (a) => !["hired", "closed"].includes(a.stage),
    );
    const awaitingScreening = active.filter((a) =>
      ["applied", "screened"].includes(a.stage),
    ).length;

    // Time to hire: applied → hired, from stage history.
    const hired = applications.filter((a) => a.stage === "hired");
    const [actions, history, notice, { rows, ctx }] = await Promise.all([
      this.actions(user, overview),
      this.access.selectIn<{
        application_id: string;
        to_stage: string;
        changed_at: string;
      }>(
        hired.map((a) => a.id),
        (part) =>
          this.access
            .admin()
            .from("application_stage_history")
            .select("application_id, to_stage, changed_at")
            .in("application_id", part)
            .eq("to_stage", "hired") as never,
        "Unable to load stage history",
      ),
      this.settings.notice(),
      this.auditLog.rows(user, new Date(now - 30 * DAY_MS).toISOString(), 200),
    ]);
    const durations = hired
      .map((a) => {
        const at =
          history.find((h) => h.application_id === a.id)?.changed_at ??
          a.stage_updated_at;

        return {
          at: Date.parse(at),
          days: (Date.parse(at) - Date.parse(a.applied_at)) / DAY_MS,
        };
      })
      .filter((d) => d.days >= 0);
    const avg = (list: { days: number }[]) =>
      list.length
        ? Math.round(list.reduce((s, d) => s + d.days, 0) / list.length)
        : null;
    const current = avg(durations.filter((d) => now - d.at <= 90 * DAY_MS));
    const previous = avg(
      durations.filter(
        (d) => now - d.at > 90 * DAY_MS && now - d.at <= 180 * DAY_MS,
      ),
    );

    const pendingNotice = applications.filter(
      (a) => !a.notice_accepted_at && a.stage !== "closed",
    ).length;

    const recent = rows.slice(0, 6).map((row) => {
      const e = this.auditLog.describe(row, ctx);
      const subject = row.user_id === user.id ? "You" : e.actor.name;

      return {
        id: e.id,
        text: `${subject} · ${e.label.toLowerCase()}${e.detail ? ` — ${e.detail}` : ""}`,
        at: e.created_at,
        is_ai: e.actor.is_ai,
      };
    });

    // Screen 2 of the design guide: numbers, the main position's funnel and next interviews.
    const snapshots = await this.profiles.snapshots(applications, positions);
    const ranked = applications.filter((a) => snapshots.get(a.id)?.score).length;
    const unreadable = applications.filter(
      (a) => snapshots.get(a.id)?.document?.processing_status === "failed",
    ).length;
    const openApproved = list.filter((p) => !p.closed_at && p.status === "approved");
    const drafts = list.filter((p) => !p.closed_at && p.status !== "approved").length;
    const byPosition = (id: string) => applications.filter((a) => a.position_id === id);
    const main = [...openApproved].sort((a, b) => byPosition(b.id).length - byPosition(a.id).length)[0] ?? null;
    const reached = (stages: string[]) =>
      main ? byPosition(main.id).filter((a) => stages.includes(a.stage)).length : 0;
    const AFTER_SCREEN = ["screened", "shortlisted", "interview", "manager_review", "offer", "hired"];
    const thisMonth = durations.filter((d) => now - d.at <= 30 * DAY_MS);
    const lastMonth = durations.filter((d) => now - d.at > 30 * DAY_MS && now - d.at <= 60 * DAY_MS);
    const monthAvg = avg(thisMonth) ?? current;
    const lastAvg = avg(lastMonth) ?? previous;
    const lastMonthName = new Date(now - 30 * DAY_MS).toLocaleDateString("en-GB", { month: "long" });

    const upcoming = applications
      .filter((a) => a.interview_at && Date.parse(a.interview_at) >= now - 2 * 3600_000 && a.stage === "interview")
      .sort((a, b) => Date.parse(a.interview_at!) - Date.parse(b.interview_at!))
      .slice(0, 3);
    const codes = await this.access.candidatesForApplications(upcoming);
    const interviewerIds = new Map<string, string>();

    for (const a of upcoming) {
      const { data } = await this.access
        .admin()
        .from("position_assignments")
        .select("user_id")
        .eq("position_id", a.position_id)
        .eq("assignment_role", "interviewer")
        .limit(1);

      if (data?.[0]) interviewerIds.set(a.id, (data[0] as { user_id: string }).user_id);
    }

    const names = await this.access.getProfileNames([...interviewerIds.values()]);

    const design = {
      kpis: {
        open_positions: openApproved.length,
        drafts,
        cvs_ranked: ranked,
        unreadable,
        consent_pending: pendingNotice,
        avg_time_to_hire: monthAvg,
        faster_by: monthAvg !== null && lastAvg !== null ? lastAvg - monthAvg : null,
        compared_with: lastMonthName,
      },
      main: main
        ? {
            id: main.id,
            title: main.title,
            status: main.closed_at ? "closed" : "open",
            funnel: [
              { label: "CVs received", count: byPosition(main.id).length },
              { label: "Screened", count: reached(AFTER_SCREEN) },
              { label: "Shortlisted", count: reached(AFTER_SCREEN.slice(1)) },
              { label: "Interviewed", count: reached(AFTER_SCREEN.slice(3)) },
              { label: "Offer", count: reached(["offer", "hired"]) },
            ],
          }
        : null,
      next_interviews: upcoming.map((a) => ({
        application_id: a.id,
        at: a.interview_at,
        code: codes.get(a.id)?.code ?? "Candidate",
        revealed: this.access.isRevealed(a),
        name: this.access.isRevealed(a) ? codes.get(a.id)?.full_name ?? null : null,
        interviewer: names.get(interviewerIds.get(a.id) ?? "")?.full_name ?? "Not booked yet",
      })),
    };

    return {
      user: {
        first_name: user.full_name.split(" ")[0],
        initials: initials(user.full_name),
      },
      kpis: {
        open_positions: open.length,
        new_this_week: open.filter(
          (p) => now - Date.parse(p.created_at) <= 7 * DAY_MS,
        ).length,
        cvs_in_pipeline: active.length,
        awaiting_screening: awaitingScreening,
        actions: actions.length,
        high_priority: actions.filter((a) => a.priority === "high").length,
        avg_time_to_hire: current,
        time_to_hire_delta:
          current !== null && previous !== null ? current - previous : null,
      },
      positions: list,
      design,
      actions,
      recent,
      transparency: {
        notice_version: notice.version,
        confirmed: applications.filter((a) => a.notice_accepted_at).length,
        pending: pendingNotice,
      },
    };
  }

  async navCounts(user: AuthUser) {
    const admin = this.access.admin();

    if (user.role === "interviewer") {
      const ids = await this.access.assignedPositionIds(user.id, "interviewer");
      const applications = (await this.access.applicationsForPositions(ids)).filter(
        (a) => !a.interviewer_id || a.interviewer_id === user.id,
      );
      const { data: evaluations } = await admin
        .from("interview_evaluations")
        .select("id, application_id, submitted_at")
        .eq("interviewer_id", user.id);
      const submitted = new Map((evaluations ?? []).filter((e) => e.submitted_at).map((e) => [e.application_id, e.id]));
      const now = Date.now();
      const today = new Date().toLocaleDateString("en-GB", { timeZone: "Europe/London" });
      const booked = applications.filter((a) => a.interview_at && ["interview", "shortlisted"].includes(a.stage));
      const interviews = booked.filter(
        (a) =>
          !submitted.has(a.id) &&
          new Date(a.interview_at!).toLocaleDateString("en-GB", { timeZone: "Europe/London" }) === today &&
          Date.parse(a.interview_at!) + 45 * 60000 > now,
      ).length;
      const scorecards = applications.filter((a) => {
        if (submitted.has(a.id)) return false;
        return a.stage === "interview" && a.interview_at && Date.parse(a.interview_at) + 45 * 60000 <= now;
      }).length;

      return { interviews, scorecards };
    }

    if (user.role === "hiring_manager") {
      const ids = await this.access.assignedPositionIds(user.id, "hiring_manager");
      const applications = await this.access.applicationsForPositions(ids);

      return { decisions: applications.filter((a) => a.stage === "manager_review").length };
    }

    if (user.role !== "hr") return {};

    const { applications, positionIds } = await this.hrData(user);
    const drafts = await this.access.selectIn<{ id: string }>(
      applications.map((a) => a.id),
      (part) =>
        admin
          .from("outcome_messages")
          .select("id")
          .in("application_id", part)
          .in("status", ["draft", "approved"]) as never,
      "Unable to load messages",
    );
    const requests = await this.access.selectIn<{ id: string; status: string }>(
      positionIds,
      (part) => admin.from("data_requests").select("id, status").in("position_id", part) as never,
      "Unable to load data requests",
    );

    return {
      candidates: applications.filter((a) => a.stage !== "closed").length,
      messages: drafts.length,
      data_requests: requests.filter((r) => r.status !== "completed").length,
    };
  }

  async notifications(user: AuthUser) {
    if (user.role === "hr") {
      const actions = await this.actions(user);

      return actions.map((a) => ({
        id: a.key,
        title: a.title,
        detail: a.detail,
        link: a.link,
        priority: a.priority,
      }));
    }

    const admin = this.access.admin();

    if (user.role === "interviewer") {
      const ids = await this.access.assignedPositionIds(user.id, "interviewer");
      const applications = (
        await this.access.applicationsForPositions(ids)
      ).filter((a) => a.stage === "interview");
      const { data: evaluations } = await admin
        .from("interview_evaluations")
        .select("application_id, submitted_at")
        .eq("interviewer_id", user.id);
      const submitted = new Set(
        (evaluations ?? [])
          .filter((e) => e.submitted_at)
          .map((e) => e.application_id),
      );
      const todo = applications.filter((a) => !submitted.has(a.id));

      return todo.slice(0, 10).map((a) => ({
        id: a.id,
        title: "Interview to score",
        detail: a.interview_at
          ? `Scheduled ${a.interview_at.slice(0, 16).replace("T", " ")}`
          : "Not scheduled yet",
        link: `/interviews/${a.id}/pack`,
        priority: "normal" as const,
      }));
    }

    if (user.role === "hiring_manager") {
      const ids = await this.access.assignedPositionIds(
        user.id,
        "hiring_manager",
      );
      const applications = (
        await this.access.applicationsForPositions(ids)
      ).filter((a) => ["manager_review", "interview"].includes(a.stage));

      return applications.slice(0, 10).map((a) => ({
        id: a.id,
        title:
          a.stage === "manager_review"
            ? "Decision needed"
            : "Interview in progress",
        detail: stageLabel(a.stage),
        link: `/hm/positions/${a.position_id}/compare`,
        priority:
          a.stage === "manager_review"
            ? ("high" as const)
            : ("normal" as const),
      }));
    }

    return [];
  }

  async search(user: AuthUser, q: string) {
    const term = (q ?? "").trim().toLowerCase();

    if (term.length < 2) return { positions: [], candidates: [] };

    const positionIds = await this.access.visiblePositionIds(user);
    const positions = await this.access.getPositions(positionIds);
    const matchedPositions = positions
      .filter((p) =>
        `${p.title} ${p.reference ?? ""} ${p.department ?? ""}`
          .toLowerCase()
          .includes(term),
      )
      .slice(0, 6);

    const linkFor = (id: string) =>
      user.role === "hr"
        ? `/hr/positions/${id}`
        : user.role === "hiring_manager"
          ? `/hm/positions/${id}/compare`
          : user.role === "interviewer"
            ? "/interviews"
            : "/mgmt";

    let candidates: {
      id: string;
      label: string;
      detail: string;
      link: string;
    }[] = [];

    if (user.role === "hr") {
      const applications =
        await this.access.applicationsForPositions(positionIds);
      const records = await this.access.candidatesForApplications(applications);
      const titles = new Map(positions.map((p) => [p.id, p.title]));

      candidates = applications
        .map((a) => {
          const record = records.get(a.id);
          const revealed = this.access.isRevealed(a);
          const label = revealed
            ? `${record?.full_name ?? ""} · ${record?.code ?? ""}`
            : (record?.code ?? "");

          return {
            a,
            record,
            label,
            searchable: `${record?.code ?? ""} ${record?.cv_code ?? ""} ${revealed ? (record?.full_name ?? "") : ""}`,
          };
        })
        .filter((c) => c.searchable.toLowerCase().includes(term))
        .slice(0, 8)
        .map((c) => ({
          id: c.a.id,
          label: c.label,
          detail: `${titles.get(c.a.position_id) ?? ""} · ${stageLabel(c.a.stage)}`,
          link: `/hr/candidates/${c.a.id}`,
        }));
    }

    return {
      positions: matchedPositions.map((p) => ({
        id: p.id,
        label: p.title,
        detail: p.reference ?? "",
        link: linkFor(p.id),
      })),
      candidates,
    };
  }
}
