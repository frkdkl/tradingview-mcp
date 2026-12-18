/**
 * Core alert logic.
 *
 * Alerts are created / listed / deleted through TradingView's pricealerts REST API
 * (https://pricealerts.tradingview.com) using the desktop app's authenticated session.
 * Requests are sent as text/plain so the browser does not issue a CORS preflight that
 * the endpoint rejects. The create/delete bodies must be wrapped in a `payload` object.
 */
import { evaluate, evaluateAsync, safeString, requireFinite } from '../connection.js';

// Map the tool's friendly condition names to TradingView's alert condition types.
const CONDITION_TYPE_MAP = {
  crossing: 'cross', cross: 'cross',
  greater_than: 'greater', greater: 'greater', above: 'greater', '>': 'greater',
  less_than: 'less', less: 'less', below: 'less', '<': 'less',
};

export async function create({ condition, price, message }) {
  const p = requireFinite(price, 'price');
  const condType = CONDITION_TYPE_MAP[String(condition || 'crossing').trim().toLowerCase()] || 'cross';

  return evaluate(`
    (function() {
      try {
        var ms = window.TradingViewApi._activeChartWidgetWV.value()._chartWidget.model().mainSeries();
        var sym = (ms.proSymbol && ms.proSymbol()) || (ms.symbol && ms.symbol());
        if (!sym) return { success: false, error: 'Could not read current chart symbol from TradingView' };
        var price = ${JSON.stringify(p)};
        var condType = ${safeString(condType)};
        var msg = ${safeString(message || '')};
        if (!msg) {
          var verb = condType === 'greater' ? 'above' : (condType === 'less' ? 'below' : 'crossing');
          msg = sym.split(':').pop() + ' ' + verb + ' ' + price;
        }
        var cond = { type: condType, frequency: 'on_first_fire', series: [{ type: 'barset' }, { type: 'value', value: price }], resolution: '1' };
        var payload = {
          conditions: [cond],
          symbol: '={"symbol":"' + sym + '"}',
          resolution: '1',
          message: msg,
          sound_file: 'alert/fired', sound_duration: 0,
          popup: true, auto_deactivate: true,
          email: false, sms_over_email: false, mobile_push: true,
          web_hook: null, name: null,
          expiration: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
          active: true, ignore_warnings: true
        };
        var x = new XMLHttpRequest();
        x.open('POST', 'https://pricealerts.tradingview.com/create_alert', false);
        x.withCredentials = true;
        x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.send(JSON.stringify({ payload: payload }));
        var data = {};
        try { data = JSON.parse(x.responseText); } catch (e) {}
        if (data.s === 'ok') {
          return { success: true, source: 'internal_api', symbol: sym, price: price, condition: condType, message: msg, alert_id: (data.r && data.r.alert_id) || null };
        }
        return { success: false, source: 'internal_api', error: (data.err && data.err.code) || data.errmsg || ('HTTP ' + x.status), response: (x.responseText || '').slice(0, 200) };
      } catch (e) {
        return { success: false, source: 'internal_api', error: e.message };
      }
    })()
  `);
}

// Fork `lokal`: the condition payload is ~880 characters per alert — a full account overflowed the
// tool output. It comes only with verbose; a symbol filter narrows the list. The fields the REST route
// has and the old mapping dropped (name, last_stop_reason, last_error, …) are passed through.
export async function list({ verbose = false, symbol, _deps } = {}) {
  const evalAsync = _deps?.evaluateAsync || evaluateAsync;
  const result = await evalAsync(`
    fetch('https://pricealerts.tradingview.com/list_alerts', { credentials: 'include' })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (data.s !== 'ok' || !Array.isArray(data.r)) return { alerts: [], error: data.errmsg || 'Unexpected response' };
        return {
          alerts: data.r.map(function(a) {
            var sym = '';
            try { sym = JSON.parse(a.symbol.replace(/^=/, '')).symbol || a.symbol; } catch(e) { sym = a.symbol; }
            var o = {
              alert_id: a.alert_id,
              name: a.name,
              symbol: sym,
              type: a.type,
              message: a.message,
              active: a.active,
              resolution: a.resolution,
              created: a.create_time,
              last_fired: a.last_fire_time,
              last_fire_bar_time: a.last_fire_bar_time,
              expiration: a.expiration,
              expiration_policy: a.expiration_policy,
              auto_deactivate: a.auto_deactivate,
              last_stop_reason: a.last_stop_reason,
              last_error: a.last_error,
              frequency: a.frequency,
              cross_interval: a.cross_interval,
            };
            if (${verbose ? 'true' : 'false'}) o.condition = a.condition;
            return o;
          })
        };
      })
      .catch(function(e) { return { alerts: [], error: e.message }; })
  `);
  let alerts = result?.alerts || [];
  if (symbol) {
    const want = String(symbol).toUpperCase();
    alerts = alerts.filter((a) => {
      const s = String(a.symbol || '').toUpperCase();
      return s === want || (!want.includes(':') && s.split(':').pop() === want);
    });
  }
  return {
    success: true, alert_count: alerts.length, source: 'internal_api', alerts,
    ...(symbol && { filtered_by: symbol, total_in_account: result?.alerts?.length || 0 }),
    ...(!verbose && { note: 'condition omitted — pass verbose: true for the full payload' }),
    ...(result?.error && { error: result.error }),
  };
}

export async function deleteAlerts({ delete_all, alert_ids, alert_id, _deps } = {}) {
  const ev = _deps?.evaluate || evaluate;
  // Fork `lokal`: deleting every alert at once is refused. The account carries dozens of alerts
  // tied to registries in the vault; one flag would wipe them all. Delete by id only.
  if (delete_all) {
    return { success: false, source: 'internal_api', error: 'delete_all is disabled in this fork — delete alerts one by one with alert_id (from alert_list).' };
  }
  let ids = [];
  if (Array.isArray(alert_ids)) ids = ids.concat(alert_ids);
  if (alert_id != null) ids.push(alert_id);
  ids = ids.filter((x) => x != null);
  if (!ids.length) {
    return { success: false, source: 'internal_api', error: 'Provide an alert_id to delete (from alert_list).' };
  }

  // Deleting an alert also removes its entry from the fire log — read what it was before it goes.
  let before = [];
  try {
    const listed = await list({ _deps });
    before = (listed.alerts || []).filter((a) => ids.includes(a.alert_id)).map((a) => ({
      alert_id: a.alert_id, name: a.name, symbol: a.symbol, active: a.active,
      last_fired: a.last_fired, last_fire_bar_time: a.last_fire_bar_time,
    }));
  } catch { /* best-effort: deletion still proceeds */ }

  const result = await ev(`
    (function() {
      try {
        var x = new XMLHttpRequest();
        x.open('POST', 'https://pricealerts.tradingview.com/delete_alerts', false);
        x.withCredentials = true;
        x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.send(JSON.stringify({ payload: { alert_ids: ${JSON.stringify(ids)} } }));
        var data = {}; try { data = JSON.parse(x.responseText); } catch (e) {}
        return { ok: data.s === 'ok', status: x.status, response: (x.responseText || '').slice(0, 200) };
      } catch (e) { return { ok: false, error: e.message }; }
    })()
  `);
  if (result && result.ok) {
    return { success: true, source: 'internal_api', deleted_count: ids.length, alert_ids: ids, deleted: before };
  }
  return { success: false, source: 'internal_api', alert_ids: ids, error: (result && (result.error || result.response)) || 'delete failed' };
}
