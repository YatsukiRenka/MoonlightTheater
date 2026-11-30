import {rowsFor, rowFor as describeRow, rowPromptOmitted, pool, materialChoices, availableSelection, generate, validate, promptValue, renderPrompt, withBuiltInJapanese} from './engine.mjs';
import {icon, glyph} from './icons.mjs';
import {initializeImages} from './images.mjs';
import {manualTextLimit, resolveManualMaterial} from './manual-materials.mjs';
import {exportDesignLibrary, importDesignLibrary, validateLibraryWeights} from './design-library.mjs';
import {mountLibraryPage} from './library-page.mjs';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createCloudHistory} from './cloud-history.mjs';
import {readHistoryLimits} from './history-limits.mjs';
import {feedbackForImageResult, feedbackForTarget, hasGeneratedPrompt, imageRatingOwner, makePromptBackup, mergePromptBackup, retainImageRatingOwners, saveImageResultFeedback, trimPromptHistory, withFeedbackForTarget} from './prompt-history.mjs';
import {filterPromptHistory, findImageRating, findImageRatings, promptHistorySearchText, renderPromptHistory} from './history-page.mjs';
import {watchIndicator} from './moving-indicator.mjs';
import {setupDrawer} from './drawer.mjs';
import {mountToasts} from './toasts.mjs';
import {onWebLocksUnavailable} from './storage-locks.mjs';
import {startBootCurtain} from './boot-controller.mjs';
import {mountInstrument,phaseLitPath,phaseOf} from './instrument.mjs';
import {createPointerReadingState} from './pointer-reading.mjs';
import {initializeImageDrawer} from './image-drawer.mjs';
import {mountSky} from './sky.mjs';
import {COMPACT_QUERY, promptFocusDestination, studioPromptState} from './studio-layout.mjs';
import {tritone} from './moon-surface.mjs';
import {setupAboutDialog, setupPageNavigation} from './masthead.mjs';
import {describeRecentCast, drawWithSimilarity, formatSeed, formatShare, hasRerollCandidate, matchesBuiltInText, phraseRange, releaseCastLocks, replaySavedCast,
 seedRollBlock, seedRollState, seededPreset, supersededPromptEdit, weightShare} from './ephemeris.mjs';
