// tag-module.js
// Requires Shoelace JS/CSS already loaded globally
// Supports optional cross-instance mirroring via `sync-channel`.

import '../smart/advanced-combobox/advanced-combobox.js';
import Database from '../../core/database.js';
import LocalStorage from '../../core/local-storage.js';
import { getCommitTimestampUTC } from '../../js/utils/time.js';

// Module-scoped pub/sub registry keyed by channel name.
const tagSyncChannels = new Map();

// Module-scoped write coordination to prevent read-then-write races across instances.
const tagSaveQueues = new Map();      // userKey -> Promise
const inFlightTagLabels = new Map();  // userKey -> Set<string>

function normalizeLabel(value) {
  return String(value ?? '').trim().toLowerCase();
}

function getUserQueueKey(userID) {
  return String(userID ?? '__default__');
}

function subscribeTagChannel(channel, subscriber) {
  if (!channel) return () => {};
  let subscribers = tagSyncChannels.get(channel);
  if (!subscribers) {
    subscribers = new Set();
    tagSyncChannels.set(channel, subscribers);
  }
  subscribers.add(subscriber);

  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      tagSyncChannels.delete(channel);
    }
  };
}

function publishTagChannel(channel, payload) {
  if (!channel) return;
  const subscribers = tagSyncChannels.get(channel);
  if (!subscribers) return;
  for (const subscriber of subscribers) {
    subscriber(payload);
  }
}

const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host {
      display: block;
    }
  </style>
  <advanced-combobox id="tagSelection" max-height="200px" allow-delete confirm-delete></advanced-combobox>
