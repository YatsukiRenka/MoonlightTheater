import {rowsFor, rowFor as describeRow, rowPromptOmitted, rowShortName, localizedText, pool, materialChoices, availableSelection, generate, hasCastRowReroll, validate, promptValue, renderPrompt, withBuiltInJapanese} from './engine/engine.mjs';
import {icon, glyph} from './ui/icons.mjs';
import {initializeImages} from './images/images.mjs';
import {imageMaskContentRows} from './images/image-reference-prompt.mjs';
import {drawAiFillWithFallback} from './studio/ai-fill-cast.mjs';
import {aiFillLibraryChanged, mountAiFillDialog} from './studio/ai-fill-dialog.mjs';
import {mountSharedCastDialog} from './studio/shared-cast-dialog.mjs';
import {manualTextLimit, resolveManualMaterial} from './engine/manual-materials.mjs';
import {exportDesignLibrary, importDesignLibrary, validateLibraryWeights} from './engine/design-library.mjs';
import {mountLibraryPage} from './library/library-page.mjs';
import {initializeHistoryBackup} from './history/history-backup.mjs';
import {openHistoryDeletion} from './history/history-deletion.mjs';
import {createCloudHistory} from './cloud/cloud-history.mjs';
import {readHistoryLimits} from './history/history-limits.mjs';
import {feedbackForImageResult, feedbackForTarget, hasGeneratedPrompt, imageRatingOwner, makePromptBackup, mergePromptBackup, removePromptHistorySelection, retainImageRatingOwners, saveImageResultFeedback, trimPromptHistory} from './history/prompt-history.mjs';
import {filterPromptHistory, findImageRating, findImageRatings, mountHistoryManagement, patchPromptHistorySelection, promptHistorySearchText, renderPromptHistory} from './history/history-page.mjs';
import {watchIndicator} from './ui/moving-indicator.mjs';
import {mountToasts} from './ui/toasts.mjs';
import {onWebLocksUnavailable} from './history/storage-locks.mjs';
import {startBootCurtain} from './boot-controller.mjs';
import {mountInstrument,phaseLitPath,phaseOf} from './studio/instrument.mjs';
import {createPointerReadingState} from './studio/pointer-reading.mjs';
import {mountSwipeBack} from './ui/swipe-back.mjs';
import {initializeImageDrawer, normalizeImageDrawerPrefs} from './images/image-drawer.mjs';
import {mountSky} from './sky/sky.mjs';
import {COMPACT_QUERY, generatePromptButtonLabel, initialStudioPromptRequest, isPromptLockEffective, promptFocusDestination, restoredStudioPromptRequest, studioPromptState, studioSettingSections} from './studio/studio-layout.mjs';
import {tritone} from './sky/moon-surface.mjs';
import {focusPageHeading, setupAboutDialog, setupPageNavigation, watchShareFragments} from './ui/masthead.mjs';
import {describeRecentCast, drawWithSimilarity, formatSeed, formatShare, phraseRange, releaseCastLocks, replaySavedCast, seedRollBlock, seedRollState, seededPreset, supersededPromptEdit, weightShare, isFixedCastPreset} from './engine/ephemeris.mjs';
import {applyCarriedLocks, archiveLockedLibraryValues, canRollCast, captureCast, carryCastSlots, castChange, castEditAdjustment, castLocksChanged, castPresentation, castRowsDiffer, changedCastPresentationAspect, createCastSession, createPromptGeneration, editCastRecord, importSharedCast, isArchivedLockedValue, isCastSlotLocked, migrateCurrentCast, missingLockedValues, prepareCastRowEdit, prepareLockedPrompt, ratePromptHistorySelection, restoreCapturedCast, restoreCastWithPresentation, restoreHistoryCast, saveCastDesignFeedback, setCastLock, studioCastSelection, undoShortcut, withArchivedManualMaterials, withFixedCastPresets} from './studio/cast-session.mjs';
import {castEntryText, castWeightLabel, mountCastEditor, namedChoicePresentation, paletteChoicePresentation, renderNamedChoice, renderPaletteChoice, swatches} from './studio/cast-editor.mjs';
import {t, lang, languages, materialText, onLanguageChange} from './ui/i18n.mjs';
import {dictionary} from './ui/i18n-dict.mjs';
import {trackPage} from './analytics.mjs';
import {mountAnalyticsSettings} from './ui/analytics-settings.mjs';
import {localizeAppError} from './app-errors.mjs';
import {createLibraryUpdateActions} from './library/library-update-dialog.mjs';
import {setLiveRegionText} from './ui/live-region.mjs';
import {applyPromptDrafts,createPromptDrafts} from './studio/prompt-drafts.mjs';
import {onImageHistoryEviction,readImageHistory} from './images/image-history.mjs';
import {mountToolsPage} from './tools/tools-page.mjs';
import {listDenoiseHistoryFrames,loadDenoiseHistoryOriginal} from './tools/denoise/history.mjs';
import {createUnreadableLibraryRecovery, downloadJSON, modelStorageKey, readStartupModel, unreadableLibraryKey} from './local-recovery.mjs';
import {createModelRevisionWriter, mergeCommittedModels, mergeModelChanges, mutateModelRevision, readStoredModel, sameStoredModel, validateModelProfiles, writeModelRevision} from './history/model-persistence.mjs';
import {applyLibraryRelease, applyLibrarySave, checkLibraryRelease, createLibraryReleaseLoader, createLibrarySnapshotStorage, declineLibraryRelease, initializeLibraryModel, normalizeLibraryModel, pruneLibrarySnapshots, readLibraryProfile, saveLibrarySnapshot} from './engine/library-session.mjs';
// Draws every native select in the dialogs and the image studio as a listbox.
import './ui/fancy-select.mjs';
const bootCurtain=startBootCurtain();
const $=id=>document.getElementById(id),storage=modelStorageKey;
let pendingShareFragment,receiveShareFragment;
watchShareFragments(fragment=>{
 if(receiveShareFragment)void receiveShareFragment(fragment);
 else pendingShareFragment=fragment;
});
const requestLibraryProfile=url=>fetch(url);
const base=await readLibraryProfile(requestLibraryProfile,'./library/official.json');
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const label=(key,profile=studioRowProfile(key))=>{
 const row=describeRow(profile,key);
 return localizedText(row?.label,lang);
};
const schemaOneColors={strawberry:['#fff3e0','#f2a9c6','#9b3557'],soda:['#afd6ea','#fff3de','#283d64'],lilac:['#cbb4de','#fffaee','#684d78'],mint:['#bde2cd','#fff8e9','#ebd993'],ink_rose:['#2e2935','#c77e9b','#fff5de'],porcelain:['#faf5e4','#39363f','#c9af73'],apricot:['#f5e5a7','#f5c2a1','#afcbdf'],navy:['#343e5e','#dedee0','#b58567'],black_red:['#302d34','#f2efeb','#c64a47'],pearl:['#faf4ec','#cfc2df','#dbc89e'],pop_coral:['#f18e7c','#b6d8e7','#404050'],forest:['#7bb9af','#f5e6c9','#60493e']};
const storedModel=readStartupModel(localStorage);
const unreadableLibraryRecovery=createUnreadableLibraryRecovery(localStorage);
const model=initializeLibraryModel(storedModel,base,{onUnreadableProfile:unreadableLibraryRecovery.preserve,language:lang});
const pref=model.prefs;
let scheduledModel=structuredClone(storedModel);
const modelWriterId=crypto.randomUUID(),modelLocks=globalThis.navigator?.locks;
function trimStoredHistory(state){
 const {promptCount}=readHistoryLimits();
 return state.history?.length>promptCount?trimPromptHistory(state,promptCount):{};
}
let modelWriteTail=Promise.resolve(),scheduledWriteVersion=0,writeVersion=0;
let modelChannel;
try{if(typeof BroadcastChannel==='function')modelChannel=new BroadcastChannel('moonlight-model:'+storage)}catch{}
let dialogOpener,dialogRender,dialogError,imageViews,imageDrawer,toolsPage,restorePending,restoreStatusKey,restoreTimer,currentPage='studio',pageShown=false;
const slotIds=(profile=characterProfile())=>rowsFor(profile,'studio').map(row=>row.id);
const leadSlotIds=(profile=characterProfile())=>rowsFor(profile,'studio').filter(row=>row.lead).map(row=>row.id);
const slotIdsForState=state=>rowsFor(state.profiles?.[state.current?.profileId]??state.profiles?.[state.library],'studio').map(row=>row.id);
const changedSlotIds=(previous,next)=>[...new Set([...slotIdsForState(previous),...slotIdsForState(next)])];
const newSeed=()=>crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const cur=()=>model.current,sel=()=>studioCastSelection(model,characterProfile());
const isLocked=(key,profile=studioRowProfile(key))=>isCastSlotLocked(model,key,profile);
const lockedKeys=()=>slotIds().filter(key=>isLocked(key,characterProfile()));
const studioSlotIds=()=>studioSettingSections(libraryProfile(),characterProfile()).flatMap(({rows})=>rows.map(row=>row.id));
const castLockedKeys=()=>lockedKeys().filter(key=>{
 const row=describeRow(characterProfile(),key);
 return row?.kind!=='style'&&!isFixedCastPreset(row);
});
const setLock=(key,locked)=>setCastLock(model,key,locked,sel());
const castSession=createCastSession();
function manualFor(selection, manual=model.manualMaterials, profile=characterProfile()) {
 return withArchivedManualMaterials(manual,model.archivedManualMaterials,selection,slotIds(profile),profile);
}
const notify=mountToasts($('toastStack'),{polite:$('toastPolite'),assertive:$('toastAssertive')});
const librarySnapshotStorage=createLibrarySnapshotStorage({
 protectedIds:()=>[model.library,model.active,cur()?.profileId,cur()?.parentCast?.profileId,...castSession.profileIds()],
 onPruned:()=>notify(()=>t('为节省空间，已清理较旧的设计库版本；对应的历史记录和提示词仍然保留。')),
});
function serializeModelForWrite(state,protectedIds){
 if(unreadableLibraryRecovery.beforeModelWrite())refreshUnreadableLibraryActions();
 return librarySnapshotStorage.serialize(state,protectedIds);
}
const modelWriter=createModelRevisionWriter(scheduledModel,(base,local)=>writeModelRevision({
 storage:localStorage,key:storage,base,local,locks:modelLocks,writerId:modelWriterId,afterMerge:trimStoredHistory,
 serialize:serializeModelForWrite,validateProfile:validate,
}));
onWebLocksUnavailable(()=>notify(()=>t('此环境无法安全地跨标签页保存，请只在一个标签页中修改。'),'warning'));
const notifyStorageFailure=()=>notify(()=>t('浏览器存储空间不足，当前修改仅在本页保留'),'error');
function applyStoredModel(next){
 normalizeLibraryModel(next);
 for(const key of Object.keys(model))if(!Object.hasOwn(next,key))delete model[key];
 Object.assign(model,next);
 for(const key of Object.keys(pref))if(!Object.hasOwn(next.prefs??{},key))delete pref[key];
 Object.assign(pref,next.prefs??{});model.prefs=pref;
}
function storageFailure(){const dialog=$('dialog');if(dialog.open)dialog.addEventListener('close',notifyStorageFailure,{once:true});else notifyStorageFailure()}
function syncLockControls(){
 updateRows();
 instrument.locks(studioSlotIds().filter(key=>isLocked(key)));
}
function refreshMergedModel(previous,{refreshLibrary=true}={}){
 const oldCast=previous.current;
 const oldCastProfile=previous.profiles?.[oldCast?.profileId]??previous.profiles?.[previous.library];
 const newCastProfile=model.profiles[cur()?.profileId]??model.profiles[model.library];
 const castProfileChanged=!sameStoredModel(oldCastProfile,newCastProfile);
 const libraryChanged=previous.library!==model.library
  ||!sameStoredModel(previous.profiles?.[previous.library],model.profiles[model.library]);
 const libraryViewChanged=libraryChanged||!sameStoredModel(previous.manualMaterials,model.manualMaterials)
  ||!sameStoredModel(previous.prefs,model.prefs);
 const locksChanged=castLocksChanged(changedSlotIds(previous,model),previous,model);
 const castUpdated=!sameStoredModel(oldCast,cur())||castProfileChanged;
 const locked=promptLockActive();
 const promptLockChanged=locked!==isPromptLockEffective(previous.prefs?.promptLock,compactStudio.matches);
 let promptGenerated=false;
 if(castUpdated){
  const castChanged=oldCast?.id!==cur()?.id;
  if(castChanged){castEditor?.close({restoreFocus:true});promptUndo=null;rateUndo=null;clearEditReceipt()}
  const libraryEdit=oldCast?.seed===cur()?.seed&&oldCast?.profileId!==cur()?.profileId;
  if((castChanged&&!libraryEdit)||hasGeneratedPrompt(oldCast)!==hasGeneratedPrompt(cur()))promptGenerated=resetPromptZone({preserveCompactView:true});
  else if(locked||promptLockChanged)promptGenerated=syncPromptLock();
  draw(castChanged?'restore':'none');
  if(!castChanged&&(castProfileChanged||oldCast.seed!==cur().seed||oldCast.selection.palette!==sel().palette)){
   instrument.cast({seed:cur().seed,colors:paletteInks(characterProfile(),sel()),kind:'restore'});
  }
 }else{
  if(promptLockChanged){
   promptGenerated=syncPromptLock();
   if(promptGenerated)renderCurrentPrompt();
  }
  if(libraryViewChanged||locksChanged)syncLockControls();
 }
 if(imageDrawer){
  const wasPinned=imageDrawer.isPinned;
  imageDrawer.setPinned(normalizeImageDrawerPrefs(pref).pinned);
  if(imageDrawer.isPinned!==wasPinned)syncDrawerPresentation();
 }
 if(promptGenerated)void persist();
 if(libraryViewChanged){
  if(currentPage==='library'&&refreshLibrary)libraryPage.refresh();
  else libraryPage.refreshIndex();
 }
 enrichSchemaOneProfiles();
 if(libraryChanged)libraryDidChange();
 else syncLibraryUpdateControl();
 if(currentPage==='history'&&(!sameStoredModel(Object.keys(previous.profiles??{}),Object.keys(model.profiles))
  ||!sameStoredModel(previous.history,model.history)
  ||!sameStoredModel(previous.imageRatingOwners,model.imageRatingOwners)))refreshHistory();
}
function enqueueModelWrite(previous,next,version){
 const write=modelWriteTail.then(async()=>{
  const saved=await modelWriter.write(previous,next);
  librarySnapshotStorage.didSave(saved);
  const local=structuredClone(model);
  applyStoredModel(mergeModelChanges(next,local,saved));
  if(version===scheduledWriteVersion)scheduledModel=saved;
  refreshMergedModel(local);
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
async function transactStoredModel(mutate,afterMerge=trimStoredHistory,{refreshLibrary=true}={}){
 const beforeMutation=structuredClone(model);
 const version=++writeVersion;scheduledWriteVersion=version;
 const operation=modelWriteTail.then(async()=>{
  let previousCast;
  const transaction=await mutateModelRevision({storage:localStorage,key:storage,locks:modelLocks,writerId:modelWriterId,
   knownModel:modelWriter.committed,afterMerge,
   serialize:state=>serializeModelForWrite(state,[previousCast?.profileId,previousCast?.parentCast?.profileId]),validateProfile:validate,
   mutate(latest){
    const rebased=modelWriter.rebase(latest);
    const candidate=rebased.schemaVersion===1?normalizeLibraryModel(rebased):initializeLibraryModel(rebased,base);
    previousCast=candidate.current;
    const mutation=mutate(candidate,latest);
    return !mutation.skipWrite&&!sameStoredModel(candidate,latest)&&mutation.commit===false?{...mutation,commit:true}:mutation;
   }});
  if(transaction.committed)librarySnapshotStorage.didSave(transaction.model);
  modelWriter.acknowledge(transaction.model);
  const local=structuredClone(model);
  applyStoredModel(mergeModelChanges(beforeMutation,local,transaction.model));
  if(version===scheduledWriteVersion)scheduledModel=transaction.model;
  refreshMergedModel(local,{refreshLibrary});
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
  latest.library??=latest.active;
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
  const merged=mergeModelChanges(persisted,local,union);
  const rebased=confirmedCollision?{...merged,...trimPromptHistory(merged,readHistoryLimits().promptCount)}:merged;
  validateModelProfiles(rebased,validate);
  const mergeVersion=writeVersion;
  const saved=sameStoredModel(rebased,latest)?latest:await writeModelRevision({storage:localStorage,key:storage,base:latest,local:rebased,locks:modelLocks,writerId:modelWriterId,
   afterMerge:trimStoredHistory,serialize:serializeModelForWrite,validateProfile:validate});
  librarySnapshotStorage.didSave(saved);
  modelWriter.acknowledge(saved);
  applyStoredModel(mergeModelChanges(local,structuredClone(model),saved));
  if(writeVersion===mergeVersion)scheduledModel=saved;
  if(!sameStoredModel(saved,latest))modelChannel?.postMessage(saved);
  refreshMergedModel(local);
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
// Draft recovery merges against storage, so queue startup repairs first.
if(storedModel.schemaVersion===1&&!sameStoredModel(scheduledModel,model))void persist();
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
const loadRelease=createLibraryReleaseLoader(requestLibraryProfile);
const localizedProfiles=new WeakMap();
let schemaOneBase,schemaOneRequested=false;
function localizedProfile(profile){
 if(profile?.schemaVersion!==1||!schemaOneBase)return profile;
 if(!localizedProfiles.has(profile))localizedProfiles.set(profile,withBuiltInJapanese(profile,schemaOneBase));
 return localizedProfiles.get(profile);
}
function enrichSchemaOneProfiles(){
 if(schemaOneRequested||!Object.values(model.profiles).some(profile=>profile.schemaVersion===1))return;
 schemaOneRequested=true;
 void loadRelease('0.1.0').then(profile=>{
  if(!profile)return;
  schemaOneBase=profile;
  if(characterProfile().schemaVersion===1)draw();
  if(currentPage==='library'&&libraryProfile().schemaVersion===1)libraryPage.refresh();
  if(currentPage==='history'&&historyIndex===0)records();
 },()=>{});
}
const libraryProfile=()=>localizedProfile(model.profiles[model.library]);
const storedProfile=record=>Object.hasOwn(model.profiles,record?.profileId)
 ?localizedProfile(model.profiles[record.profileId]):libraryProfile();
const characterProfile=()=>storedProfile(cur());
function studioRowProfile(key){
 const profile=libraryProfile();
 return describeRow(profile,key)?profile:characterProfile();
}
const currentPresentation=()=>castPresentation(model,characterProfile());
function matchChangedPresentation(previous){
 const aspect=changedCastPresentationAspect(previous,currentPresentation());
 if(aspect)void imageViews?.matchPresentationAspect(aspect);
}
function castPromptSource(record){
 const profile=storedProfile(record),{selection}=record;
 return {profile,selection,manual:manualFor(selection,model.manualMaterials,profile)};
}
function generatedPrompt(record,language){
 const stored=record.prompt?.[language];
 if(stored!=null)return stored;
 const {profile,selection,manual}=castPromptSource(record);
 return renderPrompt(profile,selection,language,manual);
}
function generateCastPrompt(record){
 return Object.fromEntries(['zh','en','ja'].map(language=>[language,generatedPrompt(record,language)]));
}
function updateLibraryState(state,profile,{replace=false,reuse=false,preserveCast=false,manual=state.manualMaterials,exploration=state.prefs.exploration}={}){
 const previous=state.current;
 const oldLibrary=state.profiles[state.library];
 const source=localizedProfile(state.profiles[previous?.profileId]??oldLibrary);
 const archive={...state.archivedManualMaterials};
 const next={...state,profiles:{...state.profiles},prefs:{...state.prefs,exploration},manualMaterials:manual,archivedManualMaterials:archive};
 if(manual!==state.manualMaterials){
  for(const [row,entries] of Object.entries(state.manualMaterials)){
   for(const entry of entries)if(!manual[row]?.some(other=>other.id===entry.id))archive[entry.id]=entry;
  }
 }
 const id=saveLibrarySnapshot(next,profile,{id:profileId(),reuse});
 let edit;
 if(previous&&replace&&!preserveCast&&(castRowsDiffer(source,profile)||previous.profileId!==id)){
  const language=lang;
  const preserveChibiLocks=Object.hasOwn(state.profiles,previous.profileId);
  const result=migrateCurrentCast(next,source,localizedProfile(profile),id,manual,{
   id:crypto.randomUUID(),time:Date.now(),language,preserveChibiLocks,
  });
  if(result){
   const previousPresentation=castPresentation(state,source);
   next.current=result.current;
   next.active=id;
   applyCarriedLocks(next,result.locks,result.current.selection);
   const localCast=cur()?.id===previous.id;
   const previousPromptUndo=localCast?promptUndo:null;
   const pending=previousPromptUndo?.language===language?previousPromptUndo.value:null;
   const undo=hasGeneratedPrompt(previous)?supersededPromptEdit(previous,result.current.prompt,language,pending):null;
   edit={castId:result.current.id,redrawn:result.redrawn,source,previousPresentation,undo:undo===null?null:{language,value:undo},
    previousPromptUndo,previousSimilar:localCast&&similar};
  }else next.active=previous.profileId;
 }else if(!replace){
  archiveLockedLibraryValues(next,profile,[source,oldLibrary],slotIds(source));
 }
 pruneLibrarySnapshots(next);
 Object.assign(state,next);
 return edit;
}
function finishLibraryEdit(edit){
 if(!edit||cur().id!==edit.castId)return;
 promptUndo=edit.undo;
 renderCurrentPrompt();
 reportRedrawn(edit.redrawn,edit.source);
 matchChangedPresentation(edit.previousPresentation);
}
async function saveLibrary(profile,{offer=null,accept=false,imported=false,...options}={}){
 const sourceId=model.library,sourceManual=model.manualMaterials;
 if(offer||options.replace)promptDrafts.flush();
 try{
  const result=await transactStoredModel(latest=>{
   if(offer)return applyLibraryRelease(latest,offer,base,{
    accept,save:(state,merged,{preserveCast})=>updateLibraryState(state,merged,{replace:true,reuse:true,preserveCast}),
   });
   return applyLibrarySave(latest,sourceId,profile,{
    replace:options.replace,importedFor:imported?base.profileVersion:undefined,
    save(state,nextProfile){
     const manual=options.manual?mergeModelChanges({manualMaterials:sourceManual},{manualMaterials:options.manual},
      {manualMaterials:state.manualMaterials}).manualMaterials:state.manualMaterials;
     return updateLibraryState(state,nextProfile,{...options,manual});
    },
   });
  },null,{refreshLibrary:Boolean(offer)});
  if(result?.stale){
   libraryPage.refresh();
   notify(()=>t('设计库已在其他标签页更改。请重新进行此修改。'),'warning');
   return false;
  }
  const edit=result?.saveResult;
  if(edit&&cur()?.id===edit.castId){
   castSession.remember('edit',{...result.checkpoint,similar:edit.previousSimilar,promptUndo:edit.previousPromptUndo});
   renderRecentCasts();
   finishLibraryEdit(edit);
  }
  return offer?result:Boolean(result);
 }catch(error){
  if(offer)throw error;
  storageFailure();
  return false;
 }
}
let libraryOffer,releaseCheck=0,releaseDialog;
function syncLibraryUpdateControl(){
 const control=$('libraryUpdate');
 const offer=libraryOffer?.sourceId===model.library?libraryOffer:null;
 control.hidden=!offer;
 if(offer)control.textContent=t('更新至 {version}',{version:offer.version});
}
function libraryDidChange(){
 const request=++releaseCheck;
 libraryOffer=null;
 syncLibraryUpdateControl();
 void checkLibraryRelease(model,base,loadRelease).then(offer=>{
  if(!offer||request!==releaseCheck)return;
  libraryOffer=offer;
  syncLibraryUpdateControl();
  if(!offer.declined){
   if(offer.report.changed)offerLibraryUpdateWhenReady(offer);
   else return acceptLibraryUpdate(offer,false);
  }
 }).catch(error=>showError(()=>localizeAppError(error,{profile:libraryProfile()})));
}
function offerLibraryUpdateWhenReady(offer){
 if(libraryOffer!==offer||pref.declinedLibraryVersion===offer.version)return;
 const open=document.querySelector('dialog[open]');
 if(open)open.addEventListener('close',()=>offerLibraryUpdateWhenReady(offer),{once:true});
 else showLibraryUpdate();
}
const upgradeSectionLabels={rules:'生成规则',settings:'设置',note:'设计库说明',schemaVersion:'文件格式版本',
 profileVersion:'设计库版本',groups:'分组',rows:'设计库分类',promptLayout:'提示词结构',placeholders:'占位文本',legacy:'旧版转换规则'};
function upgradeLossText(report,source,release){
 source=localizedProfile(source);
 const entries=new Map();
 for(const {row,id,palette,section} of report.notCarriedOver){
  const heading=row?label(row,source)||label(row,base)||row:t(upgradeSectionLabels[section]);
  const entry=row&&[source,release,base].flatMap(profile=>{
   const paletteRow=describeRow(profile,row)?.source;
   return pool(profile,row,palette&&paletteRow?{[paletteRow]:palette}:{})??[];
  }).find(item=>item.id===id);
  const text=entry?rowShortName(source,row,entry,lang)||materialText(entry):id;
  if(!entries.has(heading))entries.set(heading,new Set());
  if(text)entries.get(heading).add(text);
 }
 return [...entries].map(([heading,names])=>names.size?t('{row}（{entries}）',{row:heading,entries:[...names].join(t('、'))}):heading).join(' · ');
}
async function acceptLibraryUpdate(offer,accept){
 const result=await saveLibrary(null,{offer,accept});
 if(!result)return;
 const {version,report,sourceProfile}=result;
 notify(()=>report.notCarriedOver.length
  ?t('设计库已更新至 {version}。未能保留的修改：{changes}。',{version,changes:upgradeLossText(report,sourceProfile,offer.release)})
  :t('设计库已更新至 {version}。',{version}),report.notCarriedOver.length?'warning':'success');
}
async function declineLibraryUpdate(offer){
 try{await transactStoredModel(latest=>declineLibraryRelease(latest,offer,base),null)}
 catch{storageFailure()}
}
function showLibraryUpdate(opener){
 const offer=libraryOffer;
 if(!offer||offer.sourceId!==model.library||$('dialog').open)return;
 const decision={offer,decided:false};
 releaseDialog=decision;
 showDialog(()=>{
  $('dtitle').textContent=t('更新至 {version}',{version:offer.version});
  $('dbody').innerHTML='<p>'+esc(t('官方设计库已有新版本。可保留的修改会随更新一起转入。'))+'</p>';
  $('dbody').append(createLibraryUpdateActions(document,t));
 },opener);
 $('dbody').onclick=async event=>{
  const mode=event.target.closest('[data-mode]')?.dataset.mode;
  if(!mode||decision.decided)return;
  decision.decided=true;
  if(mode==='decline'){
   closeDialog();
   await declineLibraryUpdate(offer);
   return;
  }
  $('dbody').setAttribute('aria-busy','true');
  try{
   await acceptLibraryUpdate(offer,true);
   if($('dialog').open&&releaseDialog===decision)closeDialog();
  }catch(error){
   decision.decided=false;
   showError(()=>localizeAppError(error,{profile:libraryProfile()}));
  }finally{
   if(releaseDialog===decision)$('dbody').removeAttribute('aria-busy');
  }
 };
}
function editContext(manual=model.manualMaterials,proportion){
 const source=characterProfile(),target=libraryProfile(),storedSelection=cur()?.selection;
 const needsProportion=storedSelection&&!Object.hasOwn(storedSelection,'proportion')
  &&isFixedCastPreset(describeRow(target,'proportion'));
 const migrated=castRowsDiffer(source,target)||Boolean(needsProportion);
 return {source,target,migrated,...(migrated
  ?carryCastSlots(model,source,target,manual,storedSelection??{},{proportion})
  :{selection:storedSelection?sel():{},locks:lockedKeys()})};
}
function slotEditContext(key,context=editContext()){
 return context.migrated&&!describeRow(context.target,key)
  ?{target:context.source,selection:sel(),locks:lockedKeys()}
  :context;
}
function fixed(context=editContext()){
 const s=context?.selection??cur()?.selection??{};
 const keys=context?.locks??(cur()?lockedKeys():[]);
 const f=Object.fromEntries(keys.filter(key=>Object.hasOwn(s,key)).map(key=>[key,s[key]]));
 if(!context?.migrated){
  const profile=context?.target??characterProfile();
  if(pref.branch&&describeRow(profile,'branch'))f.branch=pref.branch;
  if(!pref.styleAuto&&pref.style&&describeRow(profile,'style'))f.style=pref.style;
 }
 return withFixedCastPresets(model,context?.target??characterProfile(),f);
}
// kind: 'cast' for a new cast, 'edit' for a changed slot.
function commit(seed,result,kind='cast',key,{lock=false,locks=[],changed=[]}={}){
 const previous=cur(),profileId=result.profileId??model.library,profile=localizedProfile(model.profiles[profileId]);
 const s=result.selection,manual=manualFor(s,model.manualMaterials,profile);
 const record=editCastRecord(profile,profileId,s,manual,{id:crypto.randomUUID(),seed,language:lang,time:Date.now()});
 const editing=kind==='edit';
 const pending=promptUndo?.language===lang?promptUndo.value:null;
 const undo=editing&&hasGeneratedPrompt(previous)?supersededPromptEdit(previous,record.prompt,lang,pending):null;
 promptUndo=undo===null?null:{language:lang,value:undo};
 model.active=profileId;
 Object.assign(model,castChange(model,record,editing));
 for(const row of rowsFor(profile).filter(isFixedCastPreset))setCastLock(model,row.id,true,s);
 if(lock)setLock(key,true);
 for(const row of locks)setLock(row,true);
 const locked=promptLockActive();
 if(!generateLockedPrompt())Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
 showPromptGenerationError(null);
 if(!editing){
  castSession.rememberDraw(s);
  similar=Boolean(result.similarityWarning);
 }
 if(!editing||locked)setPromptZone(locked);
 const saved=persist();draw(kind,key?[key,...changed]:changed);
 if(kind==='cast')announceCast();
 return saved;
}
function withDrawPresets(profile,seed,fixed){
 const selection=Object.assign(Object.create(null),fixed);
 for(const row of rowsFor(profile,'draw')){
  if(!row.defaultSetting||Object.hasOwn(selection,row.id)||row.kind==='style'&&!pref.styleAuto)continue;
  selection[row.id]=seededPreset(profile,row.id,seed);
 }
 return selection;
}
function drawStudioCast(profile,seed,fixed,manual){
 const options={fixed,manual,exploration:pref.exploration};
 return drawWithSimilarity(profile,seed,options,model.history,castSession.drawHistory());
}
function unlockCastSlotsMessage(keys,profile,source){
 const labels=keys.map(key=>label(key,describeRow(profile,key)?profile:source)).join(t('、'));
 return t('请先解锁{label}',{label:labels});
}
function make(kind){
 const replaying=kind==='replay',seed=replaying?$('seed').value.trim():newSeed();
 if(!seed)throw Error(t('请先输入随机种子'));
 const previousPresentation=currentPresentation();
 if(replaying){
  const restored=replaySavedCast(seed,cur(),model.history,model.profiles,
   fixed({selection:sel(),locks:lockedKeys()}),undefined,libraryProfile());
  if(restored){
   rememberCast('roll');
   model.current=restored;model.active=restored.profileId;
   similar=false;promptUndo=null;
   resetPromptZone();
   saveCurrent();
   draw('cast');
   announceCast();
   matchChangedPresentation(previousPresentation);
   return;
  }
 }
 const context=editContext(),{source,target:profile,migrated}=context;
 const selected=fixed(context);
 if(!migrated)archiveLockedLibraryValues(model,profile,[source,model.profiles[model.library]],slotIds(source));
 const manual=manualFor(selected,model.manualMaterials,profile),f=availableSelection(profile,selected,manual);
 const unavailableLocks=missingLockedValues(model,selected,f,source,migrated?context:undefined);
 if(unavailableLocks.length){
  notify(()=>unlockCastSlotsMessage(unavailableLocks,profile,source),'warning');
  return;
 }
 const drawFixed=withDrawPresets(profile,seed,f);
 const result=drawStudioCast(profile,seed,drawFixed,manual);
 rememberCast('roll');
 if(migrated)applyCarriedLocks(model,context.locks,result.selection);
 if(!drawFixed.branch)pref.branch='';
 if(Object.hasOwn(result.selection,'style'))pref.style=result.selection.style;
 commit(seed,result);
 if(migrated)reportRedrawn(context.redrawn,source);
 const presentation=rowsFor(profile,'draw').find(row=>row.kind==='presentation');
 if(previousPresentation&&presentation?.defaultSetting&&presentation.seeded===false&&!Object.hasOwn(f,presentation.id)){
  matchChangedPresentation(previousPresentation);
 }
}
const aiFillLibrary=()=>({id:model.library,profile:libraryProfile()});
function prepareStudioAiFill(answer,library,previous){
 const current=aiFillLibrary();
 if(current.id!==library.id||!sameStoredModel(current.profile,library.profile)){
  throw Object.assign(new Error('设计库已更改，请重新填写。'),{code:aiFillLibraryChanged});
 }
 const context=editContext(),{source,target:profile,migrated}=context;
 const selected=fixed(context);
 const archived={...model.archivedManualMaterials};
 if(!migrated)archiveLockedLibraryValues({...model,archivedManualMaterials:archived},profile,[source,model.profiles[model.library]],slotIds(source));
 const manual=withArchivedManualMaterials(model.manualMaterials,archived,selected,slotIds(profile),profile);
 const available=availableSelection(profile,selected,manual);
 const carried=new Set(context.locks.filter(key=>Object.hasOwn(available,key)).map(key=>migrated?context.origins.get(key):key));
 if(lockedKeys().some(key=>!carried.has(key)))throw Error('当前设计库无法保留所有锁定项，请先调整锁定项。');
 const historySize=profile.settings.historySize;
 const recent=historySize?model.history.slice(-historySize).map(record=>record.selection):[];
 const inputs={castId:cur().id,available,manual,archived,recent,draws:castSession.drawHistory(),
  exploration:pref.exploration,styleAuto:pref.styleAuto};
 if(previous&&sameStoredModel(previous.inputs,inputs))return previous;
 const seed=previous?.seed??newSeed();
 const {prepared,result}=drawAiFillWithFallback(
  profile,answer,{fixed:withDrawPresets(profile,seed,available),manualMaterials:manual,language:lang},
  (drawFixed,drawManual)=>drawStudioCast(profile,seed,drawFixed,drawManual),
 );
 return {context,inputs,profile,seed,prepared,result};
}
function applyStudioAiFill({context,inputs,seed,prepared,result}){
 const materials=prepared.materialChanges.map(({row,entry})=>{
  const existing=Object.hasOwn(model.manualMaterials,row)?model.manualMaterials[row]:[];
  return [row,[...existing,entry]];
 });
 rememberCast('ai-fill');
 resetPointerReading();
 model.archivedManualMaterials=inputs.archived;
 // Keep archived selections out of editable materials.
 if(materials.length)model.manualMaterials={...model.manualMaterials,...Object.fromEntries(materials)};
 if(context.migrated)applyCarriedLocks(model,context.locks,result.selection);
 if(!prepared.fixed.branch)pref.branch='';
 if(Object.hasOwn(result.selection,'style'))pref.style=result.selection.style;
 commit(seed,result,'cast',undefined,{locks:prepared.aiLocks});
 if(context.migrated)reportRedrawn(context.redrawn,context.source);
}
function describeStudioAiFill({profile,prepared,result}){
 return prepared.preview.map(({row,entry,type,status,rule})=>({
  label:localizedText(row.label,lang),
  value:entryText(row.id,result.selection,entry,profile,prepared.manualMaterials),
  type:t(type==='custom'?'自定义文字':'库内素材'),
  note:status==='locked'?t('保留已锁定的取值'):rule?t('已跳过：{message}',{message:localizedText(rule.messages,lang)}):'',
 }));
}
function legacyChoices(key,{source,target},selection,manual){
 const version=source.profileVersion;
 const replacements=Object.hasOwn(target.legacy??{},version)?target.legacy[version].rows?.[key]:undefined;
 return (pool(source,key,selection,manual)??[]).filter(entry=>Object.hasOwn(replacements??{},entry.id));
}
function reportRedrawn(keys,profile){
 if(keys?.length)notify(()=>t('当前设计库的素材有变化，已一并重抽「{labels}」。',{labels:keys.map(key=>label(key,profile)).join(t('、'))}));
}
function legacySlotEdit(key,value,random,manual,context,seed){
 const {source,target}=context;
 const current=sel(),effective=manualFor(current,manual,source);
 const choices=random?legacyChoices(key,context,current,effective).map(entry=>entry.id):undefined;
 const edit=prepareCastRowEdit(source,current,{rowId:key,value,random,lockedRows:lockedKeys(),manual:effective,
  seed,exploration:pref.exploration,choices});
 if(!edit)throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(key,source)}));
 const carried=carryCastSlots(model,source,target,manual,edit.selection,{origin:key,seed,exploration:pref.exploration});
 const changed=[...carried.origins].filter(([,origin])=>origin===key).map(([id])=>id);
 if(!changed.length)throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(key,source)}));
 return {carried,changed,redrawn:edit.redrawn};
}
function setSlot(k,value,random=false,manual=model.manualMaterials,message='',archivedEntry){
 if(random&&isLocked(k))throw Error(t('请先解锁{label}',{label:label(k)}));
 const proportion=!random&&k==='proportion'?value:undefined;
 const context=editContext(manual,proportion),{source,target:profile,migrated}=context;
 if(!migrated&&!random&&value===sel()[k]&&manual===model.manualMaterials){
  if(isLocked(k))return;
  rememberCast('edit');
  setLock(k,true);persist();draw('edit',[k]);
  showEditReceipt(k,true,message);
  return;
 }
 const seed=migrated&&!random?cur().seed:newSeed();
 const foreign=migrated&&!describeRow(profile,k);
 const legacy=foreign?legacySlotEdit(k,value,random,manual,context,seed):null;
 const keys=legacy?.changed??[k];
 const selected=legacy?.carried.selection??context.selection;
 const locks=legacy?.carried.locks??context.locks;
 const archive={...model.archivedManualMaterials};
 if(!migrated)archiveLockedLibraryValues({...model,archivedManualMaterials:archive},profile,
  [source,model.profiles[model.library]],slotIds(source));
 const currentManual=withArchivedManualMaterials(manual,archive,selected,slotIds(profile),profile);
 const effectiveManual=random||legacy?currentManual
  :withArchivedManualMaterials(currentManual,archive,{...selected,[k]:value},keys,profile);
 const f=availableSelection(profile,selected,effectiveManual);
 const conflictingLocks=legacy?.carried.conflictingLocks??context.conflictingLocks??[];
 const unavailableLocks=[...new Set([
  ...conflictingLocks.filter(key=>key!==k),
  ...locks.filter(key=>(legacy||key!==k)&&Object.hasOwn(selected,key)&&!Object.hasOwn(f,key)),
 ])];
 if(unavailableLocks.length)throw Error(unlockCastSlotsMessage(unavailableLocks,profile,source));
 const edit=legacy?{selection:f,redrawn:[]}:prepareCastRowEdit(profile,f,{rowId:k,value,random,lockedRows:locks,
  manual:effectiveManual,seed,exploration:pref.exploration});
 if(!edit||!keys.every(key=>Object.hasOwn(edit.selection,key))){
  throw Error(t(random?'没有其他可用候选':'当前设计库没有可用的{label}，请选择其他素材。',{label:label(k,source)}));
 }
 const result=generate(profile,seed,{fixed:edit.selection,manual:effectiveManual,exploration:pref.exploration});
 const origins=legacy?.carried.origins??context.origins;
 const replaced=new Set(legacy?.carried.redrawn??context.redrawn);
 for(const key of Object.keys(selected)){
  const origin=origins?.get(key)??key;
  if(!Object.hasOwn(f,key)&&Object.hasOwn(sel(),origin)&&describeRow(source,origin))replaced.add(origin);
 }
 const previousPresentation=currentPresentation();
 rememberCast(random?'reroll':'edit');
 model.manualMaterials=manual;
 if(archivedEntry)archive[archivedEntry.id]=archivedEntry;
 model.archivedManualMaterials=archive;
 if(migrated)applyCarriedLocks(model,random?locks:[...new Set([...locks,...keys])],result.selection);
 if(describeRow(profile,k)?.kind==='style'&&random)pref.style=result.selection[k];
 // The catalogue number stays: an edited slot is a variant of the same cast.
 const [receiptKey]=keys;
 const changed=legacy?[...new Set([
  ...legacy.carried.adjusted,...[...origins].filter(([,origin])=>legacy.redrawn.includes(origin)).map(([key])=>key),
 ])]:edit.redrawn;
 const saved=commit(cur().seed,result,'edit',receiptKey,{lock:!random,changed});
 if(random)announce(t('已重抽{label}：{value}',{label:label(k,source),value:keys.map(key=>short(key,sel())).join(' · ')}));
 else {
  const castId=cur().id;
  showEditReceipt(receiptKey,true);
  if(message)void saved.then(ok=>{if(ok&&cur().id===castId&&editReceipt?.key===receiptKey)showEditReceipt(receiptKey,true,message)});
 }
 reportRedrawn([...replaced],source);
 notify(()=>castEditAdjustment(profile,changed));
 matchChangedPresentation(previousPresentation);
}
function choicesFor(k,s,profile=characterProfile(),manual=manualFor(s,model.manualMaterials,profile)){return materialChoices(profile,k,s,manual)}
function entryText(k,s,entry,profile,manual=manualFor(s,model.manualMaterials,profile),language=lang,preferName=false){
 return castEntryText({key:k,selection:s,entry,profile,manual,language,preferName,schemaOneBase});
}
function labelFor(k,s,profile=characterProfile(),manual=manualFor(s,model.manualMaterials,profile)){
 const entry=choicesFor(k,s,profile,manual).find(choice=>choice.id===s[k]);
 return entryText(k,s,entry,profile,manual)||t('无');
}
const named=(dict,id)=>Object.hasOwn(dict,id)?dict[id]:undefined;
function short(k,s,profile=characterProfile(),manual=manualFor(s,model.manualMaterials,profile),language=lang){
 const entry=choicesFor(k,s,profile,manual).find(choice=>choice.id===s[k]);
 return entryText(k,s,entry,profile,manual,language,true)||t('无',undefined,language);
}
function paletteInks(profile,selection,manual){
 const palette=rowsFor(profile).find(row=>row.kind==='palette');
 if(!palette)return [];
 const id=selection[palette.id];
 const entry=choicesFor(palette.id,selection,profile,manual).find(option=>option.id===id);
 if(entry?.colors)return ['main','sub','accent'].map(role=>entry.colors[role]?.hex).filter(Boolean);
 return profile.schemaVersion===1?named(schemaOneColors,id)??[]:[];
}
// ---------- Studio: the instrument and the ephemeris ----------
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
let instrument,shownSelection=null,similar=false,reading=null,rateUndo=null,
 copyTimer,promptUndo=null,promptGenerationError=null,castEditor=null,editReceipt=null,editReceiptTimer;
