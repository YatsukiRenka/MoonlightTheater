import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const stylesDirectory = new URL('../styles/', import.meta.url);
const names = (await readdir(stylesDirectory))
  .filter((name) => name.endsWith('.css') && name !== 'tokens.css')
  .sort();
const styleResults = await Promise.all(names.map(async (name) =>
  inspectStylesheet(`styles/${name}`, await readFile(new URL(name, stylesDirectory), 'utf8'))));

function maskCommentsAndStrings(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (match) => match.replace(/[^\r\n]/g, ' '));
}

function* readDeclarations(css) {
  let start = 0;
  let startLine = 0;
  let line = 1;
  let parentheses = 0;
  let brackets = 0;

  for (let index = 0; index < css.length; index += 1) {
    const character = css[index];
    if (character === '\n') line += 1;
    if (!parentheses && !brackets && '{};'.includes(character)) {
      if (character !== '{' && startLine) {
        const match = css.slice(start, index).trim().match(/^([\w-]+)\s*:\s*([\s\S]*)$/);
        if (match) yield { property: match[1].toLowerCase(), value: match[2], line: startLine };
      }
      start = index + 1;
      startLine = 0;
      continue;
    }
    if (!startLine && /\S/.test(character)) startLine = line;
    if (character === '(') parentheses += 1;
    else if (character === ')') parentheses -= 1;
    else if (character === '[') brackets += 1;
    else if (character === ']') brackets -= 1;
  }
}

function* splitAnimationValues(value) {
  let start = 0;
  let parentheses = 0;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === '(') parentheses += 1;
    else if (character === ')') parentheses -= 1;
    else if (character === ',' && parentheses === 0) {
      yield value.slice(start, index);
      start = index + 1;
    }
  }
  yield value.slice(start);
}

function inspectStylesheet(file, source) {
  const css = maskCommentsAndStrings(source);
  const easing = Array.from(css.matchAll(/(?<![\w-])(?:cubic-bezier|linear)\s*\(/gi), (match) => ({
    file,
    line: css.slice(0, match.index).split('\n').length,
    value: match[0],
  }));
  const literalTimes = [];
  const radii = [];
  const literalTime = /(?<![\w-])([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(ms|s)(?![\w-])/gi;
  const validRadiusPart = /^(?:var\(\s*--r-[\w-]+\s*\)|0|inherit)$/i;

  for (const { property, value, line } of readDeclarations(css)) {
    if (/^(?:transition|animation)(?:-[\w-]+)?$/.test(property)) {
      const values = property === 'animation' ? splitAnimationValues(value) : [value];
      for (const item of values) {
        if (property === 'animation' && /(?:^|\s)infinite(?:\s|$)/i.test(item.replace(/\s*!important\s*$/i, ''))) continue;
        for (const match of item.matchAll(literalTime)) {
          if (Number.parseFloat(match[1]) !== 0) {
            literalTimes.push({ file, line, property, time: match[0] });
          }
        }
      }
    }

    if (property === 'border-radius') {
      const axes = value.replace(/\s*!important\s*$/i, '').split('/');
      const validAxes = axes.length <= 2 && axes.every((axis) => {
        const parts = axis.match(/var\(\s*--r-[\w-]+\s*\)|[^\s]+/gi) ?? [];
        return parts.length > 0 && parts.every((part) => validRadiusPart.test(part));
      });
      if (!validAxes) {
        radii.push({ file, line, value });
      }
    }
  }

  return { easing, literalTimes, radii };
}

function describeOffenders(rule, offenders, format) {
  const details = offenders.map(format);
  return `${rule}\n${details.map((detail) => `  ${detail}`).join('\n')}`;
}

function collect(rule) {
  return styleResults.flatMap((result) => result[rule]);
}

test('stylesheets use motion tokens instead of literal easing functions', () => {
  const offenders = collect('easing');
  assert.deepEqual(offenders, [], describeOffenders(
    'Literal cubic-bezier() and linear() easing functions found',
    offenders,
    ({ file, line, value }) => `${file}:${line} ${value}`,
  ));
});

test('transitions and finite animations use tokenized nonzero times', () => {
  const offenders = collect('literalTimes');
  assert.deepEqual(offenders, [], describeOffenders(
    'Nonzero literal times found in transition or animation declarations',
    offenders,
    ({ file, line, property, time }) => `${file}:${line} ${property} contains ${time}`,
  ));
});

test('border radii use radius tokens or allowed zero and inherit values', () => {
  const offenders = collect('radii');
  assert.deepEqual(offenders, [], describeOffenders(
    'Unsupported border-radius values found',
    offenders,
    ({ file, line, value }) => `${file}:${line} border-radius: ${value}`,
  ));
});

test('checker fixtures cover clean CSS, each violation, comments, and infinite animations', () => {
  const clean = `
    /* transition: opacity 9s cubic-bezier(.2, .7, .1, 1); border-radius: 4px; */
    .field { transition: color var(--t1) ease; border-radius: var( --r-disc ) / 0; }
    .spinner { animation: spin 900ms ease infinite; }
  `;
  assert.deepEqual(inspectStylesheet('fixture.css', clean), {
    easing: [],
    literalTimes: [],
    radii: [],
  });

  const easing = inspectStylesheet('fixture.css', '\n.field { transition-timing-function: cubic-bezier(.2, .7, .1, 1); }');
  assert.deepEqual(easing.easing.map(({ file, line }) => `${file}:${line}`), ['fixture.css:2']);

  const linearEasing = inspectStylesheet('fixture.css', '.field { animation-timing-function: linear(0, 1); }');
  assert.deepEqual(linearEasing.easing.map(({ file, line }) => `${file}:${line}`), ['fixture.css:1']);

  const time = inspectStylesheet('fixture.css', '\n.field { transition: opacity 120ms ease, margin -20ms ease; }');
  assert.deepEqual(time.literalTimes.map(({ file, line, time: value }) => `${file}:${line} ${value}`), ['fixture.css:2 120ms', 'fixture.css:2 -20ms']);

  const customDuration = inspectStylesheet(
    'fixture.css',
    '.field { transition: transform var(--frame-2s) ease; }',
  );
  assert.deepEqual(customDuration.literalTimes, []);

  const radius = inspectStylesheet('fixture.css', '\n.field { border-radius: 3px; }');
  assert.deepEqual(radius.radii.map(({ file, line }) => `${file}:${line}`), ['fixture.css:2']);

  const comments = inspectStylesheet(
    'fixture.css',
    '\n/* .x { transition: opacity 3s cubic-bezier(.1, .2, .3, .4); border-radius: 3px; } */\n.x { color: red; }',
  );
  assert.deepEqual(comments, { easing: [], literalTimes: [], radii: [] });

  const quotedValues = inspectStylesheet(
    'fixture.css',
    '.icon { background-image: url("/* linear(0, 1) calc(2s) */"); }',
  );
  assert.deepEqual(quotedValues.easing, []);

  const infinite = inspectStylesheet('fixture.css', '.spinner { animation: spin 3s linear infinite; }');
  assert.deepEqual(infinite.literalTimes, []);

  const mixedAnimations = inspectStylesheet(
    'fixture.css',
    '.spinner { animation: spin 3s linear infinite, fade 2s ease both; }',
  );
  assert.deepEqual(mixedAnimations.literalTimes.map(({ time: value }) => value), ['2s']);
});
