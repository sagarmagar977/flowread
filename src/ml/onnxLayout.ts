import * as ort from 'onnxruntime-web';
import ortWasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import {
  deleteLayoutModel,
  getLayoutModelMeta,
  loadLayoutModelBytes,
  saveLayoutModel,
  type StoredModelMeta,
} from './modelStore';

export type LayoutLabel =
  | 'title'
  | 'text'
  | 'abandon'
  | 'figure'
  | 'figure_caption'
  | 'table'
  | 'table_caption'
  | 'table_footnote'
  | 'isolate_formula'
  | 'formula_caption'
  | 'list';

export interface LayoutBox {
  /** Normalized 0..1 coordinates in original page space (top-left origin) */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: LayoutLabel;
  score: number;
}

const DOCLAYOUT_LABELS: LayoutLabel[] = [
  'title',
  'text',
  'abandon',
  'figure',
  'figure_caption',
  'table',
  'table_caption',
  'table_footnote',
  'isolate_formula',
  'formula_caption',
];

const PUBLAYNET_LABELS: LayoutLabel[] = ['text', 'title', 'list', 'table', 'figure'];

let session: ort.InferenceSession | null = null;
let loadedMeta: StoredModelMeta | null = null;
let inputSize = 640;

export function isMlModelLoaded(): boolean {
  return session !== null;
}

export function getLoadedModelMeta(): StoredModelMeta | null {
  return loadedMeta;
}

async function createSessionFromBytes(bytes: ArrayBuffer): Promise<ort.InferenceSession> {
  // Keep single-threaded WASM for Android WebView compatibility,
  // but run inference in a worker so it does not block the reader UI.
  // Keep single-threaded WASM for Android WebView compatibility.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.wasm.wasmPaths = {
    wasm: ortWasmUrl,
  };
  ort.env.wasm.proxy = true;

  const s = await ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });

  // Auto-detect square input size if specified in metadata
  const inputName = s.inputNames[0];
  const meta = (s as unknown as { inputMetadata?: Array<{ name: string; dimensions?: Array<number | string> }> })
    .inputMetadata;
  const info = meta?.find((m) => m.name === inputName);
  const h = info?.dimensions?.[2];
  if (typeof h === 'number' && h >= 320 && h <= 1280) {
    inputSize = h;
  } else {
    inputSize = 640;
  }
  return s;
}

const BUNDLED_MODEL_URL = '/models/layout.onnx';
const BUNDLED_MODEL_NAME = 'DocLayout-YOLO DocStructBench (1024)';

export async function initMlLayoutFromStorage(): Promise<StoredModelMeta | null> {
  if (session && loadedMeta) return loadedMeta;

  try {
    const meta = await getLayoutModelMeta();

    if (meta) {
      const storedBytes = await loadLayoutModelBytes();

      if (storedBytes) {
        session = await createSessionFromBytes(storedBytes);
        loadedMeta = meta;
        return meta;
      }
    }

    // First launch on this origin: download the bundled model.
    const response = await fetch(BUNDLED_MODEL_URL);
    if (!response.ok) return null;

    const bytes = await response.arrayBuffer();
    if (bytes.byteLength < 1024) return null;

    session = await createSessionFromBytes(bytes);

    loadedMeta = {
      name: BUNDLED_MODEL_NAME,
      sizeBytes: bytes.byteLength,
      updatedAt: Date.now(),
    };

    // Keep it in this origin's IndexedDB for later launches.
    void saveLayoutModel(BUNDLED_MODEL_NAME, bytes).catch(() => undefined);

    return loadedMeta;
  } catch (error) {
    console.error('ONNX model initialization failed:', error);
    return null;
  }
}

export async function loadMlLayoutFromFile(file: File): Promise<StoredModelMeta> {
  const bytes = await file.arrayBuffer();
  const nextSession = await createSessionFromBytes(bytes);
  const meta = await saveLayoutModel(file.name, bytes);
  session = nextSession;
  loadedMeta = meta;
  return meta;
}

export async function clearMlLayoutModel(): Promise<void> {
  if (session) {
    await session.release().catch(() => undefined);
    session = null;
  }
  loadedMeta = null;
  await deleteLayoutModel();
}

