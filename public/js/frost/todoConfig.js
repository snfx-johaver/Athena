(function (root) {
  'use strict';
  function validateTodoConfig(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => key !== 'accountId')
        || typeof value.accountId !== 'string' || value.accountId.length > 120
        || !/^[A-Za-z0-9._:-]*$/.test(value.accountId)) throw new Error('Invalid To Do account preferences.');
    return { accountId: value.accountId };
  }
  const api = Object.freeze({ validateTodoConfig });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FrostTodoConfig = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
