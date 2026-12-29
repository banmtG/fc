import '../smart/extended-smart-table/extended-smart-table.js';
import '../smart/smart-dialog.js';
import Sortable from '../lib/sortableJS/sortable.complete.esm.js'; 
import { NotificationManagerInstance } from './../../core/notification-manager.js';
import { confirmDialog } from './../../core/confirmDialog.js';
import { copyTextToClipboard } from './../../js/utils/clipboard.js';
import { 
  mapTableSoundData, 
  playSoundFromURLorBlob, 
  normalizeSoundUrlsDataFromServer, 
  calculateNewOrder, 
  getUrlFromSoundItem, 
  hasBlobChanges,
  commitStagedSoundBlobs
} from './../../js/data_services/soundUrls.js';
import { startAudioVisualization } from './../../js/utils/audioVisualizer.js';
import Database from './../../core/database.js';

const cssUrl = new URL("./fc-sound-picker.css", import.meta.url);

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="${cssUrl}">

  <smart-dialog esc-close overlay-close draggable>
      <div slot="header">
          <div class="title">
            <span style="font-size: 1.2rem"><b>Sound picker</b></span>
          </div>
        </div>        
        <div slot="body" class="body">
            <div class="container">
              <div class="container_top">
              <div class="container_row row1 icon_button">
                <sl-input id="urlInput" class="focusable" size="medium" placeholder="Sound url"></sl-input>   
                <sl-button id="addBtn" class="focusable" size="medium">➕</sl-button>
              </div>
                <div class="container_row row2 icon_button">
                  <sl-input id="originInput" class="focusable"  size="medium" placeholder="Origin"></sl-input>
                  <sl-input id="accentInput" class="focusable"  size="medium" placeholder="Accent: US, UK"></sl-input>
                  <sl-button-group>    
                    <sl-button id="localFileBtn" class="focusable" size="medium">📂</sl-button>
                    <sl-button id="recordBtn" class="focusable" size="medium">🔴</sl-button>
                  </sl-button-group>
                </div>
              </div>
              <extended-smart-table id="smart-table" search="false" pagination="false">
              </extended-smart-table>    
               <sl-button-group label="Alignment" class="smartDragdrop_buttons icon_button">
                <sl-tooltip content="Open Link in Browser"><sl-button class="focusable" size="medium" style="display: none" id="openLinkBtn">↗️</sl-button></sl-tooltip>
                <sl-tooltip content="Delete"><sl-button class="focusable" size="medium" id="deleteBtn">🗑</sl-button></sl-tooltip>
                <sl-tooltip content="Extract links"><sl-button class="focusable" size="medium" id="extractLinksBtn">⛏️</sl-button></sl-tooltip>
                <sl-tooltip content="Pick to use in card view"><sl-button class="focusable" size="medium" id="useBtn">📌</sl-button></sl-tooltip>
              </sl-button-group>      
              <div class="container_row row3 icon_button">  
                  <sl-input id="textToSpeechInput" class="focusable" size="medium" placeholder="Text To Speech"></sl-input>    
                  <sl-button id="fetchBtn" class="focusable" size="medium">🚀</sl-button>
              </div>    
              <input type="file" id="localFileInput" style="display:none" multiple accept="sound/*"> 
              <div class="spinner"><sl-spinner style="font-size: 50px; --track-width: 10px;"></sl-spinner></div>    
              <div class="canvasContainer">
                <canvas id="waveCanvas"></canvas>
                <div id="recordTimer" 
                    style="position: absolute; top: 5px; left: 50%; transform: translateX(-50%);
                            font-family: monospace; font-size: 16px; color: black;">
                  00:00
                </div>
              </div>
            </div>
        </div>
        <div slot="footer" class="footer">
            <sl-button-group> 
              <sl-button size="medium" variant="primary" id="confirm" class="focusable"><sl-icon name="check-circle-fill" slot="prefix"></sl-icon>Confirm</sl-button>
              <sl-button size="medium" variant="default" id="cancel" class="focusable"><sl-icon name="x-circle" slot="prefix"></sl-icon>Cancel</sl-button>
            </sl-button-group> 
        </div>   
    </smart-dialog>
