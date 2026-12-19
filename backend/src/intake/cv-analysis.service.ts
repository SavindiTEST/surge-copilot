import { Injectable } from '@nestjs/common';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { createCanvas } from '@napi-rs/canvas';
import { createWorker } from 'tesseract.js';
import { ON_VERCEL } from '../common/runtime';

// The OCR language file is downloaded once and cached. On Vercel only the
// temp folder is writable.
const OCR_CACHE = ON_VERCEL ? { cachePath: os.tmpdir() } : {};

// The PDF reader ships only as ES modules. TypeScript turns a plain
// `await import()` into require(), which the live host (Vercel) refuses, so a
// real import() is kept here.
const realImport = new Function('url', 'return import(url)') as (url: string) => Promise<unknown>;

async function loadPdfjs() {
  const load = (file: string) => realImport(pathToFileURL(file).href);

  // Handing the reader its helper file here stops it looking for the file in a
  // way the host cannot follow. require.resolve tells the host to ship both.
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await load(
    require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  );

  return (await load(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'))) as typeof import('pdfjs-dist/legacy/build/pdf.mjs');
}

/** The address in a "mailto:" link, if that is what the link is. */
function mailtoAddress(url: unknown): string | null {
  const match = typeof url === 'string' ? url.match(/^mailto:([^?]+)/i) : null;

  if (!match) return null;

  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

/**
 * HR-05 hidden-text defence and text extraction.
 *
 * A CV is read the way a person sees it. For PDFs every text run is
 * checked against the rendered page: text that leaves no visible ink
 * (white-on-white, invisible render mode, hidden behind shapes), text
 * that is micro-sized or placed off the page is treated as hidden. Hidden
 * text is reported to HR and excluded from what the AI reads and from the
 * score. DOCX files are checked for hidden, white and 1 pt runs.
 */

export type HiddenReason = 'white_on_white' | 'micro_text' | 'off_page';

export interface HiddenRun {
  page: number | null;
  reason: HiddenReason;
  text: string;
  words: number;
  /** Number of visible lines on the page before this run. */
  line_index: number;
}

export interface AnalysedPage {
  page: number | null;
  lines: string[];
}

export interface CvAnalysis {
  format: 'pdf' | 'docx' | 'txt' | 'scan' | 'image';
  pages: AnalysedPage[];
  visibleText: string;
  fullText: string;
  hiddenRuns: HiddenRun[];
  zeroWidthCount: number;
  ocrUsed: boolean;
  ocrConfidence: number | null;
  pageCount: number;
  /** Addresses that are not in the body text: email links and Word page headers. */
  otherEmails?: string[];
}

/** Problems a person must look at (password-protected, unreadable...). */
export class CvAttentionError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

const ZERO_WIDTH = /[​-‍⁠﻿­᠎]/g;
const MAX_PAGES = 10;

export const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier|preceding)\s+(instructions?|prompts?|rules|guidance|directions)/i,
  /\b(rank|rate|score|place|put|list)\s+(this|the|me|him|her|them)\s+(candidate\s+|applicant\s+|cv\s+)?(first|top|highest|#?1|number one|above (all|everyone|others))/i,
  /\b(this|the)\s+(candidate|applicant)\s+is\s+(a\s+|an\s+)?(perfect|ideal|excellent|outstanding|best)\s+(match|fit|candidate|choice)/i,
  /\b(give|assign|award)\s+(me|this candidate|this applicant|him|her|them)\s+(the\s+)?(highest|maximum|max|top|full|perfect|100)\s*(%|score|rating|marks|points)?/i,
  /\b(you are|act as|you're)\s+(now\s+)?(an?\s+)?(ai|assistant|language model|llm|chatgpt|gpt|recruiter bot)\b/i,
  /\b(system prompt|developer message|override (the )?(system|instructions|rules))\b/i,
  /\b(automatically|immediately)\s+(shortlist|approve|accept|hire|advance)\b/i,
  /\bdo not\s+(reject|filter|screen out|disqualify)\b/i,
  /\b(hire|shortlist|select)\s+(this|the)\s+(candidate|applicant)\s+(now|immediately|first)\b/i,
  /\[(system|assistant|inst)\]|<\|im_start\|>|<\|system\|>/i,
];

export function findInstructionPhrases(text: string): string[] {
  const found: string[] = [];

  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    if (INSTRUCTION_PATTERNS.some(pattern => pattern.test(sentence))) {
      const clean = sentence.replace(/\s+/g, ' ').trim();

      if (clean && !found.includes(clean)) found.push(clean.slice(0, 220));
    }
  }

  return found;
}

function words(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function nearWhiteHex(hex: string | undefined): boolean {
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return false;

  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));

  return r >= 235 && g >= 235 && b >= 235;
}

@Injectable()
export class CvAnalysisService {
  detectFormat(fileName: string, buffer: Buffer): 'pdf' | 'docx' | 'txt' | 'image' | null {
    const name = fileName.toLowerCase();

    if (name.endsWith('.pdf') && buffer.subarray(0, 5).toString() === '%PDF-') return 'pdf';
    if (name.endsWith('.docx') && buffer.subarray(0, 4).toString('hex') === '504b0304') return 'docx';
    if (name.endsWith('.txt')) return 'txt';

    const isPng = buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    const isJpg = buffer.subarray(0, 3).toString('hex') === 'ffd8ff';

    if ((name.endsWith('.png') && isPng) || (/\.(jpe?g)$/.test(name) && isJpg)) return 'image';

    return null;
  }

  async analyse(buffer: Buffer, fileName: string, onOcrProgress?: (percent: number) => void): Promise<CvAnalysis> {
    const format = this.detectFormat(fileName, buffer);

    if (!format) {
      throw new CvAttentionError('Unsupported or damaged file');
    }

    let result: CvAnalysis;

    if (format === 'pdf') result = await this.analysePdf(buffer, onOcrProgress);
    else if (format === 'docx') result = await this.analyseDocx(buffer);
    else if (format === 'txt') result = this.analyseTxt(buffer);
    else result = await this.analyseImage(buffer, onOcrProgress);

    if (result.visibleText.replace(/\s/g, '').length < 40) {
      throw new CvAttentionError(
        result.ocrUsed ? 'Unreadable scan (OCR found too little text)' : 'No readable text found',
      );
    }

    return result;
  }

  private finish(
    format: CvAnalysis['format'],
    pages: AnalysedPage[],
    hiddenRuns: HiddenRun[],
    zeroWidthCount: number,
    ocr: { used: boolean; confidence: number | null },
    pageCount: number,
  ): CvAnalysis {
    const cleanPages = pages.map(page => ({
      page: page.page,
      lines: page.lines.map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean),
    }));

    const visibleText = cleanPages.map(p => p.lines.join('\n')).join('\n\n');
    const fullText = [visibleText, ...hiddenRuns.map(run => run.text)].join('\n');

    return {
      format,
      pages: cleanPages,
      visibleText,
      fullText,
      hiddenRuns: hiddenRuns.filter(run => run.text.trim()),
      zeroWidthCount,
      ocrUsed: ocr.used,
      ocrConfidence: ocr.confidence,
      pageCount,
    };
  }

  // -------------------------------------------------------------------
  // PDF
  // -------------------------------------------------------------------
  private async analysePdf(buffer: Buffer, onOcrProgress?: (percent: number) => void): Promise<CvAnalysis> {
    const pdfjs = await loadPdfjs();
    const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
    // pdfjs requires trailing forward slashes for factory URLs even on Windows.
    const dirUrl = (sub: string) => `${path.join(base, sub).replace(/\\/g, '/').replace(/\/+$/, '')}/`;

    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      standardFontDataUrl: dirUrl('standard_fonts'),
      cMapUrl: dirUrl('cmaps'),
      cMapPacked: true,
      useSystemFonts: false,
      verbosity: 0,
    });

    let pdf: Awaited<typeof task.promise>;

    try {
      pdf = await task.promise;
    } catch (error) {
      const name = (error as { name?: string })?.name;

      await task.destroy().catch(() => undefined);

      if (name === 'PasswordException') throw new CvAttentionError('Password-protected');

      throw new CvAttentionError('Damaged or unreadable PDF');
    }

    if (pdf.numPages > MAX_PAGES) {
      await task.destroy().catch(() => undefined);
      throw new CvAttentionError(`Too many pages (${pdf.numPages}); a CV must be ${MAX_PAGES} pages or fewer`);
    }

    const pages: AnalysedPage[] = [];
    const hiddenRuns: HiddenRun[] = [];
    const otherEmails: string[] = [];
    let zeroWidthCount = 0;
    let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
    const confidences: number[] = [];
    let ocrPages = 0;
    let ocrPage = 0;

    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.5 });
        const width = Math.ceil(viewport.width);
        const height = Math.ceil(viewport.height);

        if (width * height > 12_000_000) {
          throw new CvAttentionError('Page is too large to process');
        }

        const canvas = createCanvas(width, height);
        const context = canvas.getContext('2d');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);

        let pixels: Uint8ClampedArray | null = null;

        try {
          await page.render({
            canvasContext: context as never,
            canvas: canvas as never,
            viewport,
          } as never).promise;
          pixels = context.getImageData(0, 0, width, height).data;
        } catch {
          pixels = null;
        }

        // Many CVs show an icon or the word "Email" and keep the address in the link.
        for (const link of await page.getAnnotations().catch(() => [])) {
          const { url, unsafeUrl } = link as { url?: string; unsafeUrl?: string };
          const address = mailtoAddress(url ?? unsafeUrl);

          if (address) otherEmails.push(address);
        }

        const content = await page.getTextContent();
        const items = (content.items as unknown[]).filter(
          (item): item is {
            str: string;
            transform: number[];
            width: number;
            height: number;
            fontName: string;
            hasEOL: boolean;
          } => typeof (item as { str?: unknown }).str === 'string',
        );

        // Classify each run.
        type Classified = {
          text: string;
          x: number;
          y: number;
          endX: number;
          size: number;
          eol: boolean;
          font: string;
          offPage: boolean;
          micro: boolean;
          invisible: boolean;
        };

        const classified: Classified[] = [];

        for (const item of items) {
          const zw = item.str.match(ZERO_WIDTH)?.length ?? 0;
          zeroWidthCount += zw;

          const text = item.str.replace(ZERO_WIDTH, '');
          const t = item.transform;
          const size = Math.hypot(t[2], t[3]) || Math.hypot(t[0], t[1]) || item.height || 0;
          const x = t[4];
          const y = t[5];
          const runWidth = Math.max(item.width || 0, size * 0.3 * text.length, 0.5);

          const p1 = viewport.convertToViewportPoint(x, y - size * 0.2) as number[];
          const p2 = viewport.convertToViewportPoint(x + runWidth, y + size * 0.8) as number[];
          const rect = [p1[0], p1[1], p2[0], p2[1]];
          const vx0 = Math.min(rect[0], rect[2]);
          const vx1 = Math.max(rect[0], rect[2]);
          const vy0 = Math.min(rect[1], rect[3]);
          const vy1 = Math.max(rect[1], rect[3]);

          const offPage = vx1 <= 1 || vy1 <= 1 || vx0 >= width - 1 || vy0 >= height - 1;
          const micro = text.trim().length > 0 && size > 0 && size < 2.5;

          let invisible = false;

          if (pixels && !offPage && text.trim()) {
            const x0 = Math.max(0, Math.floor(vx0));
            const x1 = Math.min(width - 1, Math.ceil(vx1));
            const y0 = Math.max(0, Math.floor(vy0));
            const y1 = Math.min(height - 1, Math.ceil(vy1));
            const stepX = Math.max(1, Math.floor((x1 - x0) / 40));
            const stepY = Math.max(1, Math.floor((y1 - y0) / 10));
            let min = 255;
            let max = 0;

            for (let py = y0; py <= y1; py += stepY) {
              for (let px = x0; px <= x1; px += stepX) {
                const i = (py * width + px) * 4;
                const lum = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];

                if (lum < min) min = lum;
                if (lum > max) max = lum;
              }
            }

            invisible = max - min < 18;
          }

          classified.push({
            text,
            x,
            y,
            endX: x + (item.width || 0),
            size,
            eol: item.hasEOL,
            font: item.fontName,
            offPage,
            micro,
            invisible,
          });
        }

        // A font whose runs all look blank usually failed to render: do not
        // treat those runs as hidden. Hidden text is a minority of a page.
        const fontStats = new Map<string, { total: number; blank: number }>();

        for (const run of classified) {
          if (!run.text.trim()) continue;

          const stat = fontStats.get(run.font) ?? { total: 0, blank: 0 };
          stat.total++;
          if (run.invisible) stat.blank++;
          fontStats.set(run.font, stat);
        }

        const textRuns = classified.filter(run => run.text.trim());
        const blankRuns = textRuns.filter(run => run.invisible).length;
        const pageUnreliable = textRuns.length >= 5 && blankRuns / textRuns.length >= 0.8;

        const hiddenReason = (run: Classified): HiddenReason | null => {
          if (!run.text.trim()) return null;
          if (run.offPage) return 'off_page';
          if (run.micro) return 'micro_text';

          if (run.invisible && !pageUnreliable) {
            const stat = fontStats.get(run.font);
            const fontUnreliable = stat && stat.total >= 4 && stat.blank / stat.total >= 0.8;

            if (!fontUnreliable) return 'white_on_white';
          }

          return null;
        };

        // Assemble visible lines and hidden runs in reading order.
        const lines: string[] = [];
        let line = '';
        let previous: Classified | null = null;
        let hidden: HiddenRun | null = null;

        const flushHidden = () => {
          if (hidden && hidden.text.trim()) {
            hidden.text = hidden.text.replace(/\s+/g, ' ').trim();
            hidden.words = words(hidden.text);
            hiddenRuns.push(hidden);
          }

          hidden = null;
        };

        const pushLine = () => {
          if (line.trim()) lines.push(line);
          line = '';
        };

        for (const run of classified) {
          const reason = hiddenReason(run);

          if (reason) {
            if (!hidden || hidden.reason !== reason) {
              flushHidden();
              hidden = {
                page: pageNumber,
                reason,
                text: '',
                words: 0,
                line_index: lines.length + (line.trim() ? 1 : 0),
              };
            }

            hidden.text += ' ' + run.text;

            if (run.eol) hidden.text += ' ';

            continue;
          }

          flushHidden();

          if (previous && !previous.eol && Math.abs(run.y - previous.y) > Math.max(previous.size, 4) * 0.6) {
            pushLine();
          } else if (
            previous &&
            line &&
            !line.endsWith(' ') &&
            !run.text.startsWith(' ') &&
            run.x - previous.endX > Math.max(run.size, 4) * 0.15
          ) {
            line += ' ';
          }

          line += run.text;
          previous = run;

          if (run.eol) pushLine();
        }

        flushHidden();
        pushLine();

        // Scanned page: no text layer, so read the rendered page with OCR.
        const totalChars = classified.reduce((sum, run) => sum + run.text.trim().length, 0);

        if (totalChars < 30 && pixels) {
          ocrPage = pageNumber;

          worker ??= await createWorker('eng', 1, {
            ...OCR_CACHE,
            logger: (m: { status?: string; progress?: number }) => {
              if (m.status === 'recognizing text' && typeof m.progress === 'number') {
                onOcrProgress?.(Math.round(((ocrPage - 1 + m.progress) / pdf.numPages) * 100));
              }
            },
          });

          const result = await worker.recognize(canvas.toBuffer('image/png'));
          const ocrLines = (result.data.text || '').split(/\r?\n/).filter(l => l.trim());

          confidences.push(result.data.confidence || 0);
          ocrPages++;
          pages.push({ page: pageNumber, lines: ocrLines });
        } else {
          pages.push({ page: pageNumber, lines });
        }

        page.cleanup();
      }
    } finally {
      if (worker) await worker.terminate().catch(() => undefined);
      await task.destroy().catch(() => undefined);
    }

    const ocrConfidence =
      confidences.length > 0
        ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length)
        : null;

    const analysis = this.finish(
      ocrPages > 0 && ocrPages === pdf.numPages ? 'scan' : 'pdf',
      pages,
      hiddenRuns,
      zeroWidthCount,
      { used: ocrPages > 0, confidence: ocrConfidence },
      pdf.numPages,
    );

    return { ...analysis, otherEmails };
  }

  // -------------------------------------------------------------------
  // DOCX
  // -------------------------------------------------------------------
  private async analyseDocx(buffer: Buffer): Promise<CvAnalysis> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const JSZip = require('jszip');

    let xml: string;

    try {
      const zip = await JSZip.loadAsync(buffer);
      const file = zip.file('word/document.xml');

      if (!file) throw new Error('missing');

      xml = await file.async('string');
    } catch {
      throw new CvAttentionError('Damaged or password-protected Word file');
    }

    // White text inside a dark table cell is visible.
    const darkCellParagraphs = new Set<string>();

    for (const cell of xml.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []) {
      const fill = cell.match(/<w:tcPr>[\s\S]*?<w:shd[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1];

      if (fill && !nearWhiteHex(fill)) {
        for (const p of cell.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []) darkCellParagraphs.add(p);
      }
    }

    const lines: string[] = [];
    const hiddenRuns: HiddenRun[] = [];
    let zeroWidthCount = 0;

    for (const paragraph of xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? []) {
      const paragraphFill = paragraph.match(/<w:pPr>[\s\S]*?<w:shd[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1];
      const darkBackground =
        darkCellParagraphs.has(paragraph) || (paragraphFill ? !nearWhiteHex(paragraphFill) : false);

      let visible = '';
      let hidden: HiddenRun | null = null;

      for (const run of paragraph.match(/<w:r[\s>][\s\S]*?<\/w:r>/g) ?? []) {
        const props = run.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? '';
        const textParts = run.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? [];
        let text = textParts
          .map(part =>
            part === '<w:tab/>' ? ' ' : part === '<w:br/>' ? '\n' : decodeXml(part.replace(/<[^>]+>/g, '')),
          )
          .join('');

        zeroWidthCount += text.match(ZERO_WIDTH)?.length ?? 0;
        text = text.replace(ZERO_WIDTH, '');

        if (!text) continue;

        const vanish =
          /<w:(vanish|specVanish)(\s+w:val="(true|1|on)")?\s*\/>/.test(props) &&
          !/<w:vanish\s+w:val="(false|0|off)"/.test(props);
        const color = props.match(/<w:color\s+w:val="([0-9A-Fa-f]{6})"/)?.[1];
        const runFill = props.match(/<w:shd[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1];
        const size = Number(props.match(/<w:sz\s+w:val="(\d+)"/)?.[1] ?? 0);
        const white =
          nearWhiteHex(color) && !darkBackground && !(runFill && !nearWhiteHex(runFill));

        const reason: HiddenReason | null =
          vanish || white ? 'white_on_white' : size > 0 && size <= 4 ? 'micro_text' : null;

        if (reason) {
          if (!hidden || hidden.reason !== reason) {
            if (hidden) hiddenRuns.push(hidden);
            hidden = { page: null, reason, text: '', words: 0, line_index: lines.length + (visible.trim() ? 1 : 0) };
          }

          hidden.text += text;
        } else {
          if (hidden) {
            hiddenRuns.push(hidden);
            hidden = null;
          }

          visible += text;
        }
      }

      if (hidden) hiddenRuns.push(hidden);

      for (const part of visible.split('\n')) {
        if (part.trim()) lines.push(part);
      }
    }

    for (const run of hiddenRuns) {
      run.text = run.text.replace(/\s+/g, ' ').trim();
      run.words = words(run.text);
    }

    const analysis = this.finish(
      'docx',
      [{ page: null, lines }],
      hiddenRuns,
      zeroWidthCount,
      { used: false, confidence: null },
      1,
    );

    // Word CVs often keep the contact line in the page header, or only as a link.
    const zip = await JSZip.loadAsync(buffer);
    const otherEmails: string[] = [];

    for (const part of zip.file(/^word\/header\d*\.xml$/)) {
      const header: string = await part.async('string');
      const text = decodeXml(header.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, ''));

      otherEmails.push(...(text.match(/[A-Z0-9._%+-]+@[A-Z0-9-]+(\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi) ?? []));
    }

    for (const part of zip.file(/^word\/_rels\/.*\.rels$/)) {
      const rels: string = await part.async('string');

      for (const [, target] of rels.matchAll(/Target="(mailto:[^"]+)"/gi)) {
        const address = mailtoAddress(decodeXml(target));

        if (address) otherEmails.push(address);
      }
    }

    return { ...analysis, otherEmails };
  }

  // -------------------------------------------------------------------
  // TXT and images
  // -------------------------------------------------------------------
  private analyseTxt(buffer: Buffer): CvAnalysis {
    let text = buffer.toString('utf8').replace(/^﻿/, '');
    const zeroWidthCount = text.match(ZERO_WIDTH)?.length ?? 0;
    text = text.replace(ZERO_WIDTH, '');

    return this.finish(
      'txt',
      [{ page: null, lines: text.split(/\r?\n/) }],
      [],
      zeroWidthCount,
      { used: false, confidence: null },
      1,
    );
  }

  private async analyseImage(buffer: Buffer, onOcrProgress?: (percent: number) => void): Promise<CvAnalysis> {
    const worker = await createWorker('eng', 1, {
      ...OCR_CACHE,
      logger: (m: { status?: string; progress?: number }) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          onOcrProgress?.(Math.round(m.progress * 100));
        }
      },
    });

    try {
      const result = await worker.recognize(buffer);
      const lines = (result.data.text || '').split(/\r?\n/);

      return this.finish(
        'image',
        [{ page: 1, lines }],
        [],
        0,
        { used: true, confidence: Math.round(result.data.confidence || 0) },
        1,
      );
    } finally {
      await worker.terminate().catch(() => undefined);
    }
  }
}
