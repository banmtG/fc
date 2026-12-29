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
      z-index: 99;
    }
    .container {
      display: flex;
      flex-direction: column;
      position: relative;
    }

    sl-popup::part(popup) {
      width: 100%;
      background: white;
      border: 1px solid #ccc;
      border-radius: 6px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.12);
      padding: 6px 0;
    }
    /* Hidden capture slot for row actions provided by the app */
    .hidden-slot {
      display: none;
    }

    sl-popup {
      z-index: 100;
    }

    
    /* scrollbar */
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
  <div class="container">
    <combo-input id="comboInput" placeholder="Select or add a new tag"></combo-input>
    <sl-popup id="popup" placement="bottom-start" distance="0" close-on-outside-click flip>
      <combo-menu id="comboMenu"></combo-menu>
    </sl-popup>
    <div class="hidden-slot">
      <slot name="row-actions" id="rowActionsSlot"></slot>
    </div>
  </div>
`;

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

    this.inputComp = this.shadowRoot.querySelector('#comboInput');
    this.menuComp = this.shadowRoot.querySelector('#comboMenu');
    this.popup = this.shadowRoot.querySelector('#popup');
    this.rowActionsSlot = this.shadowRoot.querySelector('#rowActionsSlot');

    this._inputFocusCount = 0;
    this._options = [];
    this._selected = new Set();
    this._optionStyleFn = null;
    this._lastMenuOptionsSignature = '';

    // Bind once
    this._onDocPointerDown = this._onDocPointerDown.bind(this);
    this._onComboMenuClose = this._onComboMenuClose.bind(this);
    this._onPopupShow = this._onPopupShow.bind(this);
    this._onPopupHide = this._onPopupHide.bind(this);

    this._onAtLeastClicked = this._onAtLeastClicked.bind(this);
  }

  connectedCallback() {
    const { signal } = this._abort;
    this.popup.anchor = this.inputComp.focusTarget;

    this.inputComp.addEventListener('typed-change', this._onTypedChange);
    this.inputComp.addEventListener('chip-remove', this._onChipRemove);
    this.inputComp.addEventListener('click', () => this._togglePopupOnClick(), { signal });

    this.menuComp.addEventListener('option-toggle', this._onOptionToggle);
    this.menuComp.addEventListener('option-add', this._onOptionAdd);
    this.menuComp.addEventListener('option-action', this._onOptionAction);
     
    this.menuComp.addEventListener('at-least-one-row-clicked', this._onAtLeastClicked);
   
    this.menuComp.addEventListener('combo-menu-close', this._onComboMenuClose);

    this.popup.addEventListener('sl-show', this._onPopupShow);
    this.popup.addEventListener('sl-hide', this._onPopupHide);

    this.inputComp.focusTarget.addEventListener('keydown', this._onInputKeyDown);

    // Collect actions from slot and pass to combo-menu
    this._collectRowActions();
    this.rowActionsSlot.addEventListener('slotchange', this._onRowActionsSlotChange);

    this._applyAttributes();
    this._updateChildren('');
  }

  disconnectedCallback() {
    this._abort.abort();

    this.inputComp.removeEventListener('typed-change', this._onTypedChange);
    this.inputComp.removeEventListener('chip-remove', this._onChipRemove);
    this.inputComp.removeEventListener('input-focus', this._onInputFocus);

    this.menuComp.removeEventListener('option-toggle', this._onOptionToggle);
    this.menuComp.removeEventListener('option-add', this._onOptionAdd);
    this.menuComp.removeEventListener('option-action', this._onOptionAction);

    this.menuComp.removeEventListener('at-least-one-row-clicked', this._onAtLeastClicked);

    this.menuComp.removeEventListener('combo-menu-close', this._onComboMenuClose);

    this.popup.removeEventListener('sl-show', this._onPopupShow);
    this.popup.removeEventListener('sl-hide', this._onPopupHide);

    document.removeEventListener('pointerdown', this._onDocPointerDown);

    this.inputComp.focusTarget.removeEventListener('keydown', this._onInputKeyDown);

    this.rowActionsSlot.removeEventListener('slotchange', this._onRowActionsSlotChange);
  }


  _onAtLeastClicked = (e) => {
    console.log(e.detail.label);  
    const label = e.detail.label;
    const record = this._options.find(o => o.label == label);
    record.atLeastOneSelect = false;
    console.log(record);
    console.log(this._options);    
  };
  // ---------- normalization ----------
  _normalizeOption(item) {
    if (typeof item === 'string') {
      return { label: item };
    }

    if (item && typeof item === 'object') {
      const label = String(item.label ?? item.text ?? item.value ?? '');
      return {
        ...item,
        label
      };
    }

    return { label: '' };
  }

  // ---------- outside click handler ----------
  _onDocPointerDown(e) {
    const path = e.composedPath();
    const clickedInsideInput = path.includes(this.inputComp);
    const popupPart = this.popup?.shadowRoot?.querySelector('[part="popup"]');
    const clickedInsidePopup = popupPart && path.includes(popupPart);

    if (!clickedInsideInput && !clickedInsidePopup) {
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

  // ---------- show/hide helpers ----------
  _togglePopupOnClick() {
    if (!this.popup.active) {
      this._showPopup();
    } else {
      this._hidePopup();
    }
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

    // Mirror allow-delete and confirm-delete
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

  // Expand both direct elements and <template> children
  _collectRowActions() {
    const assigned = this.rowActionsSlot.assignedNodes();
    const actions = [];

    for (const node of assigned) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      if (node.tagName?.toLowerCase() === 'template') {
        const tpl = node;
        const fragmentChildren = [...tpl.content.children];
        fragmentChildren.forEach(el => actions.push(el));
      } else {
        actions.push(node);
      }
    }

    this.menuComp.rowActions = actions;
  }

  _onRowActionsSlotChange = () => this._collectRowActions();

  // ---------- input key handler ----------
  _onInputKeyDown = (e) => {
    if (e.key === 'Escape') this._hidePopup();

    if (e.key !== 'Enter') return;

    const typed = this.inputComp.typedValue;
    const exists = this._options.some(o => o.label === typed);
    if (typed && !exists) {
      e.preventDefault();
      e.stopPropagation();
      this._addNewItem(typed);
    }
  };

  // ---------- handlers ----------
  _onDocMouseDown(e) {
    if (!this.contains(e.target)) this.popup.active = false;
  }

  _onInputFocus = () => {
    this._showPopup();
    this._updateChildren(this.inputComp.typedValue || '');
  };

  _onTypedChange = (e) => {
    this._showPopup();
    this._updateChildren(e.detail.value);
  };

  _onChipRemove = (e) => {
    this._selected.delete(e.detail.value);
    this._updateChildren(this.inputComp.typedValue || '');
    this._emitChange();
  };

  _onOptionToggle = (e) => {
    console.log('vao _onOptionToggle');
    const val = e.detail.value;
    if (this._selected.has(val)) this._selected.delete(val);
    else this._selected.add(val);
    this._updateChildren(this.inputComp.typedValue || '');
    this._emitChange();
  };

  _onOptionAdd = (e) => {
    const typed = e.detail.value;
    this._addNewItem(typed);
  };

_onOptionAction = (e) => {
  const { value, action } = e.detail;
  console.log(action);

  if (action === 'delete') {
    this._options = this._options.filter(o => o.label !== value);
    this._selected.delete(value);

    const filter = this.inputComp.typedValue || '';
    const q = filter.toLowerCase();
    const filtered = this._options.filter(opt =>
      opt.label.toLowerCase().includes(q)
    );
    // Keep signature in sync with current _options + filter
    this._lastMenuOptionsSignature = `${filter}::${this._optionsSignature(filtered)}`;

    // Remove only the single row from the DOM instead of re-rendering all rows
    if (typeof this.menuComp.removeOption === 'function') {
      this.menuComp.removeOption(value);
    }

    // Update chips & menu selection state without re-assigning menuComp.options
    this._updateChildren(filter, { selectionOnly: true });

    this._emitChange();
    this.dispatchEvent(new CustomEvent('combobox-item-deleted', {
      detail: { value, options: this.options },
      bubbles: true,
      composed: true
    }));
  } else {
    console.log('combobox-item-action emitted');
    this.dispatchEvent(new CustomEvent('combobox-item-action', {
      detail: { value, action },
      bubbles: true,
      composed: true
    }));
  }
};

  // ---------- internals ----------
  _addNewItem(typed) {
    const newOpt = { label: typed };
    this._options.push(newOpt);
    this._options.sort((a, b) => a.label.localeCompare(b.label));
    this._selected.add(typed);
    this.menuComp.lastAdded = typed;
    this.inputComp.clearTyped();
    this._updateChildren('');
    this._emitCreate(typed);
    this._emitChange();
  }

  _optionsSignature(list) {
    return JSON.stringify(list);
  }

  _updateChildren(filter = '', { selectionOnly = false, forceOptions = false } = {}) {
    this.inputComp.selected = [...this._selected];

    if (!selectionOnly) {
      const q = (filter || '').toLowerCase();
      const filtered = this._options.filter(opt =>
        opt.label.toLowerCase().includes(q)
      );
      const nextSig = `${filter}::${this._optionsSignature(filtered)}`;

      if (forceOptions || nextSig !== this._lastMenuOptionsSignature) {
        this._lastMenuOptionsSignature = nextSig;
        this.menuComp.options = filtered;
        this.menuComp.filter = filter;
      }
    }

    this.menuComp.selected = [...this._selected];
  }

  _emitChange() {
    console.log(`vao emit Change`);
    this.dispatchEvent(new CustomEvent('combobox-selection-changed', {
      detail: { value: this.value },
      bubbles: true,
      composed: true
    }));
  }

  _emitCreate(typed) {
    console.log(typed);
    this.dispatchEvent(new CustomEvent('combobox-item-created', {
      detail: { value: typed, options: this.options },
      bubbles: true,
      composed: true
    }));
  }

  set options(list) {
    console.log('vao setOptions');
    this._options = Array.isArray(list)
      ? list.map(item => this._normalizeOption(item)).filter(o => o.label)
      : [];

    const validLabels = new Set(this._options.map(o => o.label));
    this._selected = new Set([...this._selected].filter(label => validLabels.has(label)));

    this._updateChildren(this.inputComp.typedValue || '');
  }

  get options() {
    return this._options.map(o => ({ ...o }));
  }

  set value(list) {
    const incoming = Array.isArray(list) ? list : [];
    const validLabels = new Set(this._options.map(o => o.label));
    this._selected = new Set(incoming.filter(item => validLabels.has(item)));
    this._updateChildren(this.inputComp.typedValue || '');
    this._emitChange();
  }

  get value() {
    return [...this._selected];
  }
}

customElements.define('advanced-combobox', AdvancedCombobox);