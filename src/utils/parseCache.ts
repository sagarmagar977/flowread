import type { ChapterNavigationEntry, DocumentFormat, DocumentPage } from '../types/document';

const DB_NAME = 'flowread_parse_cache';
const DB_VERSION = 3;
const STORE_NAME = 'documents';
const PAGE_STORE_NAME = 'pages';

export interface CachedDocument {
  key: string;
  title: string;
  format: DocumentFormat;
  totalPages: number;
  pages: DocumentPage[];
  complete?: boolean;
  chapters?: ChapterNavigationEntry[];
  tocEntries?: ChapterNavigationEntry[];
  cachedAt: number;
}

export interface CachedPageRecord {
  key: string;
  documentKey: string;
  page: DocumentPage;
  stage: 'geometric' | 'ml';
  cachedAt: number;
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      const pages = db.objectStoreNames.contains(PAGE_STORE_NAME)
        ? req.transaction!.objectStore(PAGE_STORE_NAME)
        : db.createObjectStore(PAGE_STORE_NAME);
      if (!pages.indexNames.contains('byDocument')) pages.createIndex('byDocument', 'documentKey');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open parse cache DB'));
  });
}

export function buildParseCacheKey(file: File, useMlLayout: boolean): string {
  const mode = useMlLayout ? 'ml' : 'geo';
  return `${file.name}:${file.size}:${file.lastModified}:${mode}:pdf-region-context-v12`;
}

export async function getCachedDocument(key: string): Promise<CachedDocument | null> {
  try {
    const db = await openCacheDb();
    const doc = await new Promise<CachedDocument | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as CachedDocument | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read parse cache'));
    });
    db.close();
    return doc;
  } catch {
    return null;
  }
}

export async function getCachedPages(documentKey: string): Promise<CachedPageRecord[]> {
  try {
    const db = await openCacheDb();
    const records = await new Promise<CachedPageRecord[]>((resolve, reject) => {
      const tx = db.transaction(PAGE_STORE_NAME, 'readonly');
      const req = tx.objectStore(PAGE_STORE_NAME).index('byDocument').getAll(IDBKeyRange.only(documentKey));
      req.onsuccess = () => resolve(req.result as CachedPageRecord[]);
      req.onerror = () => reject(req.error ?? new Error('Failed to read cached pages'));
    });
    db.close();
    return records.sort((a, b) => a.page.pageNumber - b.page.pageNumber);
  } catch {
    return [];
  }
}

export async function saveCachedPage(
  documentKey: string,
  page: DocumentPage,
  stage: CachedPageRecord['stage'] = 'geometric'
): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PAGE_STORE_NAME, 'readwrite');
      const key = `${documentKey}:${String(page.pageNumber).padStart(6, '0')}`;
      tx.objectStore(PAGE_STORE_NAME).put({ key, documentKey, page, stage, cachedAt: Date.now() } satisfies CachedPageRecord, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save cached page'));
    });
    db.close();
  } catch {
    // Continue parsing if browser storage is full or unavailable.
  }
}

export async function saveCachedDocument(doc: CachedDocument): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(doc, doc.key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save parse cache'));
    });
    db.close();
  } catch {
    // Ignore quota errors on very large image-heavy PDFs.
  }
}

export async function clearParseCache(): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAGE_STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.objectStore(PAGE_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear parse cache'));
    });
    db.close();
  } catch {
    // Ignore.
  }
}
