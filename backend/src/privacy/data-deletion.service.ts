import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { AccessService } from '../common/access.service';

/**
 * Removes a candidate's application data: CV files, CV records, parsed
 * profile, matching scores, security flags and (through ON DELETE CASCADE)
 * stage history, interview packs, scores, summaries, decisions and
 * messages. Request records in data_requests are kept but anonymised.
 */
@Injectable()
export class DataDeletionService {
  constructor(private readonly access: AccessService) {}

  async deleteApplicationData(applicationId: string) {
    const admin = this.access.admin();

    const fail = (step: string): never => {
      throw new InternalServerErrorException(
        `Data deletion stopped at: ${step}. No further data was removed; retry the request.`,
      );
    };

    const { data: appRow, error: appLoadError } = await admin
      .from('applications')
      .select('candidate_record_id, intake_batch')
      .eq('id', applicationId)
      .maybeSingle();

    if (appLoadError) fail('loading the application');

    const candidateRecordId: string | null = appRow?.candidate_record_id ?? null;

    // Anonymise every request record linked to this application first.
    const { error: anonymiseError } = await admin
      .from('data_requests')
      .update({ candidate_id: null, notes: null })
      .eq('application_id', applicationId);

    if (anonymiseError) fail('anonymising request records');

    const cv = await this.deleteCvData(applicationId);

    const { error: applicationError } = await admin
      .from('applications')
      .delete()
      .eq('id', applicationId);

    if (applicationError) fail('deleting the application');

    await this.deleteBatchProof(appRow?.intake_batch ?? applicationId);

    // HireLens: candidates are records, not accounts. Remove the record
    // (name, email, phone) once no other application uses it.
    let candidateRecordDeleted = false;

    if (candidateRecordId) {
      const { count, error: countError } = await admin
        .from('applications')
        .select('id', { count: 'exact', head: true })
        .eq('candidate_record_id', candidateRecordId);

      if (countError) fail('checking other applications');

      if ((count ?? 0) === 0) {
        const { error: candidateError } = await admin
          .from('candidates')
          .delete()
          .eq('id', candidateRecordId);

        if (candidateError) fail('deleting the candidate record');

        candidateRecordDeleted = true;
      }
    }

    return {
      cv_files_deleted: cv.cv_files_deleted,
      cv_records_deleted: cv.cv_records_deleted,
      profiles_deleted: cv.profiles_deleted,
      candidate_record_deleted: candidateRecordDeleted,
    };
  }

  /** HR-11 proof files cover a batch, so they stay until its last CV is gone. */
  private async deleteBatchProof(batch: string) {
    const admin = this.access.admin();
    const { count, error } = await admin.from('applications').select('id', { count: 'exact', head: true }).eq('intake_batch', batch);

    if (error || (count ?? 0) > 0) return;

    const folder = `consent-proof/${batch}`;
    const { data: files } = await admin.storage.from('cv-documents').list(folder);

    if (!files?.length) return;

    const { error: removeError } = await admin.storage.from('cv-documents').remove(files.map(f => `${folder}/${f.name}`));

    if (removeError) {
      throw new InternalServerErrorException('Data deletion stopped at: deleting consent proof files. Retry the request.');
    }
  }

  /** Screen 30 step: the original CV file, the parsed profile and its scores. */
  async deleteCvData(applicationId: string) {
    const admin = this.access.admin();
    const fail = (step: string): never => {
      throw new InternalServerErrorException(
        `Data deletion stopped at: ${step}. No further data was removed; retry the request.`,
      );
    };

    const { data: documents, error: documentError } = await admin
      .from('cv_documents')
      .select('id, file_path')
      .eq('application_id', applicationId);

    if (documentError) fail('loading CV documents');

    const documentIds = (documents ?? []).map(d => d.id);
    const filePaths = (documents ?? [])
      .map(d => d.file_path)
      .filter((path): path is string => Boolean(path));

    let profileCount = 0;

    if (documentIds.length > 0) {
      const { data: profiles, error: profileError } = await admin
        .from('parsed_profiles')
        .select('id')
        .in('cv_document_id', documentIds);

      if (profileError) fail('loading parsed profiles');

      const profileIds = (profiles ?? []).map(p => p.id);
      profileCount = profileIds.length;

      if (profileIds.length > 0) {
        const { error: matchError } = await admin
          .from('matching_results')
          .delete()
          .in('parsed_profile_id', profileIds);

        if (matchError) fail('deleting matching scores');

        const { error: deleteProfileError } = await admin
          .from('parsed_profiles')
          .delete()
          .in('id', profileIds);

        if (deleteProfileError) fail('deleting parsed profiles');
      }

      const { error: flagError } = await admin
        .from('security_flags')
        .delete()
        .in('cv_document_id', documentIds);

      if (flagError) fail('deleting security flags');

      if (filePaths.length > 0) {
        const { error: storageError } = await admin.storage
          .from('cv-documents')
          .remove(filePaths);

        if (storageError) fail('deleting CV files from storage');
      }

      const { error: deleteDocumentError } = await admin
        .from('cv_documents')
        .delete()
        .in('id', documentIds);

      if (deleteDocumentError) fail('deleting CV records');
    }

    return { cv_files_deleted: filePaths.length, cv_records_deleted: documentIds.length, profiles_deleted: profileCount };
  }

  /** Screen 30 step: scorecards, notes, summaries and question packs. */
  async deleteInterviewData(applicationId: string) {
    const admin = this.access.admin();
    const { data: evaluations } = await admin.from('interview_evaluations').select('id').eq('application_id', applicationId);
    const ids = (evaluations ?? []).map(e => e.id as string);

    if (ids.length) {
      await admin.from('interview_scores').delete().in('evaluation_id', ids);
      await admin.from('interview_summaries').delete().in('evaluation_id', ids);
      await admin.from('interview_evaluations').delete().in('id', ids);
    }

    await admin.from('interview_scorecard_drafts').delete().eq('application_id', applicationId);

    const { data: packs } = await admin.from('interview_question_packs').select('id').eq('application_id', applicationId);
    const packIds = (packs ?? []).map(p => p.id as string);

    if (packIds.length) {
      await admin.from('interview_questions').delete().in('pack_id', packIds);
      await admin.from('interview_question_packs').delete().in('id', packIds);
    }

    return { evaluations_deleted: ids.length };
  }
}
