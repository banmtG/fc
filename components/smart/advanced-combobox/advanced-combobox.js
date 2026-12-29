// advanced-combobox.js
import './combo-input.js';
import './combo-menu.js';
import './combo-chip.js';

const comboTemplate = document.createElement('template');
comboTemplate.innerHTML = `
  <style>
    :host {
      display: block;
      position: relative;
      font-family: var(--sl-font-sans);
      z-index: 10;
    }

    .container {
      display: flex;
      flex-direction: column;
      position: relative;
      z-index: 10;
    }

    sl-popup::part(popup) {
      width: 100%;
      background: white;
      border: 1px solid #ccc;
      border-radius: 6px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.12);
      padding: 6px 0;
    }

    .hidden-slot {
      display: none;
    }

    sl-popup {
      z-index: 9000;
    }

    ::-webkit-scrollbar {
      width: 1px;
      height: 1px;
    }

    ::-webkit-scrollbar-track {
      -webkit-box-shadow: inset 0 0 6px rgba(0, 0, 0, 0.3);
      -webkit-border-radius: 10px;
      border-radius: 10px;
    }

    ::-webkit-scrollbar-thumb {
      -webkit-border-radius: 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.3);
      -webkit-box-shadow: inset 0 0 6px rgba(0, 0, 0, 0.5);
    }

    ::-webkit-scrollbar-thumb:window-inactive {
      background: rgba(255, 255, 255, 0.3);
    }
  </style>
  <div class="container" tabindex="0">
    <combo-input id="comboInput" placeholder="Select or add a new tag"></combo-input>
    <sl-popup id="popup" placement="bottom-start" distance="0" close-on-outside-click flip>
      <combo-menu id="comboMenu"></combo-menu>
    </sl-popup>
    <div class="hidden-slot">
      <slot name="row-actions" id="rowActionsSlot"></slot>
    </div>
  </div>
`;

let comboIdCounter = 0;