`;

class FCTagModule extends HTMLElement {
  static get observedAttributes() {
    return ['size', 'max-height', 'allow-delete', 'confirm-delete', 'sync-channel'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(template.content.cloneNode(true));
    this.tagModule = this.shadowRoot.querySelector('#tagSelection');

    this._instanceId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tag-${Math.random().toString(36).slice(2, 11)}`;
    this._syncVersion = 0;
    this._lastAppliedVersion = 0;
    this._activeChannel = '';
    this._unsubscribeChannel = null;
    this._isApplyingRemoteSync = false;
    this._isConnected = false;

    this._debounceTimer = null;
    this._userID = this._resolveUserID();
    this._tags = [];
    this._currentDBTags = [];
    this._tagArray = [];
    this._TagValueArray = [];
    this._selectedIds = [];
    this._currentTag = null;
    this._phrases = [];
    this._mode = null; // 'new' | 'multi'
    this._nextTempId = 1000;

    this._abort = null;
    this._boundHandlers = {
      itemDeleted: (e) => this._onComboboxItemDeleted(e),
      selectionChangedNew: (e) => this._onSelectionChangedForNewphrases(e),
      selectionChangedMulti: (e) => this._onSelectionChangedForMultiplePhrases(e),
      itemCreatedMulti: (e) => this._onComboboxItemCreatedForMulti(e),
      channelMessage: (payload) => this._onChannelMessage(payload)
    };
  }

  get syncChannel() {
    return this.getAttribute('sync-channel') ?? '';
  }

  set syncChannel(val) {
    if (!val) {
      this.removeAttribute('sync-channel');
    } else {
      this.setAttribute('sync-channel', String(val));
    }
  }

  get value() {
    return Array.isArray(this._TagValueArray) ? [...this._TagValueArray] : [];
  }

  connectedCallback() {
    this._isConnected = true;
    this._syncAttributes();
    this._bindSyncChannel(this.syncChannel);
    this._resetListeners();
    this._hydrateTagModule();
  }

  disconnectedCallback() {
    this._isConnected = false;
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
    this._unbindSyncChannel();
    this._abort?.abort();
    this._abort = null;
  }

  attributeChangedCallback(name, _oldValue, value) {
    if (name === 'sync-channel') {
      if (this._isConnected) {
        this._bindSyncChannel(value ?? '');
      }
      return;
    }
    this._syncAttributes();
  }

  _bindSyncChannel(channel) {
    const normalized = String(channel ?? '').trim();
    if (normalized === this._activeChannel && this._unsubscribeChannel) {
      return;
    }
    this._unbindSyncChannel();
    this._activeChannel = normalized;
    if (!normalized) return;
    this._unsubscribeChannel = subscribeTagChannel(normalized, this._boundHandlers.channelMessage);
  }

  _unbindSyncChannel() {
    this._unsubscribeChannel?.();
    this._unsubscribeChannel = null;
    this._activeChannel = '';
  }

  _broadcastSync(type, data = {}) {
    if (!this._activeChannel || this._isApplyingRemoteSync) return;
    this._syncVersion += 1;
    this._lastAppliedVersion = this._syncVersion;

    publishTagChannel(this._activeChannel, {
      sourceId: this._instanceId,
      version: this._syncVersion,
      type,
      ...data
    });
  }

  async _onChannelMessage(payload) {
    if (!this._isConnected) return;
    const { sourceId, version, type } = payload ?? {};
    if (sourceId === this._instanceId) return;
    if (version <= this._lastAppliedVersion) return;

    this._lastAppliedVersion = version;
    this._syncVersion = Math.max(this._syncVersion, version);

    this._isApplyingRemoteSync = true;
    try {
      if (type === 'selection-new') {
        this._TagValueArray = Array.isArray(payload.selectedLabels) ? [...payload.selectedLabels] : [];
        const selectedSet = new Set(this._TagValueArray.map(normalizeLabel));
        this._selectedIds = this._tagArray.filter((t) =>
          selectedSet.has(normalizeLabel(t?.label ?? t?.text ?? ''))
        );
        this._currentTag = payload.currentTag ?? null;
        if (this.tagModule) {
          this.tagModule.value = this._selectedIds;
        }
      } else if (type === 'selection-multi') {
        const { action, label } = payload;
        this._updateToPhrasesRecord(action, label);
        const commonValues = this._computeCommonPhraseTags(this._phrases);
        this._pushToComboboForMultiplePhrases(commonValues);
      } else if (type === 'item-created' || type === 'item-deleted' || type === 'loaded') {
        await this.refresh({
          mode: payload.mode ?? this._mode,
          phrases: payload.phrases ?? this._phrases,
          broadcast: false
        });
      } else if (type === 'cleared') {
        this.clearOptions({ keepMode: payload.keepMode ?? false, clearDBCache: true });
      }
    } finally {
      this._isApplyingRemoteSync = false;
    }
  }

  _computeCommonPhraseTags(phrases = []) {
    const phraseTags = (Array.isArray(phrases) ? phrases : []).map((phrase) => phrase?.tags || []);
    if (phraseTags.length === 0) return [];
    return phraseTags.reduce((acc, currentArray) => acc.filter((item) => currentArray.includes(item)));
  }

  _syncAttributes() {
    if (!this.tagModule) return;
    for (const attr of FCTagModule.observedAttributes) {
      if (attr === 'sync-channel') continue;
      if (this.hasAttribute(attr)) {
        const val = this.getAttribute(attr);
        this.tagModule.setAttribute(attr, val === '' || val === null ? '' : val);
      } else if (attr !== 'max-height') {
        this.tagModule.removeAttribute(attr);
      }
    }
  }

  _resetListeners() {
    this._abort?.abort();
    this._abort = new AbortController();
    const { signal } = this._abort;

    if (!this.tagModule) return;

    this.tagModule.addEventListener('combobox-item-deleted', this._boundHandlers.itemDeleted, { signal });

    if (this._mode === 'new') {
      this.tagModule.addEventListener('combobox-selection-changed', this._boundHandlers.selectionChangedNew, { signal });
    } else if (this._mode === 'multi') {
      this.tagModule.addEventListener('combobox-selection-changed', this._boundHandlers.selectionChangedMulti, { signal });
      this.tagModule.addEventListener('combobox-item-created', this._boundHandlers.itemCreatedMulti, { signal });
    }
  }

  async _hydrateTagModule() {
    // Optional initial hydration hook
  }

  clearOptions({ keepMode = false, clearDBCache = false, broadcast = false } = {}) {
    clearTimeout(this._debounceTimer);

    this._tagArray = [];
    this._TagValueArray = [];
    this._selectedIds = [];
    this._currentTag = null;

    if (clearDBCache) {
      this._currentDBTags = [];
    }

    if (!keepMode) {
      this._mode = null;
      this._phrases = [];
    }

    if (this.tagModule) {
      this.tagModule.options = [];
      this.tagModule.value = [];
    }

    if (broadcast) {
      this._broadcastSync('cleared', { keepMode });
    }
  }

  async refresh({ mode = this._mode, phrases = this._phrases, broadcast = false } = {}) {
    const targetMode = mode ?? (Array.isArray(phrases) && phrases.length > 0 ? 'multi' : 'new');

    this.clearOptions({ keepMode: true, clearDBCache: true });

    if (targetMode === 'multi') {
      await this.loadTagsForMultiplePhrases(phrases ?? [], { broadcast });
    } else {
      await this.loadTagsForNewPhrases({ broadcast });
    }
  }

  async _loadTagsFromDB(userID = this._userID) {
    try {
      if (typeof Database.init === 'function') {
        await Database.init();
      }
      const rows = userID
        ? await Database.getTagsByUser(userID)
        : await Database.getAllTags();
      this._currentDBTags = Array.isArray(rows) ? rows : [];
      return this._currentDBTags;
    } catch (err) {
      console.warn('[FCTagModule] Failed loading tags from DB:', err);
      return [];
    }
  }

  async loadTagsForNewPhrases({ broadcast = false } = {}) {
    this._mode = 'new';
    this._phrases = [];
    this._resetListeners();

    const DBtags = await this._loadTagsFromDB();
    this._tagArray = DBtags.map((r) => this._normalizeTagRecord(r));
    this._TagValueArray = DBtags.filter((tag) => tag.select === true).map((tag) => tag.text);
    this._pushToComboboForNewPhrases();

    if (broadcast) {
      this._broadcastSync('loaded', { mode: 'new', phrases: [] });
    }
  }

  async loadTagsForMultiplePhrases(phrases = [], { broadcast = false } = {}) {
    this._mode = 'multi';
    this._phrases = Array.isArray(phrases) ? phrases : [];
    this._resetListeners();

    const DBtags = await this._loadTagsFromDB();
    const existingSet = new Set(DBtags.map((tagObj) => normalizeLabel(tagObj.text)));
    const phraseTags = this._phrases.map((phrase) => phrase?.tags || []);
    const allValues = phraseTags.flat();
    const commonValues = this._computeCommonPhraseTags(this._phrases);

    const commonSet = new Set(commonValues.map(normalizeLabel));
    const missing = [...new Set(
      allValues
        .map((item) => String(item ?? '').trim())
        .filter((item) => item && !existingSet.has(normalizeLabel(item)))
    )];

    if (missing.length > 0) {
      await this._saveNewTagsToDB(missing, false);
    }

    const inSome = allValues.filter((item) => !commonSet.has(normalizeLabel(item)));
    const newDBtags = await this._loadTagsFromDB();
    this._tagArray = newDBtags.map((r) => this._normalizeTagRecordForMultiplePhrases(r, inSome));
    this._pushToComboboForMultiplePhrases(commonValues);

    if (broadcast) {
      this._broadcastSync('loaded', { mode: 'multi', phrases: this._phrases });
    }
  }

  async _onComboboxItemCreatedForMulti(e) {
    const label = e.detail?.option?.label;
    if (!label || this._isApplyingRemoteSync) return;
    await this._saveNewTagsToDB([label], false);
    this._broadcastSync('item-created', { mode: this._mode, phrases: this._phrases, label });
  }

  _normalizeTagRecordForMultiplePhrases(item, missing = []) {
    const obj = item && typeof item === 'object' ? item : {};
    const partialSet = new Set((Array.isArray(missing) ? missing : [...(missing || [])]).map(normalizeLabel));
    return {
      ...obj,
      id: String(item.tagID),
      label: item.text,
      atLeastOneSelect: partialSet.has(normalizeLabel(item.text))
    };
  }

  _sortOptionsByPriorityAndLabel(items = []) {
    return [...items].sort((a, b) => {
      const aPriority = Boolean(a?.atLeastOneSelect);
      const bPriority = Boolean(b?.atLeastOneSelect);
      if (aPriority !== bPriority) return aPriority ? -1 : 1;

      return String(a?.label ?? '').localeCompare(String(b?.label ?? ''), undefined, {
        sensitivity: 'base'
      });
    });
  }

 _onSelectionChangedForMultiplePhrases(e) {
  if (this._isApplyingRemoteSync) return;

  const action = e.detail?.action ?? null;
  const label = e.detail?.target?.label ?? null;
  const selectedLabels = this._getSelectedLabelsFromEvent(e);

  this._TagValueArray = selectedLabels;
  this._currentTag = this.catagorizeResults(e);
  this._updateToPhrasesRecord(action, label);

  this._broadcastSync('selection-multi', {
    mode: 'multi',
    action,
    label,
    selectedLabels,
    phrases: this._phrases
  });

  this.dispatchEvent(new CustomEvent('tag-changed', {
    detail: {
      mode: 'multi',
      action,
      label,
      selectedLabels,
      ...this._currentTag
    },
    bubbles: true,
    composed: true
  }));
}

  _getSelectedLabelsFromEvent(event) {
  const detail = event?.detail ?? {};
  const fromEvent = Array.isArray(detail.selectedOptions)
    ? detail.selectedOptions
    : [];

  // Fallback to current combobox value / cached selections if selectedOptions is empty
  const comboboxValue = Array.isArray(this.tagModule?.value)
    ? this.tagModule.value
    : [];
  const fallbackItems = fromEvent.length > 0
    ? fromEvent
    : (comboboxValue.length > 0 ? comboboxValue : this._selectedIds || []);

  const labels = fallbackItems
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      return String(item?.label ?? item?.text ?? item?.value ?? '').trim();
    })
    .filter(Boolean);

  // Also include detail.selectedLabels if present (used in 'new' mode)
  if (Array.isArray(detail.selectedLabels)) {
    for (const raw of detail.selectedLabels) {
      const text = String(raw ?? '').trim();
      if (text) labels.push(text);
    }
  }

  // Deduplicate case-insensitively while preserving order
  const seen = new Set();
  const unique = [];
  for (const label of labels) {
    const key = normalizeLabel(label);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(label);
    }
  }
  return unique;
}

  _updateToPhrasesRecord(action, label = null) {
    if (action === null || label === null) return;
    this._phrases.forEach((phrase) => {
      if (!Array.isArray(phrase?.tags)) return;
      if (action === 'select' && !phrase.tags.includes(label)) {
        phrase.tags.push(label);
      } else if (action === 'unselect') {
        const index = phrase.tags.indexOf(label);
        if (index !== -1) phrase.tags.splice(index, 1);
      }
    });
  }

  _pushToComboboForMultiplePhrases(commonValues) {
    this.tagModule.options = this._sortOptionsByPriorityAndLabel(this._tagArray);
    const commonSet = new Set(commonValues.map(normalizeLabel));
    this._selectedIds = this._tagArray.filter((t) => commonSet.has(normalizeLabel(t.text)));
    this.tagModule.value = this._selectedIds;
  }

  catagorizeResults(event) {
    const hasTagId = (opt) => Boolean(opt && opt.tagID != null && opt.tagID !== '');
    const hasAtLeastOneSelect = (opt) => Object.hasOwn(opt, 'atLeastOneSelect');
    const selectedOptions = event.detail?.selectedOptions ?? [];

    return selectedOptions.reduce(
      (acc, opt) => {
        if (!opt || typeof opt !== 'object') return acc;
        if (hasTagId(opt)) acc.withTagId.push(opt);
        else acc.withoutTagId.push(opt);
        if (hasAtLeastOneSelect(opt)) acc.atLeastOneSelected.push(opt);
        return acc;
      },
      { withTagId: [], withoutTagId: [], atLeastOneSelected: [] }
    );
  }

  async interactWithDatabaseForNewPhrases() {
    const newTags = this._currentTag ? this._currentTag.withoutTagId.map((item) => item.label) : [];
    const oldTags = this._currentTag ? this._currentTag.withTagId : this._selectedIds;
    await this._updateSelectedOldTagsFromNewPhrases(oldTags);
    if (newTags.length > 0) {
      await this._saveNewTagsToDB(newTags, true);
    }
  }

  async _saveNewTagsToDB(newTags, select = true) {
    const tagList = Array.isArray(newTags) ? newTags : [...(newTags || [])];
    if (tagList.length === 0) return;

    const userID = this._userID;
    const queueKey = getUserQueueKey(userID);
    const prevQueue = tagSaveQueues.get(queueKey) ?? Promise.resolve();

    const run = prevQueue.catch(() => {}).then(async () => {
      const allDBTags = await Database.getTagsByUser(userID);
      const existingLabels = new Set((allDBTags || []).map((tag) => normalizeLabel(tag.text)));

      let inFlightSet = inFlightTagLabels.get(queueKey);
      if (!inFlightSet) {
        inFlightSet = new Set();
        inFlightTagLabels.set(queueKey, inFlightSet);
      }

      const toInsert = [];
      for (const rawTag of tagList) {
        const text = String(rawTag ?? '').trim();
        const key = normalizeLabel(text);
        if (!key || existingLabels.has(key) || inFlightSet.has(key)) continue;
        inFlightSet.add(key);
        toInsert.push({ text, key });
      }

      try {
        for (const { text, key } of toInsert) {
          try {
            await Database.addTag({
              text,
              userID,
              select,
              createdAt: getCommitTimestampUTC(new Date())
            });
            existingLabels.add(key);
          } catch (err) {
            // If a compound unique index rejects a race from another tab/context, treat as existing.
            if (err?.name !== 'ConstraintError') {
              throw err;
            }
          }
        }
      } finally {
        for (const { key } of toInsert) {
          inFlightSet.delete(key);
        }
      }
    });

    tagSaveQueues.set(queueKey, run);
    return run;
  }

  async _updateSelectedOldTagsFromNewPhrases(oldTags) {
    const selectedIds = new Set((oldTags || []).map((t) => String(t?.tagID)));
    for (const tag of this._currentDBTags || []) {
      const shouldSelect = selectedIds.has(String(tag.tagID));
      if (Boolean(tag.select) === shouldSelect) continue;
      try {
        await Database.updateTag(tag.tagID, { select: shouldSelect });
      } catch (err) {
        console.warn(`Skipping tag update for tagID ${tag.tagID}:`, err.message);
      }
    }
  }

  _onSelectionChangedForNewphrases(e) {
    if (this._isApplyingRemoteSync) return;
    this._TagValueArray = e.detail?.selectedLabels ?? [];
    this._currentTag = this.catagorizeResults(e);
    this._broadcastSync('selection-new', {
      mode: 'new',
      selectedLabels: [...this._TagValueArray],
      currentTag: this._currentTag
    });
  }

  _resolveUserID() {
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

  _sortOptionsBySelectedAndLabel(items = [], selectedIds = null) {
    const selectedSet = Array.isArray(selectedIds) ? new Set(selectedIds) : selectedIds;

    const isSelected = (item) => {
      if (selectedSet instanceof Set && item?.id != null) {
        return selectedSet.has(item.id);
      }
      return Boolean(item?.select);
    };

    return [...items].sort((a, b) => {
      const aSelected = isSelected(a);
      const bSelected = isSelected(b);
      if (aSelected !== bSelected) return aSelected ? -1 : 1;

      return String(a?.label ?? '').localeCompare(String(b?.label ?? ''), undefined, {
        sensitivity: 'base'
      });
    });
  }

  _pushToComboboForNewPhrases() {
    this.tagModule.options = this._sortOptionsBySelectedAndLabel(this._tagArray);
    this._selectedIds = this._tagArray.filter((t) => t.select === true);
    this.tagModule.value = this._selectedIds;
  }

  _normalizeTagRecord(item) {
    if (typeof item === 'string') {
      const text = item.trim();
      const existing = this._tags.find((t) => normalizeLabel(t.text) === normalizeLabel(text));
      const tagID = existing ? existing.tagID : `tmp-${++this._nextTempId}`;
      return { id: String(tagID), label: text, text };
    }

    const obj = item && typeof item === 'object' ? item : {};
    const text = String(obj.text ?? obj.label ?? obj.tag ?? obj.value ?? '').trim();
    const rawId = obj.tagID ?? obj.id;
    const existing = this._tags.find(
      (t) =>
        (rawId !== undefined && String(t.tagID) === String(rawId)) ||
        (text && normalizeLabel(t.text) === normalizeLabel(text))
    );
    const tagID =
      rawId !== undefined && rawId !== null && String(rawId) !== ''
        ? rawId
        : existing
        ? existing.tagID
        : `tmp-${++this._nextTempId}`;

    return { ...obj, id: String(tagID), label: text, text };
  }

  async _onComboboxItemDeleted(e) {
    if (this._isApplyingRemoteSync) return;
    const deletedTag = e.detail?.option;
    if (deletedTag?.tagID != null) {
      await Database.deleteTag(deletedTag.tagID);
      this._broadcastSync('item-deleted', {
        mode: this._mode,
        phrases: this._phrases,
        tagID: deletedTag.tagID
      });
    }
  }
}

customElements.define('fc-tag-module', FCTagModule);