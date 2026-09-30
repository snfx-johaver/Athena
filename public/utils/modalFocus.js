/*
 * Accessible modal focus management shared by the login dialog and its tests.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.snfxModalFocus = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var FOCUSABLE = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  function visibleFocusable(dialog) {
    return Array.from(dialog.querySelectorAll(FOCUSABLE))
      .filter(function (element) {
        if (element.hidden || element.closest('[hidden]') || element.getAttribute('aria-hidden') === 'true') {
          return false;
        }
        return typeof element.getClientRects !== 'function' || element.getClientRects().length > 0;
      });
  }

  function create(options) {
    var modal = options.modal;
    var dialog = options.dialog;
    var initialFocus = options.initialFocus;
    var background = options.background || [];
    var inerted = [];
    var opener = null;

    function open(trigger) {
      opener = trigger || null;
      inerted = background.filter(function (element) {
        return element !== modal && !element.inert;
      });
      inerted.forEach(function (element) { element.inert = true; });
      modal.setAttribute('aria-hidden', 'false');
      var focusable = visibleFocusable(dialog);
      var target = focusable.indexOf(initialFocus) !== -1 ? initialFocus : focusable[0];
      if (target) target.focus();
    }

    function close(restoreFocus) {
      modal.setAttribute('aria-hidden', 'true');
      inerted.forEach(function (element) { element.inert = false; });
      inerted = [];
      if (restoreFocus !== false && opener && opener.isConnected !== false) opener.focus();
      opener = null;
    }

    function handleKeydown(event) {
      if (event.key === 'Escape') return 'close';
      if (event.key !== 'Tab') return '';
      var focusable = visibleFocusable(dialog);
      if (!focusable.length) {
        event.preventDefault();
        return '';
      }
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (event.shiftKey && event.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return '';
    }

    return { open: open, close: close, handleKeydown: handleKeydown };
  }

  return { create: create, visibleFocusable: visibleFocusable };
});
