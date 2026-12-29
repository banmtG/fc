import '../smart/smart-dialog.js';
import './../smart/smart-dragdrop/smart-dragdrop.js';
import { 
  downloadAndSaveImages, 
  normalizeBlobItems, 
  getBlobImageUrl, 
  normalizeUrlsDataFromServer, 
  reverseTransform,
  hasImageBlobChanges,
  commitStagedImageBlobs
} from './../../js/data_services/imgUrls.js';
import { NotificationManagerInstance } from './../../core/notification-manager.js';
import { confirmDialog } from './../../core/confirmDialog.js';
import { copyTextToClipboard } from './../../js/utils/clipboard.js';
import { verifyUrl, normalizeUrl } from './../../js/utils/urls.js';
import { processImage } from './../../js/imageProcessor/imageProcessor.js';
import Database from './../../core/database.js';

const cssUrl = new URL("./fc-image-picker.css", import.meta.url);

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="${cssUrl}">
  <smart-dialog id="mainDialog" esc-close draggable resizable>
    <div slot="header">
        <div class="title">
          <span style="font-size: 1.2rem"><b>Image picker</b></span>
        </div>
      </div>        
      <div slot="body" class="body">
          <div class="container">
              <div class="container_row icon_button">
                <sl-input id="urlTextInput" class="focusable"  size="medium" placeholder="Enter urls (,) or paste image from clipboard"></sl-input>
                <sl-button-group>
                  <sl-tooltip content="Add image urls"><sl-button id="addBtn" class="focusable" size="medium">➕</sl-button></sl-tooltip>
                  <sl-tooltip content="Bing Image"><sl-button class="focusable" size="medium" id="bingOpenBtn"><sl-icon style="color: var(--sl-color-primary-500)" name="bing"></sl-icon></sl-button></sl-tooltip>
                  <sl-tooltip content="Bing Image"><sl-button class="focusable" size="medium" id="giphyOpenBtn"><sl-icon style="color: var(--sl-color-primary-500)" name="film"></sl-icon></sl-button></sl-tooltip>
                  <sl-button id="fetchBtn" style="display: none" class="focusable" size="medium">🚀</sl-button>
                </sl-button-group>
              </div>
              <smart-dragdrop class="focusable" ></smart-dragdrop>
      
              <sl-button-group label="Alignment" class="smartDragdrop_buttons icon_button">            
                <sl-tooltip content="Add local photos"><sl-button class="focusable" size="medium" id="localPhotoBtn">📂</sl-button></sl-tooltip>
                <sl-tooltip content="Download to use offline"><sl-button class="focusable" size="medium" id="downloadBtn">🌍➜💾</sl-button></sl-tooltip>
                <sl-tooltip content="Delete"><sl-button class="focusable" size="medium" id="deleteBtn">🗑</sl-button></sl-tooltip>
                <sl-tooltip content="Extract links"><sl-button class="focusable" size="medium" id="extractLinksBtn">⛏️</sl-button></sl-tooltip>
                <sl-tooltip content="Pick to use in card view"><sl-button class="focusable" size="medium" id="useBtn">📌</sl-button></sl-tooltip>
              </sl-button-group>  
              </div>
              <input type="file" id="localPhotoInput" style="display:none" multiple accept="image/*"> 
              <div class="spinner"><sl-spinner style="font-size: 50px; --track-width: 10px;"></sl-spinner></div>            
          </div>
      </div>
      <div slot="footer" class="footer">
          <sl-button-group> 
            <sl-button size="medium" variant="primary" id="confirm" class="focusable"><sl-icon name="check-circle-fill" slot="prefix"></sl-icon>Confirm</sl-button>
            <sl-button size="medium" variant="default" id="cancel" class="focusable"><sl-icon name="x-circle" slot="prefix"></sl-icon>Cancel</sl-button>
          </sl-button-group> 
      </div>   
    </smart-dialog>
    <smart-dialog esc-close draggable resizable id="bingDiv" class="hidden">            
      <div slot="header">    
        <div class="bingDiv_top">
          <span id="iframeTitle"></span>
          <sl-button size="small" id="bingCloseBtn">✖️</sl-button>
        </div>         
      </div>        
    <div slot="body" class="body">        
      <div class="iframeContainer">
        <iframe id="bingIframe" src=""></iframe>
      </div>
    </div>   
    <div slot="footer" class="footer"> 
    </div>   
  </smart-dialog>
