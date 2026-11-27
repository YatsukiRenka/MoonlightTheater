import {labels,optional,pool,materialChoices,availableSelection,generate,validate,promptValue,renderPrompt,withBuiltInJapanese} from './engine.mjs';
import {icon, glyph} from './icons.mjs';
import {initializeImages} from './images.mjs';
import {manualTextLimit, resolveManualMaterial} from './manual-materials.mjs';
import {exportDesignLibrary, importDesignLibrary, validateLibraryWeights} from './design-library.mjs';
import {mountLibraryPage} from './library-page.mjs';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createCloudHistory} from './cloud-history.mjs';
import {readHistoryLimits} from './history-limits.mjs';
import {feedbackForImageResult, feedbackForTarget, makePromptBackup, matchesLegacyImagePrompt, mergePromptBackup, ratingOwnerRecord, retainImageRatingOwners, trimPromptHistory, withFeedbackForImageResult, withFeedbackForTarget} from './prompt-history.mjs';
import {filterPromptHistory, findImageRating, findImageRatings, promptHistorySearchText, renderPromptHistory} from './history-page.mjs';
import {watchIndicator} from './moving-indicator.mjs';
import {setupDrawer} from './drawer.mjs';
import {mountToasts} from './toasts.mjs';
import {onWebLocksUnavailable} from './storage-locks.mjs';
import {startBootCurtain} from './boot-controller.mjs';
import {mountInstrument,phaseLitPath,phaseOf} from './instrument.mjs';
import {tritone} from './moon-surface.mjs';
import {setupPageNavigation} from './masthead.mjs';
import {deriveCast, describeRecentCast, findParentCast, formatSeed, formatShare, hasRerollCandidate, lastVariantNumber, matchesBuiltInText, phraseRange, releaseCastLocks,
 seedRollBlock, seedRollState, seededPresentation, seededStyle, studioDockState, supersededPromptEdit, weightShare} from './ephemeris.mjs';
