const template = document.createElement("template");
template.innerHTML = `
  <style>
    :host {
      display: block;
      width: 100%;
    }

    sl-dropdown,
    sl-input {
      width: 100%;
    }

    /* Flush panel, themed look, full width */
    sl-dropdown::part(panel) {
      min-width: 100%;
      box-sizing: border-box;
      border: 1px solid var(--sl-color-neutral-200);
      border-radius: var(--sl-border-radius-medium);
      background: var(--sl-color-neutral-0);
      box-shadow: var(--sl-shadow-medium);
      max-height: 240px;
      overflow: auto;
      padding: 0;
    }

    .item {
      padding: var(--sl-spacing-small) var(--sl-spacing-medium);
      cursor: pointer;
      font-size: var(--sl-font-size-medium);
      color: var(--sl-color-neutral-800);
    }

    .item:hover,
    .item[aria-selected="true"] {
      background: var(--sl-color-primary-200);
      color: var(--sl-color-primary-700);
    }

    .empty {
      color: var(--sl-color-neutral-500);
      padding: var(--sl-spacing-small);
      font-style: italic;
    }

    /* Default (e.g. large or unset) */
    .item {
      padding: var(--sl-spacing-small) var(--sl-spacing-medium);
      cursor: pointer;
      font-size: var(--sl-font-size-medium);
      color: var(--sl-color-neutral-800);
    }

    /* Smaller padding for medium */
    :host([size="medium"]) .item {
      padding: 8px 12px;  
      font-size: var(--sl-font-size-medium);
    }

    /* Even more compact padding for small */
    :host([size="small"]) .item {
      padding: 6px 12px;
      font-size: var(--sl-font-size-medium);
    }

    sl-input::part(base) {
      font-size:16px;
    }
  </style>

  <sl-dropdown id="dropdown" placement="bottom-start" distance="0" hoist>
    <sl-input id="input" autocapitalize="off" clearable slot="trigger"></sl-input>
    <div id="listbox" role="listbox"></div>
  </sl-dropdown>
`;

class TypeaheadInput extends HTMLElement {
  static get observedAttributes() {
    return ["placeholder", "size", "value", "min-chars"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));

    // State
    this._query = "";
    this._suggestions = [];
    this._localData = [];
    this._fetcher = null;
    this._highlightIndex = -1;
    this._minChars = 1;

    // Async control to prevent races/leaks
    this._abortController = null;

    // Elements
    this.$input = this.shadowRoot.querySelector("#input");
    this.$dropdown = this.shadowRoot.querySelector("#dropdown");
    this.$list = this.shadowRoot.querySelector("#listbox");

    // Bindings
    this._onInput = this._onInput.bind(this);
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onListClick = this._onListClick.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onDropdownShow  = this._onDropdownShow.bind(this);
    
    this._onResize = this._onResize.bind(this);
    // Resize observer to sync panel width robustly
    this._resizeObserver = new ResizeObserver(this._onResize);
  }

// --- Value loaded ---
connectedCallback() {
  this.$input.addEventListener("sl-input", this._onInput);
  this.$input.addEventListener("keydown", this._onKeyDown);
  this.$list.addEventListener("click", this._onListClick);

  this.$input.addEventListener("blur", this._onBlur);
 
  this.$dropdown.addEventListener("sl-show", this._onDropdownShow);

  this._resizeObserver.observe(this.$input);

  // If a value attribute was set before connect, emit value-loaded
  if (this.hasAttribute("value")) {
    this._emit("value-loaded", { value: this.getAttribute("value") , method: 'attribute' });
  }
}

  disconnectedCallback() {
    this.$input.removeEventListener("sl-input", this._onInput);
    this.$input.removeEventListener("keydown", this._onKeyDown);
    this.$list.removeEventListener("click", this._onListClick);

    this.$input.removeEventListener("blur", this._onBlur);

    this.$dropdown.removeEventListener("sl-show", this._onDropdownShow);


    this._resizeObserver.disconnect();
    this._cancelPending();
  }

  _onDropdownShow(e) {
    // console.log(e);
    if (this._query.trim().length < this._minChars) {
      this._resetSuggestions();
      e.preventDefault();
    }
  }

  _resetSuggestions() {
    this._cancelPending();
    this._suggestions = [];
    this._highlightIndex = -1;
    this.$list.innerHTML = "";
    this._closePanel();
  }

  _onBlur(e) {  
    // Emit a clean custom event indicating the input lost focus
    this._emit("input-blur", { 
      value: this._query, 
      method: "blur" 
    });    

  }

  attributeChangedCallback(name, _old, value) {
    if (name === "placeholder") this.$input.placeholder = value ?? "";
    if (name === "size") this.$input.size = value; // small | medium | large
    if (name === "value") this.setValue(value);
    if (name === "min-chars") this._minChars = Number(value) || 1;
  }

  // Public API
