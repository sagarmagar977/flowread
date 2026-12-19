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
}

const thumbnailCache = new Map<string, string>();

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