import {archiveLockedLibraryValues,canRollCast,captureCast,castChange,castLocksChanged,createCastSession,createPromptGeneration,isArchivedLockedValue,isCastSlotLocked,missingLockedValues,restoreCapturedCast,restoreHistoricalStyle,setCastLock,undoShortcut,withArchivedManualMaterials} from './cast-session.mjs';
import {mountCastEditor} from './cast-editor.mjs';
import {t, lang, materialText, onLanguageChange} from './i18n.mjs';
import {dictionary} from './i18n-dict.mjs';
import {localizeAppError} from './app-errors.mjs';
import {setLiveRegionText} from './live-region.mjs';
import {applyPromptDrafts,createPromptDrafts} from './prompt-drafts.mjs';
import {onImageHistoryEviction} from './image-history.mjs';
import {createModelRevisionWriter, mergeCommittedModels, mergeModelChanges, mutateModelRevision, readStoredModel, sameStoredModel, writeModelRevision} from './model-persistence.mjs';
// Draws every native select in the dialogs and the image studio as a listbox.
import './fancy-select.mjs';
const bootCurtain=startBootCurtain();
const $=id=>document.getElementById(id),storage='yue-atelier-v1',base=validate(await (await fetch('./profile.json')).json());
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const label=(key,profile=characterProfile())=>{
 const row=describeRow(profile,key);
 return row?t(row.label):'';
};
const colors={strawberry:['#fff3e0','#f2a9c6','#9b3557'],soda:['#afd6ea','#fff3de','#283d64'],lilac:['#cbb4de','#fffaee','#684d78'],mint:['#bde2cd','#fff8e9','#ebd993'],ink_rose:['#2e2935','#c77e9b','#fff5de'],porcelain:['#faf5e4','#39363f','#c9af73'],apricot:['#f5e5a7','#f5c2a1','#afcbdf'],navy:['#343e5e','#dedee0','#b58567'],black_red:['#302d34','#f2efeb','#c64a47'],pearl:['#faf4ec','#cfc2df','#dbc89e'],pop_coral:['#f18e7c','#b6d8e7','#404050'],forest:['#7bb9af','#f5e6c9','#60493e']};
let model,storedModel;try{model=JSON.parse(localStorage.getItem(storage));if(model?.schemaVersion===1)storedModel=structuredClone(model)}catch{}
if(!model||model.schemaVersion!==1)model={schemaVersion:1,profiles:{initial:base},active:'initial',prefs:{branch:'',style:base.settings.defaultStyle,exploration:base.settings.exploration},history:[],current:null,locks:[]};
model.manualMaterials ??= {};
model.imageRatingOwners ??= {};
model.library ??= model.active;
model.active = model.current?.profileId ?? model.library;
validate(model.profiles[model.library]);
const pref=model.prefs;
let scheduledModel=structuredClone(storedModel??{});
const modelWriterId=crypto.randomUUID(),modelLocks=globalThis.navigator?.locks;
function trimStoredHistory(state){
 const {promptCount}=readHistoryLimits();
 return state.history?.length>promptCount?trimPromptHistory(state,promptCount):{};
}
const modelWriter=createModelRevisionWriter(scheduledModel,(base,local)=>writeModelRevision({
 storage:localStorage,key:storage,base,local,locks:modelLocks,writerId:modelWriterId,afterMerge:trimStoredHistory,
}));
let modelWriteTail=Promise.resolve(),scheduledWriteVersion=0,writeVersion=0;
let modelChannel;
try{if(typeof BroadcastChannel==='function')modelChannel=new BroadcastChannel('moonlight-model:'+storage)}catch{}
let dialogOpener,dialogRender,dialogError,imageViews,restorePending,restoreTimer,currentPage='studio',pageShown=false;
const slotIds=(profile=characterProfile())=>rowsFor(profile,'studio').map(row=>row.id);
const leadSlotIds=(profile=characterProfile())=>rowsFor(profile,'studio').filter(row=>row.lead).map(row=>row.id);
const slotIdsForState=state=>rowsFor(state.profiles?.[state.current?.profileId]??state.profiles?.[state.library],'studio').map(row=>row.id);
const changedSlotIds=(previous,next)=>[...new Set([...slotIdsForState(previous),...slotIdsForState(next)])];
const newSeed=()=>crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const cur=()=>model.current,sel=()=>cur().selection;
// Branch and style keep their locks in the prefs, as before: a pinned branch (empty means auto), and a
// style that stays pinned unless pref.styleAuto is set. Every other lock is listed in model.locks.
if(model.locks.includes('branch')&&!pref.branch&&cur())pref.branch=cur().selection.branch;
const startupProfile=model.profiles[model.current?.profileId]??model.profiles[model.library];
model.locks=model.locks.filter(key=>!describeRow(startupProfile,key)?.preferenceLock);
const isLocked=k=>isCastSlotLocked(model,k);
const lockedKeys=()=>slotIds().filter(isLocked);
const castLockedKeys=()=>lockedKeys().filter(key=>describeRow(characterProfile(),key)?.kind!=='style');
const setLock=(key,locked)=>setCastLock(model,key,locked);
const castSession=createCastSession();
function manualFor(selection, manual=model.manualMaterials, profile=characterProfile()) {
 return withArchivedManualMaterials(manual,model.archivedManualMaterials,selection,slotIds(profile));
}
const notify=mountToasts($('toastStack'),{polite:$('toastPolite'),assertive:$('toastAssertive')});
onWebLocksUnavailable(()=>notify(()=>t('此环境无法安全地跨标签页保存，请只在一个标签页中修改。'),'warning'));
const notifyStorageFailure=()=>notify(()=>t('浏览器存储空间不足，当前修改仅在本页保留'),'error');
function applyStoredModel(next){
 for(const key of Object.keys(model))if(!Object.hasOwn(next,key))delete model[key];
 Object.assign(model,next);
 for(const key of Object.keys(pref))if(!Object.hasOwn(next.prefs??{},key))delete pref[key];
 Object.assign(pref,next.prefs??{});model.prefs=pref;
}
function storageFailure(){const dialog=$('dialog');if(dialog.open)dialog.addEventListener('close',notifyStorageFailure,{once:true});else notifyStorageFailure()}
function syncLockControls(){
 updateRows();
 instrument.locks(lockedKeys());
}
function enqueueModelWrite(previous,next,version){
 const write=modelWriteTail.then(async()=>{
  const saved=await modelWriter.write(previous,next);
  const local=structuredClone(model);
  applyStoredModel(mergeModelChanges(next,local,saved));
  if(castLocksChanged(changedSlotIds(local,model),local,model))syncLockControls();
  if(version===scheduledWriteVersion)scheduledModel=saved;
  modelChannel?.postMessage(saved);
  return saved;
 });
 const handled=write.catch(()=>{storageFailure();return null});
 modelWriteTail=handled.then(()=>undefined);
 return handled;
}
function queueCurrentModel(){
 const next=structuredClone(model),previous=scheduledModel,version=++writeVersion;
 scheduledWriteVersion=version;scheduledModel=next;
 return enqueueModelWrite(previous,next,version);
}
async function persist(){
 try{return Boolean(await queueCurrentModel())}catch{storageFailure();return false}
}
async function transactStoredModel(mutate){
 const beforeMutation=structuredClone(model);
 const version=++writeVersion;scheduledWriteVersion=version;
 const operation=modelWriteTail.then(async()=>{
  const transaction=await mutateModelRevision({storage:localStorage,key:storage,locks:modelLocks,writerId:modelWriterId,
   knownModel:modelWriter.committed,afterMerge:trimStoredHistory,mutate(latest){
    const rebased=modelWriter.rebase(latest),mutation=mutate(rebased);
    return !sameStoredModel(rebased,latest)&&mutation.commit===false?{...mutation,commit:true}:mutation;
   }});
  modelWriter.acknowledge(transaction.model);
  const local=structuredClone(model);
  applyStoredModel(mergeModelChanges(beforeMutation,local,transaction.model));
  if(castLocksChanged(changedSlotIds(local,model),local,model))syncLockControls();
  if(version===scheduledWriteVersion)scheduledModel=transaction.model;
  if(transaction.committed)modelChannel?.postMessage(transaction.model);
  return transaction.result;
 });
 const handled=operation.then(result=>({result}),error=>({error}));
 modelWriteTail=handled.then(()=>undefined);
 const outcome=await handled;
 if(outcome.error)throw outcome.error;
 return outcome.result;
}
function receiveStoredModel(incoming,previousValue){
 if(!incoming||incoming.schemaVersion!==1)return;
 const operation=modelWriteTail.then(async()=>{
  const local=structuredClone(model),persisted=modelWriter.committed;
  const latest=readStoredModel(localStorage,storage);
  if(latest.schemaVersion!==1)return;
  let previousModel;
  let previousMatches=false;
  if(previousValue){try{previousModel=JSON.parse(previousValue);previousMatches=sameStoredModel(previousModel,persisted)}catch{}}
  const eventCollision=previousModel?.schemaVersion===1
   &&previousModel.storageRevision===incoming.storageRevision
   &&previousModel.storageWriter&&incoming.storageWriter&&previousModel.storageWriter!==incoming.storageWriter;
  const incomingCollision=incoming.storageRevision===persisted.storageRevision
   &&incoming.storageWriter&&persisted.storageWriter&&incoming.storageWriter!==persisted.storageWriter;
  const latestCollision=latest.storageRevision===persisted.storageRevision
   &&latest.storageWriter&&persisted.storageWriter&&latest.storageWriter!==persisted.storageWriter;
  const observedOverwrite=previousMatches&&incomingCollision;
  const sameRevisionRace=latestCollision||incomingCollision&&latest.storageRevision===incoming.storageRevision;
  const confirmedCollision=eventCollision||observedOverwrite||sameRevisionRace;
  const union=eventCollision
   ?mergeCommittedModels(latest,mergeCommittedModels(previousModel,incoming,{combineConcurrent:true}),{combineConcurrent:true})
   :confirmedCollision&&incomingCollision
   ?mergeCommittedModels(latest,mergeCommittedModels(persisted,incoming,{combineConcurrent:true}),{combineConcurrent:true})
   :mergeCommittedModels(latest,persisted,{combineConcurrent:latestCollision});
  const beforeCurrent=local.current;
  const beforeLibrary=local.library,beforeProfile=local.profiles?.[local.library];
  const merged=mergeModelChanges(persisted,local,union);
  const rebased=confirmedCollision?{...merged,...trimPromptHistory(merged,readHistoryLimits().promptCount)}:merged;
  applyStoredModel(rebased);
  const externalCurrent=rebased.current;
  const mergeVersion=writeVersion;
  const saved=sameStoredModel(rebased,latest)?latest:await writeModelRevision({storage:localStorage,key:storage,base:latest,local:rebased,locks:modelLocks,writerId:modelWriterId,
   afterMerge:trimStoredHistory});
  modelWriter.acknowledge(saved);
  applyStoredModel(mergeModelChanges(rebased,structuredClone(model),saved));
  if(writeVersion===mergeVersion)scheduledModel=saved;
  if(!sameStoredModel(saved,latest))modelChannel?.postMessage(saved);
  const currentChanged=!sameStoredModel(beforeCurrent,externalCurrent);
  const instrumentChanged=beforeCurrent?.seed!==externalCurrent?.seed
   ||beforeCurrent?.selection?.palette!==externalCurrent?.selection?.palette;
  const libraryChanged=beforeLibrary!==model.library||!sameStoredModel(beforeProfile,model.profiles?.[model.library])
   ||!sameStoredModel(local.manualMaterials,model.manualMaterials)||!sameStoredModel(local.prefs,model.prefs);
  const locksChanged=castLocksChanged(changedSlotIds(local,model),local,model);
  const historyChanged=!sameStoredModel(local.history,model.history)||!sameStoredModel(local.imageRatingOwners,model.imageRatingOwners);
  if(currentChanged&&model.current?.id===externalCurrent?.id){
   const castChanged=beforeCurrent?.id!==externalCurrent?.id;
   if(castChanged){castEditor?.close({restoreFocus:true});promptUndo=null;rateUndo=null;clearEditReceipt()}
   if(castChanged||hasGeneratedPrompt(beforeCurrent)!==hasGeneratedPrompt(cur()))resetPromptZone();
   draw(castChanged?'restore':'none');
   if(!castChanged&&instrumentChanged)instrument.cast({seed:cur().seed,colors:named(colors,sel().palette)||[],kind:'restore'});
  }else if(libraryChanged||locksChanged){
   syncLockControls();
  }
  if(libraryChanged){
   if(currentPage==='library')libraryPage.refresh();
   else libraryPage.refreshIndex();
  }
  if(currentPage==='history'&&historyChanged)refreshHistory();
 });
 const handled=operation.catch(()=>storageFailure());
 modelWriteTail=handled.then(()=>undefined);
}
window.addEventListener('storage',event=>{if(event.key===storage&&event.newValue)try{receiveStoredModel(JSON.parse(event.newValue),event.oldValue)}catch{}});
modelChannel?.addEventListener('message',event=>receiveStoredModel(event.data));
function saveCurrent(){
 const i=hasGeneratedPrompt(cur())?model.history.findIndex(e=>e.id===cur().id):-1;
 if(i>=0)model.history[i]=cur();
 return persist();
}
const promptDrafts=createPromptDrafts(drafts=>{
 applyPromptDrafts(model,drafts);
 return transactStoredModel(latest=>{
  const changed=applyPromptDrafts(latest,drafts);
  return {model:latest,result:true,commit:changed};
 }).catch(()=>{storageFailure();return false});
});
promptDrafts.recover((castId,language)=>{
 const record=cur()?.id===castId?cur():model.history.find(entry=>entry.id===castId);
 return hasGeneratedPrompt(record)?(record.editTimes?.[language]??record.time):null;
});
function profileId(){return 'profile-'+newSeed()}
const localizedProfiles=new WeakMap();
function localizedProfile(profile){
 if(profile===base)return base;
 if(!localizedProfiles.has(profile))localizedProfiles.set(profile,withBuiltInJapanese(profile,base));
 return localizedProfiles.get(profile);
}
const libraryProfile=()=>localizedProfile(model.profiles[model.library]);
const storedProfile=record=>localizedProfile(model.profiles[record?.profileId]??model.profiles[model.library]);
const characterProfile=()=>storedProfile(cur());
function generatedPrompt(record,language){
 const profile=storedProfile(record);
 return record.prompt[language]??renderPrompt(profile,record.selection,language,manualFor(record.selection,model.manualMaterials,profile));
}
async function generateCastPrompt(record){
 return Object.fromEntries(['zh','en','ja'].map(language=>[language,generatedPrompt(record,language)]));
}
function storeLibrary(profile){
 model.library=profileId();model.profiles[model.library]=profile;
}
function pruneProfiles(){
 const used=new Set([model.library,...[cur(),...model.history].flatMap(entry=>[entry?.profileId,entry?.parentCast?.profileId])]);
 for(const id of Object.keys(model.profiles))if(!used.has(id))delete model.profiles[id];
}
function saveLibrary(profile){
 archiveLockedLibraryValues(model,profile,[model.profiles[cur()?.profileId],model.profiles[model.library]],slotIds(characterProfile()));
 storeLibrary(profile);pruneProfiles();
 const saved=persist();
 updateRows();libraryPage.refreshIndex();
 return saved;
}
function fixed(){
 const s=cur()?.selection||{};
 const f=Object.fromEntries(model.locks.filter(key=>Object.hasOwn(s,key)).map(key=>[key,s[key]]));
 if(pref.branch)f.branch=pref.branch;
 if(!pref.styleAuto)f.style=pref.style;
 return f;
}
// kind: 'cast' for a new cast, 'edit' for a changed slot.
function commit(seed,result,kind='cast',key,{lock=false}={}){
 const previous=cur(),profileId=result.profileId??model.library,profile=localizedProfile(model.profiles[profileId]);
 const s=result.selection,manual=manualFor(s,model.manualMaterials,profile);
 const localized=Object.fromEntries(['zh','en','ja'].map(language=>[language,renderPrompt(profile,s,language,manual)]));
 const editing=kind==='edit';
 const pending=promptUndo?.language===lang?promptUndo.value:null;
 const undo=editing&&hasGeneratedPrompt(previous)?supersededPromptEdit(previous,localized,lang,pending):null;
 promptUndo=undo===null?null:{language:lang,value:undo};
 model.active=profileId;
 Object.assign(model,castChange(model,{id:crypto.randomUUID(),time:Date.now(),seed,algorithmVersion:1,profileVersion:profile.profileVersion,
  profileId,selection:{...s},prompt:localized,edits:{},language:lang},editing));
 if(lock)setLock(key,true);
 Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
 showPromptGenerationError(null);
 if(!editing){
  castSession.rememberDraw(s);
  similar=Boolean(result.similarityWarning);
  setPromptZone(false);
 }
 const saved=persist();draw(kind,key?[key]:undefined);
 if(kind==='cast')announceCast();
 return saved;
}
function make(kind){
 const replaying=kind==='replay',seed=replaying?$('seed').value.trim():newSeed();
 if(!seed)throw Error(t('请先输入随机种子'));
 const selected=fixed();
 if(replaying){
  const restored=replaySavedCast(seed,cur(),model.history,model.profiles,selected);
  if(restored){
   rememberCast('roll');
   model.current=restored;model.active=restored.profileId;
   similar=false;promptUndo=null;
   resetPromptZone();
   saveCurrent();
   draw('cast');
   announceCast();
   return;
  }
 }
 const profile=libraryProfile();
 archiveLockedLibraryValues(model,profile,[model.profiles[cur()?.profileId],model.profiles[model.library]],slotIds(characterProfile()));
 const manual=manualFor(selected,model.manualMaterials,profile),f=availableSelection(profile,selected,manual);
 const unavailableLocks=missingLockedValues(model,selected,f,characterProfile());
 if(unavailableLocks.length){
  notify(()=>t('请先解锁{label}',{label:unavailableLocks.map(key=>label(key,characterProfile())).join(t('、'))}),'warning');
  return;
 }
 for(const row of rowsFor(profile,'draw')){
  if(!row.defaultSetting||Object.hasOwn(f,row.id)||row.kind==='style'&&!pref.styleAuto)continue;
  f[row.id]=seededPreset(profile,row.id,seed);
 }
 const options={fixed:f,manual,exploration:pref.exploration};
 const result=drawWithSimilarity(profile,seed,options,model.history,castSession.drawHistory());
 rememberCast('roll');
 if(!f.branch)pref.branch='';
 pref.style=result.selection.style;
 commit(seed,result);
}
function slotSelection(k,value,manual){
 const selected={...sel()};
 delete selected[k];
 if(k==='palette'&&!manualFor({palette:value},manual,libraryProfile()).palette?.some(entry=>entry.id===value)){
  for(const row of rowsFor(libraryProfile(),'studio')){
   if(row.kind==='color'&&row.source==='palette'&&!model.locks.includes(row.id))delete selected[row.id];
  }
 }
 return selected;
}
function setSlot(k,value,random=false,manual=model.manualMaterials,message='',archivedEntry){
 if(random&&isLocked(k))throw Error(t('请先解锁{label}',{label:label(k)}));
 if(!random&&value===sel()[k]&&manual===model.manualMaterials){
  if(isLocked(k))return;
  rememberCast('edit');
  setLock(k,true);persist();draw('edit',[k]);
  showEditReceipt(k,true,message);
  return;
 }
 const profile=libraryProfile(),s=sel(),selected=slotSelection(k,value,manual);
 archiveLockedLibraryValues(model,profile,[model.profiles[cur()?.profileId],model.profiles[model.library]],slotIds(characterProfile()));
 if(!random)selected[k]=value;
 const effectiveManual=manualFor(selected,manual,profile),f=availableSelection(profile,selected,effectiveManual);
 const unavailableLocks=missingLockedValues(model,selected,f,characterProfile());
 if(unavailableLocks.length)throw Error(t('请先解锁{label}',{label:unavailableLocks.map(key=>label(key,characterProfile())).join(t('、'))}));
 if(!random&&!Object.hasOwn(f,k))throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(k)}));
 const result=generate(profile,newSeed(),{fixed:f,manual:effectiveManual,exploration:pref.exploration,exclude:random?{[k]:s[k]}:{}});
 const replaced=slotIds(profile).filter(key=>Object.hasOwn(selected,key)&&!Object.hasOwn(f,key));
 rememberCast(random?'reroll':'edit');
 model.manualMaterials=manual;
 if(archivedEntry)(model.archivedManualMaterials??=Object.create(null))[archivedEntry.id]=archivedEntry;
 if(describeRow(profile,k)?.kind==='style'&&random)pref.style=result.selection[k];
 // The catalogue number stays: an edited slot is a variant of the same cast.
 const saved=commit(cur().seed,result,'edit',k,{lock:!random});
 if(random)announce(t('已重抽{label}：{value}',{label:label(k),value:short(k,sel())}));
 else {
  const castId=cur().id;
  showEditReceipt(k,true);
  if(message)void saved.then(ok=>{if(ok&&cur().id===castId&&editReceipt?.key===k)showEditReceipt(k,true,message)});
 }
 if(replaced.length)notify(()=>t('当前设计库的素材有变化，已一并重抽「{labels}」。',{labels:replaced.map(key=>label(key,profile)).join(t('、'))}));
}
function choicesFor(k,s,profile=characterProfile(),manual=manualFor(s,model.manualMaterials,profile)){return materialChoices(profile,k,s,manual)}
function labelFor(k,s,profile=characterProfile(),manual){return materialText(choicesFor(k,s,profile,manual).find(e=>e.id===s[k]))||t('无')}
const named=(dict,id)=>Object.hasOwn(dict,id)?dict[id]:undefined;
function short(k,s,profile=characterProfile(),manual){
 const id=s[k];
 const names=describeRow(profile,k)?.shortNames;
 const name=names&&named(names,id);
 const entry=choicesFor(k,s,profile,manual).find(choice=>choice.id===id);
 if(name&&matchesBuiltInText(entry,pool(base,k,s)?.find(choice=>choice.id===id)))return t(name);
 return materialText(entry)||t('无');
}
const swatches=id=>'<span class="swatches">'+(named(colors,id)||[]).map(color=>'<span class="swatch" style="background:'+color+'"></span>').join('')+'</span>';