`;

class FCImagePicker extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });

    this._abort = new AbortController();
    this._data = [];
    this._entry = {};
    
    // In-memory staging maps for zero-DB-write until confirm
    this._stagedBlobs = new Map();
    this._initialBlobIds = new Set();
    
    this.shadowRoot.appendChild(template.content.cloneNode(true));
  }

  async init() { 
    this._smartDragDrop.setupColumns = {
      arr: [], 
      renderFields: { 
        icon: ["url","title"],
      },
      detailCols: { 
        "<400": "30px auto", ">400": "30px auto" 
      },
      renderItem: (item, zone, viewMode) => {
        switch (viewMode) {            
          case "icon":
            return `
              <div class="draggable" draggable="true" data-zone="${zone}" data-id="${item._id}">
                <img data-src="${item.t==="web"? item.url : item.url_blob}" alt="${item.id}" />
                <div style="height: 25px; width:25px" class="corner_TopLeft">${item.t === "web"? "🌍" : "💾" }</div>
                ${item.pick === true? "<div style='height: 25px; width:25px' class='corner_TopRight'>📌</div>":"" }
                <div class="title">${item.id}</div>
              </div>`;
          case "detail":
            return `
              <div class="draggable" draggable="true" data-zone="${zone}" data-id="${item._id}">   
                <div class="detail_field" ><img style="width:30px; height:30px; object-fit: cover;" src="${item.url}" alt="${item.id}"/></div>
                <div class="detail_field">${item.url}</div>
              </div>`; 
          case "list":
            return `
              <div class="draggable" draggable="true" data-zone="${zone}" data-id="${item._id}">   
                <div class="title">${item.id}</div>
              </div>`;    
          default:
            return "";
        }
      },
      columns: [
        {
          id: "1",
          title: "🌍 Web + 💾",
          view: "icon",
          listItemWidth: 120,
          listItemHeight: 25,
          rowGap: 5,
          columnGap: 5,
          rangeValue: 40
        }
      ],
      viewOption: ["icon"]
    };
  }

async open(entry) {
  this._entry = await normalizeBlobItems(entry);
  this._stagedBlobs.clear();
  this._initialBlobIds.clear();

  await Database.init();

  // 1. Load existing database image blobs into staging memory once
  const records = (await Database.getImagesByPhrase?.(this._entry.phraseID)) || [];
  const dbRecord =
    records[0] || (await Database._get?.("imageBlobs", this._entry.phraseID));

  const blobEntries = Array.isArray(dbRecord?.blob) ? dbRecord.blob : [];
  for (const b of blobEntries) {
    if (!b?.id) continue;
    this._stagedBlobs.set(b.id, b);
    this._initialBlobIds.add(b.id);
  }

  // 2. Merge phrase image items with any imageBlobs missing from entry.image.data
  const baseItems = Array.isArray(this._entry?.image?.data)
    ? [...this._entry.image.data]
    : [];
  const existingIds = new Set(baseItems.map((item) => item?.id).filter(Boolean));

  const hydratedBlobs = await Promise.all(
    blobEntries
      .filter((b) => b?.id && !existingIds.has(b.id))
      .map(async (b) => ({
        id: b.id,
        t: "blob",
        url: b.url || "",
        url_blob: await getBlobImageUrl(this._entry.phraseID, b.id, this._stagedBlobs),
        ...(b.source ? { source: b.source } : {}),
      }))
  );

  // Also ensure existing blob items in baseItems have url_blob if missing
  const mergedItems = await Promise.all(
    [...baseItems, ...hydratedBlobs].map(async (item) => {
      if (item?.t === "blob" && !item.url_blob && item.id && this._stagedBlobs.has(item.id)) {
        return {
          ...item,
          url_blob: await getBlobImageUrl(this._entry.phraseID, item.id, this._stagedBlobs),
        };
      }
      return item;
    })
  );

  this._smartDragDrop.data = {
    arr: mergedItems,
  };

  requestAnimationFrame(() => {
    if (this._smart_dialog) {
      this._smart_dialog.style.display = "block";
      this._smartDragDrop.autoSetRangeValue();
      this._smartDragDrop.setHighlight();
    }
  });
}
  
  get data() { return this._entry; }

  connectedCallback() {
    const { signal } = this._abort;
    this._smart_dialog = this.shadowRoot.querySelector('#mainDialog');
    this._container = this.shadowRoot.querySelector('.container');    
    this._smartDragDrop = this.shadowRoot.querySelector('smart-dragdrop');
    this._smartDragDrop.setAttribute('tabindex', '0');

    this._bingDiv = this.shadowRoot.querySelector('#bingDiv');
    this._bingIframe = this.shadowRoot.querySelector('#bingIframe');
    this._bingOpenBtn = this.shadowRoot.querySelector("#bingOpenBtn");
    this._giphyOpenBtn = this.shadowRoot.querySelector("#giphyOpenBtn");
    this._iframeTitle = this.shadowRoot.querySelector('#iframeTitle');    
    this._bingCloseBtn = this.shadowRoot.querySelector("#bingCloseBtn");

    this._bingOpenBtn.addEventListener('click', () => {  
      this._iframeTitle.innerHTML = "Bing Images (Copy Image or Url)";
      this._bingIframe.src = `https://www.bing.com/images/search?q=${this._entry.phrase}&qs=HS&form=QBILPG&sp=2&lq=0&pq=scuff&sc=10-5&sk=HS1&cvid=34BFAE82B1C84D3AAFC0374FC16B7F52&first=1`;      
      this._bingDiv.classList.remove('hidden');
    }, { signal });

    this._giphyOpenBtn.addEventListener('click', () => { 
      this._iframeTitle.innerHTML = "Giphy (Copy Image Address for animation)"; 
      this._bingIframe.src = `https://giphy.com/search/${this._entry.phrase}`;    
      this._bingDiv.classList.add('hidden') || this._bingDiv.classList.remove('hidden');
    }, { signal });

    this._bingCloseBtn.addEventListener('click', () => {  
      this._bingDiv.classList.add('hidden');
    }, { signal });
    
    this._spinner = this.shadowRoot.querySelector('.spinner');
    this._urlTextInput = this.shadowRoot.querySelector('#urlTextInput');
    this._addBtn = this.shadowRoot.querySelector('#addBtn');
    this._fetchBtn = this.shadowRoot.querySelector('#fetchBtn');

    this._deleteBtn = this.shadowRoot.querySelector('#deleteBtn');
    this._downloadBtn = this.shadowRoot.querySelector('#downloadBtn');
    this._extractLinksBtn = this.shadowRoot.querySelector('#extractLinksBtn');
    this._useBtn = this.shadowRoot.querySelector('#useBtn');
    this._localPhotoBtn = this.shadowRoot.querySelector('#localPhotoBtn');
    this._localPhotoInput = this.shadowRoot.querySelector('#localPhotoInput');

    this._addBtn.addEventListener('click', () => this._handleAdd(), { signal });
    this._fetchBtn.addEventListener('click', () => this._handleFetch(), { signal });
    this._smartDragDrop.addEventListener('smart-dragdrop-externalEventKeys-pressed', e => this._handleKeydown(e), { signal });
    this._deleteBtn.addEventListener('click', () => this._handleDelete(), { signal });
    this._downloadBtn.addEventListener('click', () => this._handleDownload(), { signal });
    this._extractLinksBtn.addEventListener('click', () => this._handleExtractLinks(), { signal });
    this._useBtn.addEventListener('click', () => this._handleToggleUse(), { signal });    
    
    this.addEventListener('fc-image-picker-fetched', (e) => this._onImageFetched(e), { signal });    

    this._localPhotoBtn.addEventListener("click", () => this._localPhotoInput.click(), { signal });
    this._localPhotoInput.addEventListener("change", () => this._handleGetLocalPhotos(), { signal });

    this._urlTextInput.addEventListener('paste', (e) => this._handlePaste(e), { signal });
      
    this._smart_dialog.addEventListener("smart-dialog-confirmed", () => this._confirmHandler(), { signal });
    this._smart_dialog.addEventListener("smart-dialog-canceled", () => this._cancelHandler(), { signal });
  }

  async _handleGetLocalPhotos() {
    const files = Array.from(this._localPhotoInput.files || []);
    if (files.length === 0) return;

    const newUrls = [];
    const metaList = [];
    this.showWorkingSpinner();

    for (const file of files) {
      const { blob, meta } = await processImage(file, {
        maxWidth: 1200,
        quality: 85,
        convert: true
      });

      metaList.push(meta);
      const url = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      newUrls.push(url);
    }

    const items = normalizeUrlsDataFromServer(this._entry.phrase, newUrls);
    const cookedItems = [];
    items.forEach(item => {
      cookedItems.push(this._smartDragDrop.addItem(item, "1", 0));
    });
    this._smartDragDrop.updateColumnData();
    this._handleDownload(cookedItems.map(item => item._id));
    
    this.notifySuccess(`${items.length} item(s) has been added!`);
    this.hideWorkingSpinner();
  }

  async _handleFetch() {
    const query = this._urlTextInput.value;
    const items = [{
      phrase: this._entry.phrase,
      query,
      defi: false,
      noLiveUrls: null,      
    }];
    this.dispatchEvent(
      new CustomEvent('fc-image-picker-fetch-requested', { 
        detail: { items, origin: this },
        bubbles: true,
        composed: true,
      }));  
  }

  async _handlePaste(e) {
    const clipboardItems = e.clipboardData.items;
    let flag = 0;
    const newUrls = [];

    for (const cbItem of clipboardItems) {
      if (cbItem.type.startsWith("image/")) {
        flag = 1;
        const file = cbItem.getAsFile();
        const { blob, meta } = await processImage(file, {
          maxWidth: 1200,
          quality: 85,
          convert: true
        });
           
        const url = URL.createObjectURL(blob);
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        newUrls.push(url);
      }
    }    

    if (flag === 1) {
      this.showWorkingSpinner();
      const cookedItems = [];
      const items = normalizeUrlsDataFromServer(this._entry.phrase, newUrls);
      items.forEach(item => {
        cookedItems.push(this._smartDragDrop.addItem(item, "1", 0));
      });  
      this._smartDragDrop.updateColumnData();      
      this._handleDownload(cookedItems.map(item => item._id));
      this.notifySuccess(`${items.length} item(s) have been newly added!`);        
      this.hideWorkingSpinner();
    }
  }
  
  async _onImageFetched(e) {   
    const theTargetOject = e.detail.theTargetOject;
    let finalUrls = [];
    if (Array.isArray(theTargetOject.node2gas)) {
      const fullLinksNode2 = theTargetOject.node2gas.map(link => reverseTransform(link));
      finalUrls = [...finalUrls, ...fullLinksNode2];
    }
    if (Array.isArray(theTargetOject.node1)) finalUrls = [...finalUrls, ...theTargetOject.node1];

    await this.addUrlsToSmartDragDrop(this._entry.phrase, finalUrls, this._smartDragDrop);
    this._urlTextInput.value = "";
  }

  async _handleAdd() {
    const rawUrls = this._urlTextInput.value.split(',').map(s => s.trim()).filter(Boolean);
    await this.addUrlsToSmartDragDrop(this._entry.phrase, rawUrls, this._smartDragDrop);
    this._urlTextInput.value = "";
  }

  async addUrlsToSmartDragDrop(entryPhrase, rawUrls, smartDragDrop) {
    const verifiedUrls = [];
    for (const raw of rawUrls) {
      const normalised = normalizeUrl(raw);
      const checkResult = await verifyUrl(normalised);
      if (checkResult.valid) {
        verifiedUrls.push(normalised);
      }
    }

    if (verifiedUrls.length === 0) {
      this.notifyWarning(`No new urls to add (duplicates skipped).`);
      return;
    }

    const existingUrls = new Set(
      (smartDragDrop.fullData || []).map(item => item.url)
    );

    const newUrls = verifiedUrls.filter(u => !existingUrls.has(u));

    if (newUrls.length === 0) {
      this.notifyWarning(`No new urls to add (duplicates skipped).`);    
      return;
    }

    const items = normalizeUrlsDataFromServer(entryPhrase, newUrls);
    items.forEach(item => {
      smartDragDrop.addItem(item, "1", 0);
    });
    smartDragDrop.updateColumnData();

    this.notifySuccess(`${items.length} item(s) have been newly added!`);  
  }

  async _handleExtractLinks() {
    const targetIDs = this.getRealTargetIDs();
    if (!targetIDs) return;
    const results = targetIDs.map(id => { 
      const obj = this._smartDragDrop.fullData.find(obj => obj._id === id);
      if (!obj) return;
      if (obj.t === "web") { 
        return obj.url;
      } else return obj.url_blob;       
    });
    copyTextToClipboard(results.join(',\n'));
    this.notifySuccess(`${results.length} link(s) has been copied to clipboard!`);
  }

  _handleKeydown(e) {
    const key = e.detail;
    if (key === "Delete") this._handleDelete();
    if (key === "Enter") this._handleToggleUse();   
    if (key === "Escape") this._cancelHandler();
  }

  _handleToggleUse() {
    const targetIDs = this.getRealTargetIDs();
    if (!targetIDs) return;

    const itemPatches = targetIDs.map(id => { 
      const obj = this._smartDragDrop.fullData.find(obj => obj._id === id);
      if (!obj) return;
      return { _id: id, pick: obj.pick === true ? false : true }; 
    });
    this._smartDragDrop.updateItems(itemPatches);
    this.notifySuccess(`${targetIDs.length} item(s) has been updated`);    
  }

  async _handleDownload(targetIDs = undefined) {
    if (targetIDs === undefined) {
      targetIDs = this.getRealTargetIDs();
      if (!targetIDs) return;
    }
    
    const cookedArray = [];
    targetIDs.forEach(id => {            
      const idx = this._smartDragDrop.fullData.findIndex(i => i._id === id);
      if (idx === -1) return;
      const item = this._smartDragDrop.fullData[idx];
      cookedArray.push(item);
    });

    this.showWorkingSpinner();

    // Stage in-memory blob saving through download helper
    const { success, failed } = await downloadAndSaveImages(this, this._entry.phraseID, this._entry.phrase, cookedArray, this._stagedBlobs);

    let totalSize = 0;
    const patchedItems = await Promise.all(success.map(async item => { 
      totalSize = totalSize + (item.meta.processed ? item.meta.processed.size : item.meta?.size);
      return { ...item, t: "blob", url_blob: await getBlobImageUrl(this._entry.phraseID, item.id, this._stagedBlobs) };
    }));

    this._smartDragDrop.updateItems(patchedItems);   
    this.hideWorkingSpinner();
    
    if (success.length > 0) 
      this.notifySuccess(`${success.length} item(s) (${(totalSize/1024/1024).toFixed(2)}MB) has been downloaded!`);

    if (failed.length > 0) 
      this.notifyWarning(`${failed.length} items cannot be downloaded!`);
  }

  showWorkingSpinner() {
    this._spinner.style.display = "block";
  }

  hideWorkingSpinner() {
    this._spinner.style.display = "none";
  }

  getRealTargetIDs() {
    const highlightID = this._smartDragDrop.getHighlight();    
    const objectSelectedIDs = this._smartDragDrop.getSelectedItems();
    const selectedIDs = Object.values(objectSelectedIDs).flat();
    if (!highlightID && selectedIDs.length <= 0) return;
    let targetIDs = [];
    if (selectedIDs.length > 0) { 
      targetIDs = [...selectedIDs];
    } else targetIDs = [highlightID];
    return targetIDs;
  }

  async _handleDelete() {   
    const targetIDs = this.getRealTargetIDs();
    if (!targetIDs) return;
    const confirmed = await confirmDialog.show("⛔ Confirmation", `Delete ${targetIDs.length} ${targetIDs.length > 1 ? "items" : "item"}?`);
    if (!confirmed) return;

    const blobIDsToRemove = [];
    targetIDs.forEach(id => {            
      const idx = this._smartDragDrop.fullData.findIndex(i => i._id === id);
      if (idx === -1) return;
      const item = this._smartDragDrop.fullData[idx];
      blobIDsToRemove.push(item.id);
      // Remove from staging memory map immediately
      this._stagedBlobs.delete(item.id);
    });

    this._smartDragDrop.removeItems(targetIDs);    
    this.notifySuccess(`${targetIDs.length} item(s) has been deleted`);         
  }

  disconnectedCallback() {
    this._abort.abort();   
  }
  
  exportImageData() {
    const exportArray = Object.values(this._smartDragDrop.columnData).flat().map(item => {
      return {
        id: item.id,   
        t: item.t,
        url: item.url,
        ...(item.pick ? { pick: item.pick } : {}),
        ...(item.source ? { source: item.source } : {}),
      }; 
    });
    return exportArray;
  }
  
  async _confirmHandler() {   
    this.showWorkingSpinner();
    try {
      // Check if actual image blobs changed in staging memory before writing to DB
      if (hasImageBlobChanges(this._initialBlobIds, this._stagedBlobs)) {
        await commitStagedImageBlobs(this._entry.phraseID, this._entry.phrase, this._stagedBlobs);
      }

      this._entry.updateAt = new Date().toISOString();
      this._entry.image.data = this.exportImageData();
      this.dispatchEvent(
        new CustomEvent('fc-image-picker-confirmed', { 
          detail: { entry: this._entry }, 
          bubbles: false,
          composed: true,
        }));   
      this._smart_dialog.style.display = "none";
      this.notifySuccess("Changes saved successfully!");
    } catch (err) {
      console.error("Failed to commit image changes:", err);
      this.notifyWarning("Error saving changes.");
    } finally {
      this.hideWorkingSpinner();
    }
  }

  _cancelHandler() {
    // Clear staging memory without touching database
    this._stagedBlobs.clear();
    this._initialBlobIds.clear();

    this.dispatchEvent(
      new CustomEvent('fc-image-picker-cancelled', {        
        bubbles: false,
        composed: true,
      }));   
    this._smart_dialog.style.display = "none";
  }

  notifySuccess(message) {
    NotificationManagerInstance.show({
      label: message,
      icon: "stars",
      color: "--sl-color-success-500",
      timer: 1500
    });
  }

  notifyWarning(message) {
    NotificationManagerInstance.show({
      label: message,
      icon: 'exclamation-square',
      color: '--sl-color-warning-500',
      timer: 3000
    });
  }
}

customElements.define('fc-image-picker', FCImagePicker);