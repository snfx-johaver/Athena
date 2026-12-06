(function (root) {
  'use strict';
  const columns = {
    name: ['Name', 160], emails: ['Email', 190], phones: ['Phone', 130],
    company: ['Company', 110], jobTitle: ['Job title', 110], account: ['Account', 150], provider: ['Provider', 64],
    givenName: ['First name', 130], middleName: ['Middle name', 130], familyName: ['Last name', 130],
    prefix: ['Title', 80], suffix: ['Suffix', 80], nickname: ['Nickname', 130],
    department: ['Department', 130], office: ['Office', 130], addresses: ['Addresses', 240],
    birthday: ['Birthday', 120], websites: ['Websites', 180], notes: ['Notes', 240],
    health: ['Health', 180],
  };
  const defaultColumns = () => Object.entries(columns).slice(0, 7).map(([key, [, width]]) => ({ key, width }));
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  function validateColumns(value) {
    if (!Array.isArray(value) || !value.length || value.length > Object.keys(columns).length
        || !value.some(item => item?.key === 'name') || new Set(value.map(item => item?.key)).size !== value.length
        || value.some(item => !record(item) || !Object.hasOwn(columns, item.key)
          || Object.keys(item).some(key => !['key', 'width'].includes(key))
          || !Number.isInteger(item.width) || item.width < 48 || item.width > 800)) {
      throw new Error('Invalid Contacts columns. Keep Name and choose widths from 48 to 800 pixels.');
    }
    return value.map(item => ({ key: item.key, width: item.width }));
  }
  function validateContactsConfig(value) {
    if (!record(value) || Object.keys(value).some(key => !['columns', 'savedLayouts', 'defaultLayoutId', 'dismissedPairs'].includes(key))
        || !Array.isArray(value.savedLayouts) || value.savedLayouts.length > 20
        || typeof value.defaultLayoutId !== 'string') throw new Error('Invalid Contacts layout preferences.');
    const ids = new Set();
    const savedLayouts = value.savedLayouts.map(saved => {
      if (!record(saved) || Object.keys(saved).some(key => !['id', 'name', 'columns'].includes(key))
          || typeof saved.id !== 'string' || !/^contacts-[a-f0-9-]{36}$/.test(saved.id) || ids.has(saved.id)
          || typeof saved.name !== 'string' || !saved.name.trim() || saved.name.length > 48
          || /[\u0000-\u001f\u007f]/.test(saved.name)) throw new Error('Invalid saved Contacts layout.');
      ids.add(saved.id);
      return { id: saved.id, name: saved.name.trim(), columns: validateColumns(saved.columns) };
    });
    if (value.defaultLayoutId && !ids.has(value.defaultLayoutId)) throw new Error('Contacts default layout was not found.');
    const dismissedPairs = value.dismissedPairs === undefined ? [] : value.dismissedPairs;
    const validKey = key => {
      if (typeof key !== 'string' || key.length > 2400) return false;
      try {
        const parts = JSON.parse(key);
        return Array.isArray(parts) && parts.length === 2 && parts.every(part =>
          typeof part === 'string' && part && !/[\u0000-\u001f\u007f]/.test(part));
      } catch { return false; }
    };
    if (!Array.isArray(dismissedPairs) || dismissedPairs.length > 500 || dismissedPairs.some(pair =>
      !Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1] || !pair.every(validKey))) {
      throw new Error('Invalid dismissed Contacts pairs (maximum 500).');
    }
    return { columns: validateColumns(value.columns), savedLayouts, defaultLayoutId: value.defaultLayoutId,
      ...(dismissedPairs.length ? { dismissedPairs: dismissedPairs.map(pair => [...pair].sort()) } : {}) };
  }
  const api = Object.freeze({ columns, defaultColumns, validateContactsConfig });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CommunicationContactsConfig = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
