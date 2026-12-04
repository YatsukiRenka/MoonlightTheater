import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate, renderPrompt, renderPromptRow, validate} from '../engine/engine.mjs';
import {omitPromptBackground} from './prompt-background.mjs';

const readJson = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));
const official = validate(clone(readJson('../../library/official.json')));

function selectionWithWhiteBackground(profile = official) {
  return generate(profile, 'transparent-background-prompt', {fixed: {background: 'white'}}).selection;
}

function profileWithBackgroundAt(position) {
  const profile = clone(official);
  const sourceParagraph = profile.promptLayout.find(paragraph => paragraph.some(sentence => {
    const parts = Array.isArray(sentence) ? sentence : sentence.parts;
    return parts.some(part => part.row === 'background');
  }));
  const backgroundIndex = sourceParagraph.findIndex(sentence => {
    const parts = Array.isArray(sentence) ? sentence : sentence.parts;
    return parts.some(part => part.row === 'background');
  });
  const [backgroundSentence] = sourceParagraph.splice(backgroundIndex, 1);
  if (position === 'first') profile.promptLayout[0].unshift(backgroundSentence);
  else profile.promptLayout.at(-1).push(backgroundSentence);
  return validate(profile);
}

test('transparent prompt helper removes one rendered background sentence in all languages', () => {
  const selection = selectionWithWhiteBackground();
  for (const language of ['zh', 'en', 'ja']) {
    const prompt = renderPrompt(official, selection, language);
    const withoutBackground = renderPrompt(official, {...selection, background: 'unspecified'}, language);
    const backgroundText = renderPromptRow(official, selection, 'background', language);
    const result = omitPromptBackground({
      profile: official, selection, language, prompt,
    });

    assert.equal(result.prompt, withoutBackground, `${language} prompt and separator`);
    assert.equal(result.backgroundText, backgroundText, `${language} note wording`);
  }
});

test('transparent prompt helper preserves edits outside the background sentence', () => {
  const selection = selectionWithWhiteBackground();
  for (const language of ['zh', 'en', 'ja']) {
    const prompt = renderPrompt(official, selection, language);
    const withoutBackground = renderPrompt(official, {...selection, background: 'unspecified'}, language);
    const prefix = 'Operator note before.\n\n';
    const suffix = '\n\nOperator note after.';
    const result = omitPromptBackground({
      profile: official, selection, language, prompt: prefix + prompt + suffix,
    });

    assert.equal(result.prompt, prefix + withoutBackground + suffix, language);
  }
});

test('transparent prompt helper leaves a line break that replaces the preceding sentence separator', () => {
  const selection = selectionWithWhiteBackground();
  for (const language of ['zh', 'en', 'ja']) {
    const prompt = renderPrompt(official, selection, language);
    const withoutBackground = renderPrompt(official, {...selection, background: 'unspecified'}, language);
    const presentation = renderPromptRow(official, selection, 'presentation', language);
    const backgroundText = renderPromptRow(official, selection, 'background', language);
    const separator = language === 'en' ? '. ' : '。';
    const precedingSentence = presentation + separator;
    assert.ok(prompt.includes(precedingSentence + backgroundText), language);

    const edited = prompt.replace(precedingSentence, 'Custom preceding description\n  ');
    const expected = withoutBackground.replace(precedingSentence, 'Custom preceding description\n  ');
    const result = omitPromptBackground({profile: official, selection, language, prompt: edited});
    assert.equal(result.prompt, expected, language);
    assert.equal(result.backgroundText, backgroundText, language);
  }
});

test('transparent prompt helper preserves edited whitespace after an unchanged sentence ending', () => {
  const language = 'en';
  const selection = selectionWithWhiteBackground();
  const prompt = renderPrompt(official, selection, language);
  const backgroundText = renderPromptRow(official, selection, 'background', language);
  const sentence = `${backgroundText}. `;
  const edited = prompt.replace(sentence, `${backgroundText}.\n\t`);
  const result = omitPromptBackground({profile: official, selection, language, prompt: edited});
  assert.equal(result.prompt, prompt.replace(sentence, '\n\t'));
  assert.equal(result.backgroundText, backgroundText);

  const rewritten = prompt.replace(sentence, `${backgroundText}!\n\t`);
  const protectedResult = omitPromptBackground({profile: official, selection, language, prompt: rewritten});
  assert.equal(protectedResult.prompt, rewritten);
  assert.equal(protectedResult.backgroundText, '');
});

test('transparent prompt helper leaves a custom layout line break before the final background sentence', () => {
  const language = 'en';
  const profile = profileWithBackgroundAt('last');
  const selection = selectionWithWhiteBackground(profile);
  const prompt = renderPrompt(profile, selection, language);
  const backgroundText = renderPromptRow(profile, selection, 'background', language);
  const ending = `. ${backgroundText}.`;
  assert.ok(prompt.endsWith(ending));
  const editedPrefix = prompt.slice(0, -ending.length) + '\n';
  const result = omitPromptBackground({
    profile, selection, language, prompt: `${editedPrefix}${backgroundText}.`,
  });

  assert.equal(result.prompt, editedPrefix);
  assert.equal(result.backgroundText, backgroundText);
});

