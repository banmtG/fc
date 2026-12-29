// combo-chip.js
const chipTemplate = document.createElement('template');
chipTemplate.innerHTML = `
  <style>
    .chip {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      flex-direction: row;
      gap: 2px;
      padding: 2px 4px;
      border-radius: 999px;
      background: var(--sl-color-neutral-200);
      color: var(--sl-color-neutral-700);
      font-size: 16px;
      line-height: 18px;
      overflow-y: hidden;
    }

    #label {
      flex-shrink: 0;
      white-space: nowrap;
    }

    .chip-remove {
      flex-shrink: 0;
      cursor: pointer;
      font-size: 1.2rem;
      user-select: none;
    }
  </style>
  <div class="chip">
    <div id="label"></div>
    <div class="chip-remove">⦸</div>
  </div>
`;

class ComboChip extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(
      chipTemplate.content.cloneNode(true)
    );
    this._value = '';
    this._label = '';
    this.labelEl = this.shadowRoot.querySelector('#label');
    this.removeEl = this.shadowRoot.querySelector('.chip-remove');
  }

  connectedCallback() {
    this.removeEl.addEventListener('click', this._onRemove);
  }

  disconnectedCallback() {
    this.removeEl.removeEventListener('click', this._onRemove);
  }

  set value(id) {
    this._value = id !== undefined && id !== null ? String(id) : '';
  }

  get value() {
    return this._value || this._label;
  }

  set label(text) {
    this._label = text !== undefined && text !== null ? String(text) : '';
    this.labelEl.textContent = this._label;
    if (!this._value) this._value = this._label;
  }

  get label() {
    return this._label;
  }

  _onRemove = (e) => {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent('chip-remove', {
      detail: {
        value: this.value,
        id: this.value,
        label: this.label
      },
      bubbles: true,
      composed: true
    }));
  };
}

customElements.define('combo-chip', ComboChip);