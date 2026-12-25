import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');

describe('Mobile More-menu logout + notification panel containment', () => {
  it('Sidebar (the mobile More drawer) exposes Logout for every role via the existing logout flow', () => {
    const src = read('src/components/layout/Sidebar.jsx');
    assert.ok(src.includes('side-logout-mobile'), 'mobile logout button must exist in the drawer');
    assert.ok(src.includes('LogOut'), 'logout must use the existing icon set');
    assert.ok(src.includes('window.confirm'), 'logout must ask for confirmation first');
    assert.ok(src.includes('logout()'), 'logout must reuse AuthProvider logout');
    assert.ok(src.includes("navigate('/login'"), 'logout must redirect to the existing login page');
    // All roles: the button is outside any role-filtered menu list.
    assert.ok(src.includes('const { user, logout } = useAuth();'));
  });

  it('mobile CSS shows logout only on mobile and keeps notification panels inside the viewport', () => {
    const css = read('src/styles/global.css');
    assert.ok(css.includes('.side-logout-mobile'), 'logout visibility must be CSS-controlled');
    // Desktop unchanged: base rule hides it, only the <=900px block shows it.
    const baseHide = css.indexOf('.side-logout-mobile {\n  display: none;');
    assert.ok(baseHide > -1, 'base rule must hide the mobile logout on desktop');
    assert.ok(css.includes('max-height: calc(100dvh - 92px)'), 'panel must cap height and scroll internally');
    assert.ok(css.includes('overflow-y: auto'), 'long notification content must scroll inside the panel');
    assert.ok(css.includes('overflow-wrap: anywhere'), 'long notification text must wrap');
    assert.ok(css.includes('overflow-x: clip'), 'mobile page must not scroll sideways');
  });

  it('bottom navigation More button opens the same drawer (no duplicate menu system)', () => {
    const nav = read('src/components/layout/MobileBottomNav.jsx');
    const shell = read('src/components/layout/AppShell.jsx');
    assert.ok(nav.includes('onOpenNav'), 'More button must open the existing drawer');
    assert.ok(shell.includes('MobileBottomNav'), 'AppShell must render the mobile bottom nav');
    assert.ok(shell.includes('setNavOpen(true)'), 'More must reuse the existing drawer state');
  });
});
