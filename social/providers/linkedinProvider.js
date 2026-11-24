'use strict';

/**
 * LinkedIn OAuth + Publishing Provider
 * 
 * Implements:
 * - OAuth 2.0 3-legged flow
 * - Token refresh
 * - Text posts
 * - Image posts (upload + publish)
 */

const LINKEDIN_AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_API_BASE = 'https://api.linkedin.com/v2';
const LINKEDIN_RESTLI_BASE = 'https://api.linkedin.com/rest';
const formatter = require('../../lib/linkedinFormatter');

function htmlToLinkedInText(value) {
  return String(value || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/p\s*>/gi, '\n\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<\s*\/li\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

class LinkedInProvider {
  constructor(config) {
    this.clientId = config.clientId || '';
    this.clientSecret = config.clientSecret || '';
    this.redirectUri = config.redirectUri || '';
    this.analyticsEnabled = config.analyticsEnabled === true;
    this.profileAccess = config.profileAccess || 'openid';
    if (!['openid', 'basic'].includes(this.profileAccess)) {
      throw new Error('Unsupported LinkedIn profile access mode');
    }
  }

  /**
   * Generate OAuth authorization URL
   */
  getAuthUrl(state) {
    const scopes = this.profileAccess === 'basic'
      ? ['r_basicprofile', 'w_member_social'] : ['openid', 'profile', 'w_member_social'];
    if (this.analyticsEnabled) scopes.push('r_member_postAnalytics');
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      state: state,
      scope: scopes.join(' '),
    });
    return `${LINKEDIN_AUTH_URL}?${params.toString()}`;
  }

  async getBasicProfile(accessToken) {
    const resp = await fetch(`${LINKEDIN_API_BASE}/me?projection=(id,localizedFirstName,localizedLastName)`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(12000), redirect: 'error',
    });
    if (!resp.ok) throw new Error(`LinkedIn basic profile fetch failed: ${resp.status}`);
    const data = await resp.json();
    if (typeof data.id !== 'string' || !data.id || data.id.length > 255) {
      throw new Error('LinkedIn returned no usable member identity');
    }
    return { id: data.id, name: [data.localizedFirstName, data.localizedLastName]
      .filter(value => typeof value === 'string').join(' ').slice(0, 255) || 'LinkedIn member' };
  }

  /**
   * Exchange authorization code for access token
   */
  async exchangeCode(code) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const resp = await fetch(LINKEDIN_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!resp.ok) {
      const err = await resp.text();
      // --- The message is unchanged, so the server log still carries the full
      // provider response verbatim. What is added is STRUCTURE: the HTTP status
      // and the raw body, as properties rather than as prose.
      //
      // The distinction matters. lib/oauthTokenError.js has to be able to tell a
      // real provider verdict from a DNS failure, a proxy 502 or one of our own
      // TypeErrors, all of which reach the same catch block. Recovering that
      // from `err.message` would mean pattern-matching a string that contains
      // attacker-supplied text -- a body of `{"error":"invalid_client"}` quoted
      // inside an unrelated error would be indistinguishable from the real
      // thing. A property only this line sets cannot be forged by the body.
      //
      // Deliberately NOT done in getProfile or refreshToken: only the token
      // exchange has a consumer, and an unread marker is a claim nothing checks.
      throw Object.assign(new Error(`LinkedIn token exchange failed: ${err}`), {
        httpStatus: resp.status,
        responseBody: err,
      });
    }

    const data = await resp.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      expiresIn: data.expires_in,
      scope: data.scope,
    };
  }

  /**
   * Refresh an expired access token
   */
  async refreshToken(refreshToken) {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const resp = await fetch(LINKEDIN_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`LinkedIn token refresh failed: ${err}`);
    }

    const data = await resp.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresIn: data.expires_in,
    };
  }

  /**
   * Get the authenticated user's LinkedIn profile (person URN)
   */
  async getProfile(accessToken) {
    if (this.profileAccess === 'basic') return this.getBasicProfile(accessToken);
    const resp = await fetch(`${LINKEDIN_API_BASE}/userinfo`, {
      headers: { 'Authorization': `Bearer ${accessToken}` },
    });

    if (!resp.ok) throw new Error(`LinkedIn profile fetch failed: ${resp.status}`);
    const data = await resp.json();
    return {
      id: data.sub,
      name: data.name,
      email: data.email,
      picture: data.picture,
    };
  }

  /**
   * Create a text-only post
   */
  async createTextPost(accessToken, personUrn, text) {
    const payload = {
      author: `urn:li:person:${personUrn}`,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text },
          shareMediaCategory: 'NONE',
        },
      },
      visibility: {
        'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
      },
    };

    const resp = await fetch(`${LINKEDIN_API_BASE}/ugcPosts`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const err = await resp.text();
      // Structure, not prose — the same marker pattern exchangeCode uses and
      // for the same reason: lib/socialTokenPreflight.js has to distinguish a
      // real 401 FROM LINKEDIN from a DNS failure, a proxy 502 or one of our
      // own TypeErrors, all of which reach the same catch block. Recovering
      // that by matching `err.message` would mean trusting provider-supplied
      // text to identify itself.
      throw Object.assign(new Error(`LinkedIn post failed: ${err}`), {
        httpStatus: resp.status,
        responseBody: err,
      });
    }

    const location = resp.headers.get('x-restli-id') || resp.headers.get('location');
    return { postId: location, platform: 'linkedin' };
  }

  /**
   * Upload an image and create an image post
   */
  async createImagePost(accessToken, personUrn, text, imageBuffer, mimeType) {
    // Step 1: Register upload
    const registerPayload = {
      registerUploadRequest: {
        recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
        owner: `urn:li:person:${personUrn}`,
        serviceRelationships: [{
          relationshipType: 'OWNER',
          identifier: 'urn:li:userGeneratedContent',
        }],
      },
    };

    const registerResp = await fetch(`${LINKEDIN_API_BASE}/assets?action=registerUpload`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(registerPayload),
    });

    if (!registerResp.ok) {
      const err = await registerResp.text();
      // An image post authenticates at the REGISTER step, so a dead token fails
      // here rather than at the post below. Marked for the same reason.
      throw Object.assign(new Error(`LinkedIn image register failed: ${err}`), {
        httpStatus: registerResp.status,
        responseBody: err,
      });
    }

    const registerData = await registerResp.json();
    const uploadUrl = registerData.value.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'].uploadUrl;
    const asset = registerData.value.asset;

    // Step 2: Upload binary
    const uploadResp = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': mimeType || 'image/jpeg',
      },
      body: imageBuffer,
    });

    if (!uploadResp.ok) {
      throw new Error(`LinkedIn image upload failed: ${uploadResp.status}`);
    }

    // Step 3: Create post with image
    const postPayload = {
      author: `urn:li:person:${personUrn}`,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text },
          shareMediaCategory: 'IMAGE',
          media: [{
            status: 'READY',
            media: asset,
          }],
        },
      },
      visibility: {
        'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
      },
    };

    const postResp = await fetch(`${LINKEDIN_API_BASE}/ugcPosts`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify(postPayload),
    });

    if (!postResp.ok) {
      const err = await postResp.text();
      throw Object.assign(new Error(`LinkedIn image post failed: ${err}`), {
        httpStatus: postResp.status,
        responseBody: err,
      });
    }

    const location = postResp.headers.get('x-restli-id') || postResp.headers.get('location');
    return { postId: location, platform: 'linkedin' };
  }

  /**
   * Publish a post (unified interface)
   */
  async publishPost(account, post, mediaBuffer) {
    const personUrn = account.provider_account_id;
    const accessToken = account.access_token;
    const postText = post.content || post.metadata?.htmlContent || '';
    const safe = formatter.normalizeForLinkedIn(postText);

    if (mediaBuffer && post.media_urls && post.media_urls.length > 0) {
      return this.createImagePost(accessToken, personUrn, safe, mediaBuffer, 'image/jpeg');
    }
    return this.createTextPost(accessToken, personUrn, safe);
  }
}

module.exports = LinkedInProvider;
