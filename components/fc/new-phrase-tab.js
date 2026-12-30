// new-phrase-tab.js
// Requires Shoelace JS/CSS already loaded globally
// import '../smart/advanced-combobox/advanced-combobox.js';



import { NotificationManagerInstance } from './../../core/notification-manager.js';
import { buildUpdateImagePayload, chunkArray} from './../../js/data_services/imgUrls.js';
import { CONFIG } from '../../config/config.js';
import { AuthManager } from './../../features/auth/manager/auth-manager.js';
import { transformFinalResults, savePhrasesToDB } from './../../js/data_services/phrases.js';
import LocalStorage from '../../core/local-storage.js';
import './reminder-module.js';
import './tag-module.js';
import {saveSoundBlobToDB} from '../../js/data_services/soundUrls.js';
import {branchPhraseWorkspace} from '../../js/data_services/workspaceBranching.js';

import './fc-phrase-list-editor.js';
import { getAllPhrasesFromUserID  } from '../../js/data_services/workspaceBranching.js';


// assume you have <a-phrase-mobile-editor> defined elsewhere

const template = document.createElement('template');
template.innerHTML = `
  <style>
    :host {
      display: block;
      font-family: var(--sl-font-sans);
      font-size: var(--sl-input-label-font-size-large);
    }    
    .row {      
      margin-bottom: 0.5rem;
      display:flex;
      flex-direction: column;
      gap:5px;
    }

    #output {
      background: #111;
      color: #0f0;
      padding: 1rem;
      margin-top: 1rem;
      white-space: pre-wrap;
      border-radius: 6px;
    }
       
    .editor-container {
      margin-top: 1rem;
    }

    fc-reminder-module {
        z-index:1;
    }

    fc-tag-module {
        z-index:10;
    }

    #organizingHeader {
      display: flex;
      align-items: center;
      gap:10px;
      background: rgba(255,255,255,0.2);
    }

    #organizingHeader span {
      margin-bottom: 2px;
      font-size: var(--sl-input-label-font-size-medium);
    }

    #organizingBody {    
      margin-bottom:10px;
      background: rgba(255,255,255,0.2);
      padding:0;
      max-height: 0;              /* collapsed */
      transition: max-height 0.4s ease-out; /* animate height */
    }

    #organizingBody.show {
      max-height: 95px;          /* expanded height */
      padding: 5px 2px 10px 2px;
    }

    .hidden {
      display:none;
    }

    fc-phrase-list-editor {
      display: block;
      width: 100%;
      height: 100%;
    }
  </style>

  <div id="container">
    <div id="organizingHeader">
    <span>Reminder text / Tags for organizing</span>
    <div>
      <sl-icon class="arrowRight hidden" name="caret-right"></sl-icon>
      <sl-icon class="arrowDown" name="caret-down"></sl-icon>
    </div>
    </div>
    <div id="organizingBody" class="show">
      <fc-reminder-module size="medium" min-chars="0" id="reminderModule"></fc-reminder-module>
      <fc-tag-module id="tagSelection"
        size="large"
        max-height="200px"
        allow-delete
        confirm-delete
      ></fc-tag-module>
    </div>
    <div class="row">
      <sl-textarea autocapitalize="off" rows="2" size="medium" label="New entries" id="searchBox" placeholder="Words, phrases or terms"></sl-textarea>
      <sl-button size="large" style="width: 100%;" id="searchBtn" variant="primary">Fetch and Add</sl-button>
      <sl-button size="large" style="width: 100%;" id="openPhraseListEditor" variant="primary">openPhraseListEditor</sl-button>
    </div>
    <pre id="output"></pre>
    </div>
`;

class NewPhraseTab extends HTMLElement {
  constructor() {
  super();
  this.attachShadow({ mode: 'open' }).appendChild(template.content.cloneNode(true));
  this._abort = new AbortController();
  const { signal } = this._abort;
  this._container = this.shadowRoot.querySelector('#container');
  this._organizingHeader = this.shadowRoot.querySelector('#organizingHeader');
  this._organizingBody = this.shadowRoot.querySelector('#organizingBody');

  this.tagSelection = this.shadowRoot.querySelector('#tagSelection');
  this.reminderText = this.shadowRoot.querySelector('#reminderModule');
  this.reminderText._persistDraft = true;

  this.searchBox = this.shadowRoot.querySelector('#searchBox');
  this.searchBtn = this.shadowRoot.querySelector('#searchBtn');
  this.openPhraseListEditorBtn = this.shadowRoot.querySelector('#openPhraseListEditor');
  this.output = this.shadowRoot.getElementById('output');

  // bind handlers
  this._organizingHeader.addEventListener('click', (e)=>this._handleOrganizingDetail(e), { signal })
  this._organizingBody.addEventListener("transitionend", (e) => { if (this._organizingBody.classList.contains("show")) { this._organizingBody.style.overflow = "visible"; } } , { signal })
  this._onSearchClick = this._onSearchClick.bind(this);
  this._onTagSelectionChange = this._onTagSelectionChange.bind(this);
  this._onPhraseFetched = this._onPhraseFetched.bind(this);
  this._onAppReady = this._onAppReady.bind(this);


  this.openPhraseListEditorBtn.addEventListener("click", (e) => this._onOpenPhraseListEditor(e), { signal })
  this._meta = { tags: [], notes: '' };
}


