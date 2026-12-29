import { getUUID } from './../utils/id.js';
import { processImage } from "./../imageProcessor/imageProcessor.js"; // your pipeline helper
import Database from './../../core/database.js';

/**
 * Build payload for updateImage.php, including ONLY entries missing imgUrls.
 * - An entry is considered missing if imgUrls is undefined, null, or an empty array.
 * - noLiveUrls is derived from current imgUrls length (0 when missing).
 *
 * @param {Array} finalResults entries from searchDicts
 * @returns {{ items: Array<{ phraseID:number, phrase:string, returning_phrase:string|null, defi:boolean, search_query:string, noLiveUrls:number }> }}
 */
export function buildUpdateImagePayload(finalResults) {
  const items = finalResults
    .filter(entry => {
      const urls = entry.imgUrls;
      // include if imgUrls is missing, null, or empty
      return urls == null || (Array.isArray(urls) && urls.length === 0);
    })
    .map((entry, idx) => {
      const urls = Array.isArray(entry.imgUrls) ? entry.imgUrls : [];
      const liveCount = urls.length; // simple count; could be refined if you validate URLs

      return {
        phraseID: entry.phraseID ?? idx,
        phrase: entry.phrase,
        returning_phrase: entry.returning_phrase ?? null,
        defi: !!entry.defi,
        search_query: '',          // default; can be filled if you support custom queries
        noLiveUrls: liveCount      // 0 for missing/empty, otherwise current count
      };
    });

  return { items };
}


export function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}


export async function checkImagesAlive(arrOfObjects) {
  let totalAlive = 0, totalCompactAlive = 0;
  
  try {
    const promises = arrOfObjects.map(async (item) => {
      const result = await checkImage(item.url, { mode: "head", timeout: 3000 });
      if (result.ok) {
        totalAlive++;
        if (item.source === "compact") totalCompactAlive++;
        return item;
      } else {
        console.log("Image is broken:", result.url);
        return null;
      }
    });

    const resolved = await Promise.all(promises);
    return { 
        aliveItems: resolved.filter(Boolean),
        totalAlive,
        totalCompactAlive
    };
  } 
  catch (e) {
    console.log(e);
  }
}

/**
 * Check if an image URL is alive.
 * @param {string} url The image URL to check.
 * @param {object} options { mode: "head" | "full", timeout: number }
 * @returns {Promise<{url: string, ok: boolean, timeout?: boolean}>}
 */
export async function checkImage(url, { mode = "head", timeout = 3000 } = {}) {
  if (mode === "head") {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);

    try {
      const res = await fetch(url, { method: "HEAD", signal: controller.signal });
      clearTimeout(id);
      return { url, ok: res.ok };
    } catch (err) {
      clearTimeout(id);
      return { url, ok: false, timeout: err.name === "AbortError" };
    }
  } else {
    return new Promise((resolve) => {
      const img = new Image();
      let timer = setTimeout(() => {
        img.onload = null;
        img.onerror = null;
        resolve({ url, ok: false, timeout: true });
      }, timeout);

      img.onload = () => {
        clearTimeout(timer);
        resolve({ url, ok: true });
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve({ url, ok: false });
      };

      img.src = url;
    });
  }
}

export function normalizeUrlsDataFromServer(phrase, arr) {
  const result = [];  

  arr?.forEach(url => {    
    if (url.includes("http")) {
      result.push({
        id: `${phrase.slice(0, phrase.length < 8 ? phrase.length : 8)}_${getUUID(6)}`,
        t: "web",
        url: url
      });
    } else {      
      result.push({
        id: `${phrase.slice(0, phrase.length < 8 ? phrase.length : 8)}_${getUUID(6)}`,
        t: "web",
        source: "compact",
        url: reverseTransform(url)       
      });
    }
  });
  return result;
}

export function reverseTransform(shortCode) {
  try {
    const [style, payload] = shortCode.split(":"); 
    const match = payload?.match(/^(tse\d+)_([A-Z]{3})\.([A-Za-z0-9%._\-]+)/);
    if (!match) throw new Error("Invalid short code format");

    const tse = match[1];  
    const type = match[2];  
    const id = match[3];    
    const suffix = "?w=400&c=7&r=0&o=5&pid=1.7";

    if (style === "p") {
      return `https://${tse}.mm.bing.net/th/id/${type}.${id}${suffix}`;
    } else if (style === "q") {
      return `https://${tse}.mm.bing.net/th?id=${type}.${id}${suffix}`;
    } else {
      throw new Error("Unknown style type in short code"); 
    }
  } catch (e) {
    console.log(e);
  }
}

