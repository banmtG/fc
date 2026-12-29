// reminder-module.js
// Requires Shoelace JS/CSS already loaded globally.
// Optimised for dynamic creation/destruction (modals, tabs, drawers, route/view swaps)
// and optional cross-instance mirroring via `sync-channel`.

import './../smart/typeahead-input.js';
import Database from '../../core/database.js';
import LocalStorage from '../../core/local-storage.js';
import {getCommitTimestampUTC} from '../../js/utils/time.js';

// Module-scoped pub/sub registry keyed by channel name.
// Only instances sharing the same non-empty `sync-channel` participate.
const syncChannels = new Map();

function subscribeChannel(channel, subscriber) {
  if (!channel) return () => {};
  let subscribers = syncChannels.get(channel);
  if (!subscribers) {
    subscribers = new Set();
    syncChannels.set(channel, subscribers);
  }
  subscribers.add(subscriber);

  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      syncChannels.delete(channel);
    }
  };
}

function publishChannel(channel, payload) {
  if (!channel) return;
  const subscribers = syncChannels.get(channel);
  if (!subscribers) return;
  for (const subscriber of subscribers) {
    subscriber(payload);
  }
}

const template = document.createElement('template');
template.innerHTML = `
  <typeahead-input
    size="medium"
    id="reminderText"
    placeholder="Reminder text. E.g. Heroes SS3 Eps1!"
    min-chars="1"
  ></typeahead-input>
`;

class FCReminderModule extends HTMLElement {
  static get observedAttributes() {
    return ['placeholder', 'size', 'value', 'min-chars', 'sync-channel'];
  }

  constructor() {
    super();

    // Clone the Shadow DOM template once per element instance.
    this.attachShadow({ mode: 'open' }).appendChild(template.content.cloneNode(true));
    this.reminderText = this.shadowRoot.querySelector('#reminderText');

    // Unique identity & sync guards to prevent echo loops and stale overwrites.
    this._instanceId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `rem-${Math.random().toString(36).slice(2, 11)}`;
    this._syncVersion = 0;
    this._lastAppliedVersion = 0;
    this._activeChannel = '';
    this._unsubscribeChannel = null;
    this._isApplyingRemoteSync = false;

    // Lifecycle & async state flags to prevent work or leaks after removal.
    this._debounceTimer = null;
    this._abort = null;
    this._isConnected = false;
    this._saveGeneration = 0;
    this._persistDraft = false;

    // Bind event handlers once so references stay stable across mount/unmount cycles.
    this._handleSuggestionSelected = this._onSuggestionSelected.bind(this);
    this._handleQueryChanged = this._onQueryChanged.bind(this);
    this._handleBlur = this._onBlur.bind(this);
    this._handleChannelMessage = this._onChannelMessage.bind(this);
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

  connectedCallback() {
    this._isConnected = true;
    this._saveGeneration += 1;

    this._abort?.abort();
    this._abort = new AbortController();
    const { signal } = this._abort;

    this._syncAllAttributes();
    this._bindSyncChannel(this.syncChannel);

    if (!this.reminderText) return;

    this.reminderText.addEventListener('suggestion-selected', this._handleSuggestionSelected, { signal });
    this.reminderText.addEventListener('query-changed', this._handleQueryChanged, { signal });
    this.reminderText.addEventListener('input-blur', this._handleBlur, { signal });

    if (typeof this.reminderText.setFetcher === 'function') {
      this.reminderText.setFetcher(async (query, { signal: fetchSignal } = {}) => {
        if (!this._isConnected || signal.aborted || fetchSignal?.aborted) {
          return [];
        }
        const results = await this._getRemindersFromDB(query);
        if (!this._isConnected || signal.aborted || fetchSignal?.aborted) {
          return [];
        }
        return results;
      });
    }
  }

  disconnectedCallback() {
    this._isConnected = false;
    this._saveGeneration += 1;

    this._unbindSyncChannel();

    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }

    this._abort?.abort();
    this._abort = null;

    if (typeof this.reminderText?.setFetcher === 'function') {
      this.reminderText.setFetcher(null);
    }
  }

  attributeChangedCallback(name, _oldValue, value) {
    if (name === 'sync-channel') {
      if (this._isConnected) {
        this._bindSyncChannel(value ?? '');
      }
      return;
    }
    this._applyAttribute(name, value);
  }

