import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {mergeOfficialRelease} from './library-upgrade.mjs';
import {validate} from './engine.mjs';

const [oldRelease, previousRelease, newRelease] = await Promise.all([
 readFile(new URL('../../library/releases/0.1.0.json', import.meta.url), 'utf8').then(JSON.parse),
 readFile(new URL('../../library/releases/0.2.2.json', import.meta.url), 'utf8').then(JSON.parse),
 readFile(new URL('../../library/official.json', import.meta.url), 'utf8').then(JSON.parse),
]);

function copy(value) {
 return JSON.parse(JSON.stringify(value));
}

function namedRuleIds(profile, rowId) {
 const ids = new Set();
 for (const rule of profile.rules.compatibility || []) {
  if (rule.row === rowId) {
   for (const id of [...(rule.allow || []), ...(rule.deny || [])]) ids.add(id);
  }
  if (rule.when?.row === rowId) {
   for (const id of rule.when.ids || []) ids.add(id);
  }
 }
 return ids;
}

function japaneseFree(value) {
 if (Array.isArray(value)) return value.map(japaneseFree);
 if (!value || typeof value !== 'object') return value;
 return Object.fromEntries(Object.entries(value)
  .filter(([key]) => key !== 'ja')
  .map(([key, item]) => [key, japaneseFree(item)]));
}

test(`untouched 0.1.0 library updates to exact ${newRelease.profileVersion} release`, () => {
 const {profile, report} = mergeOfficialRelease(copy(oldRelease), oldRelease, newRelease);

 assert.deepEqual(profile, newRelease);
 assert.equal(report.changed, false);
 assert.deepEqual(report.kept, []);
 assert.deepEqual(report.notCarriedOver, []);
});

test('untouched 0.2.2 library updates to exact 0.2.3 release', () => {
 assert.equal(previousRelease.profileVersion, '0.2.2');
 assert.equal(newRelease.profileVersion, '0.2.3');

 const {profile, report} = mergeOfficialRelease(copy(previousRelease), previousRelease, newRelease);

 assert.deepEqual(profile, newRelease);
 assert.equal(report.changed, false);
 assert.deepEqual(report.kept, []);
 assert.deepEqual(report.notCarriedOver, []);
});

test('an edited retired chibi style stays as a user entry while the untouched entry disappears', () => {
 const userLibrary = copy(previousRelease);
 const oldChibi = userLibrary.styles.find(entry => entry.id === 'chibi');
 assert.ok(oldChibi);
 oldChibi.en += ' with my edits';

 const {profile, report} = mergeOfficialRelease(userLibrary, previousRelease, newRelease);
 const preserved = profile.styles.find(entry => entry.id === 'chibi');
 const untouched = mergeOfficialRelease(copy(previousRelease), previousRelease, newRelease).profile;

 assert.equal(preserved.en, oldChibi.en);
 assert.ok(report.kept.some(entry => entry.row === 'style' && entry.id === 'chibi'
  && entry.action === 'preserved-retired'));
 assert.ok(!untouched.styles.some(entry => entry.id === 'chibi'));
 validate(profile);
});