class AdvancedCombobox extends HTMLElement {
  static get observedAttributes() {
    return ['max-height', 'allow-delete', 'confirm-delete', 'size'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(
      comboTemplate.content.cloneNode(true)
    );
    this._abort = new AbortController();

    this.container = this.shadowRoot.querySelector('.container');
    this.inputComp = this.shadowRoot.querySelector('#comboInput');
    this.menuComp = this.shadowRoot.querySelector('#comboMenu');
    this.popup = this.shadowRoot.querySelector('#popup');
    this.rowActionsSlot = this.shadowRoot.querySelector('#rowActionsSlot');

    this._options = [];
    this._selected = new Set(); // Set of option IDs (strings)
    this._optionStyleFn = null;
    this._createOptionFn = null;
    this._lastMenuOptionsSignature = '';
    this._lastAction = null;
    this._lastTarget = null;

    this._onDocPointerDown = this._onDocPointerDown.bind(this);
    this._onComboMenuClose = this._onComboMenuClose.bind(this);
    this._onPopupShow = this._onPopupShow.bind(this);
    this._onPopupHide = this._onPopupHide.bind(this);
    this._onAtLeastClicked = this._onAtLeastClicked.bind(this);
  }

  connectedCallback() {
    const { signal } = this._abort;
    this.popup.anchor = this.inputComp.focusTarget;

    if (this._optionStyleFn && this.menuComp) {
      this.menuComp.optionStyleFn = this._optionStyleFn;
    }

    this.inputComp.addEventListener('typed-change', this._onTypedChange, { signal });
    this.inputComp.addEventListener('chip-remove', this._onChipRemove, { signal });
    this.inputComp.addEventListener('input-focus', this._onInputFocus, { signal });

    this.menuComp.addEventListener('option-toggle', this._onOptionToggle, { signal });
    this.menuComp.addEventListener('option-add', this._onOptionAdd, { signal });
    this.menuComp.addEventListener('option-action', this._onOptionAction, { signal });
    this.menuComp.addEventListener('at-least-one-row-clicked', this._onAtLeastClicked, { signal });
    this.menuComp.addEventListener('combo-menu-close', this._onComboMenuClose, { signal });

    this.popup.addEventListener('sl-show', this._onPopupShow, { signal });
    this.popup.addEventListener('sl-hide', this._onPopupHide, { signal });

    this.inputComp.focusTarget.addEventListener('keydown', this._onInputKeyDown, { signal });

    this._collectRowActions();
    this.rowActionsSlot.addEventListener('slotchange', this._onRowActionsSlotChange, { signal });

    this._applyAttributes();
    this._updateChildren('', { forceOptions: true });
  }

  disconnectedCallback() {
    this._abort.abort();
    this._abort = new AbortController();
    document.removeEventListener('pointerdown', this._onDocPointerDown);
  }

  _makeId(label = '') {
    comboIdCounter += 1;
    const slug = String(label || 'opt')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'opt';
    return `${slug}-${comboIdCounter}`;
  }

  _normalizeOption(item) {
    if (typeof item === 'string') {
      const label = item.trim();
      return { id: this._makeId(label), label };
    }

    if (item && typeof item === 'object') {
      const label = String(item.label ?? item.text ?? item.value ?? '').trim();
      const hasId = item.id !== undefined && item.id !== null && String(item.id).trim() !== '';
      return {
        ...item,
        id: hasId ? String(item.id) : this._makeId(label),
        label
      };
    }

    return { id: '', label: '' };
  }

  _findOption(idOrLabel) {
    if (idOrLabel == null) return null;
    const key = String(idOrLabel);
    return this._options.find(o => String(o.id) === key || o.label === idOrLabel) ?? null;
  }

  _menuSignature(filter, filteredList) {
    return `${filter}::${JSON.stringify(filteredList)}`;
  }

  _makeTarget(id, option = null, fallbackLabel = '') {
    const resolvedId = id != null ? String(id) : (option?.id != null ? String(option.id) : '');
    const resolvedLabel =
      option?.label ??
      option?.text ??
      (fallbackLabel !== '' ? String(fallbackLabel) : resolvedId);

    return {
      id: resolvedId,
      label: String(resolvedLabel ?? ''),
      option: option ? { ...option, id: resolvedId, label: String(resolvedLabel ?? '') } : null
    };
  }

  _onAtLeastClicked = (e) => {
    const record = this._findOption(e.detail?.id ?? e.detail?.label);
    if (record) {
      record.atLeastOneSelect = false;
    }
  };

  _onDocPointerDown(e) {
    const path = e.composedPath();
    const clickedInsideHost = path.includes(this);
    const clickedInsideInput = path.includes(this.inputComp);
    const popupPart = this.popup?.shadowRoot?.querySelector('[part="popup"]');
    const clickedInsidePopup = popupPart && path.includes(popupPart);

    if (!clickedInsideHost && !clickedInsideInput && !clickedInsidePopup) {
      this._hidePopup();
    }
  }

  set optionStyleFn(fn) {
    this._optionStyleFn = typeof fn === 'function' ? fn : null;
    if (this.menuComp) {
      this.menuComp.optionStyleFn = this._optionStyleFn;
    }
  }

  get optionStyleFn() {
    return this._optionStyleFn ?? null;
  }

  set createOptionFn(fn) {
    this._createOptionFn = typeof fn === 'function' ? fn : null;
  }

  get createOptionFn() {
    return this._createOptionFn ?? null;
  }

  _showPopup() {
    if (!this.popup.active) {
      this.popup.active = true;
      document.addEventListener('pointerdown', this._onDocPointerDown);
    }
  }

  _hidePopup() {
    if (this.popup.active) {
      this.popup.active = false;
      document.removeEventListener('pointerdown', this._onDocPointerDown);
    }
  }

  _onComboMenuClose() {
    this._hidePopup();
  }

  _onPopupShow() {
    document.addEventListener('pointerdown', this._onDocPointerDown);
  }

  _onPopupHide() {
    document.removeEventListener('pointerdown', this._onDocPointerDown);
  }

  attributeChangedCallback() {
    this._applyAttributes();
  }

  _applyAttributes() {
    const mh = this.getAttribute('max-height');
    if (mh) {
      this.popup.style.maxHeight = mh;
      this.popup.style.overflow = 'auto';
      this.menuComp.setAttribute('max-height', mh);
    } else {
      this.popup.style.maxHeight = '';
      this.popup.style.overflow = '';
      this.menuComp.removeAttribute('max-height');
    }

    const size = this.getAttribute('size');
    if (size) {
      this.inputComp.setAttribute('size', size);
    }

    if (this.hasAttribute('allow-delete')) {
      this.menuComp.setAttribute('allow-delete', '');
    } else {
      this.menuComp.removeAttribute('allow-delete');
    }

    if (this.hasAttribute('confirm-delete')) {
      this.menuComp.setAttribute('confirm-delete', '');
    } else {
      this.menuComp.removeAttribute('confirm-delete');
    }
  }

  _collectRowActions() {
    const assigned = this.rowActionsSlot.assignedNodes();
    const actions = [];

    for (const node of assigned) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      if (node.tagName?.toLowerCase() === 'template') {
        actions.push(...node.content.children);
      } else {
        actions.push(node);
      }
    }

    this.menuComp.rowActions = actions;
  }

