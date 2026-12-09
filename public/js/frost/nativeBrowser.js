(function(root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeBrowser = api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  'use strict';

  function addressUrl(text) {
    if (typeof text !== 'string') return null;
    var value = text.trim();
    if (!value || /[\u0000-\u001f]/.test(value)) return null;
    var hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
    var bareHostPort = /^(?:[^/?#:@\s]+\.[^/?#:@\s]+|localhost):\d+(?:[/?#]|$)/i.test(value);
    var bare = !hasScheme || bareHostPort;
    try {
      var url = new URL(bare ? 'https://' + value : value);
      if (bare && !url.hostname.includes('.') && url.hostname !== 'localhost' && !url.hostname.startsWith('[')) return null;
      return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password
        && url.href.length <= 4096 ? url.href : null;
    } catch {
      return null;
    }
  }

  function navigationUrl(text) {
    if (typeof text !== 'string') return null;
    var match = text.trim().match(/^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:open(?:\s+(?:a|the))?(?:\s+browser)?(?:\s+(?:to|at))?|navigate\s+to|go\s+to|browse\s+to)\s+((?:https?:\/\/|www\.)[^\s<>"'`]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"'`]*)?)(?:\s+in\s+(?:my|the)\s+browser)?(?:\s+please)?[.!]?$/i);
    if (!match) return null;
    var value = match[1];
    if (value.endsWith('.') && !value.includes('?') && !value.includes('#')) value = value.slice(0, -1);
    return addressUrl(value);
  }

  function isOpenCommand(text) {
    return typeof text === 'string'
      && /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?open\s+(?:(?:a|the)\s+)?browser(?:\s+please)?[.!]?$/i.test(text.trim());
  }

  function isCloseCommand(text) {
    return typeof text === 'string'
      && /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?close\s+(?:(?:the|this)\s+)?browser(?:\s+window)?(?:\s+please)?[.!]?$/i.test(text.trim());
  }

  function framePoint(frame, bounds, clientX, clientY) {
    if (!frame || !bounds || bounds.width <= 0 || bounds.height <= 0
        || ![frame.width, frame.height].every(function(value) { return Number.isFinite(value) && value > 0; })) {
      throw new Error('Refresh the native browser image before clicking.');
    }
    return { x: Math.max(0, Math.min(frame.width - 1, (clientX - bounds.left) * frame.width / bounds.width)),
      y: Math.max(0, Math.min(frame.height - 1, (clientY - bounds.top) * frame.height / bounds.height)) };
  }

  function createController(options) {
    var generation = 0;
    var binding = null;
    var busy = false;
    var abort = null;
    var view = null;
    function current(token) {
      return token === generation && binding && binding.isCurrent();
    }
    function close() {
      generation++;
      if (abort) abort.abort();
      abort = null;
      binding = null;
      busy = false;
      view = null;
      options.render(null, false);
    }
    async function request(operation, body) {
      if (!binding || !binding.isCurrent()) {
        close();
        throw new Error('The browser conversation changed. Reopen its current view.');
      }
      if (busy) throw new Error('A native browser operation is already pending.');
      var token = generation;
      var active = binding;
      busy = true;
      abort = new AbortController();
      var requestAbort = abort;
      var timeout;
      options.status('Waiting for OpenClaw Browser…');
      options.render(view, true);
      try {
        var payload = Object.assign({}, body || {});
        if (operation !== 'state' && view && view.dashboard) {
          payload.name = view.dashboard.name;
          payload.instanceId = view.dashboard.instanceId;
        }
        var result = await Promise.race([
          (async function() {
            var response = await options.fetch('/api/frost/native-browser/conversations/'
              + encodeURIComponent(active.conversationId) + '/' + operation, {
              method: 'POST', credentials: 'same-origin', cache: 'no-store',
              headers: { 'Content-Type': 'application/json' }, signal: requestAbort.signal,
              body: JSON.stringify(payload),
            });
            var data = await response.json();
            if (!response.ok) throw new Error(data.message || 'Native browser request failed.');
            return data;
          })(),
          new Promise(function(_resolve, reject) {
            timeout = setTimeout(function() {
              reject(new Error('Browser request timed out. Its outcome is unconfirmed; check the browser before retrying.'));
              requestAbort.abort();
            }, options.timeoutMs || 30000);
          }),
        ]);
        if (!current(token)) return null;
        if (result.available !== true || !Array.isArray(result.dashboards)
            || result.dashboard && (typeof result.dashboard.name !== 'string'
              || typeof result.dashboard.instanceId !== 'string'
              || typeof result.dashboard.running !== 'boolean' || typeof result.dashboard.paused !== 'boolean'
              || typeof result.dashboard.url !== 'string')) {
          throw new Error('OpenClaw returned an invalid browser view.');
        }
        if (result.frame && (result.frame.mimeType !== 'image/jpeg' || typeof result.frame.image !== 'string'
            || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.frame.image)
            || !Number.isFinite(result.frame.width) || result.frame.width <= 0
            || !Number.isFinite(result.frame.height) || result.frame.height <= 0)) {
          throw new Error('OpenClaw returned an invalid browser image.');
        }
        view = result;
        options.status(result.frame ? 'Native browser snapshot received. Controls act in this conversation.'
          : result.dashboard ? result.dashboard.paused ? 'Native browser paused.'
            : result.dashboard.running ? 'Native browser ready. Refresh its view.' : 'Open the native browser to start this view.'
            : 'Enter an address to open an isolated native browser.');
        return view;
      } catch (error) {
        if (!current(token)) return null;
        view = view ? Object.assign({}, view, { frame: null }) : null;
        options.status(error.message || 'Native browser unavailable.');
        throw error;
      } finally {
        clearTimeout(timeout);
        if (token === generation) {
          busy = false;
          abort = null;
          if (binding && !binding.isCurrent()) close();
          else options.render(view, false);
        }
      }
    }
    async function open(next) {
      close();
      if (!next || !next.conversationId || typeof next.isCurrent !== 'function' || !next.isCurrent()) {
        throw new Error('Open an authenticated native conversation first.');
      }
      binding = next;
      var token = generation;
      var state = await request('state', next.dashboard ? {
        name: next.dashboard.name, instanceId: next.dashboard.instanceId,
      } : {});
      if (!state || !current(token)) return state;
      if (!next.url) return state.dashboard && state.dashboard.running ? request('frame') : state;
      var opened = await request('open', { url: next.url });
      if (opened && (!opened.dashboard || !opened.dashboard.running || !opened.frame)) {
        throw new Error('OpenClaw did not return a running browser with a screenshot. Refresh its view before retrying.');
      }
      return opened;
    }
    return { open: open, request: request, close: close,
      click: function(bounds, clientX, clientY) {
        return request('act', { action: Object.assign({ kind: 'clickCoords' },
          framePoint(view && view.frame, bounds, clientX, clientY)) });
      } };
  }

  function mount(options) {
    options = options || {};
    var doc = options.document || document;
    var win = options.window || doc.defaultView || window;
    var host = doc.createElement('section');
    host.className = 'frost-native-browser frost-popup-surface';
    host.hidden = true;
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-label', 'Native OpenClaw Browser');
    host.setAttribute('aria-modal', 'false');
    var header = doc.createElement('div');
    header.className = 'frost-native-browser-header frost-dialog-heading';
    header.tabIndex = 0;
    header.setAttribute('aria-label', 'Move browser with arrow keys; resize with Shift and arrow keys');
    var heading = doc.createElement('h2');
    heading.textContent = 'OpenClaw Browser';
    header.appendChild(heading);
    var toolbar = doc.createElement('div');
    toolbar.className = 'frost-native-browser-toolbar';
    var status = doc.createElement('p');
    status.setAttribute('role', 'status');
    var address = doc.createElement('input');
    address.type = 'text';
    address.inputMode = 'url';
    address.enterKeyHint = 'go';
    address.placeholder = 'example.com/path or https://example.com';
    address.setAttribute('aria-label', 'Native browser address');
    address.autocomplete = 'off';
    var navigation = doc.createElement('form');
    var select = doc.createElement('select');
    select.setAttribute('aria-label', 'Existing native browser views');
    var controls = [];
    function button(label, handler, parent) {
      var element = doc.createElement('button');
      element.type = 'button';
      element.textContent = label;
      var iconName = { 'Open / resume': 'open', 'Refresh view': 'refresh', Pause: 'pause',
        Go: 'go', 'Insert text': 'insert', Close: 'close' }[label];
      if (iconName) {
        element.setAttribute('data-widget-icon', iconName);
        element.textContent = '';
        element.title = label;
        element.setAttribute('aria-label', label);
      }
      element.addEventListener('click', handler);
      (parent || toolbar).appendChild(element);
      return element;
    }
    function run(operation, body) {
      return controller.request(operation, body).catch(function(error) { status.textContent = error.message; });
    }
    function navigateAddress(operation) {
      var url = addressUrl(address.value);
      if (!url) {
        status.textContent = 'Enter an HTTP(S) address or a website such as www.example.com, without embedded credentials.';
        return;
      }
      address.value = url;
      void run(operation, { url: url });
    }
    var image = doc.createElement('img');
    image.alt = 'Native browser screenshot';
    image.draggable = false;
    var screen = doc.createElement('button');
    screen.type = 'button';
    screen.className = 'frost-native-browser-screen';
    screen.setAttribute('aria-label', 'Click native browser image; use Tab and Enter controls for keyboard navigation');
    screen.appendChild(image);
    screen.disabled = true;
    screen.addEventListener('click', function(event) {
      var bounds = image.getBoundingClientRect();
      controller.click(bounds, event.detail === 0 ? bounds.left + bounds.width / 2 : event.clientX,
        event.detail === 0 ? bounds.top + bounds.height / 2 : event.clientY)
        .catch(function(error) { status.textContent = error.message; });
    });
    var textForm = doc.createElement('form');
    var text = doc.createElement('input');
    text.type = 'text';
    text.autocomplete = 'off';
    text.maxLength = 8000;
    text.setAttribute('aria-label', 'Text to insert into focused native browser field');
    text.placeholder = 'Text for the focused page field';
    var insert = button('Insert text', function() { textForm.requestSubmit(); }, textForm);
    textForm.prepend(text);
    textForm.addEventListener('submit', function(event) {
      event.preventDefault();
      if (!text.value) return;
      var value = text.value;
      text.value = '';
      void run('act', { action: { kind: 'insertText', text: value } });
    });
    var open = button('Open / resume', function() {
      if (!(lastView && lastView.dashboard) && address.value) navigateAddress('open');
      else void run('open', {});
    });
    var refresh = button('Refresh view', function() { void run('frame'); });
    var pause = button('Pause', function() { void run('pause'); });
    ['Tab', 'Enter', 'Escape', 'Backspace', 'PageUp', 'PageDown'].forEach(function(key) {
      controls.push(button(key, function() { void run('act', { action: { kind: 'press', key: key } }); }));
    });
    controls.push(insert, pause, refresh, screen);
    var go = button('Go', function() { navigation.requestSubmit(); }, navigation);
    navigation.prepend(address);
    navigation.addEventListener('submit', function(event) {
      event.preventDefault();
      navigateAddress(lastView && lastView.dashboard && lastView.dashboard.running ? 'navigate' : 'open');
    });
    select.addEventListener('change', function() {
      void run('state', select.value ? { name: select.value } : {});
    });
    var lastView = null;
    var controller = createController({
      fetch: options.fetch || function(url, init) { return window.snfxCsrfFetch(url, init); },
      status: function(message) { status.textContent = message; },
      render: function(view, busy) {
        var previousDashboard = lastView && lastView.dashboard;
        var nextDashboard = view && view.dashboard;
        var changedView = !previousDashboard || !nextDashboard
          || previousDashboard.name !== nextDashboard.name || previousDashboard.instanceId !== nextDashboard.instanceId;
        lastView = view;
        host.setAttribute('aria-busy', busy ? 'true' : 'false');
        open.disabled = go.disabled = address.disabled = select.disabled = busy;
        controls.forEach(function(control) { control.disabled = busy || !view || !view.dashboard || !view.dashboard.running; });
        if (view && view.dashboards) {
          select.replaceChildren();
          view.dashboards.forEach(function(dashboard) {
            var option = doc.createElement('option');
            option.value = dashboard.name;
            option.textContent = dashboard.title;
            option.selected = Boolean(view.dashboard && dashboard.name === view.dashboard.name);
            select.appendChild(option);
          });
          select.hidden = view.dashboards.length < 2;
        } else {
          select.replaceChildren();
          select.hidden = true;
        }
        if (view && view.frame) {
          image.src = 'data:image/jpeg;base64,' + view.frame.image;
          image.hidden = false;
          if (view.frame.url) address.value = view.frame.url;
        } else {
          image.removeAttribute('src');
          image.hidden = true;
          screen.disabled = true;
          if (!busy && changedView) address.value = nextDashboard ? nextDashboard.url : '';
        }
      },
    });
    var closeButton = button('Close', function() {
      closeView();
      if (returnFocus && returnFocus.isConnected) returnFocus.focus();
    }, header);
    closeButton.setAttribute('aria-label', 'Close browser window');
    host.addEventListener('keydown', function(event) {
      if (event.key === 'Escape') {
        closeView();
        if (returnFocus && returnFocus.isConnected) returnFocus.focus();
      }
    });
    var body = doc.createElement('div');
    body.className = 'frost-dialog-body';
    body.append(status, navigation, select, toolbar, screen, textForm);
    host.append(header, body);
    doc.body.appendChild(host);
    var returnFocus;
    var accountScope = options.accountScope;
    var pointer = null;
    function clamp(value, min, max) {
      return Math.max(min, Math.min(value, Math.max(min, max)));
    }
    function position(left, top) {
      var rect = host.getBoundingClientRect();
      host.style.left = clamp(left, 0, win.innerWidth - rect.width) + 'px';
      host.style.top = clamp(top, 0, win.innerHeight - rect.height) + 'px';
      host.style.right = 'auto';
      host.style.bottom = 'auto';
    }
    function keepVisible() {
      if (host.hidden) return;
      var rect = host.getBoundingClientRect();
      if (rect.width && rect.height) position(rect.left, rect.top);
    }
    header.addEventListener('pointerdown', function(event) {
      if (event.button !== 0 || event.target !== header && event.target !== heading) return;
      var rect = host.getBoundingClientRect();
      pointer = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      header.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    header.addEventListener('pointermove', function(event) {
      if (pointer && pointer.id === event.pointerId) position(event.clientX - pointer.x, event.clientY - pointer.y);
    });
    function endMove(event) {
      if (pointer && pointer.id === event.pointerId) pointer = null;
    }
    header.addEventListener('pointerup', endMove);
    header.addEventListener('pointercancel', endMove);
    header.addEventListener('keydown', function(event) {
      if (event.target !== header || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      var rect = host.getBoundingClientRect();
      var dx = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0;
      var dy = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
      if (event.shiftKey) {
        host.style.width = clamp(rect.width + dx, Math.min(320, win.innerWidth), win.innerWidth - rect.left) + 'px';
        host.style.height = clamp(rect.height + dy, Math.min(240, win.innerHeight), win.innerHeight - rect.top) + 'px';
      } else {
        position(rect.left + dx, rect.top + dy);
      }
      event.preventDefault();
    });
    win.addEventListener('resize', keepVisible);
    var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(keepVisible) : null;
    if (observer) observer.observe(host);
    function closeView() {
      pointer = null;
      controller.close();
      host.hidden = true;
      text.value = '';
      address.value = '';
      status.textContent = '';
    }
    function onAuth(event) {
      var detail = event.detail || {};
      var next = detail.authenticated ? detail.accountScope : '';
      if (next !== accountScope || !detail.authenticated) {
        closeView();
      }
      accountScope = next;
    }
    doc.addEventListener('snfx-auth', onAuth);
    return {
      open: function(binding) {
        returnFocus = doc.activeElement;
        host.hidden = false;
        address.focus();
        return controller.open(binding).catch(function(error) {
          status.textContent = error.message;
          throw error;
        });
      },
      close: closeView,
      isOpen: function() { return !host.hidden; },
      refresh: function() {
        if (host.hidden || host.getAttribute('aria-busy') === 'true'
            || !lastView || !lastView.dashboard || !lastView.dashboard.running) return Promise.resolve(null);
        return controller.request('frame').catch(function(error) { status.textContent = error.message; });
      },
      destroy: function() {
        closeView();
        doc.removeEventListener('snfx-auth', onAuth);
        win.removeEventListener('resize', keepVisible);
        if (observer) observer.disconnect();
        host.remove();
      },
      unavailable: function(message) {
        controller.close();
        host.hidden = false;
        status.textContent = message;
      },
    };
  }
  return { mount: mount, createController: createController, framePoint: framePoint,
    addressUrl: addressUrl, navigationUrl: navigationUrl, isOpenCommand: isOpenCommand, isCloseCommand: isCloseCommand };
});
