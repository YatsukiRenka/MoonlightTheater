import {createHash} from 'node:crypto';

const regexPrefixKeywords = new Set([
  'await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield',
]);
const regexPrefixPunctuation = new Set([
  '!', '!=', '!==', '%', '&', '&&', '*', '**', '+', ',', '-', '/', ':', ';', '<', '<<', '<=', '=', '==', '===', '>', '>=',
  '>>', '>>>', '?', '??', '[', '||', '^', '{', '|', '~', '=>', '(',
]);
const multiCharacterTokens = [
  '>>>=', '===', '!==', '**=', '>>>', '...', '=>', '?.', '&&=', '||=', '??=', '==', '!=', '<=', '>=', '++', '--', '**',
  '<<', '>>', '&&', '||', '??', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '?.',
];
const controlKeywords = new Set(['catch', 'for', 'if', 'switch', 'while', 'with']);

function isIdentifierStart(character) {
  return /[A-Za-z_$\u0080-\uFFFF]/.test(character);
}

function isIdentifierPart(character) {
  return /[A-Za-z0-9_$\u0080-\uFFFF]/.test(character);
}

function skipQuoted(source, index, quote) {
  index++;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
    } else if (source[index++] === quote) {
      break;
    }
  }
  return index;
}

function skipRegularExpression(source, index) {
  index++;
  let inCharacterClass = false;
  while (index < source.length) {
    const character = source[index++];
    if (character === '\\') {
      index++;
    } else if (character === '[') {
      inCharacterClass = true;
    } else if (character === ']') {
      inCharacterClass = false;
    } else if (character === '/' && !inCharacterClass) {
      while (/[A-Za-z]/.test(source[index] ?? '')) index++;
      break;
    } else if (character === '\n') {
      break;
    }
  }
  return index;
}

function skipTemplateExpression(source, index) {
  let depth = 1;
  let previous = null;
  while (index < source.length && depth) {
    const character = source[index];
    if (/\s/.test(character)) {
      index++;
      continue;
    }
    if (character === "'" || character === '"') {
      index = skipQuoted(source, index, character);
      previous = 'value';
      continue;
    }
    if (character === '`') {
      index = skipTemplate(source, index);
      previous = 'value';
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = source.indexOf('\n', index + 2);
      if (index < 0) return source.length;
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      index = close < 0 ? source.length : close + 2;
      continue;
    }
    if (character === '/' && (regexPrefixKeywords.has(previous) || regexPrefixPunctuation.has(previous) || previous === null)) {
      index = skipRegularExpression(source, index);
      previous = 'value';
      continue;
    }
    if (character === '{') depth++;
    if (character === '}' && --depth === 0) return index + 1;
    if (character === '}' && depth < 0) return index + 1;
    previous = character;
    index++;
  }
  return index;
}

function skipTemplate(source, index) {
  index++;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
    } else if (source[index] === '`') {
      return index + 1;
    } else if (source[index] === '$' && source[index + 1] === '{') {
      index = skipTemplateExpression(source, index + 2);
    } else {
      index++;
    }
  }
  return index;
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let previous = null;
  while (index < source.length) {
    const character = source[index];
    if (/\s/.test(character)) {
      index++;
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = source.indexOf('\n', index + 2);
      if (index < 0) break;
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      index = close < 0 ? source.length : close + 2;
      continue;
    }
    if (character === "'" || character === '"') {
      const start = index;
      index = skipQuoted(source, index, character);
      const token = {value: source.slice(start, index), type: 'string', start, end: index};
      tokens.push(token);
      previous = token.value;
      continue;
    }
    if (character === '`') {
      const start = index;
      index = skipTemplate(source, index);
      const token = {value: '`template`', type: 'template', start, end: index};
      tokens.push(token);
      previous = token.value;
      continue;
    }
    if (character === '/' && (regexPrefixKeywords.has(previous) || regexPrefixPunctuation.has(previous) || previous === null)) {
      const start = index;
      index = skipRegularExpression(source, index);
      const token = {value: '/regex/', type: 'regex', start, end: index};
      tokens.push(token);
      previous = token.value;
      continue;
    }
    if (isIdentifierStart(character)) {
      const start = index++;
      while (index < source.length && isIdentifierPart(source[index])) index++;
      const token = {value: source.slice(start, index), type: 'identifier', start, end: index};
      tokens.push(token);
      previous = token.value;
      continue;
    }
    if (/[0-9]/.test(character)) {
      const start = index++;
      while (index < source.length && /[A-Za-z0-9_.]/.test(source[index])) index++;
      const token = {value: source.slice(start, index), type: 'number', start, end: index};
      tokens.push(token);
      previous = token.value;
      continue;
    }
    const start = index;
    const operator = multiCharacterTokens.find(value => source.startsWith(value, index));
    index += operator?.length ?? 1;
    const token = {value: operator ?? character, type: 'punctuation', start, end: index};
    tokens.push(token);
    previous = token.value;
  }
  return tokens;
}

