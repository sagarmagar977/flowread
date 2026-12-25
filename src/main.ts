
import { createIcons, icons } from 'lucide';
import { initMlLayoutFromStorage } from './ml/onnxLayout';
import { detectDocumentFormat, parseDocumentFile } from './parsers';
import { setMlLayoutEnabled } from './parsers/pdfParser';
import type {
  ChapterNavigationEntry,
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
  createPageThumbnail,
  getBookThumbnail,
  setBookThumbnail,
  type LibraryBook,
} from './ui/library';
import {
  buildParseCacheKey,
  clearParseCache,
  getCachedDocument,
  getCachedPages,
  saveCachedPage,
  saveCachedDocument,
} from './utils/parseCache';
import {
  createFigureElement,
  refreshColoredSpans,
  refreshProportionalImages,
  renderDocumentPage,
} from './ui/renderer';
import {
  isNativeAndroid,
  listNativeFolders,
  loadNativeFolder,
  pickNativeFolder,
  removeNativeFolder,
} from './native/folderPicker';

const STORAGE_KEY = 'flowread_settings_v1';
const LAST_OPENED_KEY = 'flowread_last_opened_v1';
const READING_POSITIONS_KEY = 'flowread_reading_positions_v1';

interface SavedReadingPosition {
  pageNumber: number;
  offsetRatio: number;
  updatedAt: number;
}

interface SavedDirectoryHandle {
  name: string;
  queryPermission(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'read' }): Promise<PermissionState>;
  values(): AsyncIterable<FileSystemFileHandle | FileSystemDirectoryHandle>;
}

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
  lastOpenedFolder: '',
  folderPaths: [],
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
    const parsed: ReaderSettings = JSON.parse(raw);
    // Merge: default provides defaults, parsed overrides; lastOpenedFolder handled explicitly
    const merged: ReaderSettings = { ...defaultSettings, ...parsed, useMlLayout: true };
    // Ensure lastOpenedFolder is never undefined
    merged.lastOpenedFolder = merged.lastOpenedFolder || '';
    return merged;
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s: ReaderSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    console.log('Settings saved, folderPaths:', s.folderPaths, 'lastOpenedFolder:', s.lastOpenedFolder);
  } catch {
    // Ignore storage quota errors
    console.warn('Failed to save settings');
  }
}

async function openSavedFolderStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('flowread-folder-handles', 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders');
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots');
      if (!db.objectStoreNames.contains('thumbnails')) db.createObjectStore('thumbnails');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveThumbnail(id: string, data: string): Promise<void> {
  const db = await openSavedFolderStore();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('thumbnails', 'readwrite').objectStore('thumbnails').put(data, `${id}:cover-image-v2`);
    request.onsuccess = () => resolve(); request.onerror = () => reject(request.error);
  });
  db.close();
}

