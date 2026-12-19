import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  ContentBlock,
  DocumentPage,
  FigureBlock,
  ParseCallbacks,
  RgbColor,
  TextRun,
} from '../types/document';
import { isDistinctAccentColor } from '../utils/color';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfTextItem {
  kind: 'text';
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isMono: boolean;
  color: RgbColor | null;
}

interface PdfImageItem {
  kind: 'image';
  x: number;
  y: number; // top edge in PDF coordinates (higher y = higher on page)
  width: number;
  height: number;
  widthRatio: number;
  aspectRatio: number;
  dataUrl: string;
}

interface ColoredRun {
  text: string;
  color: RgbColor;
}

let activePdfDoc: pdfjsLib.PDFDocumentProxy | null = null;

export async function renderPdfPageToCanvas(
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.6
): Promise<{ pageWidth: number; pageHeight: number }> {
  if (!activePdfDoc) {
    throw new Error('No active PDF document loaded');
  }
  const page = await activePdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const baseViewport = page.getViewport({ scale: 1.0 });
  return { pageWidth: baseViewport.width, pageHeight: baseViewport.height };
}

export async function parsePdfFile(file: File, callbacks: ParseCallbacks): Promise<void> {
  if (activePdfDoc) {
    await activePdfDoc.cleanup().catch(() => undefined);
    activePdfDoc = null;
  }

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;
  activePdfDoc = pdfDoc;

  const totalPages = pdfDoc.numPages;
  callbacks.onMetadata({
    title: file.name,
    format: 'pdf',
    totalPages,
  });

  const FIRST_BATCH = Math.min(3, totalPages);
  for (let p = 1; p <= FIRST_BATCH; p++) {
    const page = await pdfDoc.getPage(p);
    const parsed = await extractPdfPage(page, p);
    callbacks.onPageReady(parsed);
    callbacks.onProgress(p, totalPages);
  }

  for (let p = FIRST_BATCH + 1; p <= totalPages; p++) {
    const page = await pdfDoc.getPage(p);
    const parsed = await extractPdfPage(page, p);
    callbacks.onPageReady(parsed);
    callbacks.onProgress(p, totalPages);
    if (p % 3 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function extractGlyphString(glyphArray: unknown): string {
  if (!Array.isArray(glyphArray)) return '';
  let out = '';
  for (const g of glyphArray) {
    if (typeof g === 'string') out += g;
    else if (g && typeof g === 'object' && 'unicode' in g && typeof (g as { unicode: unknown }).unicode === 'string') {
      out += (g as { unicode: string }).unicode;
    }
  }
  return out;
}

function convertPdfImageObjToDataUrl(imgObj: {
  width?: number;
  height?: number;
  bitmap?: ImageBitmap;
  data?: Uint8ClampedArray | Uint8Array;
}): string | null {
  try {
    const w = imgObj.width ?? 0;
    const h = imgObj.height ?? 0;
    if (w <= 0 || h <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (imgObj.bitmap) {
      ctx.drawImage(imgObj.bitmap, 0, 0);
      return canvas.toDataURL('image/png');
    }

    if (imgObj.data) {
      const imgData = ctx.createImageData(w, h);
      const src = imgObj.data;
      const dst = imgData.data;

      if (src.length === w * h * 4) {
        dst.set(src);
      } else if (src.length === w * h * 3) {
        for (let s = 0, d = 0; s < src.length; s += 3, d += 4) {
          dst[d] = src[s];
          dst[d + 1] = src[s + 1];
          dst[d + 2] = src[s + 2];
          dst[d + 3] = 255;
        }
      } else if (src.length === w * h) {
        for (let s = 0, d = 0; s < src.length; s++, d += 4) {
          const v = src[s];
          dst[d] = v;
          dst[d + 1] = v;
          dst[d + 2] = v;
          dst[d + 3] = 255;
        }
      } else {
        return null;
      }
      ctx.putImageData(imgData, 0, 0);
      return canvas.toDataURL('image/png');
    }
  } catch {
    return null;
  }
  return null;
}

async function extractPdfPage(page: pdfjsLib.PDFPageProxy, pageNumber: number): Promise<DocumentPage> {
  const viewport = page.getViewport({ scale: 1.0 });
  const pageWidth = viewport.width;
  const pageHeight = viewport.height;

  const textContent = await page.getTextContent();
  const rawItems = textContent.items as Array<{
    str?: string;
    transform: number[];
    width?: number;
    fontName?: string;
  }>;
  const styles = (textContent.styles || {}) as Record<string, { fontFamily?: string }>;

  const coloredRunQueue: ColoredRun[] = [];
  const horizontalRulesY: number[] = [];
  const extractedImages: PdfImageItem[] = [];

  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    let currentFillRgb: RgbColor | null = null;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stateStack: Array<{ color: RgbColor | null; ctm: number[] }> = [];
    const imageUrlCache = new Map<string, string>();
    let lastMoveX = 0;
    let lastMoveY = 0;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stateStack.push({ color: currentFillRgb, ctm: [...ctm] });
      } else if (fn === OPS.restore) {
        const prev = stateStack.pop();
        if (prev) {
          currentFillRgb = prev.color;
          ctm = prev.ctm;
        }
      } else if (fn === OPS.transform) {
        ctm = multiplyMatrix(ctm, args as number[]);
      } else if (fn === OPS.setFillRGBColor) {
        const isNormalized =
          args[0] <= 1 &&
          args[1] <= 1 &&
          args[2] <= 1 &&
          (args[0] % 1 !== 0 || args[1] % 1 !== 0 || args[2] % 1 !== 0);
        const r = isNormalized ? Math.round(args[0] * 255) : Math.round(args[0]);
        const g = isNormalized ? Math.round(args[1] * 255) : Math.round(args[1]);
        const b = isNormalized ? Math.round(args[2] * 255) : Math.round(args[2]);
        currentFillRgb = isDistinctAccentColor(r, g, b) ? { r, g, b } : null;
      } else if (fn === OPS.setFillGray) {
        currentFillRgb = null;
      } else if (fn === OPS.setFillCMYKColor) {
        const [c, m, y, k] = args as number[];
        const r = Math.round(255 * (1 - c) * (1 - k));
        const g = Math.round(255 * (1 - m) * (1 - k));
        const b = Math.round(255 * (1 - y) * (1 - k));
        currentFillRgb = isDistinctAccentColor(r, g, b) ? { r, g, b } : null;
      } else if (fn === OPS.constructPath) {
        const subOps = (args[0] as number[]) || [];
        const coords = (args[1] as number[]) || [];
        let cIdx = 0;
        for (let s = 0; s < subOps.length; s++) {
          const subOp = subOps[s];
          if (subOp === OPS.moveTo) {
            lastMoveX = coords[cIdx++];
            lastMoveY = coords[cIdx++];
          } else if (subOp === OPS.lineTo) {
            const nx = coords[cIdx++];
            const ny = coords[cIdx++];
            if (Math.abs(ny - lastMoveY) < 2 && Math.abs(nx - lastMoveX) > pageWidth * 0.45) {
              horizontalRulesY.push(ny);
            }
            lastMoveX = nx;
            lastMoveY = ny;
          } else if (subOp === OPS.rectangle) {
            cIdx++; // rx
            const ry = coords[cIdx++];
            const rw = coords[cIdx++];
            const rh = coords[cIdx++];
            if (Math.abs(rh) <= 4 && Math.abs(rw) > pageWidth * 0.45) {
              horizontalRulesY.push(ry);
            }
          } else if (subOp === OPS.curveTo) {
            cIdx += 6;
          } else if (subOp === OPS.curveTo2 || subOp === OPS.curveTo3) {
            cIdx += 4;
          }
        }
      } else if (
        fn === OPS.showText ||
        fn === OPS.showSpacedText ||
        fn === OPS.nextLineShowText ||
        fn === OPS.nextLineSetSpacingShowText
      ) {
        if (currentFillRgb) {
          const rawGlyphs = fn === OPS.nextLineSetSpacingShowText ? args[2] : args[0];
          const txt = extractGlyphString(rawGlyphs).trim();
          if (txt.length > 0) {
            coloredRunQueue.push({ text: txt, color: currentFillRgb });
          }
        }
      } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        // Compute drawn bounds on page using CTM of unit square [0,0]..[1,1]
        const corners = [
          { x: ctm[4], y: ctm[5] },
          { x: ctm[0] + ctm[4], y: ctm[1] + ctm[5] },
          { x: ctm[2] + ctm[4], y: ctm[3] + ctm[5] },
          { x: ctm[0] + ctm[2] + ctm[4], y: ctm[1] + ctm[3] + ctm[5] },
        ];
        const minX = Math.min(...corners.map((c) => c.x));
        const maxX = Math.max(...corners.map((c) => c.x));
        const minY = Math.min(...corners.map((c) => c.y));
        const maxY = Math.max(...corners.map((c) => c.y));
        const drawnW = maxX - minX;
        const drawnH = maxY - minY;

        // Skip 1px spacer/mask artifacts, but keep small logos (>= 14pt) with exact ratio
        if (drawnW < 14 || drawnH < 14) continue;

        const imgArg = args[0];
        let dataUrl: string | null = null;
        let pixelW = 0;
        let pixelH = 0;

        if (typeof imgArg === 'string') {
          if (imageUrlCache.has(imgArg)) {
            dataUrl = imageUrlCache.get(imgArg)!;
          } else if (page.objs.has(imgArg)) {
            const imgObj = page.objs.get(imgArg) as {
              width?: number;
              height?: number;
              bitmap?: ImageBitmap;
              data?: Uint8ClampedArray;
            };
            pixelW = imgObj?.width ?? 0;
            pixelH = imgObj?.height ?? 0;
            if (pixelW >= 16 && pixelH >= 16) {
              dataUrl = convertPdfImageObjToDataUrl(imgObj);
              if (dataUrl) imageUrlCache.set(imgArg, dataUrl);
            }
          }
        } else if (imgArg && typeof imgArg === 'object') {
          const inlineObj = imgArg as {
            width?: number;
            height?: number;
            bitmap?: ImageBitmap;
            data?: Uint8ClampedArray;
          };
          pixelW = inlineObj.width ?? 0;
          pixelH = inlineObj.height ?? 0;
          if (pixelW >= 16 && pixelH >= 16) {
            dataUrl = convertPdfImageObjToDataUrl(inlineObj);
          }
        }

        if (dataUrl) {
          const widthRatio = Math.min(1, Math.max(0.04, drawnW / pageWidth));
          const aspectRatio = drawnH > 0 ? drawnW / drawnH : 1.5;
          extractedImages.push({
            kind: 'image',
            x: minX,
            y: maxY,
            width: drawnW,
            height: drawnH,
            widthRatio,
            aspectRatio,
            dataUrl,
          });
        }
      }
    }
  } catch {
    // Continue cleanly if operator list fails on an exotic PDF
  }

  let colorCursor = 0;
  const textItems: PdfTextItem[] = rawItems
    .filter((it) => it.str && it.str.length > 0)
    .map((it) => {
      const x = it.transform[4];
      const y = it.transform[5];
      const width = it.width || 0;
      const height = Math.abs(it.transform[3]) || 11;
      const styleInfo = (it.fontName && styles[it.fontName]) || {};
      const fontFamily = (styleInfo.fontFamily || '').toLowerCase();
      const isMono =
        fontFamily.includes('mono') || fontFamily.includes('courier') || fontFamily.includes('consola');

      let matchedColor: RgbColor | null = null;
      const trimmed = (it.str || '').trim();
      if (trimmed.length > 0 && colorCursor < coloredRunQueue.length) {
        const target = coloredRunQueue[colorCursor];
        if (target.text.includes(trimmed) || trimmed.includes(target.text)) {
          matchedColor = target.color;
          if (trimmed.length >= target.text.length || target.text.endsWith(trimmed)) {
            colorCursor++;
          }
        }
      }

      return {
        kind: 'text',
        str: it.str || '',
        x,
        y,
        width,
        height,
        isMono,
        color: matchedColor,
      };
    });

  if (textItems.length === 0 && extractedImages.length === 0) {
    return { pageNumber, blocks: [], supportsCrop: true };
  }

  const heights = textItems
    .map((i) => i.height)
    .filter((h) => h > 4 && h < 60)
    .sort((a, b) => a - b);
  const medianHeight = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 11;

  const blocks = segmentPageIntoReadingRegions(
    textItems,
    extractedImages,
    pageWidth,
    pageHeight,
    medianHeight,
    horizontalRulesY,
    pageNumber
  );

  return {
    pageNumber,
    blocks,
    supportsCrop: true,
  };
}