function pairedDelimiters(tokens) {
  const pairs = new Map();
  const stack = [];
  const closes = new Map([[')', '('], [']', '['], ['}', '{']]);
  for (let index = 0; index < tokens.length; index++) {
    const value = tokens[index].value;
    if (value === '(' || value === '[' || value === '{') stack.push(index);
    else if (closes.has(value)) {
      const open = stack.pop();
      if (open !== undefined && tokens[open].value === closes.get(value)) {
        pairs.set(open, index);
        pairs.set(index, open);
      }
    }
  }
  return pairs;
}

function expressionEnd(tokens, pairs, start) {
  let index = start;
  while (index < tokens.length) {
    const value = tokens[index].value;
    if (value === ',' || value === ';' || value === ')' || value === ']' || value === '}') return index - 1;
    if (value === '(' || value === '[' || value === '{') {
      const close = pairs.get(index);
      if (close !== undefined) {
        index = close + 1;
        continue;
      }
    }
    index++;
  }
  return tokens.length - 1;
}

function bindingName(tokens, functionStart) {
  const marker = tokens[functionStart - 1];
  if (marker?.value !== '=' && marker?.value !== ':') return null;
  const name = tokens[functionStart - 2];
  return name?.type === 'identifier' || name?.type === 'string' ? name.value : null;
}

function hash(value) {
  return createHash('sha256').update(value.replace(/\r\n/g, '\n')).digest('hex');
}

/** Returns source hashes for functions and methods, including signatures, with normalized line endings. */
export function frozenFunctionSources(source) {
  const tokens = tokenize(source);
  const pairs = pairedDelimiters(tokens);
  const functions = [];
  const seen = new Set();
  const addSource = (name, start, end) => {
    if (start < 0 || end < start || !tokens[start] || !tokens[end]) return;
    const identity = `${tokens[start].start}:${tokens[end].end}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    functions.push({name, hash: hash(source.slice(tokens[start].start, tokens[end].end))});
  };

  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].value === 'function') {
      let openParen = index + 1;
      if (tokens[openParen]?.value === '*') openParen++;
      let functionName = tokens[openParen]?.value === '(' ? '<anonymous-function>' : tokens[openParen]?.value;
      if (tokens[openParen]?.value !== '(') openParen++;
      const closeParen = pairs.get(openParen);
      const body = closeParen === undefined ? undefined : closeParen + 1;
      const closeBody = body === undefined ? undefined : pairs.get(body);
      let start = index;
      while (['async', 'default', 'export'].includes(tokens[start - 1]?.value)) start--;
      let bindingStart = index;
      if (tokens[bindingStart - 1]?.value === 'async') bindingStart--;
      if (functionName === '<anonymous-function>') functionName = bindingName(tokens, bindingStart) ?? functionName;
      if (tokens[body]?.value === '{' && closeBody !== undefined) addSource(functionName, start, closeBody);
    }

    if (tokens[index].value === '=>') {
      const body = index + 1;
      let start = index - 1;
      if (tokens[start]?.value === ')') start = pairs.get(start) ?? start;
      if (tokens[start - 1]?.value === 'async') start--;
      const functionName = bindingName(tokens, start) ?? '<arrow>';
      if (tokens[body]?.value === '{') {
        const closeBody = pairs.get(body);
        if (closeBody !== undefined) addSource(functionName, start, closeBody);
      } else if (tokens[body]) {
        addSource(functionName, start, expressionEnd(tokens, pairs, body));
      }
    }

    if (tokens[index].value !== '(') continue;
    const closeParen = pairs.get(index);
    if (closeParen === undefined || tokens[closeParen + 1]?.value !== '{') continue;
    const nameToken = tokens[index - 1];
    if (!nameToken || controlKeywords.has(nameToken.value) || nameToken.value === 'function') continue;
    if (tokens[index - 2]?.value === 'function' || (tokens[index - 3]?.value === 'function' && tokens[index - 2]?.value === '*')) continue;
    const closeBody = pairs.get(closeParen + 1);
    let start = index - 1;
    while (['*', 'async', 'get', 'set', 'static'].includes(tokens[start - 1]?.value)) start--;
    if (closeBody !== undefined) addSource(nameToken.value, start, closeBody);
  }

  return functions;
}
