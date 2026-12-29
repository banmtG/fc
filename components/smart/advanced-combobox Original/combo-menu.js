// combo-menu.js
import '../delete-button.js';
import { FocusStack } from '../../../core/focus-stack.js';
import { confirmDialog } from '../../../core/confirmDialog.js';

const menuTemplate = document.createElement('template');
menuTemplate.innerHTML = `
  <style>
    sl-menu {
      overflow-y: auto;
      z-index: 1000;
      padding: 0 5px;
    }

    sl-menu::-webkit-scrollbar {
      display: none;
    }

    .row-content {
      display: flex;
      align-items: center;
      width: 100%;
      padding: 0;
      font-size: 16px;
    }

    .row-content sl-checkbox {
      margin-right: 2px;
    }

    .row-content span {
      flex: 1; /* label grows to fill space */
      max-width: 90%;
      overflow: hidden;
    }

    .selected {
      font-weight: bold;
      font-style: normal;
    }

    .option-icon {
      width: 18px;
      height: 18px;
      object-fit: cover;
      border-radius: 4px;
      margin-right: 6px;
      flex-shrink: 0;
    }

    .row-content delete-button {
      margin-left: auto; /* push delete button to far right */
    }

    .add-row {
      padding: 2px 4px;
      cursor: pointer;
      font-weight: 600;
    }

    .newly-added {
      animation: new-item-flash 1.5s ease-out forwards;
    }

    @keyframes new-item-flash {
      0% { background-color: var(--sl-color-primary-300); }
      100% { background-color: transparent; }
    }

    .highlighted {
      background-color: var(--sl-color-primary-100);
      border-radius: 4px;
      font-style: normal;
    }

    .delete-icon {
      margin-left: 10px;
    }

    sl-menu-item::part(checked-icon) {
      display: none;
    }

    sl-menu-item::part(submenu-icon) {
      display: none;
    }

    .at-least-one-row {    
      font-style: italic;
      font-weight: lighter;
      color: grey;
    }

  </style>
  <sl-menu size="small" id="menu"></sl-menu>
`;

