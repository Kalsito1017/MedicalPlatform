import { installDom, fixture, textOf, settle, dispatchWindowEvent, scrollIntoViewCalls } from '../../domshim.mjs';

export { installDom, fixture, textOf, settle, dispatchWindowEvent, scrollIntoViewCalls };

export const JS = new URL('../../../assets/js/', import.meta.url).href;
const cache = await import(JS + 'cache.js');
export let scenarioId = 0;

export function buttonByText(root, text) {
  return root.querySelectorAll('button').find((button) => button.textContent.trim() === text) || null;
}

export async function clickButton(root, text) {
  const button = buttonByText(root, text);
  if (!button) throw new Error(`button not found: ${text}`);
  await button.dispatch('click');
}

export function firstRow(root) {
  const body = root.querySelector('tbody');
  return body ? body.querySelector('tr') : null;
}

export function badgeTexts(root) {
  return root.querySelectorAll('.badge').map((badge) => badge.textContent);
}

export async function freshPage(moduleName) {
  scenarioId += 1;
  return import(`${JS}${moduleName}?scenario=${scenarioId}`);
}

export function bootDom(ids) {
  cache.clearCache();
  const document = installDom();
  fixture(document, ids);
  globalThis.location.pathname = '/page.html';
  globalThis.location.redirectedTo = null;
  globalThis.location.replacedTo = null;
  globalThis.location.assignedTo = null;
  globalThis.location.replace = (url) => {
    globalThis.location.replacedTo = url;
    globalThis.location.redirectedTo = url;
  };
  globalThis.location.assign = (url) => {
    globalThis.location.assignedTo = url;
    globalThis.location.redirectedTo = url;
  };
  return document;
}
