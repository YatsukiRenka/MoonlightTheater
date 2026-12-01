export function createLibraryUpdateActions(document, translate) {
  const actions = document.createElement('div');
  actions.className = 'page-actions';

  const decline = document.createElement('button');
  decline.type = 'button';
  decline.className = 'secondary';
  decline.dataset.mode = 'decline';
  decline.textContent = translate('暂不更新');

  const accept = document.createElement('button');
  accept.type = 'button';
  accept.className = 'copy';
  accept.dataset.mode = 'accept';
  accept.textContent = translate('更新设计库');

  actions.append(decline, accept);
  return actions;
}
