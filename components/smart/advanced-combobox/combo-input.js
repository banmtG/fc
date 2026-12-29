// combo-input.js
import './combo-chip.js';

const inputTemplate = document.createElement('template');
inputTemplate.innerHTML = `
  <style>
    .chips {
      display: flex !important;
      flex-direction: row;
      flex-wrap: nowrap;
      gap: 3px;
      align-items: center;
      overflow-x: scroll;
      background: yellow;
    }

    .chips::-webkit-scrollbar {
      display: none;
    }

    sl-input::part(prefix) {
      max-width: 65%;
      min-width: 0px;
      width: 0;
    }

    sl-input::part(base) {
      font-size: 16px;
    }
  </style>
  <sl-input id="input" clearable>
    <div slot="prefix" class="chips" id="chips"></div>
  </sl-input>
`;

class ComboInput extends HTMLElement {
  static get observedAttributes() {
    return ['label', 'placeholder', 'size'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(
      inputTemplate.content.cloneNode(true)
    );
    this.input = this.shadowRoot.querySelector('#input');
    this.chipsContainer = this.shadowRoot.querySelector('#chips');
    this._selected = [];
  }

  connectedCallback() {
    this.input.addEventListener('input', this._onInput);
    this.input.addEventListener('sl-clear', this._onClear);
    this.input.addEventListener('focus', this._onFocus);
    this.input.addEventListener('click', this._onFocus);
    this.input.addEventListener('blur', this._onOutFocus);

    this._applyAttributes();
  }

  disconnectedCallback() {
    this.input.removeEventListener('input', this._onInput);
    this.input.removeEventListener('sl-clear', this._onClear);
    this.input.removeEventListener('focus', this._onFocus);
    this.input.removeEventListener('click', this._onFocus);
    this.input.removeEventListener('blur', this._onOutFocus);
    
  }

  attributeChangedCallback() {
    this._applyAttributes();
  }

  _applyAttributes() {
    if (this.hasAttribute('label')) {
      this.input.label = this.getAttribute('label');
    } else {
      this.input.removeAttribute('label');
    }

    const size = this.getAttribute('size');
    if (size) {
      this.input.setAttribute('size', size);
    }

    if (this.hasAttribute('placeholder')) {
      this.input.placeholder = this.getAttribute('placeholder');
    } else {
      this.input.removeAttribute('placeholder');
    }
  }

  _normalizeItem(item) {
    if (typeof item === 'string') {
      return { id: item, label: item };
    }
    if (item && typeof item === 'object') {
      const label = String(item.label ?? item.id ?? '');
      const id = String(item.id ?? label);
      return { id, label };
    }
    return { id: '', label: '' };
  }

  set selected(list) {
    this._selected = Array.isArray(list)
      ? list.map(i => this._normalizeItem(i)).filter(i => i.id || i.label)
      : [];
    this._renderChips();
  }

  get selected() {
    return this._selected.map(i => ({ ...i }));
  }

// In combo-input.js
  get typedValue() {
    return String(this.input?.value ?? '').trim();
  }

  clearTyped() {
    this.input.value = '';
  }

  get focusTarget() {
    return this.input;
  }

  _onInput = () => {
    this.dispatchEvent(new CustomEvent('typed-change', {
      detail: { value: this.typedValue },
      bubbles: true,
      composed: true
    }));
  };

  _onClear = () => {
    this.clearTyped();
    this.dispatchEvent(new CustomEvent('typed-change', {
      detail: { value: '' },
      bubbles: true,
      composed: true
    }));
  };

  _onFocus = () => {
    console.log(`in focus combo-input`);
    this.dispatchEvent(new CustomEvent('input-focus', {
      bubbles: true,
      composed: true
    }));
  };

  _onOutFocus = () => {
    console.log(`out focus combo-input`);
    this.dispatchEvent(new CustomEvent('input-out-focus', {
      bubbles: true,
      composed: true
    }));
  };

  _renderChips() {
    const sheet = this.shadowRoot.querySelector('style').sheet;
    const widthVal = this._selected.length > 0 ? 'auto' : '0';
    for (const rule of sheet.cssRules) {
      if (rule.selectorText === 'sl-input::part(prefix)') {
        rule.style.width = widthVal;
      }
    }

    this.chipsContainer.innerHTML = '';
    this._selected.forEach(item => {
      const chip = document.createElement('combo-chip');
      chip.value = item.id;
      chip.label = item.label;
      chip.addEventListener('chip-remove', (e) => {
        e.stopPropagation();
        this.dispatchEvent(new CustomEvent('chip-remove', {
          detail: {
            value: e.detail.value ?? item.id,
            id: e.detail.id ?? item.id,
            label: e.detail.label ?? item.label
          },
          bubbles: true,
          composed: true
        }));
      });
      this.chipsContainer.appendChild(chip);
    });

    
  }
}

customElements.define('combo-input', ComboInput);