function announce(message){
 setLiveRegionText($('castStatus'),message,{repeat:true});
}
function announceCast(){
 const s=sel(),values=leadSlotIds(characterProfile()).slice(0,3).map(key=>short(key,s));
 const number=catalogueNumber(cur());
 if(values.length===3){
  const [first,second,third]=values;
  announce(t('新角色 {number}：{first}、{second}、{third}',{number,first,second,third}));
 }else announce([t('新角色 {number}',{number}),...values].join(' · '));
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
 const previous=cur(),previousSelection=sel(),previousProfile=storedProfile(previous),previousText=new Map(
  slotIds(previousProfile).map(key=>[key,short(key,previousSelection,previousProfile)])
 );
 restoreCapturedCast(model,snapshot);
 similar=snapshot.similar;promptUndo=snapshot.promptUndo;
 resetPromptZone({preserveCompactView:true});
 const profile=characterProfile(),selection=sel();
 const changed=slotIds(profile).filter(key=>!Object.is(previousSelection[key],selection[key])
  ||previousText.get(key)!==short(key,selection,profile));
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
 if(motion!=='none')instrument.cast({seed:cur().seed,colors:paletteInks(profile,s),kind:motion});
 instrument.locks(studioSlotIds().filter(key=>isLocked(key)));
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
  const profile=snapshot?localizedProfile(snapshot.profiles[record.profileId]??model.profiles[model.library]):characterProfile();
  const material=snapshot?Object.fromEntries(Object.entries(snapshot.materials).map(([slot,entries])=>[slot,[...entries.values()]])):undefined;
  const {dark,light}=tritone(paletteInks(profile,record.selection,material));
  trigger.style.setProperty('--cast-ink-dark',`rgb(${light.join(', ')})`);
  trigger.style.setProperty('--cast-ink-light',`rgb(${dark.join(', ')})`);
  const phase=phaseLitPath(phaseOf(record.seed));
  trigger.innerHTML='<svg class="phase-glyph" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><path d="'+phase+'"/><circle cx="50" cy="50" r="46"/></svg>';
  item.append(trigger);
  const values=leadSlotIds(profile).slice(0,2).map(slot=>short(slot,record.selection,profile,material));
  const {description,accessibleName}=describeRecentCast(t,current,number,values);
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
function syncRows(sections){
 const body=$('castRows');
 const layout=JSON.stringify(sections.map(({id,rows})=>[id,rows.map(row=>row.id)]));
 if(studioRowLayout===layout)return false;
 const ids=sections.flatMap(({rows})=>rows.map(row=>row.id));

 const existing=[...body.querySelectorAll('tr[data-key]')];
 const active=document.activeElement;
 const focusedRow=active?.closest?.('tr[data-key]');
 const editorPanel=document.querySelector('.cast-editor[data-key]');
 const editorKey=editorPanel?.dataset.key;
 const focusKey=focusedRow?.dataset.key??(editorPanel?.contains(active)?editorKey:undefined);
 const oldIndex=existing.findIndex(row=>row.dataset.key===focusKey);
 instrument.setKeys(ids);
 const pointer=pointerReading.current();
 if([pointer.targetKey,pointer.readingKey].some(key=>key!==null&&!ids.includes(key)))resetPointerReading();

 if(editorKey){
  castEditor?.close({restoreFocus:false});
  castEditor=null;
 }

 const existingByKey=new Map(existing.map(row=>[row.dataset.key,row]));
 const byKey=new Map(ids.map(id=>[id,existingByKey.get(id)??createStudioRow(id)]));
 const groupRow=id=>{
  const group=document.createElement('tr');
  group.className='group';
  group.dataset.group=id;
  group.setAttribute('role','row');
  group.innerHTML='<th colspan="4" scope="colgroup" role="rowheader"></th>';
  return group;
 };
 const children=sections.flatMap(({id,rows})=>{
  const entries=rows.map(row=>byKey.get(row.id));
  return id===null?entries:[groupRow(id),...entries];
 });
 body.replaceChildren(...children);
 studioRowLayout=layout;

 if(focusKey){
  const row=byKey.get(focusKey)??body.querySelectorAll('tr[data-key]')[Math.max(0,Math.min(oldIndex,ids.length-1))];
  const replacement=row?.querySelector('.val');
  (replacement??$('seedButton')).focus({preventScroll:true});
 }
 return true;
}
function updateRows(motion='none',changed=[],profile=characterProfile()){
 const s=sel(),context=editContext(),manual=manualFor(s,model.manualMaterials,profile);
 const sections=studioSettingSections(context.target,profile);
 const rebuilt=syncRows(sections);
 const targetSelection=context.migrated?studioCastSelection(model,context.target):s;
 const targetManual=manualFor(context.selection,model.manualMaterials,context.target);
 const targetAvailable=availableSelection(context.target,context.selection,targetManual);
 const historicalAvailable=context.migrated?availableSelection(profile,s,manual):null;
 const inks=paletteInks(profile,s,manual);
 const rows=[...$('castRows').querySelectorAll('tr[data-key]')];
 const animate=(motion==='cast'||motion==='edit'||motion==='restore')&&!reduced();
 // Sample in-flight effects together before changing any rows.
 const animated=animate?rows.filter(row=>changed.includes(row.dataset.key)).map(row=>{
  const text=row.querySelector('.val-text');
  return {text,from:developmentStart(text)};
 }):[];
 for(const row of rows){
  const k=row.dataset.key,edit=slotEditContext(k,context),target=edit.target;
  const name=label(k,target),locked=isLocked(k,target);
  const storedRow=describeRow(profile,k);
  const valueProfile=storedRow?profile:target,valueSelection=storedRow?s:targetSelection;
  const valueManual=storedRow?manual:targetManual;
  row.querySelector('.lbl').textContent=name;
  row.classList.toggle('is-locked',locked);
  row.querySelector('.val').title=labelFor(k,valueSelection,valueProfile,valueManual);
  const text=row.querySelector('.val-text'),parts=[short(k,valueSelection,valueProfile,valueManual)];
  if(storedRow?.kind==='palette'&&inks.length)parts.push(swatches(inks));
  if(k==='branch'&&!locked){const tag=document.createElement('span');tag.className='auto-tag';tag.textContent=t('自动');parts.push(tag)}
  text.replaceChildren(...parts);
  const archivedNote=row.querySelector('.archived-note');
  const archivedLocked=isArchivedLockedValue(model,k);
  const availableInLibrary=archivedLocked&&materialChoices(context.target,k,context.selection,model.manualMaterials).some(entry=>entry.id===s[k]);
  archivedNote.hidden=!archivedLocked||availableInLibrary;
  if(!archivedNote.hidden)archivedNote.textContent=t('素材已从设计库删除');
  const lock=row.querySelector('[data-lock]'),roll=row.querySelector('[data-roll]');
  const fixedPreset=isFixedCastPreset(describeRow(target,k));
  lock.setAttribute('aria-pressed',locked);
  if(fixedPreset||!locked&&!Object.hasOwn(model.profiles,cur().profileId)&&!Object.hasOwn(s,k))lock.setAttribute('aria-disabled','true');
  else lock.removeAttribute('aria-disabled');
  lock.setAttribute('aria-label',t('锁定{label}',{label:name}));lock.title=fixedPreset?t('固定'):lock.getAttribute('aria-label');
  roll.setAttribute('aria-label',t('重抽{label}',{label:name}));
  const historicalOnly=edit!==context;
  const available=historicalOnly?historicalAvailable:targetAvailable;
  const rerollManual=historicalOnly?manual:targetManual;
  const candidates=historicalOnly?legacyChoices(k,context,edit.selection,rerollManual):pool(target,k,available,rerollManual)??[];
  const canReroll=!locked&&hasCastRowReroll(target,available,{rowId:k,lockedRows:edit.locks,manual:rerollManual,
   choices:historicalOnly?candidates.map(entry=>entry.id):undefined});
  const reason=fixedPreset?t('固定'):locked?t('请先解锁{label}',{label:name}):canReroll?''
   :t(candidates.length===1?'{label}只有一个候选。':'没有其他可用候选',{label:name});
  roll.setAttribute('aria-disabled',Boolean(reason));
  if(reason)roll.setAttribute('aria-description',reason);
  else roll.removeAttribute('aria-description');
  roll.title=reason||roll.getAttribute('aria-label');
  const oddsProfile=context.migrated&&storedRow?profile:target;
  row.querySelector('.odds-value').textContent=castWeightLabel(describeRow(oddsProfile,k),
   formatShare(weightShare(oddsProfile,k,valueSelection,valueManual)),t('固定'));
  updateEditReceipt(row);
  if(motion==='restore'&&changed.includes(k))replay(roll,'spin');
 }
 animated.forEach(({text,from},index)=>develop(text,motion==='cast'?360+45*index:0,from));
 const groupLabels=new Map(sections.map(({id,label})=>[id,label]));
 for(const group of $('castRows').querySelectorAll('tr.group'))group.firstElementChild.textContent=localizedText(groupLabels.get(group.dataset.group),lang);
 $('unlock').hidden=!castLockedKeys().length;
 $('unlock').title=t(isLocked('style')?'解锁角色设定，保留画风锁定':'全部解锁');
 updateRollState();
 if(rebuilt)syncReading(true);
}
function promptLockActive(){
 return isPromptLockEffective(pref.promptLock,compactStudio.matches);
}
function applyGeneratedPrompt(patch){
 Object.assign(model,patch);
 Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
}
function generateLockedPrompt(){
 const patch=prepareLockedPrompt(model,promptLockActive(),generateCastPrompt,Date.now());
 if(!patch)return false;
 applyGeneratedPrompt(patch);
 return true;
}
function setPromptZone(requested){
 const studio=$('studio'),zone=$('promptZone'),button=$('generatePrompt');
 const lock=$('promptLock'),close=$('closePrompt');
 const drawerOpen=studio.dataset.imageDrawer==='open';
 const compact=compactStudio.matches;
 const locked=promptLockActive();
 const drawerBlocksPrompt=drawerOpen&&!normalizeImageDrawerPrefs(pref,compact).pinned;
 const {open,exposed}=studioPromptState(hasGeneratedPrompt(cur()),requested,drawerBlocksPrompt,locked);
 syncGeneratePromptLabel();
 const designZones=studio.querySelectorAll('.moon-zone, .settings-zone');
 const activeElement=document.activeElement;
 const focusInside=zone.contains(activeElement);
 const focusDestination=promptFocusDestination({
  open:compact?open:exposed,
  compact,
  focusInControls:[...designZones].some(section=>section.contains(activeElement)),
  focusInPrompt:focusInside,
 });
 const state=open?'open':'closed';
 if(studio.dataset.prompt!==state){
  studio.dataset.prompt=state;
  if(pageShown&&currentPage==='studio')sky.moveTo('studio',open,'prompt');
 }
 zone.inert=!exposed;
 for(const section of designZones)section.inert=compact&&open;
 zone.setAttribute('aria-hidden',!exposed);
 button.setAttribute('aria-expanded',exposed);
 lock.hidden=compact;
 lock.setAttribute('aria-pressed',locked);
 button.hidden=close.hidden=$('generatePromptKey').hidden=locked;
 if(studio.hidden)return;
 if(locked&&exposed&&(activeElement===button||activeElement===close))lock.focus({preventScroll:true});
 if(!drawerOpen&&(focusDestination==='close'||(compact&&open&&activeElement===lock)))close.focus({preventScroll:true});
 if(!locked&&(!compact||!drawerOpen)&&focusDestination==='generate')button.focus({preventScroll:true});
}
function syncGeneratePromptLabel(){
 const button=$('generatePrompt');
 const text=button.firstElementChild;
 const key=generatePromptButtonLabel(hasGeneratedPrompt(cur()),compactStudio.matches);
 const label=t(key);
 const accessibleLabel=key==='生成'?t('生成提示词'):label;
 text.dataset.i18n=key;
 if(text.textContent!==label)text.textContent=label;
 button.setAttribute('aria-label',accessibleLabel);
 button.title=accessibleLabel;
}
function resetPromptZone({preserveCompactView=false}={}){
 const generated=generateLockedPrompt();
 showPromptGenerationError(null);
 const promptExists=hasGeneratedPrompt(cur());
 const requested=preserveCompactView
  ?restoredStudioPromptRequest(promptExists,$('studio').dataset.prompt==='open',compactStudio.matches)
  :initialStudioPromptRequest(promptExists,compactStudio.matches);
 setPromptZone(requested);
 return generated;
}
function syncPromptLock(){
 const generated=generateLockedPrompt();
 if(generated)showPromptGenerationError(null);
 setPromptZone($('studio').dataset.prompt==='open');
 return generated;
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
// The prompt develops with the new cast and keeps the current row's phrase in view.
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
 imageViews?.refreshBackgroundOmission();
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
 return record&&saveCastDesignFeedback(model,record,feedback)?persist():false;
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
 const context=editContext(),slot=slotEditContext(key,context),{selection,target:profile}=slot;
 const manual=manualFor(selection,model.manualMaterials,profile);
 const currentProfile=describeRow(context.source,key)?context.source:profile;
 const currentSelection=studioCastSelection(model,currentProfile),currentManual=manualFor(currentSelection,model.manualMaterials,currentProfile);
 const recent=slot===context?[...(manual[key]||[])].reverse():[];
 const entries=slot===context?[...recent,...(pool(profile,key,selection,manual)??[])]:legacyChoices(key,context,selection,manual);
 if(slot!==context&&!entries.length)throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(key,currentProfile)}));
 const choices=[...entries];
 if(key==='branch')choices.unshift({id:null,zh:'自动',auto:true});
 if(describeRow(profile,key)?.probability)choices.unshift({id:null,zh:'无'});
 const current=choicesFor(key,currentSelection,currentProfile,currentManual).find(entry=>entry.id===currentSelection[key])
  ?? (currentSelection[key]===null?{id:null}:undefined);
 const englishText=choice=>choice?.en||named(dictionary,choice?.zh)?.[0]||'';
 const displayChoice=(choice,language)=>{
  const candidate={...selection,[key]:choice?.id};
  return entryText(key,candidate,choice,profile,manual,language);
 };
 const choicePresentation=(choice,language)=>{
  const palette=describeRow(profile,key)?.kind==='palette'&&paletteChoicePresentation(choice,language,displayChoice);
  return palette||namedChoicePresentation(choice,language,displayChoice);
 };
 const displayText=(choice,language=lang)=>{
  if(choice?.id===null)return t(choice.zh,undefined,language);
  return choicePresentation(choice,language)?.name||displayChoice(choice,language);
 };
 const editor=mountCastEditor({trigger:opener,row:opener.closest('tr'),key,label:label(key,profile),choices,current,
  language:lang,getLanguage:()=>lang,getLabel:()=>label(key,profile),
  isAuto:key==='branch'&&!isLocked(key),t,englishText,manualTextLimit,
  getHorizontalBoundary:()=>$('studio').dataset.imageDrawer==='open'?opener.closest('.settings-zone').getBoundingClientRect():null,
  displayText,
  descriptionText:displayChoice,
  manualFallbackText:(choice,language)=>choice?.name&&describeRow(profile,key)?.kind!=='palette'
   ?displayChoice(choice,language):displayText(choice,language),
  renderChoice:(choice,language,option,name)=>{
   const presentation=choicePresentation(choice,language);
   return describeRow(profile,key)?.kind==='palette'
    ?renderPaletteChoice(option,name,presentation)
    :renderNamedChoice(option,name,presentation);
  },
  weightLabel:choice=>choice.auto?'':castWeightLabel(describeRow(profile,key),
   formatShare(weightShare(profile,key,{...selection,[key]:choice.id},manual)),t('固定')),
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
function dl(name,obj){downloadJSON(name,JSON.stringify(obj,null,2))}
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
  return ['zh','en','ja'].flatMap(language=>[
   entryText(key,selection,entry,profile,manual,language),
   entryText(key,selection,entry,profile,manual,language,true),
  ]);
 });
 return [catalogueNumber(record),promptHistorySearchText(record,model.profiles),...values].join(' ');
}
function records(){
 const filtered=filterPromptHistory(model.history,{...historyFilter(),target:'design',searchText:historySearchText}).reverse();
 historyManagement.updateVisible(filtered,historyContext());
 promptRows=renderPromptHistory($('records'),filtered,{describe:describeHistoryRecord,locale:document.documentElement.lang,
  selectionMode:historyManagement.active,selectedIds:historyManagement.selectedIds,
  onToggleSelection:(id,checked,options)=>historyManagement.toggle(id,checked,options),
  onDelete:(record,opener)=>confirmHistoryDeletion({kind:'prompt',records:[record],opener}),
 });
 const empty=!filtered.length;
 $('promptHistoryEmpty').hidden=!empty;
 const message=empty
  ? t(model.history.length?'没有符合筛选条件的提示词记录。':'还没有提示词记录。')
  : t('显示 {n} 条提示词记录。',{n:filtered.length});
 setLiveRegionText($('ratingFilterStatus'),message);
 $('promptHistoryEmpty').textContent=empty?message:'';
}
function updateTitle(){
 document.title=t({studio:'月光剧场 · 角色提示词生成器',library:'设计库 · 月光剧场',history:'历史记录 · 月光剧场',tools:'工具 · 月光剧场',settings:'设置 · 月光剧场'}[currentPage]);
}
function page(key) {
 promptDrafts.flush();
 const enteringStudio=key==='studio'&&(!pageShown||currentPage!=='studio');
 if(currentPage==='tools'&&key!=='tools')toolsPage.close();
 if(enteringStudio&&compactStudio.matches)setPromptZone(false);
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
 if(!pageShown||key!==currentPage)trackPage(key);
 pageShown=true;
 currentPage=key;
 updateTitle();
 for (const id of ['studio','library','history','tools','settings']) {
  const section=$(id);
  section.hidden=id!==key;
  if(section.hidden&&section.classList.contains('is-sky-clearing')){
   section.classList.remove('is-sky-clearing');
   section.inert=false;
  }
 }
 $('studioFooter').hidden=key!=='studio';
 if(key!=='studio'){
  aiFill.close();
  imageDrawer.close({restoreFocus:false,reason:'page'});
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
  showRestoreStatus(restorePending&&restorePending.id===cur()?.id?restorePending.message:undefined);
  restorePending=undefined;
  syncReading(true);
  if(enteringStudio)restorePinnedImageDrawer();
 }
 if(key==='library')libraryPage.refresh();
 if(key==='tools')toolsPage.open();
 if(key==='settings'){
  refreshAnalyticsSettings();
  void backupView.refreshRemovedCount();
 }
 if(key==='history'){
  $('historyBanner').loading='eager';
  showHistoryTab(historyIndex);
 }
 else{historyManagement.exit({focus:false});imageViews.hideHistory()}
 return entrance;
}
function showRestoreStatus(message){
 clearTimeout(restoreTimer);
 restoreStatusKey=message;
 setLiveRegionText($('restoreStatus'),message?t(message):'',{repeat:Boolean(message)});
 if(message)restoreTimer=setTimeout(()=>showRestoreStatus(),3200);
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
instrument=mountInstrument($('dial'),{keys:studioSlotIds(),text:t,label,onFirstFrame:()=>bootCurtain.milestone('moon')});
const sky=mountSky($('sky'));
const compactStudio=window.matchMedia(COMPACT_QUERY);
compactStudio.addEventListener('change',()=>{
 if(syncPromptLock()){
  renderCurrentPrompt();
  void persist();
 }
 if(pageShown&&currentPage==='studio'&&imageDrawer?.isPinned){
  if(imageDrawer.isOpen)saveImageDrawerPrefs(true,true);
  else restorePinnedImageDrawer();
 }
});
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
  applyGeneratedPrompt(patch);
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
$('promptLock').onclick=()=>{
 if(compactStudio.matches)return;
 pref.promptLock=!promptLockActive();
 if(syncPromptLock())renderCurrentPrompt();
 void persist();
 announce(t(pref.promptLock?'提示词栏已锁定，抽取后自动生成提示词。':'提示词栏已解锁。'));
};
function closePrompt(){
 if(promptLockActive())return;
 promptDrafts.flush();
 setPromptZone(false);
}
$('closePrompt').onclick=closePrompt;
// The Nº title opens the seed editor in place.
const seedForm=$('seedForm'),seedHint=$('seedHint');
let seedError,seedRollAttempted=false;
const seedReplayHint='已保存的种子在符合当前锁定值时重现原始角色，否则按当前设计库、设置和锁定值抽取。';
function currentRollState(){
 const profile=libraryProfile();
 return seedRollState(!seedForm.hidden,canRollCast(slotIds(profile),key=>isLocked(key,profile)),seedRollAttempted);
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
 $(promptLockActive()?'promptLock':'generatePrompt').focus({preventScroll:true});
 announce(t(isLocked('style')?'已解锁全部角色设定，画风保持锁定':'已解锁全部角色设定'));
};
$('slots').onclick=e=>{
 const b=e.target.closest('button');if(!b)return;
 attempt(()=>{
  if(b.dataset.edit)choose(b.dataset.edit,b);
  if(editReceipt&&b.dataset.undoEdit===editReceipt.key)restoreSessionCast();
  if(b.dataset.roll&&b.getAttribute('aria-disabled')!=='true'){replay(b,'spin');setSlot(b.dataset.roll,null,true)}
  if(b.dataset.lock&&b.getAttribute('aria-disabled')!=='true'){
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
  imageDrawer.close({restoreFocus:false,reason:'clipboard'});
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
 else if(key==='g'&&!promptLockActive()){event.preventDefault();generatePrompt()}
 else if(key==='c'&&hasGeneratedPrompt(cur())){event.preventDefault();copyPrompt()}
});
$('exportConfig').onclick=()=>{
 dl('moonlight-theater-design-library.json',exportDesignLibrary(libraryProfile(),model.manualMaterials,pref.exploration));
};
$('import').onclick=()=>$('file').click();
$('libraryUpdate').onclick=event=>showLibraryUpdate(event.currentTarget);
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
    +'<div><button type="button" class="secondary" data-mode="replace">'+esc(t('替换设计库'))+'</button><p>'+esc(t('改用文件里的素材、设置与手动条目。当前角色会随设计库转换，历史记录会保留。'))+'</p></div></div>';
  },$('import'));
  $('dbody').onclick=event=>{
   const mode=event.target.closest('[data-mode]')?.dataset.mode;
   if(!mode)return;
   attempt(()=>{
    const {profile,manual,skippedRows=[]}=importDesignLibrary(libraryProfile(),model.manualMaterials,incoming,mode,Object.values(model.profiles));
    const replace=mode==='replace';
    const dormant=replace?Object.fromEntries(Object.entries(model.manualMaterials).filter(([row])=>!describeRow(profile,row))):{};
    const saved=saveLibrary(profile,{replace,manual:{...dormant,...manual},imported:true,
     ...(replace&&{exploration:profile.settings.exploration})});
    closeDialog();
    void saved.then(ok=>{
     if(!ok)return;
     libraryPage.refresh({clearUndo:true});
     notify(()=>skippedRows.length
      ?t('已合并设计库。已跳过分类：{rows}。',{rows:skippedRows.map(key=>label(key,incoming)).join(t('、'))})
      :t(replace?'已替换设计库':'已合并设计库'),skippedRows.length?'warning':'success');
    });
   },{libraryImport:true});
  };
 }catch(error){showError(()=>t('导入失败：{message}',{message:localizeAppError(error,{libraryImport:true,profile:libraryProfile()})}))}
};
$('records').onclick=event=>{
 const button=event.target.closest('[data-restore]');if(!button)return;
 const record=model.history.find(entry=>entry.id===button.dataset.restore);
 if(!record)return;
 const saved=restoreCastWithPresentation(currentPresentation,matchChangedPresentation,()=>{
  if(cur()?.id!==record.id)rememberCast('history-restore');
  else{promptDrafts.flush();clearEditReceipt()}
  if(restoreHistoryCast(model,record,libraryProfile())===false)return false;
  promptUndo=null;
  similar=false;
  resetPromptZone();
  const persisted=persist();draw('cast');announceCast();
  return persisted;
 });
 if(saved===false)return;
 location.hash='studio';
 void saved.then(ok=>{
  if(!ok||cur().id!==record.id)return;
  const message='已恢复角色设定和编辑文本';
  if(currentPage==='studio')showRestoreStatus(message);
  else restorePending={id:record.id,message};
 });
};
const dialog=$('dialog');
function addImageReference(file){
 const {added,error,message}=imageViews.addReference(file);
 if(added||error)notify(message,added?'success':'error');
 return added;
}
const aiFill=mountAiFillDialog({
 dialog,template:$('aiFillTemplate'),title:$('dtitle'),body:$('dbody'),status:$('dstatus'),
 showDialog,closeDialog,getLibrary:aiFillLibrary,preparePreview:prepareStudioAiFill,
 describePreview:describeStudioAiFill,apply:applyStudioAiFill,
 addReference:addImageReference,
});
$('openAiFill').onclick=event=>{
 castEditor?.close();
 aiFill.open(event.currentTarget);
};
$('close').onclick=closeDialog;
dialog.onclose=()=>{
 if(dialog.open)return;
 aiFill.clear();
 if(releaseDialog&&!releaseDialog.decided)void declineLibraryUpdate(releaseDialog.offer);
 releaseDialog=null;
 $('dbody').removeAttribute('aria-busy');
 $('dbody').onclick=null;
 if(dialogOpener===$('libraryUpdate')&&dialogOpener.hidden)dialogOpener=$('import');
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
  if(outside(e)&&dialog.getAttribute('closedby')!=='none')closeDialog();
 };
 dialog.onpointercancel=e=>{if(e.pointerId===outsidePointer)outsidePointer=undefined};
}
if(!cur())make('new');
else{
 if(resetPromptZone())void persist();
 draw();
}
const libraryPage=mountLibraryPage({
 index:$('libraryIndex'),materials:$('libraryMaterials'),rules:$('libraryRules'),
 recoveryActions:$('libraryActions'),getUnreadableLibrary:unreadableLibraryRecovery.read,
 exportUnreadableLibrary,removeUnreadableLibrary(){
  try{unreadableLibraryRecovery.remove();syncUnreadableLibrarySettings();return true}
  catch{showError(()=>t('操作失败，请重试。'));return false}
 },
 getProfile:libraryProfile,getManual:()=>model.manualMaterials,getSelection:()=>editContext().selection,getExploration:()=>pref.exploration,
 getLockedOutfit:()=>fixed().outfit,
 getBuiltInBranch:id=>(libraryProfile().schemaVersion===1?schemaOneBase??base:base).branches.find(branch=>branch.id===id),
 saveProfile:saveLibrary,
 saveManual(manual,removedEntries=[]){
  const archived=model.archivedManualMaterials??=Object.create(null);
  for(const {entry} of removedEntries)archived[entry.id]=entry;
  model.manualMaterials=manual;
  return persist();
 },
 saveExploration(value){pref.exploration=value;return persist()},
});
function exportUnreadableLibrary(){
 try{unreadableLibraryRecovery.exportJSON()}
 catch{showError(()=>t('操作失败，请重试。'))}
}
function syncUnreadableLibrarySettings(){
 const action=$('exportUnreadableLibrarySettings');
 const hidden=unreadableLibraryRecovery.read()===null;
 if(hidden&&document.activeElement===action)focusPageHeading($('settings'));
 action.hidden=hidden;
}
function refreshUnreadableLibraryActions(){
 libraryPage.refreshRecoveryActions();
 syncUnreadableLibrarySettings();
}
$('exportUnreadableLibrarySettings').addEventListener('click',exportUnreadableLibrary);
window.addEventListener('storage',event=>{if(event.key===unreadableLibraryKey||event.key===null)refreshUnreadableLibraryActions()});
refreshUnreadableLibraryActions();
const cloudHistory=createCloudHistory();
function imageRatingsForHistory(record){
 return findImageRatings([...model.history,...Object.values(model.imageRatingOwners)],record);
}
function getMaskContentRows(language=lang){
 if(!cur())return [];
 const selection=sel(),profile=characterProfile(),manual=manualFor(selection,model.manualMaterials,profile);
 return imageMaskContentRows(profile,selection,language,manual,id=>short(id,selection,profile,manual,language));
}
imageViews=initializeImages(()=>{
 const record=cur();
 if(!record)return null;
 const {id,seed,time,selection,variant}=record;
 return {generated:hasGeneratedPrompt(record),prompt:$('output').value,seed,language:lang,castId:id,
  castNo:formatSeed(seed,variant),castSnapshot:{id,seed,time,selection:{...selection}}};
},cloudHistory,{
 notify,
 shareContext:()=>({history:model.history,manualMaterials:model.manualMaterials,
  archivedManualMaterials:model.archivedManualMaterials,profile:libraryProfile(),languages}),
 getMaskContentRows,
 getPromptSource:()=>castPromptSource(cur()),
 getPresentationAspect:()=>currentPresentation()?.aspect,
 imageRatings:imageRatingsForHistory,
 ratingForImage(record,imageIndex){
  return feedbackForImageResult(imageRatingOwner(model,record),record.id,imageIndex)
   ??findImageRating([...model.history,...Object.values(model.imageRatingOwners)],record,imageIndex);
 },
 onRateImage(record,imageIndex,feedback){
  return saveImageResultFeedback(model,imageRatingOwner(model,record),record,imageIndex,feedback) && persist();
 },
 canRate:record=>Boolean(imageRatingOwner(model,record)),
 onDeleteRecord({record,opener}){return confirmHistoryDeletion({kind:'image',records:[record],opener})},
 onHistoryVisible(records,canDelete){
  if(!$('history').hidden&&historyIndex===1){
   historyManagement.setDeleteAvailable(canDelete);
   historyManagement.updateVisible(records,historyContext());
  }
 },
 onHistorySelect(id,checked,options){historyManagement.toggle(id,checked,options)},
 onRemoteHistoryChange(){if(currentPage==='settings')void backupView.refreshRemovedCount()},
 onReferenceAvailabilityChange(){toolsPage?.updateReferenceAvailability()},
});
toolsPage=mountToolsPage({
 root:$('tools'),
 async readHistory(){return listDenoiseHistoryFrames(await readImageHistory())},
 loadHistoryOriginal:(frame,{onProgress})=>loadDenoiseHistoryOriginal(frame,{cloudHistory,onProgress}),
 saveProcessedImage:imageViews.saveProcessedImage,
 canAddReference:imageViews.referenceAvailability,
 addReference:addImageReference,
});
window.addEventListener('pagehide',()=>{if(currentPage==='tools')toolsPage.close()});
window.addEventListener('pageshow',event=>{if(event.persisted&&currentPage==='tools')toolsPage.open()});
const historyTabs=[$('promptHistoryTab'),$('imageHistoryTab')];
const filterButtons=[...$('ratingFilter').querySelectorAll('[data-history-rating]')];
let historyIndex=0,promptRows,visibleHistoryContext;
function historyFilter(){
 return {rating:filterButtons.find(button=>button.getAttribute('aria-pressed')==='true').dataset.historyRating,query:$('historySearch').value};
}
function historyContext(){
 const {rating,query}=historyFilter();
 return JSON.stringify([historyIndex,rating,query]);
}
const historyManagement=mountHistoryManagement({
 container:$('history'),toolbar:$('history').querySelector('.history-controls'),
 onChange({reason,active,selectedIds,addedIds,removedIds}){
  if($('history').hidden)return;
  if(historyIndex===0){
   if(reason==='enter'||reason==='exit')records();
   else if(promptRows)patchPromptHistorySelection(promptRows,selectedIds,[...addedIds,...removedIds]);
  }else imageViews.setHistorySelection({mode:active,ids:selectedIds});
 },
 onDelete({kind,ids}){
  const selected=new Set(ids);
  const candidates=kind==='prompt'?model.history:imageViews.historyRecords();
  confirmHistoryDeletion({kind,records:candidates.filter(record=>selected.has(record.id)),batch:true,opener:document.activeElement});
 },
 onRate({ids,rating}){void rateSelectedPrompts(ids,rating)},
 onDownload({ids},options){return imageViews.downloadHistoryImages(ids,options)},
});
window.addEventListener('pagehide',()=>historyManagement.cancelDownload());
function refreshHistory(){
 if($('history').hidden)return;
 const context=historyContext();
 if(context!==visibleHistoryContext){
  visibleHistoryContext=context;
  historyManagement.updateVisible([],context);
 }
 if(historyIndex===0)records();
 else void imageViews.showHistory(historyFilter());
}
watchIndicator($('historyTabs'));
watchIndicator($('ratingFilter'));
function showHistoryTab(index, focus=false) {
 if(historyIndex!==index)historyManagement.exit({focus:false});
 historyIndex=index;
 historyManagement.setKind(index===0?'prompt':'image');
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

async function rateSelectedPrompts(ids,rating){
 try{
  await transactStoredModel(latest=>{
   const changed=ratePromptHistorySelection(latest,ids,rating);
   return {model:latest,commit:changed};
  });
 }catch(error){showError(()=>localizeAppError(error))}
}

async function deleteSelectedPrompts(request){
 try{
  return await transactStoredModel((latest,stored)=>removePromptHistorySelection(request,latest,Date.now(),stored),null);
 }catch(error){throw new Error(t('无法删除提示词记录，记录仍保留。'),{cause:error})}
}

async function confirmHistoryDeletion(request){
 if(dialog.open)return false;
 if(request.kind==='image'){
  try{request=await imageViews.readHistoryDeletionRequest(request)}
  catch(error){notify(()=>localizeAppError(error),'error');return false}
 }else{
  const records=request.records.map(({id,time,prompt,edits,seed})=>structuredClone({id,time,prompt,edits,seed}));
  request={...request,records};
 }
 return openHistoryDeletion(request,{
  dialog,title:$('dtitle'),body:$('dbody'),closeButton:$('close'),
  show:showDialog,shown:render=>dialogRender===render,
  clearError(){dialogError=undefined;setLiveRegionText($('dstatus'),'')},
  onError(message,shown){if(shown)showError(message);else notify(message,'error')},
  restoreFocus(opener){
   if(opener?.isConnected&&!opener.disabled&&!opener.closest('[hidden], [inert]')){
    opener.focus({preventScroll:true});
    return;
   }
   const viewerTitle=document.querySelector('dialog.image-viewer[open] #imageViewerTitle');
   if(viewerTitle)viewerTitle.focus({preventScroll:true});
   else if(currentPage==='history')historyManagement.focus();
   else if(currentPage==='studio'){
    const target=$('imageDrawer').hidden?$('imageDrawerHandle'):$('imageDrawerClose');
    target.focus({preventScroll:true});
   }
  },
  deletePrompts:deleteSelectedPrompts,
  deleteImages:imageViews.deleteHistoryImages,
 });
}

const backupView=initializeHistoryBackup({
 cloud:cloudHistory,
 historySyncButton:historyManagement.cloudSyncButton,
 setHistoryCloudSyncEnabled:historyManagement.setCloudSyncEnabled,
 drainCloudUploads:imageViews.drainCloudUploads,
 discardCloudUploadRetries:imageViews.discardCloudUploadRetries,
 notify,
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

$('historyBackup').addEventListener('focusin',event=>{
 if(!event.currentTarget.contains(event.relatedTarget))void backupView.refreshRemovedCount();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&currentPage==='settings')void backupView.refreshRemovedCount()});

const studio=$('studio');
function saveImageDrawerPrefs(pinned,open){
 if(pref.imageDrawerPinned===pinned&&pref.imageDrawerOpen===open)return;
 pref.imageDrawerPinned=pinned;
 pref.imageDrawerOpen=open;
 void persist();
}
function syncDrawerPresentation(){
 const promptOpen=studio.dataset.prompt==='open';
 setPromptZone(promptOpen);
}
function restorePinnedImageDrawer(){
 if(normalizeImageDrawerPrefs(pref,compactStudio.matches).open)imageDrawer.open(undefined,{focus:false});
}
imageDrawer=initializeImageDrawer({
 stage:studio,drawer:$('imageDrawer'),grip:$('imageDrawerGrip'),handle:$('imageDrawerHandle'),closeButton:$('imageDrawerClose'),
 pinButton:$('imageDrawerPin'),initialPinned:normalizeImageDrawerPrefs(pref).pinned,compactQuery:compactStudio,
 openers:[$('openImageDrawer')],translate:t,
 initialJobs:imageViews.getJobs(),
 subscribeJobEvents:listener=>imageViews.subscribeJobEvents(listener),
 onPinChange(pinned){
  saveImageDrawerPrefs(pinned,pinned&&imageDrawer.isOpen);
  syncDrawerPresentation();
  announce(t(pinned?'生图面板已固定':'已取消固定生图面板'));
 },
 onOpen(){
  if(imageDrawer.isPinned)saveImageDrawerPrefs(true,true);
  castEditor?.close({restoreFocus:false});
  syncDrawerPresentation();
  imageViews.openFeed();
 },
 onClose({reason,pinned}){
  if(pinned)saveImageDrawerPrefs(true,reason==='page');
  imageViews.closeOverlays();
  syncDrawerPresentation();
  if(location.hash==='#imageStudio')history.replaceState(history.state,'','#studio');
 },
});
mountSwipeBack({
 element:$('promptZone'),
 isEnabled:()=>compactStudio.matches
  &&studio.dataset.prompt==='open'
  &&$('imageDrawer').hidden,
 onSwipeBack:closePrompt,
});
setupAboutDialog($('aboutDialog'));
const sharedCastImport=mountSharedCastDialog({
 dialog:$('sharedCastDialog'),seed:$('sharedCastSeed'),rows:$('sharedCastRows'),prompt:$('sharedCastPrompt'),
 image:$('sharedCastImage'),accept:$('sharedCastAccept'),cancel:$('sharedCastCancel'),
 getRowKeys:()=>rowsFor(libraryProfile()).map(row=>row.id),
 describeSelection(selection){
  const profile=libraryProfile(),manual=manualFor(selection,model.manualMaterials,profile);
  return rowsFor(profile).filter(row=>Object.hasOwn(selection,row.id)).map(({id})=>{
   const valueId=selection[id];
   const entry=choicesFor(id,selection,profile,manual).find(choice=>choice.id===valueId);
   const value=valueId===null||valueId===''?t('无'):entry&&entryText(id,selection,entry,profile,manual,lang,true);
   return {label:label(id,profile),value};
  });
 },
 onAccept(payload){
  const record=restoreCastWithPresentation(currentPresentation,matchChangedPresentation,()=>{
   rememberCast('history-restore');
   castEditor?.close({restoreFocus:false});
   imageDrawer.close({restoreFocus:false});
   const imported=importSharedCast(model,payload,libraryProfile());
   promptUndo=null;
   rateUndo=null;
   similar=false;
   resetPromptZone();
   void persist();
   draw('cast');
   announceCast();
   return imported;
  });
  const message='已导入分享的角色。';
  if(location.hash==='#studio'){
   navigatePage();
   showRestoreStatus(message);
  }else{
   restorePending={id:record.id,message};
   location.hash='studio';
  }
 },
 onInvalid:()=>notify(()=>t('分享链接无效或已损坏。'),'error'),
});
onLanguageChange(()=>{
 promptDrafts.flush();
 updateTitle();
 draw();
 syncGeneratePromptLabel();
 if(promptGenerationError!==null)showPromptGenerationError(promptGenerationError);
 if(!seedForm.hidden)renderSeedHint();
 $('undoKey').textContent=t(undoShortcut(navigator.platform));
 castEditor?.refreshLanguage();
 instrument.refreshLanguage();
 libraryPage.refreshLanguage();
 syncLibraryUpdateControl();
 imageViews.refreshLanguage();
 imageDrawer.refreshLanguage();
 toolsPage.refreshLanguage();
 backupView?.refreshLanguage?.();
 historyManagement.refreshLanguage();
 notify.refreshLanguage();
 sharedCastImport.refreshLanguage();
 if(dialog.open&&dialogRender){
  const mode=document.activeElement?.dataset.mode;
  dialogRender();
  if(mode)$('dbody').querySelector('[data-mode="'+CSS.escape(mode)+'"]')?.focus({preventScroll:true});
  if(dialogError)setLiveRegionText($('dstatus'),dialogError());
 }
 if(restoreStatusKey)setLiveRegionText($('restoreStatus'),t(restoreStatusKey));
 if(currentPage==='history'&&historyIndex===0)records();
});
const refreshAnalyticsSettings=mountAnalyticsSettings({
 checkbox:$('analyticsEnabled'),description:$('analyticsDescription'),blockedNote:$('analyticsPrivacyBlocked'),
 status:$('analyticsSettingsStatus'),
});
const navigatePage=setupPageNavigation(page,document,window,(anchor,{focus})=>{
 promptDrafts.flush();
 if(anchor==='historyBackup'){
  const heading=$('historyBackupHeading');
  heading.scrollIntoView({block:'start',behavior:'instant'});
  heading.focus({preventScroll:true});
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
receiveShareFragment=sharedCastImport.receive;
if(pendingShareFragment){
 void receiveShareFragment(pendingShareFragment);
 pendingShareFragment=undefined;
}
bootCurtain.milestone('app');
unreadableLibraryRecovery.notify(notify);
enrichSchemaOneProfiles();
libraryDidChange();
const initialEyepiece=document.querySelector('#sky .aperture').getBoundingClientRect();
const compactEyepieceOutside=window.matchMedia(COMPACT_QUERY).matches
 &&(initialEyepiece.right<=0||initialEyepiece.left>=innerWidth);
if(!initialEyepiece.width||initialEyepiece.bottom<=0||initialEyepiece.top>=innerHeight||compactEyepieceOutside){
 requestAnimationFrame(()=>requestAnimationFrame(()=>bootCurtain.milestone('moon')));
}
