import {languages, t} from '../ui/i18n.mjs';
import {localizedText, renderPromptRow, rowsFor} from '../engine/engine.mjs';
import {studioRowSections} from '../studio/studio-layout.mjs';

export const REFERENCE_CHARACTER_SENTENCE = '画参考图中的这位角色，外貌以参考图为准；下文只补充服装、姿势与画风。';
const maskPromptTemplate = '只重画参考图中被遮罩标出的区域，其余部分与参考图保持完全一致。在遮罩区域内画：{content}。';
const referenceSentences = languages.map(language => t(REFERENCE_CHARACTER_SENTENCE, undefined, language));

export function imagePromptWithReferenceCharacter(prompt, language, hasReferences, enabled) {
  if (typeof prompt !== 'string' || !hasReferences || !enabled) return prompt;
  if (referenceSentences.some(sentence => prompt === sentence
    || (prompt.startsWith(sentence) && /[\s\p{White_Space}]/u.test(prompt[sentence.length])))) return prompt;
  const sentence = t(REFERENCE_CHARACTER_SENTENCE, undefined, language);
  return sentence + '\n\n' + prompt;
}

export function imageMaskContentRows(profile, selection, language, manual, displayValue) {
  const sections = studioRowSections(rowsFor(profile, 'studio'), profile.schemaVersion === 2 ? profile.groups : null);
  return sections.flatMap(({rows, label: groupLabel}, groupId) => {
    const group = localizedText(groupLabel, language);
    return rows.flatMap(({id, label}) => {
      const prompt = renderPromptRow(profile, selection, id, language, manual);
      if (!prompt.trim()) return [];
      return [{id, groupId, group, label: localizedText(label, language), value: displayValue(id), prompt}];
    });
  });
}

export function imagePromptForJob(prompt, language, {references, referenceCharacterPrompt, editLayer, maskContent}, getMaskContentRows) {
  if (editLayer?.type !== 'mask') {
    return imagePromptWithReferenceCharacter(prompt, language, references.length > 0, referenceCharacterPrompt);
  }

  const selected = new Set(maskContent?.rowIds);
  const phrases = selected.size
    ? getMaskContentRows(language).filter(row => selected.has(row.id) && row.prompt.trim()).map(row => row.prompt)
    : [];
  const extra = maskContent?.text?.trim();
  if (extra) phrases.push(extra);
  if (!phrases.length) return null;

  const separator = language === 'zh' ? '，' : t('、', undefined, language);
  return t(maskPromptTemplate, {content: phrases.join(separator)}, language);
}
