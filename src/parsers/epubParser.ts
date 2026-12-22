import JSZip from 'jszip';
import type { ContentBlock, ParseCallbacks } from '../types/document';
import { htmlElementToBlocks } from './htmlToBlocks';

function resolveZipPath(baseDir: string, relativePath: string): string {
  const cleanRel = relativePath.split('#')[0].split('?')[0];
  if (cleanRel.startsWith('/')) return cleanRel.slice(1);
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const part of cleanRel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function guessMimeType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

export async function parseEpubFile(file: File, callbacks: ParseCallbacks): Promise<void> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const containerXml = await zip.file('META-INF/container.xml')?.async('text');
  if (!containerXml) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml');
  }

  const domParser = new DOMParser();
  const containerDoc = domParser.parseFromString(containerXml, 'application/xml');
  const opfPath = containerDoc.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) {
    throw new Error('Invalid EPUB: missing OPF rootfile path');
  }

  const opfXml = await zip.file(opfPath)?.async('text');
  if (!opfXml) {
    throw new Error(`Invalid EPUB: cannot read ${opfPath}`);
  }

  const opfDoc = domParser.parseFromString(opfXml, 'application/xml');
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  const titleEl = opfDoc.querySelector('metadata title, dc\\:title');
  const bookTitle = titleEl?.textContent?.trim() || file.name;

  const manifestMap = new Map<string, string>();
  const manifestItems = new Map<string, Element>();
  opfDoc.querySelectorAll('manifest > item').forEach((item) => {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (id && href) {
      manifestMap.set(id, decodeURIComponent(href));
      manifestItems.set(id, item);
    }
  });

  const spineHrefs: string[] = [];
  opfDoc.querySelectorAll('spine > itemref').forEach((ref) => {
    const idref = ref.getAttribute('idref');
    const href = idref ? manifestMap.get(idref) : undefined;
    if (href) spineHrefs.push(href);
  });

  const totalPages = Math.max(1, spineHrefs.length);
  callbacks.onMetadata({
    title: bookTitle,
    format: 'epub',
    totalPages,
  });

  const imageDataCache = new Map<string, string>();
  // EPUB covers are commonly declared in OPF metadata, outside the first spine document.
  const coverMetaId = opfDoc.querySelector('metadata meta[name="cover"]')?.getAttribute('content');
  const coverItem = [...manifestItems.values()].find((item) =>
    item.getAttribute('properties')?.split(/\s+/).includes('cover-image')
  ) ?? (coverMetaId ? manifestItems.get(coverMetaId) : undefined);
  let coverBlock: ContentBlock | undefined;
  const coverHref = coverItem?.getAttribute('href');
  if (coverHref) {
    const coverPath = resolveZipPath(opfDir, decodeURIComponent(coverHref));
    const coverFile = zip.file(coverPath);
    if (coverFile) {
      const base64 = await coverFile.async('base64');
      const src = `data:${guessMimeType(coverPath)};base64,${base64}`;
      imageDataCache.set(coverPath, src);
      coverBlock = {
        type: 'figure',
        src,
        caption: `${bookTitle} cover`,
        widthRatio: 1,
        aspectRatio: 0.68,
      };
    }
  }

  for (let i = 0; i < spineHrefs.length; i++) {
    if (callbacks.isCancelled?.()) return;
    const chapterPath = resolveZipPath(opfDir, spineHrefs[i]);
    const chapterDir = chapterPath.includes('/') ? chapterPath.slice(0, chapterPath.lastIndexOf('/')) : '';
    const rawHtml = await zip.file(chapterPath)?.async('text');

    if (!rawHtml) {
      callbacks.onProgress(i + 1, totalPages);
      continue;
    }

    const chapterDoc = domParser.parseFromString(rawHtml, 'text/html');

    // Preload any images referenced in this chapter
    const imgElements = Array.from(chapterDoc.querySelectorAll('img, image'));
    for (const imgEl of imgElements) {
      const rawSrc = imgEl.getAttribute('src') || imgEl.getAttribute('xlink:href') || '';
      if (!rawSrc || rawSrc.startsWith('data:')) continue;
      const resolvedPath = resolveZipPath(chapterDir, decodeURIComponent(rawSrc));
      if (!imageDataCache.has(resolvedPath)) {
        const imgFile = zip.file(resolvedPath);
        if (imgFile) {
          const base64 = await imgFile.async('base64');
          imageDataCache.set(resolvedPath, `data:${guessMimeType(resolvedPath)};base64,${base64}`);
        }
      }
    }

    const blocks = htmlElementToBlocks(chapterDoc.body, (rawSrc) => {
      if (rawSrc.startsWith('data:')) return rawSrc;
      const resolved = resolveZipPath(chapterDir, decodeURIComponent(rawSrc));
      return imageDataCache.get(resolved) ?? null;
    });

    const chapterTitle = chapterDoc.querySelector('h1, h2, title')?.textContent?.trim();
    if (i === 0 && coverBlock) blocks.unshift(coverBlock);
    callbacks.onPageReady({
      pageNumber: i + 1,
      label: chapterTitle ? `${chapterTitle.slice(0, 32)}` : `CHAPTER ${i + 1}`,
      blocks,
    });
    callbacks.onProgress(i + 1, totalPages);
  }

  // Some EPUBs have a cover image but an empty/broken spine. Still expose it as page one.
  if (spineHrefs.length === 0 && coverBlock) {
    callbacks.onPageReady({ pageNumber: 1, label: 'COVER', blocks: [coverBlock] });
    callbacks.onProgress(1, 1);
  }
}
