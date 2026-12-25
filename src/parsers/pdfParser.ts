import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  ContentBlock,
  ChapterNavigationEntry,
  DocumentPage,
  FigureBlock,
  ParseCallbacks,
  RgbColor,
  TableBlock,
  TextAlign,
  TextRun,
} from '../types/document';
import { isDistinctAccentColor } from '../utils/color';
import { detectPageLayout, isMlModelLoaded, type LayoutBox } from '../ml/onnxLayout';

const toHexPolyfill = `if (!Uint8Array.prototype.toHex) {
  Uint8Array.prototype.toHex = function () {
    let s = '';
    for (let i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, '0');
    return s;
  };
}`;
const uint8Proto = Uint8Array.prototype as unknown as { toHex?: (this: Uint8Array) => string };
if (!uint8Proto.toHex) {
  uint8Proto.toHex = function (this: Uint8Array) {
    let s = '';
    for (let i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, '0');
    return s;
  };
}
const workerAbsUrl = new URL(pdfWorkerUrl, window.location.href).href;
const workerBlob = new Blob([`${toHexPolyfill}\nimport ${JSON.stringify(workerAbsUrl)};`], {
  type: 'text/javascript',
});
pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(URL.createObjectURL(workerBlob), {
  type: 'module',
});
let mlLayoutEnabled = false;

export function setMlLayoutEnabled(enabled: boolean): void {
  mlLayoutEnabled = enabled;
}

interface PdfTextItem {
  kind: 'text';
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isMono: boolean;
  isBold: boolean;
  isItalic: boolean;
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
  align: TextAlign;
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
  const [chapters, pageLabels] = await Promise.all([
    extractPdfOutline(pdfDoc, totalPages),
    pdfDoc.getPageLabels().catch(() => null),
  ]);
  callbacks.onMetadata({
    title: file.name,
    format: 'pdf',
    totalPages,
    chapters,
    pageLabels,
  });

  const skipPages = new Set(callbacks.skipPageNumbers ?? []);
  const onlyPages = callbacks.onlyPageNumbers ? new Set(callbacks.onlyPageNumbers) : null;
  if (!onlyPages && !skipPages.has(1)) {
  const sourceFirstPage = await pdfDoc.getPage(1);
  const sourceViewport = sourceFirstPage.getViewport({ scale: 1.5 });
  const coverCanvas = document.createElement('canvas');
  coverCanvas.width = Math.ceil(sourceViewport.width);
  coverCanvas.height = Math.ceil(sourceViewport.height);
  const coverContext = coverCanvas.getContext('2d');
  if (!coverContext) throw new Error('Could not render the PDF cover page.');
  coverContext.fillStyle = '#fff';
  coverContext.fillRect(0, 0, coverCanvas.width, coverCanvas.height);
  await sourceFirstPage.render({ canvasContext: coverContext, viewport: sourceViewport, canvas: coverCanvas }).promise;
  callbacks.onPageReady({
    pageNumber: 1,
    label: 'COVER',
    blocks: [{
      type: 'figure',
      src: coverCanvas.toDataURL('image/jpeg', 0.88),
      caption: `${file.name} — first page`,
      widthRatio: 1,
      aspectRatio: sourceViewport.width / sourceViewport.height,
    }],
  });
  callbacks.onProgress(1, totalPages);
  }

  const yieldFrame = () =>
    new Promise<void>((resolve) =>
      typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => resolve()) : setTimeout(resolve, 16)
    );

  const pageNumbers = onlyPages
    ? [...onlyPages].filter((n) => n > 1 && n <= totalPages).sort((a, b) => a - b)
    : Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 2).filter((n) => !skipPages.has(n));
  const CONCURRENCY = 2;
  for (let start = 0; start < pageNumbers.length; start += CONCURRENCY) {
    if (callbacks.isCancelled?.()) return;
    const batchPages = pageNumbers.slice(start, start + CONCURRENCY);
    const batch = await Promise.all(
      batchPages.map(async (p) => {
        const page = await pdfDoc.getPage(p);
        return extractPdfPage(page, p);
      })
    );
    for (const parsed of batch) {
      callbacks.onPageReady(parsed);
      callbacks.onProgress(parsed.pageNumber, totalPages);
    }
    await yieldFrame();
  }
}

async function extractPdfOutline(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  totalPages: number
): Promise<ChapterNavigationEntry[]> {
  try {
    const outline = await pdfDoc.getOutline();
    if (!outline?.length) return [];

    const entries: Array<{ entry: ChapterNavigationEntry; depth: number }> = [];
    const visit = async (items: typeof outline, depth: number): Promise<void> => {
      for (const item of items) {
        const title = item.title.trim();
        if (depth <= 1 && title && !/^(table of contents|contents|index)$/i.test(title)) {
          try {
            const destination = typeof item.dest === 'string'
              ? await pdfDoc.getDestination(item.dest)
              : item.dest;
            const pageRef = destination?.[0];
            const pageNumber = typeof pageRef === 'number'
              ? pageRef + 1
              : pageRef
                ? (await pdfDoc.getPageIndex(pageRef)) + 1
                : 0;
            if (pageNumber >= 1 && pageNumber <= totalPages) {
              entries.push({ entry: { title, pageNumber, source: 'outline' }, depth });
            }
          } catch {
            // Ignore malformed or external outline destinations.
          }
        }
        if (item.items?.length) await visit(item.items, depth + 1);
      }
    };

    await visit(outline, 0);
    const topLevelEntries = entries.filter((item) => item.depth === 0);
    const selectedEntries = topLevelEntries.length >= 2
      ? topLevelEntries.map((item) => item.entry)
      : entries.map((item) => item.entry);
    const unique = new Map<string, ChapterNavigationEntry>();
    for (const entry of selectedEntries) unique.set(`${entry.pageNumber}:${entry.title.toLowerCase()}`, entry);
    return [...unique.values()].sort((a, b) => a.pageNumber - b.pageNumber);
  } catch {
    return [];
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
      return canvas.toDataURL('image/webp', 0.85);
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
      return canvas.toDataURL('image/webp', 0.85);
    }
  } catch {
    return null;
  }
  return null;
}

