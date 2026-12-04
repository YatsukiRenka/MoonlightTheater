import assert from 'node:assert/strict';
import {test} from 'node:test';
import {combineImageUsage, summarizeImageUsage} from './image-usage.mjs';

test('Seedream output and total token usage reaches viewer metrics', () => {
  const metrics = summarizeImageUsage({
    usage: {output_tokens: 192, total_tokens: 208},
  }, 'seedream', null, 1);

  assert.equal(metrics.tokens.output, 192);
  assert.equal(metrics.tokens.total, 208);
});

test('DashScope token usage is retained while image counts and dimensions stay non-token fields', () => {
  const zImage = summarizeImageUsage({
    usage: {
      input_tokens: 36,
      output_tokens: 0,
      total_tokens: 36,
      image_count: 1,
      width: 1024,
      height: 1024,
    },
  }, 'dashscope', null, 1);
  const imageOnly = summarizeImageUsage({
    usage: {image_count: 1, width: 1024, height: 1024},
  }, 'dashscope', null, 1);
  const placeholderTokens = summarizeImageUsage({
    usage: {input_tokens: 0, output_tokens: 0, characters: 0},
  }, 'dashscope', null, 1);
  const explicitZeroTotal = summarizeImageUsage({
    usage: {input_tokens: 0, output_tokens: 0, total_tokens: 0},
  }, 'dashscope', null, 1);

  assert.equal(zImage.tokens.input, 36);
  assert.equal(zImage.tokens.output, 0);
  assert.equal(zImage.tokens.total, 36);
  assert.equal(imageOnly.tokens.total, null);
  assert.equal(placeholderTokens.tokens.total, null);
  assert.equal(explicitZeroTotal.tokens.total, 0);
});

test('provider token usage totals remain available after response aggregation', () => {
  const first = summarizeImageUsage({usage: {output_tokens: 24, total_tokens: 28}}, 'seedream', null, 1);
  const second = summarizeImageUsage({usage: {output_tokens: 18, total_tokens: 20}}, 'seedream', null, 1);
  const combined = combineImageUsage([first, second]);

  assert.equal(combined.tokens.output, 42);
  assert.equal(combined.tokens.total, 48);
});

test('DashScope estimates cost from reported generated images when fewer images download', () => {
  const price = {perImage: 0.035, currency: 'USD', source: 'official'};
  const metrics = summarizeImageUsage({usage: {image_count: 2}}, 'dashscope', price, 1);

  assert.equal(metrics.cost.value, 0.07);
});

test('non-Gemini usage metadata still supplies tokens when usage only reports cost', () => {
  const metrics = summarizeImageUsage({
    usage: {cost_usd: 0.25},
    usageMetadata: {promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20},
  }, 'custom', null, 1);

  assert.equal(metrics.tokens.total, 20);
  assert.equal(metrics.cost.value, 0.25);
});
