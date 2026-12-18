/**
 * Core drawing logic.
 */
import { evaluate as _evaluate, getChartApi as _getChartApi, safeString, requireFinite } from '../connection.js';

function _resolve(deps) {
  return { evaluate: deps?.evaluate || _evaluate, getChartApi: deps?.getChartApi || _getChartApi };
}

// Fork `lokal`: the chart is shared with the user — the symbol can change between two calls.
// An expected symbol matches the full name, or only the ticker when no exchange is given.
export function sameSymbol(actual, expected) {
  const norm = (s) => String(s || '').trim().toUpperCase();
  const a = norm(actual), e = norm(expected);
  if (!e) return true;
  if (a === e) return true;
  return !e.includes(':') && a.split(':').pop() === e;
}

// Keys of the requested overrides that the stored drawing does not carry — TradingView drops
// unknown keys silently (borderColor on a line, textColor instead of textcolor).
export function missingOverrideKeys(overrides, props) {
  if (!props || typeof props !== 'object') return [];
  return Object.keys(overrides || {}).filter((key) => {
    let node = props;
    for (const part of key.split('.')) {
      if (node == null || typeof node !== 'object' || !(part in node)) return true;
      node = node[part];
    }
    return false;
  });
}

// A point moved by TradingView: a time on shapes where time matters (not horizontal_line), or a price.
export function snappedPoints(shape, requested, stored) {
  if (!Array.isArray(stored) || !stored.length) return false;
  return requested.some((p, i) => {
    const q = stored[i];
    if (!q) return false;
    const priceMoved = Math.abs(Number(q.price) - Number(p.price)) > Math.max(1e-9, Math.abs(Number(p.price)) * 1e-9);
    const timeMoved = shape !== 'horizontal_line' && Number(q.time) !== Number(p.time);
    return priceMoved || timeMoved;
  });
}

export async function drawShape({ shape, point, point2, overrides: overridesRaw, text, expected_symbol, _deps }) {
  const { evaluate, getChartApi } = _resolve(_deps);
  const overrides = overridesRaw ? (typeof overridesRaw === 'string' ? JSON.parse(overridesRaw) : overridesRaw) : {};
  const apiPath = await getChartApi();
  const overridesStr = JSON.stringify(overrides || {});
  const textStr = text ? JSON.stringify(text) : '""';

  const p1time = requireFinite(point.time, 'point.time');
  const p1price = requireFinite(point.price, 'point.price');

  const symbol = await evaluate(`${apiPath}.symbol()`);
  if (expected_symbol && !sameSymbol(symbol, expected_symbol)) {
    return { success: false, shape, symbol, error: `Chart shows ${symbol}, not ${expected_symbol} — nothing drawn.` };
  }

  const before = await evaluate(`${apiPath}.getAllShapes().map(function(s) { return s.id; })`);

  // createShape/createMultipointShape return the id or a Promise of it — await either.
  let call;
  if (point2) {
    const p2time = requireFinite(point2.time, 'point2.time');
    const p2price = requireFinite(point2.price, 'point2.price');
    call = `${apiPath}.createMultipointShape(
        [{ time: ${p1time}, price: ${p1price} }, { time: ${p2time}, price: ${p2price} }],
        { shape: ${safeString(shape)}, overrides: ${overridesStr}, text: ${textStr} }
      )`;
  } else {
    call = `${apiPath}.createShape(
        { time: ${p1time}, price: ${p1price} },
        { shape: ${safeString(shape)}, overrides: ${overridesStr}, text: ${textStr} }
      )`;
  }
  let newId = await evaluate(`Promise.resolve(${call}).then(function(id) { return id == null ? null : String(id); })`, { awaitPromise: true });

  if (!newId) {
    await new Promise(r => setTimeout(r, 200));
    const after = await evaluate(`${apiPath}.getAllShapes().map(function(s) { return s.id; })`);
    newId = (after || []).find(id => !(before || []).includes(id)) || null;
  }
  if (!newId) {
    return { success: false, shape, symbol, entity_id: null, error: 'TradingView returned no drawing — nothing was created (check shape name and points).' };
  }

  const stored = await evaluate(`
    (function() {
      try {
        var s = ${apiPath}.getShapeById(${safeString(newId)});
        var props = null, points = null;
        try { props = s.getProperties(); } catch (e) { props = null; }
        try { points = s.getPoints(); } catch (e) { points = null; }
        return { props: props, points: points, visible: typeof s.isVisible === 'function' ? s.isVisible() : null };
      } catch (e) { return { error: e.message }; }
    })()
  `);
  const ignored = missingOverrideKeys(overrides, stored && stored.props);
  const requested = point2 ? [point, point2] : [point];
  const moved = snappedPoints(shape, requested, stored && stored.points);
  return {
    success: true, shape, entity_id: newId, symbol,
    ...(moved && { snapped: true, points_requested: requested, points_stored: stored.points, snap_note: 'TradingView moved a point — to the bar grid, the edge of the loaded series or the visible window. getPoints() can also snap on read-back; check on a resolution with the target bar loaded.' }),
    ...(stored && stored.visible != null && { visible: stored.visible }),
    ...(ignored.length && { overrides_ignored: ignored, warning: 'TradingView did not store these override keys — check spelling and the shape\'s property names.' }),
  };
}

