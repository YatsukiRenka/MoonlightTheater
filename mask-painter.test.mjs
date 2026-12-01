import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brushRadiusForSize,
  createPaintedMaskFile,
  fittedImageRect,
  interpolateStrokePoints,
  mapPointerToNatural,
  replayMaskStrokes,
  undoLastStroke,
} from './mask-painter.mjs';

function createRasterCanvas() {
  let bitmapWidth = 0;
  let bitmapHeight = 0;
  let alpha = new Uint8ClampedArray();
  const context = {
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    currentCircle: undefined,
    inputAlpha: [],
    outputAlpha: [],
    fillRect(left, top, width, height) {
      for (let y = 0; y < bitmapHeight; y++) {
        for (let x = 0; x < bitmapWidth; x++) {
          if (x + 0.5 >= left && x + 0.5 < left + width && y + 0.5 >= top && y + 0.5 < top + height) {
            alpha[y * bitmapWidth + x] = 255;
          }
        }
      }
    },
    beginPath() { this.currentCircle = undefined; },
    arc(x, y, radius) { this.currentCircle = {x, y, radius}; },
    fill() {
      if (!this.currentCircle) return;
      const {x: centerX, y: centerY, radius} = this.currentCircle;
      for (let y = 0; y < bitmapHeight; y++) {
        for (let x = 0; x < bitmapWidth; x++) {
          const distance = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY);
          const coverage = Math.max(0, Math.min(1, radius + 0.5 - distance));
          if (!coverage) continue;
          const index = y * bitmapWidth + x;
          alpha[index] = this.globalCompositeOperation === 'destination-out'
            ? Math.round(alpha[index] * (1 - coverage))
            : Math.round(255 * coverage + alpha[index] * (1 - coverage));
        }
      }
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    getImageData(left, top, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) data[(y * width + x) * 4 + 3] = alpha[(top + y) * bitmapWidth + left + x];
      }
      this.inputAlpha = Array.from({length: width * height}, (_, pixel) => data[pixel * 4 + 3]);
      return {data};
    },
    putImageData(imageData, left, top) {
      const {data} = imageData;
      const rows = data.length / 4 / bitmapWidth;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < bitmapWidth; x++) {
          const value = data[(y * bitmapWidth + x) * 4 + 3];
          alpha[(top + y) * bitmapWidth + left + x] = value;
        }
      }
      this.outputAlpha = Array.from(alpha);
    },
  };
  const canvas = {
    allocatedWidth: 0,
    allocatedHeight: 0,
    currentWidth: 0,
    currentHeight: 0,
    blobCalls: 0,
    set width(value) {
      this.currentWidth = value;
      if (value) this.allocatedWidth = value;
      bitmapWidth = value;
      if (bitmapWidth > 0 && bitmapHeight > 0) alpha = new Uint8ClampedArray(bitmapWidth * bitmapHeight);
    },
    get width() { return this.currentWidth; },
    set height(value) {
      this.currentHeight = value;
      if (value) this.allocatedHeight = value;
      bitmapHeight = value;
      if (bitmapWidth > 0 && bitmapHeight > 0) alpha = new Uint8ClampedArray(bitmapWidth * bitmapHeight);
    },
    get height() { return this.currentHeight; },
    getContext() { return context; },
    toBlob(callback, type) {
      this.blobCalls++;
      callback(new Blob(['mock png'], {type}));
    },
  };
  const documentObject = {createElement: tagName => {
    assert.equal(tagName, 'canvas');
    return canvas;
  }};
  return {canvas, context, documentObject};
}

