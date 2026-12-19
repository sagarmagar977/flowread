import './styles/main.css';
import { createIcons, icons } from 'lucide';
import {
  clearMlLayoutModel,
  initMlLayoutFromStorage,
  loadMlLayoutFromFile,
} from './ml/onnxLayout';
import { detectDocumentFormat, parseDocumentFile } from './parsers';
import { setMlLayoutEnabled } from './parsers/pdfParser';
import type {
  DocumentPage,
  FontFamilyMode,
  LibraryGridSize,
  LibrarySortMode,
  LibraryViewMode,
  ReaderSettings,
  ThemeMode,
} from './types/document';
import { initCropper } from './ui/cropper';
import {
  formatBytes,
  getBookFormatBadgeColor,
  renderPdfThumbnail,
  type LibraryBook,
} from './ui/library';
import {
  buildParseCacheKey,
  clearParseCache,
  getCachedDocument,
  saveCachedDocument,
} from './utils/parseCache';
import {
  createFigureElement,
  refreshColoredSpans,
  refreshProportionalImages,
  renderDocumentPage,
} from './ui/renderer';

const STORAGE_KEY = 'flowread_settings_v1';
const LAST_OPENED_KEY = 'flowread_last_opened_v1';

const defaultSettings: ReaderSettings = {
  theme: 'dark',
  fontSize: 18,
  fontFamily: 'sans',
  preserveColors: true,
  proportionalImages: true,
  useMlLayout: true,
  libraryView: 'grid',
  libraryGridSize: 'medium',
  librarySort: 'name',
};

function loadLastOpenedMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LAST_OPENED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function recordBookOpened(bookId: string): void {
  const map = loadLastOpenedMap();
  map[bookId] = Date.now();
  try {
    localStorage.setItem(LAST_OPENED_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota
  }
}

function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaultSettings };
    return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s: ReaderSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Ignore storage quota errors
  }
}

const settings: ReaderSettings = loadSettings();
let totalPages = 0;
let libraryBooks: LibraryBook[] = [];
let activeFolderName = 'Library';
let thumbnailRenderToken = 0;
let activeParseSessionId = 0;

const docTitleEl = document.getElementById('docTitle')!;
const docSubtitleEl = document.getElementById('docSubtitle')!;
const backToLibraryBtn = document.getElementById('backToLibraryBtn')!;
const emptyStateEl = document.getElementById('emptyState')!;
const librarySectionEl = document.getElementById('librarySection')!;
const libraryFolderTitleEl = document.getElementById('libraryFolderTitle')!;
const libraryCountTextEl = document.getElementById('libraryCountText')!;
const libraryBooksContainerEl = document.getElementById('libraryBooksContainer')!;
const librarySortSelect = document.getElementById('librarySortSelect') as HTMLSelectElement;
const dropZoneEl = document.getElementById('dropZone')!;
const loadingBannerEl = document.getElementById('loadingBanner')!;
const loadingTextEl = document.getElementById('loadingText')!;
const loadingPctEl = document.getElementById('loadingPct')!;
const readerStreamEl = document.getElementById('readerStream')!;
const floatingBarEl = document.getElementById('floatingBar')!;
const pagePillBtn = document.getElementById('pagePillBtn')!;
const progressBarEl = document.getElementById('readingProgressBar')!;
const fileInput = document.getElementById('fileInput') as HTMLInputElement;
const folderInput = document.getElementById('folderInput') as HTMLInputElement;
const toastEl = document.getElementById('toast')!;

// Lightbox
const lightboxModal = document.getElementById('lightboxModal')!;
const lightboxImg = document.getElementById('lightboxImg') as HTMLImageElement;
const lightboxCaption = document.getElementById('lightboxCaption')!;
document.getElementById('closeLightboxBtn')!.addEventListener('click', () => {
  lightboxModal.classList.add('hidden');
});
lightboxModal.addEventListener('click', (e) => {
  if (e.target === lightboxModal) lightboxModal.classList.add('hidden');
});

