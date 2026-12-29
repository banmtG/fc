import Database from './../../core/database.js';
import LocalStorage from './../../core/local-storage.js';


function cloneRecordWithBlobs(record) {
  if (typeof structuredClone === 'function') {
    return structuredClone(record);
  }
  // Fallback if running in an environment without structuredClone
  return {
    ...record,
    blob: Array.isArray(record?.blob)
      ? record.blob.map((entry) => ({ ...entry }))
      : []
  };
}

/**
 * Creates shadow copies (_edited) for a phrase and its associated sound/image blobs in IndexedDB.
 * Safe to call whether data came from IDB or a fresh server download.
 * 
 * @param {Object} phraseObj - The original phrase object
 * @returns {Promise<Object>} The shadow phrase object (with _edited ID)
 */

export async function branchPhraseWorkspace(phraseObj) {
  await Database.init();

  const originalPhraseID = phraseObj.phraseID;
  const editedPhraseID = `${originalPhraseID}_edited`;

  // 1. Clone & Save Phrase Shadow Copy
  const editedPhrase = cloneRecordWithBlobs(phraseObj);
  editedPhrase.phraseID = editedPhraseID;

  if (typeof Database.savePhrase === 'function') {
    await Database.savePhrase(editedPhrase);
  } else if (typeof Database._put === 'function') {
    await Database._put('phrases', editedPhrase);
  }

  // 2. Clone & Save Sound Blobs Shadow Copy (if existing)
  try {
    const soundRecords = await Database.getSoundsByPhrase(originalPhraseID);
    if (soundRecords && soundRecords.length > 0) {
      const soundRec = cloneRecordWithBlobs(soundRecords[0]);
      soundRec.soundID = `${soundRec.soundID}_edited`;
      soundRec.phraseID = editedPhraseID;
      await Database.saveSoundBlob(soundRec);
    }
  } catch (err) {
    console.warn('No existing sound blobs to branch for:', originalPhraseID, err);
  }

  // 3. Clone & Save Image Blobs Shadow Copy (if existing)
  try {
    const imageRecords = await Database.getImagesByPhrase(originalPhraseID);
    if (imageRecords && imageRecords.length > 0) {
      const imageRec = cloneRecordWithBlobs(imageRecords[0]);
      imageRec.imgID = `${imageRec.imgID}_edited`;
      imageRec.phraseID = editedPhraseID;
      await Database.saveImageBlob(imageRec);
    }
  } catch (err) {
    console.warn('No existing image blobs to branch for:', originalPhraseID, err);
  }

  return editedPhrase;
}

/**
 * Promotes the shadow (_edited) records back to production IDs upon "Save".
 * 
 * @param {string} originalPhraseID - The base production phrase ID
 */
function cloneWithBlobs(record) {
  if (typeof structuredClone === 'function') {
    return structuredClone(record);
  }
  return { ...record };
}

async function deleteByStoreFallback(specificFn, storeName, key) {
  if (!key) return;
  if (typeof Database[specificFn] === 'function') {
    await Database[specificFn](key);
  } else if (typeof Database._delete === 'function') {
    await Database._delete(storeName, key);
  }
}

/**
 * Promotes the shadow (_edited) records back to production IDs upon "Save".
 *
 * @param {string} originalPhraseID - The base production phrase ID
 */
