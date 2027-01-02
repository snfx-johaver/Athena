'use strict';

function credentialError({ currentPassword, newUsername, newPassword }, user) {
  if (typeof currentPassword !== 'string' || !currentPassword) return 'Current password is required';
  if (newUsername !== undefined && (typeof newUsername !== 'string' || newUsername.length > 50
    || (newUsername && !/^[A-Za-z0-9_.-]+$/.test(newUsername)))) return 'Username must be 1-50 letters, numbers, dots, underscores or hyphens';
  if (newPassword !== undefined && typeof newPassword !== 'string') return 'Invalid password';
  if (user.must_change_credentials && (!newUsername || newUsername === user.username || !newPassword)) {
    return 'Choose a different username and a new password to finish initial setup';
  }
  if (newPassword) {
    if (newPassword === currentPassword) return 'Choose a different password';
    if (newPassword.length < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) return 'Password must be 8-72 UTF-8 bytes';
    if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword)
      || !/[0-9]/.test(newPassword) || !/[^A-Za-z0-9]/.test(newPassword)) {
      return 'Password must include uppercase, lowercase, number, and special character';
    }
  }
  if (!newUsername && !newPassword) return 'Enter a new username or password';
  return null;
}

function createAccountSessionGate(users, { onReject = () => {} } = {}) {
  return async function accountSessionGate(req, res, next) {
    try {
      if (req.session?.appleIdentity) {
        onReject(req, 'session-stale');
        req.session.destroy(() => {});
        return res.status(401).json({ error: 'Apple is for Communication services only; sign in again using another method' });
      }
      if (req.session?.authenticated && String(req.session.userId || '').startsWith('admin:')) {
        const user = await users.getByUsername(req.session.username);
        const sameAccount = Boolean(user) && `admin:${user.id}` === req.session.userId;
        if (!sameAccount || (req.session.credentialVersion || 0) !== user.credential_version) {
          onReject(req, sameAccount ? 'credential-version' : 'session-stale');
          req.session.destroy(() => {});
          return res.status(401).json({ error: 'Credentials changed; sign in again' });
        }
        if (req.session.microsoftIdentity) {
          const link = await users.getLinkedAdmin(String(req.session.loginEmail || '').trim().toLowerCase(),
            req.session.microsoftIdentity);
          if (!link || link.mismatch || link.id !== user.id) {
            onReject(req, 'session-stale');
            req.session.destroy(() => {});
            return res.status(401).json({ error: 'Microsoft sign-in is no longer linked; sign in again' });
          }
        }
        req.session.mustChangeCredentials = user.must_change_credentials;
      }
      if (!req.session?.mustChangeCredentials) return next();
      const path = req.path;
      const allowed = (req.method === 'PUT' && path === '/api/admin/credentials')
        || (req.method === 'POST' && path === '/api/logout')
        || (req.method === 'GET' && (['/api/auth/check', '/api/csrf', '/admin', '/admin/'].includes(path)
          || /^\/(?:css|js|ui|utils|images|fonts)\//.test(path)));
      if (allowed) return next();
      onReject(req, 'must-change-credentials');
      if (path.startsWith('/api/')) {
        return res.status(403).json({ error: 'Initial credentials must be changed', code: 'CREDENTIAL_CHANGE_REQUIRED' });
      }
      return res.redirect('/admin/');
    } catch (error) { next(error); }
  };
}

module.exports = { credentialError, createAccountSessionGate };