  _onRowActionsSlotChange = () => this._collectRowActions();

  _onInputKeyDown = (e) => {
    if (e.key === 'Escape') {
      this._hidePopup();
      return;
    }

    if (e.key !== 'Enter') return;

    const typed = String(this.inputComp.typedValue ?? '').trim();
    if (!typed) return;

    const exists = this._options.some(
      o => o.label.toLowerCase() === typed.toLowerCase()
    );

    if (!exists) {
      e.preventDefault();
      e.stopPropagation();
      this._addNewItem(typed);
    }
  };

  _onInputFocus = () => {
    this._showPopup();
  };

  _onTypedChange = (e) => {
    this._showPopup();
    this._updateChildren(e.detail?.value ?? '');
  };

  _onChipRemove = (e) => {
    const detail = e.detail ?? {};
    const opt = this._findOption(detail.id ?? detail.value ?? detail.label);
    const id = String(opt ? opt.id : detail.value);
    if (!this._selected.has(id)) return;

    this._selected.delete(id);
    this._updateChildren(this.inputComp.typedValue || '', { selectionOnly: true });
    this._emitChange('unselect', this._makeTarget(id, opt, detail.label));
  };

  _onOptionToggle = (e) => {
    const detail = e.detail ?? {};
    const rawVal = detail.value;
    const opt = detail.option ?? this._findOption(rawVal);
    const id = String(opt?.id ?? rawVal);
    if (!id) return;

    let action;
    if (this._selected.has(id)) {
      this._selected.delete(id);
      action = 'unselect';
    } else {
      this._selected.add(id);
      action = 'select';
    }

    this._updateChildren(this.inputComp.typedValue || '', { selectionOnly: true });
    this._emitChange(action, this._makeTarget(id, opt, detail.label));
  };

  _onOptionAdd = (e) => {
    const detail = e.detail ?? {};
    const typed = String(detail.label ?? detail.value ?? '').trim();
    if (!typed) return;
    this._addNewItem(typed);
  };

  _onOptionAction = (e) => {
    const detail = e?.detail ?? {};
    const { id, value, label, action } = detail;
    if (!action) return;

    const lookupKey = id ?? value ?? label;
    const target = this._findOption(lookupKey);
    const targetId = target?.id != null
      ? String(target.id)
      : lookupKey != null
        ? String(lookupKey)
        : '';

    if (action !== 'delete') {
      this.dispatchEvent(new CustomEvent('combobox-item-action', {
        detail: {
          value: targetId,
          id: targetId,
          label: label ?? target?.label ?? '',
          option: target ?? null,
          action
        },
        bubbles: true,
        composed: true
      }));
      return;
    }

    const deletedOption = target
      ? { ...target, id: targetId }
      : { id: targetId, label: String(label ?? targetId) };

    const wasSelected = this._selected.delete(targetId);

    this._options = this._options.filter((o) => {
      if (o && typeof o === 'object' && o.id != null) {
        return String(o.id) !== targetId;
      }
      return String(o?.label ?? o) !== deletedOption.label;
    });

    const filter = this.inputComp?.typedValue || '';
    const hasFilter = filter.trim().length > 0;
    const q = filter.toLowerCase();
    const filtered = this._options.filter(opt =>
      String(opt?.label ?? opt ?? '').toLowerCase().includes(q)
    );
    this._lastMenuOptionsSignature = this._menuSignature(filter, filtered);

    if (hasFilter || typeof this.menuComp?.removeOption !== 'function') {
      this._updateChildren(filter, { forceOptions: true });
    } else {
      this.menuComp.removeOption(targetId);
      this._updateChildren(filter, { selectionOnly: true });
    }

    this._emitChange(
      wasSelected ? 'unselect' : null,
      this._makeTarget(targetId, deletedOption, deletedOption.label)
    );

    this.dispatchEvent(new CustomEvent('combobox-item-deleted', {
      detail: {
        value: deletedOption.id,
        id: deletedOption.id,
        label: deletedOption.label,
        option: deletedOption,
        options: this.options
      },
      bubbles: true,
      composed: true
    }));
  };

