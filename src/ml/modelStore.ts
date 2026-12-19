const DB_NAME = 'flowread_ml_models';
const STORE_NAME = 'models';
const MODEL_KEY = 'layout_onnx_model';
const META_KEY = 'layout_onnx_meta';

export interface StoredModelMeta {
  name: string;
  sizeBytes: number;
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function saveLayoutModel(name: string, bytes: ArrayBuffer): Promise<StoredModelMeta> {
  const db = await openDb();
  const meta: StoredModelMeta = {
    name,
    sizeBytes: bytes.byteLength,
    updatedAt: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(bytes, MODEL_KEY);
    store.put(meta, META_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to store ONNX model'));
  });
  db.close();
  return meta;
}

export async function loadLayoutModelBytes(): Promise<ArrayBuffer | null> {
  const db = await openDb();
  const result = await new Promise<ArrayBuffer | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(MODEL_KEY);
    req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to read ONNX model'));
  });
  db.close();
  return result;
}

export async function getLayoutModelMeta(): Promise<StoredModelMeta | null> {
  try {
    const db = await openDb();
    const result = await new Promise<StoredModelMeta | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(META_KEY);
      req.onsuccess = () => resolve((req.result as StoredModelMeta | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read model metadata'));
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

export async function deleteLayoutModel(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(MODEL_KEY);
    store.delete(META_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete ONNX model'));
  });
  db.close();
}