function segmentPageIntoReadingRegions(
  textItems: PdfTextItem[],
  imageItems: PdfImageItem[],
  pageWidth: number,
  pageHeight: number,
  medianHeight: number,
  horizontalRulesY: number[],
  pageNumber: number
): ContentBlock[] {
  const allText = [...textItems].sort((a, b) => b.y - a.y || a.x - b.x);

  // 1. Detect Footer separator Y
  let footerThresholdY = -Infinity;
  const candidateRules = horizontalRulesY
    .filter((ry) => ry < pageHeight * 0.34 && ry > pageHeight * 0.04)
    .sort((a, b) => b - a);
  if (candidateRules.length > 0) {
    footerThresholdY = candidateRules[0] + 2;
  }

  const lineYs = Array.from(new Set(allText.map((i) => Math.round(i.y / 4) * 4))).sort((a, b) => b - a);
  if (footerThresholdY === -Infinity && lineYs.length > 4) {
    for (let i = 0; i < lineYs.length - 1; i++) {
      const upperY = lineYs[i];
      const lowerY = lineYs[i + 1];
      const gap = upperY - lowerY;
      if (lowerY < pageHeight * 0.32 && gap > medianHeight * 3.4) {
        footerThresholdY = upperY - gap * 0.35;
        break;
      }
    }
  }

  // 2. Detect Header separator Y
  let headerThresholdY = Infinity;
  if (lineYs.length > 3) {
    const topY = lineYs[0];
    for (let i = 0; i < Math.min(5, lineYs.length - 1); i++) {
      const gap = lineYs[i] - lineYs[i + 1];
      if (topY - lineYs[i] < pageHeight * 0.22 && gap > medianHeight * 2.5) {
        headerThresholdY = lineYs[i + 1] + gap * 0.35;
        break;
      }
    }
  }

  const headerText: PdfTextItem[] = [];
  const bodyText: PdfTextItem[] = [];
  const footerText: PdfTextItem[] = [];

  for (const item of allText) {
    if (item.y <= footerThresholdY) footerText.push(item);
    else if (item.y >= headerThresholdY) headerText.push(item);
    else bodyText.push(item);
  }

  const headerImgs: PdfImageItem[] = [];
  const bodyImgs: PdfImageItem[] = [];
  const footerImgs: PdfImageItem[] = [];

  for (const img of imageItems) {
    const centerY = img.y - img.height / 2;
    if (centerY <= footerThresholdY) footerImgs.push(img);
    else if (centerY >= headerThresholdY) headerImgs.push(img);
    else bodyImgs.push(img);
  }

  const blocks: ContentBlock[] = [];
  let figCounter = 1;

  const processStream = (
    tItems: PdfTextItem[],
    iItems: PdfImageItem[],
    zone: 'header' | 'body' | 'footer'
  ): void => {
    if (tItems.length === 0 && iItems.length === 0) return;

    // Group text items into horizontal lines first
    const sortedT = [...tItems].sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: Array<{ y: number; items: PdfTextItem[] }> = [];
    for (const item of sortedT) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(item.y - last.y) <= medianHeight * 0.55) {
        last.items.push(item);
      } else {
        lines.push({ y: item.y, items: [item] });
      }
    }

    // Merge lines + images sorted by descending Y so figures appear inline in reading order
    type StreamEntry =
      | { kind: 'line'; y: number; items: PdfTextItem[] }
      | { kind: 'image'; y: number; img: PdfImageItem };

    const entries: StreamEntry[] = [
      ...lines.map((l) => ({ kind: 'line' as const, y: l.y, items: l.items })),
      ...iItems.map((img) => ({ kind: 'image' as const, y: img.y, img })),
    ].sort((a, b) => b.y - a.y);

    let currentParagraphRuns: TextRun[] = [];
    let currentListRuns: TextRun[] | null = null;
    let currentListBullet = '•';
    let lastLineY: number | null = null;
    let lastLineEndX = 0;

    const flushParagraph = (): void => {
      if (currentParagraphRuns.length > 0) {
        blocks.push({
          type: 'paragraph',
          runs: normalizeRuns(currentParagraphRuns),
          zone,
        });
        currentParagraphRuns = [];
      }
    };

    const flushList = (): void => {
      if (currentListRuns && currentListRuns.length > 0) {
        blocks.push({
          type: 'list-item',
          bullet: currentListBullet,
          runs: normalizeRuns(currentListRuns),
        });
        currentListRuns = null;
      }
    };

    for (const entry of entries) {
      if (entry.kind === 'image') {
        flushParagraph();
        flushList();
        const fig: FigureBlock = {
          type: 'figure',
          src: entry.img.dataUrl,
          caption: `Page ${pageNumber} — Figure ${figCounter++}`,
          widthRatio: entry.img.widthRatio,
          aspectRatio: entry.img.aspectRatio,
          originalWidth: Math.round(entry.img.width),
          originalHeight: Math.round(entry.img.height),
        };
        blocks.push(fig);
        lastLineY = null;
        continue;
      }

      const lineItems = [...entry.items].sort((a, b) => a.x - b.x);
      const lineY = entry.y;
      const lineText = lineItems.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      if (!lineText) continue;

      const avgHeight = lineItems.reduce((acc, i) => acc + i.height, 0) / lineItems.length;
      const lineStartX = lineItems[0].x;
      const lastItem = lineItems[lineItems.length - 1];
      const lineEndX = lastItem.x + lastItem.width;

      // TOC row detection
      const tocMatch = lineText.match(/^(.+?)\s*(?:\.{2,}|\s{2,})\s*(\d{1,4}|[ivxlcdm]+)$/i);
      if (tocMatch && lineItems.length >= 2 && lastItem.x > pageWidth * 0.42) {
        flushParagraph();
        flushList();
        blocks.push({
          type: 'toc-row',
          titleRuns: buildLineRuns(lineItems.slice(0, -1), medianHeight, true),
          pageLabel: tocMatch[2],
        });
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        continue;
      }

      // Heading detection
      const isHeading =
        avgHeight > medianHeight * 1.24 ||
        (zone === 'header' && avgHeight >= medianHeight * 1.05 && lineText.length < 100);
      if (isHeading && lineText.length < 140) {
        flushParagraph();
        flushList();
        blocks.push({
          type: 'heading',
          level: avgHeight > medianHeight * 1.5 ? 1 : 2,
          runs: buildLineRuns(lineItems, medianHeight, false),
          zone,
        });
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        continue;
      }

      // Bullet list detection
      const bulletMatch = lineText.match(/^([•▪●■\-*]|\d+[.)])\s+(.*)$/);
      if (bulletMatch) {
        flushParagraph();
        flushList();
        currentListBullet = bulletMatch[1] === '-' || bulletMatch[1] === '*' ? '•' : bulletMatch[1];
        currentListRuns = buildLineRuns(lineItems, medianHeight, false);
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        continue;
      }

      const verticalGap = lastLineY !== null ? lastLineY - lineY : 0;
      const isLargeGap = verticalGap > medianHeight * 1.85;
      const endsWithSentenceStop =
        currentParagraphRuns.length > 0 &&
        /[.!?:"')\]]$/.test(currentParagraphRuns[currentParagraphRuns.length - 1].text.trim());
      const isShortPreviousLine = lastLineEndX > 0 && lastLineEndX < pageWidth * 0.62;

      if (currentListRuns) {
        if (!isLargeGap && lineStartX > pageWidth * 0.06) {
          appendLineRuns(currentListRuns, buildLineRuns(lineItems, medianHeight, false));
          lastLineY = lineY;
          lastLineEndX = lineEndX;
          continue;
        }
        flushList();
      }

      if (isLargeGap || (endsWithSentenceStop && isShortPreviousLine && verticalGap > medianHeight * 1.15)) {
        flushParagraph();
      }

      appendLineRuns(currentParagraphRuns, buildLineRuns(lineItems, medianHeight, false));
      lastLineY = lineY;
      lastLineEndX = lineEndX;
    }

    flushParagraph();
    flushList();
  };

  const processZoneWithColumns = (
    tItems: PdfTextItem[],
    iItems: PdfImageItem[],
    zone: 'header' | 'body' | 'footer',
    minItemsPerCol: number
  ): void => {
    if (tItems.length === 0 && iItems.length === 0) return;

    const splitX = findVerticalColumnGutter(tItems, pageWidth, medianHeight, minItemsPerCol);
    if (splitX !== null) {
      const leftText = tItems.filter((i) => i.x + i.width * 0.35 < splitX);
      const rightText = tItems.filter((i) => i.x + i.width * 0.35 >= splitX);
      const leftImgs = iItems.filter((img) => img.x + img.width * 0.5 < splitX);
      const rightImgs = iItems.filter((img) => img.x + img.width * 0.5 >= splitX);

      // Strict Left Column -> Right Column order
      processStream(leftText, leftImgs, zone);
      processStream(rightText, rightImgs, zone);
    } else {
      processStream(tItems, iItems, zone);
    }
  };

  // Strict 3-Zone Order: Header -> Body (Left Col -> Right Col) -> Footer (Left -> Right)
  processStream(headerText, headerImgs, 'header');
  processZoneWithColumns(bodyText, bodyImgs, 'body', 5);
  processZoneWithColumns(footerText, footerImgs, 'footer', 2);

  return blocks;
}