test('renamed 0.2.2 presentation keeps its name while receiving the new background rule', () => {
 const userLibrary = copy(previousRelease);
 const presentation = userLibrary.presentations.find(entry => entry.id === 'white_fullbody');
 const originalPrompt = presentation.en;
 presentation.name.en = 'My custom full-body title';

 const {profile, report} = mergeOfficialRelease(userLibrary, previousRelease, newRelease);
 const updatedPresentation = profile.presentations.find(entry => entry.id === presentation.id);
 const backgroundRule = profile.rules.compatibility.find(rule => rule.row === 'background'
  && rule.when?.row === 'presentation' && rule.when.ids.includes(presentation.id));

 assert.equal(updatedPresentation.name.en, presentation.name.en);
 assert.equal(updatedPresentation.en, originalPrompt);
 assert.deepEqual(backgroundRule.allow, ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified']);
 assert.deepEqual(backgroundRule.message, {
  zh: '立绘使用简洁背景，不使用场景',
  en: 'A standing illustration uses a plain background, not a scene',
  ja: '立ち絵は簡素な背景を使い、シーンは使いません',
 });
 assert.equal(profile.profileVersion, '0.2.3');
 assert.ok(report.kept.some(entry => entry.row === 'presentation' && entry.id === presentation.id
  && entry.fields.includes('name.en')));
 validate(profile);
});

test('official release update carries declared presentation aspects', () => {
 const {profile} = mergeOfficialRelease(copy(oldRelease), oldRelease, newRelease);
 assert.deepEqual(Object.fromEntries(profile.presentations
  .filter(entry => Object.hasOwn(entry, 'aspect'))
  .map(({id, aspect}) => [id, aspect])), {
  landscape_poster: 'landscape',
  portrait_poster: 'portrait',
  avatar: 'square',
 });
});

test('entry edits, outfit addition and deletion, and numeric settings survive update', () => {
 const userLibrary = copy(oldRelease);
 const outfitIds = new Set(newRelease.pools.outfit.map(entry => entry.id));
 const namedOutfitIds = namedRuleIds(newRelease, 'outfit');
 const deleted = userLibrary.pools.outfit.find(entry => outfitIds.has(entry.id) && !namedOutfitIds.has(entry.id));
 assert.ok(deleted, 'fixture has a deletable shared outfit');

 const changed = userLibrary.pools.outfit.find(entry => outfitIds.has(entry.id) && entry.id !== deleted.id);
 const expectedWeight = changed.weight + 0.25;
 const expectedEnglish = `${changed.en} edited`;
 changed.weight = expectedWeight;
 changed.en = expectedEnglish;
 userLibrary.pools.outfit.push({
  id: 'user_outfit', zh: 'custom outfit', en: 'custom outfit entry', weight: 1, tags: ['casual'],
 });
 userLibrary.pools.outfit = userLibrary.pools.outfit.filter(entry => entry.id !== deleted.id);
 userLibrary.settings.accessoryProbability = 0.41;
 userLibrary.settings.exploration = 0.37;

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 const changedResult = profile.pools.outfit.find(entry => entry.id === changed.id);
 assert.equal(changedResult.weight, expectedWeight);
 assert.equal(changedResult.en, expectedEnglish);
 assert.ok(profile.pools.outfit.some(entry => entry.id === 'user_outfit'));
 assert.ok(!profile.pools.outfit.some(entry => entry.id === deleted.id));
 assert.equal(profile.settings.accessoryProbability, 0.41);
 assert.equal(profile.settings.exploration, 0.37);
 assert.equal(report.changed, true);
 assert.ok(report.kept.some(entry => entry.row === 'outfit' && entry.id === changed.id));
 assert.ok(report.kept.some(entry => entry.row === 'outfit' && entry.id === 'user_outfit'));
 assert.ok(report.kept.some(entry => entry.row === 'outfit' && entry.id === deleted.id && entry.action === 'deleted'));
 assert.ok(report.kept.some(entry => entry.kind === 'setting' && entry.id === 'accessoryProbability'));
 validate(profile);
});

test('deleted default style is restored from newer release', () => {
 const userLibrary = copy(oldRelease);
 const defaultStyle = newRelease.settings.defaultStyle;
 userLibrary.styles = userLibrary.styles.filter(entry => entry.id !== defaultStyle);

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 assert.ok(profile.styles.some(entry => entry.id === defaultStyle));
 assert.ok(report.notCarriedOver.some(entry => entry.row === 'style'
  && entry.id === defaultStyle && entry.reason === 'required'));
 validate(profile);
});

test('deleted rule-referenced entry and last required weighted row keep valid choices', () => {
 const userLibrary = copy(oldRelease);
 const referencedOutfit = 'hoodie';
 assert.ok(userLibrary.pools.outfit.some(entry => entry.id === referencedOutfit));
 assert.ok(newRelease.pools.outfit.some(entry => entry.id === referencedOutfit));
 userLibrary.pools.outfit = userLibrary.pools.outfit.filter(entry => entry.id !== referencedOutfit);
 userLibrary.branches = [];

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 assert.ok(profile.pools.outfit.some(entry => entry.id === referencedOutfit));
 assert.ok(profile.branches.some(entry => entry.weight > 0));
 assert.ok(report.notCarriedOver.some(entry => entry.row === 'outfit'
  && entry.id === referencedOutfit && entry.reason === 'required'));
 assert.ok(report.notCarriedOver.some(entry => entry.row === 'branch' && entry.action === 'restored'));
 const restoredBranch = newRelease.branches.find(entry => entry.weight > 0);
 assert.ok(!report.kept.some(entry => entry.row === 'branch'
  && entry.id === restoredBranch.id && entry.action === 'deleted'));
 validate(profile);
});

test('restoring a required color preserves the weight edit on the other color', () => {
 const userLibrary = copy(oldRelease);
 const [palette] = userLibrary.palettes;
 const [kept, removed] = palette.hairColors;
 kept.weight = 0;
 palette.hairColors = [kept];

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);
 const newColors = profile.palettes.find(entry => entry.id === palette.id).hairColors;
 const names = newRelease.legacy[oldRelease.profileVersion].colours;
 assert.equal(newColors.find(color => color.zh === names[kept.zh]).weight, 0);
 assert.ok(newColors.some(color => color.zh === names[removed.zh] && (color.weight ?? 1) > 0));
 assert.ok(report.notCarriedOver.some(item => item.palette === palette.id
  && item.id === names[removed.zh] && item.reason === 'required'));
 validate(profile);
});

