// ---------------------------------------------------------------------------
// auth.js — session, login/logout, and role-aware navigation.
// The session itself lives in an HttpOnly cookie (docs/API.md); this module
// stores no tokens or user data in web storage.
// ---------------------------------------------------------------------------

import * as aiJobs from './ai-jobs.js';
import * as api from './api.js';
import * as cache from './cache.js';
import * as ui from './ui.js';

/** GET /api/v1/auth/me — current user payload or null when anonymous. */
export async function currentSession() {
  try {
    return await api.get('/auth/me');
  } catch (error) {
    if (error instanceof api.ApiError && error.status === 401) return null;
    throw error;
  }
}

export function hasPermission(user, permission) {
  return Boolean(
    user &&
      Array.isArray(user.permissions) &&
      user.permissions.includes(permission)
  );
}

export function hasAnyPermission(user, permissions) {
  return permissions.some((permission) => hasPermission(user, permission));
}

/**
 * Navigation is derived from the /auth/me permission list. Hiding items is UX
 * only: the backend enforces every permission server-side, and pages render a
 * friendly denial when a user opens one directly.
 */
export function navItemsFor(user) {
  const items = [{ key: 'dashboard', label: 'Dashboard', href: 'dashboard.html' }];
  if (hasPermission(user, 'patient:read')) {
    items.push({ key: 'patients', label: 'Patients', href: 'patients.html' });
  }
  if (hasPermission(user, 'appointment:read')) {
    items.push({ key: 'appointments', label: 'Appointments', href: 'appointments.html' });
  }
  if (hasPermission(user, 'labreview:read')) {
    items.push({ key: 'lab-reviews', label: 'Lab reviews', href: 'lab-reviews.html' });
  }
  if (hasPermission(user, 'patient:read')) {
    items.push({ key: 'ai', label: 'AI Assistant', href: 'ai.html' });
  }
  if (hasPermission(user, 'message:read')) {
    items.push({ key: 'messages', label: 'Messages', href: 'messages.html' });
  }
  if (hasAnyPermission(user, ['staff:read', 'staff:manage', 'role:assign'])) {
    items.push({ key: 'admin', label: 'Staff Management', href: 'admin.html' });
  }
  if (hasPermission(user, 'analytics:read')) {
    // The palette surfaces this destination as an action ("Open Analytics").
    items.push({
      key: 'analytics',
      label: 'Analytics',
      href: 'analytics.html',
      commandLabel: 'Open Analytics',
    });
  }
  if (hasPermission(user, 'logs:read')) {
    items.push({
      key: 'logs',
      label: 'System Logs',
      href: 'system-logs.html',
      commandLabel: 'Open System Logs',
    });
  }
  return items;
}

/** POST /api/v1/auth/login. Throws ApiError; the caller renders the message. */
export async function login(email, password) {
  // Bootstrap the CSRF cookie if the backend issues one on unauthenticated
  // GETs (harmless if it does not; the header is simply omitted then).
  try {
    await api.get('/auth/me');
  } catch {
    // 401 (anonymous) and network failures are both acceptable here.
  }
  return api.post('/auth/login', { email, password });
}

/** POST /api/v1/auth/logout. A 401 means the session is already gone. */
export async function logout() {
  aiJobs.stopAiJobNotifications();
  let alreadyExpired = false;
  try {
    await api.post('/auth/logout', {});
  } catch (error) {
    if (!(error instanceof api.ApiError && error.status === 401)) throw error;
    alreadyExpired = true;
  }
  // Per-tab response cache must never survive a user switch (or a sign-out).
  cache.clearCache();
  // Replace the protected page so Back/swipe-right cannot reopen a signed-in page.
  window.location.replace(alreadyExpired ? 'index.html?expired=1' : 'index.html');
}

/**
 * Shared entry point for authenticated pages: validates the session, builds
 * the app chrome (nav + user area + sign out), and returns the user payload.
 * Returns null after redirecting to index.html when the session is missing.
 * Throws when the backend is unreachable so the page can render an error state.
 */
export async function initAuthChrome({ active } = {}) {
  const user = await currentSession();

  if (!user) {
    api.redirectToSignIn();
    return null;
  }

  ui.initChrome({
    user,
    active,
    navItems: navItemsFor(user),
    onLogout: logout,
  });
  aiJobs.startAiJobNotifications(user);
  return user;
}
