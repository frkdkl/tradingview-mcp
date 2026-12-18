/**
 * Pine and UI traps of the fork `lokal` (WERKZEUG-FALLEN Pine): tools that reported success
 * without effect now measure the state and report success only with evidence.
 * No test touches TradingView — every page call goes to a fake page; sleep is a no-op.
 * Every expression sent to the fake page is compiled, so a syntax error in injected code fails here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as pine from '../src/core/pine.js';
import { click, openPanel } from '../src/core/ui.js';

// ── Fake TradingView page ────────────────────────────────────────────────

function nameOf(expr) {
  if (expr === pine.PINE_EDITOR_OPEN_JS) return 'openMeasure';
  if (expr.includes('pine-facade/get/')) return 'openScriptFetch';
  if (expr.includes('filter=saved')) return 'list';
  const m = expr.match(/\(function (\w+)\(/);
  if (m) return m[1];
  if (/Update on chart/.test(expr)) return 'compileButtonRaw';
  return 'anon';
}

function fakeTv(opts = {}) {
  const page = {
    open: true, // textarea.inputarea present
    monaco: true, // FIND_MONACO finds an editor
    monacoWhenClosed: false, // a stale editor is found although the panel is closed
    apiOpens: false,
    apiCloses: false,
    buttonPoint: { x: 1200, y: 700 },
    buttonToggles: true,
    focused: false,
    focus: 'api', // how focusing succeeds: 'api' | 'click' | 'none'
    focusPoint: { x: 300, y: 400 },
    mac: true,
    dialog: false,
    setValueTakes: true,
    editorValue: 'old',
    editorVisible: true,
    pick: 'visible',
    count: 1,
    scripts: [{ id: 'USER;abc', name: 'MTA These', title: 'MTA These', version: '2.0', modified: 100 }],
    scriptsAfterSave: null, // list content once the save has landed
    saveVisibleAfter: 0, // list calls after the shortcut before scriptsAfterSave shows
    listFails: false,
    studies: [{ id: 's1', sig: 'pid|1|10|5' }],
    studiesAfterCompile: null,
    compileButton: 'Update on chart',
    markers: [],
    ...opts,
  };
  const log = [];
  let saveSent = false, listCallsAfterSave = 0, compiled = false;

  const evaluate = async (expr) => {
    new vm.Script(expr); // throws on a syntax error in injected code
    const name = nameOf(expr);
    log.push(`eval:${name}`);
    switch (name) {
      case 'pineEditorState': return { open: page.open, monaco: page.monaco && (page.open || page.monacoWhenClosed) };
      case 'openMeasure': return page.open;
      case 'pineOpenApi': if (page.apiOpens) page.open = true; return undefined;
      case 'pineCloseApi': if (page.apiCloses) page.open = false; return undefined;
      case 'pineButtonPoint': return page.buttonPoint;
      case 'focusPineEditor':
        if (!page.monaco) return { found: false };
        if (page.focused) return { found: true, focused: true, method: 'already', pick: page.pick };
        if (page.focus === 'api') { page.focused = true; return { found: true, focused: true, method: 'api', pick: page.pick }; }
        return { found: true, focused: false, point: page.focus === 'click' ? page.focusPoint : null, pick: page.pick };
      case 'pineFocusCheck': return page.focused;
      case 'shortcutPlatform': return page.mac;
      case 'saveDialog': return page.dialog;
      case 'list': {
        if (page.listFails) return { scripts: [], error: 'not logged in' };
        if (saveSent && page.scriptsAfterSave) {
          listCallsAfterSave++;
          if (listCallsAfterSave > page.saveVisibleAfter) return { scripts: page.scriptsAfterSave };
        }
        return { scripts: page.scripts };
      }
      case 'setPineSource': {
        const src = JSON.parse(expr.match(/setValue\(("(?:[^"\\]|\\.)*")\)/)[1]);
        if (page.setValueTakes) page.editorValue = src;
        return { set: true, value: page.editorValue, pick: page.pick, count: page.count, visible: page.editorVisible };
      }
      case 'chartStudySignatures': return compiled && page.studiesAfterCompile ? page.studiesAfterCompile : page.studies;
      case 'chartButton':
        // CHART_BUTTON_JS finds only "Add to chart" / "Update on chart" — never the save button.
        if (page.compileButton === 'Add to chart' || page.compileButton === 'Update on chart') {
          compiled = true;
          return { label: page.compileButton, x: 900, y: 50 };
        }
        return null;
      case 'compileMarkers': return page.markers;
      case 'openScriptFetch': return { success: true, name: 'MTA These', id: 'USER;abc', lines: 64 };
      default: return undefined;
    }
  };

  const client = {
    Input: {
      dispatchMouseEvent: async (e) => {
        log.push(`mouse:${e.type}@${e.x},${e.y}`);
        if (e.type !== 'mouseReleased') return;
        const bp = page.buttonPoint;
        if (bp && e.x === bp.x && e.y === bp.y && page.buttonToggles) page.open = !page.open;
        const fp = page.focusPoint;
        if (fp && e.x === fp.x && e.y === fp.y && page.focus === 'click') page.focused = true;
      },
      dispatchKeyEvent: async (e) => {
        log.push(`key:${e.type}:${e.key}:${e.modifiers ?? ''}`);
        if (e.type === 'keyDown' && e.key === 's' && page.focused) saveSent = true;
        if (e.type === 'keyDown' && e.key === 'Enter' && page.focused) compiled = true;
      },
    },
  };

  return {
    page, log,
    _deps: { evaluate, evaluateAsync: evaluate, getClient: async () => client, sleep: async () => {} },
    mouse: () => log.filter((l) => l.startsWith('mouse:')),
    keys: () => log.filter((l) => l.startsWith('key:')),
    at: (entry) => log.indexOf(entry),
  };
}

// ── FIND_MONACO — which editor is taken (point 2) ───────────────────────

function fakeNode({ w = 600, h = 300, pine = true } = {}) {
  const child = { tag: 'textarea' };
  const n = {
    child, isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h, right: w, bottom: h }),
    contains: (x) => x === n || x === child,
    closest: (sel) => (pine && sel === '.pine-editor-monaco' ? n : null),
  };
  return n;
}
const fakeEditor = (node) => ({ getDomNode: () => node });
const liveContainer = (editors) => ({ '__reactFiber$abc': { memoizedProps: { value: { monacoEnv: { editor: { getEditors: () => editors } } } }, return: null }, parentElement: null });
const staleContainer = () => ({ '__reactFiber$old': { memoizedProps: {}, return: null }, parentElement: null });

function runFind(containers, active = null) {
  const document = { querySelectorAll: (sel) => (sel === '.monaco-editor.pine-editor-monaco' ? containers : []), activeElement: active };
  return vm.runInNewContext(pine.FIND_MONACO, { document });
}

describe('FIND_MONACO — the visible or focused editor, not blindly editors[0]', () => {
  it('takes the editor holding the focus', () => {
    const hidden = fakeEditor(fakeNode({ w: 0, h: 0 }));
    const shown = fakeEditor(fakeNode());
    const r = runFind([liveContainer([hidden, shown])], shown.getDomNode().child);
    assert.equal(r.editor, shown);
    assert.equal(r.pick, 'focused');
    assert.equal(r.count, 2);
  });

  it('takes the visible editor when none has the focus', () => {
    const hidden = fakeEditor(fakeNode({ w: 0, h: 0 }));
    const shown = fakeEditor(fakeNode());
    const r = runFind([liveContainer([hidden, shown])]);
    assert.equal(r.editor, shown);
    assert.equal(r.pick, 'visible');
  });

  it('falls back to editors[0] and says so', () => {
    const a = fakeEditor(fakeNode({ w: 0, h: 0 }));
    const b = fakeEditor(fakeNode({ w: 0, h: 0 }));
    const r = runFind([liveContainer([a, b])]);
    assert.equal(r.editor, a);
    assert.equal(r.pick, 'first');
  });

  it('looks past a stale container left in the DOM by a closed panel', () => {
    const shown = fakeEditor(fakeNode());
    const r = runFind([staleContainer(), liveContainer([shown])]);
    assert.ok(r);
    assert.equal(r.editor, shown);
  });

  it('returns null without a container', () => {
    assert.equal(runFind([]), null);
  });
});

// ── Opening the editor: pine_open, ensurePineEditorOpen (point 6) ───────

describe('openPineEditor — measured via textarea.inputarea', () => {
  it('clicks the Pine button for real when the API leaves the panel closed', async () => {
    const tv = fakeTv({ open: false });
    const r = await pine.openPineEditor({ _deps: tv._deps });
    assert.equal(r.ready, true);
    assert.equal(r.was_open, false);
    assert.equal(r.method, 'button_click');
    assert.deepEqual(tv.mouse(), ['mouse:mouseMoved@1200,700', 'mouse:mousePressed@1200,700', 'mouse:mouseReleased@1200,700']);
  });

  it('does not click when the API opened the panel — a click would toggle it shut', async () => {
    const tv = fakeTv({ open: false, apiOpens: true });
    const r = await pine.openPineEditor({ _deps: tv._deps });
    assert.equal(r.ready, true);
    assert.equal(r.method, 'api');
    assert.deepEqual(tv.mouse(), []);
  });

  it('does nothing when the panel is open and Monaco is found', async () => {
    const tv = fakeTv();
    const r = await pine.openPineEditor({ _deps: tv._deps });
    assert.equal(r.method, 'already_open');
    assert.equal(tv.at('eval:pineOpenApi'), -1);
  });

  it('does not take a stale editor for an open panel', async () => {
    const tv = fakeTv({ open: false, monacoWhenClosed: true, apiOpens: true });
    const r = await pine.openPineEditor({ _deps: tv._deps });
    assert.equal(r.was_open, false);
    assert.equal(r.method, 'api');
  });

  it('is not ready when the panel opened but Monaco stays missing', async () => {
    const tv = fakeTv({ open: false, apiOpens: true, monaco: false });
    assert.equal(await pine.ensurePineEditorOpen({ _deps: tv._deps }), false);
  });
});

describe('pine_open — reports the measured editor state', () => {
  it('opens a closed editor and loads the script', async () => {
    const tv = fakeTv({ open: false });
    const r = await pine.openScript({ name: 'MTA These', _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.script_id, 'USER;abc');
    assert.equal(r.editor_was_open, false);
    assert.equal(r.opened_by, 'button_click');
  });

  it('says the panel is open when only Monaco is missing', async () => {
    const tv = fakeTv({ open: false, apiOpens: true, monaco: false });
    const r = await pine.openScript({ name: 'MTA These', _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.editor_open, true);
    assert.equal(r.monaco_found, false);
    assert.match(r.error, /open, but its Monaco/);
    assert.equal(tv.at('eval:openScriptFetch'), -1);
  });

  it('says the panel did not open', async () => {
    const tv = fakeTv({ open: false, buttonPoint: null });
    const r = await pine.openScript({ name: 'MTA These', _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.editor_open, false);
    assert.match(r.error, /did not open/);
  });
});

// ── ui_open_panel pine-editor (point 5) ──────────────────────────────────

describe('ui_open_panel pine-editor — measured before and after', () => {
  it('opens a closed editor and reports the measured state', async () => {
    const tv = fakeTv({ open: false });
    const r = await openPanel({ panel: 'pine-editor', action: 'open', _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.was_open, false);
    assert.equal(r.is_open, true);
    assert.equal(r.performed, 'opened');
    assert.equal(r.method, 'button_click');
  });

  it('reports an open editor as already open, without touching it', async () => {
    const tv = fakeTv();
    const r = await openPanel({ panel: 'pine-editor', action: 'open', _deps: tv._deps });
    assert.equal(r.was_open, true);
    assert.equal(r.performed, 'already_open');
    assert.deepEqual(tv.mouse(), []);
    assert.equal(tv.at('eval:pineOpenApi'), -1);
  });

  it('fails when the editor stays closed', async () => {
    const tv = fakeTv({ open: false, buttonToggles: false });
    const r = await openPanel({ panel: 'pine-editor', action: 'open', _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.is_open, false);
    assert.equal(r.performed, 'none');
    assert.match(r.error, /still closed/);
  });

  it('closes through the API when it works', async () => {
    const tv = fakeTv({ apiCloses: true });
    const r = await openPanel({ panel: 'pine-editor', action: 'close', _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.performed, 'closed');
    assert.equal(r.method, 'api');
    assert.deepEqual(tv.mouse(), []);
  });

  it('toggles by the measured state', async () => {
    const tv = fakeTv();
    const r = await openPanel({ panel: 'pine-editor', action: 'toggle', _deps: tv._deps });
    assert.equal(r.was_open, true);
    assert.equal(r.is_open, false);
    assert.equal(r.performed, 'closed');
    assert.equal(r.method, 'button_click');
  });
});

// ── Focus before save / compile (point 1) ───────────────────────────────

describe('focus before the shortcut or the button', () => {
  it('pine_save focuses the editor before ⌘S, and sends Meta on macOS', async () => {
    const tv = fakeTv({ scriptsAfterSave: [{ id: 'USER;abc', name: 'MTA These', version: '3.0', modified: 200 }] });
    const r = await pine.save({ _deps: tv._deps });
    assert.ok(tv.at('eval:focusPineEditor') < tv.at('key:keyDown:s:4'));
    assert.equal(r.focus, 'api');
    assert.equal(r.action, 'Meta+S_dispatched');
  });

  it('pine_save sends Ctrl outside macOS', async () => {
    const tv = fakeTv({ mac: false, scriptsAfterSave: [{ id: 'USER;abc', name: 'MTA These', version: '3.0', modified: 200 }] });
    await pine.save({ _deps: tv._deps });
    assert.notEqual(tv.at('key:keyDown:s:2'), -1);
  });

  it('falls back to a real click on the caret position when the API cannot focus', async () => {
    const tv = fakeTv({ focus: 'click', scriptsAfterSave: [{ id: 'USER;abc', name: 'MTA These', version: '3.0', modified: 200 }] });
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.focus, 'mouse_click');
    assert.ok(tv.at('mouse:mouseReleased@300,400') < tv.at('key:keyDown:s:4'));
  });

  it('sends no shortcut when the focus cannot be set', async () => {
    const tv = fakeTv({ focus: 'none' });
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.match(r.error, /focus/);
    assert.deepEqual(tv.keys(), []);
  });

  it('pine_compile focuses before clicking the button', async () => {
    const tv = fakeTv();
    const r = await pine.compile({ _deps: tv._deps });
    assert.ok(tv.at('eval:focusPineEditor') < tv.at('eval:chartButton'));
    assert.equal(r.focus, 'api');
  });

  it('pine_compile sends no shortcut without a button and without focus', async () => {
    const tv = fakeTv({ compileButton: null, focus: 'none' });
    const r = await pine.compile({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.deepEqual(tv.keys(), []);
  });

  it('pine_smart_compile focuses before clicking the button', async () => {
    const tv = fakeTv({ studiesAfterCompile: [{ id: 's1', sig: 'pid|2|12|9' }] });
    await pine.smartCompile({ _deps: tv._deps });
    assert.ok(tv.at('eval:focusPineEditor') < tv.at('eval:chartButton'));
  });

  it('pine_smart_compile sends ⌘Enter only with the focus in the editor', async () => {
    const tv = fakeTv({ compileButton: null, focus: 'none' });
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.deepEqual(tv.keys(), []);
  });
});

// ── pine_set_source — read back (point 2) ───────────────────────────────

describe('pine_set_source — the editor value is read back', () => {
  it('verifies a source that arrived', async () => {
    const tv = fakeTv();
    const r = await pine.setSource({ source: '//@version=6\nindicator("x")\nplot(close)', _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.verified, true);
    assert.equal(r.lines_set, 3);
    assert.deepEqual(r.editor, { pick: 'visible', count: 1, visible: true });
  });

  it('fails when the editor kept another text', async () => {
    const tv = fakeTv({ setValueTakes: false, editorValue: '//@version=6\nindicator("old")' });
    const r = await pine.setSource({ source: '//@version=6\nindicator("x")\nplot(close)', _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.verified, false);
    assert.equal(r.mismatch_at_line, 2);
    assert.match(r.error, /line 2/);
  });

  it('treats CRLF and LF as equal', async () => {
    const tv = fakeTv({ setValueTakes: false, editorValue: 'a\nb' });
    const r = await pine.setSource({ source: 'a\r\nb', _deps: tv._deps });
    assert.equal(r.verified, true);
  });

  it('fails when the text went into an editor that is not visible', async () => {
    const tv = fakeTv({ editorVisible: false, pick: 'first', count: 2 });
    const r = await pine.setSource({ source: 'a', _deps: tv._deps });
    assert.equal(r.success, false);
    assert.match(r.error, /not visible/);
  });

  it('firstMismatchLine', () => {
    assert.equal(pine.firstMismatchLine('a\nb', 'a\nb'), null);
    assert.equal(pine.firstMismatchLine('a\nb', 'a'), 2);
    assert.equal(pine.firstMismatchLine('a', 'b'), 1);
  });
});

// ── pine_save — evidence (point 3) ──────────────────────────────────────

describe('pine_save — success only with a changed saved version', () => {
  it('waits out the lag of the list and reports the version change', async () => {
    const tv = fakeTv({ saveVisibleAfter: 3, scriptsAfterSave: [{ id: 'USER;abc', name: 'MTA These', version: '3.0', modified: 200 }] });
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.saved, true);
    assert.equal(r.evidence.kind, 'saved_version_changed');
    assert.equal(r.evidence.version_before, '2.0');
    assert.equal(r.evidence.version_after, '3.0');
  });

  it('reports a new script saved through the dialog', async () => {
    const tv = fakeTv({ dialog: true, scriptsAfterSave: [{ id: 'USER;abc', name: 'MTA These', version: '2.0', modified: 100 }, { id: 'USER;new', name: 'Untitled', version: '1.0', modified: 300 }] });
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.saved, true);
    assert.equal(r.action, 'saved_with_dialog');
    assert.equal(r.evidence.kind, 'new_saved_script');
    assert.equal(r.evidence.id, 'USER;new');
  });

  it('is unverified when no version changes', async () => {
    const tv = fakeTv();
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.saved, 'unverified');
    assert.equal(r.verified, false);
  });

  it('is unverified when the list is unavailable', async () => {
    const tv = fakeTv({ listFails: true });
    const r = await pine.save({ _deps: tv._deps });
    assert.equal(r.saved, 'unverified');
    assert.match(r.error, /unavailable/);
  });

  it('savedChange', () => {
    const a = [{ id: 'x', version: '1.0', modified: 1 }];
    assert.equal(pine.savedChange(a, a), null);
    assert.equal(pine.savedChange(a, [{ id: 'x', version: '1.0', modified: 2 }]).kind, 'saved_version_changed');
    assert.equal(pine.savedChange(null, a), null);
  });
});

// ── pine_smart_compile — evidence (point 4) ─────────────────────────────

describe('pine_smart_compile — success only when the chart or a saved version changed', () => {
  it('verifies an update on the chart by the changed compiled code', async () => {
    const tv = fakeTv({ studiesAfterCompile: [{ id: 's1', sig: 'pid|2|12|9' }] });
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.success, true);
    assert.equal(r.verified, true);
    assert.deepEqual(r.evidence, { kind: 'chart_study_changed', added: [], removed: [], changed: ['s1'] });
    assert.equal(r.study_added, false);
  });

  it('verifies a study added to the chart', async () => {
    const tv = fakeTv({ compileButton: 'Add to chart', studiesAfterCompile: [{ id: 's1', sig: 'pid|1|10|5' }, { id: 's2', sig: 'q|1|3|1' }] });
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.verified, true);
    assert.equal(r.study_added, true);
    assert.deepEqual(r.evidence.added, ['s2']);
  });

  it('never falls back to the save button (2026-12-18, live: it opened the save dialog)', async () => {
    const tv = fakeTv({ compileButton: 'Pine Save', focus: 'none' });
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.button_clicked, null);
    assert.equal(tv.keys().some((k) => k.includes(':s:')), false);
  });

  it('flags verified false when nothing changed, even without error markers', async () => {
    const tv = fakeTv();
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.verified, false);
    assert.equal(r.has_errors, false);
    assert.match(r.error, /No evidence/);
  });

  it('names compile errors when nothing changed', async () => {
    const tv = fakeTv({ markers: [{ line: 3, column: 1, message: 'x', severity: 8 }] });
    const r = await pine.smartCompile({ _deps: tv._deps });
    assert.equal(r.success, false);
    assert.equal(r.has_errors, true);
    assert.match(r.error, /Compile errors/);
  });

  it('studiesChange', () => {
    const a = [{ id: 's1', sig: 'x' }];
    assert.equal(pine.studiesChange(a, a), null);
    assert.deepEqual(pine.studiesChange(a, []), { kind: 'chart_study_changed', added: [], removed: ['s1'], changed: [] });
    assert.equal(pine.studiesChange(null, a), null);
  });
});

// ── ui_click — real mouse events (point 7) ──────────────────────────────

function uiPage({ rect = { left: 100, top: 50, width: 80, height: 20 }, covered = false } = {}) {
  const log = [];
  let jsClicks = 0;
  const el = {
    tagName: 'DIV', textContent: 'Open script…',
    getAttribute: (n) => (n === 'data-name' ? 'menu-item' : null),
    getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }),
    contains: (x) => x === el,
    click: () => { jsClicks++; },
  };
  const other = { tagName: 'DIV' };
  const document = {
    querySelector: (sel) => (sel === '[data-name="menu-item"]' ? el : null),
    elementFromPoint: () => (covered ? other : el),
  };
  const client = { Input: { dispatchMouseEvent: async (e) => { log.push(`${e.type}@${e.x},${e.y}`); } } };
  return {
    log, jsClicks: () => jsClicks,
    _deps: { evaluate: async (expr) => vm.runInNewContext(expr, { document }), getClient: async () => client },
  };
}

describe('ui_click — real mouse events at the element centre', () => {
  it('clicks with the mouse when the centre hits the element', async () => {
    const p = uiPage();
    const r = await click({ by: 'data-name', value: 'menu-item', _deps: p._deps });
    assert.equal(r.clicked.method, 'mouse');
    assert.deepEqual(p.log, ['mouseMoved@140,60', 'mousePressed@140,60', 'mouseReleased@140,60']);
    assert.equal(p.jsClicks(), 0);
    assert.equal(r.clicked.data_name, 'menu-item');
  });

  it('keeps the JS click for a covered element', async () => {
    const p = uiPage({ covered: true });
    const r = await click({ by: 'data-name', value: 'menu-item', _deps: p._deps });
    assert.equal(r.clicked.method, 'js_click');
    assert.equal(p.jsClicks(), 1);
    assert.deepEqual(p.log, []);
    assert.match(r.note, /JS click/);
  });

  it('keeps the JS click for an element without a box', async () => {
    const p = uiPage({ rect: { left: 0, top: 0, width: 0, height: 0 } });
    const r = await click({ by: 'data-name', value: 'menu-item', _deps: p._deps });
    assert.equal(r.clicked.method, 'js_click');
    assert.deepEqual(p.log, []);
  });

  it('still throws when nothing matches', async () => {
    const p = uiPage();
    await assert.rejects(click({ by: 'data-name', value: 'nope', _deps: p._deps }), /No matching element/);
  });
});

describe('CHART_BUTTON_JS — icon buttons carry their name in title', () => {
  function doc(buttons) {
    return { querySelectorAll: () => buttons.map((b) => ({
      textContent: b.text || '', offsetParent: {},
      getAttribute: (k) => (k === 'title' ? b.title || null : null),
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 30, height: 40 }),
    })) };
  }
  it('finds "Add to chart" by title', () => {
    const r = vm.runInNewContext(pine.CHART_BUTTON_JS, { document: doc([{ title: 'Save script' }, { title: 'Add to chart' }]) });
    assert.equal(r.label, 'Add to chart');
    assert.equal(r.x, 25);
  });
  it('returns nothing when only the save button exists', () => {
    assert.equal(vm.runInNewContext(pine.CHART_BUTTON_JS, { document: doc([{ title: 'Save script' }, { text: 'Publish script' }]) }), null);
  });
});
