import { Injectable } from "@nestjs/common";
import {
  AccessService,
  ApplicationRow,
  PositionRow,
  RequirementRow,
} from "../common/access.service";
import {
  EvidenceService,
  ScoreSummary,
  Strength,
  StructuredProfile,
} from "./evidence.service";

export interface DocumentInfo {
  id: string;
  application_id: string;
  file_name: string;
  file_format: string | null;
  processing_status: string;
  attention_reason: string | null;
  ocr_confidence: number | null;
  uploaded_at: string;
  processed_at: string | null;
  page_count: number | null;
}

export interface ResultInfo {
  requirement_id: string;
  strength: Strength;
  quote: string | null;
  location: string | null;
  explanation: string | null;
  method: string | null;
}

export interface Snapshot {
  document: DocumentInfo | null;
  profile: {
    id: string;
    structured: StructuredProfile | null;
    skills: string[];
    years_experience: number | null;
    requirements_version: number;
    score_with_hidden: number | null;
    extraction_method: string | null;
  } | null;
  results: ResultInfo[];
  score: ScoreSummary | null;
  scan: { status: string; flagged: boolean; hidden_word_count: number } | null;
  needs_rescore: boolean;
}

/** Latest CV, profile, evidence and live score for each application. */
@Injectable()
export class ProfilesService {
  constructor(
    private readonly access: AccessService,
    private readonly evidence: EvidenceService,
  ) {}

  async requirementsFor(
    positions: PositionRow[],
  ): Promise<Map<string, RequirementRow[]>> {
    const result = new Map<string, RequirementRow[]>();

    for (const position of positions) {
      result.set(
        position.id,
        position.status === "approved"
          ? await this.access.getApprovedRequirements(position.id)
          : [],
      );
    }

    return result;
  }