  connectedCallback() {
    this.searchBtn.addEventListener('click', this._onSearchClick);
    this.addEventListener('phrases-fetched', this._onPhraseFetched);
    document.addEventListener('app:ready', this._onAppReady);
  }

  disconnectedCallback() {

    this._abort.abort();
    this.searchBtn.removeEventListener('click', this._onSearchClick);
    
    // this.tagSelection.removeEventListener('combobox-item-deleted', this._onTagDeleted);
    // this.tagSelection.removeEventListener('combobox-selection-changed', this._onTagsSelected);
    // this.tagSelection.removeEventListener('combobox-item-created', this._onTagCreated);

    this.removeEventListener('phrases-fetched', this._onPhraseFetched);
    // this.removeEventListener('tags-received', this._onTagsReceived);

    document.removeEventListener('app:ready', this._onAppReady);
  }

  _handleOrganizingDetail() {
      this._organizingBody.classList.toggle("show");
      this._organizingBody.style.overflow = "hidden"; 
      this._organizingHeader.querySelector('.arrowDown').classList.toggle("hidden");
      this._organizingHeader.querySelector('.arrowRight').classList.toggle("hidden");
  }
  // collect metadata from combo and tag-note
  _onTagSelectionChange(e) {
    this._meta.tags = e.detail.value || [];
  }

  _onReminderTextChange(e) {
    this._meta.notes = e.target.value;
  }

  async _onPhraseFetched(e) {   
    const data = e.detail.data.data;
    console.log(data);

    const activeUser = LocalStorage.get('activeUser');
    const activeLang = LocalStorage.get('activeLang');
    const reminderText = this.reminderText.value;
    const tags = this.tagSelection.value;
    // console.log(tags);
    const { phrases, soundBlobs } = transformFinalResults(data, activeUser, reminderText, tags, activeLang);
    console.log(`phrases`,phrases);
    console.log(`soundBlobs`,soundBlobs);

    this.savePhraseIDs = savePhrasesToDB(phrases);
    
    this.saveSoundBlobIDs = saveSoundBlobToDB(soundBlobs);

    console.log(this.savePhraseIDs);
    console.log(this.saveSoundBlobIDs);
    // this.branchPhrases = await Promise.all(
    //   phrases.map(phrase => branchPhraseWorkspace(phrase))
    // );
    // console.log(this.branchPhrases);    
    // console.log(this._container); 

    // this.fcPhraseListEditor = document.createElement('fc-phrase-list-editor');
    // this._container.appendChild(this.fcPhraseListEditor);
    // this.fcPhraseListEditor.open(this.branchPhrases);

    this.output.textContent = JSON.stringify(phrases, null, 2);
}

  async _onOpenPhraseListEditor(e) {      
    this._phrasesData = await getAllPhrasesFromUserID();
    this.fcPhraseListEditor = document.createElement('fc-phrase-list-editor');
    this._container.appendChild(this.fcPhraseListEditor);
    this.fcPhraseListEditor.open(this._phrasesData);
  }


  async _onSearchClick() {
    const input = this.searchBox.value.trim();
    const batch = input.split(",").map(p => p.trim()).filter(Boolean);

    if (batch.length === 0) {
      // 🔹 Use NotificationManager instead of local notifier
      NotificationManagerInstance.show({
        label: 'Nothing to fetch!',
        icon: 'exclamation-octagon',
        color: '--sl-color-warning-400',
        timer: 3000
      });
      return;
    }

    // ✅ Emit event instead of calling API directly
    this.dispatchEvent(new CustomEvent('phrases-fetch', {
      detail: { batch, origin: this },
      bubbles: true,
      composed: true
    }));

    console.log(`emit phrases-fetch event`);
  }

  _onTagsReceived (e) {
      // const { options, selection } = e.detail;
      // this.tagSelection.options = options;
      // this.tagSelection.value = selection;
  }

  _onAppReady () {
    this._hydrateTagsAndRiminerFromIndexDB();
    
  }

  _hydrateTagsAndRiminerFromIndexDB() {
    this.tagSelection.loadTagsForNewPhrases();
    this.reminderText._getDraftReminderFromIndexDB();
    // ✅ Emit event instead of calling API directly
    console.log(`dispatech Event tags-requested`);    
    // this.dispatchEvent(new CustomEvent('tags-requested', {
    //   detail: { origin: this },
    //   bubbles: true,
    //   composed: true
    // }));    
  }

  // _onTagDeleted(e) {
  //   this.dispatchEvent(new CustomEvent('tag-deleted', {
  //     detail: { value: e.detail.value, options: e.detail.options, origin: this },
  //     bubbles: true,
  //     composed: true
  //   }));
  // }

  // _onTagsSelected(e) {
  //   this.dispatchEvent(new CustomEvent('tags-selected', {
  //     detail: { value: e.detail.value, origin: this },
  //     bubbles: true,
  //     composed: true
  //   }));
  // }

  // _onTagCreated(e) {
  //   this.dispatchEvent(new CustomEvent('tag-created', {
  //     detail: { value: e.detail.value, options: e.detail.options, origin: this },
  //     bubbles: true,
  //     composed: true
  //   }));
  // }

}

customElements.define('new-phrase-tab', NewPhraseTab);