// ---------- Studio: the instrument and the ephemeris ----------
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
let instrument,shownSelection=null,similar=false,reading=null,rateUndo=null,
 copyTimer,promptUndo=null,promptGenerationError=null,castEditor=null,editReceipt=null,editReceiptTimer;
function announce(message){
 setLiveRegionText($('castStatus'),message,{repeat:true});
}
function announceCast(){
 const s=sel(),[first,second,third]=leadSlotIds(characterProfile()).slice(0,3).map(key=>short(key,s));
 announce(t('新角色 {number}：{first}、{second}、{third}',{number:catalogueNumber(cur()),first,second,third}));
}
function rememberCast(change){
 promptDrafts.flush();
 clearEditReceipt();
 if(cur())castSession.remember(change,{...captureCast(model),similar,promptUndo});
}
function clearEditReceipt(){
 clearTimeout(editReceiptTimer);
 if(!editReceipt)return;
 const row=$('slot-value-'+editReceipt.key)?.closest('tr');
 if(row){
  const feedback=row.querySelector('.edit-feedback');
  if(feedback.contains(document.activeElement))row.querySelector('.val').focus({preventScroll:true});
  feedback.hidden=true;
  row.querySelector('.odds-value').hidden=false;
 }
 editReceipt=null;
}
function updateEditReceipt(row){
 const feedback=row.querySelector('.edit-feedback');
 feedback.hidden=editReceipt?.key!==row.dataset.key;
 row.querySelector('.odds-value').hidden=!feedback.hidden;
 if(!feedback.hidden){
  feedback.firstElementChild.textContent=t(editReceipt.locked?'已锁定':'已解锁');
  feedback.lastElementChild.textContent=t('撤销');
 }
}
function showEditReceipt(key,locked,message){
 clearTimeout(editReceiptTimer);
 editReceipt={key,locked};
 const row=$('slot-value-'+key)?.closest('tr');
 if(row)updateEditReceipt(row);
 editReceiptTimer=setTimeout(clearEditReceipt,6000);
 const status=t(locked?'已锁定{label}':'已解锁{label}',{label:label(key)});
 announce(message?`${message} · ${status}`:status);
}
function restoreSessionCast(index){
 const snapshot=castSession.restore(index);
 if(!snapshot)return;
 promptDrafts.flush();
 castEditor?.close({restoreFocus:true});
 clearEditReceipt();
 const previous=cur(),previousProfile=storedProfile(previous),previousText=new Map(
  slotIds(previousProfile).map(key=>[key,short(key,previous.selection,previousProfile)])
 );
 restoreCapturedCast(model,snapshot);
 similar=snapshot.similar;promptUndo=snapshot.promptUndo;
 resetPromptZone();
 const profile=characterProfile();
 const changed=slotIds(profile).filter(key=>!Object.is(previous.selection[key],sel()[key])
  ||previousText.get(key)!==short(key,sel(),profile));
 saveCurrent();
 draw('restore',changed);
 announce(t('已恢复角色 {number}',{number:catalogueNumber(cur())}));
}
// Restart a one-shot CSS animation; under reduced motion the change is simply shown. Each element keeps
// one end handler, so animations cut short by the next roll leave no listeners behind.
const endings=new WeakMap();
function replay(element,className){
 if(reduced())return;
 element.classList.remove(className);void element.offsetWidth;
 element.classList.add(className);
 element.removeEventListener('animationend',endings.get(element));
 const end=event=>{
  if(event.animationName!==className)return;
  element.classList.remove(className);element.removeEventListener('animationend',end);
 };
 endings.set(element,end);
 element.addEventListener('animationend',end);
}
const developments=new Map();
let developmentTiming;
function developmentStart(element){
 if(!developments.has(element))return;
 const {opacity,translate,filter}=getComputedStyle(element);
 return {opacity:Math.max(.35,Number(opacity)),translate,filter};
}
function develop(element,delay,from){
 const previous=developments.get(element);
 previous?.cancel();
 if(!developmentTiming){
  const tokens=getComputedStyle(document.documentElement);
  developmentTiming={duration:parseFloat(tokens.getPropertyValue('--t3')),easing:tokens.getPropertyValue('--ease').trim()};
 }
 const animation=element.animate([from??{opacity:.35,translate:'0 .25rem',filter:'blur(1px)'},{opacity:1,translate:'none',filter:'none'}],
  {...developmentTiming,delay:from?0:delay,fill:'backwards'});
 developments.set(element,animation);
 animation.addEventListener('finish',()=>{if(developments.get(element)===animation)developments.delete(element)},{once:true});
}
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',event=>{
 if(!event.matches)return;
 for(const animation of developments.values())animation.cancel();
 developments.clear();
});
function draw(kind,editedKeys=[]){
 const s=sel(),profile=characterProfile(),first=shownSelection===null,motion=first?'first':kind??'none';
 const changed=motion==='cast'?slotIds(profile).filter(k=>!Object.is(shownSelection[k],s[k])):editedKeys;
 if(['cast','edit','restore'].includes(kind))resetRating();
 if($('seedForm').hidden)$('seed').value=cur().seed;
 renderSeed(motion==='cast');
 const classValues=rowsFor(profile,'studio').filter(row=>row.classLine).map(row=>short(row.id,s,profile));
 $('classLine').replaceChildren(...classValues.flatMap((text,index)=>{
  const part=document.createElement('span');part.textContent=text;
  if(!index)return [part];
  const dot=document.createElement('span');dot.className='dot';dot.setAttribute('aria-hidden','true');dot.textContent='·';
  return [dot,part];
 }));
 updateRows(motion,changed,profile);
 renderRecentCasts();
 $('similarNote').hidden=!similar;
 renderCurrentPrompt(motion);
 if(motion!=='none')instrument.cast({seed:cur().seed,colors:named(colors,s.palette)||[],kind:motion});
 instrument.locks(lockedKeys());
 if(motion==='edit'||motion==='restore')changed.forEach(key=>instrument.ping(key));
 shownSelection={...s};
}
const catalogueNumber=record=>'Nº '+formatSeed(record.seed,record.variant);
function renderRecentCasts(){
 const strip=$('recentCasts'),focused=strip.contains(document.activeElement);
 const entries=castSession.recent(cur());
 strip.hidden=!entries.length;
 strip.replaceChildren(...entries.map(({record,index,current,snapshot})=>{
  const item=document.createElement('span'),trigger=document.createElement(current?'span':'button');
  const number=catalogueNumber(record);
  item.className='recent-cast';
  trigger.className='recent-cast-trigger';
  const {dark,light}=tritone(named(colors,record.selection.palette));
  trigger.style.setProperty('--cast-ink-dark',`rgb(${light.join(', ')})`);
  trigger.style.setProperty('--cast-ink-light',`rgb(${dark.join(', ')})`);
  const phase=phaseLitPath(phaseOf(record.seed));
  trigger.innerHTML='<svg class="phase-glyph" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><path d="'+phase+'"/><circle cx="50" cy="50" r="46"/></svg>';
  item.append(trigger);
  const profile=snapshot?localizedProfile(snapshot.profiles[record.profileId]??model.profiles[model.library]):characterProfile();
  const material=snapshot?Object.fromEntries(Object.entries(snapshot.materials).map(([slot,entries])=>[slot,[...entries.values()]])):undefined;
  const [first,second]=leadSlotIds(profile).slice(0,2).map(slot=>short(slot,record.selection,profile,material));
  const {description,accessibleName}=describeRecentCast(t,current,number,[first,second]);
  if(current){
   trigger.tabIndex=0;
   trigger.setAttribute('role','img');
   trigger.setAttribute('aria-current','true');
  }else{
   trigger.type='button';
   trigger.dataset.restoreCast=index;
  }
  trigger.setAttribute('aria-label',accessibleName);
  const tooltip=document.createElement('span');
  tooltip.className='recent-cast-tip';
  tooltip.setAttribute('aria-hidden','true');
  tooltip.textContent=description;
  item.append(tooltip);
  return item;
 }));
 if(focused)(strip.querySelector('[aria-current]')||$('seedButton')).focus({preventScroll:true});
}
function renderSeed(animate){
 const box=$('seedDigits'),record=cur(),text=formatSeed(record.seed,record.variant);
 const standard=/^[0-9A-Za-z]{8}$/.test(record.seed);
 if(box.dataset.value===text&&box.hasAttribute('data-standard')===standard&&!animate)return;
 box.dataset.value=text;
 box.toggleAttribute('data-standard',standard);
 if(standard){
  const chars=[...text];
  while(box.children.length>chars.length)box.lastElementChild.remove();
  if(!box.children.length)box.replaceChildren();
  while(box.children.length<chars.length)box.append(document.createElement('span'));
  const changes=chars.map((character,index)=>({span:box.children[index],character,index}))
   .filter(({span,character})=>span.textContent!==character);
  const starts=animate&&!reduced()?changes.map(({span})=>developmentStart(span)):null;
  for(const {span,character} of changes)span.textContent=character;
  if(starts)changes.forEach(({span,index},i)=>develop(span,45*index,starts[i]));
 }else box.textContent=text;
 $('seedButton').setAttribute('aria-label',catalogueNumber(record));
}
let studioRowLayout;
function createStudioRow(k){
 const key=esc(k);
 const row=document.createElement('tr');row.dataset.key=k;row.setAttribute('role','row');
 const editorPopup=matchMedia('(pointer: coarse)').matches?'dialog':'listbox';
 row.innerHTML='<th scope="row" role="rowheader" id="slot-label-'+key+'"><span class="row-head"><i class="glyph" aria-hidden="true"></i><span class="lbl"></span></span></th>'
  +'<td class="c-val" role="cell" headers="castHeadValue"><button type="button" class="val" id="slot-value-'+key+'" data-edit="'+key+'" aria-haspopup="'+editorPopup+'" aria-expanded="false" aria-labelledby="slot-label-'+key+' slot-value-'+key+'"><span class="val-text"></span></button><small class="archived-note" hidden></small></td>'
  +'<td class="c-tools" role="cell" headers="castHeadTools"><button type="button" class="icon-btn sm tool lock" data-lock="'+key+'" aria-pressed="false">'+glyph('lock')+'</button><button type="button" class="icon-btn sm tool reroll" data-roll="'+key+'">'+glyph('reroll')+'</button></td>'
  +'<td class="c-odds" role="cell" headers="castHeadOdds"><span class="odds-value"></span>'
  +'<div class="edit-feedback" hidden><span></span><span class="dot" aria-hidden="true">·</span><button type="button" class="link" data-undo-edit="'+key+'"></button></div></td>';
 return row;
}
// Reuse row nodes by id so profile row changes retain stable controls and focus.
function syncRows(profile=characterProfile()){
 const body=$('castRows');
 const descriptors=rowsFor(profile,'studio'),ids=descriptors.map(row=>row.id);
 const layout=JSON.stringify(descriptors.map(row=>[row.id,Boolean(row.lead)]));
 if(studioRowLayout===layout)return false;

 const existing=[...body.querySelectorAll('tr[data-key]')];
 const active=document.activeElement;
 const focusedRow=active?.closest?.('tr[data-key]');
 const editorPanel=document.querySelector('.cast-editor[data-key]');
 const editorKey=editorPanel?.dataset.key;
 const focusKey=focusedRow?.dataset.key??(editorPanel?.contains(active)?editorKey:undefined);
 const focusAttribute=['data-edit','data-lock','data-roll'].find(attribute=>active?.hasAttribute?.(attribute));
 const focusValue=focusAttribute&&active.getAttribute(focusAttribute);
 const oldIndex=existing.findIndex(row=>row===focusedRow);
 const pointer=pointerReading.current();
 if([pointer.targetKey,pointer.readingKey].some(key=>key!==null&&!ids.includes(key)))resetPointerReading();

 if(editorKey){
  castEditor?.close({restoreFocus:false});
  castEditor=null;
 }

 const byKey=new Map(existing.map(row=>[row.dataset.key,row]));
 const children=[];
 const split=descriptors.findIndex(row=>!row.lead);
 for(let index=0;index<descriptors.length;index++){
  if(index===split){
   let group=body.querySelector('tr.group');
   if(!group){
    group=document.createElement('tr');
    group.className='group';
    group.setAttribute('role','row');
    group.innerHTML='<th colspan="4" scope="colgroup" role="rowheader"></th>';
   }
   children.push(group);
  }
  const {id}=descriptors[index];
  children.push(byKey.get(id)??createStudioRow(id));
 }
 body.replaceChildren(...children);
 studioRowLayout=layout;

 if(focusKey&&document.activeElement!==active){
  const retainedRow=ids.includes(focusKey)
   ?[...body.querySelectorAll('tr[data-key]')].find(row=>row.dataset.key===focusKey)
   :null;
  const control=retainedRow&&focusAttribute
   ?[...retainedRow.querySelectorAll('button')].find(button=>button.getAttribute(focusAttribute)===focusValue)
   :null;
  const replacement=control??body.querySelectorAll('tr[data-key]')[Math.max(0,Math.min(oldIndex,ids.length-1))]?.querySelector('.val');
  (replacement??$('seedButton')).focus({preventScroll:true});
 }
 return true;
}
function updateRows(motion='none',changed=[],profile=characterProfile()){
 syncRows(profile);
 const ids=slotIds(profile);
 instrument?.setKeys(ids);
 const s=sel(),library=libraryProfile(),manual=manualFor(s,model.manualMaterials,profile);
 const rows=[...$('castRows').querySelectorAll('tr[data-key]')];
 const animate=(motion==='cast'||motion==='edit'||motion==='restore')&&!reduced();
 // Sample in-flight effects together before changing any rows.
 const animated=animate?rows.filter(row=>changed.includes(row.dataset.key)).map(row=>{
  const text=row.querySelector('.val-text');
  return {text,from:developmentStart(text)};
 }):[];
 for(const row of rows){
  const k=row.dataset.key,locked=isLocked(k),name=label(k,profile);
  row.querySelector('.lbl').textContent=name;
  row.classList.toggle('is-locked',locked);
  row.querySelector('.val').title=labelFor(k,s,profile);
  const text=row.querySelector('.val-text'),parts=[short(k,s,profile)];
  if(k==='palette'&&named(colors,s.palette))parts.push(document.createRange().createContextualFragment(swatches(s.palette)));
  if(k==='branch'&&!locked){const tag=document.createElement('span');tag.className='auto-tag';tag.textContent=t('自动');parts.push(tag)}
  text.replaceChildren(...parts);
  const archivedNote=row.querySelector('.archived-note');
  const archivedLocked=isArchivedLockedValue(model,k);
  const availableInLibrary=archivedLocked&&materialChoices(library,k,s,model.manualMaterials).some(entry=>entry.id===s[k]);
  archivedNote.hidden=!archivedLocked||availableInLibrary;
  if(!archivedNote.hidden)archivedNote.textContent=t('素材已从设计库删除');
  const lock=row.querySelector('[data-lock]'),roll=row.querySelector('[data-roll]');
  lock.setAttribute('aria-pressed',locked);
  lock.setAttribute('aria-label',t('锁定{label}',{label:name}));lock.title=lock.getAttribute('aria-label');
  roll.setAttribute('aria-label',t('重抽{label}',{label:name}));
  const rerollSelection=slotSelection(k,null,model.manualMaterials);
  const rerollManual=manualFor(rerollSelection,model.manualMaterials,library);
  const rerollFixed=availableSelection(library,rerollSelection,rerollManual);
  const canReroll=hasRerollCandidate(library,k,rerollFixed,rerollManual,s[k]);
  const candidates=pool(library,k,rerollFixed,rerollManual)??[];
  const reason=!canReroll
   ?t(candidates.length===1?'{label}只有一个候选。':'没有其他可用候选',{label:name})
   :locked?t('请先解锁{label}',{label:name}):'';
  roll.setAttribute('aria-disabled',Boolean(reason));
  if(reason)roll.setAttribute('aria-description',reason);
  else roll.removeAttribute('aria-description');
  roll.title=reason||roll.getAttribute('aria-label');
  row.querySelector('.odds-value').textContent=formatShare(weightShare(library,k,s,manual))??t('固定');
  updateEditReceipt(row);
  if(motion==='restore'&&changed.includes(k))replay(roll,'spin');
 }
 animated.forEach(({text,from},index)=>develop(text,motion==='cast'?360+45*index:0,from));
 const group=$('castRows').querySelector('tr.group th');
 if(group)group.textContent=t('其余设定');
 $('unlock').hidden=!castLockedKeys().length;
 $('unlock').title=t(isLocked('style')?'解锁角色设定，保留画风锁定':'全部解锁');
 updateRollState();
}
// The prompt develops with the new cast and keeps the current row's phrase in view.
function setPromptZone(requested){
 const studio=$('studio'),zone=$('promptZone'),button=$('generatePrompt');
 const drawerOpen=studio.dataset.imageDrawer==='open';
 const {open,exposed}=studioPromptState(hasGeneratedPrompt(cur()),requested,drawerOpen);
 const compact=window.matchMedia(COMPACT_QUERY).matches;
 const activeElement=document.activeElement;
 const focusInside=zone.contains(activeElement);
 const focusDestination=promptFocusDestination({
  open:compact?open:exposed,
  compact,
  focusInControls:studio.querySelector('.moon-zone').contains(activeElement)||studio.querySelector('.settings-zone').contains(activeElement),
  focusInPrompt:focusInside,
 });
 const state=open?'open':'closed';
 if(studio.dataset.prompt!==state){
  studio.dataset.prompt=state;
  if(pageShown&&currentPage==='studio')sky.moveTo('studio',open,'prompt');
 }
 zone.inert=!exposed;
 zone.setAttribute('aria-hidden',!exposed);
 button.setAttribute('aria-expanded',exposed);
 if(!studio.hidden&&!drawerOpen&&focusDestination==='close')$('closePrompt').focus({preventScroll:true});
 if(!studio.hidden&&(!compact||!drawerOpen)&&focusDestination==='generate')button.focus({preventScroll:true});
}
function resetPromptZone(){
 showPromptGenerationError(null);
 setPromptZone(hasGeneratedPrompt(cur()));
}
function showPromptGenerationError(error){
 promptGenerationError=error;
 const status=$('generatePromptError');
 status.hidden=error===null;
 const message=error===null?'':t('提示词生成失败：{message}',{message:localizeAppError(error,{profile:storedProfile(cur())})});
 setLiveRegionText(status,message,{repeat:error!==null});
}
function renderCurrentPrompt(motion){
 renderScript(motion);
 renderRating();
 imageViews?.updatePromptAvailability();
}
function renderScript(motion){
 const output=$('output'),record=cur();
 const value=hasGeneratedPrompt(record)?promptDrafts.text(record,lang,generatedPrompt(record,lang)):'';
 const changed=output.value!==value;
 const animate=changed&&motion==='cast'&&!reduced();
 const from=animate?developmentStart(output):undefined;
 if(changed)output.value=value;
 count();
 if(animate)develop(output,520,from);
 markPhrase(reading?.dataset.key);
 $('promptUndo').hidden=promptUndo?.language!==lang;
 $('promptUndoMessage').textContent=t('提示词已按新设定重写');
 $('undoPrompt').textContent=t('撤销');
}
function count(){
 const output=$('output');
 $('counter').textContent=t('{n} 字符',{n:output.value.length});
}
// The phrase of an attribute in the prompt language, as renderPrompt writes it.
function phraseFor(k){
 const s=sel(),profile=characterProfile(),manual=manualFor(s,model.manualMaterials,profile);
 if(rowPromptOmitted(profile,k,s[k],manual))return '';
 return promptValue(profile,s,k,lang,manual);
}
// A mirror layer behind the textarea marks the phrase; the textarea itself is never touched.
function markPhrase(k){
 const output=$('output'),mirror=$('mirror');
 const range=k&&$('studio').dataset.prompt==='open'?phraseRange(output.value,phraseFor(k)):null;
 if(!range){mirror.replaceChildren();mirror.classList.remove('is-marked');return}
 const mark=document.createElement('mark');mark.textContent=output.value.slice(range[0],range[1]);
 mirror.replaceChildren(output.value.slice(0,range[0]),mark,output.value.slice(range[1])+'\n');
 mirror.style.width=output.clientWidth+'px';
 mirror.style.height=output.clientHeight+'px';
 mirror.scrollTop=output.scrollTop;
 mirror.classList.add('is-marked');
 // A phrase scrolled out of the prompt's window is brought into view, unless the prompt is being edited.
 const top=mark.offsetTop,bottom=top+mark.offsetHeight;
 if(document.activeElement!==output&&(top<output.scrollTop||bottom>output.scrollTop+output.clientHeight)){
  output.scrollTo({top:Math.max(0,top-output.clientHeight/3),behavior:reduced()?'auto':'smooth'});
 }
}
function resetRating(){
 rateUndo=null;$('noteForm').hidden=true;
}
function ratingRecord(){return hasGeneratedPrompt(cur())?cur():null}
function selectedRating(record=ratingRecord()){
 return record?feedbackForTarget(record,'design'):null;
}
function updateRatingRecord(record,feedback){
 if(!record)return false;
 const updated=withFeedbackForTarget(record,'design',feedback);
 if(record.id===cur().id){model.current=updated;return saveCurrent()}
 const index=model.history.findIndex(entry=>entry.id===record.id);
 if(index<0)return false;
 model.history[index]=updated;
 return persist();
}
function renderRating(pulse){
 const record=ratingRecord(),feedback=selectedRating(record);
 for(const button of $('ratings').querySelectorAll('[data-rate]')){
  const on=feedback?.rating===button.dataset.rate;
  button.disabled=!record;
  button.setAttribute('aria-pressed',on);
  if(on&&pulse===button.dataset.rate)replay(button,'pulse');
 }
 const status=$('rateStatus');
 const undo=rateUndo?.id===record?.id?rateUndo:null;
 if(!record||(!undo&&!feedback)){status.replaceChildren();return}
 const done=document.createElement('span');done.textContent=t(undo?.cleared?'已清除':'已记录');
 const dot=()=>{const mark=document.createElement('span');mark.className='dot';mark.setAttribute('aria-hidden','true');mark.textContent='·';return mark};
 const children=[done];
 if(undo){
  children.push(dot());
  const revert=document.createElement('button');revert.type='button';revert.className='link';revert.dataset.rateAction='undo';revert.textContent=t('撤销');
  children.push(revert);
 }
 if(feedback){
  children.push(dot());
  const note=document.createElement('button');note.type='button';note.className='link';note.dataset.rateAction='note';note.textContent=t('添加备注');
  children.push(note);
 }
 status.replaceChildren(...children);
}
function restoreButtonFocus(button) {
 if(!button?.matches('button')||button.isConnected)return;
 for(const attr of ['data-lock','data-roll','data-edit','data-rate']){
  const value=button.getAttribute(attr);
  if(value!==null){document.querySelector('button['+attr+'="'+CSS.escape(value)+'"]')?.focus();return}
 }
}
function showDialog(render,opener=document.activeElement){
 dialogOpener=opener;dialogError=undefined;dialogRender=render;
 render();
 setLiveRegionText($('dstatus'),'');
 $('dialog').showModal();
}
function closeDialog(){$('dialog').close()}
function choose(key,opener) {
 const wasOpen=opener.getAttribute('aria-expanded')==='true';
 castEditor?.close();
 if(wasOpen)return;
 const selection=sel(),profile=libraryProfile(),manual=manualFor(selection,model.manualMaterials,profile);
 const currentProfile=characterProfile(),currentManual=manualFor(selection,model.manualMaterials,currentProfile);
 const recent=[...(manual[key]||[])].reverse();
 const entries=[...recent,...(pool(profile,key,selection,manual)??[])];
 const choices=[...entries];
 if(key==='branch')choices.unshift({id:null,zh:'自动',auto:true});
 if(describeRow(profile,key)?.probability)choices.unshift({id:null,zh:'无'});
 const current=choicesFor(key,selection,currentProfile,currentManual).find(entry=>entry.id===selection[key])
  ?? (selection[key]===null?{id:null}:undefined);
 const englishText=choice=>choice?.en||named(dictionary,choice?.zh)?.[0]||'';
 const editor=mountCastEditor({trigger:opener,row:opener.closest('tr'),key,label:label(key,currentProfile),choices,current,
  language:lang,getLanguage:()=>lang,getLabel:()=>label(key,currentProfile),
  isAuto:key==='branch'&&!isLocked(key),t,englishText,manualTextLimit,
  getHorizontalBoundary:()=>$('studio').dataset.imageDrawer==='open'?opener.closest('.settings-zone').getBoundingClientRect():null,
  displayText:(choice,language=lang)=>choice?.id===null?t(choice.zh,undefined,language):materialText(choice,language),
  weightLabel:choice=>choice.auto?'':formatShare(weightShare(profile,key,{...selection,[key]:choice.id},manual))??t('固定'),
  onChoose(choice){
   if(!choice.auto){setSlot(key,choice.id);return}
   if(!isLocked(key))return;
   rememberCast('edit');
   setLock(key,false);persist();draw();showEditReceipt(key,false);
  },
  onManual({value,english,language}){
   const {entry,created,updated,replaced}=resolveManualMaterial(entries,value,english,language);
   let manual=model.manualMaterials;
   if(created||updated){
    const saved=manual[key]||[];
    const retained=saved.filter(item=>item.id!==replaced?.id);
    manual={...manual,[key]:[...retained,entry]};
   }
   const message=t(created?'已使用并保存为新条目':updated?'已更新手动条目':'已使用现有条目');
   setSlot(key,entry.id,false,manual,message,replaced);
  },
  onError:error=>localizeAppError(error,{profile}),
  onClose(){castEditor=null}
 });
 if(opener.getAttribute('aria-expanded')==='true')castEditor=editor;
}
function dl(name,obj){let a=document.createElement('a'),u=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}
function describeHistoryRecord(record){
 const profile=storedProfile(record);
 const selection=record.selection,manual=manualFor(selection,model.manualMaterials,profile);
 const style=rowsFor(profile,'studio').find(row=>row.kind==='style');
 return {
  number:catalogueNumber(record),
  character:leadSlotIds(profile).map(key=>short(key,selection,profile,manual)).join(' · '),
  style:style?short(style.id,selection,profile,manual):'',
 };
}
function historySearchText(record){
 const profile=storedProfile(record);
 const selection=record.selection,manual=manualFor(selection,model.manualMaterials,profile);
 const values=slotIds(profile).flatMap(key=>{
  const entry=choicesFor(key,selection,profile,manual).find(item=>item.id===selection[key]);
  return [entry?.zh,entry?.en,entry?.ja,short(key,selection,profile,manual)];
 });
 return [catalogueNumber(record),promptHistorySearchText(record,model.profiles),...values].join(' ');
}
function records(){
 const filtered=filterPromptHistory(model.history,{...historyFilter(),target:'design',searchText:historySearchText}).reverse();
 renderPromptHistory($('records'),filtered,{describe:describeHistoryRecord,locale:document.documentElement.lang});
 const empty=!filtered.length;
 $('promptHistoryEmpty').hidden=!empty;
 const message=empty
  ? t(model.history.length?'没有符合筛选条件的提示词记录。':'还没有提示词记录。')
  : t('显示 {n} 条提示词记录。',{n:filtered.length});
 setLiveRegionText($('ratingFilterStatus'),message);
 $('promptHistoryEmpty').textContent=empty?message:'';
}
function updateTitle(){
 document.title=t({studio:'月光剧场 · 角色提示词生成器',library:'设计库 · 月光剧场',history:'历史记录 · 月光剧场',settings:'设置 · 月光剧场'}[currentPage]);
}
function page(key) {
 promptDrafts.flush();
 const incoming=$(key);
 let entrance;
 if(pageShown){
  incoming.classList.add('is-sky-clearing');
  incoming.inert=true;
  entrance=new Promise(resolve=>sky.moveTo(key,$('studio').dataset.prompt==='open','page',()=>{
   incoming.classList.remove('is-sky-clearing');
   incoming.inert=false;
   resolve();
  }));
 }else sky.moveTo(key,$('studio').dataset.prompt==='open','instant');
 pageShown=true;
 currentPage=key;
 updateTitle();
 for (const id of ['studio','library','history','settings']) {
  const section=$(id);
  section.hidden=id!==key;
  if(section.hidden&&section.classList.contains('is-sky-clearing')){
   section.classList.remove('is-sky-clearing');
   section.inert=false;
  }
 }
 $('studioFooter').hidden=key!=='studio';
 if(key!=='studio'){
  imageDrawer.close({restoreFocus:false});
  castEditor?.close();
  closeSeedEditor(false);
  pointerReading.pageChanged();
  syncReading(true);
 }
 document.querySelectorAll('[data-page]').forEach(link=>{
  const active=link.dataset.page===key;
  link.classList.toggle('active',active);
  if(active)link.setAttribute('aria-current','page');
  else link.removeAttribute('aria-current');
 });
 // The odds follow the library, which may have changed on another page.
 if(key==='studio'){
  updateRows();
  showRestoreStatus(restorePending===cur().id);
  restorePending=undefined;
  syncReading(true);
 }
 if(key==='library')libraryPage.refresh();
 if(key==='history'){
  $('historyBanner').loading='eager';
  showHistoryTab(historyIndex);
 }
 else imageViews.hideHistory();
 return entrance;
}
function showRestoreStatus(restored){
 clearTimeout(restoreTimer);
 setLiveRegionText($('restoreStatus'),restored?t('已恢复角色设定和编辑文本'):'',{repeat:restored});
 if(restored)restoreTimer=setTimeout(()=>setLiveRegionText($('restoreStatus'),''),3200);
}
function showError(message){
 if($('dialog').open){
  dialogError=message;
  setLiveRegionText($('dstatus'),message(),{repeat:true});
 }else notify(message,'error');
}
function attempt(fn,errorOptions={}){try{fn()}catch(error){showError(()=>localizeAppError(error,{profile:libraryProfile(),...errorOptions}))}}
document.querySelectorAll('[data-icon]').forEach(el=>el.replaceWith(document.createRange().createContextualFragment(icon(el.dataset.icon))));
document.querySelectorAll('[data-glyph]').forEach(el=>el.insertAdjacentHTML('afterbegin',glyph(el.dataset.glyph)));
$('undoKey').textContent=t(undoShortcut(navigator.platform));
instrument=mountInstrument($('dial'),{keys:slotIds(characterProfile()),text:t,label,onFirstFrame:()=>bootCurtain.milestone('moon')});
const sky=mountSky($('sky'));
document.addEventListener('moonlight:themechange',()=>instrument.themeChanged());
const roll=()=>{
 const {reason}=currentRollState();
 if(reason===seedRollBlock){
  seedRollAttempted=true;
  renderSeedHint();
  updateRollState();
 }else if(reason)announce(t(reason));
 else attempt(()=>{
  resetPointerReading();
  make('new');
 });
};
$('generate').onclick=roll;
const generatePrompt=createPromptGeneration({
 getState:()=>model,
 generate:generateCastPrompt,
 onGenerated(patch){
  Object.assign(model,patch);
  Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
  void persist();
 },
 onOpen(){
  setPromptZone(true);
  renderCurrentPrompt();
 },
 onBusy(busy){
  const button=$('generatePrompt');
  button.setAttribute('aria-busy',busy);
  button.setAttribute('aria-disabled',busy);
 },
 onError:showPromptGenerationError,
});
$('generatePrompt').onclick=generatePrompt;
$('closePrompt').onclick=()=>{
 promptDrafts.flush();
 setPromptZone(false);
};
// The Nº title opens the seed editor in place.
const seedForm=$('seedForm'),seedHint=$('seedHint');
let seedError,seedRollAttempted=false;
const seedReplayHint='已保存的种子在符合当前锁定值时重现原始角色，否则按当前设计库、设置和锁定值抽取。';
function currentRollState(){
 return seedRollState(!seedForm.hidden,canRollCast(slotIds(libraryProfile()),isLocked),seedRollAttempted);
}
function renderSeedHint(){
 seedHint.classList.toggle('is-error',Boolean(seedError));
 const explanation=seedError?localizeAppError(seedError,{profile:libraryProfile()}):t(seedReplayHint);
 seedHint.textContent=seedRollAttempted?explanation+' '+t(seedRollBlock):explanation;
}
function updateRollState(){
 const button=$('generate');
 const {reason,description}=currentRollState();
 const hint=t(description);
 button.setAttribute('aria-disabled',Boolean(reason));
 button.title=hint;
 $('rollHint').textContent=hint;
}
function openSeedEditor(){
 seedForm.hidden=false;$('seedButton').setAttribute('aria-expanded','true');
 $('seed').value=cur().seed;$('seed').removeAttribute('aria-invalid');
 seedError=undefined;seedRollAttempted=false;
 renderSeedHint();
 updateRollState();
 $('seed').focus();$('seed').select();
}
function closeSeedEditor(focus=true){
 if(seedForm.hidden)return;
 seedForm.hidden=true;$('seedButton').setAttribute('aria-expanded','false');
 seedRollAttempted=false;
 updateRollState();
 if(focus)$('seedButton').focus({preventScroll:true});
}
$('seedButton').onclick=()=>seedForm.hidden?openSeedEditor():closeSeedEditor();
$('seedCancel').onclick=()=>closeSeedEditor();
$('replay').onclick=()=>{
 try{make('replay');closeSeedEditor()}
 catch(error){
  seedError=error;
  const message=localizeAppError(error,{profile:libraryProfile()});
  $('seed').setAttribute('aria-invalid','true');renderSeedHint();
  if(seedForm.hidden)notify(()=>localizeAppError(error,{profile:libraryProfile()}),'error');else $('seed').focus();
  if(!seedForm.hidden)setLiveRegionText($('castError'),message,{repeat:true});
 }
};
seedForm.onsubmit=event=>{event.preventDefault();$('replay').click()};
$('unlock').onclick=()=>{
 rememberCast('unlock-all');
 releaseCastLocks(model);
 persist();draw();
 $('generatePrompt').focus({preventScroll:true});
 announce(t(isLocked('style')?'已解锁全部角色设定，画风保持锁定':'已解锁全部角色设定'));
};
$('slots').onclick=e=>{
 const b=e.target.closest('button');if(!b)return;
 attempt(()=>{
  if(b.dataset.edit)choose(b.dataset.edit,b);
  if(editReceipt&&b.dataset.undoEdit===editReceipt.key)restoreSessionCast();
  if(b.dataset.roll&&b.getAttribute('aria-disabled')!=='true'){replay(b,'spin');setSlot(b.dataset.roll,null,true)}
  if(b.dataset.lock){
   rememberCast('edit');
   const k=b.dataset.lock,on=!isLocked(k);
   setLock(k,on);persist();draw();
   if(on)instrument.ping(k);
   announce(t(on?'已锁定{label}':'已解锁{label}',{label:label(k)}));
  }
 });
 restoreButtonFocus(b);
 syncReading();
};
// Reading a row sights its star and marks its phrase in the prompt.
const castTable=$('castTable');
const pointerReading=createPointerReadingState();
let appliedPointerMode='rest',appliedPointerKey=null;
function syncReading(force=false){
 const {targetKey,readingKey}=pointerReading.current();
 const rowKey=$('studio').hidden?null:readingKey;
 const row=rowKey?[...castTable.querySelectorAll('tr[data-key]')].find(candidate=>candidate.dataset.key===rowKey)??null:null;
 const mode=row?'reading':targetKey!==null?'point':'rest';
 const key=row?.dataset.key??targetKey;
 if(!force&&reading===row&&mode===appliedPointerMode&&key===appliedPointerKey)return;
 reading?.classList.remove('is-reading');
 reading=row;
 row?.classList.add('is-reading');
 if(row)instrument.focus(row.dataset.key);
 else if(targetKey!==null)instrument.point(targetKey);
 else instrument.rest();
 markPhrase(row?.dataset.key);
 appliedPointerMode=mode;
 appliedPointerKey=key;
}
function resetPointerReading(){
 pointerReading.reset();
 reading?.classList.remove('is-reading');
 reading=null;
 instrument.rest();
 markPhrase(null);
 appliedPointerMode='rest';
 appliedPointerKey=null;
}
castTable.addEventListener('pointerover',event=>{
 if(event.pointerType==='touch')return;
 pointerReading.hover(event.target.closest('tr[data-key]')?.dataset.key??null);
 syncReading();
});
function leaveTable(){pointerReading.leave();syncReading()}
castTable.addEventListener('pointerleave',leaveTable);
castTable.addEventListener('pointercancel',leaveTable);
castTable.addEventListener('focusin',event=>{
 pointerReading.focus(event.target.closest('tr[data-key]')?.dataset.key??null);
 syncReading();
});
castTable.addEventListener('focusout',()=>queueMicrotask(()=>{
 const focused=castTable.querySelector(':focus')?.closest('tr[data-key]');
 pointerReading.focus(focused?.dataset.key??null);
 syncReading();
}));
const recentCasts=$('recentCasts');
recentCasts.addEventListener('click',event=>{
 const button=event.target.closest('[data-restore-cast]');
 if(button){
  button.focus({preventScroll:true});
  restoreSessionCast(Number(button.dataset.restoreCast));
 }
});
function clearDismissedTip(event){
 const item=event.target.closest('.recent-cast');
 if(item&&!item.contains(event.relatedTarget))item.removeAttribute('data-tip-dismissed');
}
recentCasts.addEventListener('pointerout',clearDismissedTip);
recentCasts.addEventListener('focusout',clearDismissedTip);
$('output').oninput=()=>{
 if(!hasGeneratedPrompt(cur()))return;
 promptDrafts.set(cur().id,lang,$('output').value,cur().editTimes?.[lang]??cur().time);
 promptUndo=null;
 renderScript();
};
$('output').addEventListener('blur',()=>promptDrafts.flush());
document.addEventListener('visibilitychange',()=>promptDrafts.flush());
window.addEventListener('pagehide',()=>promptDrafts.pagehide());
$('undoPrompt').onclick=()=>{
 if(!hasGeneratedPrompt(cur())||promptUndo?.language!==lang)return;
 promptDrafts.set(cur().id,lang,promptUndo.value,cur().editTimes?.[lang]??cur().time);
 promptUndo=null;
 promptDrafts.flush();
 renderScript();
 $('output').focus({preventScroll:true});
};
$('output').onscroll=()=>{$('mirror').scrollTop=$('output').scrollTop};
new ResizeObserver(()=>{if($('mirror').classList.contains('is-marked'))markPhrase(reading?.dataset.key)}).observe($('output'));
async function copyPrompt(){
 if(!hasGeneratedPrompt(cur()))return;
 const output=$('output'),castId=cur().id;
 try{await navigator.clipboard.writeText(output.value)}
 catch{
  if(cur()?.id!==castId||$('studio').hidden)return;
  imageDrawer.close({restoreFocus:false});
  if($('studio').dataset.prompt==='closed'){setPromptZone(true);renderScript()}
  output.focus();output.select();
  let copied=false;
  try{copied=document.execCommand('copy')}catch{}
  if(!copied){notify(()=>t('已选中提示词，可手动复制'));return}
 }
 if(cur()?.id!==castId)return;
 $('copy').classList.add('is-done');
 announce(t('已复制当前提示词'));
 clearTimeout(copyTimer);
 copyTimer=setTimeout(()=>$('copy').classList.remove('is-done'),1600);
}
$('copy').onclick=copyPrompt;
$('ratings').onclick=e=>{
 const b=e.target.closest('[data-rate]');if(!b)return;
 const record=ratingRecord();if(!record)return;
 const before=selectedRating(record),prior=feedbackForTarget(record,'design');
 const previous=prior?structuredClone(prior):null,rating=b.dataset.rate,cleared=before?.rating===rating;
 const feedback=cleared?null:{rating,target:'design',note:before?.note||'',time:Date.now(),selection:{...record.selection}};
 updateRatingRecord(record,feedback);
 if(cleared)$('noteForm').hidden=true;
 rateUndo={id:record.id,feedback:previous,cleared};
 renderRating(rating);
};
$('rateStatus').onclick=e=>{
 const action=e.target.closest('[data-rate-action]')?.dataset.rateAction;
 if(action==='undo'){
  const record=ratingRecord();
  if(record&&rateUndo?.id===record.id)updateRatingRecord(record,rateUndo.feedback);
  rateUndo=null;$('noteForm').hidden=true;renderRating();
  ($('ratings').querySelector('[aria-pressed="true"]')||$('ratings').querySelector('[data-rate]')).focus();
 }else if(action==='note'){
  $('noteForm').hidden=false;$('rateNote').value=selectedRating()?.note||'';$('rateNote').focus();
 }
};
function closeNote(){$('noteForm').hidden=true;$('rateStatus').querySelector('[data-rate-action="note"]')?.focus()}
$('noteForm').onsubmit=e=>{
 e.preventDefault();
 const record=ratingRecord(),feedback=selectedRating(record);
 if(feedback)updateRatingRecord(record,{...feedback,note:$('rateNote').value.trim()});
 closeNote();
};
$('rateNote').onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();closeNote()}};
// Studio shortcuts leave native text editing and input composition alone.
document.addEventListener('keydown',event=>{
 if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.repeat||event.altKey||event.shiftKey)return;
 if($('studio').hidden||document.querySelector('dialog[open]')||!$('siteMenu').hidden)return;
 if(event.key==='Escape'&&!event.ctrlKey&&!event.metaKey){
  if(!seedForm.hidden&&(!imageDrawer.isOpen||seedForm.contains(event.target))){event.preventDefault();closeSeedEditor();return}
  for(const item of recentCasts.querySelectorAll('.recent-cast:hover, .recent-cast:focus-within'))item.dataset.tipDismissed='';
 }
 if(event.target.isContentEditable||event.target.closest?.('input, textarea, select, [role="listbox"], [role="option"]'))return;
 const key=event.key.toLowerCase();
 if(event.ctrlKey||event.metaKey){
  if(key==='z'&&event.ctrlKey!==event.metaKey){event.preventDefault();restoreSessionCast()}
  return;
 }
 if(key==='r'){event.preventDefault();roll()}
 else if(key==='g'){event.preventDefault();generatePrompt()}
 else if(key==='c'&&hasGeneratedPrompt(cur())){event.preventDefault();copyPrompt()}
});
$('exportConfig').onclick=()=>{
 dl('moonlight-theater-design-library.json',exportDesignLibrary(libraryProfile(),model.manualMaterials,pref.exploration));
};
$('import').onclick=()=>$('file').click();
$('file').onchange=async()=>{
 const file=$('file').files[0];
 $('file').value='';
 if(!file)return;
 try {
  const incoming=JSON.parse(await file.text());
  validateLibraryWeights(incoming,{knownProfiles:Object.values(model.profiles)});
  validate(incoming);
  showDialog(()=>{
   $('dtitle').textContent=t('选择导入方式');
   $('dbody').innerHTML='<p class="note">'+esc(file.name)+'</p><div class="import-modes">'
    +'<div><button type="button" class="copy" data-mode="merge">'+esc(t('合并设计库'))+'</button><p>'+esc(t('新增素材与手动条目，重复项保留本地版本。当前角色、偏好和锁定项会保留。'))+'</p></div>'
    +'<div><button type="button" class="secondary" data-mode="replace">'+esc(t('替换设计库'))+'</button><p>'+esc(t('改用文件里的素材、设置与手动条目，并抽取一个新角色。历史记录会保留。'))+'</p></div></div>';
  },$('import'));
  $('dbody').onclick=event=>{
   const mode=event.target.closest('[data-mode]')?.dataset.mode;
   if(!mode)return;
   attempt(()=>{
    const {profile,manual}=importDesignLibrary(libraryProfile(),model.manualMaterials,incoming,mode,Object.values(model.profiles));
    let saved;
    if(mode==='merge'){
     model.manualMaterials=manual;
     saved=saveLibrary(profile);
     draw();
    }else{
     const seed=newSeed(),presentation=rowsFor(profile,'draw').find(row=>row.kind==='presentation');
     const fixed=presentation?{[presentation.id]:seededPreset(profile,presentation.id,seed)}:{};
     const result=drawWithSimilarity(profile,seed,{fixed},
      model.history,castSession.drawHistory());
     rememberCast('roll');
     model.archivedManualMaterials??=Object.create(null);
     for(const entry of Object.values(model.manualMaterials).flat())model.archivedManualMaterials[entry.id]=entry;
     model.manualMaterials=manual;
     storeLibrary(profile);
     pref.branch='';pref.style=profile.settings.defaultStyle;pref.exploration=profile.settings.exploration;model.locks=[];
     saved=commit(seed,result);
    }
    libraryPage.refresh({clearUndo:true});closeDialog();
    void saved.then(ok=>{if(ok)notify(()=>t(mode==='merge'?'已合并设计库':'已替换设计库'),'success')});
   },{libraryImport:true});
  };
 }catch(error){showError(()=>t('导入失败：{message}',{message:localizeAppError(error,{libraryImport:true,profile:libraryProfile()})}))}
};
$('records').onclick=event=>{
 const button=event.target.closest('[data-restore]');if(!button)return;
 const record=model.history.find(entry=>entry.id===button.dataset.restore);
 if(!record)return;
 if(cur()?.id!==record.id)rememberCast('history-restore');
 else{promptDrafts.flush();clearEditReceipt()}
 model.current=structuredClone(record);model.active=record.profileId;
 promptUndo=null;
 restoreHistoricalStyle(model,record,model.profiles[record.profileId],libraryProfile());
 pref.branch='';model.locks=[];similar=false;
 resetPromptZone();
 const saved=persist();draw('cast');announceCast();
 location.hash='studio';
 void saved.then(ok=>{
  if(!ok||cur().id!==record.id)return;
  if(currentPage==='studio')showRestoreStatus(true);
  else restorePending=record.id;
 });
};
const dialog=$('dialog');
$('close').onclick=closeDialog;
dialog.onclose=()=>{
 if(dialog.open)return;
 $('dbody').onclick=null;
 const active=document.activeElement;
 if(dialogOpener===$('import')||!active||active===document.body||dialog.contains(active)){
  if(dialogOpener?.matches('button')&&dialogOpener.isConnected)dialogOpener.focus();
  else restoreButtonFocus(dialogOpener);
 }
 dialogOpener=null;dialogRender=undefined;dialogError=undefined;
};
if(!('closedBy' in HTMLDialogElement.prototype)){
 const outside=e=>{const rect=dialog.getBoundingClientRect();return e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom};
 let outsidePointer;
 dialog.addEventListener('close',()=>{outsidePointer=undefined});
 dialog.onpointerdown=e=>{if(e.isPrimary&&e.button===0)outsidePointer=outside(e)?e.pointerId:undefined};
 dialog.onpointerup=e=>{
  if(e.pointerId!==outsidePointer)return;
  outsidePointer=undefined;
  if(outside(e))closeDialog();
 };
 dialog.onpointercancel=e=>{if(e.pointerId===outsidePointer)outsidePointer=undefined};
}
if(!cur())make('new');
else{
 resetPromptZone();
 draw();
}
const libraryPage=mountLibraryPage({
 index:$('libraryIndex'),materials:$('libraryMaterials'),rules:$('libraryRules'),
 getProfile:libraryProfile,getManual:()=>model.manualMaterials,getSelection:sel,getExploration:()=>pref.exploration,
 getLockedOutfit:()=>fixed().outfit,
 getBuiltInBranch:id=>base.branches.find(branch=>branch.id===id),
 saveProfile:saveLibrary,
 saveManual(manual,removedEntries=[]){
  const archived=model.archivedManualMaterials??=Object.create(null);
  for(const {entry} of removedEntries)archived[entry.id]=entry;
  model.manualMaterials=manual;
  return persist();
 },
 saveExploration(value){pref.exploration=value;return persist()},
});
const cloudHistory=createCloudHistory();
function imageRatingsForHistory(record){
 return findImageRatings([...model.history,...Object.values(model.imageRatingOwners)],record);
}
imageViews=initializeImages(()=>{
 const record=cur();
 if(!record)return null;
 const {id,seed,time,selection,variant}=record;
 return {generated:hasGeneratedPrompt(record),prompt:$('output').value,seed,language:lang,castId:id,
  castNo:formatSeed(seed,variant),castSnapshot:{id,seed,time,selection:{...selection}}};
},cloudHistory,{
 notify,
 imageRatings:imageRatingsForHistory,
 ratingForImage(record,imageIndex){
  return feedbackForImageResult(imageRatingOwner(model,record),record.id,imageIndex)
   ??findImageRating([...model.history,...Object.values(model.imageRatingOwners)],record,imageIndex);
 },
 onRateImage(record,imageIndex,feedback){
  return saveImageResultFeedback(model,imageRatingOwner(model,record),record,imageIndex,feedback) && persist();
 },
 canRate:record=>Boolean(imageRatingOwner(model,record)),
});
const historyTabs=[$('promptHistoryTab'),$('imageHistoryTab')];
const filterButtons=[...$('ratingFilter').querySelectorAll('[data-history-rating]')];
let historyIndex=0;
function historyFilter(){
 return {rating:filterButtons.find(button=>button.getAttribute('aria-pressed')==='true').dataset.historyRating,query:$('historySearch').value};
}
function refreshHistory(){
 if($('history').hidden)return;
 if(historyIndex===0)records();
 else void imageViews.showHistory(historyFilter());
}
watchIndicator($('historyTabs'));
watchIndicator($('ratingFilter'));
function showHistoryTab(index, focus=false) {
 historyIndex=index;
 historyTabs.forEach((tab,i)=>{
  const active=i===index;
  tab.classList.toggle('selected',active);
  tab.setAttribute('aria-selected',active);
  tab.tabIndex=active?0:-1;
  $(tab.getAttribute('aria-controls')).hidden=!active;
 });
 if(focus)historyTabs[index].focus();
 if(index===0)imageViews.hideHistory();
 refreshHistory();
}
historyTabs.forEach((tab,index)=>{
 tab.onclick=()=>showHistoryTab(index);
 tab.onkeydown=event=>{
  if(event.altKey||event.ctrlKey||event.metaKey)return;
  const target={ArrowLeft:1-index,ArrowRight:1-index,Home:0,End:1}[event.key];
  if(target===undefined)return;
  event.preventDefault();
  showHistoryTab(target,true);
 };
});
for(const button of filterButtons)button.onclick=()=>{
 for(const option of filterButtons)option.setAttribute('aria-pressed',String(option===button));
 refreshHistory();
};
$('historySearch').addEventListener('input',refreshHistory);

