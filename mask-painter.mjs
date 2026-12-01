export const MASK_PREVIEW_LIMIT = 2048;
export const MASK_BRUSH_SIZE_STEPS = Object.freeze([0.01, 0.02, 0.04, 0.065, 0.1]);

const HALF_ALPHA = 128;
const ALPHA_CHUNK_ROWS = 64;
const MASK_FILE_NAME = 'painted-mask.png';

function rectangleLeft(rectangle) {
  return rectangle.left ?? rectangle.x ?? 0;
}

function rectangleTop(rectangle) {
  return rectangle.top ?? rectangle.y ?? 0;
}

export function fittedImageRect(rectangle, naturalWidth, naturalHeight, maxUpscale = 2) {
  if (!rectangle || !(rectangle.width > 0) || !(rectangle.height > 0)
    || !(naturalWidth > 0) || !(naturalHeight > 0)) return null;

  const scale = Math.min(rectangle.width / naturalWidth, rectangle.height / naturalHeight, maxUpscale);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return {
    left: rectangleLeft(rectangle) + (rectangle.width - width) / 2,
    top: rectangleTop(rectangle) + (rectangle.height - height) / 2,
    right: rectangleLeft(rectangle) + (rectangle.width + width) / 2,
    bottom: rectangleTop(rectangle) + (rectangle.height + height) / 2,
    width,
    height,
  };
}

export function mapPointerToNatural(clientX, clientY, rectangle, naturalWidth, naturalHeight) {
  const fitted = fittedImageRect(rectangle, naturalWidth, naturalHeight);
  if (!fitted || clientX < fitted.left || clientX > fitted.right
    || clientY < fitted.top || clientY > fitted.bottom) return null;

  return {
    x: (clientX - fitted.left) * naturalWidth / fitted.width,
    y: (clientY - fitted.top) * naturalHeight / fitted.height,
  };
}

export function brushRadiusForSize(step, naturalWidth, naturalHeight) {
  if (!(naturalWidth > 0) || !(naturalHeight > 0)) return 0;
  const index = Math.max(0, Math.min(MASK_BRUSH_SIZE_STEPS.length - 1, Math.round(Number(step) || 1) - 1));
  return Math.max(1, Math.min(naturalWidth, naturalHeight) * MASK_BRUSH_SIZE_STEPS[index]);
}

export function interpolateStrokePoints(points, maxSpacing) {
  const valid = Array.isArray(points)
    ? points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))
    : [];
  if (valid.length < 2) return valid.map(point => ({x: point.x, y: point.y}));

  const spacing = Number.isFinite(maxSpacing) && maxSpacing > 0 ? maxSpacing : 1;
  const result = [{x: valid[0].x, y: valid[0].y}];
  for (let index = 1; index < valid.length; index++) {
    const start = valid[index - 1];
    const end = valid[index];
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const segments = Math.ceil(distance / spacing);
    for (let segment = 1; segment <= segments; segment++) {
      const progress = segment / segments;
      result.push({
        x: start.x + (end.x - start.x) * progress,
        y: start.y + (end.y - start.y) * progress,
      });
    }
  }
  return result;
}

export function undoLastStroke(strokes) {
  return Array.isArray(strokes) ? strokes.slice(0, -1) : [];
}

function normalizedStrokes(strokes, width, height) {
  if (!Array.isArray(strokes)) return [];
  return strokes.flatMap(stroke => {
    if (!stroke || !['paint', 'erase'].includes(stroke.tool)
      || !Number.isFinite(stroke.radius) || stroke.radius <= 0 || !Array.isArray(stroke.points)) return [];
    const points = stroke.points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y)
      && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height)
      .map(point => ({x: point.x, y: point.y}));
    return points.length ? [{tool: stroke.tool, radius: stroke.radius, points}] : [];
  });
}

