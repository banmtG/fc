import  '../smart/extended-smart-table/extended-smart-table.js';

import { confirmDialog } from '../../core/confirmDialog.js';
 import "./a-phrase-mobile-editor.js";

import './tag-module.js';
import './reminder-module.js';
import { mapTableData, formatTimestamp, StatusColorData, oldDataBgColor, aPhraseNormalise_NewPhraseTab } from '../smart/smart-table/utils/mapTableData.js';
import { NotificationManagerInstance } from './../../core/notification-manager.js';
// import Database from './../../core/database.js';

const cssUrl = new URL("./fc-phrase-list-editor.css", import.meta.url);

// Define a template once
const template = document.createElement("template");
/*  */
template.innerHTML = `
  <link rel="stylesheet" href="${cssUrl}">

  <div class="main-container" id="main"> 

  <section class="panel panel-primary" id="primary"> 
    <div class="top-panel">
      <div class="header">Phrase List Editor</div>
    </div>
    <extended-smart-table id="extTbl" search="true" pagination="10,20,50,100,all"></extended-smart-table>
    <sl-button-group label="Alignment" class="smartDragdrop_buttons icon_button">
      <sl-tooltip content="Edit"><sl-button class="focusable" size="medium" id="editBtn">✏️</sl-button></sl-tooltip>   
      <sl-tooltip content="Delete"><sl-button class="focusable" size="medium" id="deleteBtn">🗑</sl-button></sl-tooltip>   
    </sl-button-group>

    <div id="organizingHeader">
    <span>Reminder / Tags Editor</span>   
    </div>    
    <div id="organizingBody">
      <fc-reminder-module size="medium" sync-channel="screen-draft" id="reminderText" placeholder="Reminder text. E.g. Heroes SS3 Eps1!" min-chars="0"></fc-reminder-module> 
      <fc-tag-module sync-channel="screen-tags" size="medium" id="tagSelection" max-height="200px" allow-delete confirm-delete></fc-tag-module>
    </div>



    <div class="bottom-panel">
      <sl-tooltip content="Save"><sl-button class="focusable" size="large" id="saveBtn">💾 Save Change</sl-button></sl-tooltip>   
      <sl-tooltip content="Discard"><sl-button class="focusable" size="large" id="discardBtn">🚮 Discard Change</sl-button></sl-tooltip> 
      <sl-tooltip content="Highlight"><sl-button class="focusable" size="large" id="moveHighlightBtn">🚮 Move Highlight</sl-button></sl-tooltip>
    </div>
  </section>

  <section class="panel panel-secondary hide" id="secondary"> 
    <div class="top-panel">
      <div class="header">A Phrase Editor</div>
      <sl-button id="closeDetail" size="small" class="closeDetail">⬅️ Back Lo List</sl-button>
    </div>
    <div class="middle-panel">
    <a-phrase-mobile-editor></a-phrase-mobile-editor>
    </div>
    <div class="bottom-panel">
     <div id="carousel"></div>
    </div>
     
  </section>
  <div class="closeX">X</div>
</div>
     
`;

class FCPhraseListEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });

    // AbortController for cleanup
    this._abort = new AbortController();
    const { signal } = this._abort;
    const sR = this.shadowRoot;
    // Clone template content into shadow DOM
    sR.appendChild(template.content.cloneNode(true));

    this._main = sR.getElementById("main");  

    this._primary = sR.getElementById("primary");  
    this._secondary = sR.getElementById("secondary");  
    this.editBtn = sR.getElementById("editBtn");  
    this._closeDetail = sR.getElementById("closeDetail");  

    this.saveBtn = sR.getElementById("saveBtn");  
    this._deleteBtn = sR.querySelector('#deleteBtn');

    this.moveHighlightBtn = sR.querySelector('#moveHighlightBtn');


    this._organizingBody = sR.querySelector('#organizingBody');

    this.tagSelection = sR.querySelector('#tagSelection');
    this.reminderText = sR.querySelector('#reminderText');


    this.saveBtn.addEventListener('click', ()=>this._handleSave(), { signal });

    this.editBtn.addEventListener('click', ()=>this._handleOpen(), { signal });
  
    this._closeDetail.addEventListener('click', ()=>this._handleCloseDetail(), { signal });

    this.moveHighlightBtn.addEventListener('click', ()=>this._moveHighlight(), { signal });

    this._smartTable = sR.getElementById("extTbl");  

    this._smartTable.addEventListener('rows-sorted', (e)=>this._rowSortedHandler(e), { signal });
    
    this._editor = sR.querySelector('a-phrase-mobile-editor');
    
    
    this._editor.addEventListener('check-change', (e)=>this._handleCheckChange(e), { signal });
   
    // this.tagSelection.loadTagsForNewPhrases();

    // this.render();

    this._carousel = sR.getElementById("carousel"); 
    this._carousel.addEventListener('click',(e)=>this._carouselClick(e), { signal });
  }

  _handleCheckChange(e) {    
    console.log(e.detail);
    const item = e.detail;
    this._updateTableWithNewPhrase(item.phraseID,item);
    // const filteredData = this._smartTable.getFilteredData();
    // this._buildCarousel(filteredData);
    this._changeCarouselItem(item);
  }

  _rowSortedHandler(e) {
    // console.log(e.detail);
    // const currentPageRows = this._smartTable.getPageData();
    // console.log(currentPageRows);
    const filteredData = this._smartTable.getFilteredData();
    console.log(filteredData);
    this._buildCarousel(filteredData);
  }

  _moveHighlight() {      
    // const result = this._smartTable.selectAndHighlight("phrase-01MAKRA9CB5GQJ0YEN5NMK7VX8", {
    //   select: true,
    //   multi: false,
    //   highlight: true,
    //   scrollIntoView: true,
    //   clearSearchIfNotFound: true
    // });
    // Get the slice of data currently displayed on that page
    const currentPageRows = this._smartTable.getPageData();
    console.log(currentPageRows);
    const pagination = this._smartTable.getPaginationInfo();
    console.log(pagination);
    const filteredData = this._smartTable.getFilteredData();
    console.log(filteredData);
    this._buildCarousel(filteredData);

  }

  _buildCarousel(phrases) {
    if (phrases.length<0) return;
    this._carousel.innerHTML = "";
    phrases.forEach(phrase=> {
      const item = document.createElement('span');
      item.innerHTML = phrase.phrase;
      item.dataset.phraseID = phrase.phraseID;
      item.style.background = phrase.statusBgColor.bgColor;
      item.style.color = phrase.statusBgColor.color;
      item.classList.add('caroursel_item');      
      this._carousel.appendChild(item);
    })    
  }

  _changeCarouselItem(item) { 
    const element = Array.from(this._carousel.childNodes).find(ele=> ele.dataset.phraseID === item.phraseID);
        console.log(element);
    const filteredData = this._smartTable.getFilteredData();
    console.log(filteredData);
    const rowsData = filteredData.find(r=> r.phraseID === item.phraseID);
    element.innerHTML = rowsData.phrase;
    element.style.background = rowsData.statusBgColor.bgColor;
    element.style.color = rowsData.statusBgColor.color;
  }

  _carouselClick(e) {
    if (!e.target.dataset) return;
    const selectedID = e.target.dataset.phraseID;
    const target = e.target;
    this._carousel.childNodes.forEach(ele=> ele.classList.remove('select'));
    target.classList.add('select');  
    this._editedItemID = selectedID;
    const selectedPhrases = this._data.filter(phrase =>  this._editedItemID === phrase.phraseID); 
    if (selectedPhrases.length<0) return;      
    this._editor.setData = selectedPhrases[0]; 
  }

  _handleOpen() {
    const selectedIDs = this._smartTable.getSelected(); 
    if (!selectedIDs || selectedIDs.length === 0) return;  
    const selectedPhrases = this._data.filter(phrase=>selectedIDs.includes(phrase.phraseID));
    this._editor.setData = selectedPhrases[0];
    this._secondary.classList.remove("hide");    
    this._primary.classList.add("hide");    
    this._setHighlightAndScrollToCarousel(selectedPhrases[0].phraseID);    
  }

  _handleCloseDetail() {
    this._secondary.classList.add("hide");
    this._primary.classList.remove("hide");  
    console.log(this._editedItemID);
    this._smartTable.selectAndHighlightInPlace(this._editedItemID);
  }

  disconnectedCallback() {
     this._abort.abort();
  }

  open(data) {
    const { signal } = this._abort;
    this._data = data;
    this._hydrateTable();
    requestAnimationFrame(() => {   
      if (this._smart_dialog) { 
        this._smart_dialog.style.display = "block";
        this._smartTable.focus();
      }
    });
    // this.tagSelection.loadTagsForNewPhrases();
    // tagMod2.loadTagsForMultiplePhrases(phrases);

    this.reminderText.addEventListener('reminder-activity-changed', (e) => this._handleReminderChange(e), { signal });
    this._deleteBtn.addEventListener('click', () => this._handleDelete(), { signal });
    this._smartTable.addEventListener('row-selected',(e) => this._handleESTHighlightChange(e), { signal });
  }

  _handleSave() {    
    const selectedIDs = this._smartTable.getSelected();  
    if (!selectedIDs || selectedIDs.length === 0) return; 
    const selectedPhrases = this._data.filter(phrase=>selectedIDs.includes(phrase.phraseID)); 
    console.log(selectedPhrases[0]);
    this._updateTableWithNewPhrase(selectedIDs[0],selectedPhrases[0] );
  }
   

  async _hydrateTable() {
    this._smartTable.data = [];
    this._smartTable._runPipeline();
    // this.showWorkingSpinner();
    // console.log(this._data);
    // this._smartTable.data = await mapTableSoundData(this._entry.phraseID,this._entry.sound?.data);
        // Host prepares raw data (no mapTableData here)
    this._smartTable.data = mapTableData(this._data);
    // console.log(this._smartTable.data);
    // this.hideWorkingSpinner();   
    // console.log(this._smartTable.data);
    // Pass down columns
    this._smartTable.setColumns([ 
     // Pass down columns
    {
    key: "order",
    label: "No",
    interactive: false,
    width_set: { value: "auto", resizable: false },  
    render: (val, obj) => {
      const span = document.createElement("span");
      span.textContent = val;
      // defer until after append
      // console.log(obj);
      setTimeout(() => {
        if (span.parentNode) {
          span.parentNode.style.justifyContent = "center";
          if (obj.orderBgcolor) {
            span.parentNode.style.backgroundColor = obj.orderBgcolor.bgColor;
            span.parentNode.style.color = obj.orderBgcolor.color;
          }
        }
      });
      return span;
    }
  },
  {
    key: "phrase",
    label: "Phrase",
    width_set: {
      value: "4fr",      // fit content width
      min: "100px",
      resizable: true     // allow drag resizing
    }
  },
  {
    key: "status",
    label: "S",
    width_set: {
      value: "25px",      // fit content width
      resizable: false     // allow drag resizing
    },
    render: (val, obj) => {
      const div = document.createElement("div");      
      div.style.width = "100%;"
      div.style.height = "100%;"
      // defer until after append
      setTimeout(() => {
        if (div.parentNode) {
          div.parentNode.style.backgroundColor = obj.statusBgColor.bgColor;
          div.parentNode.style.color = obj.statusBgColor.color;
        }
      });
      return div;
    }
  },

]);  
   
    this._smartTable.setConfig({
      sortKey: "status",
      sortDir: "desc",
      pageSize: "all",
      tableMaxHeight: "45vh",
      idKey : "phraseID",
      allowDeleteKey : true
    })

    const filteredData = this._smartTable.getFilteredData();
    this._buildCarousel(filteredData);
    this._smartTable.selectAndHighlightInPlace(filteredData[0].phraseID);

    const selectedPhrases = this._data.filter(phrase=>filteredData[0].phraseID.includes(phrase.phraseID)); 
    this._editor.setData =  selectedPhrases[0]; 
  
   
    // console.log(filteredData);  
  }

  _updateTableWithNewPhrase(targetID, phraseObj) {
    console.log(aPhraseNormalise_NewPhraseTab(phraseObj) );
    this._smartTable._updateRowData(targetID, { 
      ...aPhraseNormalise_NewPhraseTab(phraseObj)  
    });      
    this._smartTable.updateRowUI(targetID);
    // console.log(changeOrder);
  }

  connectedCallback() {
    const { signal } = this._abort;
    this._container = this.shadowRoot.querySelector('.main-container');

  }
  
  disconnectedCallback() {
    this._abort.abort();
    // Destroy Sortable instance if you keep a reference 
   
    // Null out references 
    // this._smartTable = null; 
    // this._tableBody = null; 
    // this._suggestedConnectPhrasesDiv = null;
  }

  async _handleDelete() {
    const selectedIDs = this._smartTable.getSelected();  
    if (!selectedIDs || selectedIDs.length === 0) return;  
    console.log(selectedIDs);
    const msg = selectedIDs.length === 1
      ? "Are you sure to delete this row?"
      : `Are you sure to delete these ${selectedIDs.length} rows?`;
      
    const confirmed = await confirmDialog.show("⛔ Confirmation", msg);
    if (!confirmed) return;
    
    this._smartTable._handleRowDelete(selectedIDs);
    // selectedIDs.forEach(id => {
    //   this._stagedBlobs.delete(id);
    // });
    this.notifySuccess(`${selectedIDs.length} row(s) removed.`);
    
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

  async _handleReminderChange(e) {
    const selectedIDs = this._smartTable.getSelected();  
    if (!selectedIDs || selectedIDs.length === 0) return;  
    console.log(selectedIDs);
    console.log(e.detail);
    const selectedPhrases = this._data.filter(phrase=>selectedIDs.includes(phrase.phraseID)); 
    console.log(selectedPhrases);    
    selectedPhrases.forEach(phrase => {
      phrase.reminder_text = this.reminderText.value;
    });
    await this.reminderText._saveReminderToDB();

  }

  _handleESTHighlightChange(e) {
    const selectedIDs = this._smartTable.getSelected();  
    if (!selectedIDs || selectedIDs.length === 0) return;  
    // console.log(selectedIDs);
    // console.log(this._data);
    const selectedPhrases = this._data.filter(phrase=>selectedIDs.includes(phrase.phraseID)); 
    // console.log(selectedPhrases);
    const commonReminder = this._allStringsEqual(selectedPhrases.map(phrase=>phrase.reminder_text))? selectedPhrases[0].reminder_text : "";
    // console.log(commonReminder);
    this.reminderText.setValue(commonReminder);
    this.tagSelection.loadTagsForMultiplePhrases(selectedPhrases);
    // selectedIDs.forEach(phrase=> { if
    //     console.log(phrase.reminderText);
    // });
    if (selectedPhrases.length>0) 
    {        
      this._editedItemID = selectedPhrases[0].phraseID;
      this._editor.setData = selectedPhrases[0];  
    }

  }

  _setHighlightAndScrollToCarousel(phraseID) {    
    const item = this._carousel.querySelector(`[data-phrase-i-d="${phraseID}"]`);
    if (!item) return;
    this._carousel.childNodes.forEach(ele=> ele.classList.remove('select'));
    item.classList.add('select');
    item.scrollIntoView({ behavior: "smooth", block: "center" });
    // console.log(item);
}

  _allStringsEqual(strings) {
    console.log(strings);
  if (strings.length === 0) return true;
  return strings.every((s) => s === strings[0]);
}

}

customElements.define('fc-phrase-list-editor', FCPhraseListEditor);

