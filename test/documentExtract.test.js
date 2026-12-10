'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  extractDocument,
  stripHtml,
  stripRtf,
  DocumentExtractError
} = require('../documentExtract');

test('extracts a plain text journal', async () => {
  const result = await extractDocument({
    buffer: Buffer.from('Day 1. I cannot sleep. The house ticks like a clock.'),
    filename: 'journal.txt',
    mimetype: 'text/plain'
  });
  assert.match(result.text, /cannot sleep/);
  assert.equal(result.filename, 'journal.txt');
  assert.ok(result.charCount > 10);
});

test('strips HTML to readable text', async () => {
  const result = await extractDocument({
    buffer: Buffer.from('<html><body><p>She <b>hates</b> small talk.</p></body></html>'),
    filename: 'notes.html',
    mimetype: 'text/html'
  });
  assert.equal(result.text, 'She hates small talk.');
  assert.equal(stripHtml('<script>alert(1)</script>Hi'), 'Hi');
});

test('pretty-prints JSON documents', async () => {
  const result = await extractDocument({
    buffer: Buffer.from('{"mood":"defiant","note":"never again"}'),
    filename: 'entry.json',
    mimetype: 'application/json'
  });
  assert.match(result.text, /"mood": "defiant"/);
});

test('strips RTF control words', () => {
  assert.match(stripRtf('{\\rtf1\\ansi Hello \\b world}'), /Hello world/);
});

test('rejects empty uploads', async () => {
  await assert.rejects(
    () => extractDocument({ buffer: Buffer.alloc(0), filename: 'empty.txt' }),
    err => err instanceof DocumentExtractError && err.code === 'EMPTY_DOCUMENT'
  );
});

test('rejects images and other non-documents', async () => {
  await assert.rejects(
    () => extractDocument({
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      filename: 'face.png',
      mimetype: 'image/png'
    }),
    err => err instanceof DocumentExtractError && err.code === 'UNSUPPORTED_TYPE'
  );
});

test('accepts an image when a transcript is provided', async () => {
  const result = await extractDocument({
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
    filename: 'face.png',
    mimetype: 'image/png',
    transcript: 'She is standing by the lake house.'
  });
  assert.match(result.text, /lake house/);
  assert.equal(result.via, 'transcript');
});

// Build a small text PDF with real cross-reference offsets, without a PDF writer dependency.
function textPdf(text) {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('extracts text from a real PDF using the installed parser', async () => {
  const buffer = textPdf('This is a sample journal.');
  const result = await extractDocument({ buffer, filename: 'notes.pdf', mimetype: 'application/pdf' });
  assert.equal(result.text, 'This is a sample journal.');
  assert.equal(result.filename, 'notes.pdf');
  assert.equal(result.charCount, result.text.length);
});

test('extracts text from a real DOCX using the installed parser', async () => {
  const buffer = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'journal.docx'));
  const result = await extractDocument({ buffer, filename: 'journal.docx' });
  assert.equal(result.text, 'This is a sample journal.');
});

test('unreadable PDF and DOCX uploads return document errors', async () => {
  for (const filename of ['unreadable.pdf', 'unreadable.docx']) {
    await assert.rejects(
      () => extractDocument({ buffer: Buffer.from('not a document'), filename }),
      error => error instanceof DocumentExtractError && error.code === 'INVALID_DOCUMENT'
    );
  }
});