function drawStroke(context, stroke, mode, accent) {
  const points = interpolateStrokePoints(stroke.points, Math.max(1, stroke.radius / 2));
  if (!points.length) return;

  const clears = mode === 'preview' ? stroke.tool === 'erase' : stroke.tool === 'paint';
  context.globalCompositeOperation = clears ? 'destination-out' : 'source-over';
  context.globalAlpha = 1;
  context.strokeStyle = mode === 'preview' ? accent : '#fff';
  context.fillStyle = mode === 'preview' ? accent : '#fff';
  context.lineWidth = stroke.radius * 2;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  if (points.length === 1) {
    context.arc(points[0].x, points[0].y, stroke.radius, 0, Math.PI * 2);
    context.fill();
    return;
  }
  context.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) context.lineTo(points[index].x, points[index].y);
  context.stroke();
}

export function replayMaskStrokes(context, strokes, {width, height, mode = 'mask', accent = '#c7b5ff'} = {}) {
  for (const stroke of normalizedStrokes(strokes, width, height)) drawStroke(context, stroke, mode, accent);
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
}

function hardenAlpha(context, width, height) {
  let hasTransparentPixel = false;
  const rowsPerChunk = Math.max(1, Math.min(ALPHA_CHUNK_ROWS, Math.floor(1_000_000 / width)));
  for (let top = 0; top < height; top += rowsPerChunk) {
    const rows = Math.min(rowsPerChunk, height - top);
    const imageData = context.getImageData(0, top, width, rows);
    for (let index = 3; index < imageData.data.length; index += 4) {
      imageData.data[index] = imageData.data[index] < HALF_ALPHA ? 0 : 255;
      if (imageData.data[index] === 0) hasTransparentPixel = true;
    }
    context.putImageData(imageData, 0, top);
  }
  return hasTransparentPixel;
}

function canvasBlob(canvas, mimeType) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas PNG encoding failed')), mimeType);
    } catch (error) {
      reject(error);
    }
  });
}

export async function createPaintedMaskFile(strokes, width, height, {
  documentObject = globalThis.document,
  FileType = globalThis.File,
} = {}) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Invalid natural image dimensions');
  }
  const canvas = documentObject.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context unavailable');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    replayMaskStrokes(context, strokes, {width, height, mode: 'mask'});
    if (!hardenAlpha(context, width, height)) return null;
    const blob = await canvasBlob(canvas, 'image/png');
    const Constructor = FileType ?? documentObject.defaultView?.File;
    if (!Constructor || blob.type !== 'image/png' || !blob.size) throw new Error('Canvas PNG encoding failed');
    return new Constructor([blob], MASK_FILE_NAME, {type: 'image/png'});
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function closestBrushSize(radius, width, height) {
  const shorterSide = Math.min(width, height);
  const ratio = radius / shorterSide;
  return MASK_BRUSH_SIZE_STEPS.reduce((closest, step, index) =>
    Math.abs(step - ratio) < Math.abs(MASK_BRUSH_SIZE_STEPS[closest] - ratio) ? index : closest, 0) + 1;
}

function setButtonPressed(buttons, selected) {
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.maskTool === selected));
}