async function resolvePdfImageObject(
  page: pdfjsLib.PDFPageProxy,
  imgArg: string
): Promise<{
  width?: number;
  height?: number;
  bitmap?: ImageBitmap;
  data?: Uint8ClampedArray | Uint8Array;
} | null> {
  if (page.objs.has(imgArg)) {
    return page.objs.get(imgArg) as {
      width?: number;
      height?: number;
      bitmap?: ImageBitmap;
      data?: Uint8ClampedArray | Uint8Array;
    };
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 180);

    try {
      page.objs.get(imgArg, (obj: unknown) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(
            (obj as {
              width?: number;
              height?: number;
              bitmap?: ImageBitmap;
              data?: Uint8ClampedArray | Uint8Array;
            }) ?? null
          );
        }
      });
    } catch {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    }
  });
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
      if (i > 0 && i % 1800 === 0) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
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
          } else {
            const imgObj = await resolvePdfImageObject(page, imgArg);
            pixelW = imgObj?.width ?? 0;
            pixelH = imgObj?.height ?? 0;
            if (pixelW >= 16 && pixelH >= 16 && imgObj) {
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
            align: detectAlignment(minX, maxX, pageWidth),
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
    .filter((it) => {
      if (!it.str || it.str.length === 0) return false;
      // Filter rotated/vertical margin watermarks (e.g. "Download from Wow! eBook")
      const scaleRef = Math.max(1, Math.abs(it.transform[0]), Math.abs(it.transform[3]));
      const skewRatio = Math.max(Math.abs(it.transform[1]), Math.abs(it.transform[2])) / scaleRef;
      return skewRatio <= 0.15;
    })
    .map((it) => {
      const x = it.transform[4];
      const y = it.transform[5];
      const width = it.width || 0;
      const height = Math.abs(it.transform[3]) || 11;
      const fontNameRaw = (it.fontName || '').toLowerCase();
      const styleInfo = (it.fontName && styles[it.fontName]) || {};
      const fontFamily = (styleInfo.fontFamily || '').toLowerCase();
      const combinedFont = `${fontNameRaw} ${fontFamily}`;
      const isMono =
        combinedFont.includes('mono') || combinedFont.includes('courier') || combinedFont.includes('consola');
      const isBold =
        combinedFont.includes('bold') ||
        combinedFont.includes('black') ||
        combinedFont.includes('heavy') ||
        /[-_](b|bd|sb|med)$/.test(fontNameRaw);
      const isItalic =
        combinedFont.includes('italic') ||
        combinedFont.includes('oblique') ||
        /[-_](i|it|bi)$/.test(fontNameRaw);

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
        isBold,
        isItalic,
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

  // Optional Approach 3: On-device ONNX layout detection (DocLayout-YOLO / PubLayNet)
  if (mlLayoutEnabled && isMlModelLoaded()) {
    try {
      const mlBlocks = await extractBlocksWithMlLayout(
        page,
        textItems,
        pageWidth,
        pageHeight,
        medianHeight,
        pageNumber
      );
      if (mlBlocks && mlBlocks.length > 0) {
        return {
          pageNumber,
          blocks: mlBlocks,
          supportsCrop: true,
        };
      }
    } catch {
      // Fall back cleanly to Stage 2 Geometric Engine
    }
  }

  const blocks = segmentPageIntoReadingRegions(
    textItems,
    extractedImages,
    pageWidth,
    pageHeight,
    medianHeight,
    horizontalRulesY,
    pageNumber
  );

  const textBlockCount = blocks.filter((block) =>
    block.type === 'paragraph' || block.type === 'heading' || block.type === 'list-item' || block.type === 'blockquote'
  ).length;
  const figureCount = blocks.filter((block) => block.type === 'figure').length;
  const tableCount = blocks.filter((block) => block.type === 'table').length;
  const inputChars = textItems.reduce((sum, item) => sum + item.str.length, 0);
  const outputChars = blocks.reduce((sum, block) => {
    if ('runs' in block) return sum + block.runs.reduce((n, run) => n + run.text.length, 0);
    if (block.type === 'table') return sum + block.headers.join('').length + block.rows.flat().join('').length;
    return sum;
  }, 0);
  const coverage = inputChars > 0 ? outputChars / inputChars : 1;
  const lines = groupItemsIntoLines(textItems, medianHeight);
  const leftLines = lines.filter((line) => {
    const x = line.items.reduce((sum, item) => sum + item.x + item.width / 2, 0) / Math.max(1, line.items.length);
    const width = Math.max(...line.items.map((item) => item.x + item.width)) - Math.min(...line.items.map((item) => item.x));
    return x < pageWidth * 0.46 && width < pageWidth * 0.68;
  });
  const rightLines = lines.filter((line) => {
    const x = line.items.reduce((sum, item) => sum + item.x + item.width / 2, 0) / Math.max(1, line.items.length);
    const width = Math.max(...line.items.map((item) => item.x + item.width)) - Math.min(...line.items.map((item) => item.x));
    return x > pageWidth * 0.54 && width < pageWidth * 0.68;
  });
  const reviewReasons: string[] = [];
  if (inputChars > 180 && (coverage < 0.72 || coverage > 1.28)) reviewReasons.push('text-coverage-anomaly');
  if (textItems.length > 35 && textBlockCount > Math.max(10, Math.floor(textItems.length / 3))) reviewReasons.push('fragmented-geometric-output');
  if (leftLines.length >= 5 && rightLines.length >= 5 && Math.min(leftLines.length, rightLines.length) / Math.max(leftLines.length, rightLines.length) > 0.35) {
    reviewReasons.push('possible-multi-column-order');
  }
  if ((horizontalRulesY.length >= 2 && textItems.length >= 20) || tableCount > 0) reviewReasons.push('table-like-structure');
  if (figureCount > 0 && textBlockCount >= 5) reviewReasons.push('mixed-figures-and-text');

  return {
    pageNumber,
    blocks,
    supportsCrop: true,
    reviewReasons,
  };
}

function sortMlBoxesReadingOrder(boxes: LayoutBox[]): LayoutBox[] {
  const usable = boxes.filter((b) => b.label !== 'abandon');
  const fullWidth: LayoutBox[] = [];
  const leftCol: LayoutBox[] = [];
  const rightCol: LayoutBox[] = [];

  for (const b of usable) {
    const w = b.x2 - b.x1;
    const mid = (b.x1 + b.x2) / 2;
    if (w > 0.56) {
      fullWidth.push(b);
    } else if (mid < 0.5) {
      leftCol.push(b);
    } else {
      rightCol.push(b);
    }
  }

  if (leftCol.length >= 2 && rightCol.length >= 2) {
    const avgLeftW = leftCol.reduce((s, b) => s + (b.x2 - b.x1), 0) / leftCol.length;
    const avgRightW = rightCol.reduce((s, b) => s + (b.x2 - b.x1), 0) / rightCol.length;
    const leftMaxX = Math.max(...leftCol.map((b) => b.x2));
    const rightMinX = Math.min(...rightCol.map((b) => b.x1));

    // Only treat as 2-column prose when BOTH columns are reasonably wide & balanced
    // (prevents splitting narrow label columns like "Table 3-1" / "Figure 1-1" from their descriptions)
    const isBalancedProseColumns =
      avgLeftW >= 0.24 &&
      avgRightW >= 0.24 &&
      Math.max(avgLeftW, avgRightW) / Math.max(0.01, Math.min(avgLeftW, avgRightW)) <= 1.8 &&
      rightMinX >= leftMaxX - 0.03;

    if (isBalancedProseColumns) {
      // Emit top full-width headers first, then Left Column, then Right Column, then bottom full-width
      const minColY = Math.min(...leftCol.map((b) => b.y1), ...rightCol.map((b) => b.y1));
      const maxColY = Math.max(...leftCol.map((b) => b.y2), ...rightCol.map((b) => b.y2));
      const topFull = fullWidth.filter((b) => b.y2 <= minColY + 0.04).sort((a, b) => a.y1 - b.y1);
      const botFull = fullWidth.filter((b) => b.y1 >= maxColY - 0.04).sort((a, b) => a.y1 - b.y1);
      const midFull = fullWidth
        .filter((b) => b.y2 > minColY + 0.04 && b.y1 < maxColY - 0.04)
        .sort((a, b) => a.y1 - b.y1);

      return [
        ...topFull,
        ...leftCol.sort((a, b) => a.y1 - b.y1),
        ...midFull,
        ...rightCol.sort((a, b) => a.y1 - b.y1),
        ...botFull,
      ];
    }
  }

  return usable.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
}

async function extractBlocksWithMlLayout(
  page: pdfjsLib.PDFPageProxy,
  textItems: PdfTextItem[],
  pageWidth: number,
  pageHeight: number,
  medianHeight: number,
  pageNumber: number
): Promise<ContentBlock[] | null> {
  const renderScale = 1.5;
  const viewport = page.getViewport({ scale: renderScale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;

  const detected = await detectPageLayout(canvas);
  if (detected.length === 0) return null;

  const ordered = sortMlBoxesReadingOrder(detected);
  const blocks: ContentBlock[] = [];
  let figCounter = 1;

  for (const box of ordered) {
    if (box.label === 'figure' || box.label === 'table' || box.label === 'isolate_formula') {
      const sx = Math.max(0, Math.floor(box.x1 * canvas.width));
      const sy = Math.max(0, Math.floor(box.y1 * canvas.height));
      const sw = Math.min(canvas.width - sx, Math.ceil((box.x2 - box.x1) * canvas.width));
      const sh = Math.min(canvas.height - sy, Math.ceil((box.y2 - box.y1) * canvas.height));
      if (sw < 16 || sh < 16) continue;

      const crop = document.createElement('canvas');
      crop.width = sw;
      crop.height = sh;
      const cropCtx = crop.getContext('2d');
      if (!cropCtx) continue;
      cropCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const widthRatio = Math.min(1, Math.max(0.08, box.x2 - box.x1));
      const mid = (box.x1 + box.x2) / 2;
      const align: TextAlign = Math.abs(mid - 0.5) < 0.08 && widthRatio < 0.85 ? 'center' : 'left';
      const labelTitle =
        box.label === 'table' ? 'Table' : box.label === 'isolate_formula' ? 'Formula' : 'Figure';

      blocks.push({
        type: 'figure',
        src: crop.toDataURL('image/webp', 0.85), caption: `Page ${pageNumber} — ${labelTitle} ${figCounter++} (ML ${Math.round(box.score * 100)}%)`,
        widthRatio,
        aspectRatio: sw / Math.max(1, sh),
        align,
      });
      continue;
    }

    // Map pdf.js text items whose center falls inside this ML bounding box
    // (convert PDF bottom-left Y to top-left normalized Y)
    const inside = textItems.filter((it) => {
      const nx = (it.x + it.width * 0.5) / pageWidth;
      const ny = 1 - (it.y + it.height * 0.5) / pageHeight;
      return nx >= box.x1 - 0.01 && nx <= box.x2 + 0.01 && ny >= box.y1 - 0.01 && ny <= box.y2 + 0.01;
    });

    if (inside.length === 0) continue;
    const lines = groupItemsIntoLines(inside, medianHeight);
    const runs: TextRun[] = [];
    for (const line of lines) {
      appendLineRuns(runs, buildLineRuns(line.items, medianHeight, false));
    }
    const normalized = normalizeRuns(runs);
    if (normalized.length === 0) continue;

    if (box.label === 'title') {
      blocks.push({ type: 'heading', level: 2, runs: normalized, zone: 'body' });
    } else if (box.label === 'list') {
      blocks.push({ type: 'list-item', bullet: '•', runs: normalized });
    } else {
      blocks.push({ type: 'paragraph', runs: normalized, zone: 'body' });
    }
  }

  return blocks.length > 0 ? blocks : null;
}

interface ZoneMetrics {
  contentLeft: number;
  contentRight: number;
  isCenteredPage: boolean;
}

function computeZoneMetrics(lines: Array<{ y: number; items: PdfTextItem[] }>, pageWidth: number): ZoneMetrics {
  if (lines.length === 0) {
    return { contentLeft: pageWidth * 0.1, contentRight: pageWidth * 0.9, isCenteredPage: false };
  }

  const bounds = lines
    .map((l) => {
      const sorted = [...l.items].sort((a, b) => a.x - b.x);
      const minX = sorted[0].x;
      const last = sorted[sorted.length - 1];
      const maxX = last.x + last.width;
      return { minX, maxX, mid: (minX + maxX) / 2, width: maxX - minX };
    })
    .filter((b) => b.width > 12);

  if (bounds.length === 0) {
    return { contentLeft: pageWidth * 0.1, contentRight: pageWidth * 0.9, isCenteredPage: false };
  }

  const sortedLefts = bounds.map((b) => b.minX).sort((a, b) => a - b);
  const sortedRights = bounds.map((b) => b.maxX).sort((a, b) => a - b);
  const p10 = Math.floor(sortedLefts.length * 0.1);
  const p90 = Math.min(sortedRights.length - 1, Math.floor(sortedRights.length * 0.9));
  const contentLeft = sortedLefts[p10];
  const contentRight = sortedRights[p90];

  // Detect a centered cover/title page dynamically:
  // Most lines share the page center (small midpoint spread) while having varying left edges.
  const pageMid = pageWidth / 2;
  const centeredCount = bounds.filter((b) => Math.abs(b.mid - pageMid) <= pageWidth * 0.045).length;
  const leftSpread =
    Math.sqrt(
      bounds.reduce((acc, b) => {
        const meanL = bounds.reduce((s, x) => s + x.minX, 0) / bounds.length;
        return acc + (b.minX - meanL) ** 2;
      }, 0) / bounds.length
    ) || 0;
  const maxWidthRatio = Math.max(...bounds.map((b) => b.width)) / pageWidth;
  const isCenteredPage =
    bounds.length >= 2 &&
    // Full prose pages often have ragged line widths whose midpoints happen to
    // cluster around the page center. Reserve page-wide centering for short
    // title/cover-like pages instead of allowing it to center body paragraphs.
    bounds.length <= 12 &&
    centeredCount / bounds.length >= 0.72 &&
    leftSpread >= pageWidth * 0.035 &&
    maxWidthRatio < 0.76;

  return { contentLeft, contentRight, isCenteredPage };
}

function detectAlignment(
  minX: number,
  maxX: number,
  pageWidth: number,
  metrics?: ZoneMetrics
): TextAlign {
  const width = maxX - minX;
  const mid = (minX + maxX) / 2;
  const pageMid = pageWidth / 2;

  if (metrics) {
    const zoneWidth = Math.max(1, metrics.contentRight - metrics.contentLeft);
    // A line anchored to the left content margin or spanning >= 78% of the content box
    // is normal left/justified prose, NOT centered — even if page margins are symmetrical.
    if (!metrics.isCenteredPage) {
      if (minX <= metrics.contentLeft + 14 || width >= zoneWidth * 0.78) {
        return 'left';
      }
    }

    const isSymmetric = Math.abs(mid - pageMid) <= pageWidth * 0.045;
    if (isSymmetric && (metrics.isCenteredPage || width < zoneWidth * 0.42)) {
      return 'center';
    }

    if (minX > metrics.contentLeft + zoneWidth * 0.45 && maxX >= metrics.contentRight - 24) {
      return 'right';
    }
    return 'left';
  }

  // Fallback (e.g. for images before zone metrics)
  if (Math.abs(mid - pageMid) <= pageWidth * 0.05 && width < pageWidth * 0.7) {
    return 'center';
  }
  if (minX > pageWidth * 0.58 && maxX > pageWidth * 0.84) {
    return 'right';
  }
  return 'left';
}

function groupItemsIntoLines(items: PdfTextItem[], medianHeight: number): Array<{ y: number; items: PdfTextItem[] }> {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; items: PdfTextItem[] }> = [];
  for (const item of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(item.y - last.y) <= medianHeight * 0.55) {
      last.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  // A visual line can contain two columns at the same Y. Split it when there
  // is a real style boundary (accent color, italic, or a clear size change),
  // while keeping ordinary mixed runs and inline links together.
  const lines: Array<{ y: number; items: PdfTextItem[] }> = [];
  for (const row of rows) {
    const ordered = [...row.items].sort((a, b) => a.x - b.x);
    let chunk: PdfTextItem[] = [];
    let previous: PdfTextItem | undefined;
    const flush = () => {
      if (chunk.length) lines.push({ y: row.y, items: chunk });
      chunk = [];
    };
    for (const item of ordered) {
      const gap = previous ? item.x - (previous.x + previous.width) : 0;
      const colorChanged = Boolean(previous?.color && item.color &&
        (previous.color.r !== item.color.r || previous.color.g !== item.color.g || previous.color.b !== item.color.b));
      const styleChanged = Boolean(previous && (
        previous.isItalic !== item.isItalic ||
        colorChanged ||
        Math.abs(previous.height - item.height) >= medianHeight * 0.2
      ));
      if (chunk.length && gap > medianHeight * 0.12 && styleChanged) flush();
      chunk.push(item);
      previous = item;
    }
    flush();
  }
  return lines;
}

function splitLineIntoCells(
  lineItems: PdfTextItem[],
  medianHeight: number
): Array<{ x: number; endX: number; text: string }> {
  const sorted = [...lineItems].sort((a, b) => a.x - b.x);
  const cells: Array<{ x: number; endX: number; items: PdfTextItem[] }> = [];

  for (const item of sorted) {
    if (!item.str.trim()) continue;
    const itemEnd = item.x + item.width;
    const last = cells[cells.length - 1];
    // Large horizontal gap (> 1.8x median font height) starts a new table cell
    if (last && item.x - last.endX <= medianHeight * 1.8) {
      last.items.push(item);
      last.endX = Math.max(last.endX, itemEnd);
    } else {
      cells.push({ x: item.x, endX: itemEnd, items: [item] });
    }
  }

  return cells.map((c) => ({
    x: c.x,
    endX: c.endX,
    text: c.items
      .map((i) => i.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  }));
}

interface TableExtractionResult {
  tables: Array<{ y: number; block: TableBlock }>;
  remainingText: PdfTextItem[];
}

function extractTablesFromText(
  tItems: PdfTextItem[],
  medianHeight: number,
  pageWidth: number
): TableExtractionResult {
  const lines = groupItemsIntoLines(tItems, medianHeight);
  const rowInfos = lines.map((line) => {
    const cells = splitLineIntoCells(line.items, medianHeight);
    const hasDots = cells.some((c) => /\.{3,}|…{2,}/.test(c.text));
    const maxCellLen = cells.reduce((m, c) => Math.max(m, c.text.length), 0);
    // Tabular row heuristic: >=2 cells, not a TOC leader-dot line, and cells are compact (not 2-column prose)
    const isTabular =
      !hasDots &&
      ((cells.length >= 3 && maxCellLen <= 75) ||
        (cells.length === 2 &&
          maxCellLen <= 68 &&
          cells[1].x - cells[0].endX > medianHeight * 2.2 &&
          !(cells[0].endX > pageWidth * 0.44 && cells[1].x < pageWidth * 0.56 && cells[0].text.length > 36 && cells[1].text.length > 36)));
    return { line, cells, isTabular };
  });

  const tables: Array<{ y: number; block: TableBlock }> = [];
  const usedItems = new Set<PdfTextItem>();

  let i = 0;
  while (i < rowInfos.length) {
    if (!rowInfos[i].isTabular) {
      i++;
      continue;
    }

    let j = i;
    while (j < rowInfos.length && rowInfos[j].isTabular) {
      if (j > i) {
        const gap = rowInfos[j - 1].line.y - rowInfos[j].line.y;
        if (gap > medianHeight * 4.2) break;
      }
      j++;
    }

    const slice = rowInfos.slice(i, j);
    if (slice.length >= 3) {
      // Determine column count as the max cells in slice (capped at 8)
      const colCount = Math.min(8, Math.max(...slice.map((r) => r.cells.length)));
      // Build column X-anchors from the row(s) with colCount cells
      const templateRow = slice.find((r) => r.cells.length === colCount) || slice[0];
      const colCenters = templateRow.cells.map((c) => (c.x + c.endX) / 2);

      const mapRowToCols = (cells: Array<{ x: number; endX: number; text: string }>): string[] => {
        const out = new Array<string>(colCount).fill('');
        for (const cell of cells) {
          const mid = (cell.x + cell.endX) / 2;
          let bestCol = 0;
          let bestDist = Infinity;
          for (let c = 0; c < colCenters.length; c++) {
            const d = Math.abs(mid - colCenters[c]);
            if (d < bestDist) {
              bestDist = d;
              bestCol = c;
            }
          }
          out[bestCol] = out[bestCol] ? `${out[bestCol]} ${cell.text}` : cell.text;
        }
        return out;
      };

      const headers = mapRowToCols(slice[0].cells);
      const rows = slice.slice(1).map((r) => mapRowToCols(r.cells));

      tables.push({
        y: slice[0].line.y,
        block: { type: 'table', headers, rows },
      });

      slice.forEach((r) => r.line.items.forEach((it) => usedItems.add(it)));
    }
    i = j;
  }

  return {
    tables,
    remainingText: tItems.filter((it) => !usedItems.has(it)),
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
  const proseHeights = textItems
    .filter((item) => !item.isMono && item.height > 4 && item.height < 60)
    .map((item) => item.height)
    .sort((a, b) => a - b);
  const proseMedianHeight = proseHeights.length
    ? proseHeights[Math.floor(proseHeights.length / 2)]
    : medianHeight;
  const allText = [...textItems].sort((a, b) => b.y - a.y || a.x - b.x);

  // 1. Detect Footer separator Y (only on horizontal rule OR bottom 14% running footer)
  let footerThresholdY = -Infinity;
  const candidateRules = horizontalRulesY
    .filter((ry) => ry < pageHeight * 0.24 && ry > pageHeight * 0.04)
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
      if (lowerY < pageHeight * 0.14 && gap > medianHeight * 3.4) {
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
    preExtractedTables: Array<{ y: number; block: TableBlock }>,
    zone: 'header' | 'body' | 'footer',
    forceParagraph = false
  ): void => {
    if (tItems.length === 0 && iItems.length === 0 && preExtractedTables.length === 0) return;

    const lines = groupItemsIntoLines(tItems, medianHeight);
    const zoneMetrics = computeZoneMetrics(lines, pageWidth);

    // Pull quotes and other styled side regions can share Y coordinates with
    // the body column. Extract multi-line accent/italic regions before line
    // grouping so their runs do not get concatenated into neighboring prose.
    const styledLines = lines.map((line) => {
      const candidates = line.items.filter((item) =>
        item.isItalic || (item.height >= medianHeight * 1.16 && item.color && isDistinctAccentColor(item.color.r, item.color.g, item.color.b))
      );
      const candidateShare = candidates.length / Math.max(1, line.items.length);
      if (candidates.length < 2 || candidateShare < 0.65) return null;
      const minX = Math.min(...candidates.map((item) => item.x));
      const maxX = Math.max(...candidates.map((item) => item.x + item.width));
      return { y: line.y, items: candidates, minX, maxX };
    }).filter((line): line is { y: number; items: PdfTextItem[]; minX: number; maxX: number } => line !== null);

    const styledRegions: Array<{ y: number; lines: typeof styledLines }> = [];
    for (const line of styledLines) {
      const lastRegion = styledRegions[styledRegions.length - 1];
      const lastLine = lastRegion?.lines[lastRegion.lines.length - 1];
      const sameRegion = lastLine &&
        lastLine.y - line.y <= medianHeight * 2.8 &&
        Math.min(lastLine.maxX, line.maxX) >= Math.max(lastLine.minX, line.minX) - medianHeight * 2;
      if (sameRegion) lastRegion!.lines.push(line);
      else styledRegions.push({ y: line.y, lines: [line] });
    }

    const styledItems = new Set<PdfTextItem>();
    const calloutEntries: Array<{ kind: 'callout'; y: number; runs: TextRun[] }> = [];
    for (const region of styledRegions) {
      if (region.lines.length < 3) continue;
      const runs: TextRun[] = [];
      for (const line of region.lines) {
        line.items.forEach((item) => styledItems.add(item));
        appendLineRuns(runs, buildLineRuns([...line.items].sort((a, b) => a.x - b.x), medianHeight, false));
      }
      calloutEntries.push({ kind: 'callout', y: region.y, runs: normalizeRuns(runs) });
    }
    const contentLines = lines.flatMap((line) => {
      const remaining = line.items.filter((item) => !styledItems.has(item));
      return remaining.length ? [{ ...line, items: remaining }] : [];
    });

    // Merge lines + images + tables sorted by descending Y so everything appears in reading order
    type StreamEntry =
      | { kind: 'line'; y: number; items: PdfTextItem[] }
      | { kind: 'image'; y: number; img: PdfImageItem }
      | { kind: 'callout'; y: number; runs: TextRun[] }
      | { kind: 'table'; y: number; table: TableBlock };

    const entries: StreamEntry[] = [
      ...contentLines.map((l) => ({ kind: 'line' as const, y: l.y, items: l.items })),
      ...iItems.map((img) => ({ kind: 'image' as const, y: img.y, img })),
      ...calloutEntries,
      ...preExtractedTables.map((t) => ({ kind: 'table' as const, y: t.y, table: t.block })),
    ].sort((a, b) => b.y - a.y);

    let currentParagraphRuns: TextRun[] = [];
    let currentParagraphAlign: TextAlign = 'left';
    let currentParagraphIndent = 0;
    let currentParagraphLineEnds: number[] = [];
    let currentBlockquoteRuns: TextRun[] | null = null;
    let currentListRuns: TextRun[] | null = null;
    let currentListBullet = '•';
    let lastLineY: number | null = null;
    let lastLineEndX = 0;
    let lastLineIsItalic = false;

    const flushParagraph = (): void => {
      if (currentParagraphRuns.length > 0) {
        let finalAlign: TextAlign = currentParagraphAlign;
        // Dynamically detect justified paragraphs: >= 2 non-final lines ending flush with contentRight
        if (finalAlign === 'left' && currentParagraphLineEnds.length >= 3) {
          const nonFinalEnds = currentParagraphLineEnds.slice(0, -1);
          const flushRightCount = nonFinalEnds.filter(
            (ex) => Math.abs(ex - zoneMetrics.contentRight) <= 10
          ).length;
          if (flushRightCount >= 2 && flushRightCount / nonFinalEnds.length >= 0.7) {
            finalAlign = 'justify';
          }
        }
        blocks.push({
          type: 'paragraph',
          runs: normalizeRuns(currentParagraphRuns),
          zone,
          align: finalAlign,
          indent: currentParagraphIndent > 0.025 ? currentParagraphIndent : undefined,
        });
        currentParagraphRuns = [];
        currentParagraphAlign = 'left';
        currentParagraphIndent = 0;
        currentParagraphLineEnds = [];
      }
    };

    const flushBlockquote = (): void => {
      if (currentBlockquoteRuns && currentBlockquoteRuns.length > 0) {
        blocks.push({
          type: 'blockquote',
          runs: normalizeRuns(currentBlockquoteRuns),
        });
        currentBlockquoteRuns = null;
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

    const flushAll = (): void => {
      flushParagraph();
      flushBlockquote();
      flushList();
    };

    for (const entry of entries) {
      if (entry.kind === 'table') {
        flushAll();
        blocks.push(entry.table);
        lastLineY = null;
        continue;
      }

      if (entry.kind === 'image') {
        flushAll();
        const fig: FigureBlock = {
          type: 'figure',
          src: entry.img.dataUrl,
          caption: `Page ${pageNumber} — Figure ${figCounter++}`,
          widthRatio: entry.img.widthRatio,
          aspectRatio: entry.img.aspectRatio,
          originalWidth: Math.round(entry.img.width),
          originalHeight: Math.round(entry.img.height),
          align: entry.img.align,
        };
        blocks.push(fig);
        lastLineY = null;
        continue;
      }

      if (entry.kind === 'callout') {
        flushAll();
        blocks.push({ type: 'blockquote', runs: entry.runs });
        lastLineY = entry.y;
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
      const lineAlign = forceParagraph ? 'left' : detectAlignment(lineStartX, lineEndX, pageWidth, zoneMetrics);
      const leftIndentRatio = Math.max(0, (lineStartX - zoneMetrics.contentLeft) / pageWidth);
      const lineIsItalic =
        lineItems.filter((i) => i.isItalic && i.str.trim().length > 0).length /
        Math.max(1, lineItems.filter((i) => i.str.trim().length > 0).length) >=
        0.6;

      // TOC row detection (handles tight dots, spaced dots ". . . .", and right-aligned page numbers)
      const tocDotMatch = lineText.match(/^(.+?)\s*(?:\.\s*){3,}\s*(\d{1,4}|[ivxlcdm]+)$/i) ||
        lineText.match(/^(.+?)\s*…+\s*(\d{1,4}|[ivxlcdm]+)$/i);
      const tocColMatch =
        lineItems.length >= 2 &&
        lastItem.x > pageWidth * 0.68 &&
        /^(\d{1,4}|[ivxlcdm]+)$/i.test(lastItem.str.trim()) &&
        lineText.length > 4 &&
        zone === 'body';

      if (tocDotMatch || tocColMatch) {
        flushAll();
        const pageLabel = tocDotMatch ? tocDotMatch[2] : lastItem.str.trim();
        const titleRuns = tocDotMatch
          ? [
            {
              text: tocDotMatch[1].replace(/(?:\.\s*){2,}|…+/g, '').trim(),
              isMono: false,
              isBold: lineItems[0].isBold,
              color: lineItems[0].color,
            },
          ]
          : buildLineRuns(lineItems.slice(0, -1), medianHeight, true);

        blocks.push({
          type: 'toc-row',
          titleRuns,
          pageLabel,
        });
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        lastLineIsItalic = lineIsItalic;
        continue;
      }

      // Never mash a leader-dot line (tight or spaced) into a paragraph
      if (/(?:\.\s*){4,}|…{2,}/.test(lineText)) {
        flushAll();
        blocks.push({
          type: 'paragraph',
          runs: buildLineRuns(lineItems, medianHeight, true),
          zone,
          align: lineAlign,
        });
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        lastLineIsItalic = lineIsItalic;
        continue;
      }

      // Heading detection
      const boldShare = lineItems.filter((item) => item.isBold).length / lineItems.length;
      const accentShare = lineItems.filter((item) => item.color && isDistinctAccentColor(item.color.r, item.color.g, item.color.b)).length / lineItems.length;
      const isHeading =
        (!forceParagraph && avgHeight > proseMedianHeight * 1.62 && lineText.length < 110 && !lineIsItalic) ||
        (!forceParagraph && avgHeight > proseMedianHeight * 1.2 && lineText.length < 90 && boldShare >= 0.8 && !lineIsItalic) ||
        (!forceParagraph && avgHeight > proseMedianHeight * 1.2 && lineText.length < 90 && accentShare >= 0.8 && !lineIsItalic) ||
        (zone === 'header' && avgHeight >= medianHeight * 1.05 && lineText.length < 100);
      if (isHeading && lineText.length < 140) {
        flushAll();
        blocks.push({
          type: 'heading',
          level: avgHeight > medianHeight * 1.5 ? 1 : 2,
          runs: buildLineRuns(lineItems, medianHeight, false),
          zone,
          align: lineAlign,
        });
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        lastLineIsItalic = lineIsItalic;
        continue;
      }

      const verticalGap = lastLineY !== null ? lastLineY - lineY : 0;
      const isLargeGap = verticalGap > medianHeight * 1.85;

      // Bullet / numbered list detection (strip original marker so we don't render "1. 1. ...")
      const bulletMatch = lineText.match(/^([•▪●■\-*]|\d+[.)])\s+(.*)$/);
      if (bulletMatch) {
        flushAll();
        currentListBullet = bulletMatch[1] === '-' || bulletMatch[1] === '*' ? '•' : bulletMatch[1];
        const strippedRuns = buildLineRuns(lineItems, medianHeight, false);
        if (strippedRuns.length > 0) {
          strippedRuns[0].text = strippedRuns[0].text.replace(/^([•▪●■\-*]|\d+[.)])\s*/, '');
        }
        currentListRuns = strippedRuns.filter((r) => r.text.length > 0);
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        lastLineIsItalic = lineIsItalic;
        continue;
      }

      // Indented italic epigraph / blockquote detection (e.g. Preface quote + attribution)
      const isEpigraphLine =
        zone === 'body' &&
        !zoneMetrics.isCenteredPage &&
        lineAlign === 'left' &&
        leftIndentRatio >= 0.04 &&
        (lineIsItalic || (currentBlockquoteRuns !== null && !isLargeGap));

      if (isEpigraphLine) {
        flushParagraph();
        flushList();
        if (!currentBlockquoteRuns) {
          currentBlockquoteRuns = [];
        } else if (
          lineText.startsWith('—') ||
          lineText.startsWith('--') ||
          (lastLineIsItalic && !lineIsItalic)
        ) {
          // Separate attribution line ("—Fred Brooks") cleanly inside the blockquote
          flushBlockquote();
          currentBlockquoteRuns = [];
        } else {
          appendLineRuns(currentBlockquoteRuns, buildLineRuns(lineItems, medianHeight, false));
          lastLineY = lineY;
          lastLineEndX = lineEndX;
          lastLineIsItalic = lineIsItalic;
          continue;
        }
        currentBlockquoteRuns.push(...buildLineRuns(lineItems, medianHeight, false));
        lastLineY = lineY;
        lastLineEndX = lineEndX;
        lastLineIsItalic = lineIsItalic;
        continue;
      } else if (currentBlockquoteRuns) {
        flushBlockquote();
      }

      // Universal hard-line-break physics rule:
      // If the previous line ended well before the right margin AND the first word of this line
      // would have comfortably fit on the previous line, it was an intentional line break
      // (addresses, copyright blocks, poems, metadata).
      const firstWord = lineText.split(/\s+/)[0] || '';
      const approxCharWidth =
        lineText.length > 0 ? Math.max(medianHeight * 0.42, (lineEndX - lineStartX) / lineText.length) : medianHeight * 0.5;
      const firstWordWidth = firstWord.length * approxCharWidth;
      const wouldHaveFitPrevLine =
        lastLineY !== null &&
        !forceParagraph &&
        !zoneMetrics.isCenteredPage &&
        lastLineEndX > 0 &&
        lastLineEndX + medianHeight * 0.6 + firstWordWidth < zoneMetrics.contentRight - medianHeight * 1.5;

      const endsWithSentenceStop =
        currentParagraphRuns.length > 0 &&
        /[.!?:"')\]]$/.test(currentParagraphRuns[currentParagraphRuns.length - 1].text.trim());
      const isShortPreviousLine = lastLineEndX > 0 && lastLineEndX < pageWidth * 0.62;

      if (currentListRuns) {
        if (!isLargeGap && lineStartX > pageWidth * 0.06 && !wouldHaveFitPrevLine) {
          appendLineRuns(currentListRuns, buildLineRuns(lineItems, medianHeight, false));
          lastLineY = lineY;
          lastLineEndX = lineEndX;
          lastLineIsItalic = lineIsItalic;
          continue;
        }
        flushList();
      }

      // Keep centered lines, indented lines, and hard-broken lines separate
      const indentChanged =
        currentParagraphRuns.length > 0 && Math.abs(leftIndentRatio - currentParagraphIndent) > 0.03;

      if (
        isLargeGap ||
        lineAlign !== currentParagraphAlign ||
        indentChanged ||
        wouldHaveFitPrevLine ||
        (lineAlign === 'center' && currentParagraphRuns.length > 0) ||
        (!forceParagraph && endsWithSentenceStop && isShortPreviousLine && verticalGap > medianHeight * 1.15)
      ) {
        flushParagraph();
      }

      if (currentParagraphRuns.length === 0) {
        currentParagraphAlign = lineAlign;
        currentParagraphIndent = leftIndentRatio;
      }
      currentParagraphLineEnds.push(lineEndX);
      appendLineRuns(currentParagraphRuns, buildLineRuns(lineItems, medianHeight, false));
      lastLineY = lineY;
      lastLineEndX = lineEndX;
      lastLineIsItalic = lineIsItalic;
    }

    flushAll();
  };

  const processZoneWithColumns = (
    tItems: PdfTextItem[],
    iItems: PdfImageItem[],
    zone: 'header' | 'body' | 'footer',
    minItemsPerCol: number
  ): void => {
    if (tItems.length === 0 && iItems.length === 0) return;

    // Extract tables BEFORE column splitting so 2-column tables aren't split into Left/Right prose
    const { tables, remainingText } =
      zone === 'body' ? extractTablesFromText(tItems, medianHeight, pageWidth) : { tables: [], remainingText: tItems };

    const splitX = findVerticalColumnGutter(remainingText, pageWidth, medianHeight, minItemsPerCol);
    if (splitX !== null) {
      const leftText = remainingText.filter((i) => i.x + i.width * 0.35 < splitX);
      const rightText = remainingText.filter((i) => i.x + i.width * 0.35 >= splitX);
      const leftImgs = iItems.filter((img) => img.x + img.width * 0.5 < splitX);
      const rightImgs = iItems.filter((img) => img.x + img.width * 0.5 >= splitX);
      const leftTables = tables.filter((t) => t.y >= 0); // tables span across, emit before/in order

      processStream(leftText, leftImgs, leftTables, zone);
      processStream(rightText, rightImgs, [], zone);
    } else {
      // A pull quote or sidebar can create a two-column region for only part of
      // a page. Whole-page gutter detection misses it because ordinary full-width
      // paragraphs above and below cross the same gutter. Search short vertical
      // bands and split only the band where two independent text lanes coexist.
      const lines = groupItemsIntoLines(remainingText, medianHeight);
      const localBands: Array<{ top: number; bottom: number; split: number }> = [];
      const windowSize = Math.min(10, lines.length);
      for (let start = 0; start + windowSize <= lines.length; start++) {
        const windowLines = lines.slice(start, start + windowSize);
        const bandItems = windowLines.flatMap((line) => line.items);
        const localSplit = findVerticalColumnGutter(bandItems, pageWidth, medianHeight, Math.max(3, Math.floor(minItemsPerCol * 0.6)));
        if (localSplit !== null) {
          localBands.push({ top: windowLines[0].y, bottom: windowLines[windowLines.length - 1].y, split: localSplit });
        }
      }

      let localBand: { top: number; bottom: number; split: number } | null = null;
      for (const candidate of localBands) {
        if (localBand && Math.abs(localBand.split - candidate.split) <= pageWidth * 0.06 &&
          candidate.top >= localBand.bottom - medianHeight * 1.5 && candidate.bottom <= localBand.top + medianHeight * 1.5) {
          localBand.top = Math.max(localBand.top, candidate.top);
          localBand.bottom = Math.min(localBand.bottom, candidate.bottom);
        } else if (!localBand || candidate.top - candidate.bottom > localBand.top - localBand.bottom) {
          localBand = { ...candidate };
        }
      }

      if (!localBand) {
        processStream(remainingText, iItems, tables, zone);
        return;
      }
      const above = remainingText.filter((item) => item.y > localBand!.top);
      const below = remainingText.filter((item) => item.y < localBand!.bottom);
      const inBand = remainingText.filter((item) => item.y <= localBand!.top && item.y >= localBand!.bottom);
      const left = inBand.filter((item) => item.x + item.width * 0.35 < localBand!.split);
      const right = inBand.filter((item) => item.x + item.width * 0.35 >= localBand!.split);
      const aboveImages = iItems.filter((img) => img.y > localBand!.top);
      const belowImages = iItems.filter((img) => img.y < localBand!.bottom);
      const inBandImages = iItems.filter((img) => img.y <= localBand!.top && img.y >= localBand!.bottom);
      const aboveTables = tables.filter((table) => table.y > localBand!.top);
      const belowTables = tables.filter((table) => table.y < localBand!.bottom);
      const bandTables = tables.filter((table) => table.y <= localBand!.top && table.y >= localBand!.bottom);

      processStream(above, aboveImages, aboveTables, zone);
      processStream(left, inBandImages.filter((img) => img.x + img.width * 0.5 < localBand!.split), bandTables, zone, true);
      processStream(right, inBandImages.filter((img) => img.x + img.width * 0.5 >= localBand!.split), [], zone);
      processStream(below, belowImages, belowTables, zone);
    }
  };

  // Strict 3-Zone Order: Header -> Body (Left Col -> Right Col) -> Footer (Left -> Right)
  processStream(headerText, headerImgs, [], 'header');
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
        // Compute actual horizontal spans of left vs right items to avoid splitting
        // narrow label columns ("Table 3-1", "Figure 1-1") from wide descriptions
        let lMin = Infinity;
        let lMax = -Infinity;
        let rMin = Infinity;
        let rMax = -Infinity;
        for (const item of zoneItems) {
          if (!item.str.trim()) continue;
          const itemEnd = item.x + item.width;
          if (itemEnd <= x + 4) {
            if (item.x < lMin) lMin = item.x;
            if (itemEnd > lMax) lMax = itemEnd;
          } else if (item.x >= x - 4) {
            if (item.x < rMin) rMin = item.x;
            if (itemEnd > rMax) rMax = itemEnd;
          }
        }
        const lSpan = Math.max(0, lMax - lMin);
        const rSpan = Math.max(0, rMax - rMin);
        const ratio = Math.max(lSpan, rSpan) / Math.max(1, Math.min(lSpan, rSpan));
        if (lSpan < pageWidth * 0.22 || rSpan < pageWidth * 0.22 || ratio > 1.9) {
          continue;
        }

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
      txt = txt.replace(/(?:\.\s*){3,}|…+/g, ' ').trim();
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
      isBold: item.isBold,
      isItalic: item.isItalic,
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
    if (
      prev &&
      Boolean(prev.isMono) === Boolean(r.isMono) &&
      Boolean(prev.isBold) === Boolean(r.isBold) &&
      Boolean(prev.isItalic) === Boolean(r.isItalic) &&
      sameColor
    ) {
      prev.text += cleaned;
    } else {
      merged.push({ ...r, text: cleaned });
    }
  }
  return merged;
}
