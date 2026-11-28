'use strict';
const PDF_TEXT = ['Aster sample: 37 blue tokens.', 'Birch sample: 91 green tokens.'];

function syntheticPdf() {
  const stream = text => {
    const payload = 'BT /F1 12 Tf 36 120 Td (' + text + ') Tj ET\n';
    return '<< /Length ' + Buffer.byteLength(payload) + ' >>\nstream\n' + payload + 'endstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 180] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 180] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...PDF_TEXT.map(stream),
  ];
  let document = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(document);
    document += String(i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const start = Buffer.byteLength(document);
  document += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.join('')
    + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return Buffer.from(document);
}
module.exports = { syntheticPdf, PDF_TEXT };
