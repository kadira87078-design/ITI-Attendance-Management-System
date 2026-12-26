import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');

describe('Initial loading (splash) screen', () => {
  it('index.html contains the inline splash markup/CSS before the app root (paints immediately, no white flash)', () => {
    const html = read('index.html');
    const splashIdx = html.indexOf('id="initial-splash"');
    const rootIdx = html.indexOf('id="root"');
    assert.ok(splashIdx > -1, 'splash element must exist in index.html');
    assert.ok(rootIdx > splashIdx, 'splash must come before #root so it paints first');
    assert.ok(html.includes('Laiji Mehrotra'), 'splash shows the institute name');
    assert.ok(html.includes('Attendance Management'), 'splash shows the system name');
    assert.ok(html.includes('Loading...'), 'splash shows Loading text');
    assert.ok(html.includes('@keyframes splash-spin'), 'splash spinner animation must be inline critical CSS');
    assert.ok(html.includes('splash-waves'), 'splash must include the decorative bottom waves');
    assert.ok(html.includes('#initial-splash.splash-done'), 'dismissal fade class must be defined inline');
  });

  it('splash shows the existing institute logo asset above the title', () => {
    const html = read('index.html');
    const splash = html.slice(html.indexOf('id="initial-splash"'), html.indexOf('id="root"'));
    assert.ok(splash.includes('class="splash-logo"'), 'splash must render the logo element');
    assert.ok(splash.includes('src="/assets/logo.png"'), 'splash logo must reuse the existing logo asset');
    assert.ok(html.includes('.splash-logo'), 'splash logo must have dedicated styling');
  });

  it('App dismisses the splash exactly when auth initialization completes (no artificial delay, no re-trigger)', () => {
    const src = read('src/app/App.jsx');
    assert.ok(src.includes("getElementById('initial-splash')"), 'dismissal must target the inline splash');
    assert.ok(src.includes('splash-done'), 'dismissal must apply the fade class');
    assert.ok(src.includes('initializing'), 'dismissal must be tied to auth initializing state');
    assert.ok(src.includes('<InitialSplashDismiss />'), 'dismisser must be mounted inside AuthProvider');
    const delay = src.match(/setTimeout\(\(\) => el\.remove\(\), (\d+)\)/);
    assert.ok(delay, 'splash removal timer must exist');
    assert.ok(Number(delay[1]) <= 1000, 'removal must follow the fade promptly (no artificial delay)');
  });
});