export async function commitPhraseWorkspace(originalPhraseID) {
  await Database.init();

  const editedPhraseID = `${originalPhraseID}_edited`;

  // 1. Commit Phrase
  let editedPhrase = null;
  if (typeof Database.getPhrase === 'function') {
    editedPhrase = await Database.getPhrase(editedPhraseID);
  } else if (typeof Database._get === 'function') {
    editedPhrase = await Database._get('phrases', editedPhraseID);
  }

  if (editedPhrase) {
    const prodPhrase = cloneWithBlobs(editedPhrase);
    prodPhrase.phraseID = originalPhraseID;

    if (typeof Database.savePhrase === 'function') {
      await Database.savePhrase(prodPhrase);
    } else if (typeof Database._put === 'function') {
      await Database._put('phrases', prodPhrase);
    }

    await deleteByStoreFallback('deletePhrase', 'phrases', editedPhraseID);
  }

  // 2. Commit Sound Blobs
  try {
    const editedSounds = await Database.getSoundsByPhrase(editedPhraseID);
    if (Array.isArray(editedSounds) && editedSounds.length > 0) {
      const shadowRec = editedSounds[0];
      const shadowSoundID = shadowRec.soundID;
      const prodRec = cloneWithBlobs(shadowRec);

      prodRec.phraseID = originalPhraseID;
      if (typeof prodRec.soundID === 'string' && prodRec.soundID.endsWith('_edited')) {
        prodRec.soundID = prodRec.soundID.slice(0, -'_edited'.length);
      }

      // Clean up any prior production sound records for this phraseID to avoid duplicates
      const existingProdSounds = await Database.getSoundsByPhrase(originalPhraseID);
      for (const oldRec of existingProdSounds || []) {
        if (oldRec?.soundID && oldRec.soundID !== prodRec.soundID) {
          await deleteByStoreFallback('deleteSoundBlob', 'soundBlobs', oldRec.soundID);
        }
      }

      await Database.saveSoundBlob(prodRec);
      await deleteByStoreFallback('deleteSoundBlob', 'soundBlobs', shadowSoundID);
    }
  } catch (err) {
    console.warn('[commitPhraseWorkspace] Sound blob commit failed for:', originalPhraseID, err);
  }

  // 3. Commit Image Blobs
  try {
    const editedImages = await Database.getImagesByPhrase(editedPhraseID);
    if (Array.isArray(editedImages) && editedImages.length > 0) {
      const shadowRec = editedImages[0];
      const shadowImgID = shadowRec.imgID;
      const prodRec = cloneWithBlobs(shadowRec);

      prodRec.phraseID = originalPhraseID;
      if (typeof prodRec.imgID === 'string' && prodRec.imgID.endsWith('_edited')) {
        prodRec.imgID = prodRec.imgID.slice(0, -'_edited'.length);
      }

      const existingProdImages = await Database.getImagesByPhrase(originalPhraseID);
      for (const oldRec of existingProdImages || []) {
        if (oldRec?.imgID && oldRec.imgID !== prodRec.imgID) {
          await deleteByStoreFallback('deleteImageBlob', 'imageBlobs', oldRec.imgID);
        }
      }

      await Database.saveImageBlob(prodRec);
      await deleteByStoreFallback('deleteImageBlob', 'imageBlobs', shadowImgID);
    }
  } catch (err) {
    console.warn('[commitPhraseWorkspace] Image blob commit failed for:', originalPhraseID, err);
  }
}


/**
 * Discards the shadow workspace (_edited) records upon "Cancel".
 *
 * @param {string} originalPhraseID - The base production phrase ID
 */
export async function discardPhraseWorkspace(originalPhraseID) {
  await Database.init();
  const editedPhraseID = `${originalPhraseID}_edited`;

  await deleteByStoreFallback('deletePhrase', 'phrases', editedPhraseID);

  try {
    const editedSounds = await Database.getSoundsByPhrase(editedPhraseID);
    for (const rec of editedSounds || []) {
      await deleteByStoreFallback('deleteSoundBlob', 'soundBlobs', rec.soundID);
    }
  } catch (err) {
    console.warn('[discardPhraseWorkspace] Sound blob cleanup failed for:', originalPhraseID, err);
  }

  try {
    const editedImages = await Database.getImagesByPhrase(editedPhraseID);
    for (const rec of editedImages || []) {
      await deleteByStoreFallback('deleteImageBlob', 'imageBlobs', rec.imgID);
    }
  } catch (err) {
    console.warn('[discardPhraseWorkspace] Image blob cleanup failed for:', originalPhraseID, err);
  }
}

function resolveActiveUserID(explicitUserID) {
  if (explicitUserID) return explicitUserID;
  try {
    if (typeof LocalStorage?.get === 'function') {
      const activeUser = LocalStorage.get('activeUser');
      return activeUser?.userID || activeUser || 'user-0';
    }
    if (typeof LocalStorage?.getItem === 'function') {
      return LocalStorage.getItem('activeUser') || 'user-0';
    }
  } catch (_) {
    // Fallback to default user
  }
  return 'user-0';
}

export async function getEditedPhrases({
  userID = null,
  stripSuffix = false
} = {}) {
  await Database.init();

  const activeUserID = resolveActiveUserID(userID);

  const allPhrases = typeof Database._getAll === 'function'
    ? await Database._getAll('phrases')
    : await new Promise((resolve, reject) => {
        const tx = Database.db.transaction('phrases', 'readonly');
        const store = tx.objectStore('phrases');
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = (e) => reject(e.target.error);
      });

  const edited = (allPhrases || []).filter((phrase) => {
    const isEdited =
      typeof phrase?.phraseID === 'string' && phrase.phraseID.endsWith('_edited');
    if (!isEdited) return false;

    const phraseUserID = phrase?.userID?.userID ?? phrase?.userID;
    return String(phraseUserID ?? '') === String(activeUserID);
  });

  // if (!stripSuffix) {
  //   return edited;
  // }

  return edited.map((phrase) => ({
    ...phrase,
    originalPhraseID: phrase.phraseID.slice(0, -'_edited'.length)
  }));
}


export async function getAllPhrasesFromUserID(userID) {
    await Database.init();    
    const activeUserID = resolveActiveUserID(userID);
    const data = (await Database.getAllPhrases()).filter(phrase => phrase.userID === activeUserID);  
    return data;
}