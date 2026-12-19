import { Injectable } from "@nestjs/common";
import PDFDocument from "pdfkit";
import { AccessService } from "../common/access.service";
import { AuditService } from "../common/audit.service";
import { AuthUser, initials, requireRole, ROLE_LABELS } from "../common/roles";
import {
  actionCategory,
  actionLabel,
  auditChanges,
  auditDetail,
  auditFacts,
  AuditContext,
  AuditRowLike,
  CATEGORY_LABELS,
  eventId,
  isAiActor,
  isOrphanSignIn,
  RAW_ACTIONS,
  unnamedActor,
  actionLabelFor,
} from "../common/audit-format";

const ROLE_CHIPS: Record<string, string> = {
  hr: "HR",
  interviewer: "INT",
  hiring_manager: "HM",
  management: "MGMT",
};

export interface AuditFilters {
  q?: string;
  actor?: string;
  category?: string;
  days?: string;
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  to?: string;
  position_id?: string;
  format?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** SYS-02 / FR23: read-only, filterable audit trail for HR. */
@Injectable()
export class AuditLogService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /** Loads rows visible to the user (admins see everything). */
  async rows(
    user: AuthUser,
    sinceIso: string | null,
    limit = 3000,
  ): Promise<{ rows: AuditRowLike[]; ctx: AuditContext }> {
    const admin = this.access.admin();
    const seesAll = user.is_admin || user.role === "management";
    const positionIds = seesAll
      ? ((await admin.from("positions").select("id")).data?.map(
          (p) => p.id as string,
        ) ?? [])
      : user.role === "hiring_manager"
        ? await this.access.assignedPositionIds(user.id, "hiring_manager")
        : await this.access.ownedPositionIds(user.id);
    const [positions, { applications, candidates }, rows] = await Promise.all([
      this.access.getPositions(positionIds),
      this.access
        .applicationsForPositions(positionIds)
        .then(async (applications) => ({
          applications,
          candidates: await this.access.candidatesForApplications(applications),
        })),
      this.access.selectAll<AuditRowLike>((from, to) => {
        let query = admin
          .from("audit_logs")
          .select(
            "id, user_id, action, entity_type, entity_id, details, created_at",
          )
          .not("action", "in", RAW_ACTIONS)
          .order("created_at", { ascending: false })
          .range(from, Math.min(to, limit - 1));

        if (sinceIso) query = query.gte("created_at", sinceIso);

        return query as never;
      }, "Unable to load the audit log"),
    ]);
    const appIds = new Set(applications.map((a) => a.id));
    const posIds = new Set(positionIds);

    // CV documents → application, to attribute scan / processing events.
    const docIds = rows
      .filter((r) => r.entity_type === "cv_document" && r.entity_id)
      .map((r) => r.entity_id!);
    const docs = await this.access.selectIn<{
      id: string;
      application_id: string;
    }>(
      docIds,
      (part) =>
        admin
          .from("cv_documents")
          .select("id, application_id")
          .in("id", part) as never,
      "Unable to load CVs",
    );
    const docApp = new Map(docs.map((d) => [d.id, d.application_id]));

    const visible = rows.slice(0, limit).filter((row) => {
      if (isOrphanSignIn(row)) return false;
      if (seesAll) return true;
      if (row.user_id === user.id) return true;

      const positionId =
        typeof row.details?.position_id === "string"
          ? row.details.position_id
          : null;

      if (positionId && posIds.has(positionId)) return true;
      if (
        row.entity_type === "position" &&
        row.entity_id &&
        posIds.has(row.entity_id)
      )
        return true;
      if (
        row.entity_type === "application" &&
        row.entity_id &&
        appIds.has(row.entity_id)
      )
        return true;
      if (
        row.entity_type === "cv_document" &&
        row.entity_id &&
        appIds.has(docApp.get(row.entity_id) ?? "")
      )
        return true;

      return false;
    });

    const users = await this.access.getProfileNames(
      visible.map((r) => r.user_id),
    );
    const candidateLabels = new Map<string, string>();
    const codes = new Map<string, string>();

    for (const application of applications) {
      const candidate = candidates.get(application.id);

      if (candidate) {
        codes.set(application.id, candidate.code);
        // Management sees totals and codes, never names.
        candidateLabels.set(
          application.id,
          this.access.isRevealed(application) && user.role !== "management"
            ? candidate.full_name
            : candidate.code,
        );
      }
    }

    for (const [docId, appId] of docApp) {
      const label = candidateLabels.get(appId);

      if (label) candidateLabels.set(docId, label);
      if (codes.get(appId)) codes.set(docId, codes.get(appId)!);
    }

    return {
      rows: visible,
      ctx: {
        positions: new Map(
          positions.map((p) => [
            p.id,
            { title: p.title, reference: p.reference },
          ]),
        ),
        candidates: candidateLabels,
        codes,
        users,
      },
    };
  }

