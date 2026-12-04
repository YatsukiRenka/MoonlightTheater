import {renderPrompt, renderPromptRow, rowsFor} from '../engine/engine.mjs';

function occurrences(text, search) {
  const indexes = [];
  let from = 0;
  while (true) {
    const index = text.indexOf(search, from);
    if (index === -1) return indexes;
    indexes.push(index);
    from = index + 1;
  }
}

function omissionPiece(profile, selection, manual, language, rowText) {
  const rendered = renderPrompt(profile, selection, language, manual);
  const unspecifiedSelection = {...selection, background: 'unspecified'};
  const withoutBackground = renderPrompt(profile, unspecifiedSelection, language, manual);
  if (rendered === withoutBackground) return undefined;

  let sharedPrefixLength = 0;
  const shortestLength = Math.min(rendered.length, withoutBackground.length);
  while (sharedPrefixLength < shortestLength
    && rendered[sharedPrefixLength] === withoutBackground[sharedPrefixLength]) {
    sharedPrefixLength += 1;
  }

  let sharedSuffixLength = 0;
  while (sharedSuffixLength < shortestLength
    && rendered[rendered.length - sharedSuffixLength - 1]
      === withoutBackground[withoutBackground.length - sharedSuffixLength - 1]) {
    sharedSuffixLength += 1;
  }

  const removedLength = rendered.length - withoutBackground.length;
  // A valid deletion retains a prefix before its start and a suffix after its end.
  const earliestStart = withoutBackground.length - sharedSuffixLength;
  const latestStart = sharedPrefixLength;
  if (removedLength <= 0 || earliestStart > latestStart) return undefined;

  const trailingPunctuation = language === 'ja' ? /[。.!！？?]+$/u : /[。.!]+$/u;
  const anchor = rowText.replace(trailingPunctuation, '');
  if (!anchor) return undefined;

  const matchingWordings = occurrences(rendered, anchor).filter(wordingIndex => {
    const start = Math.min(latestStart, wordingIndex);
    return start >= earliestStart && wordingIndex + anchor.length <= start + removedLength;
  });
  if (matchingWordings.length !== 1) return undefined;

  const wordingIndex = matchingWordings[0];
  const start = Math.min(latestStart, wordingIndex);
  const end = start + removedLength;
  return {piece: rendered.slice(start, end), anchor, wordingOffset: wordingIndex - start};
}

function standaloneWordingOccurrences(prompt, anchor, language) {
  const usesCjkPunctuation = language === 'zh' || language === 'ja';
  const precedingBoundary = usesCjkPunctuation ? /[。！？]\s*$/u : /[.?!]\s+$/u;
  const followingBoundary = usesCjkPunctuation ? /^[。！？]/u : /^[.?!](?:\s|$)/u;
  return occurrences(prompt, anchor).filter(index => {
    const before = prompt.slice(0, index);
    const after = prompt.slice(index + anchor.length);
    const textBefore = before.trimEnd();
    const startsSentence = !textBefore || /[\r\n]/u.test(before.slice(textBefore.length))
      || precedingBoundary.test(before);
    const endsSentence = !after.trim() || after.startsWith('\n\n') || followingBoundary.test(after);
    return startsSentence && endsSentence;
  });
}

export function omitPromptBackground({profile, selection, manual, language, prompt}) {
  const unchanged = {prompt, backgroundText: ''};
  if (typeof prompt !== 'string' || !selection || selection.background == null
    || selection.background === 'unspecified') return unchanged;

  const row = rowsFor(profile).find(candidate => candidate.id === 'background');
  if (!row?.omittedIds?.includes('unspecified')) return unchanged;

  const backgroundText = renderPromptRow(profile, selection, row.id, language, manual);
  if (!backgroundText) return unchanged;

  const omission = omissionPiece(profile, selection, manual, language, backgroundText);
  if (!omission) return unchanged;
  const wordingMatches = standaloneWordingOccurrences(prompt, omission.anchor, language);
  if (wordingMatches.length !== 1) return unchanged;

  let index = wordingMatches[0] - omission.wordingOffset;
  let piece = omission.piece;
  if (index < 0 || !prompt.startsWith(piece, index)) {
    // An edited separator can leave the sentence intact without its generated surrounding whitespace.
    const sentence = piece.trim();
    index += piece.indexOf(sentence);
    piece = sentence;
  }
  if (index < 0 || !prompt.startsWith(piece, index) || occurrences(prompt, piece).length !== 1) return unchanged;
  return {
    prompt: prompt.slice(0, index) + prompt.slice(index + piece.length),
    backgroundText,
  };
}