const backupDialog=$('historyBackup');
const backupDrawer=setupDrawer(backupDialog);
$('openHistoryBackup').onclick=event=>backupDrawer.open(event.currentTarget);
backupDialog.addEventListener('close',()=>{
 if(location.hash==='#historyBackup')history.replaceState(history.state,'','#history');
});

const backupView=initializeHistoryBackup({
 cloud:cloudHistory,
 readPrompts(images){promptDrafts.flush();return makePromptBackup(model,images)},
 async mergePrompts(backup,images){
  return transactStoredModel(latest=>{
   const result=mergePromptBackup(latest,backup,readHistoryLimits().promptCount);
   const next={...latest,...result.patch};
   next.imageRatingOwners=retainImageRatingOwners(next,images);
   return {model:next,result,commit:!sameStoredModel(next,latest)};
  });
 },
 async applyPromptLimit(limit,images){
  return transactStoredModel(latest=>{
   const before=latest.history.length;
   const patch=before>limit?trimPromptHistory(latest,limit):{};
   const next={...latest,...patch};
   if(images)next.imageRatingOwners=retainImageRatingOwners(next,images);
   return {model:next,result:before-(patch.history?.length??before),commit:!sameStoredModel(next,latest)};
  });
 },
 refreshHistory(){
  refreshHistory();
  imageViews.announceFeedHistoryChange();
 },
});
onImageHistoryEviction((images,evicted)=>{
 imageViews.announceFeedHistoryChange();
 return transactStoredModel(latest=>{
  const imageRatingOwners=retainImageRatingOwners(latest,images,evicted);
  return {model:{...latest,imageRatingOwners},commit:!sameStoredModel(imageRatingOwners,latest.imageRatingOwners)};
 }).catch(storageFailure);
});

