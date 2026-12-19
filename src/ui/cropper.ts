import { renderPdfPageToCanvas } from '../parsers/pdfParser';
import type { FigureBlock } from '../types/document';

export interface CropperController {
  open: (pageNumber: number) => Promise<void>;
  close: () => void;
}

export function initCropper(
  onApplyCrop: (pageNumber: number, figure: FigureBlock) => void,
  onError: (msg: string) => void
): CropperController {
  const modal = document.getElementById('cropModal')!;
  const titleEl = document.getElementById('cropModalTitle')!;
  const canvas = document.getElementById('cropCanvas') as HTMLCanvasElement;
  const stage = document.getElementById('cropStage')!;
  const selectionBox = document.getElementById('cropSelectionBox')!;
  const applyBtn = document.getElementById('applyCropBtn') as HTMLButtonElement;
  const closeBtn = document.getElementById('closeCropBtn')!;
  const resetBtn = document.getElementById('resetCropBtn')!;

  let activePage = 1;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let rect = { x: 0, y: 0, w: 0, h: 0 };

  const resetSelection = (): void => {
    rect = { x: 0, y: 0, w: 0, h: 0 };
    selectionBox.classList.add('hidden');
    applyBtn.disabled = true;
  };

  const getRelCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(bounds.width, clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, clientY - bounds.top)),
    };
  };

  const startDrag = (clientX: number, clientY: number): void => {
    dragging = true;
    const pos = getRelCoords(clientX, clientY);
    startX = pos.x;
    startY = pos.y;
    rect = { x: startX, y: startY, w: 0, h: 0 };
    selectionBox.classList.remove('hidden');
    selectionBox.style.left = `${startX}px`;
    selectionBox.style.top = `${startY}px`;
    selectionBox.style.width = '0px';
    selectionBox.style.height = '0px';
  };

  const moveDrag = (clientX: number, clientY: number): void => {
    if (!dragging) return;
    const pos = getRelCoords(clientX, clientY);
    const x = Math.min(startX, pos.x);
    const y = Math.min(startY, pos.y);
    const w = Math.abs(pos.x - startX);
    const h = Math.abs(pos.y - startY);
    rect = { x, y, w, h };
    selectionBox.style.left = `${x}px`;
    selectionBox.style.top = `${y}px`;
    selectionBox.style.width = `${w}px`;
    selectionBox.style.height = `${h}px`;
  };

  const endDrag = (): void => {
    if (!dragging) return;
    dragging = false;
    if (rect.w > 16 && rect.h > 16) {
      applyBtn.disabled = false;
    } else {
      resetSelection();
    }
  };

  stage.addEventListener('mousedown', (e) => startDrag(e.clientX, e.clientY));
  window.addEventListener('mousemove', (e) => moveDrag(e.clientX, e.clientY));
  window.addEventListener('mouseup', endDrag);

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length > 0) {
        e.preventDefault();
        startDrag(e.touches[0].clientX, e.touches[0].clientY);
      }
    },
    { passive: false }
  );
  stage.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 0) {
        e.preventDefault();
        moveDrag(e.touches[0].clientX, e.touches[0].clientY);
      }
    },
    { passive: false }
  );
  stage.addEventListener('touchend', endDrag);

  const close = (): void => {
    modal.classList.add('hidden');
    resetSelection();
  };

  closeBtn.addEventListener('click', close);
  resetBtn.addEventListener('click', resetSelection);

  applyBtn.addEventListener('click', () => {
    if (rect.w < 16 || rect.h < 16) return;
    const bounds = canvas.getBoundingClientRect();
    const scaleX = canvas.width / bounds.width;
    const scaleY = canvas.height / bounds.height;

    const sx = Math.round(rect.x * scaleX);
    const sy = Math.round(rect.y * scaleY);
    const sw = Math.round(rect.w * scaleX);
    const sh = Math.round(rect.h * scaleY);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = sw;
    outCanvas.height = sh;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return;

    outCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const dataUrl = outCanvas.toDataURL('image/png');
    const widthRatio = Math.min(1, Math.max(0.08, rect.w / bounds.width));

    onApplyCrop(activePage, {
      type: 'figure',
      src: dataUrl,
      caption: `Page ${activePage} — Cropped Selection`,
      widthRatio,
      aspectRatio: sw / Math.max(1, sh),
      removable: true,
    });
    close();
  });

  return {
    open: async (pageNumber: number) => {
      activePage = pageNumber;
      titleEl.textContent = `Crop Page ${pageNumber}`;
      resetSelection();
      modal.classList.remove('hidden');
      try {
        await renderPdfPageToCanvas(pageNumber, canvas, 1.6);
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Unable to render PDF page for cropping.');
        close();
      }
    },
    close,
  };
}