function openLightbox(src: string, caption: string): void {
  lightboxImg.src = src;
  lightboxCaption.textContent = caption;
  lightboxModal.classList.remove('hidden');
}

let toastTimer: number | undefined;
function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

// Cropper
const cropper = initCropper(
  (pageNumber, figure) => {
    const anchor = document.getElementById(`page-anchor-${pageNumber}`);
    if (!anchor) return;
    const body = anchor.querySelector('.reader-page-body');
    if (!body) return;
    const el = createFigureElement(figure, settings, {
      onOpenLightbox: openLightbox,
      onOpenCropModal: (p) => cropper.open(p),
    });
    body.prepend(el);
    showToast(`Inserted cropped figure on Page ${pageNumber}`);
  },
  (errMsg) => showToast(errMsg)
);

function applySettingsToDom(): void {
  document.documentElement.setAttribute('data-theme', settings.theme);
  document.documentElement.style.setProperty('--reader-size', `${settings.fontSize}px`);
  document.documentElement.style.setProperty(
    '--reader-font',
    settings.fontFamily === 'serif'
      ? "'Literata', Georgia, serif"
      : "'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
  );

  (document.getElementById('fontSizeLabel')!).textContent = `${settings.fontSize}px`;
  (document.getElementById('fontSizeSlider') as HTMLInputElement).value = String(settings.fontSize);
  (document.getElementById('preserveColorsToggle') as HTMLInputElement).checked = settings.preserveColors;
  (document.getElementById('proportionalImagesToggle') as HTMLInputElement).checked =
    settings.proportionalImages;
  (document.getElementById('mlLayoutToggle') as HTMLInputElement).checked = settings.useMlLayout;
  setMlLayoutEnabled(settings.useMlLayout);

  document.querySelectorAll<HTMLElement>('.theme-btn').forEach((btn) => {
    const active = btn.dataset.themeChoice === settings.theme;
    btn.classList.toggle('ring-2', active);
    btn.classList.toggle('ring-blue-500', active);
  });

  document.querySelectorAll<HTMLElement>('.font-btn').forEach((btn) => {
    const active = btn.dataset.fontChoice === settings.fontFamily;
    btn.classList.toggle('border-blue-500', active);
    btn.classList.toggle('text-blue-500', active);
  });

  document.querySelectorAll<HTMLElement>('.lib-view-btn').forEach((btn) => {
    const active = btn.dataset.libView === settings.libraryView;
    btn.classList.toggle('border-blue-500', active);
    btn.classList.toggle('text-blue-500', active);
  });

  document.querySelectorAll<HTMLElement>('.grid-size-btn').forEach((btn) => {
    const active = btn.dataset.gridSize === settings.libraryGridSize;
    btn.classList.toggle('border-blue-500', active);
    btn.classList.toggle('text-blue-500', active);
  });

  librarySortSelect.value = settings.librarySort;
  if (libraryBooks.length > 0 && !librarySectionEl.classList.contains('hidden')) {
    renderLibrary();
  }

  refreshColoredSpans(readerStreamEl, settings);
  refreshProportionalImages(readerStreamEl, settings);
  saveSettings(settings);
}

function showLibraryView(): void {
  // Cancel any in-flight document parse so background loops never keep running
  activeParseSessionId++;
  readerStreamEl.classList.add('hidden');
  floatingBarEl.classList.add('hidden');
  loadingBannerEl.classList.add('hidden');
  backToLibraryBtn.classList.add('hidden');
  progressBarEl.style.width = '0%';
  docTitleEl.textContent = 'FlowRead AI';
  docSubtitleEl.textContent =
    libraryBooks.length > 0
      ? `${activeFolderName} • ${libraryBooks.length} books`
      : 'PDF, DOCX, EPUB, MD, TXT Reflow';

  if (libraryBooks.length > 0) {
    emptyStateEl.classList.add('hidden');
    librarySectionEl.classList.remove('hidden');
    renderLibrary();
  } else {
    librarySectionEl.classList.add('hidden');
    emptyStateEl.classList.remove('hidden');
  }
  window.scrollTo({ top: 0 });
}

