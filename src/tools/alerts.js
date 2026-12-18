import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/alerts.js';

export function registerAlertTools(server) {
  server.tool('alert_create', 'Create a price alert on the current chart symbol via TradingView\'s alert API', {
    condition: z.string().describe('Alert condition: "crossing", "greater_than", or "less_than"'),
    price: z.coerce.number().describe('Price level for the alert'),
    message: z.string().optional().describe('Alert message'),
  }, async ({ condition, price, message }) => {
    try { return jsonResult(await core.create({ condition, price, message })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('alert_list', 'List alerts with name, state and fire times. The condition payload (~880 chars each) only with verbose', {
    verbose: z.coerce.boolean().optional().describe('Include the full condition payload (Carrier inputs etc.) — large on a full account'),
    symbol: z.string().optional().describe('Only alerts on this symbol (EXCHANGE:TICKER, or the ticker alone)'),
  }, async ({ verbose, symbol }) => {
    try { return jsonResult(await core.list({ verbose, symbol })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('alert_delete', 'Delete one alert by id (from alert_list). Deleting all alerts at once is disabled in this fork.', {
    alert_id: z.coerce.number().describe('Alert id to delete (from alert_list)'),
  }, async ({ alert_id }) => {
    try { return jsonResult(await core.deleteAlerts({ alert_id })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
