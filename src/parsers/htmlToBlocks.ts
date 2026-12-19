import type { ContentBlock, TextRun } from '../types/document';

const DEFAULT_PAGE_REF_WIDTH = 720;

function extractInlineRuns(node: Node, inherited: Partial<TextRun> = {}): TextRun[] {
  const runs: TextRun[] = [];

  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.textContent ?? '';
      if (text.length > 0) {
        runs.push({ text, ...inherited });
      }
      return;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === 'br') {
      runs.push({ text: '\n', ...inherited });
      return;
    }

    const nextStyle: Partial<TextRun> = { ...inherited };
    if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') {
      nextStyle.isMono = true;
    }
    if (tag === 'strong' || tag === 'b') {
      nextStyle.isBold = true;
    }
    if (tag === 'em' || tag === 'i') {
      nextStyle.isItalic = true;
    }

    runs.push(...extractInlineRuns(el, nextStyle));
  });

  return runs;
}

function normalizeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    const cleaned = r.text.replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Boolean(prev.isMono) === Boolean(r.isMono) &&
      Boolean(prev.isBold) === Boolean(r.isBold) &&
      Boolean(prev.isItalic) === Boolean(r.isItalic)
    ) {
      prev.text += cleaned;
    } else {
      merged.push({ ...r, text: cleaned });
    }
  }
  return merged;
}

function computeHtmlImageRatio(img: HTMLImageElement): { widthRatio: number; aspectRatio: number } {
  const attrW = parseFloat(img.getAttribute('width') || '0');
  const attrH = parseFloat(img.getAttribute('height') || '0');
  const styleW = parseFloat(img.style?.width || '0');
  const refW = styleW || attrW || 0;
  const widthRatio = refW > 0 ? Math.min(1, Math.max(0.06, refW / DEFAULT_PAGE_REF_WIDTH)) : 0.72;
  const aspectRatio = attrW > 0 && attrH > 0 ? attrW / attrH : 1.5;
  return { widthRatio, aspectRatio };
}

export function htmlElementToBlocks(
  root: Element,
  resolveImageSrc?: (src: string) => string | null
): ContentBlock[] {
  const blocks: ContentBlock[] = [];

  const walk = (el: Element): void => {
    const tag = el.tagName.toLowerCase();

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const runs = normalizeRuns(extractInlineRuns(el));
      if (runs.length > 0) {
        const level = tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3;
        blocks.push({ type: 'heading', level, runs });
      }
      return;
    }

    if (tag === 'pre') {
      const code = el.textContent?.trimEnd() ?? '';
      if (code.length > 0) {
        blocks.push({ type: 'code', code });
      }
      return;
    }

    if (tag === 'table') {
      const headers: string[] = [];
      const rows: string[][] = [];
      const trs = Array.from(el.querySelectorAll('tr'));
      trs.forEach((tr, idx) => {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
          (c.textContent ?? '').replace(/\s+/g, ' ').trim()
        );
        if (cells.length === 0) return;
        if (idx === 0 && tr.querySelector('th')) {
          headers.push(...cells);
        } else {
          rows.push(cells);
        }
      });
      if (headers.length > 0 || rows.length > 0) {
        blocks.push({ type: 'table', headers, rows });
      }
      return;
    }

    if (tag === 'img') {
      const img = el as HTMLImageElement;
      const rawSrc = img.getAttribute('src') || '';
      const src = resolveImageSrc ? resolveImageSrc(rawSrc) : rawSrc;
      if (src) {
        const { widthRatio, aspectRatio } = computeHtmlImageRatio(img);
        blocks.push({
          type: 'figure',
          src,
          caption: img.getAttribute('alt') || 'Embedded Image',
          widthRatio,
          aspectRatio,
        });
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const isOrdered = tag === 'ol';
      const items = Array.from(el.children).filter((c) => c.tagName.toLowerCase() === 'li');
      items.forEach((li, idx) => {
        const runs = normalizeRuns(extractInlineRuns(li));
        if (runs.length > 0) {
          blocks.push({
            type: 'list-item',
            bullet: isOrdered ? `${idx + 1}.` : '•',
            runs,
          });
        }
      });
      return;
    }

    if (tag === 'p' || tag === 'blockquote') {
      // Check for embedded images inside paragraph
      const imgs = Array.from(el.querySelectorAll('img'));
      const runs = normalizeRuns(extractInlineRuns(el));
      if (runs.length > 0) {
        blocks.push({ type: 'paragraph', runs });
      }
      imgs.forEach((img) => walk(img));
      return;
    }

    // Recurse into container elements (div, section, article, body, etc.)
    Array.from(el.children).forEach((child) => walk(child));
  };

  Array.from(root.children).forEach((child) => walk(child));
  return blocks;
}
