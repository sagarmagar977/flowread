import type { DocumentFormat, DocumentPage } from '../types/document';

const DB_NAME = 'flowread_parse_cache';
const STORE_NAME = 'documents';

export interface CachedDocument {
  key: string;
  title: string;
  format: DocumentFormat;
  totalPages: number;
  pages: DocumentPage[];
  cachedAt: number;
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open parse cache DB'));
  });
}

export function buildParseCacheKey(file: File, useMlLayout: boolean): string {
  const mode = useMlLayout ? 'ml' : 'geo';
  return `${file.name}:${file.size}:${file.lastModified}:${mode}:pdf-region-context-v10`;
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
    // Ignore quota errors on very large image-heavy PDFs
  }
}

export async function clearParseCache(): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear parse cache'));
    });
    db.close();
  } catch {
    // Ignore
  }
}
