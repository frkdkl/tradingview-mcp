/**
 * Core Pine Script logic — shared between MCP tools and CLI.
 * All functions accept plain options objects and return plain JS objects.
 * They throw on error (callers catch and format).
 */
import { evaluate, evaluateAsync, getClient, clickAt } from '../connection.js';

function _resolve(deps) {
  return {
    evaluate: deps?.evaluate || evaluate,
    evaluateAsync: deps?.evaluateAsync || evaluateAsync,
    getClient: deps?.getClient || getClient,
    sleep: deps?.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
}

// ── Monaco finder (injected into TV page) ──
// Fork `lokal`: two traps (WERKZEUG-FALLEN Pine). (1) A closed panel leaves its old
// `.pine-editor-monaco` container in the DOM; only the first container was searched, and when its
// fiber was unmounted no editor was found although the panel was open — every container is tried
// now. (2) editors[0] was taken blindly — pine_get_source read a text that was nowhere on screen.
// The editor holding the focus wins, then a visible Pine editor, then any visible one, editors[0]
// last; `pick` and `count` say which one was taken.
export const FIND_MONACO = `
  (function findMonacoEditor() {
    var containers = document.querySelectorAll('.monaco-editor.pine-editor-monaco');
    var env = null, editors = null;
    for (var c = 0; c < containers.length && !env; c++) {
      var el = containers[c];
      var fiberKey = null;
      for (var i = 0; i < 20; i++) {
        if (!el) break;
        fiberKey = Object.keys(el).find(function(k) { return k.startsWith('__reactFiber$'); });
        if (fiberKey) break;
        el = el.parentElement;
      }
      if (!fiberKey) continue;
      var current = el[fiberKey];
      for (var d = 0; d < 15; d++) {
        if (!current) break;
        if (current.memoizedProps && current.memoizedProps.value && current.memoizedProps.value.monacoEnv) {
          var e = current.memoizedProps.value.monacoEnv;
          if (e.editor && typeof e.editor.getEditors === 'function') {
            var list = e.editor.getEditors();
            if (list && list.length > 0) { env = e; editors = list; break; }
          }
        }
        current = current.return;
      }
    }
    if (!env) return null;
    var active = document.activeElement;
    function node(ed) { try { return ed.getDomNode(); } catch (x) { return null; } }
    function visible(ed) {
      var n = node(ed);
      if (!n || n.isConnected === false) return false;
      var r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    function pine(ed) { var n = node(ed); return !!(n && n.closest && n.closest('.pine-editor-monaco')); }
    var k;
    for (k = 0; k < editors.length; k++) {
      var fn = node(editors[k]);
      if (fn && active && fn.contains(active)) return { editor: editors[k], env: env, pick: 'focused', count: editors.length };
    }
    for (k = 0; k < editors.length; k++) {
      if (pine(editors[k]) && visible(editors[k])) return { editor: editors[k], env: env, pick: 'visible', count: editors.length };
    }
    for (k = 0; k < editors.length; k++) {
      if (visible(editors[k])) return { editor: editors[k], env: env, pick: 'visible', count: editors.length };
    }
    return { editor: editors[0], env: env, pick: 'first', count: editors.length };
  })()
`;

// Fork `lokal`: the panel state is measured by Monaco's input textarea — 0 = closed, 1 = open
// (WERKZEUG-FALLEN Pine, step 0). `.monaco-editor` stays in the DOM when the panel is closed, and an
// editor found through it said nothing about whether the panel was open.
export const PINE_EDITOR_OPEN_JS = `(document.querySelectorAll('textarea.inputarea').length > 0)`;

const PINE_STATE_JS = `
  (function pineEditorState() {
    return { open: ${PINE_EDITOR_OPEN_JS}, monaco: ${FIND_MONACO} !== null };
  })()
`;

// Centre of the Pine button in the right toolbar, only when a real click there would hit it.
const PINE_BUTTON_POINT_JS = `
  (function pineButtonPoint() {
    var btn = document.querySelector('[data-name="pine-dialog-button"]') || document.querySelector('[aria-label="Pine"]');
    if (!btn) return null;
    var r = btn.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var hit = document.elementFromPoint(x, y);
    if (!(hit && (hit === btn || btn.contains(hit)))) return null;
    return { x: x, y: y };
  })()
`;

// Fork `lokal`: closing failed live (2026-12-18) — the API left the panel open and the Pine button's
// hit test failed. The panel's own "Close" button: the nearest ancestor of the editor that holds a
// button labelled Close, so no other dialog's Close is hit.
const PINE_PANEL_CLOSE_POINT_JS = `
  (function pinePanelClosePoint() {
    var node = document.querySelector('.pine-editor-monaco');
    var btn = null;
    for (var i = 0; i < 25 && node && !btn; i++) {
      node = node.parentElement;
      if (!node) break;
      btn = Array.prototype.find.call(node.querySelectorAll('button, [role="button"]'), function(b) {
        var t = b.getAttribute('aria-label') || b.getAttribute('title') || '';
        return /^close$/i.test(t) && b.offsetParent !== null;
      }) || null;
    }
    if (!btn) return null;
    var r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()
`;

async function clickPineButton(deps) {
  const pt = await deps.evaluate(PINE_BUTTON_POINT_JS);
  if (!pt) return false;
  const c = await deps.getClient();
  await clickAt(c, pt.x, pt.y);
  return true;
}

/**
 * Opens the Pine Editor panel and, unless requireMonaco is false, waits for Monaco.
 * Returns the measured state: { ready, was_open, open, monaco, method }.
 */
// Fork `lokal`: `ui_open_panel` reported "opened" without effect and `pine_open` reported an error
// although the panel had opened (WERKZEUG-FALLEN Pine). The state is measured before and after;
// the Pine button gets a real mouse click, and only when the API left the panel closed — a click
// on an open panel would toggle it shut again.
export async function openPineEditor({ requireMonaco = true, _deps } = {}) {
  const deps = _resolve(_deps);
  const state = async () => (await deps.evaluate(PINE_STATE_JS)) || { open: false, monaco: false };
  const done = (s) => s.open && (s.monaco || !requireMonaco);
  let s = await state();
  const was_open = !!s.open;
  if (done(s)) return { ready: true, was_open, open: true, monaco: !!s.monaco, method: 'already_open' };

  let method = null;
  if (!s.open) {
    await deps.evaluate(`
      (function pineOpenApi() {
        var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
        if (!bwb) return;
        if (typeof bwb.activateScriptEditorTab === 'function') bwb.activateScriptEditorTab();
        else if (typeof bwb.showWidget === 'function') bwb.showWidget('pine-editor');
      })()
    `);
    method = 'api';
    for (let i = 0; i < 8 && !s.open; i++) { await deps.sleep(200); s = await state(); }
    if (!s.open && await clickPineButton(deps)) method = 'button_click';
  }
  for (let i = 0; i < 40 && !done(s); i++) { await deps.sleep(200); s = await state(); }
  return { ready: done(s), was_open, open: !!s.open, monaco: !!s.monaco, method };
}

/** Closes the Pine Editor panel; returns the measured state { closed, was_open, open, method }. */
export async function closePineEditor({ _deps } = {}) {
  const deps = _resolve(_deps);
  const isOpen = async () => !!(await deps.evaluate(PINE_EDITOR_OPEN_JS));
  let open = await isOpen();
  if (!open) return { closed: true, was_open: false, open: false, method: 'already_closed' };
  await deps.evaluate(`
    (function pineCloseApi() {
      var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
      if (!bwb) return;
      // hideWidget(name) was removed in newer TradingView builds; fall back to
      // close() (minimizes the bottom panel) and then hide() (hides the bar).
      if (typeof bwb.hideWidget === 'function') bwb.hideWidget('pine-editor');
      else if (typeof bwb.close === 'function') bwb.close();
      else if (typeof bwb.hide === 'function') bwb.hide();
    })()
  `);
  let method = 'api';
  for (let i = 0; i < 8 && open; i++) { await deps.sleep(200); open = await isOpen(); }
  if (open && await clickPineButton(deps)) {
    method = 'button_click';
    for (let i = 0; i < 15 && open; i++) { await deps.sleep(200); open = await isOpen(); }
  }
  if (open) {
    const pt = await deps.evaluate(PINE_PANEL_CLOSE_POINT_JS);
    if (pt) {
      const c = await deps.getClient();
      await clickAt(c, pt.x, pt.y);
      method = 'close_button';
      for (let i = 0; i < 15 && open; i++) { await deps.sleep(200); open = await isOpen(); }
    }
  }
  return { closed: !open, was_open: true, open, method };
}

/**
 * Opens the Pine Editor panel and waits for Monaco to become available.
 * Returns true if editor is accessible, false on timeout.
 */
export async function ensurePineEditorOpen({ _deps } = {}) {
  return (await openPineEditor({ _deps })).ready;
}

// Fork `lokal`: without the focus in the editor, Cmd/Ctrl+S and the compile shortcut went nowhere
// and the tools still reported success (WERKZEUG-FALLEN Pine, step 3). The editor the other tools
// use gets the focus through Monaco's API; if document.activeElement is not inside it afterwards,
// a real click lands on the caret's own position (the documented working way), and the focus is
// measured again.
const FOCUS_JS = `
  (function focusPineEditor() {
    var m = ${FIND_MONACO};
    if (!m) return { found: false };
    var ed = m.editor, dom = null;
    try { dom = ed.getDomNode(); } catch (e) {}
    function inEditor() { var a = document.activeElement; return !!(dom && a && dom.contains(a)); }
    if (inEditor()) return { found: true, focused: true, method: 'already', pick: m.pick };
    try { ed.focus(); } catch (e) {}
    if (inEditor()) return { found: true, focused: true, method: 'api', pick: m.pick };
    var pt = null;
    try {
      var r = dom.getBoundingClientRect();
      var pos = ed.getPosition();
      var sp = pos ? ed.getScrolledVisiblePosition(pos) : null;
      if (sp) pt = { x: r.left + sp.left + 1, y: r.top + sp.top + sp.height / 2 };
      if (!pt || pt.x < r.left || pt.x > r.right || pt.y < r.top || pt.y > r.bottom) {
        var vl = dom.querySelector('.view-lines');
        var vr = vl ? vl.getBoundingClientRect() : r;
        pt = { x: vr.left + 4, y: vr.top + 8 };
      }
      var hit = document.elementFromPoint(pt.x, pt.y);
      if (!(hit && dom.contains(hit))) pt = null;
    } catch (e) { pt = null; }
    return { found: true, focused: false, point: pt, pick: m.pick };
  })()
`;

const FOCUS_CHECK_JS = `
  (function pineFocusCheck() {
    var m = ${FIND_MONACO};
    if (!m) return false;
    var dom = null;
    try { dom = m.editor.getDomNode(); } catch (e) {}
    var a = document.activeElement;
    return !!(dom && a && dom.contains(a));
  })()
`;

export async function focusEditor({ _deps } = {}) {
  const deps = _resolve(_deps);
  const r = await deps.evaluate(FOCUS_JS);
  if (!r || !r.found) return { focused: false, method: null };
  if (r.focused) return { focused: true, method: r.method, pick: r.pick };
  if (!r.point) return { focused: false, method: null, pick: r.pick };
  const c = await deps.getClient();
  await clickAt(c, r.point.x, r.point.y);
  await deps.sleep(150);
  const ok = await deps.evaluate(FOCUS_CHECK_JS);
  return { focused: !!ok, method: 'mouse_click', pick: r.pick };
}

// Fork `lokal`: the shortcuts were always sent with Ctrl. In Monaco, save and compile are bound to
// CtrlCmd — Cmd on macOS, where Ctrl+S is unbound; the working chain there is ⌘S (WERKZEUG-FALLEN
// Pine, step 5). The page's platform decides.
async function shortcutModifier(deps) {
  const mac = await deps.evaluate(`(function shortcutPlatform() { return /Mac|iPhone|iPad/.test(navigator.platform || ''); })()`);
  return mac ? { bits: 4, name: 'Meta' } : { bits: 2, name: 'Ctrl' };
}

const NO_FOCUS_ERROR = 'Could not put the focus into the Pine Editor — the shortcut was not sent (outside the editor it would act on the chart). Click into the editor, then retry.';

// ── Evidence that a save or compile took effect ──

// Saved scripts as [{ id, name, version, modified }], or null when the list is unavailable.
async function savedScripts(deps) {
  try {
    const r = await listScripts({ _deps: { evaluateAsync: deps.evaluateAsync } });
    if (r.error) return null;
    return r.scripts.map((s) => ({ id: s.id, name: s.name, version: s.version, modified: s.modified }));
  } catch {
    return null;
  }
}

/** The first saved script that is new or carries another version/modified than before, else null. */
export function savedChange(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  const prev = new Map(before.map((s) => [s.id, s]));
  for (const s of after) {
    const p = prev.get(s.id);
    if (!p) return { kind: 'new_saved_script', id: s.id, name: s.name, version_after: s.version, modified_after: s.modified };
    if (String(p.version) !== String(s.version) || String(p.modified) !== String(s.modified)) {
      return { kind: 'saved_version_changed', id: s.id, name: s.name, version_before: p.version, version_after: s.version, modified_after: s.modified };
    }
  }
  return null;
}

// Studies on the chart with a signature of their compiled Pine code (pineId, pineVersion, length and
// hash of the compiled text) — "Update on chart" keeps the id and changes the code.
const CHART_STUDIES_JS = `
  (function chartStudySignatures() {
    function unwrap(v) { return (v && typeof v === 'object' && 'v' in v) ? v.v : v; }
    try {
      var chart = window.TradingViewApi._activeChartWidgetWV.value();
      var sources = chart._chartWidget.model().model().dataSources();
      var out = [];
      for (var i = 0; i < sources.length; i++) {
        var s = sources[i];
        if (!s || typeof s.metaInfo !== 'function') continue;
        var id = null;
        try { id = s.id ? s.id() : null; } catch (e) {}
        var sig = '';
        try {
          var ip = s.inputs ? s.inputs() : null;
          if (ip) {
            var t = String(unwrap(ip.text) || '');
            var h = 0;
            for (var k = 0; k < t.length; k++) h = ((h << 5) - h + t.charCodeAt(k)) | 0;
            sig = String(unwrap(ip.pineId) || '') + '|' + String(unwrap(ip.pineVersion) || '') + '|' + t.length + '|' + h;
          }
        } catch (e) {}
        out.push({ id: id, sig: sig });
      }
      return out;
    } catch (e) { return null; }
  })()
`;

/** Studies added, removed or recompiled between two snapshots of CHART_STUDIES_JS, else null. */
export function studiesChange(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  const prev = new Map(before.map((s) => [s.id, s.sig]));
  const now = new Set(after.map((s) => s.id));
  const added = after.filter((s) => !prev.has(s.id)).map((s) => s.id);
  const removed = before.filter((s) => !now.has(s.id)).map((s) => s.id);
  const changed = after.filter((s) => prev.has(s.id) && prev.get(s.id) !== s.sig).map((s) => s.id);
  if (!added.length && !removed.length && !changed.length) return null;
  return { kind: 'chart_study_changed', added, removed, changed };
}

/** 1-based number of the first line that differs, ignoring CRLF vs LF; null when equal. */
export function firstMismatchLine(want, got) {
  const a = String(want ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = String(got ?? '').replace(/\r\n/g, '\n').split('\n');
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i + 1;
  return null;
}

// ── Pure / offline functions ──

export function analyze({ source }) {
  const lines = source.split('\n');
  const diagnostics = [];

  let isV6 = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//@version=6')) { isV6 = true; break; }
    if (trimmed.startsWith('//@version=')) break;
    if (trimmed === '' || trimmed.startsWith('//')) continue;
    break;
  }

  const arrays = new Map();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fromMatch = line.match(/(\w+)\s*=\s*array\.from\(([^)]*)\)/);
    if (fromMatch) {
      const name = fromMatch[1].trim();
      const args = fromMatch[2].trim();
      const size = args === '' ? 0 : args.split(',').length;
      arrays.set(name, { name, size, line: i + 1 });
      continue;
    }
    const newMatch = line.match(/(\w+)\s*=\s*array\.new(?:<\w+>|_\w+)\((\d+)?/);
    if (newMatch) {
      const name = newMatch[1].trim();
      const size = newMatch[2] !== undefined ? parseInt(newMatch[2], 10) : null;
      arrays.set(name, { name, size, line: i + 1 });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pattern = /array\.(get|set)\(\s*(\w+)\s*,\s*(-?\d+)/g;
    let match;
    while ((match = pattern.exec(line)) !== null) {
      const method = match[1];
      const arrName = match[2];
      const idx = parseInt(match[3], 10);
      const info = arrays.get(arrName);
      if (!info || info.size === null) continue;
      if (idx < 0 || idx >= info.size) {
        diagnostics.push({
          line: i + 1, column: match.index + 1,
          message: `array.${method}(${arrName}, ${idx}) — index ${idx} out of bounds (array size is ${info.size})`,
          severity: 'error',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const firstLastPattern = /(\w+)\.(first|last)\(\)/g;
    let match;
    while ((match = firstLastPattern.exec(line)) !== null) {
      const arrName = match[1];
      if (arrName === 'array') continue;
      const info = arrays.get(arrName);
      if (info && info.size === 0) {
        diagnostics.push({
          line: i + 1, column: match.index + 1,
          message: `${arrName}.${match[2]}() called on possibly empty array (declared with size 0)`,
          severity: 'warning',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.includes('strategy.entry') || trimmed.includes('strategy.close')) {
      let hasStrategyDecl = false;
      for (const l of lines) {
        if (l.trim().startsWith('strategy(')) { hasStrategyDecl = true; break; }
      }
      if (!hasStrategyDecl) {
        diagnostics.push({
          line: i + 1, column: 1,
          message: 'strategy.entry/close used but no strategy() declaration found — did you mean to use indicator()?',
          severity: 'error',
        });
        break;
      }
    }
  }

  if (!isV6 && source.includes('//@version=')) {
    const vMatch = source.match(/\/\/@version=(\d+)/);
    if (vMatch && parseInt(vMatch[1]) < 5) {
      diagnostics.push({
        line: 1, column: 1,
        message: `Script uses Pine v${vMatch[1]} — consider upgrading to v6 for latest features`,
        severity: 'info',
      });
    }
  }

  return {
    success: true,
    issue_count: diagnostics.length,
    diagnostics,
    note: diagnostics.length === 0 ? 'No static analysis issues found. Use pine_compile or pine_smart_compile for full server-side compilation check.' : undefined,
  };
}

export async function check({ source }) {
  const formData = new URLSearchParams();
  formData.append('source', source);

  const response = await fetch(
    'https://pine-facade.tradingview.com/pine-facade/translate_light?user_name=Guest&pine_id=00000000-0000-0000-0000-000000000000',
    {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://www.tradingview.com/',
      },
      body: formData,
    }
  );

  if (!response.ok) {
    throw new Error(`TradingView API returned ${response.status}: ${response.statusText}`);
  }

  const result = await response.json();
  const errors = [];
  const warnings = [];
  const inner = result?.result;

  if (inner) {
    if (inner.errors2 && inner.errors2.length > 0) {
      for (const e of inner.errors2) {
        errors.push({
          line: e.start?.line, column: e.start?.column,
          end_line: e.end?.line, end_column: e.end?.column,
          message: e.message,
        });
      }
    }
    if (inner.warnings2 && inner.warnings2.length > 0) {
      for (const w of inner.warnings2) {
        warnings.push({ line: w.start?.line, column: w.start?.column, message: w.message });
      }
    }
  }

  if (result.error && typeof result.error === 'string') {
    errors.push({ message: result.error });
  }

  const compiled = errors.length === 0;
  return {
    success: true,
    compiled,
    error_count: errors.length,
    warning_count: warnings.length,
    errors: errors.length > 0 ? errors : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    note: compiled ? 'Pine Script compiled successfully.' : undefined,
  };
}

// ── Functions requiring TradingView connection ──

export async function getSource() {
  const editorReady = await ensurePineEditorOpen();
  if (!editorReady) throw new Error('Could not open Pine Editor or Monaco not found in React fiber tree.');

  const source = await evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return null;
      return m.editor.getValue();
    })()
  `);

  if (source === null || source === undefined) {
    throw new Error('Monaco editor found but getValue() returned null.');
  }

  return { success: true, source, line_count: source.split('\n').length, char_count: source.length };
}

// Fork `lokal`: `lines_set` was reported without effect (WERKZEUG-FALLEN Pine). The editor value is
// read back and compared with the source (CRLF = LF); success only when it matches and the editor
// that took it is visible on screen.
export async function setSource({ source, _deps }) {
  const deps = _resolve(_deps);
  const editorReady = await ensurePineEditorOpen({ _deps });
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const escaped = JSON.stringify(source);
  const r = await deps.evaluate(`
    (function setPineSource() {
      var m = ${FIND_MONACO};
      if (!m) return { set: false };
      m.editor.setValue(${escaped});
      var dom = null;
      try { dom = m.editor.getDomNode(); } catch (e) {}
      var rect = dom ? dom.getBoundingClientRect() : null;
      return {
        set: true, value: m.editor.getValue(), pick: m.pick, count: m.count,
        visible: !!(rect && rect.width > 0 && rect.height > 0),
      };
    })()
  `);

  if (!r || !r.set) throw new Error('Monaco found but setValue() failed.');
  const mismatch = firstMismatchLine(source, r.value);
  const verified = mismatch === null && r.visible === true;
  const out = {
    success: verified, verified, lines_set: source.split('\n').length,
    editor: { pick: r.pick, count: r.count, visible: r.visible },
  };
  if (mismatch !== null) {
    out.mismatch_at_line = mismatch;
    out.lines_in_editor = String(r.value ?? '').split('\n').length;
    out.error = `Editor content differs from the source from line ${mismatch} on — setValue() did not take effect.`;
  } else if (!verified) {
    out.error = `The source went into an editor that is not visible (pick: ${r.pick}, editors: ${r.count}) — nothing changed on screen.`;
  }
  return out;
}

// Fork `lokal`: compiling never saves. TradingView shows "Add to chart" and "Save script" as icon
// buttons whose name is only in `title` — the text match found neither, and both compile paths fell
// back to the save button: on a new script that opened the save dialog, on a saved one it would have
// overwritten it (2026-12-18, live). Match text, title or aria-label; return the centre for a real click.
export const CHART_BUTTON_JS = `(function chartButton() {
  var btns = document.querySelectorAll('button, [role="button"]');
  var add = null, upd = null;
  for (var i = 0; i < btns.length; i++) {
    var b = btns[i];
    if (b.offsetParent === null) continue;
    var label = ((b.textContent || '').trim() || b.getAttribute('title') || b.getAttribute('aria-label') || '').trim();
    if (!add && /^add to chart$/i.test(label)) add = b;
    if (!upd && /^update on chart$/i.test(label)) upd = b;
  }
  var hit = add || upd;
  if (!hit) return null;
  var r = hit.getBoundingClientRect();
  return { label: add ? 'Add to chart' : 'Update on chart', x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`;

async function clickChartButton(deps) {
  const hit = await deps.evaluate(CHART_BUTTON_JS);
  if (!hit) return null;
  const c = await deps.getClient();
  await clickAt(c, hit.x, hit.y);
  return hit.label;
}

export async function compile({ _deps } = {}) {
  const deps = _resolve(_deps);
  const { getClient, sleep } = deps;
  const editorReady = await ensurePineEditorOpen({ _deps });
  if (!editorReady) throw new Error('Could not open Pine Editor.');
  const focus = await focusEditor({ _deps });

  const clicked = await clickChartButton(deps);

  if (!clicked) {
    // Fork `lokal`: the shortcut fallback only with the focus in the editor (see NO_FOCUS_ERROR).
    if (!focus.focused) return { success: false, button_clicked: null, focus: focus.method, error: NO_FOCUS_ERROR };
    const mod = await shortcutModifier(deps);
    const c = await getClient();
    await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: mod.bits, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter' });
  }

  await sleep(2000);
  return { success: true, button_clicked: clicked || 'keyboard_shortcut', source: 'dom_fallback', focus: focus.focused ? focus.method : null };
}

export async function getErrors() {
  const editorReady = await ensurePineEditorOpen();
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const errors = await evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return [];
      var model = m.editor.getModel();
      if (!model) return [];
      var markers = m.env.editor.getModelMarkers({ resource: model.uri });
      return markers.map(function(mk) {
        return { line: mk.startLineNumber, column: mk.startColumn, message: mk.message, severity: mk.severity };
      });
    })()
  `);

  return {
    success: true,
    has_errors: errors?.length > 0,
    error_count: errors?.length || 0,
    errors: errors || [],
  };
}

// Fork `lokal`: `Ctrl+S_dispatched` was reported without effect (WERKZEUG-FALLEN Pine). The editor
// gets the focus first, the shortcut follows the platform, and success needs evidence: a saved
// script that is new or carries another version/modified in pine-facade's list (the same source as
// pine_list_scripts). The list lags the save by a few seconds, so it is polled.
const SAVE_EVIDENCE_POLLS = 10;

export async function save({ _deps } = {}) {
  const deps = _resolve(_deps);
  const { evaluate, getClient, sleep } = deps;
  const editorReady = await ensurePineEditorOpen({ _deps });
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const before = await savedScripts(deps);
  const focus = await focusEditor({ _deps });
  if (!focus.focused) return { success: false, saved: false, verified: false, focus: null, error: NO_FOCUS_ERROR };

  const mod = await shortcutModifier(deps);
  const c = await getClient();
  await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: mod.bits, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
  await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 's', code: 'KeyS' });
  await sleep(800);

  // Handle "Save Script" name dialog that appears for new/unsaved scripts
  const dialogHandled = await evaluate(`
    (function saveDialog() {
      var saveBtn = null;
      var btns = document.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var text = btns[i].textContent.trim();
        if (text === 'Save' && btns[i].offsetParent !== null) {
          // Check if it's in a dialog (not the Pine Editor save button)
          var parent = btns[i].closest('[class*="dialog"], [class*="modal"], [class*="popup"], [role="dialog"]');
          if (parent) { saveBtn = btns[i]; break; }
        }
      }
      if (saveBtn) { saveBtn.click(); return true; }
      return false;
    })()
  `);

  if (dialogHandled) await sleep(500);

  const base = { action: dialogHandled ? 'saved_with_dialog' : `${mod.name}+S_dispatched`, focus: focus.method };
  if (!before) {
    return { success: false, saved: 'unverified', verified: false, ...base, error: 'Shortcut sent, but the saved-scripts list was unavailable — no evidence of a save. Check the editor footer (capture_screenshot).' };
  }
  for (let i = 0; i < SAVE_EVIDENCE_POLLS; i++) {
    const change = savedChange(before, await savedScripts(deps));
    if (change) return { success: true, saved: true, verified: true, ...base, evidence: change };
    await sleep(1000);
  }
  return {
    success: false, saved: 'unverified', verified: false, ...base,
    error: `Shortcut sent, but no saved script changed version within ${SAVE_EVIDENCE_POLLS} s — either nothing was saved or the content equalled the saved version. Check the editor footer (capture_screenshot).`,
  };
}

export async function getConsole() {
  const editorReady = await ensurePineEditorOpen();
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const entries = await evaluate(`
    (function() {
      var results = [];
      var rows = document.querySelectorAll('[class*="consoleRow"], [class*="log-"], [class*="consoleLine"]');
      if (rows.length === 0) {
        var bottomArea = document.querySelector('[class*="layout__area--bottom"]')
          || document.querySelector('[class*="bottom-widgetbar-content"]');
        if (bottomArea) {
          rows = bottomArea.querySelectorAll('[class*="message"], [class*="log"], [class*="console"]');
        }
      }
      if (rows.length === 0) {
        var pinePanel = document.querySelector('.pine-editor-container')
          || document.querySelector('[class*="pine-editor"]')
          || document.querySelector('[class*="layout__area--bottom"]');
        if (pinePanel) {
          var allSpans = pinePanel.querySelectorAll('span, div');
          for (var s = 0; s < allSpans.length; s++) {
            var txt = allSpans[s].textContent.trim();
            if (/^\\d{2}:\\d{2}:\\d{2}/.test(txt) || /error|warning|info/i.test(allSpans[s].className)) {
              rows = Array.from(rows || []);
              rows.push(allSpans[s]);
            }
          }
        }
      }
      for (var i = 0; i < rows.length; i++) {
        var text = rows[i].textContent.trim();
        if (!text) continue;
        var ts = null;
        var tsMatch = text.match(/^(\\d{4}-\\d{2}-\\d{2}\\s+)?\\d{2}:\\d{2}:\\d{2}/);
        if (tsMatch) ts = tsMatch[0];
        var type = 'info';
        var cls = rows[i].className || '';
        if (/error/i.test(cls) || /error/i.test(text.substring(0, 30))) type = 'error';
        else if (/compil/i.test(text.substring(0, 40))) type = 'compile';
        else if (/warn/i.test(cls)) type = 'warning';
        results.push({ timestamp: ts, type: type, message: text });
      }
      return results;
    })()
  `);

  return { success: true, entries: entries || [], entry_count: entries?.length || 0 };
}

// Fork `lokal`: `has_errors: false` was reported without effect (WERKZEUG-FALLEN Pine) — the
// absence of error markers proves nothing. The editor gets the focus first; success needs evidence:
// a study on the chart added, removed or recompiled, or a saved version changed (the "Pine Save"
// path). Without it: verified false, success false.
const COMPILE_EVIDENCE_POLLS = 8;

export async function smartCompile({ _deps } = {}) {
  const deps = _resolve(_deps);
  const { evaluate, getClient, sleep } = deps;
  const editorReady = await ensurePineEditorOpen({ _deps });
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const studiesBefore = await evaluate(CHART_STUDIES_JS);
  const savedBefore = await savedScripts(deps);
  const focus = await focusEditor({ _deps });

  const buttonClicked = await clickChartButton(deps);

  if (!buttonClicked) {
    if (!focus.focused) {
      return { success: false, verified: false, button_clicked: null, focus: null, has_errors: null, errors: [], study_added: null, error: NO_FOCUS_ERROR };
    }
    const mod = await shortcutModifier(deps);
    const c = await getClient();
    await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: mod.bits, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter' });
  }

  await sleep(2500);

  let studiesAfter = null;
  let evidence = null;
  for (let i = 0; i <= COMPILE_EVIDENCE_POLLS; i++) {
    if (i > 0) await sleep(1000);
    studiesAfter = await evaluate(CHART_STUDIES_JS);
    evidence = studiesChange(studiesBefore, studiesAfter);
    if (!evidence && savedBefore) evidence = savedChange(savedBefore, await savedScripts(deps));
    if (evidence) break;
  }

  const errors = await evaluate(`
    (function compileMarkers() {
      var m = ${FIND_MONACO};
      if (!m) return [];
      var model = m.editor.getModel();
      if (!model) return [];
      var markers = m.env.editor.getModelMarkers({ resource: model.uri });
      return markers.map(function(mk) {
        return { line: mk.startLineNumber, column: mk.startColumn, message: mk.message, severity: mk.severity };
      });
    })()
  `);

  const studyAdded = (Array.isArray(studiesBefore) && Array.isArray(studiesAfter)) ? studiesAfter.length > studiesBefore.length : null;
  const hasErrors = errors?.length > 0;
  const verified = !!evidence;

  return {
    success: verified,
    verified,
    button_clicked: buttonClicked || 'keyboard_shortcut',
    focus: focus.focused ? focus.method : null,
    has_errors: hasErrors,
    errors: errors || [],
    study_added: studyAdded,
    ...(evidence && { evidence }),
    ...(!verified && {
      error: hasErrors
        ? 'Compile errors — no study on the chart changed and no saved version changed.'
        : 'No evidence the compile took effect: no study on the chart changed and no saved version changed (an unchanged source changes nothing either). Check with capture_screenshot.',
    }),
  };
}

export async function newScript({ type }) {
  const editorReady = await ensurePineEditorOpen();
  if (!editorReady) throw new Error('Could not open Pine Editor.');

  const typeMap = { indicator: 'indicator', strategy: 'strategy', library: 'library' };
  const templates = {
    indicator: '//@version=6\nindicator("My script")\nplot(close)',
    strategy: '//@version=6\nstrategy("My strategy", overlay=true)\n',
    library: '//@version=6\n// @description TODO: add library description here\nlibrary("MyLibrary")\n',
  };

  const template = templates[type] || templates.indicator;

  // Simply set the source to a new template — this is the most reliable approach
  const escaped = JSON.stringify(template);
  const set = await evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return false;
      m.editor.setValue(${escaped});
      return true;
    })()
  `);

  if (!set) throw new Error('Monaco editor not found. Ensure Pine Editor is open.');

  return { success: true, type, action: 'new_script_created', template: typeMap[type] };
}

export async function openScript({ name, _deps }) {
  const deps = _resolve(_deps);
  // Fork `lokal`: with the editor closed this reported "Could not open Pine Editor" although the panel
  // had opened (WERKZEUG-FALLEN Pine). The state is measured (textarea.inputarea) and reported.
  const ed = await openPineEditor({ _deps });
  if (!ed.ready) {
    return {
      success: false, source: 'internal_api', editor_open: ed.open, monaco_found: ed.monaco, opened_by: ed.method,
      error: ed.open
        ? 'Pine Editor panel is open, but its Monaco editor was not found — script not loaded.'
        : 'Pine Editor panel did not open — script not loaded.',
    };
  }

  const escapedName = JSON.stringify(name.toLowerCase());

  const result = await deps.evaluateAsync(`
    (function() {
      var target = ${escapedName};
      return fetch('https://pine-facade.tradingview.com/pine-facade/list/?filter=saved', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(scripts) {
          if (!Array.isArray(scripts)) return {error: 'pine-facade returned unexpected data'};
          var match = null;
          for (var i = 0; i < scripts.length; i++) {
            var sn = (scripts[i].scriptName || '').toLowerCase();
            var st = (scripts[i].scriptTitle || '').toLowerCase();
            if (sn === target || st === target) { match = scripts[i]; break; }
          }
          if (!match) {
            for (var j = 0; j < scripts.length; j++) {
              var sn2 = (scripts[j].scriptName || '').toLowerCase();
              var st2 = (scripts[j].scriptTitle || '').toLowerCase();
              if (sn2.indexOf(target) !== -1 || st2.indexOf(target) !== -1) { match = scripts[j]; break; }
            }
          }
          if (!match) return {error: 'Script "' + target + '" not found. Use pine_list_scripts to see available scripts.'};

          var id = match.scriptIdPart;
          var ver = match.version || 1;
          return fetch('https://pine-facade.tradingview.com/pine-facade/get/' + id + '/' + ver, { credentials: 'include' })
            .then(function(r2) { return r2.json(); })
            .then(function(data) {
              var source = data.source || '';
              if (!source) return {error: 'Script source is empty', name: match.scriptName || match.scriptTitle};
              var m = ${FIND_MONACO};
              if (m) {
                m.editor.setValue(source);
                return {success: true, name: match.scriptName || match.scriptTitle, id: id, lines: source.split('\\n').length};
              }
              return {error: 'Monaco editor not found to inject source', name: match.scriptName || match.scriptTitle};
            });
        })
        .catch(function(e) { return {error: e.message}; });
    })()
  `);

  if (result?.error) {
    throw new Error(result.error);
  }

  return {
    success: true, name: result.name, script_id: result.id, lines: result.lines, source: 'internal_api', opened: true,
    editor_was_open: ed.was_open, ...(!ed.was_open && { opened_by: ed.method }),
  };
}

export async function listScripts({ _deps } = {}) {
  const scripts = await (_deps?.evaluateAsync || evaluateAsync)(`
    fetch('https://pine-facade.tradingview.com/pine-facade/list/?filter=saved', { credentials: 'include' })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (!Array.isArray(data)) return {scripts: [], error: 'Unexpected response from pine-facade'};
        return {
          scripts: data.map(function(s) {
            return {
              id: s.scriptIdPart || null,
              name: s.scriptName || s.scriptTitle || 'Untitled',
              title: s.scriptTitle || null,
              version: s.version || null,
              modified: s.modified || null,
            };
          })
        };
      })
      .catch(function(e) { return {scripts: [], error: e.message}; })
  `);

  return {
    success: true,
    scripts: scripts?.scripts || [],
    count: scripts?.scripts?.length || 0,
    source: 'internal_api',
    error: scripts?.error,
  };
}
