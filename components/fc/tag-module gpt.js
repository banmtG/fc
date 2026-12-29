// tag-module.js
// Requires Shoelace JS/CSS already loaded globally

import '../smart/advanced-combobox/advanced-combobox.js';
import Database from '../../core/database.js';
import LocalStorage from '../../core/local-storage.js';

const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host {
      display: block;
    }
  </style>
  <advanced-combobox
    size="large"
    id="tagSelection"
    max-height="200px"
    allow-delete
    confirm-delete
  ></advanced-combobox>
`;

const MOCK_TAGS = [
  { userID: 'user-0', tagID: 1, text: 'anh-dung-1', select: true, createdAt: 1795603921852 },
  { userID: 'user-0', tagID: 2, text: 'important', select: false, createdAt: 1795603922000 },
  { userID: 'user-0', tagID: 3, text: 'follow-up', select: false, createdAt: 1795603923000 },
  { userID: 'user-0', tagID: 4, text: 'vocabulary', select: true, createdAt: 1795603924000 }
];

class FCTagModule extends HTMLElement {
  static get observedAttributes() {
    return ['size', 'max-height', 'allow-delete', 'confirm-delete'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(template.content.cloneNode(true));
    this.tagModule = this.shadowRoot.querySelector('#tagSelection');
    this._debounceTimer = null; // Timer for debouncing draft saves

    this._db = new Database();
    this._userID = this._resolveUserID();
    this._tags = []; // Normalized tag records in memory (mock/draft until saved)
    this._selectedIds = new Set();
    this._pendingDBSaves = new Map(); // tagID -> tagObj queued before save event
    this._pendingDBDeletes = new Set(); // tagIDs queued for deletion
    this._nextTempId = 1000;
    this._useMockBeforeSave = true;
  }

  connectedCallback() {
    this._abort = new AbortController();
    const { signal } = this._abort;

    this._syncAttributes();

    // Listen for AdvancedCombobox events
    this.tagModule.addEventListener('combobox-selection-changed', (e) => this._onComboboxSelectionChanged(e), { signal });
    this.tagModule.addEventListener('combobox-item-created', (e) => this._onComboboxItemCreated(e), { signal });
    this.tagModule.addEventListener('combobox-item-deleted', (e) => this._onComboboxItemDeleted(e), { signal });
    this.tagModule.addEventListener('at-least-one-row-clicked', (e) => this._onAtLeastOneRowClicked(e), { signal });

    // Optional legacy listener if external callers dispatch it
    this.tagModule.addEventListener('suggestion-selected', (e) => this._onSuggestionSelected(e), { signal });

    this._getMockTagsFromDB();
  }

  disconnectedCallback() {
    clearTimeout(this._debounceTimer);
    this._abort?.abort();
  }

  attributeChangedCallback() {
    this._syncAttributes();
  }

  _syncAttributes() {
    if (!this.tagModule) return;
    for (const attr of FCTagModule.observedAttributes) {
      if (this.hasAttribute(attr)) {
        const val = this.getAttribute(attr);
        if (val === '' || val === null) {
          this.tagModule.setAttribute(attr, '');
        } else {
          this.tagModule.setAttribute(attr, val);
        }
      } else if (attr !== 'size' && attr !== 'max-height') {
        this.tagModule.removeAttribute(attr);
      }
    }
  }

  _resolveUserID() {
    try {
      if (typeof LocalStorage?.get === 'function') {
        return LocalStorage.get('userID') || LocalStorage.get('currentUser')?.userID || 'user-0';
      }
      if (typeof LocalStorage?.getItem === 'function') {
        return LocalStorage.getItem('userID') || 'user-0';
      }
    } catch (_) {
      // Fallback to default mock user
    }
    return 'user-0';
  }

  /**
   * Loads mock tags first before a saving event is emitted.
   * Can also pull from IndexedDB on demand via loadFromDB(userID).
   */
  async _getMockTagsFromDB(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const clonedMock = MOCK_TAGS
      .filter(t => !this._userID || t.userID === this._userID)
      .map(t => ({ ...t }));

    this._tags = clonedMock;
    this._selectedIds = new Set(
      clonedMock.filter(t => Boolean(t.select)).map(t => String(t.tagID))
    );

    const filtered = q
      ? clonedMock.filter(t => t.text.toLowerCase().includes(q))
      : clonedMock;

    this._pushToCombobox(filtered, [...this._selectedIds]);
    return filtered;
  }

  /**
   * Explicitly loads tags from IndexedDB when needed (e.g. after a save or by parent).
   */
  async loadFromDB(userID = this._userID) {
    try {
      await this._ensureDBReady();
      const rows = userID
        ? await this._db.getTagsByUser(userID)
        : await this._db.getAllTags();

      if (Array.isArray(rows) && rows.length > 0) {
        this._useMockBeforeSave = false;
        this._tags = rows.map(r => this._normalizeTagRecord(r));
        this._selectedIds = new Set(
          this._tags.filter(t => Boolean(t.select)).map(t => String(t.tagID))
        );
        this._pushToCombobox(this._tags, [...this._selectedIds]);
      }
    } catch (err) {
      console.warn('[FCTagModule] Falling back to mock tags:', err);
      await this._getMockTagsFromDB();
    }
  }

  /**
   * Accepts either:
   * 1) Array of tag objects with `select: true/false` (e.g. { userID, text, select: true, createdAt, tagID })
   * 2) Array of phrase tag collections (`phraseTagSets: Array<Array<string | TagObject>>`)
   *    where tags present in SOME (but not ALL) phrases get `atLeastOneSelect: true`.
   */
  setSelectionInput(input) {
    if (!input) return;

    // Case 2: Multiple phrases -> array of arrays (e.g. [[tagA, tagB], [tagB, tagC]])
    if (Array.isArray(input) && input.some(item => Array.isArray(item))) {
      this._applyMultiPhraseSelection(input);
      return;
    }

    // Case 1: Array of tag objects (or strings) where `select: true` marks selected items
    if (Array.isArray(input)) {
      const normalized = input.map(item => this._normalizeTagRecord(item));
      this._mergeIntoCatalog(normalized);

      const selectedFromFlag = normalized
        .filter(item => Boolean(item.select))
        .map(item => String(item.tagID));

      this._selectedIds = new Set(selectedFromFlag);
      this._pushToCombobox(this._tags, [...this._selectedIds]);
    }
  }

  /**
   * Computes partial vs full overlap across multiple phrases:
   * - Present in ALL phrases -> selected (`atLeastOneSelect: false`)
   * - Present in SOME (1 .. N-1) phrases -> `atLeastOneSelect: true` (rendered with `.at-least-one-row`)
   * - Present in NO phrases -> unselected (`atLeastOneSelect: false`)
   */
  _applyMultiPhraseSelection(phraseSets) {
    const validPhrases = phraseSets.filter(Array.isArray);
    const totalPhrases = validPhrases.length;
    if (totalPhrases === 0) return;

    const occurrenceCount = new Map(); // normalizedKey -> count of phrases containing this tag
    const seenRecords = new Map();     // normalizedKey -> normalized tag record

    for (const phraseTags of validPhrases) {
      const uniqueInThisPhrase = new Set();
      for (const rawTag of phraseTags) {
        const norm = this._normalizeTagRecord(rawTag);
        const key = this._tagKey(norm);
        if (!key) continue;

        if (!seenRecords.has(key)) {
          seenRecords.set(key, norm);
        }
        uniqueInThisPhrase.add(key);
      }

      for (const key of uniqueInThisPhrase) {
        occurrenceCount.set(key, (occurrenceCount.get(key) || 0) + 1);
      }
    }

    this._mergeIntoCatalog([...seenRecords.values()]);

    const nextSelected = new Set();
    const updatedOptions = this._tags.map(tag => {
      const key = this._tagKey(tag);
      const count = occurrenceCount.get(key) || 0;
      const inAllPhrases = count === totalPhrases;
      const inSomePhrases = count > 0 && count < totalPhrases;

      if (inAllPhrases) {
        nextSelected.add(String(tag.tagID));
      }

      const updated = {
        ...tag,
        select: inAllPhrases,
        atLeastOneSelect: inSomePhrases
      };
      return updated;
    });

    this._tags = updatedOptions;
    this._selectedIds = nextSelected;
    this._pushToCombobox(this._tags, [...this._selectedIds]);
  }

  _tagKey(tag) {
    const label = String(tag?.text ?? tag?.label ?? '').trim().toLowerCase();
    return label || String(tag?.tagID ?? tag?.id ?? '');
  }

  _normalizeTagRecord(item) {
    if (typeof item === 'string') {
      const text = item.trim();
      const existing = this._tags.find(t => t.text.toLowerCase() === text.toLowerCase());
      const tagID = existing ? existing.tagID : `tmp-${++this._nextTempId}`;
      return {
        userID: this._userID,
        tagID,
        id: String(tagID),
        text,
        label: text,
        select: false,
        atLeastOneSelect: false,
        createdAt: existing?.createdAt ?? Date.now()
      };
    }

    const obj = item && typeof item === 'object' ? item : {};
    const text = String(obj.text ?? obj.label ?? obj.tag ?? obj.value ?? '').trim();
    const rawId = obj.tagID ?? obj.id;
    const existing = this._tags.find(
      t => (rawId !== undefined && String(t.tagID) === String(rawId)) ||
           (text && t.text.toLowerCase() === text.toLowerCase())
    );
    const tagID = rawId !== undefined && rawId !== null && String(rawId) !== ''
      ? rawId
      : (existing ? existing.tagID : `tmp-${++this._nextTempId}`);

    return {
      userID: obj.userID ?? existing?.userID ?? this._userID,
      tagID,
      id: String(tagID),
      text,
      label: text,
      select: Boolean(obj.select),
      atLeastOneSelect: Boolean(obj.atLeastOneSelect),
      createdAt: obj.createdAt ?? existing?.createdAt ?? Date.now()
    };
  }

  _mergeIntoCatalog(incomingRecords) {
    const byKey = new Map(this._tags.map(t => [this._tagKey(t), { ...t }]));
    for (const rec of incomingRecords) {
      if (!rec.text) continue;
      const key = this._tagKey(rec);
      const prev = byKey.get(key);
      byKey.set(key, {
        ...(prev || {}),
        ...rec,
        tagID: prev?.tagID ?? rec.tagID,
        id: String(prev?.tagID ?? rec.tagID)
      });
    }
    this._tags = [...byKey.values()];
  }

  _pushToCombobox(tagsList, selectedIds) {
    this.tagModule.options = tagsList.map(t => ({
      ...t,
      id: String(t.tagID),
      label: t.text
    }));
    this.tagModule.value = selectedIds.map(String);
  }

  _onComboboxSelectionChanged = (e) => {
    const selectedIds = Array.isArray(e.detail?.value) ? e.detail.value.map(String) : [];
    this._selectedIds = new Set(selectedIds);

    this._tags = this._tags.map(tag => ({
      ...tag,
      select: this._selectedIds.has(String(tag.tagID))
    }));

    const selectedTags = this._tags.filter(t => this._selectedIds.has(String(t.tagID)));
    this._scheduleDraftSave();

    this.dispatchEvent(new CustomEvent('tag-selection-changed', {
      detail: {
        userID: this._userID,
        selectedIds,
        selectedLabels: selectedTags.map(t => t.text),
        selectedTags,
        tags: this.getTags(),
        persisted: false
      },
      bubbles: true,
      composed: true
    }));
  };

  _onComboboxItemCreated = (e) => {
    const label = String(e.detail?.label ?? e.detail?.value ?? '').trim();
    if (!label) return;

    const existing = this._tags.find(t => t.text.toLowerCase() === label.toLowerCase());
    if (existing) {
      this._selectedIds.add(String(existing.tagID));
      return;
    }

    const newTag = {
      userID: this._userID,
      tagID: `tmp-${++this._nextTempId}`,
      text: label,
      createdAt: Date.now(),
      select: true,
      atLeastOneSelect: false
    };

    // Keep in mock/draft state until a saving event is emitted
    this._tags.push(newTag);
    this._tags.sort((a, b) => a.text.localeCompare(b.text));
    this._selectedIds.add(String(newTag.tagID));
    this._pendingDBSaves.set(String(newTag.tagID), { ...newTag });

    this._pushToCombobox(this._tags, [...this._selectedIds]);
    this._scheduleDraftSave();

    this.dispatchEvent(new CustomEvent('tag-created', {
      detail: {
        userID: this._userID,
        tag: { ...newTag },
        tagID: newTag.tagID,
        text: newTag.text,
        tags: this.getTags(),
        persisted: false
      },
      bubbles: true,
      composed: true
    }));
  };

  _onComboboxItemDeleted = (e) => {
    const deletedId = String(e.detail?.id ?? e.detail?.value ?? '');
    if (!deletedId) return;

    const deletedTag = this._tags.find(t => String(t.tagID) === deletedId) || null;
    this._tags = this._tags.filter(t => String(t.tagID) !== deletedId);
    this._selectedIds.delete(deletedId);
    this._pendingDBSaves.delete(deletedId);

    if (deletedTag && typeof deletedTag.tagID === 'number') {
      this._pendingDBDeletes.add(deletedTag.tagID);
    }

    this._scheduleDraftSave();

    this.dispatchEvent(new CustomEvent('tag-deleted', {
      detail: {
        userID: this._userID,
        tagID: deletedTag?.tagID ?? deletedId,
        tag: deletedTag,
        tags: this.getTags(),
        persisted: false
      },
      bubbles: true,
      composed: true
    }));
  };

  _onAtLeastOneRowClicked = (e) => {
    const idOrLabel = e.detail?.id ?? e.detail?.label;
    const target = this._tags.find(
      t => String(t.tagID) === String(idOrLabel) || t.text === idOrLabel
    );
    if (target) {
      target.atLeastOneSelect = false;
    }
  };

  _onSuggestionSelected = (e) => {
    this.dispatchEvent(new CustomEvent('suggestion-selected', {
      detail: e.detail,
      bubbles: true,
      composed: true
    }));
  };

  _scheduleDraftSave() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this.dispatchEvent(new CustomEvent('tag-draft-updated', {
        detail: {
          userID: this._userID,
          selectedIds: [...this._selectedIds],
          selectedTags: this.getSelectedTags(),
          tags: this.getTags(),
          hasUnsavedChanges: this._pendingDBSaves.size > 0 || this._pendingDBDeletes.size > 0
        },
        bubbles: true,
        composed: true
      }));
    }, 150);
  }

  /**
   * Emits a save event and persists mock/draft changes into IndexedDB `tags` store.
   * Call this from parent on save action or call `emitSaveEvent()` to notify parent first.
   */
  async saveToDB() {
    this.dispatchEvent(new CustomEvent('tag-save-requested', {
      detail: {
        userID: this._userID,
        selectedIds: [...this._selectedIds],
        selectedTags: this.getSelectedTags(),
        tags: this.getTags()
      },
      bubbles: true,
      composed: true
    }));

    try {
      await this._ensureDBReady();

      for (const tagID of this._pendingDBDeletes) {
        await this._db.deleteTag(tagID);
      }
      this._pendingDBDeletes.clear();

      for (const tag of this._tags) {
        const recordToSave = {
          userID: tag.userID || this._userID,
          text: tag.text,
          select: this._selectedIds.has(String(tag.tagID)),
          createdAt: tag.createdAt || Date.now()
        };

        if (typeof tag.tagID === 'number') {
          recordToSave.tagID = tag.tagID;
          await this._db.addTag(recordToSave);
        } else {
          const insertedId = await this._db.addTag(recordToSave);
          tag.tagID = insertedId;
          tag.id = String(insertedId);
        }
      }

      this._pendingDBSaves.clear();
      this._useMockBeforeSave = false;

      this.dispatchEvent(new CustomEvent('tag-saved', {
        detail: {
          userID: this._userID,
          selectedIds: [...this._selectedIds],
          selectedTags: this.getSelectedTags(),
          tags: this.getTags(),
          persisted: true
        },
        bubbles: true,
        composed: true
      }));
    } catch (err) {
      console.error('[FCTagModule] Failed saving tags to IndexedDB:', err);
      throw err;
    }
  }

  async _ensureDBReady() {
    if (!this._db.db && typeof this._db.init === 'function') {
      await this._db.init();
    } else if (!this._db.db && typeof this._db.open === 'function') {
      await this._db.open();
    }
  }

  getTags() {
    return this._tags.map(t => ({ ...t }));
  }

  getSelectedTags() {
    return this._tags.filter(t => this._selectedIds.has(String(t.tagID))).map(t => ({ ...t }));
  }

  set value(ids) {
    const arr = Array.isArray(ids) ? ids.map(String) : [];
    this._selectedIds = new Set(arr);
    this._tags = this._tags.map(t => ({
      ...t,
      select: this._selectedIds.has(String(t.tagID))
    }));
    this.tagModule.value = [...this._selectedIds];
  }

  get value() {
    return [...this._selectedIds];
  }
}

customElements.define('fc-tag-module', FCTagModule);