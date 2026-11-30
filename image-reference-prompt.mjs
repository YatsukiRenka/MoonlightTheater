import {t} from './i18n.mjs';

export const REFERENCE_CHARACTER_SENTENCE = '画参考图中的这位角色，外貌以参考图为准；下文只补充服装、姿势与画风。';

export function imagePromptWithReferenceCharacter(prompt, language, hasReferences, enabled) {
  if (typeof prompt !== 'string' || !hasReferences || !enabled) return prompt;
  const sentence = t(REFERENCE_CHARACTER_SENTENCE, undefined, language);
  if (prompt === sentence || prompt.startsWith(sentence + '\n\n')) return prompt;
  return sentence + '\n\n' + prompt;
}