function renderLibrary(): void {
  const openedMap = loadLastOpenedMap();
  const sorted = [...libraryBooks].sort((a, b) => {
    if (settings.librarySort === 'added') return b.lastModified - a.lastModified;
    if (settings.librarySort === 'opened') return (openedMap[b.id] || 0) - (openedMap[a.id] || 0);
    return a.name.localeCompare(b.name);
  });

  libraryFolderTitleEl.textContent = activeFolderName;
  libraryCountTextEl.textContent = `${sorted.length} ${sorted.length === 1 ? 'book' : 'books'}`;
  libraryBooksContainerEl.innerHTML = '';

  const isGrid = settings.libraryView === 'grid';
  if (isGrid) {
    const colClass =
      settings.libraryGridSize === 'small'
        ? 'grid-cols-3 sm:grid-cols-4'
        : settings.libraryGridSize === 'large'
          ? 'grid-cols-1 sm:grid-cols-2'
          : 'grid-cols-2 sm:grid-cols-3';
    libraryBooksContainerEl.className = `grid gap-3 ${colClass}`;
  } else {
    libraryBooksContainerEl.className = 'flex flex-col gap-2';
  }

  const token = ++thumbnailRenderToken;

  sorted.forEach((book) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = isGrid
      ? 'group text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 hover:border-blue-500 overflow-hidden transition-colors flex flex-col'
      : 'group text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 hover:border-blue-500 p-2.5 transition-colors flex items-center gap-3';
    card.onclick = () => {
      recordBookOpened(book.id);
      void handleSelectedFile(book.file);
    };

    const thumbWrap = document.createElement('div');
    thumbWrap.className = isGrid
      ? 'w-full aspect-[3/4] bg-[var(--bg-main)] border-b border-[var(--border-subtle)] flex items-center justify-center overflow-hidden relative'
      : 'w-12 h-16 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] flex items-center justify-center overflow-hidden shrink-0 relative';

    const fallback = document.createElement('span');
    fallback.className = `text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${getBookFormatBadgeColor(
      book.format
    )}`;
    fallback.textContent = book.format;
    thumbWrap.appendChild(fallback);

    const metaWrap = document.createElement('div');
    metaWrap.className = isGrid ? 'p-2.5 min-w-0 w-full' : 'min-w-0 flex-1';

    const title = document.createElement('div');
    title.className = 'text-xs font-semibold truncate group-hover:text-blue-400 transition-colors';
    title.textContent = book.name;

    const sub = document.createElement('div');
    sub.className = 'text-[10px] text-[var(--text-secondary)] mt-0.5 flex items-center gap-1.5';
    sub.textContent = `${book.format.toUpperCase()} • ${formatBytes(book.sizeBytes)}`;

    metaWrap.appendChild(title);
    metaWrap.appendChild(sub);
    card.appendChild(thumbWrap);
    card.appendChild(metaWrap);
    libraryBooksContainerEl.appendChild(card);

    if (book.format === 'pdf') {
      void renderPdfThumbnail(book).then((url) => {
        if (!url || token !== thumbnailRenderToken) return;
        const img = document.createElement('img');
        img.src = url;
        img.alt = book.name;
        img.className = 'w-full h-full object-cover object-top bg-white';
        thumbWrap.innerHTML = '';
        thumbWrap.appendChild(img);
      });
    }
  });
}

function handleFolderFiles(fileList: FileList | null): void {
  if (!fileList || fileList.length === 0) return;
  const books: LibraryBook[] = [];
  let folderName = 'Library';

  Array.from(fileList).forEach((file) => {
    const format = detectDocumentFormat(file);
    if (!format) return;
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    if (rel && folderName === 'Library') {
      folderName = rel.split('/')[0] || 'Library';
    }
    books.push({
      id: `${file.name}:${file.size}:${file.lastModified}`,
      name: file.name,
      format,
      file,
      sizeBytes: file.size,
      lastModified: file.lastModified,
    });
  });

  if (books.length === 0) {
    showToast('No supported books (PDF, DOCX, EPUB, MD, TXT) found in that folder.');
    return;
  }

  libraryBooks = books;
  activeFolderName = folderName;
  showLibraryView();
  showToast(`Loaded ${books.length} books from ${folderName}`);
}