function setCanvasPreviewSize(canvas, width, height) {
  const scale = Math.min(1, MASK_PREVIEW_LIMIT / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
}

export function openMaskPainter({dialog, file, strokes = [], t = value => value, canComplete, onComplete, onClose} = {}) {
  if (!dialog || !file || dialog.open) return () => {};

  const find = selector => dialog.querySelector(selector);
  const surface = find('[data-mask-painter]');
  const image = find('[data-mask-image]');
  const canvas = find('[data-mask-overlay]');
  const toolButtons = [...dialog.querySelectorAll('[data-mask-tool]')];
  const sizeInput = find('[data-mask-size]');
  const sizePreview = find('[data-mask-size-preview]');
  const undoButton = find('[data-mask-undo]');
  const clearButton = find('[data-mask-clear]');
  const doneButton = find('[data-mask-done]');
  const cancelButton = find('[data-mask-cancel]');
  const status = find('[data-mask-status]');
  const documentObject = dialog.ownerDocument;
  const windowObject = documentObject.defaultView ?? globalThis;
  const URLType = windowObject.URL ?? globalThis.URL;

  if (!surface || !image || !canvas || !toolButtons.length || !sizeInput || !sizePreview
    || !undoButton || !clearButton || !doneButton || !cancelButton) {
    throw new Error('Mask painter dialog markup is incomplete');
  }

  let objectUrl;
  let naturalWidth = 0;
  let naturalHeight = 0;
  let context;
  let activePointerId;
  let activeStroke;
  let selectedTool = 'paint';
  let currentSize = Number(sizeInput.value) || 3;
  let closed = false;
  let exporting = false;
  let resizeObserver;
  let previewBounds;
  let previewAccent = '#c7b5ff';
  const controller = new AbortController();
  const sessionStrokes = normalizedStrokes(strokes, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);

  sizeInput.min = '1';
  sizeInput.max = String(MASK_BRUSH_SIZE_STEPS.length);
  sizeInput.step = '1';
  sizeInput.value = String(currentSize);
  doneButton.disabled = true;
  for (const button of toolButtons) button.disabled = true;
  sizeInput.disabled = true;
  undoButton.disabled = sessionStrokes.length === 0;
  clearButton.disabled = sessionStrokes.length === 0;
  setButtonPressed(toolButtons, selectedTool);
  sizePreview.dataset.size = String(currentSize);

  function setStatus(message) {
    if (!status) return;
    status.textContent = message;
    status.hidden = !message;
  }

  function fail(messageKey) {
    setStatus(t(messageKey));
  }

  function paintPreview() {
    if (closed || !context || !naturalWidth || !naturalHeight) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    const bounds = surface.getBoundingClientRect();
    const fitted = fittedImageRect(bounds, naturalWidth, naturalHeight);
    if (!fitted || !bounds.width || !bounds.height) {
      previewBounds = undefined;
      return;
    }
    image.style.setProperty('inline-size', `${fitted.width}px`);
    image.style.setProperty('block-size', `${fitted.height}px`);
    canvas.style.setProperty('inline-size', `${fitted.width}px`);
    canvas.style.setProperty('block-size', `${fitted.height}px`);
    context.setTransform(canvas.width / naturalWidth, 0, 0, canvas.height / naturalHeight, 0, 0);
    previewBounds = {left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height};
    previewAccent = windowObject.getComputedStyle(dialog).getPropertyValue('--accent').trim() || '#c7b5ff';
    replayMaskStrokes(context, sessionStrokes, {
      width: naturalWidth,
      height: naturalHeight,
      mode: 'preview',
      accent: previewAccent,
    });
  }

  function ensurePreviewCurrent() {
    const bounds = surface.getBoundingClientRect();
    if (!previewBounds || bounds.left !== previewBounds.left || bounds.top !== previewBounds.top
      || bounds.width !== previewBounds.width || bounds.height !== previewBounds.height) paintPreview();
  }

  function drawPreviewSegment(stroke, start, end) {
    if (!context || !previewBounds) return;
    drawStroke(context, {tool: stroke.tool, radius: stroke.radius, points: start ? [start, end] : [end]},
      'preview', previewAccent);
  }

  function updateTools() {
    undoButton.disabled = sessionStrokes.length === 0 || exporting;
    clearButton.disabled = sessionStrokes.length === 0 || exporting;
    doneButton.disabled = !naturalWidth || exporting;
    sizeInput.disabled = !naturalWidth || exporting;
    for (const button of toolButtons) button.disabled = !naturalWidth || exporting;
    setButtonPressed(toolButtons, selectedTool);
    sizePreview.dataset.size = String(currentSize);
  }

  function releasePointer() {
    if (activePointerId === undefined) return;
    const pointerId = activePointerId;
    activePointerId = undefined;
    activeStroke = undefined;
    try {
      if (canvas.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {}
  }

  function releaseResources() {
    if (closed) return false;
    closed = true;
    controller.abort();
    resizeObserver?.disconnect();
    releasePointer();
    if (canvas.width) canvas.width = 0;
    if (canvas.height) canvas.height = 0;
    context = undefined;
    image.removeAttribute('src');
    if (objectUrl) URLType.revokeObjectURL(objectUrl);
    objectUrl = undefined;
    dialog.removeEventListener('close', handleNativeClose);
    if (dialog.open) dialog.close();
    return true;
  }

  function cancel() {
    if (releaseResources()) onClose?.();
  }

  function handleNativeClose() {
    if (dialog.open) return;
    if (releaseResources()) onClose?.();
  }

  function currentPoint(event) {
    const bounds = surface.getBoundingClientRect();
    const fitted = fittedImageRect(bounds, naturalWidth, naturalHeight);
    if (!fitted) return null;
    const x = Math.max(fitted.left, Math.min(fitted.right, event.clientX));
    const y = Math.max(fitted.top, Math.min(fitted.bottom, event.clientY));
    return mapPointerToNatural(x, y, bounds, naturalWidth, naturalHeight);
  }

  function handlePointerDown(event) {
    if (!naturalWidth || exporting || event.isPrimary === false || activePointerId !== undefined
      || event.button !== undefined && event.button !== 0) return;
    const point = currentPoint(event);
    if (!point) return;
    event.preventDefault();
    ensurePreviewCurrent();
    activePointerId = event.pointerId;
    const radius = brushRadiusForSize(currentSize, naturalWidth, naturalHeight);
    activeStroke = {tool: selectedTool, radius, points: [point]};
    sessionStrokes.push(activeStroke);
    try { canvas.setPointerCapture(event.pointerId); } catch {}
    updateTools();
    drawPreviewSegment(activeStroke, undefined, point);
  }

  function handlePointerMove(event) {
    if (event.pointerId !== activePointerId || !activeStroke) return;
    const point = currentPoint(event);
    if (!point) return;
    event.preventDefault();
    const previous = activeStroke.points.at(-1);
    if (Math.hypot(point.x - previous.x, point.y - previous.y) < 0.25) return;
    ensurePreviewCurrent();
    activeStroke.points.push(point);
    drawPreviewSegment(activeStroke, previous, point);
  }

  function finishPointer(event) {
    if (event.pointerId !== activePointerId) return;
    event.preventDefault?.();
    if (event.type === 'pointerup' && activeStroke) {
      const point = currentPoint(event);
      const previous = activeStroke.points.at(-1);
      if (point && Math.hypot(point.x - previous.x, point.y - previous.y) >= 0.25) {
        ensurePreviewCurrent();
        activeStroke.points.push(point);
        drawPreviewSegment(activeStroke, previous, point);
      }
    }
    releasePointer();
    updateTools();
  }

  function undo() {
    if (exporting) return;
    releasePointer();
    sessionStrokes.splice(0, sessionStrokes.length, ...undoLastStroke(sessionStrokes));
    updateTools();
    paintPreview();
  }

  function clear() {
    if (exporting) return;
    releasePointer();
    sessionStrokes.length = 0;
    updateTools();
    paintPreview();
  }

  async function complete() {
    if (!naturalWidth || exporting || closed) return;
    releasePointer();
    const resultStrokes = sessionStrokes.map(stroke => ({
      tool: stroke.tool,
      radius: stroke.radius,
      points: stroke.points.map(point => ({x: point.x, y: point.y})),
    }));
    if (!resultStrokes.length) {
      releaseResources();
      onComplete?.(null);
      return;
    }

    exporting = true;
    updateTools();
    try {
      const maskFile = await createPaintedMaskFile(resultStrokes, naturalWidth, naturalHeight, {
        documentObject,
        FileType: windowObject.File,
      });
      if (closed) return;
      if (maskFile && canComplete?.() === false) {
        exporting = false;
        updateTools();
        return;
      }
      releaseResources();
      onComplete?.(maskFile ? {file: maskFile, strokes: resultStrokes} : null);
    } catch {
      if (closed) return;
      exporting = false;
      updateTools();
      fail('浏览器无法生成 PNG 遮罩。');
    }
  }

  function handleCancel(event) {
    event.preventDefault();
    cancel();
  }

  function handleImageLoad() {
    if (closed || naturalWidth && naturalHeight) return;
    naturalWidth = image.naturalWidth;
    naturalHeight = image.naturalHeight;
    if (!naturalWidth || !naturalHeight) {
      fail('无法读取参考图片尺寸。');
      return;
    }
    if (sessionStrokes.length) currentSize = closestBrushSize(sessionStrokes.at(-1).radius, naturalWidth, naturalHeight);
    sizeInput.value = String(currentSize);
    sizePreview.dataset.size = String(currentSize);
    setCanvasPreviewSize(canvas, naturalWidth, naturalHeight);
    context = canvas.getContext('2d');
    if (!context) {
      fail('浏览器无法生成 PNG 遮罩。');
      naturalWidth = 0;
      naturalHeight = 0;
      return;
    }
    for (const button of toolButtons) button.disabled = false;
    sizeInput.disabled = false;
    doneButton.disabled = false;
    setStatus('');
    paintPreview();
    if (documentObject.activeElement === cancelButton) {
      (toolButtons.find(button => button.dataset.maskTool === 'paint') ?? cancelButton).focus({preventScroll: true});
    }
    resizeObserver = typeof windowObject.ResizeObserver === 'function'
      ? new windowObject.ResizeObserver(paintPreview) : undefined;
    resizeObserver?.observe(surface);
  }

  function handleToolClick(event) {
    const tool = event.currentTarget.dataset.maskTool;
    if (!['paint', 'erase'].includes(tool) || exporting) return;
    selectedTool = tool;
    setButtonPressed(toolButtons, selectedTool);
  }

  function handleSizeChange() {
    currentSize = Math.max(1, Math.min(MASK_BRUSH_SIZE_STEPS.length, Math.round(Number(sizeInput.value) || 1)));
    sizePreview.dataset.size = String(currentSize);
  }

  for (const button of toolButtons) button.addEventListener('click', handleToolClick, {signal: controller.signal});
  sizeInput.addEventListener('input', handleSizeChange, {signal: controller.signal});
  sizeInput.addEventListener('change', handleSizeChange, {signal: controller.signal});
  undoButton.addEventListener('click', undo, {signal: controller.signal});
  clearButton.addEventListener('click', clear, {signal: controller.signal});
  doneButton.addEventListener('click', () => { void complete(); }, {signal: controller.signal});
  cancelButton.addEventListener('click', cancel, {signal: controller.signal});
  canvas.addEventListener('pointerdown', handlePointerDown, {signal: controller.signal});
  canvas.addEventListener('pointermove', handlePointerMove, {signal: controller.signal});
  canvas.addEventListener('pointerup', finishPointer, {signal: controller.signal});
  canvas.addEventListener('pointercancel', finishPointer, {signal: controller.signal});
  canvas.addEventListener('lostpointercapture', finishPointer, {signal: controller.signal});
  dialog.addEventListener('cancel', handleCancel, {signal: controller.signal});
  dialog.addEventListener('close', handleNativeClose);
  windowObject.addEventListener?.('resize', paintPreview, {signal: controller.signal});
  windowObject.addEventListener?.('pagehide', cancel, {signal: controller.signal});

  try {
    objectUrl = URLType.createObjectURL(file);
    image.decoding = 'async';
    if (!dialog.open) dialog.showModal();
    cancelButton.focus({preventScroll: true});
    const canDecode = typeof image.decode === 'function';
    if (!canDecode) {
      image.addEventListener('load', handleImageLoad, {once: true, signal: controller.signal});
      image.addEventListener('error', () => fail('无法读取参考图片尺寸。'), {once: true, signal: controller.signal});
    }
    image.src = objectUrl;
    if (canDecode) {
      void image.decode().then(handleImageLoad, () => {
        if (!closed) fail('无法读取参考图片尺寸。');
      });
    }
  } catch {
    if (!dialog.open) {
      releaseResources();
      onClose?.();
      return cancel;
    }
    fail('无法读取参考图片尺寸。');
  }

  return cancel;
}
