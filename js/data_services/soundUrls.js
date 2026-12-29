
import { checkMedia } from './../utils/urls.js';
import { getUUID } from './../utils/id.js';
import Database from './../../core/database.js';
import { getCommitTimestampUTC } from './../utils/time.js';


// Define a mapping of domain substrings to provider names
const ORIGIN_MAP = {
  "cambridge.org": "Cambridge",
  "oxforddictionaries.com": "Oxford",
  "onelook.com": "OneLook",
  "yourdictionary.com": "YourDictionary",
  "sfdict.com": "SFDict",
  "tfd.com": "TFD",
  "amazonaws.com": "Vocabulary (AWS)"
};

function normalizeUrlOrId(item) {
  // If it's a blob or has no URL, fall back to its id
  if (!item.url || item.t !== "web") {
    return item.id;
  }
  try {
    const url = new URL(item.url.trim());
    return url.hostname + "/" + url.pathname.split("/").pop();
  } catch {
    return item.url;
  }
}

export function getUniqueLinks(soundArray) {
  const unique = Array.from(
    new Map(
      soundArray.map(item => [normalizeUrlOrId(item), item])
    ).values()
  );
  return unique;
}


export async function mapTableSoundData(phraseID, soundArray) {
  
  if (soundArray===undefined || soundArray.length===0) return;
  await Database.init();
  // Step 1: load blobs for this phraseID
  const blobRecords = await Database.getSoundsByPhrase(phraseID);
  // console.log(blobRecords);

  const blobItems = blobRecords[0]?.blob || [];
  // console.log(blobItems);
  // Step 2: collect IDs already present in soundArray
  const existingIds = new Set(soundArray.map(item => item.id));

  // Step 3: add missing blob items
  const merged = [
    ...soundArray,
    ...blobItems.filter(b => !existingIds.has(b.id))
  ];

  // console.log(merged);

  // Step 4: deduplicate by URL
  const unique = getUniqueLinks(merged);

  // Step 5: enrich with origin/accent/alive/order
  const results = await Promise.all(
    unique.map(async (item, index) => {
      const { origin, accent } = await getSoundOriginAndAccent(item);
      let alive;
      if (item.t==="web") alive = await checkMedia(item.url,"audio",700);  
      return { ...item, origin, accent, order: index, ...(alive? { alive: alive} : {}) };
    })
  );

  return results;
}

export async function getSoundOriginAndAccent(item) {
  if (item.t!=="web") return { origin: item.origin, accent: item.accent}; 
  if (item.origin && item.accent) return { origin: item.origin, accent: item.accent};  
  const url = item.url;
  if (!url) return { origin:"-", accent:"-",alive: "-"};
  let origin = "-";
  let accent = "?";
  let alive = false;

  // Normalize URL for easier matching
  const lowerUrl = url.toLowerCase();

  // 1. Try to match against known providers
  for (const [key, value] of Object.entries(ORIGIN_MAP)) {
    if (lowerUrl.includes(key)) {
      origin = value;
      break;
    }
  }

  // 2. If no match, guess origin from hostname
  if (origin === "-") {
    try {
      const hostname = new URL(url).hostname;
      // Take the main domain part (e.g. dictionary.cambridge.org → cambridge.org)
      const parts = hostname.split(".");
      origin = parts.slice(-2).join("."); // fallback like "example.com"
    } catch {
      origin = "-";
    }
  }

  // 3. Guess accent from path or filename
  if (lowerUrl.includes("/us/") || lowerUrl.includes("american") || lowerUrl.includes("us_pron")) {
    accent = "US";
  } else if (lowerUrl.includes("/uk/") || lowerUrl.includes("british") || lowerUrl.includes("uk_pron")) {
    accent = "UK";
  }

  // 4. Check if URL is alive 
  // alive = await checkMedia(url,"audio",500);
  return { origin, accent };
}