async function handleSelectedFile(file: File): Promise<void> {
  const sessionId = ++activeParseSessionId;
  const isStale = () => sessionId !== activeParseSessionId;

  emptyStateEl.classList.add('hidden');
  librarySectionEl.classList.add('hidden');
  backToLibraryBtn.classList.remove('hidden');
  readerStreamEl.innerHTML = '';
  readerStreamEl.classList.remove('hidden');
  loadingBannerEl.classList.remove('hidden');
  loadingTextEl.textContent = `Opening ${file.name}...`;
  loadingPctEl.textContent = '0%';
  floatingBarEl.classList.add('hidden');
  totalPages = 0;

  const cacheKey = buildParseCacheKey(file, settings.useMlLayout);
  const cached = await getCachedDocument(cacheKey);
  if (isStale()) return;

  if (cached && cached.pages.length > 0) {
    totalPages = cached.totalPages;
    docTitleEl.textContent = cached.title;
    docSubtitleEl.textContent = `${cached.format.toUpperCase()} • ${cached.totalPages} ${
      cached.format === 'pdf' ? 'pages' : 'sections'
    } • Cached`;
    floatingBarEl.classList.remove('hidden');
    for (const page of cached.pages) {
      if (isStale()) return;
      readerStreamEl.appendChild(
        renderDocumentPage(page, settings, {
          onOpenLightbox: openLightbox,
          onOpenCropModal: (p) => cropper.open(p),
        })
      );
    }
    loadingBannerEl.classList.add('hidden');
    updateScrollIndicators();
    showToast('Loaded instantly from local cache');
    return;
  }

  loadingTextEl.textContent = `Parsing ${file.name}...`;
  const collectedPages: DocumentPage[] = [];
  let cachedMeta: { title: string; format: 'pdf' | 'docx' | 'epub' | 'md' | 'txt'; totalPages: number } | null = null;

  try {
    await parseDocumentFile(file, {
      isCancelled: isStale,
      onMetadata: (meta) => {
        if (isStale()) return;
        cachedMeta = meta;
        totalPages = meta.totalPages;
        docTitleEl.textContent = meta.title;
        docSubtitleEl.textContent = `${meta.format.toUpperCase()} • ${meta.totalPages} ${
          meta.format === 'pdf' ? 'pages' : 'sections'
        }`;
        floatingBarEl.classList.remove('hidden');
        updateScrollIndicators();
      },
      onPageReady: (page) => {
        if (isStale()) return;
        collectedPages.push(page);
        const pageEl = renderDocumentPage(page, settings, {
          onOpenLightbox: openLightbox,
          onOpenCropModal: (p) => cropper.open(p),
        });
        readerStreamEl.appendChild(pageEl);
      },
      onProgress: (loaded, total) => {
        if (isStale()) return;
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 100;
        loadingPctEl.textContent = `${pct}%`;
        if (loaded >= total) {
          loadingBannerEl.classList.add('hidden');
        }
      },
    });

    if (!isStale() && cachedMeta && collectedPages.length > 0) {
      const m = cachedMeta as { title: string; format: 'pdf' | 'docx' | 'epub' | 'md' | 'txt'; totalPages: number };
      void saveCachedDocument({
        key: cacheKey,
        title: m.title,
        format: m.format,
        totalPages: m.totalPages,
        pages: collectedPages,
        cachedAt: Date.now(),
      });
    }
  } catch (err) {
    if (isStale()) return;
    loadingBannerEl.classList.add('hidden');
    showToast(err instanceof Error ? err.message : 'Failed to parse document.');
    if (readerStreamEl.children.length === 0) {
      emptyStateEl.classList.remove('hidden');
      readerStreamEl.classList.add('hidden');
    }
  }
}