test('changes and additions in old-only rows are reported as not carried over', () => {
 const userLibrary = copy(oldRelease);
 const changedPose = userLibrary.pools.pose[0];
 changedPose.zh = `${changedPose.zh} edited`;
 userLibrary.pools.hair.push({
  id: 'user_hair', zh: 'custom hair', en: 'custom hair entry', weight: 1, tags: ['casual'],
 });

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 assert.ok(report.notCarriedOver.some(entry => entry.row === 'hair' && entry.id === 'user_hair'));
 assert.ok(report.notCarriedOver.some(entry => entry.row === 'pose'
  && entry.id === changedPose.id && entry.fields.includes('zh')));
 assert.ok(!Object.hasOwn(profile.pools, 'hair'));
 assert.ok(!Object.hasOwn(profile.pools, 'pose'));
});

test('user-added palette and its legacy colors survive update', () => {
 const userLibrary = copy(oldRelease);
 const palette = copy(userLibrary.palettes[0]);
 palette.id = 'user_palette';
 palette.zh = 'user palette';
 palette.en = 'user palette';
 userLibrary.palettes.push(palette);

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 const carried = profile.palettes.find(entry => entry.id === 'user_palette');
 assert.ok(carried);
 assert.equal(carried.hairColors.length, palette.hairColors.length);
 assert.equal(carried.eyeColors.length, palette.eyeColors.length);
 assert.equal(carried.hairColors[0].zh,
  newRelease.legacy['0.1.0'].colours[palette.hairColors[0].zh]);
 assert.ok(report.kept.some(entry => entry.row === 'palette' && entry.id === 'user_palette'));
 validate(profile);
});

test('color-only edits retain palette removed by newer release', () => {
 const userLibrary = copy(oldRelease);
 const newReleaseWithoutPalette = copy(newRelease);
 const retired = userLibrary.palettes[0];
 const editedColor = retired.hairColors[0];
 editedColor.en = `${editedColor.en} edited`;
 newReleaseWithoutPalette.palettes = newReleaseWithoutPalette.palettes
  .filter(entry => entry.id !== retired.id);

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newReleaseWithoutPalette);

 const carried = profile.palettes.find(entry => entry.id === retired.id);
 assert.ok(carried);
 assert.equal(carried.hairColors[0].en, editedColor.en);
 assert.ok(report.kept.some(entry => entry.row === 'palette'
  && entry.id === retired.id && entry.action === 'preserved-retired'));
 validate(profile);
});