function letterboxCanvas(
  source: HTMLCanvasElement,
  targetSize: number
): { tensor: ort.Tensor; scale: number; padX: number; padY: number } {
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable for ONNX preprocessing');

  ctx.fillStyle = '#727272';
  ctx.fillRect(0, 0, targetSize, targetSize);

  const scale = Math.min(targetSize / source.width, targetSize / source.height);
  const drawW = Math.round(source.width * scale);
  const drawH = Math.round(source.height * scale);
  const padX = Math.floor((targetSize - drawW) / 2);
  const padY = Math.floor((targetSize - drawH) / 2);

  ctx.drawImage(source, padX, padY, drawW, drawH);
  const imgData = ctx.getImageData(0, 0, targetSize, targetSize).data;

  const plane = targetSize * targetSize;
  const chw = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    chw[i] = imgData[p] / 255;
    chw[plane + i] = imgData[p + 1] / 255;
    chw[2 * plane + i] = imgData[p + 2] / 255;
  }

  return {
    tensor: new ort.Tensor('float32', chw, [1, 3, targetSize, targetSize]),
    scale,
    padX,
    padY,
  };
}

function iou(a: LayoutBox, b: LayoutBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function nms(boxes: LayoutBox[], iouThreshold = 0.45): LayoutBox[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept: LayoutBox[] = [];
  for (const cand of sorted) {
    if (kept.every((k) => iou(k, cand) < iouThreshold)) {
      kept.push(cand);
    }
  }
  return kept;
}

function decodeLabel(classId: number, numClasses: number): LayoutLabel {
  if (numClasses === 5) return PUBLAYNET_LABELS[classId] ?? 'text';
  if (numClasses >= 10) return DOCLAYOUT_LABELS[classId] ?? 'text';
  return DOCLAYOUT_LABELS[classId] ?? 'text';
}

export async function detectPageLayout(
  pageCanvas: HTMLCanvasElement,
  confThreshold = 0.32
): Promise<LayoutBox[]> {
  if (!session) return [];

  const { tensor, scale, padX, padY } = letterboxCanvas(pageCanvas, inputSize);
  const inputName = session.inputNames[0];
  const outputs = await session.run({ [inputName]: tensor });
  const firstOutput = outputs[session.outputNames[0]];
  if (!firstOutput || !(firstOutput.data instanceof Float32Array)) {
    return [];
  }

  const data = firstOutput.data;
  const dims = firstOutput.dims;
  const boxes: LayoutBox[] = [];

  const toNormalized = (bx1: number, by1: number, bx2: number, by2: number) => {
    const ox1 = (bx1 - padX) / scale;
    const oy1 = (by1 - padY) / scale;
    const ox2 = (bx2 - padX) / scale;
    const oy2 = (by2 - padY) / scale;
    return {
      x1: Math.max(0, Math.min(1, ox1 / pageCanvas.width)),
      y1: Math.max(0, Math.min(1, oy1 / pageCanvas.height)),
      x2: Math.max(0, Math.min(1, ox2 / pageCanvas.width)),
      y2: Math.max(0, Math.min(1, oy2 / pageCanvas.height)),
    };
  };

  if (dims.length === 3 && dims[2] === 6) {
    // Post-NMS YOLO format: [1, N, 6] => [x1, y1, x2, y2, score, classId]
    const n = dims[1];
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      const score = data[o + 4];
      if (score < confThreshold) continue;
      const norm = toNormalized(data[o], data[o + 1], data[o + 2], data[o + 3]);
      if (norm.x2 - norm.x1 < 0.01 || norm.y2 - norm.y1 < 0.01) continue;
      boxes.push({
        ...norm,
        score,
        label: decodeLabel(Math.round(data[o + 5]), 10),
      });
    }
    return nms(boxes, 0.5);
  }

  if (dims.length === 3 && dims[1] < dims[2]) {
    // YOLOv8/v10 transposed format: [1, 4 + C, N]
    const channels = dims[1];
    const numAnchors = dims[2];
    const numClasses = channels - 4;
    if (numClasses <= 0) return [];

    for (let i = 0; i < numAnchors; i++) {
      let bestScore = -1;
      let bestCls = 0;
      for (let c = 0; c < numClasses; c++) {
        const s = data[(4 + c) * numAnchors + i];
        if (s > bestScore) {
          bestScore = s;
          bestCls = c;
        }
      }
      if (bestScore < confThreshold) continue;

      const cx = data[i];
      const cy = data[numAnchors + i];
      const w = data[2 * numAnchors + i];
      const h = data[3 * numAnchors + i];
      const norm = toNormalized(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
      if (norm.x2 - norm.x1 < 0.01 || norm.y2 - norm.y1 < 0.01) continue;

      boxes.push({
        ...norm,
        score: bestScore,
        label: decodeLabel(bestCls, numClasses),
      });
    }
    return nms(boxes, 0.45);
  }

  return [];
}
