/**
 * Live site (Vercel): a function ships only the files that Vercel's file
 * tracer sees the code load. Two libraries load files in ways the tracer
 * cannot follow, so those files are named here (main.ts imports this module):
 *
 * - pdfkit: the built-in font metrics used for the PDF reports and the
 *   security-scan PDF (Helvetica family)
 * - tesseract.js-core: the OCR engine for scanned CVs (WebAssembly). Which
 *   build runs depends on the processor, so all of them are listed.
 *
 * The function is never called; the tracer reads the paths from the source.
 */
export function runtimeAssetPaths(): string[] {
  return [
    require.resolve('pdfkit/standard-fonts/Helvetica'),
    require.resolve('pdfkit/standard-fonts/HelveticaBold'),
    require.resolve('pdfkit/standard-fonts/HelveticaOblique'),
    require.resolve('pdfkit/standard-fonts/HelveticaBoldOblique'),
    require.resolve('tesseract.js-core/tesseract-core.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-lstm.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-simd.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-simd-lstm.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-relaxedsimd.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm'),
  ];
}
