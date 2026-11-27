import {labels,optional,pool,materialChoices,availableSelection,generate,validate,renderPrompt} from './engine.mjs';
import {icon, glyph} from './icons.mjs';
import {initializeImages} from './images.mjs';
import {manualTextLimit, resolveManualMaterial} from './manual-materials.mjs';
import {importDesignLibrary} from './design-library.mjs';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createCloudHistory} from './cloud-history.mjs';
import {readHistoryLimits} from './history-limits.mjs';
import {feedbackForTarget, feedbackTargetsForRating, makePromptBackup, matchesRating, mergePromptBackup, ratingOwnerRecord, trimPromptHistory, withFeedbackForTarget} from './prompt-history.mjs';
import {sigil} from './stage.mjs';
import {mountInstrument} from './instrument.mjs';
import {setupPageNavigation} from './masthead.mjs';
import {deriveCast, findParentCast, formatSeed, formatShare, hasRerollCandidate, lastVariantNumber, phraseRange, releaseCastLocks,
 seededStyle, supersededPromptEdit, weightShare} from './ephemeris.mjs';
import {t, lang, materialText, promptLanguage} from './i18n.mjs';
import {localizeAppError} from './app-errors.mjs';
import {setLiveRegionText} from './live-region.mjs';
// Draws every native select in the dialogs and the image studio as a listbox.
import './fancy-select.mjs';
const $=id=>document.getElementById(id),storage='yue-atelier-v1',base=validate(await (await fetch('./profile.json')).json());
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const label=k=>t(labels[k]);
const styleNames={clean_cel:'干净日系平涂',soft_pastel:'清透水色粉彩',graphic_cel:'平面赛璐璐'};
const paletteNames={strawberry:'草莓奶白',soda:'奶蓝苏打',lilac:'薰衣草紫',mint:'薄荷奶绿',ink_rose:'墨黑玫瑰',porcelain:'黑白瓷釉',apricot:'奶油杏黄',navy:'海军灰蓝',black_red:'黑白朱红',pearl:'雾紫珍珠',pop_coral:'珊瑚浅蓝',forest:'松石米白'};
const colors={strawberry:['#fff3e0','#f2a9c6','#9b3557'],soda:['#afd6ea','#fff3de','#283d64'],lilac:['#cbb4de','#fffaee','#684d78'],mint:['#bde2cd','#fff8e9','#ebd993'],ink_rose:['#2e2935','#c77e9b','#fff5de'],porcelain:['#faf5e4','#39363f','#c9af73'],apricot:['#f5e5a7','#f5c2a1','#afcbdf'],navy:['#343e5e','#dedee0','#b58567'],black_red:['#302d34','#f2efeb','#c64a47'],pearl:['#faf4ec','#cfc2df','#dbc89e'],pop_coral:['#f18e7c','#b6d8e7','#404050'],forest:['#7bb9af','#f5e6c9','#60493e']};
let model;try{model=JSON.parse(localStorage.getItem(storage))}catch{}
if(!model||model.schemaVersion!==1)model={schemaVersion:1,profiles:{initial:base},active:'initial',prefs:{branch:'',style:base.settings.defaultStyle,exploration:base.settings.exploration,lang:'zh'},history:[],current:null,locks:[]};
model.manualMaterials ??= {};
model.library ??= model.active;
model.active = model.current?.profileId ?? model.library;
validate(model.profiles[model.library]);
const pref=model.prefs;
// The prompt follows the page language.
pref.lang=promptLanguage;
let expanded=false,libKey='branch',messageTimer,dialogOpener;
const rowKeys=['palette','hair','expression','outfit','pose','silhouette','face','hairColor','eyeColor','headAccessory','nonhuman','legwear','footwear','prop','branch','style','presentation'];
const leadKeys=rowKeys.slice(0,5);
const newSeed=()=>crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const cur=()=>model.current,sel=()=>cur().selection;
// Branch and style keep their locks in the prefs, as before: a pinned branch (empty means auto), and a
// style that stays pinned unless pref.styleAuto is set. Every other lock is listed in model.locks.
if(model.locks.includes('branch')&&!pref.branch&&cur())pref.branch=cur().selection.branch;
model.locks=model.locks.filter(key=>key!=='branch'&&key!=='style');
const isLocked=k=>k==='branch'?Boolean(pref.branch):k==='style'?!pref.styleAuto:model.locks.includes(k);
const lockedKeys=()=>rowKeys.filter(isLocked);
const castLockedKeys=()=>lockedKeys().filter(key=>key!=='style');
function setLock(k,on){
 if(k==='branch')pref.branch=on?sel().branch:'';
 else if(k==='style'){if(on){pref.style=sel().style;delete pref.styleAuto}else pref.styleAuto=true}
 else model.locks=on?[...new Set([...model.locks,k])]:model.locks.filter(key=>key!==k);
}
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
const notify=m=>{const n=$('toast');setLiveRegionText(n,m,{repeat:true});n.classList.add('show');clearTimeout(messageTimer);messageTimer=setTimeout(()=>n.classList.remove('show'),3100)};
const notifyStorageFailure=()=>notify(t('浏览器存储空间不足，当前修改仅在本页保留'));
let storageFailed=false;
function persist(){try{localStorage.setItem(storage,JSON.stringify(model));storageFailed=false;return true}catch{storageFailed=true;const dialog=$('dialog');if(dialog.open)dialog.addEventListener('close',notifyStorageFailure,{once:true});else notifyStorageFailure();return false}}
function saveCurrent(){const i=model.history.findIndex(e=>e.id===cur().id);if(i>=0)model.history[i]=cur();return persist()}
function profileId(){return 'profile-'+newSeed()}
const libraryProfile=()=>model.profiles[model.library];
const characterProfile=()=>model.profiles[cur()?.profileId]??libraryProfile();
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
function commit(seed,result,kind='cast',key){
 const previous=cur(),profileId=result.profileId??model.library,profile=model.profiles[profileId];
 const s=result.selection,manual=manualFor(s);
 const prompt=result.prompt??{zh:renderPrompt(profile,s,'zh',manual),en:renderPrompt(profile,s,'en',manual)};
 promptUndo=supersededPromptEdit(previous,prompt,pref.lang,promptUndo);
 const derived=kind==='edit'?deriveCast(previous,model.history)
  :result.variantCount?{variantCount:result.variantCount}:{};
 model.active=profileId;
 model.current={id:crypto.randomUUID(),time:Date.now(),seed,algorithmVersion:1,profileVersion:profile.profileVersion,
  profileId,selection:{...s},prompt:{...prompt},edits:{},...derived};
 model.history.push(cur());
 Object.assign(model,trimPromptHistory(model,readHistoryLimits().promptCount));
 if(kind==='cast')similar=Boolean(result.similarityWarning);
 const saved=persist();draw(kind,key);
 if(kind==='cast')announceCast();
 return saved;
}
function make(kind){
 const replaying=kind==='replay',seed=replaying?$('seed').value:newSeed();
 if(!seed)throw Error(t('请先输入随机种子'));
 if(replaying){
  const parent=findParentCast(seed,cur(),model.history);
  if(parent&&Object.hasOwn(model.profiles,parent.profileId)){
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
 const history=replaying?[]:model.history.map(entry=>entry.selection);
 const result=generate(profile,seed,{fixed:f,manual,exploration:pref.exploration,history});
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
function setSlot(k,value,random=false,manual=model.manualMaterials,message=''){
 if(model.locks.includes(k))throw Error(t('请先解锁{label}',{label:label(k)}));
 const profile=libraryProfile(),s=sel(),selected=slotSelection(k,value,manual);
 if(!random)selected[k]=value;
 const effectiveManual=manualFor(selected,manual),f=availableSelection(profile,selected,effectiveManual);
 if(!random&&!Object.hasOwn(f,k))throw Error(t('当前设计库没有可用的{label}，请选择其他素材。',{label:label(k)}));
 const result=generate(profile,newSeed(),{fixed:f,manual:effectiveManual,exploration:pref.exploration,exclude:random?{[k]:s[k]}:{}});
 const replaced=rowKeys.filter(key=>Object.hasOwn(selected,key)&&!Object.hasOwn(f,key));
 const unlocked=replaced.filter(key=>model.locks.includes(key));
 model.manualMaterials=manual;
 model.locks=model.locks.filter(key=>Object.hasOwn(f,key));
 // Choosing a branch or a style pins it; a reroll leaves an auto slot on auto.
 if(k==='branch'&&(pref.branch||!random))pref.branch=result.selection.branch;
 if(k==='style'){pref.style=result.selection.style;if(!random)delete pref.styleAuto}
 // The catalogue number stays: an edited slot is a variant of the same cast.
 const saved=commit(cur().seed,result,'edit',k);
 if(random)announce(t('已重抽{label}：{value}',{label:label(k),value:short(k,sel())}));
 if(!saved)return;
 const notices=[message];
 if(replaced.length)notices.push(t('当前设计库的素材有变化，已一并重抽「{labels}」。',{labels:replaced.map(label).join(t('、'))}));
 if(unlocked.length)notices.push(t('已解除「{labels}」的锁定。',{labels:unlocked.map(label).join(t('、'))}));
 if(notices.some(Boolean))notify(notices.filter(Boolean).join(' '));
}
function choicesFor(k,s,profile=characterProfile()){return materialChoices(profile,k,s,manualFor(s))}
function labelFor(k,s,profile=characterProfile()){return materialText(choicesFor(k,s,profile).find(e=>e.id===s[k]))||t('无')}
const named=(dict,id)=>Object.hasOwn(dict,id)?dict[id]:undefined;
function short(k,s,profile=characterProfile()){const name=k==='palette'?named(paletteNames,s[k]):k==='style'?named(styleNames,s[k]):k==='presentation'&&s[k]==='white_fullbody'?'白底单人全身立绘':'';return name?t(name):labelFor(k,s,profile)}
const swatches=id=>'<span class="swatches">'+(named(colors,id)||[]).map(color=>'<span class="swatch" style="background:'+color+'"></span>').join('')+'</span>';

// ---------- Studio: the instrument and the ephemeris ----------
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
let instrument,shownSelection=null,similar=false,reading=null,rateUndo=null,ratingTarget='design',
 imageResultId=null,imageResultCastId=null,copyTimer,promptUndo=null,announcementFrame;
function announce(message){
 const status=$('castStatus');
 status.textContent='';
 cancelAnimationFrame(announcementFrame);
 announcementFrame=requestAnimationFrame(()=>{status.textContent=message});
}
function announceCast(){
 const s=sel(),[first,second,third]=leadKeys.slice(0,3).map(key=>short(key,s));
 announce(t('新角色 {number}：{first}、{second}、{third}',{number:catalogueNumber(cur()),first,second,third}));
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
function developmentStart(element){
 if(!developments.has(element))return;
 const {opacity,translate,filter}=getComputedStyle(element);
 return {opacity:Math.max(.35,Number(opacity)),translate,filter};
}
function develop(element,delay,from,duration=600){
 const previous=developments.get(element);
 previous?.cancel();
 const animation=element.animate([from??{opacity:.35,translate:'0 .25rem',filter:'blur(1px)'},{opacity:1,translate:'none',filter:'none'}],
  {duration,delay:from?0:delay,easing:'cubic-bezier(.2,.7,.1,1)',fill:'backwards'});
 developments.set(element,animation);
 animation.addEventListener('finish',()=>{if(developments.get(element)===animation)developments.delete(element)},{once:true});
}
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',event=>{
 if(!event.matches)return;
 for(const animation of developments.values())animation.cancel();
 developments.clear();
});
function draw(kind,key){
 const s=sel(),first=shownSelection===null,motion=first?'first':kind==='cast'||kind==='edit'?kind:'none';
 const changed=first?[]:rowKeys.filter(k=>!Object.is(shownSelection[k],s[k]));
 if(kind==='cast'||kind==='edit')resetRating();
 if($('seedForm').hidden)$('seed').value=cur().seed;
 renderSeed(motion==='cast');
 $('classLine').replaceChildren(...[short('branch',s),short('style',s)].flatMap((text,index)=>{
  const part=document.createElement('span');part.textContent=text;
  if(!index)return [part];
  const dot=document.createElement('span');dot.className='dot';dot.setAttribute('aria-hidden','true');dot.textContent='·';
  return [dot,part];
 }));
 syncRows();updateRows(motion,changed);
 $('similarNote').hidden=!similar;
 renderScript(motion);
 renderRating();
 if(motion!=='none')instrument.cast({seed:cur().seed,colors:named(colors,s.palette)||[],style:s.style,kind:motion});
 instrument.locks(lockedKeys());
 if(motion==='edit'&&key)instrument.ping(key);
 shownSelection={...s};
}
const catalogueNumber=record=>'Nº '+formatSeed(record.seed,record.variant);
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
  if(starts)changes.forEach(({span,index},i)=>develop(span,280+38*index,starts[i],520));
 }else box.textContent=text;
 $('seedButton').setAttribute('aria-label',catalogueNumber(record));
 $('dockSeed').textContent=catalogueNumber(record);
}
function rowFor(k){
 const row=document.createElement('tr');row.dataset.key=k;row.setAttribute('role','row');
 row.innerHTML='<th scope="row" role="rowheader" id="slot-label-'+k+'"><span class="row-head"><i class="glyph" aria-hidden="true"></i><span class="lbl"></span></span></th>'
  +'<td class="c-val" role="cell" headers="castHeadValue"><button type="button" class="val" id="slot-value-'+k+'" data-edit="'+k+'" aria-labelledby="slot-label-'+k+' slot-value-'+k+'"><span class="val-text"></span></button></td>'
  +'<td class="c-tools" role="cell" headers="castHeadTools"><button type="button" class="icon-btn sm tool lock" data-lock="'+k+'" aria-pressed="false">'+glyph('lock')+'</button><button type="button" class="icon-btn sm tool reroll" data-roll="'+k+'">'+glyph('reroll')+'</button></td>'
  +'<td class="c-odds" role="cell" headers="castHeadOdds"></td>';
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
 const animate=(motion==='cast'||motion==='edit')&&!reduced();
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
  row.querySelector('.c-odds').textContent=formatShare(weightShare(library,k,s,manual))??t('固定');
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
function renderScript(motion){
 const output=$('output'),value=cur().edits?.[pref.lang]??cur().prompt[pref.lang];
 const changed=output.value!==value;
 const animate=changed&&motion==='cast'&&!reduced();
 const from=animate?developmentStart(output):undefined;
 if(changed)output.value=value;
 count();
 if(animate)develop(output,520,from);
 markPhrase(reading?.dataset.key);
 $('promptUndo').hidden=promptUndo===null;
}
function count(){
 const output=$('output');
 $('counter').textContent=t('{n} 字符',{n:output.value.length});
 $('scriptBody').classList.toggle('has-more',output.scrollTop+output.clientHeight<output.scrollHeight-2);
}
// The phrase of an attribute in the prompt language, as renderPrompt writes it.
function phraseFor(k){
 const s=sel(),entry=choicesFor(k,s).find(item=>item.id===s[k]);
 if(!entry||(k==='legwear'&&['none','bare'].includes(s[k]))||(k==='branch'&&!entry.manual))return '';
 return entry[pref.lang]||'';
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
 rateUndo=null;ratingTarget='design';$('noteForm').hidden=true;
}
function ratingRecord(target=ratingTarget){
 if(target==='image'&&imageResultId!==null&&!imageResultCastId)return null;
 return ratingOwnerRecord(cur(),model.history,target,imageResultCastId);
}
function selectedRating(record=ratingRecord()){
 return record?feedbackForTarget(record,ratingTarget,ratingTarget==='image'?imageResultId:undefined):null;
}
function updateRatingRecord(record,target,feedback){
 if(!record)return false;
 const updated=withFeedbackForTarget(record,target,feedback);
 if(record.id===cur().id){model.current=updated;return saveCurrent()}
 const index=model.history.findIndex(entry=>entry.id===record.id);
 if(index<0)return false;
 model.history[index]=updated;
 return persist();
}
function renderRatingTargets(){
 const group=$('ratingTargets');
 if(group.dataset.targetsReady!=='true'){
  group.replaceChildren(...[['design','设计'],['image','成图']].map(([target,label])=>{
   const button=document.createElement('button');button.type='button';button.dataset.ratingTarget=target;button.textContent=t(label);
   return button;
  }));
  group.dataset.targetsReady='true';
 }
 group.hidden=imageResultId===null&&!feedbackForTarget(cur(),'image');
 for(const button of group.querySelectorAll('[data-rating-target]')){
  const selected=button.dataset.ratingTarget===ratingTarget;
  button.disabled=button.dataset.ratingTarget==='image'&&!ratingRecord('image');
  button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',selected);
 }
}
function renderRating(pulse){
 const record=ratingRecord(),feedback=selectedRating(record);
 renderRatingTargets();
 for(const button of $('ratings').querySelectorAll('[data-rate]')){
  const on=feedback?.rating===button.dataset.rate;
  button.disabled=!record;
  button.setAttribute('aria-pressed',on);
  if(on&&pulse===button.dataset.rate)replay(button,'pulse');
 }
 const status=$('rateStatus');
 if(!record||!rateUndo||rateUndo.id!==record.id||rateUndo.target!==ratingTarget
     ||ratingTarget==='image'&&rateUndo.imageResultId!==imageResultId){status.replaceChildren();return}
 const done=document.createElement('span');done.textContent=t(rateUndo.cleared?'已清除':'已记录');
 const undo=document.createElement('button');undo.type='button';undo.className='link';undo.dataset.rateAction='undo';undo.textContent=t('撤销');
 const dot=()=>{const mark=document.createElement('span');mark.className='dot';mark.setAttribute('aria-hidden','true');mark.textContent='·';return mark};
 const children=[done,dot(),undo];
 if(!rateUndo.cleared&&feedback){
  const note=document.createElement('button');note.type='button';note.className='link';note.dataset.rateAction='note';note.textContent=t('添加备注');
  children.push(dot(),note);
 }
 status.replaceChildren(...children);
}
function restoreButtonFocus(button) {
 if(!button?.matches('button')||button.isConnected)return;
 for(const attr of ['data-lock','data-roll','data-edit','data-lib','data-rate']){
  const value=button.getAttribute(attr);
  if(value!==null){document.querySelector('button['+attr+'="'+CSS.escape(value)+'"]')?.focus();return}
 }
}
function showDialog(title,content,opener=document.activeElement){dialogOpener=opener;$('dtitle').textContent=title;$('dbody').innerHTML=content;setLiveRegionText($('dstatus'),'');$('dialog').showModal()}
function closeDialog(){$('dialog').close()}
function choose(key,opener) {
 if (model.locks.includes(key)) throw Error(t('请先解锁{label}',{label:label(key)}));
 const current = sel()[key];
 const list = (model.manualMaterials[key] || []).toReversed().concat(pool(libraryProfile(),key,sel(),manualFor(sel())));
 const selected = choicesFor(key,sel()).find(entry=>entry.id===current);
 if (key in optional) list.unshift({id: null, zh: '无', en: 'None'});
 const manualForm = '<form class="manual-choice" id="manualChoice" method="post">'
  + '<label class="settinglabel">'+esc(t('手动输入'))+'<input id="manualChoiceText" required maxlength="'+manualTextLimit+'" value="'+esc(selected?.zh)+'"></label>'
  + '<label class="settinglabel">'+esc(t('英文（选填）'))+'<input id="manualChoiceEnglish" maxlength="'+manualTextLimit+'" placeholder="'+esc(t('留空使用输入的文字'))+'" value="'+esc(selected?.manual&&selected.en!==selected.zh?selected.en:'')+'"></label>'
  + '<button type="submit" class="copy">'+esc(t('使用手动输入'))+'</button><p class="note" id="manualChoiceError" role="status" hidden></p></form>';
 const options = list.map((entry, index) => {
  const selected = entry.id === current;
  const marks = (selected ? '<span>✓</span>' : '') + (entry.manual ? '<span class="choice-manual">'+esc(t('手动条目'))+'</span>' : '');
  return '<button type="button" data-choice="'+index+'" class="'+(selected?'selected':'')+'"'+(selected?' autofocus':'')+'>'
   +esc(entry.id===null?t('无'):materialText(entry))+(marks?'<span class="choice-marks">'+marks+'</span>':'')+'</button>';
 }).join('');
 showDialog(t('设置{label}',{label:label(key)}), manualForm+'<h3 class="choice-title">'+esc(t('从素材中选择'))+'</h3><div class="choices">'+options+'</div>',opener);
 $('manualChoice').onsubmit = event => {
  event.preventDefault();
  try {
   const {entry,created,updated} = resolveManualMaterial(list,$('manualChoiceText').value,$('manualChoiceEnglish').value);
   let manual = model.manualMaterials;
   const saved = manual[key] || [];
   if (created || updated) {
    manual = {...manual,[key]:created?[...saved,entry]:saved.map(item=>item.id===entry.id?entry:item)};
   }
   const message=t(created?'已使用并保存为新条目':updated?'已更新手动条目':'已使用现有条目');
   if (entry.id!==current || manual!==model.manualMaterials) setSlot(key,entry.id,false,manual,message);
   else notify(message);
   closeDialog();
  } catch (error) {
   $('manualChoiceError').hidden=false;
   $('manualChoiceError').textContent=localizeAppError(error);
  }
 };
 $('dbody').onclick = event => {
  const button=event.target.closest('[data-choice]');
  if(button)attempt(()=>{setSlot(key,list[Number(button.dataset.choice)].id);closeDialog()});
 };
}
function dl(name,obj){let a=document.createElement('a'),u=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}
function libraryPalette(profile){
 const s=sel();
 return profile.palettes.some(entry=>entry.id===s.palette)||model.manualMaterials.palette?.some(entry=>entry.id===s.palette)?s:{palette:profile.palettes[0].id};
}
function libraries(){const profile=libraryProfile();const keys=Object.keys(labels);$('libtabs').innerHTML=keys.map(k=>'<button class="'+(libKey===k?'selected':'')+'" data-lib="'+k+'" aria-pressed="'+(libKey===k)+'">'+esc(label(k))+'</button>').join('');
 const materials=$('materials');
 const rows=materialChoices(profile,libKey,libraryPalette(profile),model.manualMaterials).map((entry,index)=>{
  const row=document.createElement('div');
  row.className='material';
  const description=document.createElement('div');
  description.textContent=materialText(entry);
  const detail=document.createElement('small');
  detail.textContent=lang==='zh'
   ? entry.manual?t('手动条目')+(entry.en!==entry.zh?' · '+entry.en:''):entry.en||entry.preferredTags?.join(' · ')||''
   : entry.manual?t('手动条目'):entry.preferredTags?.join(' · ')||'';
  description.append(detail);
  row.append(description);
  const weighted=!['style','presentation','hairColor','eyeColor'].includes(libKey);
  if(weighted&&Number.isFinite(entry.weight)){
   const labelElement=document.createElement('label');
   labelElement.append(document.createTextNode(t('权重')+' '));
   const input=document.createElement('input');
   input.type='number';
   input.min='0';
   input.step='any';
   input.setAttribute('aria-label',t('{name}权重',{name:materialText(entry)}));
   input.dataset.weight=String(index);
   input.value=String(entry.weight);
   labelElement.append(input);
   row.append(labelElement);
  }
  return row;
 });
 materials.replaceChildren(...rows);
}
function records({repeatEmpty=false}={}){const rating=$('ratingFilter').value,filtered=model.history.filter(e=>matchesRating(e,rating)).toReversed();
 $('records').replaceChildren(...filtered.map(e=>{
  const cfg=model.profiles[e.profileId],s=e.selection,article=document.createElement('article');
  article.className='record';
  article.append(document.createRange().createContextualFragment(
   sigil(e.seed)+'<div><strong>'+swatches(s.palette)+'</strong><p></p><small></small></div><button class="secondary">'+esc(t('恢复'))+'</button>'
  ));
  article.querySelector('strong').append(short('palette',s,cfg)+' · '+labelFor('branch',s,cfg));
  article.querySelector('p').textContent=labelFor('hair',s,cfg)+' / '+labelFor('outfit',s,cfg);
  const meta=article.querySelector('small');
  const ratings=feedbackTargetsForRating(e,rating).flatMap(target=>{
   const feedback=feedbackForTarget(e,target);
   return feedback?[t(target==='design'?'设计':'成图')+' '+t(feedback.rating)]:[];
  });
  meta.textContent=new Date(e.time).toLocaleString(document.documentElement.lang)+' · '+catalogueNumber(e)
   +(ratings.length?' · '+ratings.join(' · '):'');
  if(e.variant){
   const lineage=document.createElement('small');
   lineage.textContent=t('派生 · 按种子重现得到原始角色');
   meta.after(lineage);
  }
  article.querySelector('button').setAttribute('data-restore',e.id??'');
  return article;
 }));
 const status=$('ratingFilterStatus'),message=model.history.length?(filtered.length?t('显示 {n} 条提示词记录。',{n:filtered.length}):t('没有符合筛选条件的提示词记录。')):'';
 setLiveRegionText(status,message,{repeat:repeatEmpty&&!filtered.length&&Boolean(message)});
}
function page(key) {
 document.title=t({studio:'月光剧场 · 角色提示词生成器',library:'设计库 · 月光剧场',history:'历史记录 · 月光剧场',settings:'设置 · 月光剧场'}[key]);
 for (const id of ['studio','library','history','settings']) $(id).hidden=id!==key;
 if(key!=='studio'){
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
 if(key==='studio')updateRows();
 measureStudioSpace();
 updateDock();
 if(key==='library')libraries();
 if(key==='history')showHistoryTab(historyIndex);
 else imageViews.hideHistory();
}
function showError(message){if($('dialog').open)setLiveRegionText($('dstatus'),message,{repeat:true});else notify(message)}
function attempt(fn){try{fn()}catch(error){showError(localizeAppError(error))}}
document.querySelectorAll('[data-icon]').forEach(el=>el.replaceWith(document.createRange().createContextualFragment(icon(el.dataset.icon))));
document.querySelectorAll('[data-glyph]').forEach(el=>el.insertAdjacentHTML('afterbegin',glyph(el.dataset.glyph)));
instrument=mountInstrument($('dial'),{keys:rowKeys,text:t,label});
const roll=()=>{if($('generate').getAttribute('aria-disabled')!=='true')attempt(()=>make('new'))};
$('generate').onclick=roll;
// The Nº title opens the seed editor in place.
const seedForm=$('seedForm'),seedHint=$('seedHint');
const seedReplayHint='已保存的种子重现原始角色。新种子使用当前生成设置。';
const seedRollBlock='先应用或取消种子';
function updateRollState(){
 const button=$('generate');
 const reason=!seedForm.hidden?seedRollBlock:lockedKeys().length===rowKeys.length?'所有设定均已锁定':'';
 const hint=t(reason||'重抽所有未锁定的设定');
 button.setAttribute('aria-disabled',Boolean(reason));
 button.title=hint;
 $('rollHint').textContent=hint;
}
function openSeedEditor(){
 seedForm.hidden=false;$('seedButton').setAttribute('aria-expanded','true');
 $('seed').value=cur().seed;$('seed').removeAttribute('aria-invalid');
 seedHint.classList.remove('is-error');seedHint.textContent=t(seedReplayHint)+' '+t(seedRollBlock);
 updateRollState();
 $('seed').focus();$('seed').select();
}
function closeSeedEditor(focus=true){
 if(seedForm.hidden)return;
 seedForm.hidden=true;$('seedButton').setAttribute('aria-expanded','false');
 updateRollState();
 if(focus)$('seedButton').focus({preventScroll:true});
}
$('seedButton').onclick=()=>seedForm.hidden?openSeedEditor():closeSeedEditor();
$('seedCancel').onclick=()=>closeSeedEditor();
$('replay').onclick=()=>{
 try{make('replay');closeSeedEditor()}
 catch(error){
  const message=localizeAppError(error);
  $('seed').setAttribute('aria-invalid','true');seedHint.classList.add('is-error');seedHint.textContent=message;
  if(seedForm.hidden)notify(message);else $('seed').focus();
 }
};
seedForm.onsubmit=event=>{event.preventDefault();$('replay').click()};
$('unlock').onclick=()=>{
 releaseCastLocks(model);
 persist();draw();
 $('expand').focus({preventScroll:true});
 announce(t(isLocked('style')?'已解锁全部角色设定，画风保持锁定':'已解锁全部角色设定'));
};
$('slots').onclick=e=>{
 const b=e.target.closest('button');if(!b)return;
 attempt(()=>{
  if(b.dataset.edit)choose(b.dataset.edit,b);
  if(b.dataset.roll&&b.getAttribute('aria-disabled')!=='true'){replay(b,'spin');setSlot(b.dataset.roll,null,true)}
  if(b.dataset.lock){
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
$('expand').onclick=()=>{expanded=!expanded;syncRows();updateRows();syncReading()};
$('output').oninput=()=>{
 (cur().edits??={})[pref.lang]=$('output').value;
 promptUndo=null;
 renderScript();saveCurrent();
};
$('undoPrompt').onclick=()=>{
 if(promptUndo===null)return;
 (cur().edits??={})[pref.lang]=promptUndo;
 promptUndo=null;
 renderScript();saveCurrent();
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
  if(!copied){notify(t('已选中提示词，可手动复制'));return}
 }
 for(const button of [$('copy'),$('dockCopy')])button.classList.add('is-done');
 announce(t('已复制当前提示词'));
 clearTimeout(copyTimer);
 copyTimer=setTimeout(()=>{for(const button of [$('copy'),$('dockCopy')])button.classList.remove('is-done')},1600);
}
$('copy').onclick=copyPrompt;
$('dockCopy').onclick=copyPrompt;
// A rating belongs to one target. The other target's value remains available on this cast.
$('ratingTargets').onclick=e=>{
 const button=e.target.closest('[data-rating-target]');if(!button||button.disabled)return;
 ratingTarget=button.dataset.ratingTarget;$('noteForm').hidden=true;renderRating();
};
$('ratings').onclick=e=>{
 const b=e.target.closest('[data-rate]');if(!b)return;
 const record=ratingRecord();if(!record)return;
 const before=selectedRating(record),prior=feedbackForTarget(record,ratingTarget);
 const previous=prior?structuredClone(prior):null,rating=b.dataset.rate,cleared=before?.rating===rating;
 const feedback=cleared?null:{rating,target:ratingTarget,note:before?.note||'',time:Date.now(),selection:{...record.selection},
  ...(ratingTarget==='image'&&(imageResultId||before?.imageResultId)?{imageResultId:imageResultId||before.imageResultId}: {})};
 updateRatingRecord(record,ratingTarget,feedback);
 if(cleared)$('noteForm').hidden=true;
 rateUndo={id:record.id,target:ratingTarget,feedback:previous,cleared,imageResultId:ratingTarget==='image'?imageResultId:null};
 renderRating(rating);
};
$('rateStatus').onclick=e=>{
 const action=e.target.closest('[data-rate-action]')?.dataset.rateAction;
 if(action==='undo'){
  const record=ratingRecord();
  if(record&&rateUndo?.id===record.id&&rateUndo.target===ratingTarget)updateRatingRecord(record,ratingTarget,rateUndo.feedback);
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
 if(feedback)updateRatingRecord(record,ratingTarget,{...feedback,note:$('rateNote').value.trim()});
 closeNote();
};
$('rateNote').onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();closeNote()}};
// R rolls and C copies, unless focus is in a field, a dialog is open or the menu covers the page.
document.addEventListener('keydown',event=>{
 if(event.defaultPrevented||event.repeat||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
 if($('studio').hidden||document.querySelector('dialog[open]')||!$('siteMenu').hidden)return;
 if(event.key==='Escape'&&!seedForm.hidden){event.preventDefault();closeSeedEditor();return}
 if(event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="option"]'))return;
 const key=event.key.toLowerCase();
 if(key==='r'){event.preventDefault();if(seedForm.hidden)roll()}
 else if(key==='c'){event.preventDefault();copyPrompt()}
});
// Below 900px the same roll docks into a bottom bar once the pin has scrolled away.
const narrow=matchMedia('(max-width: 899.98px)');
const dock=$('dock'),rollPin=$('rollPin'),dockRollSlot=$('dockRollSlot'),rollButton=$('generate');
const masthead=document.querySelector('.masthead'),rootStyles=document.documentElement.style;
const studioFooter=document.querySelector('#main > .site-footer');
const legend=document.querySelector('#studio .legend-row');
let pinInView=true;
function measureStudioSpace(){
 const style=getComputedStyle(studioFooter);
 const margins=(parseFloat(style.marginBlockStart)||0)+(parseFloat(style.marginBlockEnd)||0);
 rootStyles.setProperty('--studio-footer-space',studioFooter.offsetHeight+margins+'px');
 rootStyles.setProperty('--studio-legend-space',legend.offsetHeight+'px');
}
function updateDock(){
 const visible=narrow.matches&&!$('studio').hidden&&!pinInView;
 const slot=visible?dockRollSlot:rollPin;
 const focused=document.activeElement===rollButton;
 if(visible)dock.hidden=false;
 if(rollButton.parentElement!==slot){
  slot.append(rollButton);
  if(focused)rollButton.focus({preventScroll:true});
 }
 dock.hidden=!visible;
 rootStyles.setProperty('--dock-reserve',dock.offsetHeight+'px');
}
// A pin tucked under the sticky masthead counts as gone.
let pinObserver;
function observePin(){
 const height=masthead.offsetHeight;
 rootStyles.setProperty('--masthead-height',height+'px');
 pinObserver?.disconnect();
 pinObserver=new IntersectionObserver(([entry])=>{
  pinInView=entry.isIntersecting;
  updateDock();
 },{rootMargin:`-${height}px 0px 0px 0px`});
 pinObserver.observe(rollPin);
}
new ResizeObserver(observePin).observe(masthead);
new ResizeObserver(updateDock).observe(dock);
const studioSpaceObserver=new ResizeObserver(measureStudioSpace);
studioSpaceObserver.observe(studioFooter);
studioSpaceObserver.observe(legend);
narrow.addEventListener('change',updateDock);
$('libtabs').onclick=e=>{const b=e.target.closest('[data-lib]');if(b){libKey=b.dataset.lib;libraries();restoreButtonFocus(b)}};
$('materials').onchange=e=>{if(!e.target.matches('[data-weight]'))return;try{const next=structuredClone(libraryProfile());const v=e.target.valueAsNumber;pool(next,libKey,libraryPalette(next))[+e.target.dataset.weight].weight=v;if(saveLibrary(validate(next)))notify(t('抽取权重已保存，将用于后续生成'))}catch(error){notify(localizeAppError(error));libraries()}};
$('exportConfig').onclick=()=>{
 const {schemaVersion,profileVersion,note,branches,palettes,styles,presentations,pools,settings,rules}=libraryProfile();
 dl('moonlight-theater-design-library.json',{schemaVersion,profileVersion,note,branches,palettes,styles,presentations,pools,settings,rules,manualMaterials:model.manualMaterials});
};
$('import').onclick=()=>$('file').click();
$('file').onchange=async()=>{
 const file=$('file').files[0];
 $('file').value='';
 if(!file)return;
 try {
  const incoming=JSON.parse(await file.text());
  validate(incoming);
  showDialog(t('选择导入方式'),'<p class="note">'+esc(file.name)+'</p><div class="import-modes">'
   +'<div><button type="button" class="copy" data-mode="merge">'+esc(t('合并设计库'))+'</button><p>'+esc(t('新增素材与手动条目，重复项保留本地版本。当前角色、偏好和锁定项会保留。'))+'</p></div>'
   +'<div><button type="button" class="secondary" data-mode="replace">'+esc(t('替换设计库'))+'</button><p>'+esc(t('改用文件里的素材、设置与手动条目，并生成一个新角色。历史记录会保留。'))+'</p></div></div>',$('import'));
  $('dbody').onclick=event=>{
   const mode=event.target.closest('[data-mode]')?.dataset.mode;
   if(!mode)return;
   attempt(()=>{
    const {profile,manual}=importDesignLibrary(libraryProfile(),model.manualMaterials,incoming,mode);
    let saved;
    if(mode==='merge'){
     model.manualMaterials=manual;
     saved=saveLibrary(profile);
     draw();
    }else{
     const seed=newSeed(),result=generate(profile,seed);
     model.archivedManualMaterials??=Object.create(null);
     for(const entry of Object.values(model.manualMaterials).flat())model.archivedManualMaterials[entry.id]=entry;
     model.manualMaterials=manual;
     storeLibrary(profile);
     pref.branch='';pref.style=profile.settings.defaultStyle;pref.exploration=profile.settings.exploration;model.locks=[];
     saved=commit(seed,result);
    }
    libraries();closeDialog();
    if(saved)notify(t(mode==='merge'?'已合并设计库':'已替换设计库'));
   });
  };
 }catch(error){showError(t('导入失败：{message}',{message:localizeAppError(error)}))}
};
$('ratingFilter').onchange=()=>records({repeatEmpty:true});
$('records').onclick=event=>{
 const button=event.target.closest('[data-restore]');if(!button)return;
 const record=model.history.find(entry=>entry.id===button.dataset.restore);
 model.current=structuredClone(record);model.active=record.profileId;
 promptUndo=null;
 if(choicesFor('style',sel(),libraryProfile()).some(entry=>entry.id===sel().style))pref.style=sel().style;
 pref.branch='';model.locks=[];similar=false;
 const saved=persist();draw('cast');announceCast();location.hash='studio';if(saved)notify(t('已恢复角色设定和编辑文本'));
};
$('moreSettings').onclick=event=>{
 // Exploration lives in the prefs; the probabilities and the threshold in the library.
 const keys={exploration:'探索度',accessoryProbability:'头饰出现概率',nonhumanProbability:'非人特征出现概率',propProbability:'道具出现概率',similarityThreshold:'历史相似度阈值'};
 const settings={...libraryProfile().settings,exploration:pref.exploration};
 showDialog(t('高级设置'),'<form id="settingsForm" method="post">'+Object.entries(keys).map(([k,name])=>'<label class="settinglabel">'+esc(t('{label}（%）',{label:t(name)}))+'<input type="number" min="0" max="100" required step="any" value="'+Math.round(settings[k]*1e4)/100+'" id="'+k+'"></label>').join('')+'<p class="note">'+esc(t(seedReplayHint))+'</p><button type="submit" id="saveSettings" class="copy">'+esc(t('保存设置'))+'</button></form>',event.currentTarget);
 const form=$('settingsForm'),edited=new Set();
 form.oninput=event=>edited.add(event.target.id);
 const changed=k=>edited.has(k)&&$(k).valueAsNumber/100!==settings[k];
 form.onsubmit=event=>{
  event.preventDefault();
  if(!Object.keys(keys).some(changed)){if(storageFailed)persist();closeDialog();return}
  attempt(()=>{
   const edits=Object.keys(keys).filter(changed),next=structuredClone(libraryProfile());
   for(const k of edits)if(k!=='exploration')next.settings[k]=$(k).valueAsNumber/100;
   validate(next);
   if(edits.includes('exploration'))pref.exploration=$('exploration').valueAsNumber/100;
   const saved=edits.some(k=>k!=='exploration')?saveLibrary(next):persist();
   closeDialog();if(saved)notify(t('生成设置已保存'));
  });
 };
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
 dialogOpener=null;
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
const cloudHistory=createCloudHistory();
const imageViews=initializeImages(()=>({prompt:$('output').value,seed:cur().seed,language:pref.lang,castId:cur().id}),cloudHistory,{
 onResult(record,{castId}){
  const replaced=Boolean(imageResultId&&imageResultId!==record.id);
  imageResultId=record.id;imageResultCastId=castId;
  if(replaced&&rateUndo?.target==='image'){rateUndo=null;$('noteForm').hidden=true}
  renderRating();
 },
});
const historyTabs=[$('promptHistoryTab'),$('imageHistoryTab')];
let historyIndex=0;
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
 if(index===0) {
  imageViews.hideHistory();
  records();
 } else void imageViews.showHistory();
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

function persistPromptPatch(patch) {
 try{localStorage.setItem(storage,JSON.stringify({...model,...patch}));storageFailed=false;}
 catch(error){throw new Error(t('当前浏览器没有足够空间写入提示词历史。'),{cause:error});}
 Object.assign(model,patch);
}
initializeHistoryBackup({
 cloud:cloudHistory,
 readPrompts:()=>makePromptBackup(model),
 mergePrompts(backup){
  const result=mergePromptBackup(model,backup,readHistoryLimits().promptCount);
  persistPromptPatch(result.patch);
  return result;
 },
 applyPromptLimit(limit){
  const before=model.history.length;
  if(before>limit)persistPromptPatch(trimPromptHistory(model,limit));
  return before-model.history.length;
 },
 refreshHistory(){if(location.hash==='#history')showHistoryTab(historyIndex);},
});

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
 if(visible)$('imageStudio').scrollIntoView({behavior:reduced()?'auto':'smooth',block:'nearest'});
 if(!visible&&location.hash==='#imageStudio')history.replaceState(history.state,'','#studio');
};
setupPageNavigation(page);
