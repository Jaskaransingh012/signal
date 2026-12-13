export type BrowserKeys = {
  publishPending?: boolean;
  identity: CryptoKeyPair;
  signing: CryptoKeyPair;
  preKey: CryptoKeyPair;
  oneTime: Record<string, CryptoKeyPair>;
};

export type ContactPin = {
  identity: string;
  signing: string;
  verified: boolean;
  changed: boolean;
  previous?: { identity: string; signing: string }[];
};

let opened: Promise<IDBDatabase> | undefined;

function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("signal-encryption", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    opened = undefined;
    throw error;
  }));
}

export async function getKeyRecord<T>(key: string): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("keys", "readonly")
      .objectStore("keys")
      .get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function updateKeyRecord<T>(
  key: string,
  mutate: (before: T | undefined) => T,
): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("keys", "readwrite");
    const store = transaction.objectStore("keys");
    const request = store.get(key);
    let value: T;
    request.onsuccess = () => {
      try {
        value = mutate(request.result as T | undefined);
        store.put(value, key);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => resolve(value);
    transaction.onabort = () =>
      reject(transaction.error || new Error("Could not store encryption keys"));
  });
}