function findVerticalColumnGutter(
  zoneItems: PdfTextItem[],
  pageWidth: number,
  medianHeight: number,
  minItemsPerCol: number
): number | null {
  if (zoneItems.length < minItemsPerCol * 2) return null;

  const minSplit = pageWidth * 0.36;
  const maxSplit = pageWidth * 0.66;
  let bestSplit: number | null = null;
  let bestScore = -1;

  for (let x = minSplit; x <= maxSplit; x += 6) {
    let crossingCount = 0;
    let leftCount = 0;
    let rightCount = 0;
    const leftYs = new Set<number>();
    const rightYs = new Set<number>();

    for (const item of zoneItems) {
      if (!item.str.trim()) continue;
      const itemEnd = item.x + item.width;
      if (item.x < x - 2 && itemEnd > x + 2) {
        crossingCount++;
      } else if (itemEnd <= x + 4) {
        leftCount++;
        leftYs.add(Math.round(item.y / (medianHeight * 1.1)));
      } else if (item.x >= x - 4) {
        rightCount++;
        rightYs.add(Math.round(item.y / (medianHeight * 1.1)));
      }
    }

    if (leftCount >= minItemsPerCol && rightCount >= minItemsPerCol && crossingCount <= 1) {
      let overlapRows = 0;
      leftYs.forEach((y) => {
        if (rightYs.has(y)) overlapRows++;
      });
      if (overlapRows >= 1) {
        const balance = Math.min(leftCount, rightCount);
        const score = overlapRows * 10 + balance - crossingCount * 30;
        if (score > bestScore) {
          bestScore = score;
          bestSplit = x;
        }
      }
    }
  }

  return bestSplit;
}

