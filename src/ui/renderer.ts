import type {
  ContentBlock,
  DocumentPage,
  FigureBlock,
  ReaderSettings,
  RgbColor,
  TextRun,
} from '../types/document';
import { adaptColorForTheme } from '../utils/color';

export interface RendererHandlers {
  onOpenLightbox: (src: string, caption: string) => void;
  onOpenCropModal: (pageNumber: number) => void;
}

function renderRunsInto(
  container: HTMLElement,
  runs: TextRun[],
  settings: ReaderSettings
): void {
  for (const run of runs) {
    let el: HTMLElement | Text;

    if (run.isMono) {
      const code = document.createElement('code');
      code.className = 'reader-code-inline';
      code.textContent = run.text;
      el = code;
    } else {
      const span = document.createElement('span');
      span.textContent = run.text;
      if (run.isBold) span.classList.add('font-semibold');
      if (run.isItalic) span.classList.add('italic');
      if (run.color) {
        span.dataset.rgb = JSON.stringify(run.color);
        if (settings.preserveColors) {
          span.style.color = adaptColorForTheme(run.color, settings.theme);
        }
      }
      el = span;
    }

    container.appendChild(el);
  }
}

export function createFigureElement(
  fig: FigureBlock,
  settings: ReaderSettings,
  handlers: RendererHandlers
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'reader-figure';
  if (fig.align === 'center') figure.classList.add('reader-figure-center');
  if (fig.align === 'right') figure.classList.add('reader-figure-right');
  figure.dataset.widthRatio = String(fig.widthRatio);

  const frame = document.createElement('div');
  frame.className = 'reader-figure-frame';
  frame.style.width = settings.proportionalImages
    ? `${(fig.widthRatio * 100).toFixed(2)}%`
    : '100%';

  const img = document.createElement('img');
  img.src = fig.src;
  img.alt = fig.caption;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.className = 'reader-figure-img';
  img.onclick = () => handlers.onOpenLightbox(fig.src, fig.caption);

  frame.appendChild(img);
  figure.appendChild(frame);

  const caption = document.createElement('figcaption');
  caption.className = 'reader-figure-caption';

  const left = document.createElement('span');
  const ratioPct = Math.round(fig.widthRatio * 100);
  left.textContent = `${fig.caption} (${ratioPct}% page width)`;

  const right = document.createElement('span');
  right.className = 'flex items-center gap-2 shrink-0';

  const zoomHint = document.createElement('button');
  zoomHint.type = 'button';
  zoomHint.className = 'text-blue-500 hover:underline font-medium';
  zoomHint.textContent = 'Zoom';
  zoomHint.onclick = () => handlers.onOpenLightbox(fig.src, fig.caption);
  right.appendChild(zoomHint);

  if (fig.removable) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'text-red-400 hover:text-red-300 font-semibold';
    delBtn.textContent = 'Remove';
    delBtn.onclick = () => figure.remove();
    right.appendChild(delBtn);
  }

  caption.appendChild(left);
  caption.appendChild(right);
  figure.appendChild(caption);

  return figure;
}

