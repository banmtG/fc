// combobox-store.js
let generatedIdCounter = 0;

export function createOptionId(seed = '') {
  generatedIdCounter += 1;
  const slug = String(seed || 'item')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'item';

  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${slug}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${slug}-${generatedIdCounter}`;
}

export class ComboboxOption {
  constructor(raw) {
    if (typeof raw === 'string') {
      const label = raw.trim();
      this.id = createOptionId(label);
      this.label = label;
      return;
    }

    const source = raw && typeof raw === 'object' ? raw : {};
    const label = String(source.label ?? source.text ?? source.value ?? '');
    const rawId = source.id !== undefined && source.id !== null && String(source.id).trim() !== ''
      ? String(source.id)
      : createOptionId(label);

    Object.assign(this, source, {
      id: rawId,
      label
    });
  }

  toJSON() {
    return { ...this };
  }
}

export class ComboboxStore {
  constructor(options = [], selected = []) {
    this._options = [];
    this._selectedIds = new Set();
    this.setOptions(options, selected);
  }

  setOptions(list = [], initialSelected = null) {
    const normalized = Array.isArray(list)
      ? list.map(item => new ComboboxOption(item)).filter(opt => opt.label)
      : [];

    this._options = normalized;
    const validIds = new Set(this._options.map(o => o.id));

    if (Array.isArray(initialSelected)) {
      this._selectedIds = new Set(this._resolveIds(initialSelected).filter(id => validIds.has(id)));
    } else {
      this._selectedIds = new Set([...this._selectedIds].filter(id => validIds.has(id)));
    }
  }

  getOptions() {
    return this._options.map(opt => opt.toJSON());
  }

  getOptionById(id) {
    return this._options.find(o => o.id === id) ?? null;
  }

  getOptionByLabel(label) {
    return this._options.find(o => o.label === label) ?? null;
  }

  resolveOption(idOrLabel) {
    return this.getOptionById(idOrLabel) ?? this.getOptionByLabel(idOrLabel) ?? null;
  }

  _resolveIds(items = []) {
    return items
      .map(item => {
        if (item && typeof item === 'object') {
          const found = item.id ? this.getOptionById(String(item.id)) : null;
          if (found) return found.id;
          if (item.label) {
            const byLabel = this.getOptionByLabel(String(item.label));
            if (byLabel) return byLabel.id;
          }
          return item.id ? String(item.id) : null;
        }
        const opt = this.resolveOption(item);
        return opt ? opt.id : null;
      })
      .filter(Boolean);
  }

  setSelected(items = []) {
    const validIds = new Set(this._options.map(o => o.id));
    const resolved = this._resolveIds(items).filter(id => validIds.has(id));
    this._selectedIds = new Set(resolved);
  }

  getSelectedIds() {
    return [...this._selectedIds];
  }

  getSelectedLabels() {
    return this.getSelectedOptions().map(o => o.label);
  }

  getSelectedOptions() {
    const byId = new Map(this._options.map(o => [o.id, o]));
    return [...this._selectedIds]
      .map(id => byId.get(id))
      .filter(Boolean)
      .map(o => o.toJSON());
  }

  isSelected(id) {
    return this._selectedIds.has(id);
  }

  toggleSelection(idOrLabel) {
    const opt = this.resolveOption(idOrLabel);
    const id = opt ? opt.id : String(idOrLabel);
    if (this._selectedIds.has(id)) {
      this._selectedIds.delete(id);
    } else {
      this._selectedIds.add(id);
    }
    return opt ? opt.toJSON() : { id, label: String(idOrLabel) };
  }

  setSelectionState(idOrLabel, selected) {
    const opt = this.resolveOption(idOrLabel);
    const id = opt ? opt.id : String(idOrLabel);
    if (selected) {
      this._selectedIds.add(id);
    } else {
      this._selectedIds.delete(id);
    }
    return opt ? opt.toJSON() : { id, label: String(idOrLabel) };
  }

  addOption(rawOrLabel, selectByDefault = true) {
    const opt = rawOrLabel instanceof ComboboxOption
      ? rawOrLabel
      : new ComboboxOption(rawOrLabel);

    if (!opt.label) return null;

    const existing = this.getOptionByLabel(opt.label);
    if (existing) {
      if (selectByDefault) this._selectedIds.add(existing.id);
      return existing.toJSON();
    }

    this._options.push(opt);
    this._options.sort((a, b) => a.label.localeCompare(b.label));
    if (selectByDefault) {
      this._selectedIds.add(opt.id);
    }
    return opt.toJSON();
  }

  removeOption(idOrLabel) {
    const target = this.resolveOption(idOrLabel);
    const targetId = target ? target.id : String(idOrLabel);
    const removed = target ? target.toJSON() : { id: targetId, label: String(idOrLabel) };

    this._options = this._options.filter(o => o.id !== targetId);
    this._selectedIds.delete(targetId);
    return removed;
  }

  markAtLeastOneHandled(idOrLabel) {
    const opt = this.resolveOption(idOrLabel);
    if (opt && 'atLeastOneSelect' in opt) {
      opt.atLeastOneSelect = false;
    }
    return opt ? opt.toJSON() : null;
  }

  filterOptions(query = '') {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return this.getOptions();
    return this._options
      .filter(opt => opt.label.toLowerCase().includes(q))
      .map(opt => opt.toJSON());
  }

  buildSelectionPayload() {
    const selectedIds = this.getSelectedIds();
    const selectedLabels = this.getSelectedLabels();
    const selectedOptions = this.getSelectedOptions();
    return {
      value: selectedIds,
      selectedIds,
      selectedLabels,
      selectedOptions
    };
  }

  buildItemPayload(opt, extra = {}) {
    const item = opt ? { ...opt } : { id: '', label: '' };
    return {
      value: item.id,
      id: item.id,
      label: item.label,
      option: item,
      options: this.getOptions(),
      ...extra
    };
  }
}