  _bindSyncChannel(channel) {
    const normalized = String(channel ?? '').trim();
    if (normalized === this._activeChannel && this._unsubscribeChannel) {
      return;
    }

    this._unbindSyncChannel();
    this._activeChannel = normalized;

    if (!normalized) return;

    this._unsubscribeChannel = subscribeChannel(normalized, this._handleChannelMessage);
  }

  _unbindSyncChannel() {
    this._unsubscribeChannel?.();
    this._unsubscribeChannel = null;
    this._activeChannel = '';
  }

  _broadcastDraftSync(text) {
    if (!this._activeChannel) return;
    this._syncVersion += 1;
    this._lastAppliedVersion = this._syncVersion;

    publishChannel(this._activeChannel, {
      sourceId: this._instanceId,
      version: this._syncVersion,
      text
    });
  }

  _isInputFocused() {
    const shadowActive = this.shadowRoot?.activeElement;
    if (shadowActive === this.reminderText) return true;
    return document.activeElement === this;
  }

  _onChannelMessage({ sourceId, version, text }) {
    if (!this._isConnected) return;
    if (sourceId === this._instanceId) return; // Ignore own echo
    if (version <= this._lastAppliedVersion) return; // Ignore stale/out-of-order sync

    // Avoid clobbering active typing in the peer instance; if empty, allow hydration.
    if (this._isInputFocused() && this.value.trim() !== '') return;

    this._lastAppliedVersion = version;
    this._syncVersion = Math.max(this._syncVersion, version);

    this.setValue(text, { sync: false, persistDraft: false });
  }

  _syncAllAttributes() {
    for (const attr of FCReminderModule.observedAttributes) {
      if (attr === 'sync-channel') continue;
      if (this.hasAttribute(attr)) {
        this._applyAttribute(attr, this.getAttribute(attr));
      }
    }
  }

  _applyAttribute(name, value) {
    if (!this.reminderText) return;

    if (name === 'placeholder') {
      this.reminderText.setAttribute('placeholder', value ?? '');
    } else if (name === 'size') {
      if (value === null || value === '') {
        this.reminderText.removeAttribute('size');
      } else {
        this.reminderText.setAttribute('size', value);
      }
    } else if (name === 'value') {
      this.setValue(value ?? '', { sync: false, persistDraft: false });
    } else if (name === 'min-chars') {
      const minChars = Number(value) || 1;
      this.reminderText.setAttribute('min-chars', String(minChars));
    }
  }

  get value() {
    return this.reminderText?.value ?? '';
  }

  /**
   * Updates the input value.
   * @param {string} value
   * @param {{ sync?: boolean, persistDraft?: boolean }} [options]
   */
  setValue(value, { sync = false, persistDraft = false } = {}) {
    if (!this.reminderText) return;
    const nextValue = value ?? '';

    this._isApplyingRemoteSync = true;
    try {
      if (typeof this.reminderText.setValue === 'function') {
        this.reminderText.setValue(nextValue);
      }
      // if (typeof this.reminderText._runQuery === 'function') {
      //   this.reminderText._runQuery(nextValue, false);
      // }
    } finally {
      this._isApplyingRemoteSync = false;
    }

    if (sync) {
      this._broadcastDraftSync(nextValue);
    }
    if (persistDraft) {
      this._scheduleDraftSave(nextValue);
    }
  }

  reset({ sync = true } = {}) {
    this._saveGeneration += 1;
    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    this.setValue('', { sync, persistDraft: false });
  }

  async _getDraftReminderFromIndexDB() {
    if (!this._isConnected) return;
    await Database.init();
    if (!this._isConnected) return;

    const userID = LocalStorage.get('activeUser');
    if (!userID) return;

    try {
      const allDrafts = await Database.findByField('reminders', 'isDraft', 'equal', true);
      if (!this._isConnected) return;

      const userDraft = allDrafts.find((r) => r.userID === userID);
      if (userDraft && userDraft.text) {
        this.setValue(userDraft.text, { sync: true, persistDraft: false });
      }
    } catch (err) {
      if (this._isConnected) {
        console.error('Failed to hydrate reminder from IndexedDB:', err);
      }
    }
  }

