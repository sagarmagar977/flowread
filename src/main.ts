import './styles/main.css';
import { createIcons, icons } from 'lucide';
import { parseDocumentFile } from './parsers';
import type { DocumentPage, FontFamilyMode, ReaderSettings, ThemeMode } from './types/document';
import { initCropper } from './ui/cropper';
import {
  createFigureElement,
  refreshColoredSpans,
  refreshProportionalImages,
  renderDocumentPage,
} from './ui/renderer';

const STORAGE_KEY = 'flowread_settings_v1';

const defaultSettings: ReaderSettings = {
  theme: 'dark',
  fontSize: 18,
  fontFamily: 'sans',
  preserveColors: true,
  proportionalImages: true,
};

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

const docTitleEl = document.getElementById('docTitle')!;
const docSubtitleEl = document.getElementById('docSubtitle')!;
const emptyStateEl = document.getElementById('emptyState')!;
const dropZoneEl = document.getElementById('dropZone')!;
const loadingBannerEl = document.getElementById('loadingBanner')!;
const loadingTextEl = document.getElementById('loadingText')!;
const loadingPctEl = document.getElementById('loadingPct')!;
const readerStreamEl = document.getElementById('readerStream')!;
const floatingBarEl = document.getElementById('floatingBar')!;
const pagePillBtn = document.getElementById('pagePillBtn')!;
const progressBarEl = document.getElementById('readingProgressBar')!;
const fileInput = document.getElementById('fileInput') as HTMLInputElement;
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

  refreshColoredSpans(readerStreamEl, settings);
  refreshProportionalImages(readerStreamEl, settings);
  saveSettings(settings);
}

async function handleSelectedFile(file: File): Promise<void> {
  emptyStateEl.classList.add('hidden');
  readerStreamEl.innerHTML = '';
  readerStreamEl.classList.remove('hidden');
  loadingBannerEl.classList.remove('hidden');
  loadingTextEl.textContent = `Parsing ${file.name}...`;
  loadingPctEl.textContent = '0%';
  floatingBarEl.classList.add('hidden');
  totalPages = 0;

  try {
    await parseDocumentFile(file, {
      onMetadata: (meta) => {
        totalPages = meta.totalPages;
        docTitleEl.textContent = meta.title;
        docSubtitleEl.textContent = `${meta.format.toUpperCase()} • ${meta.totalPages} ${
          meta.format === 'pdf' ? 'pages' : 'sections'
        }`;
        floatingBarEl.classList.remove('hidden');
        updateScrollIndicators();
      },
      onPageReady: (page) => {
        const pageEl = renderDocumentPage(page, settings, {
          onOpenLightbox: openLightbox,
          onOpenCropModal: (p) => cropper.open(p),
        });
        readerStreamEl.appendChild(pageEl);
      },
      onProgress: (loaded, total) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 100;
        loadingPctEl.textContent = `${pct}%`;
        if (loaded >= total) {
          loadingBannerEl.classList.add('hidden');
        }
      },
    });
  } catch (err) {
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
document.getElementById('sampleBtn')!.addEventListener('click', loadSampleDemo);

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
