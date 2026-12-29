import {getULID, getUUID} from './../utils/id.js';
import {normalizeUrlsDataFromServer} from './imgUrls.js';
import { getCommitTimestampUTC } from './../utils/time.js';
import Database from './../../core/database.js';
import {base64ToBlob} from './soundUrls.js';

/**
 * Transform raw searchDict results into phrases + soundBlob structures
 * @param {Array} finalResults - raw array from searchDict.php
 * @param {String} userID - current user UUID
 * @param {String} reminderText - from new-phrase-tab
 * @param {Array} tags - selected tags from new-phrase-tab
 * @returns {{ phrases: Array, soundBlobs: Array }}
 */
export function transformFinalResults(finalResults, userID, reminderText = "", tags = [], langCode) {
  const phrases = [];
  const soundBlobs = [];

  finalResults.forEach((entry) => {
    const phraseID = `phrase-${getULID()}`;
    const nowIso = getCommitTimestampUTC();
    const nowMs = Date.now();
    const basePhrase = entry.returning_phrase || entry.phrase || "sound";
    const prefix = basePhrase.slice(0, Math.min(basePhrase.length, 10));

    const phraseObj = {
      phraseID,
      userID,
      phrase: entry.phrase,
      returning_phrase: entry.returning_phrase || "",
      ukipa: entry.ukipa || "",
      usipa: entry.usipa || "",
      defi: entry.defi || [],
      rating: 1,
      image: {
        data: normalizeUrlsDataFromServer(entry.phrase, entry.imgUrls)
      },
      sound: {
        data: normalizeUrlsDataFromServer(entry.phrase, entry.soundUrls)
      },
      lang: entry.lang || {},
      user_ipa: entry.ukipa || entry.usipa || "",
      user_defi: {
        selectDefault: (entry.defi?.length > 0),
        customized_defi: [],
        default_defi: (entry.defi?.length > 1) ? [0, 1] : (entry.defi?.length > 0) ? [0] : []
      },
      user_translate: entry.lang?.[langCode] || "",
      user_note: "",
      related_phrases: [],
      reminder_text: reminderText || null,
      tags: tags || [],
      updatedAt: nowIso,
      source: entry.source || null,
      status: "draft"
    };

    phrases.push(phraseObj);
    // console.log(entry.soundBlob);
    const rawBlobs = Array.isArray(entry.soundBlob)
      ? entry.soundBlob
      : entry.soundBlob
      ? [entry.soundBlob]
      : [];

      console.log(rawBlobs);

if (rawBlobs.length > 0) {
  const normalizedEntries = rawBlobs
    .map((item, idx) => {
      let blob = null;
      let mimeType = item?.mimeType || "audio/mp3";

      if (item instanceof Blob) {
        blob = item;
        mimeType = blob.type || mimeType;
      } else if (typeof item === "string") {
        blob = base64ToBlob(item, mimeType);
        mimeType = blob?.type || mimeType;
      } else if (item?.blob instanceof Blob) {
        blob = item.blob;
        mimeType = item.mimeType || blob.type || mimeType;
      } else if (typeof item?.blob === "string") {
        blob = base64ToBlob(item.blob, mimeType);
        mimeType = blob?.type || mimeType;
      }

      if (!blob) return null;

      return {
        id: item?.id || `${prefix}_${getUUID(6)}_${idx}`,
        blob,
        mimeType,
        size: blob.size,
        updatedAt: item?.updatedAt ?? nowMs
      };
    })
    .filter(Boolean);

  console.log(normalizedEntries);

  if (normalizedEntries.length > 0) {
    soundBlobs.push({
      soundID: `${prefix}_${getUUID(20)}`,
      phrase: basePhrase,
      phraseID,
      blob: normalizedEntries,
      updatedAt: nowMs,
      updatedAtUTC: nowIso
    });
  }
}
  });

  return { phrases, soundBlobs };
}

export function checkDefiExist(entry) {
  if (!entry) return false;

  const hasDefi =
    Array.isArray(entry.defi) && entry.defi.length > 0;

  const hasCustomizedDefi =
    entry.user_defi &&
    Array.isArray(entry.user_defi.customized_defi) &&
    entry.user_defi.customized_defi.length > 0;

  return hasDefi || hasCustomizedDefi;
}

export function savePhrasesToDB(phrases) {
  const phraseIDs = [];
  phrases.forEach(phrase=> {
    Database.savePhrase(phrase);
    phraseIDs.push(phrase.phraseID)
  });    
  return phraseIDs;
}