function buildLineRuns(items: PdfTextItem[], medianHeight: number, stripLeaderDots: boolean): TextRun[] {
  const runs: TextRun[] = [];
  let prevEnd: number | null = null;

  for (const item of items) {
    let txt = item.str;
    if (stripLeaderDots) {
      txt = txt.replace(/\.{3,}/g, ' ').trim();
    }
    if (!txt) continue;

    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > medianHeight * 0.16 && !txt.startsWith(' ')) {
        const prev = runs[runs.length - 1];
        if (prev && !prev.text.endsWith(' ')) {
          prev.text += ' ';
        }
      }
    }

    runs.push({
      text: txt,
      isMono: item.isMono,
      color: item.color,
    });
    prevEnd = item.x + item.width;
  }

  return runs;
}

function appendLineRuns(target: TextRun[], lineRuns: TextRun[]): void {
  if (lineRuns.length === 0) return;
  if (target.length > 0) {
    const last = target[target.length - 1];
    if (last.text.endsWith('-') && !last.text.endsWith(' -')) {
      last.text = last.text.slice(0, -1);
    } else if (!last.text.endsWith(' ') && !lineRuns[0].text.startsWith(' ')) {
      last.text += ' ';
    }
  }
  target.push(...lineRuns);
}

function normalizeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    const cleaned = r.text.replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const prev = merged[merged.length - 1];
    const sameColor =
      (!prev?.color && !r.color) ||
      (prev?.color &&
        r.color &&
        prev.color.r === r.color.r &&
        prev.color.g === r.color.g &&
        prev.color.b === r.color.b);
    if (prev && Boolean(prev.isMono) === Boolean(r.isMono) && sameColor) {
      prev.text += cleaned;
    } else {
      merged.push({ ...r, text: cleaned });
    }
  }
  return merged;
}
