import "./../smart-table/smart-table.js";

import { debounce } from "./../smart-table/utils/debounce.js";
import { sortRowsFullObject } from "./../smart-table/utils/sortUtils.js";
import { getDeviceType_Robust } from "./../../../js/utils/deviceUtils_ex.js";

const cssUrl = new URL("./extended-smart-table.css", import.meta.url);

const tpl = document.createElement("template");
tpl.innerHTML = `
  <link rel="stylesheet" href="${cssUrl}">
  <div class="toolbar">
    <sl-input class="search-input" size="small" clearable type="search" placeholder="Search..."></sl-input>
    <div class="pager">
      <button class="prev">❮</button>
      <button class="next">❯</button>
    </div>
    <select class="page-size"></select>
  </div>
  <smart-table id="tbl"></smart-table>
  <div class="est_footer">
    <div class="status"></div>
    <sl-tooltip content="Multi-selection mode">
      <div id="selectionMode" class="mode-toggle" data-mode="0">
        <sl-icon></sl-icon>
      </div>
    </sl-tooltip>
  </div>
`;

export class ExtendedSmartTable extends HTMLElement {
  static get observedAttributes() {
    return ["search", "pagination"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(tpl.content.cloneNode(true));

    // State
    this._raw = [];
    this._search = "";
    this._sortState = null;
    this._page = 1;
    this._pageSize = 45;
    this._isAllPageSize = false;
    this._idKey = "id";
    this._columnsToSearch = "all";
    this._config = null;
    this._abort = new AbortController();

    // Cached pipeline outputs
    this._view = [];
    this._pageSlice = [];
    this._totalPages = 1;
    this._pendingHighlightId = null;

    // Bound handlers
    this._onSearch = debounce(this._onSearch.bind(this), 200);
    this._onPrev = this._onPrev.bind(this);
    this._onNext = this._onNext.bind(this);
    this._onPageSize = this._onPageSize.bind(this);

    // Refs
    this.$tbl = this.shadowRoot.getElementById("tbl");
    this.$search = this.shadowRoot.querySelector(".search-input");
    this.$prev = this.shadowRoot.querySelector(".prev");
    this.$next = this.shadowRoot.querySelector(".next");
    this.$pageSize = this.shadowRoot.querySelector(".page-size");
    this.$status = this.shadowRoot.querySelector(".status");
    this.$modeToggle = this.shadowRoot.querySelector(".mode-toggle");

    // Defaults
    this._enableSearch = false;
    this._pageSizes = null;
    this._selectionMode = 0;
  }

  connectedCallback() {
    const { signal } = this._abort;

    this.$search?.addEventListener("input", e => this._onSearch(e.target.value), { signal });
    this.$prev?.addEventListener("click", this._onPrev, { signal });
    this.$next?.addEventListener("click", this._onNext, { signal });
    this.$pageSize?.addEventListener("change", this._onPageSize, { signal });

    this.$tbl?.addEventListener("sort-requested", e => {
      const { key, dir } = e.detail;
      this._sortState = { key, dir };
      this.$tbl.setSortState(this._sortState);
      this._runPipeline();

      this.dispatchEvent(new CustomEvent("rows-sorted", {
        detail: this._sortState,
        bubbles: true,
        composed: true
      }));
    }, { signal });

    this.$tbl?.addEventListener("interactive-component-changed", e => {
      const { id, field, value } = e.detail;
      this._updateRowData(id, { [field]: value });
    }, { signal });

    this.$tbl?.addEventListener("navigate-boundary", e => {
      this._handleNavigateBoundary(e.detail);
    }, { signal });

    this.$tbl?.addEventListener("delete-requested", e => {
      this._handleRowDelete(e.detail.ids);
    }, { signal });

    if (this._raw.length > 0) {
      this._runPipeline();
    }

    this._initSelectionModeOnTouch();
    this.setAttribute("tabindex", "-1");
  }

  disconnectedCallback() {
    this._abort.abort();
    this.$tbl = null;
    this.$search = null;
    this.$prev = null;
    this.$next = null;
    this.$pageSize = null;
    this.$status = null;
    this.$modeToggle = null;
  }

  attributeChangedCallback(name, _oldVal, newVal) {
    if (name === "search") {
      this._enableSearch = newVal !== "false";
      if (this.$search) this.$search.style.display = this._enableSearch ? "" : "none";
    }
    if (name === "pagination") {
      const pager = this.shadowRoot.querySelector(".pager");
      if (newVal === "false") {
        this._pageSizes = null;
        if (pager) pager.style.display = "none";
        if (this.$pageSize) this.$pageSize.style.display = "none";
      } else {
        this._pageSizes = newVal.split(",").map(v => v.trim());
        this._renderPageSizeOptions();
      }
    }
  }

  // --- Public API ---

  set data(value) {
    this._raw = Array.isArray(value) ? value : [];
    this._page = 1;
  }

  get data() {
    return this._raw;
  }

  setConfig(configs = {}) {
    this._config = configs;
    this._idKey = configs.idKey || "id";
    if (this.$tbl) this.$tbl._idKey = this._idKey;

    this._sortState = { key: configs.sortKey ?? null, dir: configs.sortDir ?? null };
    this.$tbl?.setSortState?.(this._sortState);

    const showTouchToggle = configs.selectionModeOnTouch !== undefined
      ? Boolean(configs.selectionModeOnTouch)
      : true;
    const isTouchDevice = ["mobile", "tablet"].includes(getDeviceType_Robust());
    if (this.$modeToggle) {
      this.$modeToggle.style.display = showTouchToggle && isTouchDevice ? "flex" : "none";
    }

    if (configs.pageSize === "all") {
      this._isAllPageSize = true;
      this._pageSize = Math.max(1, this._raw.length);
      if (this.$pageSize) this.$pageSize.value = "all";
    } else {
      this._isAllPageSize = false;
      const parsed = Number(configs.pageSize);
      if (!Number.isNaN(parsed) && parsed > 0) {
        this._pageSize = parsed;
        if (this.$pageSize) this.$pageSize.value = String(parsed);
      }
    }

    if (this.$tbl) {
      if (configs.tableMaxHeight) {
        this.$tbl.style.setProperty("--tableMaxHeight", configs.tableMaxHeight);
      }
      this.$tbl._allowDeleteKey = Boolean(configs.allowDeleteKey);
      this.$tbl.style.setProperty("--cellPadding", configs.cellPading || "6px 8px");
    }

    this._columnsToSearch = configs.columnToSearch || "all";
    this._applyPageSizeValue(configs.pageSize ?? this._pageSize);
  }

  setColumns(columns) {
    if (!this.$tbl) return;
    this.$tbl.columns = columns;
    this.$tbl.setColumns(columns);
  }

  getSelected() {
    return this.$tbl?.getSelected?.() ?? [];
  }

  setHighlight(id) {
    this.$tbl?.setHighlight?.(id);
  }

  focus() {
    this.$search?.focus();
  }

  getPageData() {
    return [...this._pageSlice];
  }

  getFilteredData() {
    return [...this._view];
  }

  getPaginationInfo() {
    const pageSize = this._getEffectivePageSize();
    const totalItems = this._view.length;
    const startIndex = totalItems === 0 ? 0 : (this._page - 1) * pageSize;
    const endIndex = Math.min(startIndex + pageSize, totalItems);
    return {
      page: this._page,
      pageSize,
      totalPages: this._totalPages,
      totalItems,
      startIndex,
      endIndex
    };
  }

  selectAndHighlightInPlace(id, options = {}) {
    return this._selectAndHighlightInternal(id, {
      select: true,
      multi: false,
      highlight: true,
      scrollIntoView: true,
      scrollBehavior: "auto",
      clearSearchIfNotFound: false,
      reuseCachedView: true,
      ...options
    });
  }

  selectAndHighlight(id, options = {}) {
    return this._selectAndHighlightInternal(id, {
      select: true,
      multi: false,
      highlight: true,
      scrollIntoView: true,
      scrollBehavior: "smooth",
      clearSearchIfNotFound: false,
      reuseCachedView: false,
      ...options
    });
  }

  updateRowUI(id) {
    const sid = String(id);
    const inCurrentPage = this.$tbl?.data?.some(item => String(item[this._idKey]) === sid);
    if (!inCurrentPage) return;

    const row = this._raw.find(o => String(o[this._idKey]) === sid);
    if (row) this.$tbl.updateRowUI(id, row);
  }

  addRow(newRow) {
    this._raw.push(newRow);
    if (this._config) {
      this.setConfig(this._config);
    } else {
      this._runPipeline();
    }
  }

  // --- Selection, Highlight & Navigation ---

  _selectAndHighlightInternal(id, options) {
    const tbl = this.$tbl;
    if (id === undefined || id === null || !tbl) {
      return { found: false, page: this._page, index: -1, row: null };
    }

    const {
      select,
      multi,
      highlight,
      scrollIntoView,
      scrollBehavior,
      clearSearchIfNotFound,
      reuseCachedView
    } = options;

    const targetId = String(id);

    // Fast path: already on the current rendered page
    if (tbl._rowMap?.has(targetId)) {
      this._applySelectionAndHighlightInPlace(targetId, {
        select,
        multi,
        highlight,
        scrollIntoView,
        scrollBehavior
      });
      const localIdx = this._pageSlice.findIndex(r => String(r?.[this._idKey]) === targetId);
      const pageSize = this._getEffectivePageSize();
      const globalIdx = localIdx === -1 ? -1 : (this._page - 1) * pageSize + localIdx;
      return {
        found: true,
        page: this._page,
        index: globalIdx,
        row: localIdx === -1 ? null : this._pageSlice[localIdx]
      };
    }

    const match = this._findRowMatch(targetId, {
      clearSearchIfNotFound,
      preferCachedView: reuseCachedView
    });
    if (!match) {
      return { found: false, page: this._page, index: -1, row: null };
    }

    const { view, index: matchIndex, row } = match;
    const pageSize = this._getEffectivePageSize();
    const targetPage = Math.floor(matchIndex / pageSize) + 1;

    this._page = targetPage;
    this._view = view;
    this._pendingHighlightId = highlight ? targetId : null;

    if (select && !multi) {
      tbl._selected.clear();
    }
    if (select) {
      tbl._selected.add(targetId);
    }

    if (reuseCachedView) {
      this._renderPaginatedView(view);
    } else {
      this._runPipeline();
    }

    this._applySelectionAndHighlightInPlace(targetId, {
      select,
      multi: true, // already cleared above when !multi
      highlight,
      scrollIntoView,
      scrollBehavior
    });

    return { found: true, page: targetPage, index: matchIndex, row };
  }

  _findRowMatch(targetId, { clearSearchIfNotFound = false, preferCachedView = false } = {}) {
    let view = preferCachedView && this._view.length ? this._view : this._buildView();
    let index = view.findIndex(row => String(row?.[this._idKey]) === targetId);

    if (index === -1 && clearSearchIfNotFound && this._search) {
      this._search = "";
      if (this.$search) this.$search.value = "";
      view = this._buildView();
      index = view.findIndex(row => String(row?.[this._idKey]) === targetId);
    }

    return index === -1 ? null : { view, index, row: view[index] };
  }

  _applySelectionAndHighlightInPlace(targetId, { select, multi, highlight, scrollIntoView, scrollBehavior }) {
    const tbl = this.$tbl;
    if (!tbl) return;

    if (select) {
      if (!multi) {
        tbl._selected.clear();
        tbl.shadowRoot
          ?.querySelectorAll(".row.selected")
          .forEach(row => row.classList.remove("selected"));
      }
      tbl._selected.add(targetId);
      tbl.selectRows(Array.from(tbl._selected), multi);
      tbl._emitSelectionChanged?.();
    }

    if (highlight) {
      tbl.setHighlight(targetId);
    }

    if (scrollIntoView) {
      requestAnimationFrame(() => {
        tbl.scrollToRow?.(targetId, { block: "nearest", behavior: scrollBehavior || "auto" });
      });
    }
  }

  _handleNavigateBoundary({ direction, shiftKey = false }) {
    const view = this._view.length ? this._view : this._buildView();
    if (!view.length) return;

    const currentId = this.$tbl?._highlightId != null ? String(this.$tbl._highlightId) : null;
    const currentIdx = currentId
      ? view.findIndex(row => String(row?.[this._idKey]) === currentId)
      : -1;

    let targetIdx;
    if (direction === "prev") {
      if (currentIdx <= 0) return;
      targetIdx = currentIdx - 1;
    } else {
      if (currentIdx === -1) {
        targetIdx = 0;
      } else if (currentIdx >= view.length - 1) {
        return;
      } else {
        targetIdx = currentIdx + 1;
      }
    }

    const targetId = view[targetIdx]?.[this._idKey];
    if (targetId === undefined || targetId === null) return;

    this.selectAndHighlightInPlace(targetId, {
      select: false,
      multi: shiftKey,
      highlight: true,
      scrollIntoView: true,
      scrollBehavior: "auto"
    });
  }

  _initSelectionModeOnTouch() {
    if (!this.$modeToggle) return;
    this._selectionMode = 0;

    this.$modeToggle.addEventListener("click", () => {
      this._selectionMode = (this._selectionMode + 1) % 3;
      if (this.$tbl) this.$tbl._touchScreen = this._selectionMode;
      this.$modeToggle.setAttribute("data-mode", String(this._selectionMode));

      const icon = this.$modeToggle.querySelector("sl-icon");
      if (icon) {
        icon.name = this._selectionMode === 1 ? "check2"
          : this._selectionMode === 2 ? "arrows"
          : "";
      }
    }, { signal: this._abort.signal });
  }

  // --- Data & Pipeline ---

  _handleRowDelete(ids) {
    const sids = Array.isArray(ids) ? ids.map(String) : [String(ids)];
    const selectedSet = new Set(Array.from(this.$tbl?._selected ?? []).map(String));
    const currentHighlight = this.$tbl?._highlightId != null ? String(this.$tbl._highlightId) : null;

    const nextHighlight = this._raw.find(item => {
      const id = String(item[this._idKey]);
      return id !== currentHighlight && !selectedSet.has(id);
    });
    if (this.$tbl) {
      this.$tbl._highlightId = nextHighlight?.[this._idKey] ?? null;
      this.$tbl._selected.clear();
    }

    this._raw = this._raw.filter(o => !sids.includes(String(o[this._idKey])));
    this._runPipeline();

    this.dispatchEvent(new CustomEvent("rows-deleted", {
      detail: { ids: sids },
      bubbles: false,
      composed: true
    }));
  }

  _updateRowData(id, patch) {
    const sid = String(id);
    const patchList = list => {
      const idx = list.findIndex(o => String(o[this._idKey]) === sid);
      if (idx !== -1) list[idx] = { ...list[idx], ...patch };
    };
    patchList(this._raw);
    patchList(this._view);
    patchList(this._pageSlice);
  }

  _flattenValues(obj) {
    if (Array.isArray(obj)) {
      return obj.flatMap(v => this._flattenValues(v));
    }
    if (obj && typeof obj === "object") {
      return Object.values(obj).flatMap(v => this._flattenValues(v));
    }
    return [String(obj ?? "")];
  }

  _buildHaystack(row, columns) {
    const values = columns === "all"
      ? this._flattenValues(row)
      : columns.flatMap(col => this._flattenValues(row[col]));
    return values.join(" ").toLowerCase();
  }

  _buildView() {
    let view = [...this._raw];

    const q = this._search.trim().toLowerCase();
    if (q) {
      view = view.filter(row => this._buildHaystack(row, this._columnsToSearch).includes(q));
    }

    if (this._sortState?.key) {
      const { key, dir } = this._sortState;
      view = sortRowsFullObject(view, key, dir);
    }

    return view;
  }

  _getEffectivePageSize() {
    if (this._isAllPageSize) return Math.max(1, this._raw.length);
    const parsed = Number(this._pageSize);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    return Math.max(1, this._raw.length || 1);
  }

  _runPipeline() {
    const view = this._buildView();
    this._renderPaginatedView(view);
  }

  _renderPaginatedView(view) {
    const pageSize = this._getEffectivePageSize();
    const totalPages = Math.max(1, Math.ceil(view.length / pageSize));

    this._page = Math.min(Math.max(1, this._page), totalPages);
    const start = (this._page - 1) * pageSize;
    const end = start + pageSize;
    const pageSlice = view.slice(start, end);

    this._view = view;
    this._pageSlice = pageSlice;
    this._totalPages = totalPages;

    if (this.$tbl) {
      this.$tbl.data = pageSlice;
      this.$tbl._renderInitial?.();
      if (this._pendingHighlightId) {
        this.$tbl.setHighlight(this._pendingHighlightId);
        this._pendingHighlightId = null;
      }
    }

    this._syncPagerUI(start, end, view.length, totalPages);
  }

  _syncPagerUI(start, end, totalItems, totalPages) {
    if (this.$status) {
      const shownStart = totalItems === 0 ? 0 : start + 1;
      this.$status.textContent = `Showing ${shownStart}-${Math.min(end, totalItems)} of ${totalItems} • Page ${this._page}/${totalPages}`;
    }
    if (this.$prev) this.$prev.disabled = this._page <= 1;
    if (this.$next) this.$next.disabled = this._page >= totalPages;
  }

  _onSearch(value) {
    this._search = value || "";
    this._page = 1;
    this._runPipeline();
  }

  _onPrev() {
    if (this._page > 1) {
      this._page -= 1;
      this._runPipeline();
    }
  }

  _onNext() {
    if (this._page < this._totalPages) {
      this._page += 1;
      this._runPipeline();
    }
  }

  _applyPageSizeValue(val) {
    const strVal = String(val);
    if (strVal === "all") {
      this._isAllPageSize = true;
      this._pageSize = Math.max(1, this._raw.length);
      this.$prev?.classList.add("hidden");
      this.$next?.classList.add("hidden");
    } else {
      const n = parseInt(strVal, 10);
      this._isAllPageSize = false;
      this.$prev?.classList.remove("hidden");
      this.$next?.classList.remove("hidden");
      if (!Number.isNaN(n) && n > 0) {
        this._pageSize = n;
      }
    }
    this._page = 1;
    this._runPipeline();
  }

  _onPageSize(e) {
    this._applyPageSizeValue(e.target.value);
  }

  _renderPageSizeOptions() {
    if (!this.$pageSize || !this._pageSizes) return;
    this.$pageSize.innerHTML = "";
    this._pageSizes.forEach(size => {
      const opt = document.createElement("option");
      opt.value = size;
      opt.textContent = size === "all" ? "All items" : `${size} items`;

      if (size === "all" && this._isAllPageSize) {
        opt.selected = true;
      } else if (size !== "all" && parseInt(size, 10) === this._pageSize) {
        opt.selected = true;
      }

      this.$pageSize.appendChild(opt);
    });
  }
}

customElements.define("extended-smart-table", ExtendedSmartTable);