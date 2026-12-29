// phraseRepository.js

import Database from "./database.js";


export class PhraseRepository {
  constructor(userID = null) {
    this.userID = userID;
  }

  setUserID(userID) {
    this.userID = userID;
  }

  async init() {
    if (Database.db) return;
    await Database.init();
  }

  // ==========================
  // READ
  // ==========================

  async getPhrase(phraseID) {
    await this.init();
    return Database.getPhrase(phraseID);
  }

  async getAllPhrases(userID = this.userID) {
    await this.init();
    if (userID) {
      return this.getPhrasesByUser(userID);
    }
    return Database.getAllPhrases();
  }

  async getPhrasesByUser(userID) {
    await this.init();
    return Database.findByField(
      "phrases",
      "userID",
      "equal",
      userID
    );
  }

  async getPhrasesByStatus(status, userID = this.userID) {
    await this.init();
    const phrases = await Database.findByField(
      "phrases",
      "status",
      "equal",
      status
    );
    if (userID) {
      return phrases.filter(p => p.userID === userID);
    }
    return phrases;
  }

  async getPhrasesByType(type, userID = this.userID) {
    await this.init();
    const phrases = await Database.findByField(
      "phrases",
      "type",
      "equal",
      type
    );
    if (userID) {
      return phrases.filter(p => p.userID === userID);
    }
    return phrases;
  }

  async searchPhrase(text, userID = this.userID, caseInsensitive = true) {
    await this.init();
    const phrases = await Database.findByField(
      "phrases",
      "phrase",
      "contains",
      text,
      caseInsensitive
    );
    if (userID) {
      return phrases.filter(p => p.userID === userID);
    }
    return phrases;
  }

  async getFavoritePhrases(userID = this.userID) {
    const targetUser = userID || this.userID;
    if (!targetUser) {
      const all = await this.getAllPhrases();
      return all.filter(p => p.favorite === true);
    }
    const phrases = await this.getPhrasesByUser(targetUser);
    return phrases.filter(p => p.favorite === true);
  }

  async getPhrasesWithin24Hours(userID = this.userID) {
    await this.init();
    const twentyFourHoursAgo = new Date(
      Date.now() - 24 * 60 * 60 * 1000
    ).toISOString();

    const phrases = userID 
      ? await this.getPhrasesByUser(userID) 
      : await this.getAllPhrases();

    return phrases.filter(p => {
      if (!p.createdAt) return false;
      return p.createdAt >= twentyFourHoursAgo;
    });
  }

  // ==========================
  // CREATE
  // ==========================

  async addPhrase(phrase) {
    await this.init();

    // Automatically attach repository's active userID if missing
    if (this.userID && !phrase.userID) {
      phrase.userID = this.userID;
    }

    phrase.createdAt ??= new Date().toISOString();
    phrase.updatedAt = new Date().toISOString();

    return Database.savePhrase(phrase);
  }

  // ==========================
  // UPDATE
  // ==========================

  async updatePhrase(phraseID, updates) {
    await this.init();

    updates.updatedAt = new Date().toISOString();

    return Database._updateFields(
      "phrases",
      phraseID,
      updates
    );
  }

  async updatePhraseText(phraseID, text) {
    return this.updatePhrase(phraseID, {
      phrase: text
    });
  }

  // ==========================
  // DELETE
  // ==========================

  async deletePhrase(phraseID) {
    await this.init();
    return Database.deletePhrase(phraseID);
  }

  async deleteMany(phraseIDs) {
    await this.init();
    return Promise.all(
      phraseIDs.map(id => Database.deletePhrase(id))
    );
  }

  // ==========================
  // SYNC
  // ==========================

  async sync(originalPhrases, currentPhrases) {
    await this.init();

    const originalMap = new Map(
      originalPhrases.map(p => [p.phraseID, p])
    );

    const currentMap = new Map(
      currentPhrases.map(p => [p.phraseID, p])
    );

    const deleted = originalPhrases.filter(
      p => !currentMap.has(p.phraseID)
    );

    const added = currentPhrases.filter(
      p => !originalMap.has(p.phraseID)
    );

    const modified = currentPhrases.filter(current => {
      const original = originalMap.get(current.phraseID);
      if (!original) return false;

      return (
        original.phrase !== current.phrase ||
        original.status !== current.status ||
        original.user_note !== current.user_note ||
        original.user_translate !== current.user_translate ||
        original.user_ipa !== current.user_ipa ||
        JSON.stringify(original.tags || []) !== JSON.stringify(current.tags || [])
      );
    });

    // Add new phrases
    for (const phrase of added) {
      if (this.userID && !phrase.userID) phrase.userID = this.userID;
      phrase.updatedAt = new Date().toISOString();
      await Database.savePhrase(phrase);
    }

    // Update changed phrases
    for (const phrase of modified) {
      if (this.userID && !phrase.userID) phrase.userID = this.userID;
      phrase.updatedAt = new Date().toISOString();
      await Database.savePhrase(phrase);
    }

    // Delete removed phrases
    for (const phrase of deleted) {
      await Database.deletePhrase(phrase.phraseID);
    }

    return {
      added,
      modified,
      deleted
    };
  }

  // ==========================
  // UTILITIES
  // ==========================

  async clearAllPhrases() {
    await this.init();
    return Database._clear("phrases");
  }

  async count(userID = this.userID) {
    const phrases = await this.getAllPhrases(userID);
    return phrases.length;
  }
}