class ComboMenu extends HTMLElement {
  static get observedAttributes() {
    return ['max-height', 'allow-delete', 'confirm-delete'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(
      menuTemplate.content.cloneNode(true)
    );
    this.menu = this.shadowRoot.querySelector('#menu');

    this._options = [];
    this._selected = new Set();
    this._filter = '';
    this._rowCleanups = new Set();
    this._lastAdded = null;
    this._highlightIndex = -1;
    this._visibleItems = [];
    this._rowActions = [];
  }

  connectedCallback() {
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;

    // Register with FocusStack when menu is focused/opened
    FocusStack.push(this);

    this.bindKeyEvents();
    this._applyAttributes();
    this._renderMenu();
  }

  disconnectedCallback() {
    FocusStack.pop(this);
    this.unbindKeyEvents();
    for (const fn of this._rowCleanups) fn();
    this._rowCleanups.clear();
  }

  bindKeyEvents() {
    this.addEventListener('keydown', this._onKeyDown, true);
  }

  unbindKeyEvents() {
    this.removeEventListener('keydown', this._onKeyDown, true);
  }

  attributeChangedCallback() {
    this._applyAttributes();
    this._renderMenu();
  }

  _applyAttributes() {
    const mh = this.getAttribute('max-height');
    if (mh) {
      this.menu.style.maxHeight = mh;
      this.menu.style.overflowY = 'auto';
    } else {
      this.menu.style.maxHeight = '';
      this.menu.style.overflowY = '';
    }
  }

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

  set options(list) {
    this._options = Array.isArray(list)
      ? list.map(item => this._normalizeOption(item)).filter(o => o.label)
      : [];
    this._renderMenu();
  }

  get options() {
    return this._options.map(o => ({ ...o }));
  }

  set selected(list) {
    this._selected = new Set(Array.isArray(list) ? list : []);
    this._syncSelectedState();
  }

  _syncSelectedState() {
    const menuItems = [...this.menu.querySelectorAll('sl-menu-item[data-type="item"]')];
    for (const item of menuItems) {
      const val = item.dataset.value;
      const checkbox = item.querySelector('sl-checkbox');
      if (checkbox) {
        checkbox.checked = this._selected.has(val);
      }
    }
  }

  set filter(text) {
    this._filter = (text || '').toLowerCase();
    this._renderMenu();
  }

  set lastAdded(value) {
    this._lastAdded = value;
  }

  set rowActions(actions) {
    this._rowActions = Array.isArray(actions) ? [...actions] : [];
  }

  // ---------- custom option styling ----------
  set optionStyleFn(fn) {
    this._optionStyleFn = typeof fn === 'function' ? fn : null;
    this._renderMenu();
  }

  get optionStyleFn() {
    return this._optionStyleFn;
  }

  _applyOptionStyle(row, labelEl, option = {}) {
    // Reset classes each render so stale styles don't linger
    row.className = 'row-content';
    labelEl.className = '';

    if (typeof this._optionStyleFn === 'function') {
      this._optionStyleFn({ row, labelEl, option });
      // this._optionStyleFn({ row, labelEl, option, menu: this });
    }
  }

  // ---------- rendering ----------
  _renderMenu() {
    console.log('vao render');
    for (const fn of this._rowCleanups) fn();
    this._rowCleanups.clear();
    this.menu.innerHTML = '';

    const typed = (this._filter || '').trim();
    const matches = this._options.filter(opt =>
      opt.label.toLowerCase().includes(this._filter)
    );

    const optionMap = new Map(this._options.map(opt => [opt.label, opt]));
    const optionLabels = this._options.map(opt => opt.label);

    this._visibleItems = [];
    if (typed && !optionLabels.includes(typed)) {
      this._visibleItems.push({ type: 'add', value: typed, option: null });
    }
    for (const m of matches) {
      this._visibleItems.push({
        type: 'item',
        value: m.label,
        option: optionMap.get(m.label) ?? m
      });
    }

    if (this._highlightIndex < 0 || this._highlightIndex >= this._visibleItems.length) {
      this._highlightIndex = this._visibleItems.length > 0 ? 0 : -1;
    }

    this._visibleItems.forEach((vi, idx) => {
      const menuItem = document.createElement('sl-menu-item');
      menuItem.dataset.value = vi.value;
      menuItem.dataset.type = vi.type;

      if (vi.type === 'add') {
        const addRow = document.createElement('div');
        addRow.className = 'add-row';
        addRow.textContent = `Add "${vi.value}"`;
        if (idx === this._highlightIndex) addRow.classList.add('highlighted');
        menuItem.appendChild(addRow);
        this.menu.appendChild(menuItem);

        const onAddClick = (e) => {
          e.stopPropagation();
          this._emitAdd(vi.value);
          this._refocus();
        };
        addRow.addEventListener('click', onAddClick);
        this._rowCleanups.add(() => addRow.removeEventListener('click', onAddClick));
        return;
      }

      // Build row content
      const row = document.createElement('div');
      row.className = 'row-content';

      const checkbox = document.createElement('sl-checkbox');
      checkbox.checked = this._selected.has(vi.value);
      checkbox.tabIndex = -1;

      const labelEl = document.createElement('span');
      labelEl.textContent = vi.value;

      row.appendChild(checkbox);
      row.appendChild(labelEl);

      // Apply custom styling from option object
      this._applyOptionStyle(row, labelEl, vi.option);

      if (idx === this._highlightIndex) {
        row.classList.add('highlighted');
      }

      // Conditionally add delete icon
      if (this.hasAttribute('allow-delete')) {
        const deleteIcon = document.createElement('sl-icon');
        deleteIcon.setAttribute('name', 'trash');
        deleteIcon.classList.add('delete-icon');

        const onDeleteClick = async (e) => {
          e.stopPropagation();
          if (this.hasAttribute('confirm-delete')) {
            const confirmed = await confirmDialog.show(
              '⛔ Confirmation',
              `Delete this tag "${vi.value}"?`
            );
            if (!confirmed) return;
          }
          this.dispatchEvent(new CustomEvent('option-action', {
            detail: { value: vi.value, action: 'delete', option: vi.option },
            bubbles: true,
            composed: true
          }));
        };

        deleteIcon.addEventListener('click', onDeleteClick);
        this._rowCleanups.add(() => deleteIcon.removeEventListener('click', onDeleteClick));
        row.appendChild(deleteIcon);
      }

      menuItem.appendChild(row);
      this.menu.appendChild(menuItem);

      if (vi.value === this._lastAdded) {
        row.classList.add('newly-added');
        requestAnimationFrame(() => {
          menuItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
        setTimeout(() => {
          row.classList.remove('newly-added');
          this._lastAdded = null;
        }, 1600);
      }

      const onCheckboxChange = (e) => {
        e.stopPropagation();
        this._toggleLocal(vi.value, checkbox);
        this._emitToggle(vi.value, vi.option);
        this._refocus();
      };
      checkbox.addEventListener('sl-change', onCheckboxChange);

      const onRowClick = (e) => {
        e.stopPropagation();

        const deleteButton = e.target.closest('delete-button');
        if (deleteButton) return;

        this._toggleLocal(vi.value, checkbox);
        this._emitToggle(vi.value, vi.option);
        this._refocus();
      };
      row.addEventListener('click', onRowClick);

      this._rowCleanups.add(() => {
        checkbox.removeEventListener('sl-change', onCheckboxChange);
        row.removeEventListener('click', onRowClick);
      });
    });
  }

  removeOption(value) {
  this._options = this._options.filter(o => o.label !== value);
  this._selected.delete(value);

  // Find by label in _rowRefs or fall back to querying data-value in this.menu
  const entry = this._rowRefs?.get(value);
  if (entry) {
    if (Array.isArray(entry.cleanups)) {
      for (const fn of entry.cleanups) {
        fn();
        this._rowCleanups?.delete(fn);
      }
    }
    entry.menuItem?.remove();
    this._rowRefs.delete(value);
  } else {
    const itemNode = [...this.menu.querySelectorAll('sl-menu-item[data-type="item"]')].find(
      el => el.dataset.value === value
    );
    itemNode?.remove();
  }

  this._visibleItems = this._visibleItems.filter(
    vi => !(vi.type === 'item' && vi.value === value)
  );

  if (this._visibleItems.length === 0) {
    this._highlightIndex = -1;
  } else if (this._highlightIndex >= this._visibleItems.length) {
    this._highlightIndex = this._visibleItems.length - 1;
    this._applyHighlight();
  }
}

  // ---------- keyboard ----------
  _onKeyDown = (e) => {
    if (FocusStack.peek() !== this) {
      return;
    }

    if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Escape'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
    }

    if (e.key === 'Escape') {
      this.dispatchEvent(new CustomEvent('combo-menu-close', {
        bubbles: false,
        composed: true
      }));
      return;
    }

    if (this._visibleItems.length === 0 || this._highlightIndex < 0) {
      this._refocus();
      return;
    }

    if (e.key === 'ArrowDown') {
      this._highlightIndex = (this._highlightIndex + 1) % this._visibleItems.length;
      this._applyHighlight();
      this._refocus();
      return;
    }

    if (e.key === 'ArrowUp') {
      this._highlightIndex =
        (this._highlightIndex - 1 + this._visibleItems.length) % this._visibleItems.length;
      this._applyHighlight();
      this._refocus();
      return;
    }

    const current = this._visibleItems[this._highlightIndex];
    if (!current) {
      this._refocus();
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      if (current.type === 'add') {
        this._emitAdd(current.value);
        this._refocus();
        return;
      }
      const { checkbox, row } = this._findDomForIndex(this._highlightIndex);
      console.log(row);
      this._applyNormalStyle(row);
      this._toggleLocal(current.value, checkbox);
      this._emitToggle(current.value, current.option);
      this._refocus();
      return;
    }
  };

  // ---------- highlight ----------
  _applyHighlight() {
    const nodes = [...this.menu.querySelectorAll('sl-menu-item')];
    nodes.forEach((node, idx) => {
      const type = node.dataset.type;
      const content = type === 'add'
        ? node.querySelector('.add-row')
        : node.querySelector('.row-content');
      if (!content) return;
      if (idx === this._highlightIndex) {
        content.classList.add('highlighted');
        node.scrollIntoView({ block: 'nearest' });
      } else {
        content.classList.remove('highlighted');
      }
    });
  }

  

    _applyNormalStyle(row) {
      if (row.classList.contains('at-least-one-row')) {
        console.log(row);
        const label = row.parentElement.getAttribute('data-value');        
        this.dispatchEvent(new CustomEvent('at-least-one-row-clicked', {
          detail: { label },
          bubbles: true,
          composed: true
        }));

        row.classList.remove('at-least-one-row');
      }
    }

  // ---------- helpers ----------
  _findDomForIndex(index) {
    const nodes = [...this.menu.querySelectorAll('sl-menu-item')];
    const node = nodes[index];
    const row = node.querySelector('.row-content');
    if (!node) return { node: null, checkbox: null, content: null };
    const checkbox = node.querySelector('sl-checkbox');
    const content = node.dataset.type === 'add'
      ? node.querySelector('.add-row')
      : node.querySelector('.row-content');
    return { node, checkbox, row, content };
  }

  _refocus() {
    requestAnimationFrame(() => {
      if (!this.isConnected) return;
      if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
      this.focus({ preventScroll: true });
    });
  }

  _toggleLocal(value, checkbox) {
    console.log(value , checkbox);
    const row = checkbox.parentElement;
    this._applyNormalStyle(row);
    // row.classList.remove('at-least-one-row');
    console.log(row);
    if (checkbox) checkbox.checked = !checkbox.checked;
    if (this._selected.has(value)) {
      this._selected.delete(value);
    } else {
      this._selected.add(value);
    }
  }

  

  // ---------- emitters ----------
  _emitAdd(value) {
    this.dispatchEvent(new CustomEvent('option-add', {
      detail: { value },
      bubbles: true,
      composed: true
    }));
  }

  _emitToggle(value, option = null) {
    console.log('emitToggle');
    this.dispatchEvent(new CustomEvent('option-toggle', {
      detail: { value, option },
      bubbles: true,
      composed: true
    }));
  }
}

customElements.define('combo-menu', ComboMenu);