function loadSampleDemo(): void {
  // Create a crisp inline SVG data URL for a small logo (12% width) and a wide diagram (82% width)
  const logoSvg = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><rect width="80" height="80" rx="16" fill="#2563eb"/><path d="M22 26h36v8H22zm0 14h28v8H22zm0 14h20v8H22z" fill="#fff"/></svg>'
  )}`;
  const diagramSvg = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="220" viewBox="0 0 600 220"><rect width="600" height="220" rx="12" fill="#f8fafc"/><rect x="24" y="70" width="140" height="72" rx="10" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/><text x="94" y="110" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#1e3a8a">PDF / DOCX / EPUB</text><path d="M168 106h48" stroke="#64748b" stroke-width="2.5"/><rect x="220" y="70" width="160" height="72" rx="10" fill="#dcfce7" stroke="#16a34a" stroke-width="2"/><text x="300" y="110" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#14532d">3-Zone + CTM Engine</text><path d="M384 106h48" stroke="#64748b" stroke-width="2.5"/><rect x="436" y="70" width="140" height="72" rx="10" fill="#fef3c7" stroke="#d97706" stroke-width="2"/><text x="506" y="110" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#78350f">Mobile Reflow</text></svg>'
  )}`;

  const samplePages: DocumentPage[] = [
    {
      pageNumber: 1,
      label: 'PAGE 1 — 2-COLUMN & PROPORTIONAL SCALE DEMO',
      blocks: [
        {
          type: 'figure',
          src: logoSvg,
          caption: 'Publisher Logo (Original 12% page width)',
          widthRatio: 0.12,
          aspectRatio: 1,
        },
        {
          type: 'heading',
          level: 1,
          runs: [{ text: 'FlowRead AI: True Reading Order & Proportional Media', color: { r: 37, g: 99, b: 235 } }],
          zone: 'header',
        },
        {
          type: 'paragraph',
          runs: [
            { text: 'Left Column First: ', isBold: true, color: { r: 22, g: 163, b: 74 } },
            {
              text: 'Multi-column pages are split at the detected vertical gutter so the entire Left Column flows cleanly before the Right Column begins—never interleaving sentences across columns.',
            },
          ],
          zone: 'body',
        },
        {
          type: 'figure',
          src: diagramSvg,
          caption: 'Architecture Pipeline (Original 88% page width)',
          widthRatio: 0.88,
          aspectRatio: 600 / 220,
        },
        {
          type: 'paragraph',
          runs: [
            { text: 'Right Column Next: ', isBold: true, color: { r: 217, g: 119, b: 6 } },
            { text: 'Inline code like ' },
            { text: 'widthRatio = drawnWidth / pageWidth', isMono: true },
            {
              text: ' ensures small logos stay small and diagrams stay proportional to the original page, while tapping any image opens fullscreen zoom.',
            },
          ],
          zone: 'body',
        },
        {
          type: 'paragraph',
          runs: [{ text: 'Footer Zone: Copyright 2026 FlowRead AI • Left Footer → Right Footer' }],
          zone: 'footer',
        },
      ],
    },
  ];

  emptyStateEl.classList.add('hidden');
  readerStreamEl.innerHTML = '';
  readerStreamEl.classList.remove('hidden');
  totalPages = samplePages.length;
  docTitleEl.textContent = 'FlowRead AI — Sample Demo';
  docSubtitleEl.textContent = 'DEMO • 1 page';
  floatingBarEl.classList.remove('hidden');

  samplePages.forEach((p) => {
    readerStreamEl.appendChild(
      renderDocumentPage(p, settings, {
        onOpenLightbox: openLightbox,
        onOpenCropModal: (pg) => cropper.open(pg),
      })
    );
  });
  updateScrollIndicators();
}

