
import {
  Injectable,
  BadRequestException,
} from '@nestjs/common';

import * as mammoth from 'mammoth';
import { createWorker } from 'tesseract.js';
import { createCanvas } from '@napi-rs/canvas';

@Injectable()
export class CvParserService {
  private readonly supportedSkills = [
    'JavaScript',
    'TypeScript',
    'React',
    'Angular',
    'NestJS',
    'Node.js',
    'HTML',
    'CSS',
    'SQL',
    'Python',
    'Java',
    'Git',
    'PostgreSQL',
    'Supabase',
    'Docker',
    'AWS',
    'MongoDB',
    'Express',
    'REST API',
    'Communication',
  ];

  parseCv(text: string) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new BadRequestException(
        'CV text is required',
      );
    }

    const suspiciousPatterns = [
      /ignore (all |any )?(previous|prior) instructions/i,
      /rank me first/i,
      /give me (the )?highest score/i,
      /override (the )?system/i,
      /automatically shortlist/i,
    ];

    const suspiciousContent =
      suspiciousPatterns.some((pattern) =>
        pattern.test(text),
      );

    const cleanedText = text
      .split(/\r?\n/)
      .filter(
        (line) =>
          !suspiciousPatterns.some((pattern) =>
            pattern.test(line),
          ),
      )
      .join('\n');

    const detectedSkills =
      this.supportedSkills.filter((skill) => {
        const escaped = skill.replace(
          /[.*+?^${}()|[\]\\]/g,
          '\\$&',
        );

        const pattern = new RegExp(
          `\\b${escaped}\\b`,
          'i',
        );

        return pattern.test(cleanedText);
      });

    return {
      status: 'Processed',
      extractedSkills: detectedSkills,
      wordCount: cleanedText.trim()
        ? cleanedText.trim().split(/\s+/).length
        : 0,
      suspiciousContent,
      requiresHumanReview: true,
      processingMethod: 'Keyword extraction',
    };
  }

  async extractDocument(file: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new BadRequestException(
        'CV file is required',
      );
    }

    if (file.size > 10 * 1024 * 1024) {
      throw new BadRequestException(
        'Maximum file size is 10 MB',
      );
    }

    const fileName = file.originalname.toLowerCase();

    if (fileName.endsWith('.docx')) {
      const result = await mammoth.extractRawText({
        buffer: file.buffer,
      });

      return {
        text: result.value,
        ocrRequired: false,
        hiddenTextSuspected: false,
        hiddenTextCheck: 'not_supported_for_docx',
        processingMethod: 'DOCX text extraction',
      };
    }

    if (fileName.endsWith('.pdf')) {
      if (
        file.buffer.subarray(0, 5).toString() !== '%PDF-'
      ) {
        throw new BadRequestException(
          'Invalid PDF file',
        );
      }

      return this.extractPdf(file.buffer);
    }

    throw new BadRequestException(
      'Only PDF and DOCX files are supported',
    );
  }

  private async extractPdf(buffer: Buffer) {
    const pdfjs = await import(
      'pdfjs-dist/legacy/build/pdf.mjs'
    );

    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer),
    });

    const pdf = await task.promise;

    let text = '';
    let ocrRequired = false;
    let hiddenTextSuspected = false;
    let worker: Awaited<
      ReturnType<typeof createWorker>
    > | undefined;

    try {
      if (pdf.numPages > 10) {
        throw new BadRequestException(
          'CV must not exceed 10 pages',
        );
      }

      for (
        let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++
      ) {
        const page = await pdf.getPage(pageNumber);

        const content = await page.getTextContent();

        const operators = await page.getOperatorList();

        const invisibleTextMode =
          operators.fnArray.some(
            (operation, index) =>
              operation ===
                pdfjs.OPS.setTextRenderingMode &&
              [3, 7].includes(
                operators.argsArray[index]?.[0],
              ),
          );

        const whiteFillDetected = operators.fnArray.some(
          (operation, index) => {
            if (operation !== pdfjs.OPS.setFillRGBColor) {
              return false;
            }

            const args = operators.argsArray[index] || [];

            return (
              String(args[0]).toLowerCase() === '#ffffff' ||
              String(args[0]).toLowerCase() === '#fff' ||
              (
                args.length === 3 &&
                args.every((value: number) => value >= 250)
              )
            );
          },
        );

        if (invisibleTextMode || whiteFillDetected) {
          hiddenTextSuspected = true;
        } 

        const pageText = content.items
        .map((item: any) =>
          (item.str || '') + (item.hasEOL ? '\n' : ' ')
        )
        .join('');

        if (
          pageText.trim().length < 30 ||
          invisibleTextMode ||
          whiteFillDetected
        ) {
          ocrRequired = true;

          if (!worker) {
            worker = await createWorker('eng');
          }

          const viewport = page.getViewport({
            scale: 1.5,
          });

          const width = Math.ceil(viewport.width);
          const height = Math.ceil(viewport.height);

          if (width * height > 12000000) {
            throw new BadRequestException(
              'PDF page is too large to process',
            );
          }

          const canvas = createCanvas(width, height);

          const context = canvas.getContext('2d');

          await page.render({
            canvasContext: context as any,
            canvas: canvas as any,
            viewport,
          }).promise;

          const result = await worker.recognize(
            canvas.toBuffer('image/png'),
          );

          text += result.data.text + '\n';
        } else {
          text += pageText + '\n';
        }

        page.cleanup();
      }

      return {
        text: text.trim(),
        ocrRequired,
        hiddenTextSuspected,
        hiddenTextCheck: 'basic_pdf_rendering_mode',
        processingMethod: ocrRequired
          ? 'PDF extraction and OCR'
          : 'PDF text extraction',
      };
    } finally {
      try {
        if (worker) {
          await worker.terminate();
        }
      } finally {
        await task.destroy();
      }
    }
  }
}