  describe(row: AuditRowLike, ctx: AuditContext) {
    const ai = isAiActor(row);
    const actor = row.user_id ? ctx.users.get(row.user_id) : undefined;
    const actorName = ai
      ? "AI system"
      : (actor?.full_name ?? (row.user_id ? "Former user" : unnamedActor(row)));
    const positionId =
      typeof row.details?.position_id === "string"
        ? row.details.position_id
        : row.entity_type === "position"
          ? row.entity_id
          : null;
    const position = positionId ? ctx.positions.get(positionId) : undefined;
    const target =
      (row.entity_id ? ctx.codes?.get(row.entity_id) : undefined) ??
      (typeof row.details?.candidate_code === "string" ? row.details.candidate_code : null) ??
      (typeof row.details?.cv_code === "string" ? row.details.cv_code : null);
    const label = row.entity_id ? ctx.candidates.get(row.entity_id) : undefined;
    let detail = auditDetail(row, ctx);

    // The target column already names the candidate.
    for (const prefix of [label, target]) {
      if (prefix && detail.startsWith(`${prefix} · `)) detail = detail.slice(prefix.length + 3);
      if (prefix && detail === prefix) detail = "";
    }

    return {
      id: row.id,
      event_id: eventId(row.id),
      created_at: row.created_at,
      actor: {
        name: actorName,
        initials: ai ? "AI" : initials(actorName),
        is_ai: ai,
        role: ai ? "AI" : actor ? (ROLE_CHIPS[actor.role] ?? actor.role) : "—",
        role_label: ai
          ? "AI system"
          : actor
            ? (ROLE_LABELS[actor.role] ?? actor.role)
            : "—",
      },
      action: row.action,
      label: actionLabelFor(row),
      category: actionCategory(row.action),
      detail,
      target,
      position: position
        ? {
            id: positionId,
            title: position.title,
            reference: position.reference,
          }
        : null,
      changes: auditChanges(row),
      facts: auditFacts(row),
    };
  }