`;

class FCSoundPicker extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });

    this._abort = new AbortController();
    this.shadowRoot.appendChild(template.content.cloneNode(true));
    
    this._stagedBlobs = new Map();
    this._initialBlobIds = new Set();
    this._tempRaw = [];
    this._activePlayingId = null; // Tracks which row is currently playing
    this._recorderController = null;
  }

  async open(entry) {
    this._entry = entry;
    this._stagedBlobs.clear();
    this._initialBlobIds.clear();
    this._activePlayingId = null;
    
    await Database.init();
    
    const records = await Database.getSoundsByPhrase(entry.phraseID);
    const existingRecord = records && records.length > 0 ? records[0] : null;

    if (existingRecord && Array.isArray(existingRecord.blob)) {
      existingRecord.blob.forEach(b => {
        this._stagedBlobs.set(b.id, b);
        this._initialBlobIds.add(b.id);
      });
    }

    await this._hydrateTable();
    
    requestAnimationFrame(() => {   
      if (this._smart_dialog) { 
        this._smart_dialog.style.display = "block";
        this._smartTable.focus();
      }
    });
  }
  
  async _hydrateTable() {
    this._smartTable.data = [];
    this._smartTable._runPipeline();
    this.showWorkingSpinner();
    
    const initialData = await mapTableSoundData(this._entry.phraseID, this._entry.sound?.data);
    this._tempRaw = JSON.parse(JSON.stringify(initialData || []));
    
    this._smartTable.data = [...this._tempRaw];
    this._smartTable._raw = this._tempRaw;
    this.hideWorkingSpinner();  

    this._smartTable.setColumns([ 
      {
        key: "_actions",
        sortable: false,
        label: "",
        width_set: { value: "40px", resizable: false },
        interactive: true,
        render: (_, obj) => {
          const div = document.createElement("div");   
          div.className = "actions";
          const isPlaying = this._activePlayingId === obj.id;
          div.innerHTML = `<button style="border: none; color: #AB9DB7; background:none;" class="btn btn-play" data-id="${obj.id}">${isPlaying ? "⏸" : "▶"}</button>`;
          
          requestAnimationFrame(() => {        
            if (div.parentNode) {    
                div.parentNode.style.padding = "0px";
                div.parentNode.style.justifyContent = "center";
            }        
          });
          return div;
        },
        events: {
          click: (e, row, obj) => {
            if (e.target.classList.contains("btn-play")) {
              row.dispatchEvent(new CustomEvent("playSound-requested", {
                detail: { id: obj.id },
                bubbles: true,
                composed: true
              }));
            }
          }
        }
      }, 
      {
        key: "id",
        label: "SoundID",
        sortable: false,
        width_set: { value: "140px" },
        render: (val) => {
          const div = document.createElement("div");      
          div.innerHTML = val;      
          return div;
        }
      },
      {
        key: "t",
        label: "",
        width_set: { value: "auto" },
        render: (_, obj) => {
          const div = document.createElement('div');      
          div.style.cssText = "display: flex; flex-direction: row; justify-content: center; align-items: center; position: relative;";
          const mainIcon = document.createElement('span');     
          mainIcon.innerHTML = `${obj.t === "web"? "🌍" : "💾" }`;
          div.appendChild(mainIcon);

          if (obj.alive === "dead") {
            const secondIcon = document.createElement('span');
            secondIcon.style.cssText = "position: absolute; top: 0px; right: 0px; opacity:0.9";
            secondIcon.innerHTML = "🚫";
            div.appendChild(secondIcon);
          }   
          return div;
        }
      },
      {
        key: "origin",
        label: "Origin",
        width_set: { value: "1fr" },
        render: (_, obj) => obj.origin
      },
      {
        key: "accent",
        label: "",
        width_set: { value: "auto" },
        render: (_, obj) => obj.accent
      },
      {
        key: "pick",
        label: "",
        width_set: { value: "30px" },
        render: (_, obj) => `${obj.pick === true? "📌" : "" }`
      }
    ]);

    this._smartTable.setConfig({
      sortKey: "order",
      sortDir: "asc",
      pageSize: "all",
      tableMaxHeight: "32vh",
      idKey: "id",
      cellPading: "7px 5px",
      selectionModeOnTouch: true,
      allowDeleteKey: true,
    });
  }

  connectedCallback() {
    const { signal } = this._abort;
    this._smart_dialog = this.shadowRoot.querySelector('smart-dialog');
    this._container = this.shadowRoot.querySelector('.container');
    this._smartTable = this.shadowRoot.querySelector('extended-smart-table');
    this._tableBody = this._smartTable.shadowRoot.getElementById("tbl").shadowRoot.getElementById("tableBody");
    this._childSmartTable = this._smartTable.shadowRoot.getElementById("tbl");

    this._spinner = this.shadowRoot.querySelector('.spinner');
    this._urlInput = this.shadowRoot.querySelector('#urlInput');
    this._addBtn = this.shadowRoot.querySelector('#addBtn');

    this._originInput = this.shadowRoot.querySelector('#originInput');
    this._accentInput = this.shadowRoot.querySelector('#accentInput');

    this._localFileBtn = this.shadowRoot.querySelector('#localFileBtn');
    this._localFileInput = this.shadowRoot.querySelector('#localFileInput');
    this._recordBtn = this.shadowRoot.querySelector('#recordBtn');

    this._deleteBtn = this.shadowRoot.querySelector('#deleteBtn');
    this._openLinkBtn = this.shadowRoot.querySelector('#openLinkBtn');
    this._extractLinksBtn = this.shadowRoot.querySelector('#extractLinksBtn');
    this._useBtn = this.shadowRoot.querySelector('#useBtn');
    this._canvasContainer = this.shadowRoot.querySelector('.canvasContainer');

    this._addBtn.addEventListener('click', () => this._handleAdd(), { signal });
    this._deleteBtn.addEventListener('click', () => this._handleDelete(), { signal });

    this._smartTable.addEventListener('rows-deleted', (e) => { 
      e.detail.ids.forEach(id => {
        this._stagedBlobs.delete(id);
      });
      this.notifySuccess(`${e.detail.ids.length} item(s) removed!`);
    }, { signal });

    this._extractLinksBtn.addEventListener('click', () => this._handleExtractLinks(), { signal });
    this._useBtn.addEventListener('click', () => this._handleToggleUse(), { signal });    
    
    this._textToSpeechInput = this.shadowRoot.querySelector('#textToSpeechInput');
    this._fetchBtn = this.shadowRoot.querySelector('#fetchBtn');
    this._fetchBtn.addEventListener('click', () => this._handleFetch(), { signal });

    this.addEventListener('playSound-requested', (e) => this._playSoundFromUrl(e), { signal });    

    this._localFileBtn.addEventListener("click", () => this._localFileInput.click(), { signal });
    this._localFileInput.addEventListener("change", () => this._handleGetLocalSounds(), { signal });

    this._recordBtn.addEventListener('click', () => this._handleRecord(), { signal });

    this._smart_dialog.addEventListener("smart-dialog-confirmed", () => this._confirmHandler(), { signal });
    this._smart_dialog.addEventListener("smart-dialog-canceled", () => this._cancelHandler(), { signal });
   
    this.addEventListener('fc-sound-picker-fetched', (e) => this._onSoundFetched(e), { signal });    

    this._sortable = new Sortable(this._tableBody, {
      animation: 150,      
      scroll: true,            
      scrollSensitivity: 40,   
      scrollSpeed: 10,           
      fallbackTolerance: 3,    
      delay: 250,              
      delayOnTouchOnly: true,   
      touchStartThreshold: 5,   
      onEnd: (evt) => {
        this.shiftItemAfterDrag(this._childSmartTable._data, evt.oldIndex, evt.newIndex);
        this.shiftItemAfterDrag(this._smartTable._raw, evt.oldIndex, evt.newIndex);
        this._childSmartTable._data = this.reSetOrderArray(this._childSmartTable._data);
        this._smartTable._raw = this.reSetOrderArray(this._smartTable._raw);
        this._tempRaw = this._smartTable._raw;
      },
    });
  }
  
  async _onSoundFetched(e) {   
    const theTargetOject = e.detail.theTargetOject;
    let audioUrl;
    if (theTargetOject.blob instanceof Blob) {
      audioUrl = URL.createObjectURL(theTargetOject.blob);
    } else if (typeof theTargetOject.blob === "string") {
      audioUrl = "data:audio/mp3;base64," + theTargetOject.blob;
    } else {
      this.notifyWarning("Invalid audio data received");
      return;
    }

    const { success, failed } = await this.saveFromBlobUrls([audioUrl]);
    this.notifySuccess(`${success.length} record(s) staged!`);
    if (failed.length > 0) this.notifyWarning(`${failed.length} record failed!`);
  }

  async _handleFetch() {
    const textToSpeech = this._textToSpeechInput.value;
    const items = [{
      phrase: this._entry.phrase.trim(),
      textToSpeech: textToSpeech.trim(),
      metadata: { defi: true }
    }];
    this.dispatchEvent(
      new CustomEvent('fc-sound-picker-fetch-requested', { 
        detail: { items, origin: this },
        bubbles: true,
        composed: true,
      }));  
  }

  async _handleRecord() {
    // Toggle stop if already recording
    if (this._recorderController) {
      this._recorderController.stop();
      this._recorderController = null;
      this._recordBtn.innerText = "🔴";
      this._canvasContainer.style.display = "none";
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.notifySuccess(`Start recording!`, undefined, undefined, 3000);
      this._canvasContainer.style.display = "block";
      this._recordBtn.innerText = "🟥";

      const canvas = this.shadowRoot.getElementById("waveCanvas");
      const timerEl = this.shadowRoot.getElementById("recordTimer");

      this._recorderController = startAudioVisualization(stream, canvas, timerEl, async (audioUrl) => {
        const { success, failed } = await this.saveFromBlobUrls([audioUrl]);
        this.notifySuccess(`${success.length} record(s) staged!`);
        if (failed.length > 0) this.notifyWarning(`${failed.length} record failed!`);
      });
    } catch (err) {
      console.error("Microphone access failed:", err);
      this.notifyWarning("Unable to access microphone");
      this._canvasContainer.style.display = "none";
      this._recordBtn.innerText = "🔴";
    }
  }

  async _handleAdd() { 
    const newUrls = this._urlInput.value.split(',').map(s => s.trim()).filter(Boolean);
    this._urlInput.value = "";

    if (newUrls.length === 0) {
      this.notifyWarning("Please add a sound url first!");
      return;
    }

    this.showWorkingSpinner();
    const items = normalizeSoundUrlsDataFromServer(this._entry.phrase, newUrls);
    const origin = this._originInput.value;
    const accent = this._accentInput.value;
    
    items.forEach(item => {
      const insertAtPosition = 0;
      const theOrder = calculateNewOrder(this._tempRaw, insertAtPosition);
      if (origin) item['origin'] = origin;
      if (accent) item['accent'] = accent;
      item['order'] = theOrder;     
      this._smartTable.addRow(item);
    });

    this._tempRaw.sort((a, b) => a.order - b.order);
    this.hideWorkingSpinner();
    this.notifySuccess(`${items.length} sound url(s) staged!`);
  }

  async saveFromBlobUrls(blobUrls) {
    const items = normalizeSoundUrlsDataFromServer(this._entry.phrase, blobUrls);
    const origin = this._originInput.value;
    const accent = this._accentInput.value;
    const success = [];
    const failed = [];

    for (const item of items) {
      try {
        let rawBlob;
        try {
          const res = await fetch(item.url, { mode: "cors" });
          if (!res.ok) throw new Error("Network error");
          rawBlob = await res.blob();
        } catch (fetchErr) {
          throw new Error("Blob fetch failed");
        }

        this._stagedBlobs.set(item.id, {
          id: item.id,
          blob: rawBlob,
          updatedAt: Date.now()
        });

        const insertAtPosition = 0;
        const theOrder = calculateNewOrder(this._tempRaw, insertAtPosition);
        if (origin) item['origin'] = origin;
        if (accent) item['accent'] = accent;
        item['order'] = theOrder;     
        this._smartTable.addRow(item);

        success.push({ ...item, meta: { size: rawBlob.size, type: rawBlob.type } });
      } catch (err) {
        console.error("Failed to stage sound blob:", err);
        failed.push(item);
      }
    }

    this._tempRaw.sort((a, b) => a.order - b.order);
    return { success, failed };
  }

  async _handleGetLocalSounds() {
    const files = Array.from(this._localFileInput.files || []);
    if (files.length === 0) return;

    const newUrls = [];
    this.showWorkingSpinner();

    for (const file of files) {
      newUrls.push(URL.createObjectURL(file));
    }
    const { success, failed } = await this.saveFromBlobUrls(newUrls);
    this.hideWorkingSpinner();
    this.notifySuccess(`${success.length} sound file(s) staged!`);
    if (failed.length > 0) this.notifyWarning(`${failed.length} sound file(s) failed!`);
  }

  async _playSoundFromUrl(e) {
    const targetID = e.detail.id;     
    this._activePlayingId = targetID;
    this._smartTable.updateRowUI(targetID);

    await playSoundFromURLorBlob(this, this._entry.phraseID, targetID, (isPlaying) => {
      this._activePlayingId = isPlaying ? targetID : null;
      this._smartTable.updateRowUI(targetID);
    });
  }
  
  async _handleDelete() {
    const selectedIDs = this._smartTable.getSelected();  
    if (!selectedIDs || selectedIDs.length === 0) return;  
    
    const msg = selectedIDs.length === 1
      ? "Are you sure to delete this row?"
      : `Are you sure to delete these ${selectedIDs.length} rows?`;
      
    const confirmed = await confirmDialog.show("⛔ Confirmation", msg);
    if (!confirmed) return;
    
    this._smartTable._handleRowDelete(selectedIDs);
    selectedIDs.forEach(id => {
      this._stagedBlobs.delete(id);
    });
    this.notifySuccess(`${selectedIDs.length} row(s) removed.`);
  }

  _handleToggleUse() {
    const selectedIDs = this._smartTable.getSelected();
    if (!selectedIDs || selectedIDs.length === 0) return;    
    selectedIDs.forEach(id => {
      const theTarget = this._tempRaw.find(obj => id === obj.id);
      if (theTarget) {
        const newPick = (theTarget.pick === undefined || theTarget.pick === null) ? true : !theTarget.pick;
        theTarget.pick = newPick; 
        this._updateTablewithConnectingPhrase(id, null, newPick, null);
      }
    }); 
    this.notifySuccess(`${selectedIDs.length} item(s) updated!`);
  }

  async _handleExtractLinks() {
    const selectedIDs = this._smartTable.getSelected();    
    if (!selectedIDs || selectedIDs.length === 0) return;    

    const results = await Promise.all(selectedIDs.map(async (id) => { 
      return await getUrlFromSoundItem(this, this._entry.phraseID, id);
    }));
    
    this.notifySuccess(`${results.length} link(s) has been copied to clipboard`);
    copyTextToClipboard(results.join(',\n'));  
  }

  _updateTablewithConnectingPhrase(targetID, newType, newPick, newOrder) {
    this._smartTable._updateRowData(targetID, { 
      ...(newType ? { t: newType } : {}),
      ...(newPick !== undefined ? { pick: newPick } : {}),
      ...(newOrder ? { order: newOrder } : {}),
    });
    this._smartTable.updateRowUI(targetID);
  }

  disconnectedCallback() {
    this._abort.abort();
    if (this._sortable) { 
      this._sortable.destroy(); 
      this._sortable = null; 
    } 
    if (this._recorderController) {
      this._recorderController.stop();
    }
    this._smartTable = null; 
    this._tableBody = null; 
  }

  async _confirmHandler() {
    this.showWorkingSpinner();

    try {
      if (hasBlobChanges(this._initialBlobIds, this._stagedBlobs)) {
        await commitStagedSoundBlobs(this._entry.phraseID, this._entry.phrase, this._stagedBlobs);
      }

      this.dispatchEvent(
        new CustomEvent('fc-sound-picker-updated', { 
          detail: { value: this._smartTable.data },
          bubbles: false,
          composed: true,
        }));   
        
      this.notifySuccess("Changes saved successfully!");
    } catch (err) {
      console.error("Failed to commit changes to IndexedDB:", err);
      this.notifyWarning("Error saving changes.");
    } finally {
      this.hideWorkingSpinner();
      this._smart_dialog.style.display = "none";
    }
  }

  _cancelHandler() {
    this._stagedBlobs.clear();
    this._initialBlobIds.clear();
    
    this.dispatchEvent(
      new CustomEvent('fc-sound-picker-cancelled', {        
        bubbles: false,
        composed: true,
      }));   
    this._smart_dialog.style.display = "none";
  }

  showWorkingSpinner() {
    this._spinner.style.display = "block";
  }

  hideWorkingSpinner() {
    this._spinner.style.display = "none";
  }

  notifySuccess(message, icon = "stars", color = "--sl-color-success-500", timer = 1500) {
    NotificationManagerInstance.show({
      label: message,
      icon: icon,
      color: color,
      timer: timer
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

  shiftItemAfterDrag(arr, oldIndex, newIndex) {
    if (oldIndex < 0 || oldIndex >= arr.length || newIndex < 0 || newIndex >= arr.length) {
      throw new Error("Invalid indices");
    }
    const [item] = arr.splice(oldIndex, 1);
    arr.splice(newIndex, 0, item);
    return arr;
  }

  reSetOrderArray(arr) {
    return arr.map((item, index) => ({ ...item, order: index }));
  }       
}

customElements.define('fc-sound-picker', FCSoundPicker);