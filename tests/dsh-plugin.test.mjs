import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientCode = readFileSync(path.join(root, 'dsh-termlens', 'client.js'), 'utf8');

function loadDefinition() {
  let definition = null;
  const sandbox = {
    console,
    window: {
      __ModuleLoader__: {
        load(value) { definition = value; }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  new vm.Script(clientCode, { filename: 'dsh-termlens/client.js' }).runInContext(sandbox);
  return definition;
}

function collectElements(node, predicate, out) {
  if (!node || typeof node !== 'object') return;
  if (predicate(node)) out.push(node);
  const children = node.children;
  if (!Array.isArray(children)) return;
  for (const child of children) collectElements(child, predicate, out);
}

test('DSH client bundle registers the expected module-loader definition', () => {
  const definition = loadDefinition();
  assert.ok(definition, 'window.__ModuleLoader__.load must be called');
  assert.equal(definition.id, '@local/dsh-termlens');
  assert.equal(typeof definition.factory, 'function');
});

test('factory returns a Cordis plugin that registers slots, dicts, and two effects', () => {
  const definition = loadDefinition();
  const reactStub = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      return { type, props, children };
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value, () => {}];
    }
  };

  const receivedRequires = [];
  const plugin = definition.factory((name) => {
    receivedRequires.push(name);
    if (name !== 'react') throw new Error(`unexpected require: ${name}`);
    return reactStub;
  });
  assert.deepEqual(receivedRequires, ['react']);
  assert.ok(Array.isArray(plugin.inject));
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);
  assert.equal(typeof plugin.apply, 'function');

  const effects = [];
  const locales = [];
  const registrations = [];
  const injectedOwners = [];
  const ctx = {
    effect(fn, label) {
      const cleanup = fn();
      effects.push({ label, cleanup });
    },
    locale: {
      register(ns, dicts) {
        locales.push({ ns, dicts });
        return () => {};
      }
    },
    slots: {
      inject(owner, fn) {
        injectedOwners.push(owner);
        return fn();
      },
      register(desc, component) {
        registrations.push({ desc, component });
        return () => {};
      }
    }
  };

  plugin.apply(ctx);

  assert.deepEqual(injectedOwners.sort(), ['conversation.input.left', 'shell.overlay']);
  assert.equal(registrations.length, 2);
  assert.equal(locales.length, 1);
  assert.equal(locales[0].ns, 'dsh-termlens');
  assert.ok(locales[0].dicts.zh && locales[0].dicts.en);
  assert.ok(Object.keys(locales[0].dicts.zh).length > 20);
  assert.ok(locales[0].dicts.zh['llm.error.NO_KEY']);
  assert.ok(locales[0].dicts.en['explain.label']);

  const toggle = registrations.find((item) => item.desc.id === 'termlens-toggle');
  const card = registrations.find((item) => item.desc.id === 'termlens-card');
  assert.ok(toggle && card, 'toggle and card registrations must exist');
  assert.equal(toggle.desc.name, 'conversation.input.left');
  assert.equal(toggle.desc.locale, 'dsh-termlens');
  assert.equal(card.desc.name, 'shell.overlay');
  assert.equal(card.desc.locale, 'dsh-termlens');
  assert.equal(toggle.component.name, 'Toggle');
  assert.equal(card.component.name, 'TermCard');

  const t = (key) => key;
  const toggleTree = toggle.component({ t });
  assert.equal(toggleTree.type, reactStub.Fragment);
  const styleNode = toggleTree.children.find((child) => child && child.type === 'style');
  assert.ok(styleNode && styleNode.children.join('').includes('::highlight(termlens-dsh)'));

  const byAttr = (name) => {
    const found = [];
    collectElements(toggleTree, (node) => node.props && Object.prototype.hasOwnProperty.call(node.props, name), found);
    return found;
  };
  const toggleButton = byAttr('data-termlens-toggle')[0];
  assert.ok(toggleButton, 'toggle must render a toggle button');
  assert.equal(toggleButton.type, 'button');
  assert.equal(toggleButton.props['aria-pressed'], true);
  const explainButton = byAttr('data-termlens-explain')[0];
  assert.ok(explainButton, 'toggle row must render an explain button');
  assert.equal(explainButton.type, 'button');
  assert.equal(explainButton.props.disabled, true, 'explain is disabled without a selection in this VM');
  const settingsButton = byAttr('data-termlens-settings')[0];
  assert.ok(settingsButton, 'toggle row must render a settings button');
  assert.equal(settingsButton.type, 'button');

  assert.equal(card.component({ t }), null, 'card is hidden while no term is active');

  assert.equal(effects.length, 2);
  for (const effect of effects) {
    assert.equal(typeof effect.cleanup, 'function');
    effect.cleanup();
  }
});
