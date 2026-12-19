import PDFDocument from 'pdfkit';
import { CvAnalysisService } from './cv-analysis.service';

/**
 * Makes a one-line PDF in memory and reads it the way a real CV is read, so a
 * server that cannot open PDFs shows up without uploading anything.
 */
let pending: Promise<{ ok: boolean; reason?: string }> | undefined;

function samplePdf(): Promise<Buffer> {
  return new Promise(resolve => {
    const doc = new PDFDocument();
    const parts: Buffer[] = [];

    doc.on('data', (part: Buffer) => parts.push(part));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.text('CV reader check: this line is long enough to count as text. check@example.com');
    doc.end();
  });
}

async function run() {
  try {
    const { visibleText } = await new CvAnalysisService().analyse(await samplePdf(), 'check.pdf');

    return visibleText.includes('check@example.com') ? { ok: true } : { ok: false, reason: 'text not found' };
  } catch (error) {
    const { code, name } = error as { code?: string; name?: string };

    return { ok: false, reason: code ?? name ?? 'unknown error' };
  }
}

/** Worked out once per server start, so calling it repeatedly costs nothing. */
export function cvReaderCheck() {
  return (pending ??= run());
}
