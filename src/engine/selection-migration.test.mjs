import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {availableSelection, compatible, generate, rowsFor} from './engine.mjs';
import {carryLocks, carrySelection, carrySelectionWithOrigins, migrateChibiSelection} from './selection-migration.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const oldRelease = read('../../library/releases/0.1.0.json');
const previousRelease = read('../../library/releases/0.2.2.json');
const newRelease = read('../../library/official.json');

test('legacy chibi selections migrate into the default style and two-head proportion', () => {
  const legacy = {style: 'chibi', silhouette: 'tall'};
  const migrated = migrateChibiSelection(previousRelease, newRelease, legacy);

  assert.deepEqual(migrated, {
    style: newRelease.settings.defaultStyle,
    silhouette: 'tall',
    proportion: 'chibi_2',
  });
  assert.equal(legacy.style, 'chibi');
  assert.equal(Object.hasOwn(legacy, 'proportion'), false);
});

test('explicit proportions and profiles without the row keep chibi style selection unchanged', () => {
  const explicit = {style: 'chibi', proportion: 'normal'};
  const withoutRow = {style: 'chibi'};
  const sameVersionLegacy = {style: 'chibi'};

  assert.ok(migrateChibiSelection(newRelease, newRelease, explicit) === explicit);
  assert.ok(migrateChibiSelection(oldRelease, oldRelease, withoutRow) === withoutRow);
  assert.deepEqual(migrateChibiSelection(newRelease, newRelease, sameVersionLegacy), {
    style: newRelease.settings.defaultStyle,
    proportion: 'chibi_2',
  });
});

test('every built-in hair, pose and face entry maps to valid schema 2 entries', () => {
  const replacements = newRelease.legacy['0.1.0'].rows;
  for (const rowId of ['hair', 'pose', 'face']) {
    for (const entry of oldRelease.pools[rowId]) {
      const expected = replacements[rowId][entry.id];
      const carried = carrySelection({[rowId]: entry.id}, oldRelease, newRelease);
      assert.deepEqual(carried, {...expected, skinTone: 'unspecified', streak: null}, `${rowId}.${entry.id}`);
      for (const [targetRow, targetId] of Object.entries(expected)) {
        assert.ok(newRelease.pools[targetRow].some(item => item.id === targetId), `${targetRow}.${targetId}`);
      }
    }
  }
});

test('all old palette colour names map into their matching schema 2 palettes', () => {
  const colourMap = newRelease.legacy['0.1.0'].colours;
  const oldNames = new Set();

  for (const palette of oldRelease.palettes) {
    const targetPalette = newRelease.palettes.find(item => item.id === palette.id);
    assert.ok(targetPalette, `palette ${palette.id}`);
    for (const [row, field] of [['hairColor', 'hairColors'], ['eyeColor', 'eyeColors']]) {
      for (const color of palette[field]) {
        oldNames.add(color.zh);
        const mapped = colourMap[color.zh];
        assert.ok(mapped, `missing colour mapping for ${color.zh}`);
        assert.ok(targetPalette[field].some(item => item.zh === mapped), `${palette.id}.${mapped}`);
        assert.deepEqual(carrySelection({palette: palette.id, [row]: color.zh}, oldRelease, newRelease), {
          palette: palette.id,
          [row]: mapped,
          skinTone: 'unspecified',
          streak: null,
        });
      }
    }
  }

  assert.equal(oldNames.size, Object.keys(colourMap).length);
});

test('a full 0.1.0 selection carries into fixed values accepted by schema 2 generation', () => {
  const oldSelection = generate(oldRelease, 'migration-full-selection').selection;
  const carried = carrySelection(oldSelection, oldRelease, newRelease);
  const result = generate(newRelease, 'migration-target-selection', {fixed: carried});

  assert.ok(Object.keys(carried).length > 0);
  assert.equal(carried.skinTone, 'unspecified');
  assert.equal(Object.hasOwn(carried, 'background'), false);
  assert.deepEqual(Object.fromEntries(Object.keys(carried).map(key => [key, result.selection[key]])), carried);
  assert.equal(result.selection.skinTone, 'unspecified');
  assert.ok(['white', 'soft_solid', 'gradient', 'shapes', 'bokeh'].includes(result.selection.background),
    `seed should choose a weighted plain background, got ${result.selection.background}`);
});