test('transparent prompt helper leaves a rewritten or duplicated background sentence unchanged', () => {
  const selection = selectionWithWhiteBackground();
  for (const language of ['zh', 'en', 'ja']) {
    const prompt = renderPrompt(official, selection, language);
    const backgroundText = renderPromptRow(official, selection, 'background', language);
    for (const changedText of [
      prompt.replace(backgroundText, `${backgroundText} (edited)`),
      prompt.replace(backgroundText, `A painted ${backgroundText}`),
    ]) {
      const edited = omitPromptBackground({profile: official, selection, language, prompt: changedText});
      assert.equal(edited.prompt, changedText, `${language} edited sentence`);
      assert.equal(edited.backgroundText, '', `${language} edited note`);
    }

    const duplicatedPrompt = `${prompt}\n\n${prompt}`;
    const duplicated = omitPromptBackground({profile: official, selection, language, prompt: duplicatedPrompt});
    assert.equal(duplicated.prompt, duplicatedPrompt, `${language} duplicate sentence`);
    assert.equal(duplicated.backgroundText, '', `${language} duplicate note`);
  }
});

test('transparent prompt helper counts duplicate wording at both prompt boundaries', () => {
  const profile = profileWithBackgroundAt('last');
  const selection = selectionWithWhiteBackground(profile);
  const backgroundText = renderPromptRow(profile, selection, 'background', 'en');
  const prompt = renderPrompt(profile, selection, 'en');
  const duplicatedPrompt = `${backgroundText}. ${prompt}`;
  const result = omitPromptBackground({profile, selection, language: 'en', prompt: duplicatedPrompt});

  assert.equal(result.prompt, duplicatedPrompt);
  assert.equal(result.backgroundText, '');
});

test('transparent prompt helper protects wording duplicated on a separate line', () => {
  const selection = selectionWithWhiteBackground();
  const prompt = renderPrompt(official, selection, 'en');
  const backgroundText = renderPromptRow(official, selection, 'background', 'en');
  const duplicatedPrompt = `${prompt}\nOperator note\n${backgroundText}.`;
  const result = omitPromptBackground({
    profile: official, selection, language: 'en', prompt: duplicatedPrompt,
  });

  assert.equal(result.prompt, duplicatedPrompt);
  assert.equal(result.backgroundText, '');
});

test('transparent prompt helper accepts edited predecessor punctuation and rejects adjacent file suffixes', () => {
  const selection = selectionWithWhiteBackground();
  const prompt = renderPrompt(official, selection, 'en');
  const presentationText = renderPromptRow(official, selection, 'presentation', 'en');
  const editedPredecessor = prompt.replace(`${presentationText}. `, `${presentationText}! `);
  const withoutBackground = renderPrompt(official, {...selection, background: 'unspecified'}, 'en');
  const expected = withoutBackground.replace(`${presentationText}. `, `${presentationText}! `);
  const removed = omitPromptBackground({profile: official, selection, language: 'en', prompt: editedPredecessor});
  assert.equal(removed.prompt, expected);

  const lastProfile = profileWithBackgroundAt('last');
  const lastSelection = selectionWithWhiteBackground(lastProfile);
  const lastPrompt = renderPrompt(lastProfile, lastSelection, 'en');
  const fileSuffixPrompt = `${lastPrompt}png`;
  const fileSuffix = omitPromptBackground({
    profile: lastProfile, selection: lastSelection, language: 'en', prompt: fileSuffixPrompt,
  });
  assert.equal(fileSuffix.prompt, fileSuffixPrompt);
  assert.equal(fileSuffix.backgroundText, '');
});

test('transparent prompt helper keeps unspecified and missing background selections unchanged', () => {
  for (const selection of [
    selectionWithWhiteBackground(),
    {...selectionWithWhiteBackground(), background: 'unspecified'},
  ]) {
    const candidate = {...selection};
    if (candidate.background !== 'unspecified') delete candidate.background;
    for (const language of ['zh', 'en', 'ja']) {
      const prompt = `Editable ${language} prompt`;
      const result = omitPromptBackground({profile: official, selection: candidate, language, prompt});
      assert.equal(result.prompt, prompt, `${language} selection`);
      assert.equal(result.backgroundText, '', `${language} note`);
    }
  }
});

test('transparent prompt helper handles background sentence at first and last layout positions', () => {
  for (const position of ['first', 'last']) {
    const profile = profileWithBackgroundAt(position);
    const selection = selectionWithWhiteBackground(profile);
    for (const language of ['zh', 'en', 'ja']) {
      const prompt = renderPrompt(profile, selection, language);
      const withoutBackground = renderPrompt(profile, {...selection, background: 'unspecified'}, language);
      const padding = position === 'first' ? '  ' : '';
      const result = omitPromptBackground({profile, selection, language, prompt: padding + prompt});
      assert.equal(result.prompt, padding + withoutBackground, `${position} ${language}`);
      assert.equal(result.backgroundText, renderPromptRow(profile, selection, 'background', language),
        `${position} ${language} note`);
    }
  }
});
