import {getPastedImages, isDesktopImagePaste} from '../ui/image-paste.mjs';
import {t} from '../ui/i18n.mjs';
import {createDenoisePanel} from './denoise/panel.mjs';

const tools = [{
  id: 'denoise',
  title: '去噪',
  description: '减少图像噪点，同时保留线条与细节。',
  mount: createDenoisePanel,
}];

export function mountToolListbox(options, onSelect) {
  let selected = -1;

  function select(index, focus = false) {
    if (index !== selected) {
      selected = index;
      for (const [i, option] of options.entries()) {
        option.setAttribute('aria-selected', String(i === selected));
        option.tabIndex = i === selected ? 0 : -1;
      }
      onSelect(index);
    }
    if (focus) options[index].focus();
  }

  for (const [index, option] of options.entries()) {
    option.addEventListener('click', () => select(index, true));
    option.addEventListener('keydown', event => {
      let next;
      switch (event.key) {
        case 'ArrowUp': next = Math.max(index - 1, 0); break;
        case 'ArrowDown': next = Math.min(index + 1, options.length - 1); break;
        case 'Home': next = 0; break;
        case 'End': next = options.length - 1; break;
        case 'Enter':
        case ' ': next = index; break;
        default: return;
      }
      event.preventDefault();
      select(next, true);
    });
  }
  select(0);
}

export function mountToolsPage({root, ...panelOptions}) {
  const doc = root.ownerDocument;
  const list = root.querySelector('.tools-list');
  const host = root.querySelector('.tools-panel');
  const panels = new Map();
  let selected;
  let active = false;

  const labels = tools.map(tool => {
    const option = doc.createElement('div');
    option.className = 'tools-option';
    option.setAttribute('role', 'option');
    const title = doc.createElement('span');
    title.className = 'tools-option-title';
    title.id = `tools-${tool.id}-title`;
    const description = doc.createElement('span');
    description.className = 'tools-option-description';
    description.id = `tools-${tool.id}-description`;
    option.setAttribute('aria-labelledby', title.id);
    option.setAttribute('aria-describedby', description.id);
    option.append(title, description);
    list.append(option);
    return {option, title, description};
  });

  function refreshLanguage() {
    list.setAttribute('aria-label', t('工具列表'));
    labels.forEach(({title, description}, index) => {
      title.textContent = t(tools[index].title);
      description.textContent = t(tools[index].description);
    });
    for (const {controller} of panels.values()) controller.setLanguage();
  }

  function openSelected() {
    if (!panels.has(selected.id)) {
      const panel = doc.createElement('div');
      host.append(panel);
      panels.set(selected.id, {panel, controller: selected.mount({...panelOptions, root: panel})});
    }
    const {panel, controller} = panels.get(selected.id);
    panel.hidden = false;
    controller.open();
  }

  mountToolListbox(labels.map(({option}) => option), index => {
    const previous = panels.get(selected?.id);
    if (previous) {
      previous.controller.close();
      previous.panel.hidden = true;
    }
    selected = tools[index];
    if (active) openSelected();
  });
  refreshLanguage();

  doc.addEventListener('paste', event => {
    if (!active || root.closest('[hidden], [inert]') || event.defaultPrevented
      || doc.querySelector('dialog[open]') || !isDesktopImagePaste(doc.defaultView)) return;
    const [file] = getPastedImages(event);
    if (!file) return;
    event.preventDefault();
    panels.get(selected.id).controller.paste(file);
  }, {capture: true});

  return {
    open() {
      active = true;
      openSelected();
    },
    close() {
      active = false;
      panels.get(selected.id)?.controller.close();
    },
    refreshLanguage,
    updateReferenceAvailability() {
      if (active) panels.get(selected.id).controller.updateReferenceAvailability();
    },
  };
}
