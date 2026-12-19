import type { DocumentFormat, ParseCallbacks } from '../types/document';
import { parseDocxFile } from './docxParser';
import { parseEpubFile } from './epubParser';
import { parsePdfFile } from './pdfParser';
import { parseMarkdownFile, parseTextFile } from './textParser';

export function detectDocumentFormat(file: File): DocumentFormat | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (
    name.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (name.endsWith('.epub') || file.type === 'application/epub+zip') return 'epub';
  if (name.endsWith('.md') || name.endsWith('.markdown') || file.type === 'text/markdown') return 'md';
  if (name.endsWith('.txt') || name.endsWith('.log') || file.type === 'text/plain') return 'txt';
  return null;
}

export async function parseDocumentFile(file: File, callbacks: ParseCallbacks): Promise<DocumentFormat> {
  const format = detectDocumentFormat(file);
  if (!format) {
    throw new Error(`Unsupported file format: ${file.name}. Supported: PDF, DOCX, EPUB, MD, TXT.`);
  }

  switch (format) {
    case 'pdf':
      await parsePdfFile(file, callbacks);
      break;
    case 'docx':
      await parseDocxFile(file, callbacks);
      break;
    case 'epub':
      await parseEpubFile(file, callbacks);
      break;
    case 'md':
      await parseMarkdownFile(file, callbacks);
      break;
    case 'txt':
      await parseTextFile(file, callbacks);
      break;
  }

  return format;
}
