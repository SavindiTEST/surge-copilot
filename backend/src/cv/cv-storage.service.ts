import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';

import { randomUUID } from 'crypto';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class CvStorageService {
  constructor(
    private readonly supabaseService: SupabaseService,
  ) {}

  async saveCv(
    applicationId: string,
    file: Express.Multer.File,
    user: any,
    token: string,
  ) {
    if (user.role !== 'candidate') {
      throw new ForbiddenException(
        'Only candidates can upload CVs',
      );
    }

    if (!file || !file.buffer || !file.size) {
      throw new BadRequestException(
        'CV file is required',
      );
    }

    if (file.size > 10 * 1024 * 1024) {
      throw new BadRequestException(
        'Maximum file size is 10 MB',
      );
    }

    const supabase =
      this.supabaseService.getClient(token);

    const { data: application, error } =
      await supabase
        .from('applications')
        .select('id, candidate_id, ai_consent')
        .eq('id', applicationId)
        .eq('candidate_id', user.id)
        .single();

    if (error || !application) {
      throw new ForbiddenException(
        'Application not found or access denied',
      );
    }

    if (!application.ai_consent) {
      throw new ForbiddenException(
        'AI consent is required',
      );
    }

    const fileName = file.originalname.toLowerCase();
    const isPdf = fileName.endsWith('.pdf');
    const isDocx = fileName.endsWith('.docx');

    if (!isPdf && !isDocx) {
      throw new BadRequestException(
        'Only PDF and DOCX files are supported',
      );
    }

    if (
      isPdf &&
      file.buffer.subarray(0, 5).toString() !== '%PDF-'
    ) {
      throw new BadRequestException(
        'Invalid PDF file',
      );
    }

    if (
      isDocx &&
      file.buffer.subarray(0, 4).toString('hex')
        !== '504b0304'
    ) {
      throw new BadRequestException(
        'Invalid DOCX file',
      );
    }

    const extension = isPdf ? 'pdf' : 'docx';

    const contentType = isPdf
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    const filePath =
      `${user.id}/${randomUUID()}.${extension}`;

    const { error: uploadError } =
      await supabase.storage
        .from('cv-documents')
        .upload(filePath, file.buffer, {
          contentType,
          upsert: false,
        });

    if (uploadError) {
      throw new InternalServerErrorException(
        'Unable to upload CV to storage',
      );
    }

    const { data: document, error: documentError } =
      await supabase
        .from('cv_documents')
        .insert({
          application_id: applicationId,
          file_name: file.originalname,
          file_path: filePath,
          file_type: contentType,
          processing_status: 'pending',
        })
        .select()
        .single();

    if (documentError) {
      throw new InternalServerErrorException(
        'File uploaded but database registration failed',
      );
    }

    return document;
  }
}