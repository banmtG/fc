// combo-menu.js
import '../delete-button.js';
import { FocusStack } from '../../../core/focus-stack.js';
import { confirmDialog } from '../../../core/confirmDialog.js';

const menuTemplate = document.createElement('template');
menuTemplate.innerHTML = `
  <style>
    sl-menu {
      overflow-y: auto;
      z-index: 10;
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
      flex: 1;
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
      margin-left: auto;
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

let menuIdCounter = 0;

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
    this._selected = new Set(); // Set of option IDs
    this._filter = '';
    this._rowCleanups = new Set();
    this._rowRefs = new Map(); // id -> { menuItem, row, labelEl, checkbox, option, cleanups }
    this._lastAdded = null;
    this._highlightIndex = -1;
    this._visibleItems = [];
    this._rowActions = [];
    this._optionStyleFn = null;
  }

  connectedCallback() {
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
    // FocusStack.push(this);
    this.bindKeyEvents();
    this._applyAttributes();
    this._renderMenu();
  }

  disconnectedCallback() {
    // FocusStack.pop(this);
    this.unbindKeyEvents();
    this._clearRowRefs();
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
      menuIdCounter += 1;
      const slug = item.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'opt';
      return { id: `${slug}-${menuIdCounter}`, label: item };
    }
    if (item && typeof item === 'object') {
      const label = String(item.label ?? item.text ?? item.value ?? '');
      const hasId = item.id !== undefined && item.id !== null && String(item.id).trim() !== '';
      const id = hasId ? String(item.id) : `${label.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'opt'}-${++menuIdCounter}`;
      return { ...item, id, label };
    }
    return { id: '', label: '' };
  }

  _resolveId(idOrLabel) {
    if (this._selected.has(idOrLabel)) return idOrLabel;
    const match = this._options.find(o => o.id === idOrLabel || o.label === idOrLabel);
    return match ? match.id : String(idOrLabel);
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
    const incoming = Array.isArray(list) ? list : [];
    this._selected = new Set(incoming.map(item => this._resolveId(item?.id ?? item?.label ?? item)));
    this._syncSelectedState();
  }

  _syncSelectedState() {
    this._rowRefs.forEach(({ checkbox, row, labelEl, option }, id) => {
      const isSelected = this._selected.has(id);
      if (checkbox && checkbox.checked !== isSelected) {
        checkbox.checked = isSelected;
      }
      if (row && labelEl) {
        this._applyOptionStyle(row, labelEl, option);
      }
    });
  }

  set filter(text) {
    const nextFilter = (text || '').toLowerCase();
    if (nextFilter === this._filter) return;
    this._filter = nextFilter;
    this._renderMenu();
  }

  set lastAdded(value) {
    this._lastAdded = value;
  }

  set rowActions(actions) {
    this._rowActions = Array.isArray(actions) ? [...actions] : [];
  }

  set optionStyleFn(fn) {
    this._optionStyleFn = typeof fn === 'function' ? fn : null;
    this._rowRefs.forEach(({ row, labelEl, option }) => {
      if (row && labelEl) this._applyOptionStyle(row, labelEl, option);
    });
  }

  get optionStyleFn() {
    return this._optionStyleFn;
  }

  _applyOptionStyle(row, labelEl, option = {}) {
    row.className = 'row-content';
    labelEl.className = '';

    if (option?.atLeastOneSelect) {
      row.classList.add('at-least-one-row');
    }

    if (typeof this._optionStyleFn === 'function') {
      this._optionStyleFn({ row, labelEl, option });
    }
  }

  _clearRowRefs() {
    for (const fn of this._rowCleanups) fn();
    this._rowCleanups.clear();
    this._rowRefs.clear();
  }

  _renderMenu() {
    this._clearRowRefs();
    this.menu.innerHTML = '';

    const typed = (this._filter || '').trim();
    const matches = this._options.filter(opt =>
      opt.label.toLowerCase().includes(this._filter)
    );
    const optionLabels = this._options.map(opt => opt.label);

    this._visibleItems = [];
    if (typed && !optionLabels.includes(typed)) {
      this._visibleItems.push({ type: 'add', id: `__add__:${typed}`, value: typed, label: typed, option: null });
    }
    for (const m of matches) {
      this._visibleItems.push({
        type: 'item',
        id: m.id,
        value: m.id,
        label: m.label,
        option: m
      });
    }

    if (this._highlightIndex < 0 || this._highlightIndex >= this._visibleItems.length) {
      this._highlightIndex = this._visibleItems.length > 0 ? 0 : -1;
    }

    this._visibleItems.forEach((vi, idx) => {
      const menuItem = document.createElement('sl-menu-item');
      menuItem.dataset.value = vi.id;
      menuItem.dataset.id = vi.id;
      menuItem.dataset.label = vi.label;
      menuItem.dataset.type = vi.type;

      if (vi.type === 'add') {
        const addRow = document.createElement('div');
        addRow.className = 'add-row';
        addRow.textContent = `Add "${vi.label}"`;
        if (idx === this._highlightIndex) addRow.classList.add('highlighted');
        menuItem.appendChild(addRow);
        this.menu.appendChild(menuItem);

        const onAddClick = (e) => {
          e.stopPropagation();
          this._emitAdd(vi.label);
          this._refocus();
        };
        addRow.addEventListener('click', onAddClick);
        this._rowCleanups.add(() => addRow.removeEventListener('click', onAddClick));
        return;
      }

      const row = document.createElement('div');
      row.className = 'row-content';

      const checkbox = document.createElement('sl-checkbox');
      checkbox.checked = this._selected.has(vi.id);
      checkbox.tabIndex = -1;

      const labelEl = document.createElement('span');
      labelEl.textContent = vi.label;

      row.appendChild(checkbox);
      row.appendChild(labelEl);

      if (vi.option?.atLeastOneSelect) {
        row.classList.add('at-least-one-row');
      }

      this._applyOptionStyle(row, labelEl, vi.option);

      if (idx === this._highlightIndex) {
        row.classList.add('highlighted');
      }

      const rowCleanups = [];
      const addCleanup = (fn) => {
        rowCleanups.push(fn);
        this._rowCleanups.add(fn);
      };

      if (this.hasAttribute('allow-delete')) {
        const deleteIcon = document.createElement('sl-icon');
        deleteIcon.setAttribute('name', 'trash');
        deleteIcon.classList.add('delete-icon');

        const onDeleteClick = async (e) => {
          e.stopPropagation();
          if (this.hasAttribute('confirm-delete')) {
            const confirmed = await confirmDialog.show(
              '⛔ Confirmation',
              `Delete this tag "${vi.label}"?`
            );
            if (!confirmed) return;
          }
          this.dispatchEvent(new CustomEvent('option-action', {
            detail: {
              value: vi.id,
              id: vi.id,
              label: vi.label,
              action: 'delete',
              option: vi.option
            },
            bubbles: true,
            composed: true
          }));
        };

        deleteIcon.addEventListener('click', onDeleteClick);
        addCleanup(() => deleteIcon.removeEventListener('click', onDeleteClick));
        row.appendChild(deleteIcon);
      }

      menuItem.appendChild(row);
      this.menu.appendChild(menuItem);

      this._rowRefs.set(vi.id, {
        menuItem,
        row,
        labelEl,
        checkbox,
        option: vi.option,
        cleanups: rowCleanups
      });

      if (vi.id === this._lastAdded || vi.label === this._lastAdded) {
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
        this._setSelectedFromCheckbox(vi.id, checkbox.checked, row);
        this._emitToggle(vi.id, vi.option);
        this._refocus();
      };
      checkbox.addEventListener('sl-change', onCheckboxChange);

      const onRowClick = (e) => {
        e.stopPropagation();
        if (
          e.target.closest('sl-checkbox') ||
          e.target.closest('delete-button') ||
          e.target.closest('.delete-icon')
        ) {
          return;
        }
        const nextChecked = !this._selected.has(vi.id);
        this._setSelectedFromCheckbox(vi.id, nextChecked, row);
        this._emitToggle(vi.id, vi.option);
        this._refocus();
      };
      row.addEventListener('click', onRowClick);

      addCleanup(() => {
        checkbox.removeEventListener('sl-change', onCheckboxChange);
        row.removeEventListener('click', onRowClick);
      });
    });
  }

  removeOption(idOrLabel) {
    const target = this._options.find(o => o.id === idOrLabel || o.label === idOrLabel);
    const targetId = target ? target.id : String(idOrLabel);

    this._options = this._options.filter(o => o.id !== targetId);
    this._selected.delete(targetId);

    const entry = this._rowRefs.get(targetId);
    if (entry) {
      if (Array.isArray(entry.cleanups)) {
        for (const fn of entry.cleanups) {
          fn();
          this._rowCleanups.delete(fn);
        }
      }
      entry.menuItem?.remove();
      this._rowRefs.delete(targetId);
    }

    this._visibleItems = this._visibleItems.filter(
      vi => !(vi.type === 'item' && vi.id === targetId)
    );

    if (this._visibleItems.length === 0) {
      this._highlightIndex = -1;
    } else if (this._highlightIndex >= this._visibleItems.length) {
      this._highlightIndex = this._visibleItems.length - 1;
      this._applyHighlight();
    }
  }

  _setSelectedFromCheckbox(id, nextChecked, row) {
    const ref = this._rowRefs.get(id);
    const targetRow = row || ref?.row;
    const checkbox = ref?.checkbox;

    if (targetRow) {
      this._applyNormalStyle(targetRow);
    }
    if (checkbox && checkbox.checked !== nextChecked) {
      checkbox.checked = nextChecked;
    }
    if (nextChecked) {
      this._selected.add(id);
    } else {
      this._selected.delete(id);
    }
  }

  _onKeyDown = (e) => {
    // if (FocusStack.peek() !== this) return;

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
        this._emitAdd(current.label);
        this._refocus();
        return;
      }
      const { checkbox, row } = this._findDomForIndex(this._highlightIndex);
      const nextChecked = !this._selected.has(current.id);
      this._applyNormalStyle(row);
      if (checkbox) checkbox.checked = nextChecked;
      if (nextChecked) this._selected.add(current.id);
      else this._selected.delete(current.id);
      this._emitToggle(current.id, current.option);
      this._refocus();
    }
  };

  _applyHighlight() {
    const nodes = [...this.menu.querySelectorAll('sl-menu-item')];
    nodes.forEach((node, idx) => {
      const content = node.dataset.type === 'add'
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
    if (row && row.classList.contains('at-least-one-row')) {
      const id = row.parentElement?.getAttribute('data-value') || '';
      const label = row.parentElement?.getAttribute('data-label') || id;
      const option = this._options.find(o => o.id === id || o.label === label) ?? null;
      if (option && 'atLeastOneSelect' in option) {
        option.atLeastOneSelect = false;
      }
      this.dispatchEvent(new CustomEvent('at-least-one-row-clicked', {
        detail: { id, label, option },
        bubbles: true,
        composed: true
      }));
      row.classList.remove('at-least-one-row');
    }
  }

  _findDomForIndex(index) {
    const nodes = [...this.menu.querySelectorAll('sl-menu-item')];
    const node = nodes[index];
    if (!node) return { node: null, checkbox: null, row: null, content: null };
    const row = node.querySelector('.row-content');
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

  _emitAdd(value) {
    this.dispatchEvent(new CustomEvent('option-add', {
      detail: { value, label: value },
      bubbles: true,
      composed: true
    }));
  }

  _emitToggle(id, option = null) {
    this.dispatchEvent(new CustomEvent('option-toggle', {
      detail: {
        value: id,
        id,
        label: option?.label ?? '',
        option
      },
      bubbles: true,
      composed: true
    }));
  }
}

customElements.define('combo-menu', ComboMenu);