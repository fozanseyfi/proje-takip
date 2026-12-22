/**
 * Bulut öncesi yerel verinin güvenlik kopyası — IndexedDB'de.
 *
 * localStorage ~5 MB ile sınırlı; büyük bir "ges-store"u ikinci kez localStorage'a
 * kopyalamak kotayı aşıyordu ("exceeded the quota"). IndexedDB'nin sınırı çok
 * daha yüksek ve kopya ana veriye dokunmadan saklanır.
 */

const DB = "ges-precloud";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB açılamadı"));
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    t.onerror = () => reject(t.error ?? req.error);
    t.onabort = () => reject(t.error ?? new Error("IndexedDB işlemi iptal edildi"));
  });
}

export const backupGet = (key: string) => run<string | undefined>("readonly", (s) => s.get(key));
export const backupSet = (key: string, value: string) => run("readwrite", (s) => s.put(value, key));
export const backupDel = (key: string) => run("readwrite", (s) => s.delete(key));
