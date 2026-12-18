/**
 * Guards of the fork `lokal`: tools that could destroy the user's work in one call are refused.
 * Each test proves the refusal happens before any call to TradingView.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deleteAlerts } from '../src/core/alerts.js';

describe('alert_delete — no mass deletion', () => {
  it('refuses delete_all before touching TradingView', async () => {
    const r = await deleteAlerts({ delete_all: true });
    assert.equal(r.success, false);
    assert.match(r.error, /disabled/);
  });

  it('refuses a call without an id', async () => {
    const r = await deleteAlerts({});
    assert.equal(r.success, false);
    assert.match(r.error, /alert_id/);
  });
});

// ── draw_shape: shared chart, silent drops, missing ids ────────────────────
import { drawShape, sameSymbol, missingOverrideKeys } from '../src/core/drawing.js';

function drawDeps({ symbol = 'OANDA:USDJPY', createdId = 'abc123', props = { linecolor: '#fff', linewidth: 1 } } = {}) {
  const calls = [];
  const evaluate = async (expr) => {
    calls.push(expr);
    if (expr.endsWith('.symbol()')) return symbol;
    if (expr.includes('getAllShapes')) return [];
    if (expr.includes('Promise.resolve(')) return createdId;
    if (expr.includes('getShapeById')) return { props, visible: true };
    return undefined;
  };
  return { calls, _deps: { evaluate, getChartApi: async () => 'window.__api' } };
}

describe('draw_shape — fork guards', () => {
  it('refuses when the chart shows another symbol, before creating anything', async () => {
    const d = drawDeps({ symbol: 'OANDA:EURUSD' });
    const r = await drawShape({ shape: 'horizontal_line', point: { time: 1, price: 1 }, expected_symbol: 'OANDA:USDJPY', _deps: d._deps });
    assert.equal(r.success, false);
    assert.equal(d.calls.some((c) => c.includes('createShape')), false);
  });

  it('reports failure when TradingView returns no id', async () => {
    const d = drawDeps({ createdId: null });
    const r = await drawShape({ shape: 'nonsense', point: { time: 1, price: 1 }, _deps: d._deps });
    assert.equal(r.success, false);
    assert.equal(r.entity_id, null);
  });

  it('names override keys TradingView did not store', async () => {
    const d = drawDeps({ props: { linecolor: '#fff', textcolor: '#000' } });
    const r = await drawShape({ shape: 'horizontal_line', point: { time: 1, price: 1 }, overrides: '{"linecolor":"#f00","textColor":"#0f0","borderWidth":2}', _deps: d._deps });
    assert.equal(r.success, true);
    assert.deepEqual(r.overrides_ignored, ['textColor', 'borderWidth']);
  });

  it('passes the symbol back and omits overrides_ignored when all keys were stored', async () => {
    const d = drawDeps();
    const r = await drawShape({ shape: 'horizontal_line', point: { time: 1, price: 1 }, overrides: '{"linecolor":"#f00"}', _deps: d._deps });
    assert.equal(r.symbol, 'OANDA:USDJPY');
    assert.equal(r.entity_id, 'abc123');
    assert.equal('overrides_ignored' in r, false);
  });
});

describe('sameSymbol / missingOverrideKeys', () => {
  it('matches the full name, or the ticker when no exchange is given', () => {
    assert.equal(sameSymbol('OANDA:USDJPY', 'OANDA:USDJPY'), true);
    assert.equal(sameSymbol('OANDA:USDJPY', 'usdjpy'), true);
    assert.equal(sameSymbol('FX:USDJPY', 'OANDA:USDJPY'), false);
  });
  it('walks dotted keys', () => {
    assert.deepEqual(missingOverrideKeys({ 'intervalsVisibilities.minutes': true, 'a.b': 1 }, { intervalsVisibilities: { minutes: true } }), ['a.b']);
  });
});
