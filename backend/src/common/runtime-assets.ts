/**
 * Live site (Vercel): a function ships only the files that Vercel's file
 * tracer sees the code load. Two libraries load files in ways the tracer
 * cannot follow, so those files are named here (main.ts imports this module):
 *
 * - pdfkit: the built-in font metrics used for the PDF reports and the
 *   security-scan PDF (Helvetica family)
 * - pdfjs-dist: the fonts it draws with when a CV does not carry its own
 * - tesseract.js-core: the OCR engine for scanned CVs (WebAssembly). Which
 *   build runs depends on the processor, so all of them are listed.
 *
 * The function is never called; the tracer reads the paths from the source.
 */
export function runtimeAssetPaths(): string[] {
  return [
    require.resolve('pdfkit/js/data/Helvetica.afm'),
    require.resolve('pdfkit/js/data/Helvetica-Bold.afm'),
    require.resolve('pdfkit/js/data/Helvetica-Oblique.afm'),
    require.resolve('pdfkit/js/data/Helvetica-BoldOblique.afm'),
    require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'),
    require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf'),
    require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Italic.ttf'),
    require.resolve('pdfjs-dist/standard_fonts/LiberationSans-BoldItalic.ttf'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitSerif.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitSerifBold.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitSerifItalic.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitSerifBoldItalic.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitFixed.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitFixedBold.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitFixedItalic.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitFixedBoldItalic.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitSymbol.pfb'),
    require.resolve('pdfjs-dist/standard_fonts/FoxitDingbats.pfb'),
    require.resolve('tesseract.js-core/tesseract-core.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-lstm.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-simd.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-simd-lstm.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-relaxedsimd.wasm'),
    require.resolve('tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm'),
  ];
}