export async function listDrawings({ detail = false } = {}) {
  const apiPath = await _getChartApi();
  // Fork `lokal`: with detail, points and visibility per drawing — what a caller otherwise rebuilt
  // with its own dataSources() chain and counted wrong.
  const shapes = await _evaluate(`
    (function() {
      var api = ${apiPath};
      var all = api.getAllShapes();
      return { symbol: api.symbol(), shapes: all.map(function(s) {
        var o = { id: s.id, name: s.name };
        if (${detail ? 'true' : 'false'}) {
          try { var sh = api.getShapeById(s.id); o.points = sh.getPoints(); o.visible = typeof sh.isVisible === 'function' ? sh.isVisible() : null; } catch (e) { o.detail_error = e.message; }
        }
        return o;
      }) };
    })()
  `);
  const list = (shapes && shapes.shapes) || [];
  return { success: true, symbol: shapes && shapes.symbol, count: list.length, shapes: list };
}

export async function getProperties({ entity_id }) {
  const apiPath = await _getChartApi();
  const result = await _evaluate(`
    (function() {
      var api = ${apiPath};
      var eid = ${safeString(entity_id)};
      var props = { entity_id: eid };
      var shape = api.getShapeById(eid);
      if (!shape) return { error: 'Shape not found: ' + eid };
      var methods = [];
      try { for (var key in shape) { if (typeof shape[key] === 'function') methods.push(key); } props.available_methods = methods; } catch(e) {}
      try { var pts = shape.getPoints(); if (pts) props.points = pts; } catch(e) { props.points_error = e.message; }
      try { var ovr = shape.getProperties(); if (ovr) props.properties = ovr; } catch(e) {
        try { var ovr2 = shape.properties(); if (ovr2) props.properties = ovr2; } catch(e2) { props.properties_error = e2.message; }
      }
      try { props.visible = shape.isVisible(); } catch(e) {}
      try { props.locked = shape.isLocked(); } catch(e) {}
      try { props.selectable = shape.isSelectionEnabled(); } catch(e) {}
      try {
        var all = api.getAllShapes();
        for (var i = 0; i < all.length; i++) { if (all[i].id === eid) { props.name = all[i].name; break; } }
      } catch(e) {}
      return props;
    })()
  `);
  if (result?.error) throw new Error(result.error);
  return { success: true, ...result };
}

export async function removeOne({ entity_id, expected_symbol }) {
  const apiPath = await _getChartApi();
  if (expected_symbol) {
    const symbol = await _evaluate(`${apiPath}.symbol()`);
    if (!sameSymbol(symbol, expected_symbol)) {
      return { success: false, entity_id, symbol, error: `Chart shows ${symbol}, not ${expected_symbol} — nothing removed.` };
    }
  }
  const result = await _evaluate(`
    (function() {
      var api = ${apiPath};
      var eid = ${safeString(entity_id)};
      var before = api.getAllShapes();
      var found = false;
      for (var i = 0; i < before.length; i++) { if (before[i].id === eid) { found = true; break; } }
      if (!found) return { removed: false, error: 'Shape not found: ' + eid, available: before.map(function(s) { return s.id; }) };
      api.removeEntity(eid);
      var after = api.getAllShapes();
      var stillExists = false;
      for (var j = 0; j < after.length; j++) { if (after[j].id === eid) { stillExists = true; break; } }
      return { removed: !stillExists, entity_id: eid, remaining_shapes: after.length };
    })()
  `);
  if (result?.error) throw new Error(result.error);
  return { success: true, entity_id: result?.entity_id, removed: result?.removed, remaining_shapes: result?.remaining_shapes };
}

export async function clearAll() {
  const apiPath = await _getChartApi();
  await _evaluate(`${apiPath}.removeAllShapes()`);
  return { success: true, action: 'all_shapes_removed' };
}
