// CAN-02: AI-use notice shown to candidates at the point of application.
// Change NOTICE_VERSION whenever the wording changes; every application
// records which version the candidate acknowledged.

export const NOTICE_VERSION = '2026-12-v1';

export function retentionMonths(): number {
  const value = Number(process.env.DATA_RETENTION_MONTHS || 12);

  return Number.isInteger(value) && value >= 1 && value <= 36 ? value : 12;
}

export function getNotice() {
  const months = retentionMonths();

  return {
    version: NOTICE_VERSION,
    retention_months: months,
    title: 'How we use AI and your data',
    points: [
      'If you give consent, AI-assisted tools read your CV to extract skills, education, experience and certifications, and compare them with the approved job requirements.',
      'The system ranks candidates by recorded evidence only. It never shortlists, rejects or hires anyone. Every decision is made by a person.',
      'During screening your name and personal details are hidden from recruiters and are not sent to the AI.',
      'Hidden or manipulative text in CVs is detected and flagged for a person to review.',
      `Your application data (CV, extracted profile, scores and interview records) is kept for ${months} months after you apply and is then deleted automatically.`,
      'At any time you can request a copy of your data, ask for it to be deleted, or withdraw your consent by replying to HR. If you withdraw consent your CV is removed from ranking immediately.',
    ],
  };
}
