# Database Documentation

## AI-Assisted Hiring Copilot - Sprint 1.1

## Database Technology

The application uses Supabase PostgreSQL, Supabase Authentication and private Supabase Storage.

## Database Tables

| Table | Purpose |
|---|---|
| profiles | User profiles and roles |
| positions | Job positions and approval status |
| job_requirements | Approved and proposed requirements |
| applications | Candidate applications and AI consent |
| cv_documents | CV metadata and processing status |
| parsed_profiles | Structured CV information |
| matching_results | Requirement matching and evidence |
| security_flags | Suspicious document content |
| audit_logs | System activity and accountability |

## Security

- Row Level Security is enabled on all nine tables.
- Role-based access control is implemented.
- Anonymous direct table access is restricted.
- Unnecessary TRUNCATE, TRIGGER and REFERENCES privileges are revoked.
- Sensitive operations use controlled database functions.
- Candidate consent is required for AI-assisted CV processing.
- Final shortlisting decisions remain under human control.

## Storage

The private cv-documents bucket stores candidate CVs.

- Maximum file size: 10 MB.
- Supported application formats: PDF and DOCX.
- Candidate-specific storage paths.
- Restricted storage access.

## Database Functions

Database functions support requirement approval,
blind screening, candidate profile retrieval,
matching results, security flags, application
status updates and controlled evidence summaries.

## Audit Logging

Important application activities are recorded,
including position creation, requirement approval,
application submission, CV processing and
application status changes.

## Testing

Manual testing covered authentication, consent,
role-based access, blind screening, database
permissions and application regression testing.

## Configuration

Database credentials are stored in backend/.env.
A placeholder template is available in
backend/.env.example.

Real credentials must never be committed.

## Known Limitations

- Complete executable schema export is outstanding.
- Recreating the database requires additional setup.
- Hidden-text detection is a prototype.
- DOCX hidden-text detection is limited.
- AI-generated evidence requires human verification.
- Production privacy and security require further validation.
- External AI CV extraction is restricted to approved fictional test data during prototype testing.

## Status

The existing Supabase database is operational
and supports the Sprint 1.1 local prototype.