test('legacy defaults apply only when their target row value is offered and never carry a lock', () => {
  const carried = carrySelectionWithOrigins({}, oldRelease, newRelease);
  assert.equal(carried.selection.skinTone, 'unspecified');
  assert.equal(carried.origins.has('skinTone'), false);
  assert.deepEqual(carryLocks(['skinTone'], {}, oldRelease, newRelease), []);

  const target = structuredClone(newRelease);
  const colorRow = target.rows.find(row => row.kind === 'color');
  target.legacy['0.1.0'].defaults[colorRow.id] = target.palettes[0][colorRow.collection][0].zh;
  const withoutPalette = carrySelection({}, oldRelease, target);
  assert.equal(Object.hasOwn(withoutPalette, colorRow.id), false);

  const constrained = structuredClone(newRelease);
  const skinToneRule = {
    when: {row: 'presentation', ids: ['white_fullbody']},
    row: 'skinTone',
    deny: ['unspecified'],
    message: {zh: 'blocked zh', en: 'blocked en', ja: 'blocked ja'},
  };
  constrained.rules.compatibility.push(skinToneRule);
  const incompatibleDefault = carrySelection({presentation: 'white_fullbody'}, oldRelease, constrained);
  assert.equal(Object.hasOwn(incompatibleDefault, 'skinTone'), false);

  const outfit = oldRelease.pools.outfit[0].id;
  constrained.rules.compatibility.pop();
  constrained.rules.compatibility.push({
    when: {row: 'presentation', ids: ['white_fullbody']},
    row: 'outfit',
    deny: [outfit],
    message: {zh: 'blocked zh', en: 'blocked en', ja: 'blocked ja'},
  });
  assert.equal(compatible(constrained, {presentation: 'white_fullbody', outfit}), 'blocked zh');
  const unrelatedConflict = carrySelection({presentation: 'white_fullbody', outfit}, oldRelease, constrained);
  assert.equal(unrelatedConflict.skinTone, 'unspecified');
});

test('unmapped user hair entry is omitted while shared manual entry is preserved', () => {
  const source = structuredClone(oldRelease);
  source.pools.hair.push({id: 'user_hair', zh: '用戶髮型', en: 'User hair', weight: 1, tags: []});
  const manualOutfit = {id: 'manual-outfit', zh: '手動服裝', en: 'Manual outfit', manual: true};
  const manual = {outfit: [manualOutfit]};
  const carried = carrySelection({hair: 'user_hair', outfit: manualOutfit.id}, source, newRelease, manual);

  assert.deepEqual(carried, {outfit: manualOutfit.id, skinTone: 'unspecified', streak: null});
});

test('native color value is dropped when target has no selected palette', () => {
  const color = oldRelease.palettes[0].hairColors[0].zh;
  assert.deepEqual(carrySelection({hairColor: color}, oldRelease, newRelease), {
    skinTone: 'unspecified',
    streak: null,
  });
});

test('target-only optional rows stay null even when a legacy default exists', () => {
  const sourceRows = rowsFor(oldRelease);
  const targetOnlyOptionalRows = rowsFor(newRelease).filter(row => row.probability
    && !sourceRows.some(sourceRow => sourceRow.id === row.id));
  assert.ok(targetOnlyOptionalRows.length > 0);

  const target = structuredClone(newRelease);
  const optionalRow = targetOnlyOptionalRows.find(row => row.kind === 'pool'
    && target.pools[row.collection]?.length);
  assert.ok(optionalRow);
  target.legacy['0.1.0'].defaults[optionalRow.id] = target.pools[optionalRow.collection][0].id;

  const carried = carrySelection({}, oldRelease, target);
  for (const row of targetOnlyOptionalRows) assert.equal(carried[row.id], null, row.id);
});