export async function downloadAndSaveSound(component, phraseID, phrase, items) {
  // console.log(items);
  const success = [];
  const failed = [];

  await Database.init();

  // Step 1: check if we already have a record for this phrase
  const existingRecords = await Database.getSoundsByPhrase(phraseID);
  console.log(existingRecords);
  let record = existingRecords[0];

  if (!record) {
    record = {
      soundID: `${phrase.slice(0, phrase.length < 10 ? phrase.length : 10)}_${getUUID(20)}`,
      phraseID,
      phrase,
      blob: []
    };
  }

  // Step 2: loop items
for (const item of items) {
  try {
    let rawBlob;

    try {
      // Try direct fetch first
      const res = await fetch(item.url, { mode: "cors" });
      if (!res.ok) throw new Error("Network error");
      rawBlob = await res.blob();
      console.log('success get Blob',rawBlob);
    } catch (fetchErr) {
      // Fallback: capture via MediaRecorder
      // rawBlob = await captureAudioWithMediaRecorder(item.url);
      const captured = await proceedToCapture(item.url, item.id); 
      if (!captured) throw new Error("Capture failed"); 
      rawBlob = captured.blob;
      console.log('success get Blob  fallback proceedToCapture',rawBlob);
    }

    console.log(`record`,record);
    const processedBlob = rawBlob;

    const meta = { size: rawBlob.size, type: rawBlob.type };
    console.log(`meta`,meta);
    const existing = record.blob.find(b => b.id === item.id);
    console.log(`existing`,existing);
    if (existing) {
      existing.blob = processedBlob;
    } else {
      record.blob.push({ id: item.id, blob: processedBlob, updatedAt: Date.now() });
    }

    console.log(`record`,record);

    await Database.saveSoundBlob(record);
    success.push({ ...item, meta });
  } catch (err) {
    failed.push(item);
  }
}
  return { success, failed };
}

export async function removeSoundBlobEntry(phraseID, blobIDs) {
  try {
    await Database.init();
    const records = await Database.getSoundsByPhrase(phraseID);
    if (!records || !records.length) return false;
    const record = records[0];
    const removeSet = new Set(blobIDs);
    record.blob = record.blob.filter(b => !removeSet.has(b.id));
    await Database.saveSoundBlob(record);
    console.log(`success`);
    return true;
  } catch (e) {
    console.log(`error`);
    return `Error: ${e}`;
  }
}

export async function getSoundUrl(phraseID, blobID) {
  await Database.init();
  const records = await Database.getSoundsByPhrase(phraseID);
  const record = records[0];
  if (!record) return null;

  const blobObj = record.blob.find(b => b.id === blobID);
  if (!blobObj) return null;

  const url = URL.createObjectURL(blobObj.blob);
  return url;
}

 export async function captureAudioWithMediaRecorder(url) {
      return new Promise((resolve, reject) => {
        console.log("[captureAudio] starting with URL:", url);
        try {
          const audio = new Audio(url);
          audio.crossOrigin = "anonymous";

          const ctx = new AudioContext();
          console.log("[captureAudio] AudioContext created");

          const source = ctx.createMediaElementSource(audio);
          const dest = ctx.createMediaStreamDestination();
          source.connect(dest);
          source.connect(ctx.destination);
          console.log("[captureAudio] audio source connected");

          const recorder = new MediaRecorder(dest.stream);
          const chunks = [];

          recorder.ondataavailable = e => {
            console.log("[captureAudio] dataavailable event:", e.data.size);
            if (e.data.size > 0) chunks.push(e.data);
          };

          recorder.onstop = () => {
            console.log("[captureAudio] recorder stopped, chunks:", chunks.length);
            const blob = new Blob(chunks, { type: "audio/webm" });
            console.log("[captureAudio] blob created, size:", blob.size);
            resolve(blob);
          };

          recorder.onerror = e => {
            console.error("[captureAudio] recorder error:", e.error);
            reject(e.error);
          };

          recorder.start();
          console.log("[captureAudio] recorder started");

          audio.onplay = () => console.log("[captureAudio] audio started playing");
          audio.onended = () => {
            console.log("[captureAudio] audio ended, stopping recorder");
            recorder.stop();
            ctx.close();
          };
          audio.onerror = e => {
            console.error("[captureAudio] audio error:", e);
            reject(e);
          };

          audio.play().catch(err => {
            console.error("[captureAudio] play() failed:", err);
            reject(err);
          });
        } catch (err) {
          console.error("[captureAudio] exception:", err);
          reject(err);
        }
      });
    }

/**
 * Try to capture audio from a URL if it's playable.
 * Uses checkMedia first, then captureAudioWithMediaRecorder.
 *
 * @param {string} url - audio file URL
 * @param {string} id - blob ID
 * @returns {Promise<{id: string, blob: Blob, meta: object} | null>}
 */
export async function proceedToCapture(url, id) {
  console.log("[proceedToCapture] checking media:", url);
  const status = await checkMedia(url, "audio");
  if (status !== "alive") {
    console.warn("[proceedToCapture] media not playable:", url);
    return null;
  }

  try {
    const blob = await captureAudioWithMediaRecorder(url);
    const meta = { size: blob.size, type: blob.type };
    console.log("[proceedToCapture] capture success:", meta);
    return { id, blob, meta };
  } catch (err) {
    console.error("[proceedToCapture] capture failed:", err);
    return null;
  }
}

/**
 * Play a sound directly from a URL.
 * @param {string} url - The audio file URL
 */