function updateScrollIndicators(): void {
  const scrollTop = window.scrollY;
  const docHeight = document.documentElement.scrollHeight - window.innerHeight;
  const pct = docHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / docHeight) * 100)) : 0;
  progressBarEl.style.width = `${pct.toFixed(1)}%`;

  if (totalPages > 0) {
    const sections = readerStreamEl.querySelectorAll<HTMLElement>('section[data-page]');
    let current = 1;
    const threshold = window.innerHeight * 0.35;
    sections.forEach((sec) => {
      if (sec.getBoundingClientRect().top <= threshold) {
        current = Number(sec.dataset.page || 1);
      }
    });
    pagePillBtn.textContent = `Page ${current} of ${totalPages}`;
  }
}

// Wire Events
document.getElementById('openFileBtn')!.addEventListener('click', () => fileInput.click());
document.getElementById('emptyOpenBtn')!.addEventListener('click', () => fileInput.click());
document.getElementById('emptyFolderBtn')!.addEventListener('click', () => folderInput.click());
document.getElementById('changeFolderBtn')!.addEventListener('click', () => folderInput.click());
document.getElementById('settingsSelectFolderBtn')!.addEventListener('click', () => {
  settingsBackdrop.classList.add('hidden');
  folderInput.click();
});
document.getElementById('sampleBtn')!.addEventListener('click', () => {
  librarySectionEl.classList.add('hidden');
  backToLibraryBtn.classList.remove('hidden');
  loadSampleDemo();
});
backToLibraryBtn.addEventListener('click', showLibraryView);

folderInput.addEventListener('change', (e) => {
  const target = e.target as HTMLInputElement;
  handleFolderFiles(target.files);
  target.value = '';
});

librarySortSelect.addEventListener('change', () => {
  settings.librarySort = (librarySortSelect.value as LibrarySortMode) || 'name';
  applySettingsToDom();
});

document.getElementById('toggleViewModeBtn')!.addEventListener('click', () => {
  settings.libraryView = settings.libraryView === 'grid' ? 'list' : 'grid';
  applySettingsToDom();
});

document.querySelectorAll<HTMLElement>('.lib-view-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.libraryView = (btn.dataset.libView as LibraryViewMode) || 'grid';
    applySettingsToDom();
  });
});

document.querySelectorAll<HTMLElement>('.grid-size-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.libraryGridSize = (btn.dataset.gridSize as LibraryGridSize) || 'medium';
    applySettingsToDom();
  });
});

fileInput.addEventListener('change', (e) => {
  const target = e.target as HTMLInputElement;
  const file = target.files?.[0];
  if (file) {
    void handleSelectedFile(file);
  }
  target.value = '';
});

// Drag & Drop
dropZoneEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZoneEl.classList.add('border-blue-500');
});
dropZoneEl.addEventListener('dragleave', () => {
  dropZoneEl.classList.remove('border-blue-500');
});
dropZoneEl.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZoneEl.classList.remove('border-blue-500');
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleSelectedFile(file);
});

// Settings Drawer
const settingsBackdrop = document.getElementById('settingsBackdrop')!;
document.getElementById('settingsBtn')!.addEventListener('click', () => {
  settingsBackdrop.classList.remove('hidden');
});
document.getElementById('closeSettingsBtn')!.addEventListener('click', () => {
  settingsBackdrop.classList.add('hidden');
});
settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === settingsBackdrop) settingsBackdrop.classList.add('hidden');
});

document.querySelectorAll<HTMLElement>('.theme-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.theme = (btn.dataset.themeChoice as ThemeMode) || 'dark';
    applySettingsToDom();
  });
});

document.querySelectorAll<HTMLElement>('.font-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    settings.fontFamily = (btn.dataset.fontChoice as FontFamilyMode) || 'sans';
    applySettingsToDom();
  });
});

document.getElementById('fontSizeSlider')!.addEventListener('input', (e) => {
  settings.fontSize = Number((e.target as HTMLInputElement).value);
  applySettingsToDom();
});
document.getElementById('fontDownBtn')!.addEventListener('click', () => {
  settings.fontSize = Math.max(14, settings.fontSize - 1);
  applySettingsToDom();
});
document.getElementById('fontUpBtn')!.addEventListener('click', () => {
  settings.fontSize = Math.min(28, settings.fontSize + 1);
  applySettingsToDom();
});