// 1. Update setData to accept strings or rich objects with indices
  setData(data = []) {
    this._localData = Array.isArray(data) 
      ? data.map((item, index) => {
          if (typeof item === "string") {
            return { label: item, value: item, index };
          }
          // If it's already an object, ensure it has an index preserved/assigned
          return { label: item.label ?? item.value, value: item.value ?? item.label, index: item.index ?? index, ...item };
        })
      : [];
    this._emit("options-loaded", { value: this._localData, method: `setData` });
  }

  setFetcher(asyncFn) {
    this._fetcher = typeof asyncFn === "function" ? asyncFn : null;
  }

  get value() {
    return this._query;
  }

  // Cancel any in-flight fetcher calls
  _cancelPending() {
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
  }

  // 2. Update _runQuery to normalize local & remote items consistently
  async _runQuery(query,  openList = true) {

    const trimmedQuery = query.toLowerCase().trim();

    // Local filtering mapping with index preservation

    let suggestions = this._localData
      .filter(s => s.label.toLowerCase().includes(trimmedQuery));

    if (this._fetcher) {
      this._cancelPending();
      this._abortController = new AbortController();
      try {
        const res = await this._fetcher(query, { signal: this._abortController.signal });
        suggestions = Array.isArray(res)
          ? res.map((it, idx) => {
              if (typeof it === "string") {
                return { label: it, value: it, index: idx };
              }
              // Preserve or fallback index if provided by fetcher
              return { label: it.label ?? it.value, value: it.value ?? it.label, index: it.index ?? idx, ...it };
            })
          : [];
      } catch (err) {
        if (err && err.name !== "AbortError") suggestions = [];
      } finally {
        this._abortController = null;
      }
    }

    this._suggestions = suggestions;
    if (suggestions.length) {
      this._renderList(suggestions);
      if (openList) this._openPanel();
    } else {
      this._renderEmpty();
       if (openList) this._openPanel();
    }
    this._highlight(-1);
  }

  // Rendering
  _renderList(items) {
    // Single listener via delegation; no per-item listeners
    this.$list.innerHTML = items
      .map(
        (item, idx) =>
          `<div class="item" role="option" data-idx="${idx}">${item.label}</div>`
      )
      .join("");
  }

  _renderEmpty() {
    this.$list.innerHTML = `<div class="empty">No suggestion</div>`;
  }

  // Dropdown control
  _openPanel() {
    console.log(`vaof open Panel`);
    this.$dropdown.show();
    // Panel sizing handled by ResizeObserver
  }

  _closePanel() {
    this.$dropdown.hide();
  }

  // Resize -> sync panel width precisely to input
  _onResize() {
    const panel = this.$dropdown.shadowRoot?.querySelector('[part="panel"]');
    if (!panel) return;
    const rect = this.$input.getBoundingClientRect();
    panel.style.width = rect.width + "px";
  }

  // Keyboard navigation
  _highlight(index) {
    const items = Array.from(this.$list.querySelectorAll(".item"));
    items.forEach(el => el.setAttribute("aria-selected", "false"));
    this._highlightIndex = index;
    if (index >= 0 && items[index]) {
      items[index].setAttribute("aria-selected", "true");
      items[index].scrollIntoView({ block: "nearest" });
    }
  }

 _onKeyDown(e) {
  const items = Array.from(this.$list.querySelectorAll(".item"));

  if (e.key === " ") {
    const inputEl = this.$input.input; // native <input> inside <sl-input>
    if (inputEl) {
      const start = inputEl.selectionStart;
      const end = inputEl.selectionEnd;
      const value = inputEl.value;

      // Insert a space at the cursor
      inputEl.value = value.slice(0, start) + " " + value.slice(end);

      // Move cursor forward by one
      inputEl.selectionStart = inputEl.selectionEnd = start + 1;

      // Sync your internal query
      this._query = inputEl.value;
      this._emit("query-changed", { query: this._query, method: "input" });
    }

    e.preventDefault();
    return;
  }

  if (e.key === "ArrowDown" && items.length) {

    e.preventDefault();
    this._highlight(Math.min(this._highlightIndex + 1, items.length - 1));
  } else if (e.key === "ArrowUp" && items.length) {
    e.preventDefault();
    this._highlight(Math.max(this._highlightIndex - 1, 0));
  } else if (e.key === "Enter" && items.length && this._highlightIndex >= 0) {
 
    e.preventDefault();
    e.stopPropagation(); // <-- Add this to stop the dropdown from intercepting Enter
    
    const item = this._suggestions[this._highlightIndex];
    if (item) this._select(item);
  
  } else if (e.key === "Escape") {
    e.preventDefault();
    this._closePanel();
  }
}


  // Click selection via delegation
  _onListClick(e) {
    console.log(e.target);
    const target = e.target.closest(".item");
    if (!target) return;
    const idx = Number(target.dataset.idx);
    console.log(idx);
    const item = this._suggestions[idx];
    if (item) this._select(item);
  }

