(function () {
  'use strict';

  const paletteKeys = ['accent', 'accent2', 'accent3', 'bg', 'bg2', 'bg3', 'text', 'muted', 'border'];
  const themeIcons = {
    star: '/images/themes/space.svg?v=1',
    leaf: '/images/themes/gaia.svg?v=1',
    cpu: '/images/themes/technology.svg?v=1',
  };
  let current = null;

  function effectiveIconUrl(identity) {
    if (identity.iconUrl && identity.iconUrl !== '/images/favicon.svg') return identity.iconUrl;
    const siteIcon = current?.theme?.icons?.site;
    return themeIcons[siteIcon] || '/images/favicon.svg';
  }

  function setBrandImage(image, iconUrl) {
    if (!image) return;
    image.src = iconUrl;
    image.classList.remove('hidden');
    image.alt = '';
    image.onerror = () => {
      image.onerror = null;
      image.src = '/images/favicon.svg';
    };
  }

  function applyIdentity(identity) {
    if (!identity) return;
    if (window.FrostPersona?.configure) {
      window.FrostPersona.configure(identity);
      window.FrostPersona.applyDisplayNames(document);
      document.querySelectorAll('[data-site-greeting]').forEach(node => {
        node.textContent = window.FrostPersona.greeting();
      });
    }
    const name = String(identity.systemName || 'Athena');
    const subtitle = String(identity.subtitle || '');
    const iconUrl = effectiveIconUrl(identity);
    document.querySelectorAll('.snfx-nav-brand-text, [data-instance-name]').forEach(node => { node.textContent = name; });
    setBrandImage(document.getElementById('navFox'), iconUrl);
    setBrandImage(document.querySelector('.admin-brand-mark'), iconUrl);
    const sidebarLogo = document.querySelector('.sidebar-logo');
    if (sidebarLogo) {
      let image = sidebarLogo.querySelector('img');
      if (!image) {
        image = document.createElement('img');
        image.width = 24;
        image.height = 24;
        image.alt = '';
        image.className = 'instance-sidebar-mark';
        image.style.cssText = 'width:24px;height:24px;object-fit:cover;border-radius:50%;vertical-align:middle';
        setBrandImage(image, iconUrl);
        sidebarLogo.replaceChildren(image, document.createTextNode(` ${name}`));
      } else {
        setBrandImage(image, iconUrl);
        if (sidebarLogo.lastChild && sidebarLogo.lastChild.nodeType === Node.TEXT_NODE) {
          sidebarLogo.lastChild.textContent = ` ${name}`;
        }
      }
    }
    const favicon = document.querySelector('link[rel~="icon"]') || document.createElement('link');
    favicon.rel = 'icon';
    favicon.href = iconUrl;
    const extension = iconUrl.split('?')[0].split('.').pop().toLowerCase();
    favicon.type = extension === 'svg' ? 'image/svg+xml'
      : extension === 'webp' ? 'image/webp'
        : extension === 'png' ? 'image/png' : 'image/jpeg';
    if (!favicon.isConnected) document.head.appendChild(favicon);
    const loader = document.querySelector('.loader-text');
    if (loader) loader.textContent = `INITIALIZING ${name.toUpperCase()}`;
    const adminBrand = document.getElementById('admin-brand-menu-button');
    if (adminBrand) adminBrand.setAttribute('aria-label', `Open ${name} account menu`);
    if (document.body.dataset.frostStandalone === 'true') {
      document.title = `${identity.assistantName || 'Frost'} — ${name}${subtitle ? ` — ${subtitle}` : ''}`;
    } else if (document.body.dataset.instanceTitle) {
      document.title = document.body.dataset.instanceTitle.replace('{name}', () => name);
    }
  }

  function applyPresentation(data, resolvedMode) {
    if (!data || !data.design || !data.theme) return;
    const fontSizePercent = data.design.fontSizePercent ?? 100;
    if (Number.isInteger(fontSizePercent) && fontSizePercent >= 75 && fontSizePercent <= 150) {
      document.documentElement.style.setProperty('--site-font-scale', String(fontSizePercent / 100));
    }
    if (document.body.dataset.instanceIdentityOnly === 'true') {
      current = data;
      applyIdentity(data.identity);
      return;
    }
    const design = data.design;
    const theme = data.theme;
    const mode = ['dark', 'light'].includes(resolvedMode) ? resolvedMode : window.SNFXTheme
      ? window.SNFXTheme.resolvePreference(localStorage.getItem('snfx-theme'), design.colorMode)
      : design.colorMode === 'auto'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : design.colorMode;
    const colors = theme.colors && theme.colors[mode] || theme.colors && theme.colors.dark;
    const accentOverride = typeof data.accentColor === 'string'
      && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(data.accentColor)
      ? data.accentColor
      : null;
    if (colors) {
      paletteKeys.forEach(key => {
        const value = key === 'accent' ? accentOverride || colors[key] : colors[key];
        if (typeof value === 'string') {
          document.documentElement.style.setProperty(`--${key}`, value);
        }
      });
    }
    document.documentElement.dataset.instanceTheme = theme.id;
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    document.documentElement.style.setProperty(
      '--instance-theme-accent',
      accentOverride || colors?.accent || '',
    );
    current = data;
    applyIdentity(data.identity);
    document.documentElement.dataset.instanceSiteIcon = theme.icons?.site || '';
    document.documentElement.dataset.instanceCenterIcon = theme.icons?.center || '';
    window.SNFXInstancePresentation = data;
  }

  async function load() {
    try {
      const response = await fetch('/api/instance/presentation', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) return;
      const data = await response.json();
      current = data;
      applyIdentity(data.identity);
      applyPresentation(data);
      if (window.FrostPersona && typeof window.FrostPersona.configure === 'function') {
        window.FrostPersona.configure(data.identity);
      }
    } catch (error) {
      console.warn('[INSTANCE] Presentation settings are unavailable; existing defaults remain active.');
    }
  }

  window.addEventListener('snfx:instance-identity', event => applyIdentity(event.detail));
  window.addEventListener('snfx:instance-presentation', event => applyPresentation(event.detail));
  window.addEventListener('snfx-theme-change', event => {
    if (current) applyPresentation(current, event.detail);
  });
  window.SNFXInstancePresentationReady = load();
}());
