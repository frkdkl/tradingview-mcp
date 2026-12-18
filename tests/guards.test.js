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

// ── alert_list / alert_delete: slim list, fire time kept on delete ─────────
import { list as listAlerts } from '../src/core/alerts.js';

function alertDeps(alerts) {
  const calls = [];
  return {
    calls,
    _deps: {
      evaluateAsync: async (expr) => { calls.push(expr); return { alerts: alerts.map((a) => ({ ...a, ...(expr.includes('if (true)') && { condition: { big: true } }) })) }; },
      evaluate: async (expr) => { calls.push(expr); return { ok: true, status: 200 }; },
    },
  };
}
const A = [
  { alert_id: 1, name: 'USDJPY-INV-001', symbol: 'OANDA:USDJPY', active: true, last_fired: '2026-12-01T10:00:00Z', last_fire_bar_time: 1 },
  { alert_id: 2, name: 'CHFJPY-INV-DN-001', symbol: 'OANDA:CHFJPY', active: false, last_fired: null },
];

describe('alert_list — fork changes', () => {
  it('leaves the condition out unless verbose', async () => {
    const r = await listAlerts({ _deps: alertDeps(A)._deps });
    assert.equal(r.alert_count, 2);
    assert.equal('condition' in r.alerts[0], false);
    const v = await listAlerts({ verbose: true, _deps: alertDeps(A)._deps });
    assert.deepEqual(v.alerts[0].condition, { big: true });
  });
  it('filters by symbol, full or ticker', async () => {
    assert.equal((await listAlerts({ symbol: 'OANDA:CHFJPY', _deps: alertDeps(A)._deps })).alert_count, 1);
    assert.equal((await listAlerts({ symbol: 'usdjpy', _deps: alertDeps(A)._deps })).alerts[0].alert_id, 1);
  });
});

describe('alert_delete — fire time survives', () => {
  it('returns what the alert was before deleting it', async () => {
    const d = alertDeps(A);
    const r = await deleteAlerts({ alert_id: 1, _deps: d._deps });
    assert.equal(r.success, true);
    assert.equal(r.deleted[0].name, 'USDJPY-INV-001');
    assert.equal(r.deleted[0].last_fired, '2026-12-01T10:00:00Z');
    assert.ok(d.calls.some((c) => c.includes('delete_alerts')));
  });
});

// ── times without a zone are UTC (the vault's convention) ───────────────────
import { parseUtc } from '../src/utc.js';
describe('parseUtc', () => {
  it('reads a date-time without zone as UTC', () => {
    assert.equal(parseUtc('2026-07-21T01:00'), Date.UTC(2026, 6, 21, 1, 0));
    assert.equal(parseUtc('2026-07-21 01:00:30'), Date.UTC(2026, 6, 21, 1, 0, 30));
  });
  it('keeps explicit zones and date-only strings', () => {
    assert.equal(parseUtc('2026-07-21T01:00+02:00'), Date.UTC(2026, 6, 20, 23, 0));
    assert.equal(parseUtc('2026-07-21'), Date.UTC(2026, 6, 21));
  });
  it('takes unix seconds and milliseconds', () => {
    assert.equal(parseUtc('1797616800'), 1797616800000);
    assert.equal(parseUtc('1797616800000'), 1797616800000);
  });
});

// ── draw_shape: moved points are reported ───────────────────────────────────
import { snappedPoints } from '../src/core/drawing.js';
describe('snappedPoints', () => {
  it('ignores the time of a horizontal line', () => {
    assert.equal(snappedPoints('horizontal_line', [{ time: 1, price: 2 }], [{ time: 9, price: 2 }]), false);
  });
  it('flags a moved time on a rectangle and a moved price anywhere', () => {
    assert.equal(snappedPoints('rectangle', [{ time: 1, price: 2 }, { time: 5, price: 3 }], [{ time: 1, price: 2 }, { time: 4, price: 3 }]), true);
    assert.equal(snappedPoints('horizontal_line', [{ time: 1, price: 2 }], [{ time: 1, price: 2.5 }]), true);
  });
  it('stays quiet without stored points', () => {
    assert.equal(snappedPoints('rectangle', [{ time: 1, price: 2 }], null), false);
  });
});
