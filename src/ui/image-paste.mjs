import {COMPACT_QUERY} from '../studio/studio-layout.mjs';

export function isDesktopImagePaste(view) {
  return Boolean(view?.matchMedia?.('(pointer: fine)').matches && !view.matchMedia(COMPACT_QUERY).matches);
}

function withImageName(file) {
  const name = file.name.trim();
  if (name && name.toLowerCase() !== 'blob') return file;
  const subtype = file.type.slice('image/'.length).split('+')[0];
  const extension = subtype === 'jpeg' ? 'jpg' : subtype;
  return new File([file], `pasted-image.${extension}`, {type: file.type, lastModified: file.lastModified});
}

export function getPastedImages(event) {
  const clipboard = event.clipboardData;
  const files = Array.from(clipboard?.files ?? []).filter(file => file.type.startsWith('image/'));
  // Both accessors expose the same file entries. Use items when the file list is unavailable.
  if (!files.length) {
    for (const item of Array.from(clipboard?.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files.map(withImageName);
}