  async _getRemindersFromDB(query) {
    if (!this._isConnected) return [];

    const userID = LocalStorage.get('activeUser');
    if (!userID) return [];

    try {
      const reminders = await Database.findByField('reminders', 'userID', 'equal', userID);
      if (!this._isConnected) return [];

      const committed = reminders.filter((r) => !r.isDraft);
      const suggestions = committed.map((r) => r.text).filter(Boolean);
      const lowerQuery = String(query ?? '').toLowerCase();

      return suggestions.filter((text) => text.toLowerCase().includes(lowerQuery));
    } catch (err) {
      if (this._isConnected) {
        console.error('Error fetching suggestions:', err);
      }
      return [];
    }
  }

  _onBlur(e) {
    if (!this._isConnected) return;
    const { method } = e.detail ?? {};
    this._emitMotherComponentSignal('reminder-activity-changed', {
      type: 'query-typing on blur',
      query: this.value,
      method
    });
  }

  _onQueryChanged(e) {
    if (!this._isConnected || this._isApplyingRemoteSync) return;

    const { query, method } = e.detail ?? {};
    if (method !== 'input') return;

    // Mirror to any other module subscribed to the same `sync-channel`.
    this._broadcastDraftSync(query ?? '');

    // Debounce IndexedDB draft persistence on the typing instance.
    console.log(this._persistDraft);
    if (this._persistDraft) {
      
      this._scheduleDraftSave(query ?? '');
    }
  }

  _scheduleDraftSave(query) {
    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }

    const generation = this._saveGeneration;
    const signal = this._abort?.signal;

    this._debounceTimer = setTimeout(async () => {
      this._debounceTimer = null;

      if (!this._isConnected || signal?.aborted || generation !== this._saveGeneration) {
        return;
      }

      const userID = LocalStorage.get('activeUser');
      if (!userID) return;

      try {
        const allDrafts = await Database.findByField('reminders', 'isDraft', 'equal', true);
        if (!this._isConnected || signal?.aborted || generation !== this._saveGeneration) {
          return;
        }

        const draft = allDrafts.find((r) => r.userID === userID);

        if (draft) {
          await Database.updateReminder(draft.reminderID, {
            text: query,
            createdAt: getCommitTimestampUTC(new Date())
          });
        } else {
          await Database.addReminder({
            userID,
            text: query,
            isDraft: true,
            createdAt: getCommitTimestampUTC(new Date())
          });
        }
      } catch (err) {
        if (this._isConnected && generation === this._saveGeneration) {
          console.error('Failed to save draft reminder:', err);
        }
      }
    }, 1000);
  }

  _onSuggestionSelected(e) {
    if (!this._isConnected) return;
    const { label, value, index } = e.detail ?? {};

    this._emitMotherComponentSignal('reminder-activity-changed', {
      type: 'suggestion-picked',
      label,
      value,
      index
    });
  }

  _emitMotherComponentSignal(eventName, detailData) {
    if (!this._isConnected) return;
    this.dispatchEvent(
      new CustomEvent(eventName, {
        detail: { ...detailData, origin: this },
        bubbles: true,
        composed: true
      })
    );
  }

  async _saveReminderToDB() {
    const currentText = this.reminderText?.value?.trim();
    if (!currentText) return;

    const userID = this._resolveUserID?.() ?? LocalStorage.get('activeUser');
    if (!userID) return;

    try {
      if (typeof Database.init === 'function') {
        await Database.init();
      }

      const existingReminders =
        typeof Database.findByField === 'function'
          ? await Database.findByField('reminders', 'userID', 'equal', userID)
          : await Database.getRemindersByUser(userID);

      const normalizedTarget = currentText.toLowerCase();
      const isDuplicate = (existingReminders || []).some((reminder) => {
        const existingText = String(reminder?.text ?? '').trim().toLowerCase();
        return existingText === normalizedTarget && !reminder?.isDraft;
      });

      if (isDuplicate) {
        return;
      }

      await Database.addReminder({
        userID,
        isDraft: false,
        text: currentText,
        createdAt: getCommitTimestampUTC(new Date())
      });
    } catch (err) {
      console.error(err);
    }
  }
}

customElements.define('fc-reminder-module', FCReminderModule);