function renderBlock(
  block: ContentBlock,
  settings: ReaderSettings,
  handlers: RendererHandlers
): HTMLElement {
  switch (block.type) {
    case 'heading': {
      const tag = block.level === 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3';
      const h = document.createElement(tag);
      h.className = `reader-heading reader-heading-${block.level}`;
      if (block.align === 'center') h.classList.add('text-center');
      else if (block.align === 'right') h.classList.add('text-right');
      renderRunsInto(h, block.runs, settings);
      return h;
    }
    case 'paragraph': {
      const p = document.createElement('p');
      p.className = 'reader-paragraph';
      if (block.zone === 'header') p.classList.add('reader-zone-header');
      if (block.zone === 'footer') p.classList.add('reader-zone-footer');
      if (block.align === 'center') p.classList.add('text-center');
      else if (block.align === 'right') p.classList.add('text-right');
      else if (block.align === 'justify') p.classList.add('text-justify');
      if (block.indent && block.indent > 0.02 && block.align !== 'center') {
        p.style.paddingLeft = `${Math.min(2.2, block.indent * 8).toFixed(2)}rem`;
      }
      renderRunsInto(p, block.runs, settings);
      return p;
    }
    case 'blockquote': {
      const bq = document.createElement('blockquote');
      bq.className = 'reader-blockquote';
      renderRunsInto(bq, block.runs, settings);
      return bq;
    }
    case 'list-item': {
      const row = document.createElement('div');
      row.className = 'reader-list-item';
      const bullet = document.createElement('span');
      bullet.className = 'font-bold text-blue-500 shrink-0';
      bullet.textContent = block.bullet;
      const body = document.createElement('div');
      renderRunsInto(body, block.runs, settings);
      row.appendChild(bullet);
      row.appendChild(body);
      return row;
    }
    case 'toc-row': {
      const row = document.createElement('div');
      row.className = 'reader-toc-row';
      const title = document.createElement('span');
      title.className = 'reader-toc-title';
      renderRunsInto(title, block.titleRuns, settings);
      const pg = document.createElement('span');
      pg.className = 'reader-toc-page';
      pg.textContent = block.pageLabel;
      row.appendChild(title);
      row.appendChild(pg);
      return row;
    }
    case 'code': {
      const pre = document.createElement('pre');
      pre.className = 'reader-code-block';
      pre.textContent = block.code;
      return pre;
    }
    case 'table': {
      const wrap = document.createElement('div');
      wrap.className = 'reader-table-wrap';
      const table = document.createElement('table');
      table.className = 'reader-table';
      if (block.headers.length > 0) {
        const thead = document.createElement('thead');
        const tr = document.createElement('tr');
        block.headers.forEach((cell) => {
          const th = document.createElement('th');
          th.textContent = cell;
          tr.appendChild(th);
        });
        thead.appendChild(tr);
        table.appendChild(thead);
      }
      if (block.rows.length > 0) {
        const tbody = document.createElement('tbody');
        block.rows.forEach((row) => {
          const tr = document.createElement('tr');
          row.forEach((cell) => {
            const td = document.createElement('td');
            td.textContent = cell;
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
      }
      wrap.appendChild(table);
      return wrap;
    }
    case 'figure':
      return createFigureElement(block, settings, handlers);
  }
}

export function renderDocumentPage(
  page: DocumentPage,
  settings: ReaderSettings,
  handlers: RendererHandlers
): HTMLElement {
  const section = document.createElement('section');
  section.id = `page-anchor-${page.pageNumber}`;
  section.dataset.page = String(page.pageNumber);

  const divider = document.createElement('div');
  divider.className = 'page-divider';

  const label = document.createElement('span');
  label.textContent = page.label || `Page ${page.pageNumber}`;
  divider.appendChild(label);

  if (page.supportsCrop) {
    const cropBtn = document.createElement('button');
    cropBtn.type = 'button';
    cropBtn.className =
      'px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-blue-500 transition-colors';
    cropBtn.textContent = 'Crop Table / Fig';
    cropBtn.onclick = () => handlers.onOpenCropModal(page.pageNumber);
    divider.appendChild(cropBtn);
  }

  section.appendChild(divider);

  const content = document.createElement('div');
  content.className = 'reader-page-body';
  for (const block of page.blocks) {
    content.appendChild(renderBlock(block, settings, handlers));
  }
  section.appendChild(content);

  return section;
}

export function refreshColoredSpans(container: HTMLElement, settings: ReaderSettings): void {
  const spans = container.querySelectorAll<HTMLSpanElement>('span[data-rgb]');
  spans.forEach((span) => {
    const raw = span.dataset.rgb;
    if (!raw) return;
    if (!settings.preserveColors) {
      span.style.color = '';
      return;
    }
    try {
      const rgb = JSON.parse(raw) as RgbColor;
      span.style.color = adaptColorForTheme(rgb, settings.theme);
    } catch {
      span.style.color = '';
    }
  });
}

export function refreshProportionalImages(container: HTMLElement, settings: ReaderSettings): void {
  const figures = container.querySelectorAll<HTMLElement>('.reader-figure');
  figures.forEach((fig) => {
    const frame = fig.querySelector<HTMLElement>('.reader-figure-frame');
    if (!frame) return;
    const ratio = parseFloat(fig.dataset.widthRatio || '1');
    frame.style.width = settings.proportionalImages
      ? `${(Math.min(1, Math.max(0.04, ratio)) * 100).toFixed(2)}%`
      : '100%';
  });
}
