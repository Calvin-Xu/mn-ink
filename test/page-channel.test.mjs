import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

test('a surface switch isolates delayed navigations and acknowledgements from the new drawing page', () => {
  const host = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), host);
  const commands = [], acknowledgements = [];
  const page = pageId => ({ pageId, lastSeq: 0 });
  host.INK_UI = page('pdf');
  host.inkJs = code => acknowledgements.push([host.INK_UI.pageId, code]);
  host.inkSync = () => ({ active: {} });
  host.inkHandleMsg = (_, message) => {
    commands.push([host.INK_UI.pageId, message.t]);
    if (message.t === 'surface') host.INK_UI = page('map');
  };
  function deliver(page, seq, types) {
    const msgs = types.map(t => ({ t }));
    host.inkOnPageUrl('mnink://m?' + encodeURIComponent(JSON.stringify({ page, seq, msgs })));
  }
  deliver('pdf', 5, ['stroke', 'surface']);
  deliver('pdf', 6, ['stroke']);
  deliver('map', 1, ['ready']);
  deliver('map', 2, ['stroke']);
  deliver('map', 2, ['stroke']);
  assert.deepEqual(commands, [['pdf', 'stroke'], ['pdf', 'surface'], ['map', 'ready'], ['map', 'stroke']]);
  assert.deepEqual(acknowledgements, [1, 2, 2].map(n => ['map', 'window.ink && ink.ack(' + n + ')']));
});