  _buildCreatedOption(typed) {
    const custom = typeof this._createOptionFn === 'function'
      ? this._createOptionFn(typed)
      : null;

    const base = custom && typeof custom === 'object'
      ? { ...custom, label: String(custom.label ?? typed).trim() || typed }
      : { label: typed };

    return this._normalizeOption(base);
  }

  _addNewItem(typed) {
    const label = String(typed ?? '').trim();
    if (!label) return;

    const existing = this._options.find(
      o => o.label.toLowerCase() === label.toLowerCase()
    );

    if (existing) {
      const id = String(existing.id);
      this._selected.add(id);
      this.inputComp?.clearTyped?.();
      this._updateChildren('', { selectionOnly: true });
      this._emitChange('select', this._makeTarget(id, existing, label));
      return;
    }

    const newOpt = this._buildCreatedOption(label);
    const id = String(newOpt.id);

    this._options.push(newOpt);
    this._selected.add(id);

    if ('lastAdded' in this.menuComp) {
      this.menuComp.lastAdded = newOpt.label;
    }
    this.inputComp?.clearTyped?.();

    this._updateChildren('', { forceOptions: true });
    this._emitCreate(newOpt);
    this._emitChange('select', this._makeTarget(id, newOpt, label));
  }

  _selectedObjects() {
    const byId = new Map(this._options.map(o => [String(o.id), o]));
    return [...this._selected].map(id => {
      const key = String(id);
      return { ...(byId.get(key) ?? { id: key, label: key }) };
    });
  }

  _updateChildren(filter = '', { selectionOnly = false, forceOptions = false } = {}) {
    this.inputComp.selected = this._selectedObjects();

    if (!selectionOnly) {
      const q = String(filter || '').toLowerCase();
      const filtered = this._options.filter(opt =>
        String(opt?.label ?? '').toLowerCase().includes(q)
      );
      const nextSig = this._menuSignature(filter, filtered);

      if (forceOptions || nextSig !== this._lastMenuOptionsSignature) {
        this._lastMenuOptionsSignature = nextSig;
        this.menuComp.options = filtered;
        this.menuComp.filter = filter;
      }
    }

    this.menuComp.selected = [...this._selected];
  }

  _emitChange(action = null, target = null) {
    const selectedIds = this.value;
    const selectedOptions = this._selectedObjects();

    this._lastAction = action;
    this._lastTarget = target;

    this.dispatchEvent(new CustomEvent('combobox-selection-changed', {
      detail: {
        value: selectedIds,
        selectedIds,
        selectedLabels: selectedOptions.map(o => o.label),
        selectedOptions,
        action,
        target
      },
      bubbles: true,
      composed: true
    }));
  }

  _emitCreate(option) {
    const safeOption = option && typeof option === 'object'
      ? option
      : this._normalizeOption(String(option ?? ''));

    this.dispatchEvent(new CustomEvent('combobox-item-created', {
      detail: {
        value: safeOption.id,
        id: safeOption.id,
        label: safeOption.label,
        option: { ...safeOption },
        options: this.options
      },
      bubbles: true,
      composed: true
    }));
  }

  set options(list) {
    this._options = Array.isArray(list)
      ? list.map(item => this._normalizeOption(item)).filter(o => o.label)
      : [];

    const validIds = new Set(this._options.map(o => String(o.id)));
    this._selected = new Set([...this._selected].map(String).filter(id => validIds.has(id)));

    this._updateChildren(this.inputComp.typedValue || '', { forceOptions: true });
  }

  get options() {
    return this._options.map(o => ({ ...o }));
  }

  set value(list) {
    const incoming = Array.isArray(list) ? list : [];
    const resolved = incoming
      .map(item => {
        const opt = this._findOption(item?.id ?? item?.label ?? item);
        return opt ? String(opt.id) : null;
      })
      .filter(Boolean);
    this._selected = new Set(resolved);
    this._updateChildren(this.inputComp.typedValue || '', { selectionOnly: true });
    this._emitChange();
  }

  get value() {
    return [...this._selected];
  }
}

customElements.define('advanced-combobox', AdvancedCombobox);