test('pointer mapping accounts for letterboxing and caps image enlargement at two times', () => {
  const fitted = fittedImageRect({left: 10, top: 20, width: 300, height: 300}, 400, 200);

  assert.deepEqual(fitted, {left: 10, top: 95, right: 310, bottom: 245, width: 300, height: 150});
  assert.deepEqual(mapPointerToNatural(160, 170, {left: 10, top: 20, width: 300, height: 300}, 400, 200), {
    x: 200,
    y: 100,
  });
  assert.equal(mapPointerToNatural(160, 90, {left: 10, top: 20, width: 300, height: 300}, 400, 200), null);
  assert.deepEqual(fittedImageRect({left: 0, top: 0, width: 100, height: 100}, 20, 10), {
    left: 30,
    top: 40,
    right: 70,
    bottom: 60,
    width: 40,
    height: 20,
  });
});

test('brush radius scales with the shorter natural image side', () => {
  assert.equal(brushRadiusForSize(1, 1000, 600), 6);
  assert.equal(brushRadiusForSize(3, 1000, 600), 24);
  assert.equal(brushRadiusForSize(5, 1000, 600), 60);
  assert.equal(brushRadiusForSize(3, 800, 0), 0);
});

test('stroke interpolation limits gaps and undo removes one final stroke', () => {
  const points = interpolateStrokePoints([{x: 0, y: 0}, {x: 100, y: 0}], 20);
  const distances = points.slice(1).map((point, index) => point.x - points[index].x);

  assert.deepEqual(points, [
    {x: 0, y: 0},
    {x: 20, y: 0},
    {x: 40, y: 0},
    {x: 60, y: 0},
    {x: 80, y: 0},
    {x: 100, y: 0},
  ]);
  assert.ok(distances.every(distance => distance <= 20));
  assert.equal(undoLastStroke([{id: 1}, {id: 2}]).length, 1);
  assert.equal(undoLastStroke([]).length, 0);
});

test('mask replay paints transparency and restores opaque pixels when erasing later', () => {
  const context = {
    globalCompositeOperation: 'source-over',
    operations: [],
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() { this.operations.push(this.globalCompositeOperation); },
    arc() {},
    fill() { this.operations.push(this.globalCompositeOperation); },
  };

  replayMaskStrokes(context, [
    {tool: 'paint', radius: 4, points: [{x: 2, y: 2}, {x: 12, y: 2}]},
    {tool: 'erase', radius: 2, points: [{x: 8, y: 2}, {x: 10, y: 2}]},
  ], {width: 20, height: 10, mode: 'mask'});

  assert.deepEqual(context.operations, ['destination-out', 'source-over']);
  assert.equal(context.globalCompositeOperation, 'source-over');
});

test('mask export uses natural dimensions, PNG File, binary alpha edges, and releases canvas', async () => {
  const {canvas, context, documentObject} = createRasterCanvas();
  class TestFile {
    constructor(parts, name, options) {
      this.name = name;
      this.type = options.type;
      this.size = parts[0].size;
    }
  }
  const file = await createPaintedMaskFile([
    {tool: 'paint', radius: 1.5, points: [{x: 2.5, y: 2.5}]},
  ], 5, 5, {documentObject, FileType: TestFile});

  assert.equal(canvas.allocatedWidth, 5);
  assert.equal(canvas.allocatedHeight, 5);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.equal(file.name, 'painted-mask.png');
  assert.equal(file.type, 'image/png');
  assert.equal(file.size, 8);
  assert.equal(canvas.blobCalls, 1);
  assert.equal(context.outputAlpha[12], 0);
  assert.equal(context.outputAlpha[0], 255);
  assert.ok(context.inputAlpha.some(alpha => alpha > 0 && alpha < 255));
  assert.ok(context.outputAlpha.every(alpha => alpha === 0 || alpha === 255));
});

test('mask export removes an area repainted by the eraser and returns no layer', async () => {
  const {canvas, documentObject} = createRasterCanvas();

  const file = await createPaintedMaskFile([
    {tool: 'paint', radius: 1.5, points: [{x: 2.5, y: 2.5}]},
    {tool: 'erase', radius: 1.5, points: [{x: 2.5, y: 2.5}]},
  ], 5, 5, {documentObject, FileType: class {}});

  assert.equal(file, null);
  assert.equal(canvas.blobCalls, 0);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});