  async list(user: AuthUser, filters: AuditFilters) {
    requireRole(user, "hr", "hiring_manager", "management");

    const days =
      filters.days === "all"
        ? null
        : Math.min(365, Math.max(1, Number(filters.days) || 7));
    const since =
      filters.from && DAY.test(filters.from)
        ? `${filters.from}T00:00:00.000Z`
        : days
          ? new Date(Date.now() - days * 86_400_000).toISOString()
          : null;
    const until = filters.to && DAY.test(filters.to) ? `${filters.to}T23:59:59.999Z` : null;
    const { rows, ctx } = await this.rows(user, since);
    const q = (filters.q ?? "").trim().toLowerCase();

    let events = rows.map((row) => this.describe(row, ctx));
    const userIds = new Map(events.map((e, i) => [e.id, rows[i].user_id]));

    if (until) events = events.filter((e) => e.created_at <= until);

    if (filters.actor === "ai") events = events.filter((e) => e.actor.is_ai);
    else if (filters.actor === "people")
      events = events.filter((e) => !e.actor.is_ai && e.actor.name !== "System");
    else if (filters.actor && filters.actor !== "all") {
      events = events.filter((e) => userIds.get(e.id) === filters.actor);
    }

    if (filters.category && filters.category !== "all")
      events = events.filter((e) => e.category === filters.category);
    if (filters.position_id)
      events = events.filter((e) => e.position?.id === filters.position_id);

    if (q) {
      events = events.filter((e) =>
        [
          e.label,
          e.detail,
          e.target ?? "",
          e.actor.name,
          e.event_id,
          e.position?.title ?? "",
          e.position?.reference ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
    }

    const actors = new Map<string, string>();

    for (const row of rows) {
      if (row.user_id)
        actors.set(
          row.user_id,
          ctx.users.get(row.user_id)?.full_name ?? "Former user",
        );
    }

    return {
      total: events.length,
      events: events.slice(0, 500),
      actors: [...actors.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      categories: Object.entries(CATEGORY_LABELS).map(([key, label]) => ({
        key,
        label,
      })),
    };
  }

  async exportCsv(user: AuthUser, filters: AuditFilters): Promise<string> {
    const { events } = await this.list(user, filters);
    const escape = (value: unknown) => {
      const text = String(value ?? "").replace(/^([=+\-@\t\r])/, "'$1");

      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [
      [
        "Event",
        "Time (UTC)",
        "Actor",
        "Role",
        "Action",
        "Target",
        "Detail",
        "Position",
      ].join(","),
      ...events.map((e) =>
        [
          e.event_id,
          e.created_at,
          e.actor.name,
          e.actor.role_label,
          e.label,
          e.detail,
          e.target ?? "",
          e.position?.reference ?? "",
        ]
          .map(escape)
          .join(","),
      ),
    ];

    await this.logExport(user, filters, events.length, "csv");

    return "﻿" + lines.join("\n");
  }

  private logExport(user: AuthUser, filters: AuditFilters, rows: number, format: string) {
    return this.audit.log(user.id, "audit_exported", "audit_log", null, {
      rows,
      format,
      filters: {
        q: filters.q ?? "",
        actor: filters.actor ?? "all",
        from: filters.from ?? null,
        to: filters.to ?? null,
        days: filters.days ?? "7",
      },
    });
  }

  /** Screen 34: the same records as a printable PDF. The export is logged as its own entry. */
  async exportPdf(user: AuthUser, filters: AuditFilters): Promise<Buffer> {
    const { events } = await this.list(user, filters);
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36 });
    const chunks: Buffer[] = [];

    doc.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

    doc.font("Helvetica-Bold").fontSize(17).text("Audit log");
    doc
      .font("Helvetica")
      .fontSize(9.5)
      .fillColor("#555")
      .text(
        `Exported ${new Date().toLocaleString("en-GB", { timeZone: "Europe/London" })}. ${events.length} entries${filters.q ? `, search "${filters.q}"` : ""}${filters.from ? `, from ${filters.from}` : ""}${filters.to ? ` to ${filters.to}` : ""}. Entries cannot be edited or deleted.`,
      );
    doc.moveDown(0.8).fillColor("#000");

    const cols = [
      { label: "When", w: 92 },
      { label: "Who", w: 120 },
      { label: "Action", w: 160 },
      { label: "Target", w: 70 },
      { label: "Detail", w: doc.page.width - 72 - 442 },
    ];
    const row = (values: string[], bold = false) => {
      if (doc.y > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      let x = 36;
      let h = 0;

      values.forEach((v, i) => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.8).text(v || "-", x, y, { width: cols[i].w - 6 });
        h = Math.max(h, doc.y - y);
        x += cols[i].w;
      });
      doc.y = y + h + 4;
      doc.moveTo(36, doc.y - 2).lineTo(doc.page.width - 36, doc.y - 2).strokeColor("#ddd").stroke();
    };

    row(cols.map((c) => c.label), true);
    for (const e of events) {
      row([
        new Date(e.created_at).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
        e.actor.name,
        e.label,
        e.target ?? "",
        e.detail,
      ]);
    }
    doc.end();

    await this.logExport(user, filters, events.length, "pdf");

    return done;
  }
}