import {canRollCast,captureCast,castLocksChanged,createCastSession,isCastSlotLocked,restoreCapturedCast,setCastLock,undoShortcut} from './cast-session.mjs';
import {mountCastEditor} from './cast-editor.mjs';
import {t, lang, languages, materialText, onLanguageChange} from './i18n.mjs';
import {dictionary} from './i18n-dict.mjs';
import {localizeAppError} from './app-errors.mjs';
import {setLiveRegionText} from './live-region.mjs';
import {createPromptDrafts} from './prompt-drafts.mjs';
import {onImageHistoryEviction} from './image-history.mjs';
import {createModelRevisionWriter, mergeCommittedModels, mergeModelChanges, mutateModelRevision, readStoredModel, sameStoredModel, writeModelRevision} from './model-persistence.mjs';
// Draws every native select in the dialogs and the image studio as a listbox.
import './fancy-select.mjs';
const bootCurtain=startBootCurtain();
const $=id=>document.getElementById(id),storage='yue-atelier-v1',base=validate(await (await fetch('./profile.json')).json());
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const label=k=>t(labels[k]);
const styleNames={clean_cel:'干净日系平涂',soft_pastel:'清透水色粉彩',graphic_cel:'平面赛璐璐'};
const paletteNames={strawberry:'草莓奶白',soda:'奶蓝苏打',lilac:'薰衣草紫',mint:'薄荷奶绿',ink_rose:'墨黑玫瑰',porcelain:'黑白瓷釉',apricot:'奶油杏黄',navy:'海军灰蓝',black_red:'黑白朱红',pearl:'雾紫珍珠',pop_coral:'珊瑚浅蓝',forest:'松石米白'};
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
let expanded=false,dialogOpener,dialogRender,dialogError,restorePending,restoreTimer,currentPage='studio';
const rowKeys=['palette','hair','expression','outfit','pose','silhouette','face','hairColor','eyeColor','headAccessory','nonhuman','legwear','footwear','prop','branch','style','presentation'];
const leadKeys=rowKeys.slice(0,5);
const newSeed=()=>crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const cur=()=>model.current,sel=()=>cur().selection;
// Branch and style keep their locks in the prefs, as before: a pinned branch (empty means auto), and a
// style that stays pinned unless pref.styleAuto is set. Every other lock is listed in model.locks.
if(model.locks.includes('branch')&&!pref.branch&&cur())pref.branch=cur().selection.branch;
model.locks=model.locks.filter(key=>key!=='branch'&&key!=='style');
const isLocked=k=>isCastSlotLocked(model,k);
const lockedKeys=()=>rowKeys.filter(isLocked);
const castLockedKeys=()=>lockedKeys().filter(key=>key!=='style');
const setLock=(key,locked)=>setCastLock(model,key,locked);
const castSession=createCastSession();
function manualFor(selection, manual=model.manualMaterials) {
 const archived=model.archivedManualMaterials;
 if(!archived)return manual;
 const selected={...manual};
 for(const key of Object.keys(labels)) {
  const entry=Object.hasOwn(archived,selection[key])?archived[selection[key]]:undefined;
  if(entry&&!manual[key]?.some(item=>item.id===entry.id))selected[key]=[...(manual[key]||[]),entry];
 }
 return selected;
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
  if(castLocksChanged(rowKeys,local,model))syncLockControls();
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
  if(castLocksChanged(rowKeys,local,model))syncLockControls();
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
   ||beforeCurrent?.selection?.palette!==externalCurrent?.selection?.palette
   ||beforeCurrent?.selection?.style!==externalCurrent?.selection?.style;
  const libraryChanged=beforeLibrary!==model.library||!sameStoredModel(beforeProfile,model.profiles?.[model.library])
   ||!sameStoredModel(local.manualMaterials,model.manualMaterials)||!sameStoredModel(local.prefs,model.prefs);
  const locksChanged=castLocksChanged(rowKeys,local,model);
  const historyChanged=!sameStoredModel(local.history,model.history)||!sameStoredModel(local.imageRatingOwners,model.imageRatingOwners);
  if(currentChanged&&model.current?.id===externalCurrent?.id){
   const castChanged=beforeCurrent?.id!==externalCurrent?.id;
   if(castChanged){castEditor?.close({restoreFocus:true});promptUndo=null;rateUndo=null;clearEditReceipt()}
   draw(castChanged?'restore':'none');
   if(!castChanged&&instrumentChanged)instrument.cast({seed:cur().seed,colors:named(colors,sel().palette)||[],style:sel().style,kind:'restore'});
  }else if(libraryChanged||locksChanged){
   syncLockControls();
  }
  if(currentPage==='library'&&libraryChanged)libraryPage.refresh();
  if(currentPage==='history'&&historyChanged)refreshHistory();
 });
 const handled=operation.catch(()=>storageFailure());
 modelWriteTail=handled.then(()=>undefined);
}
window.addEventListener('storage',event=>{if(event.key===storage&&event.newValue)try{receiveStoredModel(JSON.parse(event.newValue),event.oldValue)}catch{}});
modelChannel?.addEventListener('message',event=>receiveStoredModel(event.data));
function saveCurrent(){const i=model.history.findIndex(e=>e.id===cur().id);if(i>=0)model.history[i]=cur();return persist()}
let promptDraftSession;
try{promptDraftSession=sessionStorage}catch{}
const promptDrafts=createPromptDrafts(drafts=>{
 let changed=false;
 for(const {castId,language,value} of drafts){
  const index=model.history.findIndex(record=>record.id===castId);
  const record=cur()?.id===castId?cur():model.history[index];
  if(!record||record.edits?.[language]===value)continue;
  (record.edits??={})[language]=value;
  if(index>=0)model.history[index]=record;
  changed=true;
 }
 return changed?persist():true;
},{session:promptDraftSession});
promptDrafts.recover();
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
 return record.prompt[language]??renderPrompt(storedProfile(record),record.selection,language,manualFor(record.selection));
}
function storeLibrary(profile){
 model.library=profileId();model.profiles[model.library]=profile;
}
function pruneProfiles(){
 const used=new Set([model.library,...[cur(),...model.history].flatMap(entry=>[entry?.profileId,entry?.parentCast?.profileId])]);
 for(const id of Object.keys(model.profiles))if(!used.has(id))delete model.profiles[id];
}
function saveLibrary(profile){
 storeLibrary(profile);pruneProfiles();return persist();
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
 const s=result.selection,manual=manualFor(s);
 const prompt=result.prompt??{zh:renderPrompt(profile,s,'zh',manual),en:renderPrompt(profile,s,'en',manual)};
 const localized={...prompt,ja:prompt.ja??renderPrompt(profile,s,'ja',manual)};
 const pending=promptUndo?.language===lang?promptUndo.value:null;
 const undo=supersededPromptEdit(previous,localized,lang,pending);
 promptUndo=undo===null?null:{language:lang,value:undo};
 const derived=kind==='edit'?deriveCast(previous,model.history)
  :result.variantCount?{variantCount:result.variantCount}:{};
 model.active=profileId;
 model.current={id:crypto.randomUUID(),time:Date.now(),seed,algorithmVersion:1,profileVersion:profile.profileVersion,
  profileId,selection:{...s},prompt:localized,edits:{},language:lang,...derived};
 if(lock)setLock(key,true);
 model.history.push(cur());
 Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
 if(kind==='cast')similar=Boolean(result.similarityWarning);
 const saved=persist();draw(kind,key?[key]:undefined);
 if(kind==='cast')announceCast();
 return saved;
}
function make(kind){
 const replaying=kind==='replay',seed=replaying?$('seed').value:newSeed();
 if(!seed)throw Error(t('请先输入随机种子'));
 if(replaying){
  const parent=findParentCast(seed,cur(),model.history);
  if(parent&&Object.hasOwn(model.profiles,parent.profileId)){
   rememberCast('roll');
   if(pref.branch)pref.branch=parent.selection.branch;
   pref.style=parent.selection.style;
   commit(seed,{...parent,variantCount:lastVariantNumber(seed,cur(),model.history)});
   return;
  }
 }
 const profile=libraryProfile();
 const selected=fixed();
 const manual=manualFor(selected),f=availableSelection(profile,selected,manual);
 // An unlocked style rolls too (the engine alone would return to the default style).
 if(pref.styleAuto&&!Object.hasOwn(f,'style'))f.style=seededStyle(profile,seed);
 if(!Object.hasOwn(f,'presentation'))f.presentation=seededPresentation(profile,seed);
 const history=replaying?[]:model.history.map(entry=>entry.selection);
 const result=generate(profile,seed,{fixed:f,manual,exploration:pref.exploration,history});
 rememberCast('roll');
 model.locks=model.locks.filter(key=>Object.hasOwn(f,key));
 if(!f.branch)pref.branch='';
 pref.style=result.selection.style;
 commit(seed,result);
}
function slotSelection(k,value,manual){
 const selected={...sel()};
 delete selected[k];
 if(k==='palette'&&!manualFor({palette:value},manual).palette?.some(entry=>entry.id===value)){
  for(const color of ['hairColor','eyeColor'])if(!model.locks.includes(color))delete selected[color];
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
 if(!random)selected[k]=value;
 const effectiveManual=manualFor(selected,manual),f=availableSelection(profile,selected,effectiveManual);
 if(!random&&!Object.hasOwn(f,k))throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(k)}));
 const result=generate(profile,newSeed(),{fixed:f,manual:effectiveManual,exploration:pref.exploration,exclude:random?{[k]:s[k]}:{}});
 const replaced=rowKeys.filter(key=>Object.hasOwn(selected,key)&&!Object.hasOwn(f,key));
 const unlocked=replaced.filter(key=>model.locks.includes(key));
 rememberCast(random?'reroll':'edit');
 model.manualMaterials=manual;
 if(archivedEntry)(model.archivedManualMaterials??=Object.create(null))[archivedEntry.id]=archivedEntry;
 model.locks=model.locks.filter(key=>Object.hasOwn(f,key));
 if(k==='style'&&random)pref.style=result.selection.style;
 // The catalogue number stays: an edited slot is a variant of the same cast.
 const saved=commit(cur().seed,result,'edit',k,{lock:!random});
 if(random)announce(t('已重抽{label}：{value}',{label:label(k),value:short(k,sel())}));
 else {
  const castId=cur().id;
  showEditReceipt(k,true);
  if(message)void saved.then(ok=>{if(ok&&cur().id===castId&&editReceipt?.key===k)showEditReceipt(k,true,message)});
 }
 if(replaced.length||unlocked.length)notify(()=>[
  replaced.length&&t('当前设计库的素材有变化，已一并重抽「{labels}」。',{labels:replaced.map(label).join(t('、'))}),
  unlocked.length&&t('已解除「{labels}」的锁定。',{labels:unlocked.map(label).join(t('、'))}),
 ].filter(Boolean).join(' '));
}
function choicesFor(k,s,profile=characterProfile(),manual=manualFor(s)){return materialChoices(profile,k,s,manual)}
function labelFor(k,s,profile=characterProfile(),manual){return materialText(choicesFor(k,s,profile,manual).find(e=>e.id===s[k]))||t('无')}
const named=(dict,id)=>Object.hasOwn(dict,id)?dict[id]:undefined;
function short(k,s,profile=characterProfile(),manual){
 const id=s[k];
 const name=k==='palette'?named(paletteNames,id):k==='style'?named(styleNames,id):k==='presentation'&&id==='white_fullbody'?'白底单人全身立绘':'';
 const entry=choicesFor(k,s,profile,manual).find(choice=>choice.id===id);
 if(name&&matchesBuiltInText(entry,pool(base,k,s).find(choice=>choice.id===id)))return t(name);
 return materialText(entry)||t('无');
}
const swatches=id=>'<span class="swatches">'+(named(colors,id)||[]).map(color=>'<span class="swatch" style="background:'+color+'"></span>').join('')+'</span>';