async function loadThumbnail(id: string): Promise<string | null> {
  const db = await openSavedFolderStore();
  const value = await new Promise<string | null>((resolve, reject) => {
    const request = db.transaction('thumbnails').objectStore('thumbnails').get(`${id}:cover-image-v2`);
    request.onsuccess = () => resolve((request.result as string | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
  db.close(); return value;
}

async function saveFolderSnapshot(name: string, files: File[]): Promise<void> {
  const db = await openSavedFolderStore();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('snapshots', 'readwrite').objectStore('snapshots').put(files, name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  db.close();
}

async function loadFolderSnapshot(name: string): Promise<File[]> {
  const db = await openSavedFolderStore();
  const files = await new Promise<File[]>((resolve, reject) => {
    const request = db.transaction('snapshots').objectStore('snapshots').get(name);
    request.onsuccess = () => resolve((request.result as File[] | undefined) ?? []);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return files;
}

async function deleteFolderSnapshot(name: string): Promise<void> {
  const db = await openSavedFolderStore();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('snapshots', 'readwrite').objectStore('snapshots').delete(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  db.close();
}

async function persistFolderHandle(name: string, handle: SavedDirectoryHandle): Promise<void> {
  const db = await openSavedFolderStore();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('folders', 'readwrite').objectStore('folders').put(handle, name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  db.close();
}

async function readFolderHandle(name: string): Promise<SavedDirectoryHandle | null> {
  const db = await openSavedFolderStore();
  const handle = await new Promise<SavedDirectoryHandle | null>((resolve, reject) => {
    const request = db.transaction('folders').objectStore('folders').get(name);
    request.onsuccess = () => resolve((request.result as SavedDirectoryHandle | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return handle;
}

async function deleteFolderHandle(name: string): Promise<void> {
  const db = await openSavedFolderStore();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('folders', 'readwrite').objectStore('folders').delete(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  db.close();
}

function initApp(): void {
  const settings: ReaderSettings = loadSettings();
  let totalPages = 0;
  let libraryBooks: LibraryBook[] = [];
  let activeFolderName = 'Library';
  let thumbnailRenderToken = 0;
  let activeParseSessionId = 0;
  let mlInitPromise: Promise<{ name: string; sizeBytes: number } | null> | null = null;
  let activeResumeKey: string | null = null;
  let pendingResumePosition: SavedReadingPosition | null = null;
  let resumeSaveTimer: number | undefined;
  let chapterNavigation: ChapterNavigationEntry[] = [];
  let pendingPageNavigation: number | null = null;

  settings.folderPaths = Array.isArray(settings.folderPaths) ? settings.folderPaths : [];

  const docTitleEl = document.getElementById('docTitle')!;
  const docSubtitleEl = document.getElementById('docSubtitle')!;
  const backToLibraryBtn = document.getElementById('backToLibraryBtn')!;
  const emptyStateEl = document.getElementById('emptyState')!;
  const librarySectionEl = document.getElementById('librarySection')!;
  const libraryFolderTitleEl = document.getElementById('libraryFolderTitle')!;
  const libraryFolderSelect = document.getElementById('libraryFolderSelect') as HTMLSelectElement;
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
  const previousPageBtn = document.getElementById('previousPageBtn') as HTMLButtonElement;
  const nextPageBtn = document.getElementById('nextPageBtn') as HTMLButtonElement;
  const previousChapterBtn = document.getElementById('previousChapterBtn') as HTMLButtonElement;
  const nextChapterBtn = document.getElementById('nextChapterBtn') as HTMLButtonElement;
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

  function loadReadingPositions(): Record<string, SavedReadingPosition> {
    try {
      const raw = localStorage.getItem(READING_POSITIONS_KEY);
      return raw ? JSON.parse(raw) as Record<string, SavedReadingPosition> : {};
    } catch {
      return {};
    }
  }

  function getCurrentReadingPage(): HTMLElement | null {
    const sections = readerStreamEl.querySelectorAll<HTMLElement>('section[data-page]');
    const threshold = window.innerHeight * 0.35;
    let current: HTMLElement | null = null;
    sections.forEach((section) => {
      if (section.getBoundingClientRect().top <= threshold) current = section;
    });
    return current;
  }

  function saveReadingPosition(): void {
    if (!activeResumeKey || readerStreamEl.classList.contains('hidden')) return;
    const current = getCurrentReadingPage();
    if (!current) return;

    const pageNumber = Number(current.dataset.page);
    if (!Number.isFinite(pageNumber) || pageNumber < 1) return;
    const pageTop = current.getBoundingClientRect().top + window.scrollY;
    const offsetRatio = Math.max(0, Math.min(1, (window.scrollY - pageTop) / Math.max(1, current.offsetHeight)));
    const positions = loadReadingPositions();
    positions[activeResumeKey] = { pageNumber, offsetRatio, updatedAt: Date.now() };

    // Keep localStorage small if a large library has many reading histories.
    const entries = Object.entries(positions).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 100);
    try {
      localStorage.setItem(READING_POSITIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // Resume position is optional; keep the reader usable if storage is unavailable.
    }
  }

  function scheduleReadingPositionSave(): void {
    window.clearTimeout(resumeSaveTimer);
    resumeSaveTimer = window.setTimeout(saveReadingPosition, 450);
  }

  function flushReadingPositionSave(): void {
    window.clearTimeout(resumeSaveTimer);
    saveReadingPosition();
  }

  function restoreReadingPosition(): boolean {
    const saved = pendingResumePosition;
    if (!saved) return false;
    const anchor = document.getElementById(`page-anchor-${saved.pageNumber}`);
    if (!anchor) return false;

    const resumeKey = activeResumeKey;
    pendingResumePosition = null;
    anchor.scrollIntoView({ behavior: 'auto', block: 'start' });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (activeResumeKey !== resumeKey || readerStreamEl.classList.contains('hidden')) return;
        const pageTop = anchor.getBoundingClientRect().top + window.scrollY;
        window.scrollTo({
          top: pageTop + saved.offsetRatio * Math.max(1, anchor.offsetHeight),
          behavior: 'auto',
        });
        updateScrollIndicators();
      });
    });
    return true;
  }

  function normalizeChapterTitle(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function blockText(block: DocumentPage['blocks'][number]): string {
    if ('runs' in block) return block.runs.map((run) => run.text).join(' ');
    if (block.type === 'toc-row') return block.titleRuns.map((run) => run.text).join(' ');
    if (block.type === 'table') return [...block.headers, ...block.rows.flat()].join(' ');
    if (block.type === 'code') return block.code;
    return block.caption;
  }

  function buildChapterIndexes(
    pages: DocumentPage[],
    outline: ChapterNavigationEntry[],
    pageLabels: string[] | null,
    total: number
  ): { chapters: ChapterNavigationEntry[]; tocEntries: ChapterNavigationEntry[] } {
    const textPages = pages.map((page) => ({
      pageNumber: page.pageNumber,
      hasContentsRows: page.blocks.some((block) => block.type === 'toc-row'),
      text: normalizeChapterTitle(page.blocks.map(blockText).join(' ')),
      headings: page.blocks
        .filter((block) => block.type === 'heading')
        .map((block) => normalizeChapterTitle(block.runs.map((run) => run.text).join(' '))),
    }));
    const tocEntries: ChapterNavigationEntry[] = [];
    const seenToc = new Set<string>();

    for (const page of pages) {
      for (const block of page.blocks) {
        if (block.type !== 'toc-row') continue;
        const title = block.titleRuns.map((run) => run.text).join('').trim();
        const normalizedTitle = normalizeChapterTitle(title);
        if (normalizedTitle.length < 4) continue;

        const printedLabel = block.pageLabel.trim();
        const labelMatches = pageLabels
          ?.map((label, index) => label.trim().toLowerCase() === printedLabel.toLowerCase() ? index + 1 : 0)
          .filter((pageNumber) => pageNumber > 0) ?? [];
        const contentMatches = textPages.filter((candidate) => {
          if (candidate.hasContentsRows) return false;
          return candidate.headings.includes(normalizedTitle) || candidate.text.includes(normalizedTitle);
        });
        const labeledContentMatch = contentMatches.find((candidate) => labelMatches.includes(candidate.pageNumber));
        const contentMatch = labeledContentMatch ?? (contentMatches.length === 1 ? contentMatches[0] : null);
        const labelMatch = labelMatches.length === 1 ? labelMatches[0] : 0;
        const pageNumber = contentMatch?.pageNumber ?? labelMatch;
        if (!pageNumber || pageNumber < 1 || pageNumber > total) continue;

        const key = `${pageNumber}:${normalizedTitle}`;
        if (seenToc.has(key)) continue;
        seenToc.add(key);
        tocEntries.push({ title, pageNumber, pageLabel: printedLabel, source: 'toc' });
      }
    }

    const usableOutline = outline
      .filter((entry) => entry.pageNumber >= 1 && entry.pageNumber <= total && normalizeChapterTitle(entry.title).length >= 3)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    const chapters = usableOutline.length >= 2 ? usableOutline : tocEntries;
    return { chapters, tocEntries };
  }

  function setChapterNavigation(entries: ChapterNavigationEntry[]): void {
    const byPage = new Map<number, ChapterNavigationEntry>();
    for (const entry of entries) {
      if (entry.pageNumber >= 1 && entry.pageNumber <= totalPages && !byPage.has(entry.pageNumber)) {
        byPage.set(entry.pageNumber, entry);
      }
    }
    chapterNavigation = [...byPage.values()].sort((a, b) => a.pageNumber - b.pageNumber);
    const available = chapterNavigation.length >= 2;
    previousChapterBtn.classList.toggle('hidden', !available);
    nextChapterBtn.classList.toggle('hidden', !available);
    updateScrollIndicators();
  }

  function navigateToPage(pageNumber: number): void {
    const target = Math.max(1, Math.min(totalPages, pageNumber));
    if (!totalPages || target !== pageNumber) return;
    const anchor = document.getElementById(`page-anchor-${target}`);
    if (!anchor) {
      pendingPageNavigation = target;
      showToast(`Page ${target} is still parsing. It will open when ready.`);
      return;
    }
    pendingPageNavigation = null;
    anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function completePendingPageNavigation(pageNumber: number): void {
    if (pendingPageNavigation === pageNumber) navigateToPage(pageNumber);
  }

  function navigateChapter(direction: -1 | 1): void {
    const currentPage = Number(getCurrentReadingPage()?.dataset.page ?? 1);
    const candidates = chapterNavigation.filter((entry) => direction < 0
      ? entry.pageNumber < currentPage
      : entry.pageNumber > currentPage);
    const target = direction < 0 ? candidates.at(-1) : candidates[0];
    if (target) navigateToPage(target.pageNumber);
  }

  function enableContentsLinks(entries: ChapterNavigationEntry[]): void {
    const byTitle = new Map<string, ChapterNavigationEntry[]>();
    for (const entry of entries) {
      const key = normalizeChapterTitle(entry.title);
      const matches = byTitle.get(key) ?? [];
      matches.push(entry);
      byTitle.set(key, matches);
    }

    readerStreamEl.querySelectorAll<HTMLElement>('.reader-toc-row').forEach((row) => {
      const title = normalizeChapterTitle(row.querySelector('.reader-toc-title')?.textContent ?? '');
      const pageLabel = row.querySelector('.reader-toc-page')?.textContent?.trim() ?? '';
      const matches = byTitle.get(title) ?? [];
      const entry = matches.find((match) => match.pageLabel === pageLabel) ?? matches[0];
      if (!entry) return;
      row.classList.add('reader-toc-row-linked');
      row.tabIndex = 0;
      row.setAttribute('role', 'link');
      row.setAttribute('aria-label', `Go to ${entry.title}, page ${entry.pageNumber}`);
      row.onclick = () => navigateToPage(entry.pageNumber);
      row.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          navigateToPage(entry.pageNumber);
        }
      };
    });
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
    },  // <-- ensured ends with );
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

  function formatFolderDisplayName(name: string): string {
    return name.trim().toLocaleLowerCase() === 'englsih' ? 'English' : name;
  }

  function showLibraryView(): void {
    // Cancel any in-flight document parse so background loops never keep running
    flushReadingPositionSave();
    activeParseSessionId++;
    readerStreamEl.classList.add('hidden');
    floatingBarEl.classList.add('hidden');
    loadingBannerEl.classList.add('hidden');
    backToLibraryBtn.classList.add('hidden');
    progressBarEl.style.width = '0%';
    docTitleEl.textContent = 'FlowRead AI';
    const folderLabel = formatFolderDisplayName(activeFolderName);
    docSubtitleEl.textContent =
      libraryBooks.length > 0 || settings.lastOpenedFolder
        ? libraryBooks.length > 0
          ? `${folderLabel} | ${libraryBooks.length} books`
          : `${folderLabel} | Ready`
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

    libraryFolderTitleEl.textContent = formatFolderDisplayName(activeFolderName);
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
      sub.textContent = `${book.format.toUpperCase()} | ${formatBytes(book.sizeBytes)}`;

      metaWrap.appendChild(title);
      metaWrap.appendChild(sub);
      card.appendChild(thumbWrap);
      card.appendChild(metaWrap);
      libraryBooksContainerEl.appendChild(card);

      void loadThumbnail(book.thumbnailKey || book.id).then((saved) => {
        if (saved) { book.thumbnailUrl = saved; setBookThumbnail(book.id, saved); }
        return getBookThumbnail(book);
      }).then((url) => {
        if (!url || token !== thumbnailRenderToken) return;
        const img = document.createElement('img');
        img.src = url;
        img.alt = book.name;
        img.className = 'w-full h-full object-cover object-top bg-white';
        thumbWrap.innerHTML = '';
        thumbWrap.appendChild(img);
      }).catch(() => undefined);
    });
  }

  function handleFolderFiles(fileList: FileList | null): void {
    if (!fileList || fileList.length === 0) return;
    handleFiles(Array.from(fileList));
  }

  function handleFiles(files: File[], selectedFolderName?: string): void {
    if (files.length === 0) { showToast('No files found in that folder.'); return; }
    const books: LibraryBook[] = [];
    let folderName = selectedFolderName || 'Library';

    // Use last opened folder if no files selected (to restore previous session)
    const savedFolder = settings.lastOpenedFolder || 'Library';

    files.forEach((file) => {
      const format = detectDocumentFormat(file);
      if (!format) return;

      // Extract folder name from webkitRelativePath if available
      // (used when files are selected via directory upload or certain browsers)
      let rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';

      // Also try to extract folder from file name if webkitRelativePath is not available
      // (e.g., standard Windows file dialog selection)
      if (!rel) {
        // Get the folder from file name - handle both forward and back slashes
        const name = file.name;
        const windowsPathSep = name.lastIndexOf('\\');
        const unixPathSep = name.lastIndexOf('/');
        const lastSep = Math.max(windowsPathSep, unixPathSep);
        if (lastSep > 0 && lastSep < name.length - 1) {
          folderName = name.substring(0, lastSep);
        } else {
          // If no path separator, try to use the file name as-is or extract folder
          // from the full path if webkitRelativePath was available
          const nameParts = name.split('/');
          if (nameParts.length > 1) {
            folderName = nameParts[0];
          }
        }
      } else if (rel && folderName === 'Library') {
        // Extract folder from relative path (e.g., "FolderName/file.pdf" -> "FolderName")
        folderName = rel.split('/')[0] || rel.split('\\')[0] || 'Library';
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
      // If no files but we have a saved folder, just restore the view
      if (folderName !== 'Library' && savedFolder) {
        libraryBooks = [];
        activeFolderName = folderName || savedFolder;
        showLibraryView();
        showToast(`Restored folder: ${formatFolderDisplayName(folderName)}`);
        return;
      }
      showToast('No supported books (PDF, DOCX, EPUB, MD, TXT) found in that folder.');
      return;
    }

    libraryBooks = books;
    activeFolderName = folderName;

    void saveFolderSnapshot(folderName, books.map((book) => book.file)).catch(() => {
      showToast('Books loaded, but browser storage could not save a refresh copy.');
    });

    settings.lastOpenedFolder = folderName;
    if (!settings.folderPaths.includes(folderName)) settings.folderPaths.push(folderName);
    saveSettings(settings);
    renderSavedFolders();

    showLibraryView();
    showToast(`Loaded ${books.length} books from ${formatFolderDisplayName(folderName)}`);
  }

  async function handleSelectedFile(file: File): Promise<void> {
    flushReadingPositionSave();
    activeResumeKey = `${file.name}:${file.size}:${file.lastModified}`;
    pendingResumePosition = loadReadingPositions()[activeResumeKey] ?? null;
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
    pendingPageNavigation = null;
    setChapterNavigation([]);

    const cacheKey = buildParseCacheKey(file, settings.useMlLayout);
    const cached = await getCachedDocument(cacheKey);
    if (isStale()) return;
    if (cached?.format === 'pdf') totalPages = cached.totalPages;

    if (cached && cached.pages.length > 0 && cached.pages.length === cached.totalPages) {
      totalPages = cached.totalPages;
      docTitleEl.textContent = cached.title;
      docSubtitleEl.textContent = `${cached.format.toUpperCase()} | ${cached.totalPages} ${cached.format === 'pdf' ? 'pages' : 'sections'} | Cached`;
      floatingBarEl.classList.remove('hidden');
      const cachedFirstPage = cached.pages.find((page) => page.pageNumber === 1);
      if (cachedFirstPage) {
        const bookId = `${file.name}:${file.size}:${file.lastModified}`;
        const thumbnail = createPageThumbnail(cachedFirstPage);
        cachedFirstPage.blocks = [{ type: 'figure', src: thumbnail, caption: `${file.name} - first page`, widthRatio: 1, aspectRatio: 220 / 300 }];
        setBookThumbnail(bookId, thumbnail);
        void saveThumbnail(bookId, thumbnail).catch(() => undefined);
      }
      for (const page of cached.pages) {
        if (isStale()) return;
        readerStreamEl.appendChild(
          renderDocumentPage(page, settings, {
            onOpenLightbox: openLightbox,
            onOpenCropModal: (p) => cropper.open(p),
          })
        );
      }
      if (cached.format === 'pdf') {
        const indexes = buildChapterIndexes(cached.pages, cached.chapters ?? [], null, cached.totalPages);
        await saveCachedDocument({
          ...cached,
          complete: true,
          chapters: indexes.chapters,
          tocEntries: indexes.tocEntries,
          cachedAt: Date.now(),
        });
        setChapterNavigation(indexes.chapters);
        enableContentsLinks(indexes.tocEntries);
      }
      restoreReadingPosition();
      loadingBannerEl.classList.add('hidden');
      updateScrollIndicators();
      showToast('Loaded instantly from local cache');
      return;
    }

    const pageRecords = detectDocumentFormat(file) === 'pdf' ? await getCachedPages(cacheKey) : [];
    if (isStale()) return;
    const cachedPageMap = new Map(pageRecords.map((record) => [record.page.pageNumber, record.page]));
    const geometricPageMap = new Map(
      pageRecords.filter((record) => record.stage === 'geometric').map((record) => [record.page.pageNumber, record.page])
    );
    const resumePageNumbers = [...cachedPageMap.keys()].sort((a, b) => a - b);
    for (const page of cachedPageMap.values()) {
      readerStreamEl.appendChild(renderDocumentPage(page, settings, {
        onOpenLightbox: openLightbox,
        onOpenCropModal: (p) => cropper.open(p),
      }));
      restoreReadingPosition();
      completePendingPageNavigation(page.pageNumber);
    }
    const cachedPageNumbers = new Set(pageRecords.map((record) => record.page.pageNumber));
    const allCachedPagesPresent = totalPages > 0 && Array.from(
      { length: totalPages }, (_, index) => index + 1
    ).every((pageNumber) => cachedPageNumbers.has(pageNumber));
    if (cached?.complete && allCachedPagesPresent) {
      setChapterNavigation(cached.chapters ?? []);
      enableContentsLinks(cached.tocEntries ?? []);
    }
    loadingTextEl.textContent = `Parsing ${file.name}...`;
    const collectedPages: DocumentPage[] = [...cachedPageMap.values()];
    let cachedMeta: {
      title: string;
      format: 'pdf' | 'docx' | 'epub' | 'md' | 'txt';
      totalPages: number;
      chapters?: ChapterNavigationEntry[];
      pageLabels?: string[] | null;
    } | null = null;
    const pageCacheWrites: Promise<void>[] = [];

    try {
      setMlLayoutEnabled(false);
      await parseDocumentFile(file, {
        isCancelled: isStale,
        onMetadata: (meta) => {
          if (isStale()) return;
          cachedMeta = meta;
          void saveCachedDocument({
            key: cacheKey,
            title: meta.title,
            format: meta.format,
            totalPages: meta.totalPages,
            pages: [],
            complete: Boolean(cached?.complete && allCachedPagesPresent),
            chapters: cached?.chapters ?? meta.chapters,
            tocEntries: cached?.tocEntries,
            cachedAt: Date.now(),
          });
          totalPages = meta.totalPages;
          docTitleEl.textContent = meta.title;
          docSubtitleEl.textContent = `${meta.format.toUpperCase()} | ${meta.totalPages} ${meta.format === 'pdf' ? 'pages' : 'sections'}`;
          floatingBarEl.classList.remove('hidden');
          updateScrollIndicators();
        },
        onPageReady: (page) => {
          if (!cachedPageMap.has(page.pageNumber)) collectedPages.push(page);
          cachedPageMap.set(page.pageNumber, page);
          geometricPageMap.set(page.pageNumber, page);
          if (detectDocumentFormat(file) === 'pdf') {
            pageCacheWrites.push(saveCachedPage(cacheKey, page, 'geometric'));
          }
          if (isStale()) return;
          if (page.pageNumber === 1) {
            const bookId = `${file.name}:${file.size}:${file.lastModified}`;
            const fallbackThumbnail = createPageThumbnail(page);
            setBookThumbnail(bookId, fallbackThumbnail);
            void saveThumbnail(bookId, fallbackThumbnail).catch(() => undefined);
            // Page one is a source-page image; parsed reading content starts on page two.
            page.blocks = [{
              type: 'figure',
              src: fallbackThumbnail,
              caption: `${file.name} - first page`,
              widthRatio: 1,
              aspectRatio: 220 / 300,
            }];
          }
          const pageEl = renderDocumentPage(page, settings, {
            onOpenLightbox: openLightbox,
            onOpenCropModal: (p) => cropper.open(p),
          });
          readerStreamEl.appendChild(pageEl);
          restoreReadingPosition();
          completePendingPageNavigation(page.pageNumber);
        },
        onProgress: (loaded, total) => {
          if (isStale()) return;
          const pct = total > 0 ? Math.round((loaded / total) * 100) : 100;
          loadingPctEl.textContent = `${pct}%`;
          if (loaded >= total) {
            loadingBannerEl.classList.add('hidden');
          }
        },
        skipPageNumbers: resumePageNumbers,
      });

      const reviewPages = pageRecords
        .filter((record) => record.stage !== 'ml' && (record.page.reviewReasons?.length ?? 0) > 0)
        .map((record) => record.page.pageNumber);
      const mlReviewedPages = new Set(
        pageRecords.filter((record) => record.stage === 'ml').map((record) => record.page.pageNumber)
      );
      for (const page of cachedPageMap.values()) {
        if (page.reviewReasons?.length && !mlReviewedPages.has(page.pageNumber) && !reviewPages.includes(page.pageNumber)) {
          reviewPages.push(page.pageNumber);
        }
      }
      if (!isStale() && settings.useMlLayout && detectDocumentFormat(file) === 'pdf' && reviewPages.length > 0) {
        loadingTextEl.textContent = `Reviewing ${reviewPages.length} complex pages with ML...`;
        const modelMeta = await ensureMlModelReady();
        if (!isStale() && modelMeta) {
          setMlLayoutEnabled(true);
          await parseDocumentFile(file, {
            isCancelled: isStale,
            onlyPageNumbers: reviewPages,
            onMetadata: () => undefined,
            onProgress: (loaded, total) => {
              if (!isStale()) loadingPctEl.textContent = `${Math.round((loaded / Math.max(1, total)) * 100)}%`;
            },
            onPageReady: (page) => {
              const idx = collectedPages.findIndex((p) => p.pageNumber === page.pageNumber);
              if (idx >= 0) collectedPages[idx] = page;
              cachedPageMap.set(page.pageNumber, page);
              pageCacheWrites.push(saveCachedPage(cacheKey, page, 'ml'));
              if (isStale()) return;
              const old = readerStreamEl.querySelector(`#page-anchor-${page.pageNumber}`);
              const refined = renderDocumentPage(page, settings, {
                onOpenLightbox: openLightbox,
                onOpenCropModal: (p) => cropper.open(p),
              });
              if (old) old.replaceWith(refined);
            },
          });
        }
      }
      const finalMeta = cachedMeta as {
        title: string;
        format: 'pdf' | 'docx' | 'epub' | 'md' | 'txt';
        totalPages: number;
        chapters?: ChapterNavigationEntry[];
        pageLabels?: string[] | null;
      } | null;
      if (!isStale() && finalMeta && collectedPages.length > 0) {
        await Promise.all(pageCacheWrites);
        const finalPageRecords = detectDocumentFormat(file) === 'pdf' ? await getCachedPages(cacheKey) : [];
        const finalPageNumbers = new Set(finalPageRecords.map((record) => record.page.pageNumber));
        const allPagesSaved = finalMeta.format === 'pdf' && Array.from(
          { length: finalMeta.totalPages }, (_, index) => index + 1
        ).every((pageNumber) => finalPageNumbers.has(pageNumber));

        if (allPagesSaved && !isStale()) {
          const indexes = buildChapterIndexes(
            finalPageRecords.map((record) => geometricPageMap.get(record.page.pageNumber) ?? record.page),
            finalMeta.chapters ?? [],
            finalMeta.pageLabels ?? null,
            finalMeta.totalPages
          );
          await saveCachedDocument({
            key: cacheKey,
            title: finalMeta.title,
            format: finalMeta.format,
            totalPages: finalMeta.totalPages,
            pages: [],
            complete: true,
            chapters: indexes.chapters,
            tocEntries: indexes.tocEntries,
            cachedAt: Date.now(),
          });
          if (!isStale()) {
            setChapterNavigation(indexes.chapters);
            enableContentsLinks(indexes.tocEntries);
          }
        }
      }
      setMlLayoutEnabled(settings.useMlLayout);
      loadingBannerEl.classList.add('hidden');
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
        label: 'PAGE 1 - 2-COLUMN & PROPORTIONAL SCALE DEMO',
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
                text: 'Multi-column pages are split at the detected vertical gutter so the entire Left Column flows cleanly before the Right Column begins; sentences never interleave across columns.',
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
            runs: [{ text: 'Footer Zone: Copyright 2026 FlowRead AI | Left Footer -> Right Footer' }],
            zone: 'footer',
          },
        ],
      },
    ];

    emptyStateEl.classList.add('hidden');
    readerStreamEl.innerHTML = '';
    readerStreamEl.classList.remove('hidden');
    totalPages = samplePages.length;
    docTitleEl.textContent = 'FlowRead AI - Sample Demo';
    docSubtitleEl.textContent = 'DEMO | 1 page';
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

    let current = 1;
    if (totalPages > 0) {
      const sections = readerStreamEl.querySelectorAll<HTMLElement>('section[data-page]');
      const threshold = window.innerHeight * 0.35;
      sections.forEach((sec) => {
        if (sec.getBoundingClientRect().top <= threshold) {
          current = Number(sec.dataset.page || 1);
        }
      });
      pagePillBtn.textContent = `Page ${current} of ${totalPages}`;
    }

    const hasPreviousChapter = chapterNavigation.some((entry) => entry.pageNumber < current);
    const hasNextChapter = chapterNavigation.some((entry) => entry.pageNumber > current);
    previousPageBtn.disabled = current <= 1;
    nextPageBtn.disabled = totalPages <= 0 || current >= totalPages;
    previousChapterBtn.disabled = !hasPreviousChapter;
    nextChapterBtn.disabled = !hasNextChapter;
    [previousPageBtn, nextPageBtn, previousChapterBtn, nextChapterBtn].forEach((button) => {
      button.classList.toggle('opacity-40', button.disabled);
      button.classList.toggle('cursor-default', button.disabled);
    });
  }

  // Wire Events
  const savedFoldersEl = document.getElementById('savedFolders')!;
  const folderPickerSupportsHandles = typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
  const folderHandles = new Map<string, SavedDirectoryHandle>();

  async function openSavedFolder(name: string, allowPermissionPrompt = true): Promise<void> {
    if (name === '__all_documents__') { await openAllSavedFolders(allowPermissionPrompt); return; }
    if (isNativeAndroid()) {
      try {
        const folder = (await listNativeFolders()).find((entry) => entry.name === name);
        if (!folder) { showToast(`Could not find saved folder ${name}`); return; }
        const content = await loadNativeFolder(folder.uri);
        handleFiles(content.files, content.folder.name);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not reopen Android folder');
      }
      return;
    }
    const handle = folderHandles.get(name) ?? await readFolderHandle(name).catch(() => null) ?? undefined;
    if (handle) {
      try {
        const permission = await handle.queryPermission({ mode: 'read' });
        if (permission !== 'granted' && !allowPermissionPrompt) {
          const snapshot = await loadFolderSnapshot(name).catch(() => []);
          if (snapshot.length) handleFiles(snapshot, name);
          else showToast(`Folder "${name}" is saved. Tap it in Settings to restore access.`);
          return;
        }
        const finalPermission = permission === 'granted' ? permission : await handle.requestPermission({ mode: 'read' });
        if (finalPermission !== 'granted') throw new Error('Folder access was not granted');
        const files: File[] = [];
        for await (const entry of handle.values()) {
          if (entry.kind === 'file' && detectDocumentFormat({ name: entry.name } as File)) files.push(await entry.getFile());
          else if (entry.kind === 'directory') await collectFolderFiles(entry as unknown as SavedDirectoryHandle, files);
        }
        handleFiles(files, name);
        return;
      } catch (err) { showToast(err instanceof Error ? err.message : 'Could not open folder'); return; }
    }
    const snapshot = await loadFolderSnapshot(name).catch(() => []);
    if (snapshot.length) handleFiles(snapshot, name);
    else showToast(`"${name}" is saved. Tap its row in Settings and select the folder to restore access.`);
  }

  async function readFilesForSavedFolder(name: string, allowPermissionPrompt: boolean): Promise<File[]> {
    if (isNativeAndroid()) {
      const folder = (await listNativeFolders()).find((entry) => entry.name === name);
      return folder ? (await loadNativeFolder(folder.uri)).files : [];
    }
    const handle = folderHandles.get(name) ?? await readFolderHandle(name).catch(() => null) ?? undefined;
    if (!handle) return loadFolderSnapshot(name).catch(() => []);
    try {
      let permission = await handle.queryPermission({ mode: 'read' });
      if (permission !== 'granted' && allowPermissionPrompt) permission = await handle.requestPermission({ mode: 'read' });
      if (permission !== 'granted') return loadFolderSnapshot(name).catch(() => []);
      const files: File[] = [];
      for await (const entry of handle.values()) {
        if (entry.kind === 'file' && detectDocumentFormat({ name: entry.name } as File)) files.push(await entry.getFile());
        else if (entry.kind === 'directory') await collectFolderFiles(entry as unknown as SavedDirectoryHandle, files);
      }
      return files;
    } catch {
      return loadFolderSnapshot(name).catch(() => []);
    }
  }

  async function openAllSavedFolders(allowPermissionPrompt: boolean): Promise<void> {
    const allBooks: LibraryBook[] = [];
    for (const folderName of settings.folderPaths) {
      const files = await readFilesForSavedFolder(folderName, allowPermissionPrompt);
      for (const file of files) {
        const format = detectDocumentFormat(file);
        if (!format) continue;
        const baseId = `${file.name}:${file.size}:${file.lastModified}`;
        allBooks.push({
          id: `${folderName}::${baseId}`,
          thumbnailKey: baseId,
          name: file.name,
          format,
          file,
          sizeBytes: file.size,
          lastModified: file.lastModified,
        });
      }
    }
    const unique = [...new Map(allBooks.map((book) => [book.id, book])).values()];
    if (unique.length === 0) { showToast('No documents found in saved folders.'); return; }
    libraryBooks = unique;
    activeFolderName = 'All documents';
    settings.lastOpenedFolder = '__all_documents__';
    saveSettings(settings);
    renderSavedFolders();
    showLibraryView();
  }

  async function chooseFolder(): Promise<void> {
    if (isNativeAndroid()) {
      try {
        const content = await pickNativeFolder();
        if (!settings.folderPaths.includes(content.folder.name)) settings.folderPaths.push(content.folder.name);
        settings.lastOpenedFolder = content.folder.name;
        saveSettings(settings);
        handleFiles(content.files, content.folder.name);
        renderSavedFolders();
      } catch (err) {
        if (!(err instanceof Error && /cancel/i.test(err.message))) {
          showToast(err instanceof Error ? err.message : 'Could not select Android folder');
        }
      }
      return;
    }
    if (folderPickerSupportsHandles) {
      try {
        const picker = (window as unknown as { showDirectoryPicker: () => Promise<SavedDirectoryHandle> }).showDirectoryPicker;
        const handle = await picker.call(window);
        const name = handle.name;
        folderHandles.set(name, handle);
        await persistFolderHandle(name, handle);
        if (!settings.folderPaths.includes(name)) settings.folderPaths.push(name);
        settings.lastOpenedFolder = name;
        const files: File[] = [];
        for await (const entry of handle.values()) {
          if (entry.kind === 'file' && detectDocumentFormat({ name: entry.name } as File)) files.push(await entry.getFile());
          else if (entry.kind === 'directory') await collectFolderFiles(entry as unknown as SavedDirectoryHandle, files);
        }
        handleFiles(files, name);
        renderSavedFolders();
        saveSettings(settings);
      } catch (err) { if ((err as DOMException)?.name !== 'AbortError') showToast('Could not select that folder'); }
    } else folderInput.click();
  }

  function renderSavedFolders(): void {
    savedFoldersEl.innerHTML = '';
    libraryFolderSelect.replaceChildren(new Option('All documents', '__all_documents__'));
    settings.folderPaths = [...new Set(settings.folderPaths.filter((name) => typeof name === 'string' && name.trim()))];
    settings.folderPaths.forEach((name, index) => {
      const displayName = formatFolderDisplayName(name);
      libraryFolderSelect.add(new Option(displayName, name));
      const row = document.createElement('div');
      row.className = 'flex items-center gap-2 min-w-0';
      const open = document.createElement('button'); open.type = 'button';
      open.className = 'min-w-0 flex-1 text-left truncate rounded-lg border border-[var(--border-subtle)] px-2.5 py-2 text-xs hover:border-blue-500';
      open.textContent = displayName; open.title = `Open ${displayName}`; open.addEventListener('click', () => void openSavedFolder(name));
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'shrink-0 rounded-lg border border-[var(--border-subtle)] px-2 py-2 text-xs hover:border-blue-500'; edit.textContent = 'Edit';
      edit.addEventListener('click', () => { void (async () => { settings.folderPaths.splice(index, 1); await deleteFolderHandle(name).catch(() => undefined); await deleteFolderSnapshot(name).catch(() => undefined); folderHandles.delete(name); saveSettings(settings); renderSavedFolders(); await chooseFolder(); })(); });
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'shrink-0 rounded-lg border border-[var(--border-subtle)] px-2 py-2 text-xs text-red-400 hover:bg-red-500/10'; remove.textContent = 'Delete';
      remove.addEventListener('click', () => {
        void (async () => {
          if (isNativeAndroid()) {
            const folder = (await listNativeFolders()).find((entry) => entry.name === name);
            if (folder) await removeNativeFolder(folder.uri);
          }
          settings.folderPaths.splice(index, 1); folderHandles.delete(name);
          await deleteFolderHandle(name).catch(() => undefined);
          await deleteFolderSnapshot(name).catch(() => undefined);
          saveSettings(settings); renderSavedFolders();
        })();
      });
      row.append(open, edit, remove); savedFoldersEl.appendChild(row);
    });
    libraryFolderSelect.add(new Option('+ Add folder...', '__add_folder__'));
    libraryFolderSelect.value = activeFolderName === 'All documents'
      ? '__all_documents__'
      : settings.folderPaths.includes(activeFolderName) ? activeFolderName : '__all_documents__';
  }
  async function collectFolderFiles(handle: SavedDirectoryHandle, files: File[]): Promise<void> {
    for await (const entry of handle.values()) {
      if (entry.kind === 'file' && detectDocumentFormat({ name: entry.name } as File)) files.push(await entry.getFile());
      else if (entry.kind === 'directory') await collectFolderFiles(entry as unknown as SavedDirectoryHandle, files);
    }
  }
  renderSavedFolders();
  libraryFolderSelect.addEventListener('change', () => {
    if (libraryFolderSelect.value === '__add_folder__') {
      libraryFolderSelect.value = activeFolderName === 'All documents' ? '__all_documents__' : activeFolderName;
      void chooseFolder();
      return;
    }
    if (libraryFolderSelect.value) void openSavedFolder(libraryFolderSelect.value);
  });
  document.getElementById('addFolderPathBtn')!.addEventListener('click', () => void chooseFolder());
  document.getElementById('openFileBtn')!.addEventListener('click', () => fileInput.click());
  document.getElementById('emptyOpenBtn')!.addEventListener('click', () => fileInput.click());
  document.getElementById('emptyFolderBtn')!.addEventListener('click', () => void chooseFolder());
  const settingsBackdrop = document.getElementById('settingsBackdrop')!;
  // Move settingsBackdrop declaration above settingsSelectFolderBtn listener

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
  document.getElementById('settingsBtn')!.addEventListener('click', () => {
    settingsBackdrop.classList.remove('hidden');
    createIcons({ icons });
  });
  document.getElementById('closeSettingsBtn')!.addEventListener('click', () => {
    applySettingsToDom();
    settingsBackdrop.classList.add('hidden');
  });
  settingsBackdrop.addEventListener('click', (e) => {
    if (e.target === settingsBackdrop) {
      applySettingsToDom();
      settingsBackdrop.classList.add('hidden');
    }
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

  // ML review runs automatically on flagged pages after geometric parsing.
  function ensureMlModelReady(): Promise<{ name: string; sizeBytes: number } | null> {
    if (!mlInitPromise) {
      mlInitPromise = initMlLayoutFromStorage()
        .catch(() => { mlInitPromise = null; return null; });
    }
    return mlInitPromise;
  }

  document.getElementById('clearParseCacheBtn')!.addEventListener('click', async () => {
    await clearParseCache();
    showToast('Cleared parsed document cache');
  });

  // Jump to Page & Back to Top
  const jumpModal = document.getElementById('jumpModal')!;
  const jumpPageInput = document.getElementById('jumpPageInput') as HTMLInputElement;
  previousPageBtn.addEventListener('click', () => {
    navigateToPage(Number(getCurrentReadingPage()?.dataset.page ?? 1) - 1);
  });
  nextPageBtn.addEventListener('click', () => {
    navigateToPage(Number(getCurrentReadingPage()?.dataset.page ?? 1) + 1);
  });
  previousChapterBtn.addEventListener('click', () => navigateChapter(-1));
  nextChapterBtn.addEventListener('click', () => navigateChapter(1));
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
    navigateToPage(target);
    jumpModal.classList.add('hidden');
  });
  document.getElementById('backToTopBtn')!.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Fullscreen toggle in document view mode
  const fullscreenBtn = document.getElementById('fullscreenBtn') as HTMLButtonElement | null;
  const syncFullscreenUi = (active: boolean) => {
    document.documentElement.classList.toggle('is-fullscreen', active);
    if (!fullscreenBtn) return;
    fullscreenBtn.innerHTML = `<i data-lucide="${active ? 'minimize-2' : 'maximize-2'}" class="w-3.5 h-3.5"></i>`;
    fullscreenBtn.setAttribute('aria-label', active ? 'Exit Fullscreen' : 'Toggle Fullscreen');
    fullscreenBtn.setAttribute('title', active ? 'Exit Fullscreen' : 'Toggle Fullscreen');
    createIcons({ icons });
  };

  fullscreenBtn?.addEventListener('click', async () => {
    const isCurrentlyFullscreen =
      Boolean(document.fullscreenElement) || document.documentElement.classList.contains('is-fullscreen');
    if (isCurrentlyFullscreen) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => undefined);
      }
      syncFullscreenUi(false);
    } else {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => undefined);
      }
      syncFullscreenUi(true);
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.documentElement.classList.contains('is-fullscreen')) {
      syncFullscreenUi(false);
    } else if (document.fullscreenElement) {
      syncFullscreenUi(true);
    }
  });

  // PWA Install / Offline App Shortcut
  interface BeforeInstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  }
  let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  const installAppBtn = document.getElementById('installAppBtn') as HTMLButtonElement | null;
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);

  if (!isNativeAndroid() && !isStandalone && installAppBtn) {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e as BeforeInstallPromptEvent;
      installAppBtn.classList.remove('hidden');
    });

    // On iOS Safari (no beforeinstallprompt), still show button with instructions
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIos) {
      installAppBtn.classList.remove('hidden');
    }

    installAppBtn.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          installAppBtn.classList.add('hidden');
          showToast('FlowRead installed as offline app');
        }
        deferredInstallPrompt = null;
      } else {
        showToast('Tap Share, then "Add to Home Screen" to install offline');
      }
    });
  }

  // Register Service Worker for offline PWA support in browser
  if (!isNativeAndroid() && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }

  window.addEventListener('scroll', () => {
    updateScrollIndicators();
    scheduleReadingPositionSave();
  }, { passive: true });
  window.addEventListener('pagehide', flushReadingPositionSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushReadingPositionSave();
  });

  // Init
  applySettingsToDom();
  createIcons({ icons });
  document.documentElement.classList.add('app-ready');

  // Android's SAF URI grants live in native preferences while the visible list
  // lives in WebView storage. Reconcile them on every launch so folders survive
  // process restarts and the library can restore all saved Android folders.
  if (isNativeAndroid()) {
    void (async () => {
      try {
        const nativeFolders = await listNativeFolders();
        const names = [...new Set(nativeFolders.map((folder) => folder.name).filter(Boolean))];
        const merged = [...new Set([...settings.folderPaths, ...names])];
        if (merged.length !== settings.folderPaths.length) {
          settings.folderPaths = merged;
          saveSettings(settings);
        }
        renderSavedFolders();

        if (names.length > 0) {
          settings.lastOpenedFolder = '__all_documents__';
          saveSettings(settings);
          activeFolderName = 'All documents';
          await openAllSavedFolders(false);
        } else if (settings.lastOpenedFolder) {
          activeFolderName = settings.lastOpenedFolder;
          showLibraryView();
          await openSavedFolder(settings.lastOpenedFolder, false);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not restore saved Android folders');
      }
    })();
  } else if (settings.lastOpenedFolder) {
    activeFolderName = settings.lastOpenedFolder;
    showLibraryView();
    void openSavedFolder(settings.lastOpenedFolder, false);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