test('shared optional rows preserve null and their valid source value', () => {
  const sharedOptionalRow = rowsFor(oldRelease).find(row => row.probability
    && rowsFor(newRelease).some(targetRow => targetRow.id === row.id));
  assert.ok(sharedOptionalRow);

  assert.equal(carrySelection({[sharedOptionalRow.id]: null}, oldRelease, newRelease)[sharedOptionalRow.id], null);

  const oldEntries = oldRelease.pools[sharedOptionalRow.collection];
  const targetEntries = newRelease.pools[sharedOptionalRow.collection];
  const value = targetEntries.find(entry => oldEntries.some(oldEntry => oldEntry.id === entry.id))?.id;
  assert.ok(value);
  assert.equal(carrySelection({[sharedOptionalRow.id]: value}, oldRelease, newRelease)[sharedOptionalRow.id], value);
});

test('carrySelectionWithOrigins identifies only rows whose values came from source rows', () => {
  const {selection, origins} = carrySelectionWithOrigins({hair: 'long_straight'}, oldRelease, newRelease);

  assert.equal(selection.streak, null);
  assert.equal(origins.get('hairLength'), 'hair');
  assert.equal(origins.has('streak'), false);
});

test('shared color can follow a palette supplied by a source-only row mapping', () => {
  const target = structuredClone(newRelease);
  const palette = oldRelease.palettes[0];
  const hairColor = palette.hairColors[0].zh;
  const mappedColor = target.legacy['0.1.0'].colours[hairColor];
  target.legacy['0.1.0'].rows.pose.front = {
    palette: palette.id,
    viewAngle: 'front',
    action: 'relaxed',
  };

  assert.deepEqual(carrySelection({pose: 'front', hairColor}, oldRelease, target), {
    palette: palette.id,
    hairColor: mappedColor,
    viewAngle: 'front',
    action: 'relaxed',
    skinTone: 'unspecified',
    streak: null,
  });
});

test('locks follow only values carried from their exact source row', () => {
  const selection = {hair: 'long_straight', pose: 'front', outfit: 'not-a-real-outfit'};
  const locks = carryLocks(['hair', 'pose', 'outfit', 'unknown'], selection, oldRelease, newRelease);

  assert.deepEqual(locks, ['hairLength', 'hairTexture', 'hairTie', 'bangs', 'viewAngle', 'action']);
  assert.deepEqual(carryLocks(['hair'], {hair: 'user_hair'}, oldRelease, newRelease), []);
});

test('replacement lock follows source lineage when replacement overlaps a shared target row', () => {
  const target = structuredClone(newRelease);
  target.legacy['0.1.0'].rows.pose.front = {
    outfit: 'sailor',
    viewAngle: 'front',
    action: 'relaxed',
  };
  const selection = {outfit: 'hoodie', pose: 'front'};

  assert.deepEqual(carrySelection(selection, oldRelease, target), {
    outfit: 'hoodie',
    viewAngle: 'front',
    action: 'relaxed',
    skinTone: 'unspecified',
    streak: null,
  });
  assert.deepEqual(carryLocks(['pose', 'outfit'], selection, oldRelease, target), ['viewAngle', 'action', 'outfit']);
});

test('same-release carry preserves a valid selection and reverse carry drops unavailable rows safely', () => {
  const selection = generate(newRelease, 'same-release-migration').selection;
  assert.deepEqual(carrySelection(selection, newRelease, newRelease), selection);

  const reverse = carrySelection(selection, newRelease, oldRelease);
  assert.ok(!Object.hasOwn(reverse, 'hairLength'));
  assert.ok(!Object.hasOwn(reverse, 'viewAngle'));
  assert.deepEqual(availableSelection(oldRelease, reverse), reverse);
});

test('schema 1 ignores extra row declarations during carryover', () => {
  const withExtraRows = profile => ({
    ...profile,
    rows: [{id: 'ghost', kind: 'pool', collection: 'ghost', draw: 0}],
    pools: {...profile.pools, ghost: [{id: 'ghost-entry', zh: 'Ghost', en: 'Ghost'}]},
  });
  const source = withExtraRows(oldRelease);
  const target = withExtraRows(oldRelease);

  assert.deepEqual(carrySelection({hair: 'long_straight', ghost: 'ghost-entry'}, source, target), {
    hair: 'long_straight',
  });
});
