import {dashscopeImageProvider} from './providers/dashscope.mjs';
import {minimaxImageProvider} from './providers/minimax.mjs';
import {novelaiImageProvider} from './providers/novelai.mjs';
import {seedreamImageProvider} from './providers/seedream.mjs';
import {xaiImageProvider} from './providers/xai.mjs';

export const seedreamModels = Object.freeze([
  'doubao-seedream-5-5-261028',
  'doubao-seedream-5-0-pro-260628',
  'doubao-seedream-5-0-flash-260915',
  'doubao-seedream-4-0-20260415',
]);

export const imageProviderAdapters = Object.freeze({
  xai: xaiImageProvider,
  minimax: minimaxImageProvider,
  seedream: seedreamImageProvider,
  dashscope: dashscopeImageProvider,
  novelai: novelaiImageProvider,
});
