import * as pdfjsLib from 'pdfjs-dist';
import type { DocumentFormat } from '../types/document';

export interface LibraryBook {
  id: string;
  name: string;
  format: DocumentFormat;
  file: File;
  sizeBytes: number;
  lastModified: number;
  thumbnailUrl?: string;
  thumbnailKey?: string;
}

const thumbnailCache = new Map<string, string>();

export function createPageThumbnail(page: import('../types/document').DocumentPage): string {
  const figure = page.blocks.find((block) => block.type === 'figure');
  if (figure?.type === 'figure' && figure.src.startsWith('data:image/')) return figure.src;
  const lines: string[] = [];
  for (const block of page.blocks) {
    if ('runs' in block) {
      const text = block.runs.map((run) => run.text).join('').replace(/\s+/g, ' ').trim();
      if (text) lines.push(text);
    } else if (block.type === 'code' && block.code.trim()) lines.push(block.code.trim());
    else if (block.type === 'table') lines.push(...block.headers, ...(block.rows[0] ?? []));
    if (lines.length >= 10) break;
  }
  const escaped = lines.slice(0, 10).map((line, index) => {
    const safe = line.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!));
    const clipped = safe.length > 42 ? `${safe.slice(0, 39)}…` : safe;
    return `<text x="18" y="${42 + index * 22}" font-family="Arial,sans-serif" font-size="${index === 0 ? 15 : 11}" font-weight="${index === 0 ? 700 : 400}" fill="${index === 0 ? '#172033' : '#475569'}">${clipped}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="300" viewBox="0 0 220 300"><rect width="220" height="300" fill="#fff"/><rect x="10" y="10" width="200" height="280" rx="4" fill="#fff" stroke="#dbe1ea"/>${lines.length ? escaped : '<text x="18" y="48" font-family="Arial" font-size="12" fill="#64748b">Document preview</text>'}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function cacheBookThumbnail(bookId: string, thumbnailUrl: string): void {
  thumbnailCache.set(bookId, thumbnailUrl);
}

export function getCachedBookThumbnail(bookId: string): string | undefined {
  return thumbnailCache.get(bookId);
}

export function setBookThumbnail(bookId: string, thumbnailUrl: string): void {
  thumbnailCache.set(bookId, thumbnailUrl);
}

export async function getBookThumbnail(book: LibraryBook): Promise<string | null> {
  if (book.thumbnailUrl) return book.thumbnailUrl;
  if (thumbnailCache.has(book.id)) return thumbnailCache.get(book.id)!;
  if (book.format === 'pdf') return renderPdfThumbnail(book);
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getBookFormatBadgeColor(format: DocumentFormat): string {
  switch (format) {
    case 'pdf':
      return 'bg-red-500/15 text-red-400 border-red-500/30';
    case 'epub':
      return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
    case 'docx':
      return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
    case 'md':
      return 'bg-purple-500/15 text-purple-400 border-purple-500/30';
    case 'txt':
      return 'bg-slate-500/15 text-slate-300 border-slate-500/30';
  }
}

export async function renderPdfThumbnail(book: LibraryBook): Promise<string | null> {
  if (book.format !== 'pdf') return null;
  if (thumbnailCache.has(book.id)) return thumbnailCache.get(book.id)!;

  try {
    const buffer = await book.file.arrayBuffer();
    const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const targetWidth = 220;
    const scale = targetWidth / Math.max(1, base.width);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    await doc.cleanup().catch(() => undefined);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    thumbnailCache.set(book.id, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

export async function renderBookThumbnail(book: LibraryBook): Promise<string | null> {
  if (book.thumbnailUrl) return book.thumbnailUrl;
  if (thumbnailCache.has(book.id)) return thumbnailCache.get(book.id)!;
  if (book.format === 'pdf') return renderPdfThumbnail(book);
  return null;
}