/**
 * Downloads and stages images in-memory (stagedBlobsMap) or saves directly if no map provided.
 */
export async function downloadAndSaveImages(component, phraseID, phrase, items, stagedBlobsMap = null) {
  const success = [];
  const failed = [];

  for (const item of items) {
    try {
      const res = await fetch(item.url, { mode: "cors" });
      if (!res.ok) throw new Error("Network error");
      const rawBlob = await res.blob();

      let finalBlob = rawBlob;
      let meta = { skippedProcessing: false };

      if (rawBlob.type === "image/gif" || rawBlob.type === "image/webp") {
        meta.skippedProcessing = true;
        meta.size = rawBlob.size;
      } else {
        const processed = await processImage(rawBlob, {
          maxWidth: 1200,
          quality: 85,
          convert: true
        });
        finalBlob = processed.blob;
        meta = processed.meta;
      }

      const blobEntry = { 
        id: item.id, 
        blob: finalBlob, 
        updatedAt: Date.now() 
      };

      if (stagedBlobsMap) {
        // Stage in memory
        stagedBlobsMap.set(item.id, blobEntry);
      } else {
        // Immediate fallback save to DB
        await Database.init();
        const existingRecords = await Database.getImagesByPhrase(phraseID);
        let record = existingRecords[0];
        if (!record) {
          record = {
            imgID: `${phrase.slice(0, phrase.length < 10 ? phrase.length : 10)}_${getUUID(20)}`,
            phraseID,
            phrase,
            blob: []
          };
        }
        const existing = record.blob.find(b => b.id === item.id);
        if (existing) {
          existing.blob = finalBlob;
          existing.updatedAt = Date.now();
        } else {
          record.blob.push(blobEntry);
        }
        await Database.saveImageBlob(record);
      }

      success.push({ ...item, meta });
    } catch (err) {
      console.error("Failed to process image:", err);
      failed.push(item);
    }
  }

  return { success, failed };
}

export async function removeImageBlobEntry(phraseID, blobIDs) {
  try {
    await Database.init();
    const records = await Database.getImagesByPhrase(phraseID);
    if (!records || !records.length) return false;
    const record = records[0];
    const removeSet = new Set(blobIDs);
    record.blob = record.blob.filter(b => !removeSet.has(b.id));
    record.updatedAt = Date.now();
    await Database.saveImageBlob(record);
    return true;
  } catch (e) {
    return `Error: ${e}`;
  }
}

export async function getBlobImageUrl(phraseID, blobID, stagedBlobsMap = null, timer = 120) {
  // 1. Check in-memory staging map first (Zero DB reads during editing)
  if (stagedBlobsMap && stagedBlobsMap.has(blobID)) {
    const entry = stagedBlobsMap.get(blobID);
    const blob = entry.blob || entry;
    const url = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(url), timer * 1000);
    return url;
  }

  // 2. Fallback to DB
  await Database.init();
  const records = await Database.getImagesByPhrase(phraseID);
  const record = records[0];
  if (!record) return null;

  const blobObj = record.blob.find(b => b.id === blobID);
  if (!blobObj) return null;

  const url = URL.createObjectURL(blobObj.blob);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, timer * 1000);

  return url;
}

export async function normalizeBlobItems(entry, stagedBlobsMap = null) {
  const cooked = await Promise.all(entry.image.data.map(async item => {
    if (item.t === "web") {
      return { ...item, url: item.url };
    } else {
      const blobUrl = await getBlobImageUrl(entry.phraseID, item.id, stagedBlobsMap); 
      return { ...item, url_blob: blobUrl };
    }
  }));
  return { ...entry, image: { data: cooked } };
}

/**
 * Checks if the staged image blobs map differs from the initial DB snapshot IDs.
 */
export function hasImageBlobChanges(initialBlobIds, stagedBlobs) {
  const currentIds = Array.from(stagedBlobs.keys());
  if (currentIds.length !== initialBlobIds.size) return true;
  for (const id of currentIds) {
    if (!initialBlobIds.has(id)) return true;
  }
  return false;
}

/**
 * Commits the in-memory staged image blobs to IndexedDB once upon confirm.
 */
export async function commitStagedImageBlobs(phraseID, phrase, stagedBlobs) {
  await Database.init();
  const records = await Database.getImagesByPhrase(phraseID);
  let record = records[0];

  if (!record) {
    record = {
      imgID: `${phrase.slice(0, Math.min(phrase.length, 10))}_${getUUID(20)}`,
      phraseID,
      phrase,
      blob: []
    };
  }

  record.updatedAt = Date.now();
  record.blob = Array.from(stagedBlobs.values());

  await Database.saveImageBlob(record);
  return record;
}