// 3. Ensure _select dispatches the full item object (containing label, value, and index)
  _select(item) {
    this.setValue(item.label);
    this._closePanel();
    
    setTimeout(() => {
      this.$input.focus();
    }, 0);

    // item now contains { label, value, index, ...extraFields }
    this.dispatchEvent(new CustomEvent("suggestion-selected", { detail: item }));
  }

  // Inside your class

// Utility to emit events
_emit(type, detail) {
  this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
}

// --- Query changed ---
_onInput(e) {
  console.log(`vao input`);
  this._query = e.target.value;
  this._emit("query-changed", { query: this._query,  method: "input" });
  console.log(this._query);
  if (this._query.length < this._minChars) {    
    this._closePanel();
    return;
  }
  this._runQuery(this._query);
}

// Also emit when setValue is called programmatically
setValue(value) {
  this._query = value ?? "";
  this.$input.value = this._query;
  this._emit("query-changed", { query: this._query , method: 'setValue' });
}

}

customElements.define("typeahead-input", TypeaheadInput);


// The typeahead-input custom element is a feature-rich, accessible search/autocomplete input built on top of Shoelace components (sl-dropdown and sl-input) and standard web components.
// Here is a guide on its key features and how to use it from outside.
// Key Features
// Local & Remote Data Support: Easily load static local arrays or hook up asynchronous remote fetchers (with built-in AbortController to prevent race conditions).
// Keyboard Navigation: Fully navigable using ArrowDown, ArrowUp, Enter (to select), and Escape (to close).
// Responsive Layout: Automatically keeps the dropdown panel width perfectly synced with the input field using a ResizeObserver.
// Event-Driven Architecture: Emits clean custom events for value changes, options loading, and suggestion selection.
// 1. HTML Integration
// You can place the component directly in your HTML and configure it using attributes:

// HTML
// <typeahead-input 
//   id="my-typeahead"
//   placeholder="Type to search..." 
//   size="medium" 
//   min-chars="2"
//   value="">
// </typeahead-input>
// Supported Attributes:
// placeholder: Sets the input placeholder text.

// size: Controls the input size (small, medium, or large).

// min-chars: The minimum number of characters required before suggestions are queried and displayed (defaults to 1).

// value: Sets the initial value of the input.

// 2. JavaScript Integration
// To interact with the component programmatically, query it via JavaScript and use its public API methods and event listeners.

// Providing Data (Local or Remote)
// Option A: Local Data
// Pass an array of strings using setData():

// JavaScript
// const typeahead = document.querySelector('#my-typeahead');

// typeahead.setData([
//   'Apple',
//   'Banana',
//   'Cherry',
//   'Date',
//   'Elderberry'
// ]);
// Option B: Remote Fetcher
// Pass an asynchronous function to setFetcher(). The component will pass the current query string and an AbortSignal for request cancellation:

// JavaScript
// typeahead.setFetcher(async (query, { signal }) => {
//   try {
//     const response = await fetch(`https://api.example.com/search?q=${encodeURIComponent(query)}`, { signal });
//     const results = await response.json();
    
//     // Returns either an array of strings or objects: [{ label: 'Name', value: 'ID' }]
//     return results; 
//   } catch (error) {
//     if (error.name !== 'AbortError') {
//       console.error('Fetch failed', error);
//     }
//     return [];
//   }
// });
// Methods & Getters
// setValue(value): Programmatically updates the input value and triggers query tracking.

// get value(): Returns the current text string inside the input field.

// JavaScript
// // Set value programmatically
// typeahead.setValue('Banana');

// // Read current value
// console.log(typeahead.value);
// 3. Listening to Custom Events
// The component bubbles up several custom events that you can listen to from the outside:

// JavaScript
// // 1. Triggered when a user clicks or presses Enter on a suggestion
// typeahead.addEventListener('suggestion-selected', (event) => {
//   console.log('Selected item object:', event.detail); 
//   // Output example: { label: 'Apple', value: 'Apple' }
// });

// // 2. Triggered whenever the text input value changes (typing, clearing, or setValue)
// typeahead.addEventListener('query-changed', (event) => {
//   console.log('Current query:', event.detail.query);
//   console.log('Trigger method:', event.detail.method); // 'input' or 'setValue'
// });

// // 3. Triggered when local options are loaded via setData()
// typeahead.addEventListener('options-loaded', (event) => {
//   console.log('Options loaded:', event.detail.value);
// });

// // 4. Triggered on connection if an initial value attribute was set
// typeahead.addEventListener('value-loaded', (event) => {
//   console.log('Initial value loaded:', event.detail.value);
// });