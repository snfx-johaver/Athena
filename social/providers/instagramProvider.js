'use strict';

/**
 * Instagram Graph API Provider (Business Accounts Only)
 * 
 * Implements:
 * - OAuth via Facebook Login (Instagram Graph API)
 * - Image posting (container-based flow)
 * - NO reels or stories (MVP)
 */

const FB_AUTH_URL = 'https://www.facebook.com/v21.0/dialog/oauth';
const FB_TOKEN_URL = 'https://graph.facebook.com/v21.0/oauth/access_token';
const GRAPH_API_BASE = 'https://graph.facebook.com/v21.0';

class InstagramProvider {
  constructor(config) {
    this.clientId = config.clientId || '';
    this.clientSecret = config.clientSecret || '';
    this.redirectUri = config.redirectUri || '';
  }

  /**
   * Generate OAuth authorization URL (via Facebook)
   */
  getAuthUrl(state) {
    const scopes = [
      'instagram_basic',
      'instagram_content_publish',
      'pages_show_list',
      'pages_read_engagement',
    ];
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      state: state,
      scope: scopes.join(','),
      response_type: 'code',
    });
    return `${FB_AUTH_URL}?${params.toString()}`;
  }

  /**
   * Exchange authorization code for access token
   */
  async exchangeCode(code) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
      code: code,
    });

    const resp = await fetch(`${FB_TOKEN_URL}?${params.toString()}`);
    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Instagram token exchange failed: ${err}`);
    }

    const data = await resp.json();

    // Exchange for long-lived token
    const longLivedResp = await fetch(
      `${GRAPH_API_BASE}/oauth/access_token?grant_type=fb_exchange_token&client_id=${this.clientId}&client_secret=${this.clientSecret}&fb_exchange_token=${data.access_token}`
    );

    if (!longLivedResp.ok) {
      // Fall back to short-lived token
      return {
        accessToken: data.access_token,
        expiresIn: data.expires_in || 3600,
      };
    }

    const longLived = await longLivedResp.json();
    return {
      accessToken: longLived.access_token,
      expiresIn: longLived.expires_in || 5184000, // ~60 days
    };
  }

  /**
   * Get Instagram Business Account ID from Facebook Page
   */
  async getInstagramAccountId(accessToken) {
    // Get pages the user manages
    const pagesResp = await fetch(
      `${GRAPH_API_BASE}/me/accounts?fields=id,name,instagram_business_account&access_token=${accessToken}`
    );
    if (!pagesResp.ok) throw new Error('Failed to fetch Facebook pages');

    const pages = await pagesResp.json();
    const pageWithIG = pages.data.find(p => p.instagram_business_account);

    if (!pageWithIG) {
      throw new Error('No Instagram Business Account found. Ensure your Instagram account is connected to a Facebook Page.');
    }

    // Get IG account details
    const igId = pageWithIG.instagram_business_account.id;
    const igResp = await fetch(
      `${GRAPH_API_BASE}/${igId}?fields=id,username,profile_picture_url&access_token=${accessToken}`
    );

    if (!igResp.ok) throw new Error('Failed to fetch Instagram account details');
    const igData = await igResp.json();

    return {
      id: igData.id,
      username: igData.username,
      picture: igData.profile_picture_url,
      pageId: pageWithIG.id,
      pageName: pageWithIG.name,
      pageAccessToken: accessToken, // Use the long-lived page token
    };
  }

  /**
   * Refresh token (long-lived tokens can be refreshed)
   */
  async refreshToken(accessToken) {
    const resp = await fetch(
      `${GRAPH_API_BASE}/oauth/access_token?grant_type=fb_exchange_token&client_id=${this.clientId}&client_secret=${this.clientSecret}&fb_exchange_token=${accessToken}`
    );

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Instagram token refresh failed: ${err}`);
    }

    const data = await resp.json();
    return {
      accessToken: data.access_token,
      expiresIn: data.expires_in || 5184000,
    };
  }

  /**
   * Publish an image post to Instagram
   * Flow: upload → create container → publish container
   */
  async publishImagePost(accessToken, igAccountId, imageUrl, caption) {
    // Step 1: Create media container
    const containerResp = await fetch(
      `${GRAPH_API_BASE}/${igAccountId}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image_url: imageUrl,
          caption: caption || '',
          access_token: accessToken,
        }),
      }
    );

    if (!containerResp.ok) {
      const err = await containerResp.text();
      throw new Error(`Instagram container creation failed: ${err}`);
    }

    const container = await containerResp.json();
    const containerId = container.id;

    // Step 2: Wait for container to be ready (poll status)
    let ready = false;
    let attempts = 0;
    while (!ready && attempts < 20) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const statusResp = await fetch(
        `${GRAPH_API_BASE}/${containerId}?fields=status_code&access_token=${accessToken}`
      );
      if (statusResp.ok) {
        const statusData = await statusResp.json();
        if (statusData.status_code === 'FINISHED') {
          ready = true;
        } else if (statusData.status_code === 'ERROR') {
          throw new Error('Instagram media container failed processing');
        }
      }
      attempts++;
    }

    if (!ready) throw new Error('Instagram media container timed out');

    // Step 3: Publish the container
    const publishResp = await fetch(
      `${GRAPH_API_BASE}/${igAccountId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creation_id: containerId,
          access_token: accessToken,
        }),
      }
    );

    if (!publishResp.ok) {
      const err = await publishResp.text();
      throw new Error(`Instagram publish failed: ${err}`);
    }

    const published = await publishResp.json();
    return { postId: published.id, platform: 'instagram' };
  }

  /**
   * Publish a post (unified interface)
   */
  async publishPost(account, post) {
    const igAccountId = account.provider_account_id;
    const accessToken = account.access_token;

    if (!post.media_urls || post.media_urls.length === 0) {
      throw new Error('Instagram requires an image for posting');
    }

    // Instagram requires a publicly accessible image URL
    const imageUrl = post.media_urls[0];
    return this.publishImagePost(accessToken, igAccountId, imageUrl, post.content);
  }
}

module.exports = InstagramProvider;
