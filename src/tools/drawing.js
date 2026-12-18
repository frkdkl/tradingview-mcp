import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/drawing.js';

export function registerDrawingTools(server) {
  server.tool('draw_shape', 'Draw a shape/line on the chart', {
    shape: z.string().describe('Shape type: horizontal_line, vertical_line, trend_line, rectangle, text, long_position, short_position (stop and target via overrides stopLevel/profitLevel in ticks)'),
    point: z.object({ time: z.coerce.number(), price: z.coerce.number() }).describe('{ time: unix_timestamp, price: number }'),
    point2: z.object({ time: z.coerce.number(), price: z.coerce.number() }).optional().describe('Second point for two-point shapes (trend_line, rectangle)'),
    overrides: z.string().optional().describe('JSON string of style overrides (e.g., \'{"linecolor": "#ff0000", "linewidth": 2}\')'),
    text: z.string().optional().describe('Text content for text shapes'),
    expected_symbol: z.string().optional().describe('Refuse to draw unless the chart shows this symbol (e.g. OANDA:USDJPY) — the chart is shared'),
  }, async ({ shape, point, point2, overrides, text, expected_symbol }) => {
    try { return jsonResult(await core.drawShape({ shape, point, point2, overrides, text, expected_symbol })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('draw_list', 'List the drawings of the chart\'s active symbol (the symbol is named in the result)', {
    detail: z.coerce.boolean().optional().describe('Also return points and visibility per drawing'),
  }, async ({ detail }) => {
    try { return jsonResult(await core.listDrawings({ detail })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('draw_clear', 'Remove all drawings from the chart', {}, async () => {
    try { return jsonResult(await core.clearAll()); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('draw_remove_one', 'Remove a specific drawing by entity ID', {
    entity_id: z.string().describe('Entity ID of the drawing to remove (from draw_list)'),
    expected_symbol: z.string().optional().describe('Refuse to remove unless the chart shows this symbol — the chart is shared'),
  }, async ({ entity_id, expected_symbol }) => {
    try { return jsonResult(await core.removeOne({ entity_id, expected_symbol })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });

  server.tool('draw_get_properties', 'Get properties and points of a specific drawing', {
    entity_id: z.string().describe('Entity ID of the drawing (from draw_list)'),
  }, async ({ entity_id }) => {
    try { return jsonResult(await core.getProperties({ entity_id })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