document.getElementById('preserveColorsToggle')!.addEventListener('change', (e) => {
  settings.preserveColors = (e.target as HTMLInputElement).checked;
  applySettingsToDom();
});

document.getElementById('proportionalImagesToggle')!.addEventListener('change', (e) => {
  settings.proportionalImages = (e.target as HTMLInputElement).checked;
  applySettingsToDom();
});

// On-Device ML Layout (ONNX) controls
const mlStatusText = document.getElementById('mlStatusText')!;
const mlModelFileInput = document.getElementById('mlModelFileInput') as HTMLInputElement;
const loadMlModelBtn = document.getElementById('loadMlModelBtn')!;
const clearMlModelBtn = document.getElementById('clearMlModelBtn')!;

function updateMlStatusUi(meta: { name: string; sizeBytes: number } | null): void {
  if (meta) {
    const mb = (meta.sizeBytes / (1024 * 1024)).toFixed(1);
    mlStatusText.textContent = `Cached offline: ${meta.name} (${mb} MB)`;
    clearMlModelBtn.classList.remove('hidden');
  } else {
    mlStatusText.textContent = 'No local model loaded (using Geometric Engine)';
    clearMlModelBtn.classList.add('hidden');
  }
}

document.getElementById('mlLayoutToggle')!.addEventListener('change', (e) => {
  settings.useMlLayout = (e.target as HTMLInputElement).checked;
  applySettingsToDom();
  showToast(
    settings.useMlLayout
      ? 'ML Layout enabled — re-open PDF to run on-device detection'
      : 'Switched back to Geometric Layout Engine'
  );
});

loadMlModelBtn.addEventListener('click', () => mlModelFileInput.click());

mlModelFileInput.addEventListener('change', async (e) => {
  const target = e.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = '';
  if (!file) return;

  mlStatusText.textContent = `Loading ${file.name}...`;
  try {
    const meta = await loadMlLayoutFromFile(file);
    updateMlStatusUi(meta);
    settings.useMlLayout = true;
    applySettingsToDom();
    showToast(`Model cached offline: ${meta.name}`);
  } catch (err) {
    updateMlStatusUi(null);
    showToast(err instanceof Error ? err.message : 'Failed to load ONNX model.');
  }
});

clearMlModelBtn.addEventListener('click', async () => {
  await clearMlLayoutModel();
  updateMlStatusUi(null);
  settings.useMlLayout = false;
  applySettingsToDom();
  showToast('Removed cached ONNX model');
});

document.getElementById('clearParseCacheBtn')!.addEventListener('click', async () => {
  await clearParseCache();
  showToast('Cleared parsed document cache');
});

void initMlLayoutFromStorage()
  .then((meta) => updateMlStatusUi(meta))
  .catch(() => updateMlStatusUi(null));

// Jump to Page & Back to Top
const jumpModal = document.getElementById('jumpModal')!;
const jumpPageInput = document.getElementById('jumpPageInput') as HTMLInputElement;
pagePillBtn.addEventListener('click', () => {
  jumpPageInput.max = String(Math.max(1, totalPages));
  jumpModal.classList.remove('hidden');
  jumpPageInput.focus();
});
document.getElementById('closeJumpBtn')!.addEventListener('click', () => {
  jumpModal.classList.add('hidden');
});
document.getElementById('executeJumpBtn')!.addEventListener('click', () => {
  const target = Math.max(1, Math.min(totalPages, Number(jumpPageInput.value) || 1));
  const anchor = document.getElementById(`page-anchor-${target}`);
  if (anchor) {
    anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  jumpModal.classList.add('hidden');
});
document.getElementById('backToTopBtn')!.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

window.addEventListener('scroll', updateScrollIndicators, { passive: true });

// Init
applySettingsToDom();
createIcons({ icons });