export function playSoundFromUrl(url) {
  const audio = new Audio();
  audio.src = url;
  audio.controls = true; // optional, shows controls if appended to DOM

  audio.onplay = () => console.log("[playSound] started:", url);
  audio.onended = () => console.log("[playSound] finished:", url);
  audio.onerror = e => console.error("[playSound] error:", e);

  
  audio.play().catch(err => {
    console.error("[playSound] play() failed:", err);
  });

  return audio; // return the element if you want to attach controls
}

export async function getUrlFromSoundItem(component, phraseID, targetID, timer = 120) {
  const targetObject = component._smartTable._raw.find(obj => obj.id === targetID);
  if (!targetObject) {
    console.warn("No object found for id:", targetID);
    return null;
  }

  if (targetObject.t === "web") {
    // Direct URL
    return targetObject.url;
  }

  // 1. Check component's in-memory staging map first (handles both new and loaded items)
  if (component._stagedBlobs && component._stagedBlobs.has(targetID)) {
    const stagedEntry = component._stagedBlobs.get(targetID);
    // Support both object structure ({blob, updatedAt}) and raw blob fallback
    const rawBlob = stagedEntry.blob || stagedEntry; 
    const blobUrl = URL.createObjectURL(rawBlob);

    // Schedule cleanup after `timer` seconds
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
      console.log("Revoked blob URL:", blobUrl);
    }, timer * 1000);

    return blobUrl;
  }

  // 2. Fallback to database just in case
  try {
    const records = await Database.getSoundsByPhrase(phraseID);
    if (!records || !records.length) return null;

    const record = records[0];
    const soundBlobs = record.blob.find(b => b.id === targetID);
    if (soundBlobs) {
      const blob = soundBlobs.blob;
      const blobUrl = URL.createObjectURL(blob);

      setTimeout(() => {
        URL.revokeObjectURL(blobUrl);
      }, timer * 1000);

      return blobUrl;
    } else {
      console.warn("No blob found for id:", targetObject.id);
      return null;
    }
  } catch (err) {
    console.error("Error loading blob:", err);
    return null;
  }
}

export async function playSoundFromURLorBlob(component, phraseID, targetID, onPlayStateChange) {
  const url = await getUrlFromSoundItem(component, phraseID, targetID);
  if (!url) {
    console.warn("No URL or blob available for id:", targetID);
    if (onPlayStateChange) onPlayStateChange(false);
    return null;
  }

  const audio = new Audio(url);
  if (onPlayStateChange) onPlayStateChange(true);

  audio.onplay = () => console.log("[playSound] started:", url);
  audio.onended = () => {
    console.log("[playSound] finished:", url);
    if (onPlayStateChange) onPlayStateChange(false);
  };
  audio.onerror = (e) => {
    console.error("[playSound] error:", e);
    if (onPlayStateChange) onPlayStateChange(false);
  };

  audio.play().catch(err => {
    console.error("[playSound] play() failed:", err);
    if (onPlayStateChange) onPlayStateChange(false);
  });

  return audio;
}

export function normalizeSoundUrlsDataFromServer(phrase, arr) {
  const result = [];

  arr?.forEach(url => {
    const id = `${phrase.slice(0, phrase.length < 8 ? phrase.length : 8)}_${getUUID(6)}`;

    if (url.startsWith("http")) {
      // Remote sound file
      result.push({
        id,
        t: "web",
        url
      });
    } else {
      result.push({
        id,
        t: "blob",
        ...(url ? { url: url } : {}), // only add if true
      });
    }
  });

  return result;
}


export function insertWithFractionalOrder(arr, index, obj) {
  const prev = arr[index - 1]?.order ?? 0;
  const next = arr[index]?.order ?? prev + 1;
  obj.order = (prev + next) / 2;
  arr.splice(index, 0, obj);
  return arr;
}

/**
 * Calculate the new order value for an item to be inserted.
 *
 * Rules:
 * - If inserting at position 0, new order = (first.order) - 1
 * - If inserting between two items, new order = (prev.order + next.order) / 2
 * - If inserting at the end, new order = (last.order) + 1
 *
 * @param {Array} arr - array of objects with an `order` property
 * @param {number} position - index where the new item will be inserted
 * @returns {number} the calculated order value
 */
export function calculateNewOrder(arr, position) {
  if (arr.length === 0) {
    return 0; // first item in an empty array
  }

  if (position <= 0) {
    // Insert at the beginning
    return arr[0].order - 1;
  }

  if (position >= arr.length) {
    // Insert at the end
    return arr[arr.length - 1].order + 1;
  }

  // Insert between two items
  const prevOrder = arr[position - 1].order;
  const nextOrder = arr[position].order;
  return (prevOrder + nextOrder) / 2;
}

