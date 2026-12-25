export type DocumentFormat = 'pdf' | 'docx' | 'epub' | 'md' | 'txt';

export type ThemeMode = 'light' | 'sepia' | 'dark';
export type FontFamilyMode = 'sans' | 'serif';
export type LibraryViewMode = 'grid' | 'list';
export type LibraryGridSize = 'small' | 'medium' | 'large';
export type LibrarySortMode = 'name' | 'added' | 'opened';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface TextRun {
  text: string;
  isMono?: boolean;
  isBold?: boolean;
  isItalic?: boolean;
  color?: RgbColor | null;
}

export type TextAlign = 'left' | 'center' | 'right' | 'justify';

export interface HeadingBlock {
  type: 'heading';
  level: 1 | 2 | 3;
  runs: TextRun[];
  zone?: 'header' | 'body' | 'footer';
  align?: TextAlign;
}

export interface ParagraphBlock {
  type: 'paragraph';
  runs: TextRun[];
  zone?: 'header' | 'body' | 'footer';
  align?: TextAlign;
  /** Optional relative left indent (0 .. 0.3) matching original PDF layout */
  indent?: number;
}

export interface BlockquoteBlock {
  type: 'blockquote';
  runs: TextRun[];
}

export interface ListItemBlock {
  type: 'list-item';
  bullet: string;
  runs: TextRun[];
}

export interface TocRowBlock {
  type: 'toc-row';
  titleRuns: TextRun[];
  pageLabel: string;
}

export interface CodeBlock {
  type: 'code';
  language?: string;
  code: string;
}

export interface TableBlock {
  type: 'table';
  headers: string[];
  rows: string[][];
}

export interface FigureBlock {
  type: 'figure';
  src: string;
  caption: string;
  /** Ratio of drawn width on original page to original page width (0.04 .. 1.0) */
  widthRatio: number;
  /** Natural/drawn aspect ratio (width / height) */
  aspectRatio: number;
  /** Original drawn width in PDF points (or px) for proportional reference */
  originalWidth?: number;
  originalHeight?: number;
  align?: TextAlign;
  removable?: boolean;
}

export type ContentBlock =
  | HeadingBlock
  | ParagraphBlock
  | BlockquoteBlock
  | ListItemBlock
  | TocRowBlock
  | CodeBlock
  | TableBlock
  | FigureBlock;

export interface DocumentPage {
  pageNumber: number;
  label?: string;
  blocks: ContentBlock[];
  /** True if this page comes from a PDF and supports the interactive cropper */
  supportsCrop?: boolean;
  /** Lightweight geometric signals used to decide whether ML review may help. */
  reviewReasons?: string[];
}

export interface ChapterNavigationEntry {
  title: string;
  pageNumber: number;
  source: 'outline' | 'toc';
  pageLabel?: string;
}

export interface ReaderSettings {
  theme: ThemeMode;
  fontSize: number;
  fontFamily: FontFamilyMode;
  preserveColors: boolean;
  /** When true, images scale by their exact original page-width ratio; when false, fit full width */
  proportionalImages: boolean;
  /** When true and a local ONNX layout model is loaded, use ML bounding-box layout detection */
  useMlLayout: boolean;
  libraryView: LibraryViewMode;
  libraryGridSize: LibraryGridSize;
  librarySort: LibrarySortMode;
  /** Last opened folder path for quick access on restart */
  lastOpenedFolder: string;
  /** Array of folder paths to automatically scan for documents on startup */
  folderPaths: string[];
}

export interface ParseCallbacks {
  onMetadata: (meta: {
    title: string;
    format: DocumentFormat;
    totalPages: number;
    chapters?: ChapterNavigationEntry[];
    pageLabels?: string[] | null;
  }) => void;
  onPageReady: (page: DocumentPage) => void;
  onProgress: (loaded: number, total: number) => void;
  isCancelled?: () => boolean;
  /** Pages already saved in the page cache and safe to skip. */
  skipPageNumbers?: number[];
  /** When present, parse only these pages (used by the selective ML review pass). */
  onlyPageNumbers?: number[];
}
