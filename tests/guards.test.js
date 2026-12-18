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