test('color row collection can be renamed while matching by row id', () => {
 const userLibrary = copy(oldRelease);
 const palette = userLibrary.palettes.find(entry => entry.id === 'strawberry');
 palette.hairColors[0].en = `${palette.hairColors[0].en} edited`;
 const renamedRelease = copy(newRelease);
 const hairColorRow = renamedRelease.rows.find(row => row.id === 'hairColor');
 hairColorRow.collection = 'hairTones';
 for (const entry of renamedRelease.palettes) {
  entry.hairTones = entry.hairColors;
  delete entry.hairColors;
 }

 const {profile} = mergeOfficialRelease(userLibrary, oldRelease, renamedRelease);

 const carried = profile.palettes.find(entry => entry.id === 'strawberry');
 assert.equal(carried.hairTones[0].en, `${newRelease.palettes.find(entry => entry.id === 'strawberry').hairColors[0].en} edited`);
 assert.ok(!Object.hasOwn(carried, 'hairColors'));
 validate(profile);
});

test('library stored without Japanese translations counts as untouched', () => {
 const userLibrary = japaneseFree(oldRelease);

 const {profile, report} = mergeOfficialRelease(userLibrary, oldRelease, newRelease);

 assert.equal(report.changed, false);
 assert.deepEqual(profile, newRelease);
});

test('same-release update preserves valid user library content and reports changes', () => {
 const userLibrary = copy(newRelease);
 const outfit = userLibrary.pools.outfit[0];
 outfit.zh = `${outfit.zh} edited`;
 userLibrary.settings.exploration = 0.44;
 userLibrary.pools.outfit.push({
  id: 'same_release_outfit', zh: 'custom outfit', en: 'custom outfit entry', weight: 1, tags: ['casual'],
 });
 validate(userLibrary);

 const {profile, report} = mergeOfficialRelease(userLibrary, newRelease, newRelease);

 assert.deepEqual(profile, userLibrary);
 assert.equal(report.changed, true);
 assert.ok(report.kept.length > 0);
});

test('release merge drops orphan pools, orphan weights, and undeclared schema 2 rules', () => {
 const releaseWithResidue = copy(newRelease);
 releaseWithResidue.pools.unusedPool = [
  {id: 'obsolete', zh: 'Obsolete', en: 'Obsolete', weight: 1, tags: []},
 ];
 releaseWithResidue.rules.headAccessoryExcludeWhenNonhuman = oldRelease.rules.headAccessoryExcludeWhenNonhuman;
 const untouched = mergeOfficialRelease(copy(oldRelease), oldRelease, releaseWithResidue).profile;
 assert.equal(Object.hasOwn(untouched.pools, 'unusedPool'), false);
 assert.deepEqual(Object.keys(untouched.rules).sort(), ['compatibility', 'similarityWeights']);
 validate(untouched);

 const userLibrary = copy(newRelease);
 userLibrary.pools.unusedPool = releaseWithResidue.pools.unusedPool;
 userLibrary.rules.similarityWeights.removedRow = 0.25;
 userLibrary.rules.undeclaredRule = true;
 userLibrary.pools.outfit[0].en += ' edited';
 const merged = mergeOfficialRelease(userLibrary, newRelease, newRelease).profile;
 assert.equal(Object.hasOwn(merged.pools, 'unusedPool'), false);
 assert.equal(Object.hasOwn(merged.rules.similarityWeights, 'removedRow'), false);
 assert.deepEqual(Object.keys(merged.rules).sort(), ['compatibility', 'similarityWeights']);
 assert.ok(merged.pools.outfit[0].en.endsWith(' edited'));
 validate(merged);
});
