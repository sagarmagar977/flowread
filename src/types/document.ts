export type DocumentFormat = 'pdf' | 'docx' | 'epub' | 'md' | 'txt';

export type ThemeMode = 'light' | 'sepia' | 'dark';
export type FontFamilyMode = 'sans' | 'serif';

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

export interface HeadingBlock {
  type: 'heading';
  level: 1 | 2 | 3;
  runs: TextRun[];
  zone?: 'header' | 'body' | 'footer';
}

export interface ParagraphBlock {
  type: 'paragraph';
  runs: TextRun[];
  zone?: 'header' | 'body' | 'footer';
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
  removable?: boolean;
}

export type ContentBlock =
  | HeadingBlock
  | ParagraphBlock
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
}

export interface ReaderSettings {
  theme: ThemeMode;
  fontSize: number;
  fontFamily: FontFamilyMode;
  preserveColors: boolean;
  /** When true, images scale by their exact original page-width ratio; when false, fit full width */
  proportionalImages: boolean;
}

export interface ParseCallbacks {
  onMetadata: (meta: { title: string; format: DocumentFormat; totalPages: number }) => void;
  onPageReady: (page: DocumentPage) => void;
  onProgress: (loaded: number, total: number) => void;
}