// Helper to convert browser Blob to Base64 string
export async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function exportSoundBlobsAsJSONFiles() {
  await Database.init();

  // 1. Fetch all records from the "soundBlobs" store
  const soundBlobs = await new Promise((resolve, reject) => {
    const tx = Database.db.transaction("soundBlobs", "readonly");
    const store = tx.objectStore("soundBlobs");
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = (e) => reject(e.target.error);
  });

  if (!soundBlobs.length) {
    console.log("No soundBlobs found to export.");
    return;
  }

  // 2. Loop through each record
  for (const record of soundBlobs) {
    const clonedRecord = JSON.parse(JSON.stringify(record));

    // 3. Convert any live binary Blobs inside the array to Base64 strings (text-based JSON)
    if (Array.isArray(record.blob)) {
      for (let i = 0; i < record.blob.length; i++) {
        const originalItem = record.blob[i];
        if (originalItem.blob instanceof Blob) {
          clonedRecord.blob[i].blob = await blobToBase64(originalItem.blob);
        }
      }
    }

    // 4. Convert record to a text-based JSON string
    const jsonString = JSON.stringify(clonedRecord, null, 2);

    // 5. Trigger download for each record as a separate JSON file
    const fileBlob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(fileBlob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${record.soundID || 'sound_record'}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  console.log(`Successfully exported ${soundBlobs.length} soundBlob records as text-based JSON files!`);
}

// Helper to convert Base64 string back to browser Blob
export function base64ToBlob(base64Data, contentType = 'audio/mp3') {
  if (!base64Data || typeof base64Data !== 'string') return new Blob([], { type: contentType });
  
  const parts = base64Data.split(',');
  const byteCharacters = atob(parts[1] || parts[0]);
  const byteArrays = [];
  const sliceSize = 512;

  for (let offset = 0; offset < byteCharacters.length; offset += sliceSize) {
    const slice = byteCharacters.slice(offset, offset + sliceSize);
    const byteNumbers = new Array(slice.length);
    for (let i = 0; i < slice.length; i++) {
      byteNumbers[i] = slice.charCodeAt(i);
    }
    byteArrays.push(new Uint8Array(byteNumbers));
  }

  return new Blob(byteArrays, { type: contentType });
}

export async function importSoundBlobFromJSONFile(fileInputEvent) {
  await Database.init();
  const files = fileInputEvent.target.files;
  if (!files || !files.length) return;

  for (const file of files) {
    const textContent = await file.text();
    const record = JSON.parse(textContent);

    // Reconstruct Base64 strings back into live browser Blob objects
    if (Array.isArray(record.blob)) {
      for (let i = 0; i < record.blob.length; i++) {
        const item = record.blob[i];
        if (typeof item.blob === 'string' && item.blob.startsWith('data:')) {
          item.blob = base64ToBlob(item.blob);
        } else {
          item.blob = new Blob([], { type: 'audio/mp3' });
        }
      }
    }

    // Save using your available function
    await Database.saveSoundBlob(record);
    console.log(`Imported soundBlob record: ${record.soundID}`);
  }

  console.log("All selected soundBlob files imported successfully!");
}

/**
 * Checks if the staged blobs map differs from the initial DB snapshot IDs.
 * @param {Set<string>} initialBlobIds 
 * @param {Map<string, Object>} stagedBlobs 
 * @returns {boolean}
 */
export function hasBlobChanges(initialBlobIds, stagedBlobs) {
  const currentBlobIds = Array.from(stagedBlobs.keys());
  
  if (currentBlobIds.length !== initialBlobIds.size) {
    return true;
  }
  
  for (const id of currentBlobIds) {
    if (!initialBlobIds.has(id)) {
      return true;
    }
  }
  
  return false;
}

/**
 * Commits the in-memory staged sound blobs to IndexedDB with a top-level updatedAt timestamp.
 * @param {string} phraseID 
 * @param {string} phrase 
 * @param {Map<string, Object>} stagedBlobs 
 * @returns {Promise<Object>} The saved record
 */
export async function commitStagedSoundBlobs(phraseID, phrase, stagedBlobs) {
  await Database.init();

  const records = await Database.getSoundsByPhrase(phraseID);
  let record = records && records.length > 0 ? records[0] : null;

  if (!record) {
    record = {
      soundID: `${phrase.slice(0, Math.min(phrase.length, 10))}_${getUUID(20)}`,
      phraseID,
      phrase,
      blob: []
    };
  }

  // Top-level update timestamp for backup tracking
  record.updatedAt = Date.now();

  // Rebuild blob list from staged map
  record.blob = Array.from(stagedBlobs.values());

  await Database.saveSoundBlob(record);
  return record;
}

export function saveSoundBlobToDB(records) {
  const recordIDs = [];
  console.log(records);
  records.forEach(record=> {
    Database.saveSoundBlob(record);
    recordIDs.push(record.soundID)
  });    

  return recordIDs;
}