import {languages, t} from './i18n.mjs';

export const REFERENCE_CHARACTER_SENTENCE = '画参考图中的这位角色，外貌以参考图为准；下文只补充服装、姿势与画风。';
const referenceSentences = languages.map(language => t(REFERENCE_CHARACTER_SENTENCE, undefined, language));

export function imagePromptWithReferenceCharacter(prompt, language, hasReferences, enabled) {
  if (typeof prompt !== 'string' || !hasReferences || !enabled) return prompt;
  if (referenceSentences.some(sentence => prompt === sentence
    || (prompt.startsWith(sentence) && /[\s\p{White_Space}]/u.test(prompt[sentence.length])))) return prompt;
  const sentence = t(REFERENCE_CHARACTER_SENTENCE, undefined, language);
  return sentence + '\n\n' + prompt;
}