const studio=$('studio');
function syncDrawerPresentation(){
 const promptOpen=studio.dataset.prompt==='open';
 setPromptZone(promptOpen);
}
const imageDrawer=initializeImageDrawer({
 stage:studio,drawer:$('imageDrawer'),grip:$('imageDrawerGrip'),handle:$('imageDrawerHandle'),closeButton:$('imageDrawerClose'),
 openers:[$('openImageDrawer')],translate:t,
 initialJobs:imageViews.getJobs(),
 subscribeJobEvents:listener=>imageViews.subscribeJobEvents(listener),
 onOpen(){
  castEditor?.close({restoreFocus:false});
  syncDrawerPresentation();
  imageViews.openFeed();
 },
 onClose(){
  imageViews.closeViewer();
  syncDrawerPresentation();
  if(location.hash==='#imageStudio')history.replaceState(history.state,'','#studio');
 },
});
setupAboutDialog($('aboutDialog'));
onLanguageChange(()=>{
 promptDrafts.flush();
 updateTitle();
 draw();
 if(promptGenerationError!==null)showPromptGenerationError(promptGenerationError);
 if(!seedForm.hidden)renderSeedHint();
 $('undoKey').textContent=t(undoShortcut(navigator.platform));
 castEditor?.refreshLanguage();
 instrument.refreshLanguage();
 libraryPage.refreshLanguage();
 imageViews.refreshLanguage();
 imageDrawer.refreshLanguage();
 backupView?.refreshLanguage?.();
 notify.refreshLanguage();
 if(dialog.open&&dialogRender){
  const mode=document.activeElement?.dataset.mode;
  dialogRender();
  if(mode)$('dbody').querySelector('[data-mode="'+CSS.escape(mode)+'"]')?.focus({preventScroll:true});
  if(dialogError)setLiveRegionText($('dstatus'),dialogError());
 }
 if($('restoreStatus').textContent)setLiveRegionText($('restoreStatus'),t('已恢复角色设定和编辑文本'));
 if(currentPage==='history'&&historyIndex===0)records();
});
setupPageNavigation(page,document,window,(anchor,{focus})=>{
 promptDrafts.flush();
 if(anchor!=='historyBackup')backupDrawer.close();
 if(anchor==='historyBackup'){
  window.scrollTo({top:0,left:0,behavior:'instant'});
  backupDrawer.open($('openHistoryBackup'));
  return true;
 }
 if(anchor==='libraryRules'){
  libraryPage.show('rules');
  const rules=$('libraryRules');
  (window.matchMedia(COMPACT_QUERY).matches?$('library'):rules.parentElement).scrollTop=0;
  if(focus)rules.querySelector('h2')?.focus({preventScroll:true});
  return true;
 }
 if(anchor==='imageStudio'){
  imageDrawer.open();
  return true;
 }
 return false;
});
bootCurtain.milestone('app');
const initialEyepiece=document.querySelector('#sky .aperture').getBoundingClientRect();
const compactEyepieceOutside=window.matchMedia(COMPACT_QUERY).matches
 &&(initialEyepiece.right<=0||initialEyepiece.left>=innerWidth);
if(!initialEyepiece.width||initialEyepiece.bottom<=0||initialEyepiece.top>=innerHeight||compactEyepieceOutside){
 requestAnimationFrame(()=>requestAnimationFrame(()=>bootCurtain.milestone('moon')));
}