  async snapshots(
    applications: ApplicationRow[],
    positions: PositionRow[],
    requirementsByPosition?: Map<string, RequirementRow[]>,
  ): Promise<Map<string, Snapshot>> {
    const positionMap = new Map(positions.map((p) => [p.id, p]));
    const admin = this.access.admin();

    const [requirements, documents] = await Promise.all([
      requirementsByPosition ?? this.requirementsFor(positions),
      this.access.selectIn<DocumentInfo>(
        applications.map((a) => a.id),
        (part) =>
          admin
            .from("cv_documents")
            .select(
              "id, application_id, file_name, file_format, processing_status, attention_reason, ocr_confidence, uploaded_at, processed_at, page_count",
            )
            .in("application_id", part) as never,
        "Unable to load CVs",
      ),
    ]);

    const latestDoc = new Map<string, DocumentInfo>();

    for (const doc of documents) {
      const current = latestDoc.get(doc.application_id);

      // Prefer the newest completed CV; otherwise the newest upload.
      const better =
        !current ||
        (doc.processing_status === "completed" &&
          current.processing_status !== "completed") ||
        (doc.processing_status === current.processing_status &&
          doc.uploaded_at > current.uploaded_at);

      if (better) latestDoc.set(doc.application_id, doc);
    }

    const docIds = [...latestDoc.values()].map((d) => d.id);

    const profilesPromise = this.access.selectIn<{
      id: string;
      cv_document_id: string;
      structured: StructuredProfile | null;
      skills: string[];
      years_experience: number | null;
      requirements_version: number;
      score_with_hidden: number | null;
      extraction_method: string | null;
      parsed_at: string;
    }>(
      docIds,
      (part) =>
        admin
          .from("parsed_profiles")
          .select(
            "id, cv_document_id, structured, skills, years_experience, requirements_version, score_with_hidden, extraction_method, parsed_at",
          )
          .in("cv_document_id", part) as never,
      "Unable to load profiles",
    );
    const scansPromise = this.access.selectIn<{
      cv_document_id: string;
      status: string;
      flagged: boolean;
      hidden_word_count: number;
    }>(
      docIds,
      (part) =>
        admin
          .from("cv_security_scans")
          .select("cv_document_id, status, flagged, hidden_word_count")
          .in("cv_document_id", part) as never,
      "Unable to load scans",
    );
    const [profiles, scans] = await Promise.all([
      profilesPromise,
      scansPromise,
    ]);

    const latestProfile = new Map<string, (typeof profiles)[number]>();

    for (const profile of profiles) {
      const current = latestProfile.get(profile.cv_document_id);

      if (!current || profile.parsed_at > current.parsed_at)
        latestProfile.set(profile.cv_document_id, profile);
    }

    const profileIds = [...latestProfile.values()].map((p) => p.id);

    const results = await this.access.selectIn<{
      parsed_profile_id: string;
      requirement_id: string;
      strength: string | null;
      evidence_status: string | null;
      quote: string | null;
      evidence: string | null;
      location: string | null;
      explanation: string | null;
      method: string | null;
    }>(
      profileIds,
      (part) =>
        admin
          .from("matching_results")
          .select(
            "parsed_profile_id, requirement_id, strength, evidence_status, quote, evidence, location, explanation, method",
          )
          .in("parsed_profile_id", part) as never,
      "Unable to load evidence",
    );

    const scanMap = new Map(scans.map((s) => [s.cv_document_id, s]));

    const isOutdated = (position: PositionRow | undefined, version: number) =>
      Boolean(position && position.status === "approved" && position.requirements_version > 0 && version !== position.requirements_version);
    const outdatedPositions = applications
      .filter((a) => {
        const document = latestDoc.get(a.id);
        const profile = document ? latestProfile.get(document.id) : undefined;

        return profile && isOutdated(positionMap.get(a.position_id), profile.requirements_version);
      })
      .map((a) => a.position_id);
    const oldLists = await this.access.selectIn<{ position_id: string; version: number; items: RequirementRow[] }>(
      [...new Set(outdatedPositions)],
      (part) => admin.from("requirement_versions").select("position_id, version, items").in("position_id", part) as never,
      "Unable to load earlier skills lists",
    );
    const oldList = new Map(oldLists.map((v) => [`${v.position_id}:${v.version}`, v.items]));

    const snapshots = new Map<string, Snapshot>();

    for (const application of applications) {
      const document = latestDoc.get(application.id) ?? null;
      const profile = document
        ? (latestProfile.get(document.id) ?? null)
        : null;
      const position = positionMap.get(application.position_id);
      const reqs = requirements.get(application.position_id) ?? [];
      const rows = profile
        ? results
            .filter((r) => r.parsed_profile_id === profile.id)
            .map((r) => ({
              requirement_id: r.requirement_id,
              strength: this.evidence.legacyStrength(r),
              quote: r.quote ?? r.evidence,
              location: r.location,
              explanation: r.explanation,
              method: r.method,
            }))
        : [];

      // HR-13: an outdated score is worked out with the list it was made with.
      const scoredWith =
        profile && isOutdated(position, profile.requirements_version)
          ? (oldList.get(`${application.position_id}:${profile.requirements_version}`) ?? reqs)
          : reqs;
      const hasResults =
        rows.length > 0 &&
        scoredWith.some((req) => rows.some((r) => r.requirement_id === req.id));
      const score =
        profile && reqs.length > 0 && hasResults
          ? this.evidence.score(
              scoredWith.map((r) => ({
                id: r.id,
                skill_name: r.skill_name,
                requirement_type: r.requirement_type,
                importance: r.importance,
                points: r.points,
              })),
              new Map(
                rows.map(
                  (r) => [r.requirement_id, r.strength] as [string, Strength],
                ),
              ),
            )
          : null;

      snapshots.set(application.id, {
        document,
        profile: profile
          ? {
              id: profile.id,
              structured: profile.structured,
              skills: Array.isArray(profile.skills) ? profile.skills : [],
              years_experience:
                profile.years_experience !== null
                  ? Number(profile.years_experience)
                  : null,
              requirements_version: profile.requirements_version,
              score_with_hidden:
                profile.score_with_hidden !== null
                  ? Number(profile.score_with_hidden)
                  : null,
              extraction_method: profile.extraction_method,
            }
          : null,
        results: rows,
        score,
        scan: document ? (scanMap.get(document.id) ?? null) : null,
        needs_rescore: Boolean(
          profile &&
          position &&
          position.status === "approved" &&
          position.requirements_version > 0 &&
          profile.requirements_version !== position.requirements_version,
        ),
      });
    }

    return snapshots;
  }
}
