/**
 * Tests for pickChartTarget() in src/connection.js.
 * The target list mirrors /json/list of TradingView Desktop 3.4.1 right after
 * tv_launch, before and after the chart page has loaded.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickChartTarget } from '../src/connection.js';

const APP = 'file:///Applications/TradingView.app/Contents/Resources/app.asar/app';
const INTERNAL = [
  { id: 'shell', type: 'page', url: `${APP}/window/index.html?rendererInitialData=%7B` },
  { id: 'tooltip', type: 'page', url: `${APP}/tooltip/index.html?rendererInitialData=%7B` },
  { id: 'blank', type: 'page', url: '' },
  { id: 'api', type: 'page', url: `${APP}/browser-api-container/index.html` },
  { id: 'drag', type: 'page', url: `${APP}/renderer-services/drag-service/index.html` },
  { id: 'worker', type: 'worker', url: '' },
];
const CHART = { id: 'chart', type: 'page', url: 'https://www.tradingview.com/chart/AbCd1234/' };

describe('pickChartTarget()', () => {
  it('returns null while only Desktop-internal windows exist', () => {
    assert.equal(pickChartTarget(INTERNAL), null);
  });

  it('picks the chart page once it is there, whatever its position', () => {
    assert.equal(pickChartTarget([...INTERNAL, CHART]).id, 'chart');
    assert.equal(pickChartTarget([CHART, ...INTERNAL]).id, 'chart');
  });

  it('falls back to a non-chart tradingview.com page', () => {
    const home = { id: 'home', type: 'page', url: 'https://www.tradingview.com/' };
    assert.equal(pickChartTarget([...INTERNAL, home]).id, 'home');
  });

  it('prefers the chart page over another tradingview.com page', () => {
    const home = { id: 'home', type: 'page', url: 'https://www.tradingview.com/' };
    assert.equal(pickChartTarget([home, CHART]).id, 'chart');
  });

  it('does not fall back to a foreign host that merely contains the word', () => {
    const foreign = { id: 'y', type: 'page', url: 'https://tradingview.example.com/' };
    assert.equal(pickChartTarget([foreign]), null);
  });
});