// ---------- Studio: the instrument and the ephemeris ----------
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
let instrument,shownSelection=null,similar=false,reading=null,rateUndo=null,
 copyTimer,promptUndo=null,castEditor=null,editReceipt=null,editReceiptTimer;
function announce(message){
 setLiveRegionText($('castStatus'),message,{repeat:true});
}
function announceCast(){
 const s=sel(),[first,second,third]=leadKeys.slice(0,3).map(key=>short(key,s));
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
 const previous=cur(),oldText=rowKeys.map(key=>short(key,previous.selection));
 restoreCapturedCast(model,snapshot);
 similar=snapshot.similar;promptUndo=snapshot.promptUndo;
 const changed=rowKeys.filter((key,i)=>!Object.is(previous.selection[key],sel()[key])||oldText[i]!==short(key,sel()));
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
 const s=sel(),first=shownSelection===null,motion=first?'first':kind??'none';
 const changed=motion==='cast'?rowKeys.filter(k=>!Object.is(shownSelection[k],s[k])):editedKeys;
 if(['cast','edit','restore'].includes(kind))resetRating();
 if($('seedForm').hidden)$('seed').value=cur().seed;
 renderSeed(motion==='cast');
 $('classLine').replaceChildren(...[short('branch',s),short('style',s)].flatMap((text,index)=>{
  const part=document.createElement('span');part.textContent=text;
  if(!index)return [part];
  const dot=document.createElement('span');dot.className='dot';dot.setAttribute('aria-hidden','true');dot.textContent='·';
  return [dot,part];
 }));
 syncRows();updateRows(motion,changed);
 renderRecentCasts();
 $('similarNote').hidden=!similar;
 renderScript(motion);
 renderRating();
 if(motion!=='none')instrument.cast({seed:cur().seed,colors:named(colors,s.palette)||[],style:s.style,kind:motion});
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
  const [first,second]=leadKeys.slice(0,2).map(slot=>short(slot,record.selection,profile,material));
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
 if(box.dataset.value===text&&!animate)return;
 box.dataset.value=text;
 if(/^[0-9A-Za-z]{8}$/.test(record.seed)){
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
function rowFor(k){
 const row=document.createElement('tr');row.dataset.key=k;row.setAttribute('role','row');
 const editorPopup=matchMedia('(pointer: coarse)').matches?'dialog':'listbox';
 row.innerHTML='<th scope="row" role="rowheader" id="slot-label-'+k+'"><span class="row-head"><i class="glyph" aria-hidden="true"></i><span class="lbl"></span></span></th>'
  +'<td class="c-val" role="cell" headers="castHeadValue"><button type="button" class="val" id="slot-value-'+k+'" data-edit="'+k+'" aria-haspopup="'+editorPopup+'" aria-expanded="false" aria-labelledby="slot-label-'+k+' slot-value-'+k+'"><span class="val-text"></span></button></td>'
  +'<td class="c-tools" role="cell" headers="castHeadTools"><button type="button" class="icon-btn sm tool lock" data-lock="'+k+'" aria-pressed="false">'+glyph('lock')+'</button><button type="button" class="icon-btn sm tool reroll" data-roll="'+k+'">'+glyph('reroll')+'</button></td>'
  +'<td class="c-odds" role="cell" headers="castHeadOdds"><span class="odds-value"></span>'
  +'<div class="edit-feedback" hidden><span></span><span class="dot" aria-hidden="true">·</span><button type="button" class="link" data-undo-edit="'+k+'"></button></div></td>';
 return row;
}
// The lead rows always exist; the other twelve join under a group rule when the table is expanded.
function syncRows(){
 const body=$('castRows');
 if(!body.querySelector('tr[data-key]'))body.append(...leadKeys.map(rowFor));
 const group=body.querySelector('tr.group');
 if(expanded&&!group){
  const rule=document.createElement('tr');rule.className='group';rule.setAttribute('role','row');rule.innerHTML='<th colspan="4" scope="colgroup" role="rowheader"></th>';
  const extra=rowKeys.slice(leadKeys.length).map(rowFor);
  if(!reduced())[rule,...extra].forEach((row,index)=>{
   row.style.setProperty('--i',index);
   row.classList.add('enter');
  });
  body.append(rule,...extra);
 }else if(!expanded&&group){
  group.remove();
  for(const row of body.querySelectorAll('tr[data-key]'))if(!leadKeys.includes(row.dataset.key))row.remove();
 }
}
function updateRows(motion='none',changed=[]){
 const s=sel(),profile=characterProfile(),library=libraryProfile(),manual=manualFor(s);
 const rows=[...$('castRows').querySelectorAll('tr[data-key]')];
 const animate=(motion==='cast'||motion==='edit'||motion==='restore')&&!reduced();
 // Sample in-flight effects together before changing any rows.
 const animated=animate?rows.filter(row=>changed.includes(row.dataset.key)).map(row=>{
  const text=row.querySelector('.val-text');
  return {text,from:developmentStart(text)};
 }):[];
 for(const row of rows){
  const k=row.dataset.key,locked=isLocked(k),name=label(k);
  row.querySelector('.lbl').textContent=name;
  row.classList.toggle('is-locked',locked);
  row.querySelector('.val').title=labelFor(k,s,profile);
  const text=row.querySelector('.val-text'),parts=[short(k,s,profile)];
  if(k==='palette'&&named(colors,s.palette))parts.push(document.createRange().createContextualFragment(swatches(s.palette)));
  if(k==='branch'&&!locked){const tag=document.createElement('span');tag.className='auto-tag';tag.textContent=t('自动');parts.push(tag)}
  text.replaceChildren(...parts);
  const lock=row.querySelector('[data-lock]'),roll=row.querySelector('[data-roll]');
  lock.setAttribute('aria-pressed',locked);
  lock.setAttribute('aria-label',t('锁定{label}',{label:name}));lock.title=lock.getAttribute('aria-label');
  roll.setAttribute('aria-label',t('重抽{label}',{label:name}));
  const rerollSelection=slotSelection(k,null,model.manualMaterials);
  const rerollManual=manualFor(rerollSelection);
  const rerollFixed=availableSelection(library,rerollSelection,rerollManual);
  const canReroll=hasRerollCandidate(library,k,rerollFixed,rerollManual,s[k]);
  const reason=!canReroll
   ?t(pool(library,k,rerollFixed,rerollManual).length===1?'{label}只有一个候选。':'没有其他可用候选',{label:name})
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
 $('expand').textContent=expanded?t('收起其余设定'):t('展开全部设定（{n}）',{n:rowKeys.length});
 $('expand').setAttribute('aria-expanded',expanded);
 $('studio').classList.toggle('is-expanded',expanded);
 $('unlock').hidden=!castLockedKeys().length;
 $('unlock').title=t(isLocked('style')?'解锁角色设定，保留画风锁定':'全部解锁');
 updateRollState();
}
// The prompt develops with the new cast and keeps the current row's phrase in view.
const promptNeedsSizingFallback=!CSS.supports('field-sizing','content');
function renderScript(motion){
 const output=$('output'),generated=generatedPrompt(cur(),lang);
 const value=promptDrafts.text(cur(),lang,generated);
 const changed=output.value!==value;
 const animate=changed&&motion==='cast'&&!reduced();
 const from=animate?developmentStart(output):undefined;
 if(changed)output.value=value;
 if(promptNeedsSizingFallback)$('scriptBody').dataset.promptMeasure=value;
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
 $('scriptBody').classList.toggle('has-more',output.scrollTop+output.clientHeight<output.scrollHeight-2);
}
// The phrase of an attribute in the prompt language, as renderPrompt writes it.
function phraseFor(k){
 const s=sel(),manual=manualFor(s);
 if(k==='legwear'&&['none','bare'].includes(s[k]))return '';
 if(k==='branch'&&!manual.branch?.some(entry=>entry.id===s.branch))return '';
 return promptValue(characterProfile(),s,k,lang,manual);
}
// A mirror layer behind the textarea marks the phrase; the textarea itself is never touched.
function markPhrase(k){
 const output=$('output'),mirror=$('mirror'),range=k?phraseRange(output.value,phraseFor(k)):null;
 if(!range){mirror.replaceChildren();mirror.classList.remove('is-marked');return}
 const mark=document.createElement('mark');mark.textContent=output.value.slice(range[0],range[1]);
 mirror.replaceChildren(output.value.slice(0,range[0]),mark,output.value.slice(range[1])+'\n');
 mirror.style.width=output.clientWidth+'px';
 mirror.style.height=output.clientHeight+'px';
 mirror.scrollTop=output.scrollTop;
 mirror.classList.add('is-marked');
 // A phrase scrolled out of the prompt's window is brought into view, unless the prompt is being edited.
 const top=mark.offsetTop,bottom=top+mark.offsetHeight,fade=32;
 if(document.activeElement!==output&&(top<output.scrollTop||bottom>output.scrollTop+output.clientHeight-fade)){
  output.scrollTo({top:Math.max(0,top-output.clientHeight/3),behavior:reduced()?'auto':'smooth'});
 }
}
function resetRating(){
 rateUndo=null;$('noteForm').hidden=true;
}
function ratingRecord(){return cur()}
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
 const selection=sel(),profile=libraryProfile(),manual=manualFor(selection);
 const recent=[...(manual[key]||[])].reverse();
 const entries=[...recent,...pool(profile,key,selection,manual)];
 const choices=[...entries];
 if(key==='branch')choices.unshift({id:null,zh:'自动',auto:true});
 if(key in optional)choices.unshift({id:null,zh:'无'});
 const current=choicesFor(key,selection).find(entry=>entry.id===selection[key])
  ?? (selection[key]===null?{id:null}:undefined);
 const englishText=choice=>choice?.en||named(dictionary,choice?.zh)?.[0]||'';
 const editor=mountCastEditor({trigger:opener,row:opener.closest('tr'),key,label:label(key),choices,current,
  language:lang,getLanguage:()=>lang,getLabel:()=>label(key),
  isAuto:key==='branch'&&!isLocked(key),t,englishText,manualTextLimit,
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
  onError:localizeAppError,
  onClose(){castEditor=null}
 });
 if(opener.getAttribute('aria-expanded')==='true')castEditor=editor;
}
function dl(name,obj){let a=document.createElement('a'),u=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}
function describeHistoryRecord(record){
 const profile=storedProfile(record);
 const selection=record.selection,manual=manualFor(selection);
 return {
  number:catalogueNumber(record),
  character:leadKeys.map(key=>short(key,selection,profile,manual)).join(' · '),
  style:short('style',selection,profile,manual),
 };
}
function historySearchText(record){
 const profile=storedProfile(record);
 const selection=record.selection,manual=manualFor(selection);
 const values=rowKeys.flatMap(key=>{
  const entry=choicesFor(key,selection,profile,manual).find(item=>item.id===selection[key]);
  return [entry?.zh,entry?.en,entry?.ja,short(key,selection,profile,manual)];
 });
 return [catalogueNumber(record),promptHistorySearchText(record),...values].join(' ');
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
 document.title=t({studio:'月光剧场 · 角色提示词生成器',library:'素材与规则 · 月光剧场',history:'历史记录 · 月光剧场',settings:'设置 · 月光剧场'}[currentPage]);
}
function page(key) {
 promptDrafts.flush();
 currentPage=key;
 updateTitle();
 for (const id of ['studio','library','history','settings']) $(id).hidden=id!==key;
 if(key!=='studio'){
  castEditor?.close();
  closeSeedEditor(false);
  pointerRow=null;
  syncReading();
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
 }
 measureFooterSpace();
 updateDock();
 if(key==='library')libraryPage.refresh();
 if(key==='history'){
  $('historyBanner').loading='eager';
  showHistoryTab(historyIndex);
 }
 else imageViews.hideHistory();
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
function attempt(fn){try{fn()}catch(error){showError(()=>localizeAppError(error))}}
document.querySelectorAll('[data-icon]').forEach(el=>el.replaceWith(document.createRange().createContextualFragment(icon(el.dataset.icon))));
document.querySelectorAll('[data-glyph]').forEach(el=>el.insertAdjacentHTML('afterbegin',glyph(el.dataset.glyph)));
$('undoKey').textContent=t(undoShortcut(navigator.platform));
instrument=mountInstrument($('dial'),{keys:rowKeys,text:t,label,onFirstFrame:()=>bootCurtain.milestone('moon')});
document.addEventListener('moonlight:themechange',()=>instrument.themeChanged());
const roll=()=>{
 const {reason}=currentRollState();
 if(reason===seedRollBlock){
  seedRollAttempted=true;
  renderSeedHint();
  updateRollState();
 }else if(reason)announce(t(reason));
 else attempt(()=>make('new'));
};
$('generate').onclick=roll;
// The Nº title opens the seed editor in place.
const seedForm=$('seedForm'),seedHint=$('seedHint');
let seedError,seedRollAttempted=false;
const seedReplayHint='已保存的种子重现原始角色。新种子使用当前生成设置。';
function currentRollState(){
 return seedRollState(!seedForm.hidden,canRollCast(rowKeys,isLocked),seedRollAttempted);
}
function renderSeedHint(){
 seedHint.classList.toggle('is-error',Boolean(seedError));
 const explanation=seedError?localizeAppError(seedError):t(seedReplayHint);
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
  const message=localizeAppError(error);
  $('seed').setAttribute('aria-invalid','true');renderSeedHint();
  if(seedForm.hidden)notify(()=>localizeAppError(error),'error');else $('seed').focus();
  if(!seedForm.hidden)setLiveRegionText($('castError'),message,{repeat:true});
 }
};
seedForm.onsubmit=event=>{event.preventDefault();$('replay').click()};
$('unlock').onclick=()=>{
 rememberCast('unlock-all');
 releaseCastLocks(model);
 persist();draw();
 $('expand').focus({preventScroll:true});
 announce(t(isLocked('style')?'已解锁全部角色设定，画风保持锁定':'已解锁全部角色设定'));
};
$('slots').onclick=e=>{
 const b=e.target.closest('button');if(!b)return;
 attempt(()=>{
  if(b.dataset.edit)choose(b.dataset.edit,b);
  if(editReceipt&&b.dataset.undoEdit===editReceipt.key)restoreSessionCast();
  if(b.dataset.roll&&b.getAttribute('aria-disabled')!=='true'){replay(b,'spin');setSlot(b.dataset.roll,null,true)}
  if(b.dataset.lock){
   clearEditReceipt();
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
let pointerRow=null;
function syncReading(){
 const focused=castTable.querySelector(':focus-visible')?.closest('tr[data-key]');
 const row=$('studio').hidden?null:focused??(castTable.contains(pointerRow)?pointerRow:null);
 if(reading===row)return;
 reading?.classList.remove('is-reading');
 reading=row;
 row?.classList.add('is-reading');
 if(row)instrument.focus(row.dataset.key);
 else instrument.rest();
 markPhrase(row?.dataset.key);
}
castTable.addEventListener('pointerover',event=>{
 pointerRow=event.pointerType==='touch'?null:event.target.closest('tr[data-key]');
 syncReading();
});
function leaveTable(){pointerRow=null;syncReading()}
castTable.addEventListener('pointerleave',leaveTable);
castTable.addEventListener('pointercancel',leaveTable);
castTable.addEventListener('focusin',syncReading);
castTable.addEventListener('focusout',()=>queueMicrotask(syncReading));
castTable.addEventListener('keydown',()=>queueMicrotask(syncReading));
$('expand').onclick=()=>{castEditor?.close();expanded=!expanded;syncRows();updateRows();syncReading()};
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
 promptDrafts.set(cur().id,lang,$('output').value);
 promptUndo=null;
 renderScript();
};
$('output').addEventListener('blur',()=>promptDrafts.flush());
document.addEventListener('visibilitychange',()=>promptDrafts.flush());
window.addEventListener('pagehide',()=>promptDrafts.pagehide());
$('undoPrompt').onclick=()=>{
 if(promptUndo?.language!==lang)return;
 promptDrafts.set(cur().id,lang,promptUndo.value);
 promptUndo=null;
 promptDrafts.flush();
 renderScript();
 $('output').focus({preventScroll:true});
};
$('output').onscroll=()=>{$('mirror').scrollTop=$('output').scrollTop;count()};
new ResizeObserver(()=>{count();if($('mirror').classList.contains('is-marked'))markPhrase(reading?.dataset.key)}).observe($('output'));
async function copyPrompt(){
 const output=$('output');
 try{await navigator.clipboard.writeText(output.value)}
 catch{
  output.focus();output.select();
  let copied=false;
  try{copied=document.execCommand('copy')}catch{}
  if(!copied){notify(()=>t('已选中提示词，可手动复制'));return}
 }
 for(const button of [$('copy'),$('dockCopy')])button.classList.add('is-done');
 announce(t('已复制当前提示词'));
 clearTimeout(copyTimer);
 copyTimer=setTimeout(()=>{for(const button of [$('copy'),$('dockCopy')])button.classList.remove('is-done')},1600);
}
$('copy').onclick=copyPrompt;
$('dockCopy').onclick=copyPrompt;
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
 if(event.defaultPrevented||event.isComposing||event.repeat||event.altKey||event.shiftKey)return;
 if($('studio').hidden||document.querySelector('dialog[open]')||!$('siteMenu').hidden)return;
 if(event.key==='Escape'&&!event.ctrlKey&&!event.metaKey){
  if(!seedForm.hidden){event.preventDefault();closeSeedEditor();return}
  for(const item of recentCasts.querySelectorAll('.recent-cast:hover, .recent-cast:focus-within'))item.dataset.tipDismissed='';
 }
 if(event.target.isContentEditable||event.target.closest?.('input, textarea, select, [role="listbox"], [role="option"]'))return;
 const key=event.key.toLowerCase();
 if(event.ctrlKey||event.metaKey){
  if(key==='z'&&event.ctrlKey!==event.metaKey){event.preventDefault();restoreSessionCast()}
  return;
 }
 if(key==='r'){event.preventDefault();roll()}
 else if(key==='c'){event.preventDefault();copyPrompt()}
});
// Move the original Roll control only when the pin leaves view.
const dock=$('dock'),rollPin=$('rollPin'),dockRollSlot=$('dockRollSlot'),rollButton=$('generate');
const promptHead=$('scriptTitle').parentElement;
const masthead=document.querySelector('.masthead'),rootStyles=document.documentElement.style;
const studioFooter=document.querySelector('#main > .site-footer');
let pinInView=true,promptHeadInView=true;
function measureFooterSpace(){
 const style=getComputedStyle(studioFooter);
 const margins=(parseFloat(style.marginBlockStart)||0)+(parseFloat(style.marginBlockEnd)||0);
 rootStyles.setProperty('--site-footer-space',studioFooter.offsetHeight+margins+'px');
}
function measureWrappedValues(){
 const studio=$('studio');
 if(studio.hidden)return;
 const wrapped=[...$('castRows').querySelectorAll('.val-text')].some(text=>
  text.offsetHeight>parseFloat(getComputedStyle(text).lineHeight)+1);
 studio.toggleAttribute('data-wrapped-values',wrapped);
}
function updateDock(){
 const studioVisible=!$('studio').hidden;
 const state=studioDockState({width:innerWidth,pinVisible:pinInView,promptVisible:promptHeadInView});
 const visible=studioVisible&&state.dockVisible;
 const rollInDock=studioVisible&&state.rollInDock;
 const slot=rollInDock?dockRollSlot:rollPin;
 const active=document.activeElement;
 if(visible)dock.hidden=false;
 if(rollInDock)dockRollSlot.hidden=false;
 if(rollButton.parentElement!==slot){
  if(typeof slot.moveBefore==='function')slot.moveBefore(rollButton,null);
  else{
   slot.append(rollButton);
   if(active===rollButton)rollButton.focus({preventScroll:true});
  }
 }
 if(!rollInDock)dockRollSlot.hidden=true;
 dock.hidden=!visible;
 if(!visible&&studioVisible&&active===$('dockCopy')){
  const target=promptHeadInView?$('copy'):rollButton;
  target.focus({preventScroll:true});
 }
 rootStyles.setProperty('--dock-reserve',dock.offsetHeight+'px');
}
window.addEventListener('resize',updateDock,{passive:true});
// Controls under the sticky masthead are outside the usable viewport.
let dockObserver,mastheadHeight;
function observeDockTargets(){
 const height=masthead.offsetHeight;
 if(height===mastheadHeight)return;
 mastheadHeight=height;
 dockObserver?.disconnect();
 dockObserver=new IntersectionObserver(entries=>{
  for(const entry of entries){
   if(entry.target===rollPin)pinInView=entry.isIntersecting;
   if(entry.target===promptHead)promptHeadInView=entry.isIntersecting&&entry.intersectionRatio>=.99;
  }
  updateDock();
 },{rootMargin:`-${height}px 0px 0px 0px`,threshold:[0,.99]});
 dockObserver.observe(rollPin);
 dockObserver.observe(promptHead);
}
observeDockTargets();
new ResizeObserver(observeDockTargets).observe(masthead);
new ResizeObserver(updateDock).observe(dock,{box:'border-box'});
new ResizeObserver(measureWrappedValues).observe($('slots'));
const studioSpaceObserver=new ResizeObserver(measureFooterSpace);
studioSpaceObserver.observe(studioFooter);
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
    +'<div><button type="button" class="secondary" data-mode="replace">'+esc(t('替换设计库'))+'</button><p>'+esc(t('改用文件里的素材、设置与手动条目，并生成一个新角色。历史记录会保留。'))+'</p></div></div>';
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
     const seed=newSeed(),result=generate(profile,seed,{fixed:{presentation:seededPresentation(profile,seed)}});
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
   });
  };
 }catch(error){showError(()=>t('导入失败：{message}',{message:localizeAppError(error)}))}
};
$('records').onclick=event=>{
 const button=event.target.closest('[data-restore]');if(!button)return;
 const record=model.history.find(entry=>entry.id===button.dataset.restore);
 if(!record)return;
 promptDrafts.flush();
 clearEditReceipt();
 model.current=structuredClone(record);model.active=record.profileId;
 promptUndo=null;
 if(choicesFor('style',sel(),libraryProfile()).some(entry=>entry.id===sel().style))pref.style=sel().style;
 pref.branch='';model.locks=[];similar=false;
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
if(!cur())make('new');else draw();
const libraryPage=mountLibraryPage({
 index:$('libraryIndex'),materials:$('libraryMaterials'),rules:$('libraryRules'),
 getProfile:libraryProfile,getManual:()=>model.manualMaterials,getSelection:sel,getExploration:()=>pref.exploration,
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
function promptImageOwner(record){
 if(!record.castId){
  if(!record.seed||!record.prompt||!languages.includes(record.language)||!Number.isFinite(record.time))return null;
  const candidates=new Map();
  for(const cast of [cur(),...model.history,...Object.values(model.imageRatingOwners)]){
   if(cast&&matchesLegacyImagePrompt(cast,record))candidates.set(cast.id,cast);
  }
  return candidates.size===1?candidates.values().next().value:null;
 }
 const historyOwner=ratingOwnerRecord(cur(),model.history,'image',record.castId);
 const orphan=Object.hasOwn(model.imageRatingOwners,record.castId)?model.imageRatingOwners[record.castId]:null;
 if(historyOwner&&orphan){
  const imageFeedbackByResult={...orphan.imageFeedbackByResult};
  for(const [resultId,ratings] of Object.entries(historyOwner.imageFeedbackByResult??{})){
   imageFeedbackByResult[resultId]={...imageFeedbackByResult[resultId],...ratings};
  }
  return {...orphan,...historyOwner,imageFeedbackByResult};
 }
 if(historyOwner)return historyOwner;
 if(orphan)return orphan;
 const snapshot=record.castSnapshot;
 if(snapshot?.id!==record.castId||typeof snapshot.seed!=='string'||!snapshot.selection||typeof snapshot.selection!=='object'||Array.isArray(snapshot.selection))return null;
 return {id:snapshot.id,seed:snapshot.seed,time:Number.isFinite(snapshot.time)?snapshot.time:Number.isFinite(record.time)?record.time:Date.now(),
  selection:{...snapshot.selection}};
}
function imageRatingsForHistory(record){
 return findImageRatings([...model.history,...Object.values(model.imageRatingOwners)],record);
}
const imageViews=initializeImages(()=>({prompt:$('output').value,seed:cur().seed,language:lang,castId:cur().id,
 castNo:formatSeed(cur().seed,cur().variant),castSnapshot:{id:cur().id,seed:cur().seed,time:cur().time,selection:{...cur().selection}}}),cloudHistory,{
 notify,
 imageRating:record=>findImageRating([...model.history,...Object.values(model.imageRatingOwners)],record),
 imageRatings:imageRatingsForHistory,
 ratingForImage(record,imageIndex){
  const owner=promptImageOwner(record);
  return owner?feedbackForImageResult(owner,record.id,imageIndex)
   ??findImageRating([...model.history,...Object.values(model.imageRatingOwners)],record,imageIndex)
   :findImageRating([...model.history,...Object.values(model.imageRatingOwners)],record,imageIndex);
 },
 onRateImage(record,imageIndex,feedback){
  const owner=promptImageOwner(record);
  if(!owner||['__proto__','constructor','prototype'].includes(owner.id))return false;
  const saved=feedback?{...feedback,target:'image',time:feedback.time??Date.now(),imageResultId:record.id,imageIndex,
   selection:{...owner.selection}}:null;
  const legacy={allowUnboundLegacy:!record.castId};
  const updated=withFeedbackForImageResult(owner,record.id,imageIndex,saved,legacy);
  if(updated===owner)return false;
  const index=model.history.findIndex(entry=>entry.id===owner.id);
  if((index>=0||model.current?.id===owner.id)&&Object.hasOwn(model.imageRatingOwners,owner.id)){
   model.imageRatingOwners[owner.id]=withFeedbackForImageResult(model.imageRatingOwners[owner.id],record.id,imageIndex,null,legacy);
  }
  if(model.current?.id===owner.id){model.current=updated;return saveCurrent()}
  if(index>=0)model.history[index]=updated;
  else model.imageRatingOwners[owner.id]=updated;
  return persist();
 },
 canRate:record=>Boolean(promptImageOwner(record)),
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
 refreshHistory,
});
onImageHistoryEviction((images,evicted)=>transactStoredModel(latest=>{
 const imageRatingOwners=retainImageRatingOwners(latest,images,evicted);
 return {model:{...latest,imageRatingOwners},commit:!sameStoredModel(imageRatingOwners,latest.imageRatingOwners)};
}).catch(storageFailure));

const visibilityKey='moonlight-image-studio-hidden';
function setImageVisibility(visible) {
 $('imageStudio').hidden=!visible;
 $('toggleImageStudio').querySelector('span:last-child').textContent=t(visible?'隐藏生图':'显示生图');
 $('toggleImageStudio').setAttribute('aria-expanded',visible);
}
// The image studio stays hidden until the visitor asks for it.
try{setImageVisibility(localStorage.getItem(visibilityKey)==='false')}catch{}
$('toggleImageStudio').onclick=()=>{
 const visible=$('imageStudio').hidden;
 setImageVisibility(visible);
 try{localStorage.setItem(visibilityKey,String(!visible))}catch{}
 if(visible&&imageViews.openSetup($('toggleImageStudio'),{onlyWhenEmpty:true}))return;
 if(visible)$('imageStudio').scrollIntoView({behavior:reduced()?'auto':'smooth',block:'nearest'});
 if(!visible&&location.hash==='#imageStudio')history.replaceState(history.state,'','#studio');
};
onLanguageChange(()=>{
 promptDrafts.flush();
 updateTitle();
 draw();
 if(!seedForm.hidden)renderSeedHint();
 $('undoKey').textContent=t(undoShortcut(navigator.platform));
 castEditor?.refreshLanguage();
 instrument.refreshLanguage();
 libraryPage.refreshLanguage();
 imageViews.refreshLanguage();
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
 setImageVisibility(!$('imageStudio').hidden);
 measureFooterSpace();
 updateDock();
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
  rules.scrollIntoView({block:'start',behavior:'instant'});
  if(focus)rules.querySelector('h2')?.focus({preventScroll:true});
  return true;
 }
 return false;
});
bootCurtain.milestone('app');
const initialEyepiece=document.querySelector('#studio .aperture').getBoundingClientRect();
if($('studio').hidden||!initialEyepiece.width||initialEyepiece.bottom<=0||initialEyepiece.top>=innerHeight){
 requestAnimationFrame(()=>requestAnimationFrame(()=>bootCurtain.milestone('moon')));
}
