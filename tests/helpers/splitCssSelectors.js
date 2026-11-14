'use strict';

function splitCssSelectors(group) {
  const selectors = [];
  const nesting = [];
  let quote = null;
  let start = 0;
  for (let i = 0; i < group.length; i++) {
    const char = group[i];
    if (char === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(' || char === '[') {
      nesting.push(char);
    } else if (char === ')' || char === ']') {
      if (nesting.pop() !== (char === ')' ? '(' : '[')) {
        throw new Error('Unbalanced CSS selector');
      }
    } else if (char === ',' && nesting.length === 0) {
      selectors.push(group.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || nesting.length) throw new Error('Unterminated CSS selector');
  selectors.push(group.slice(start).trim());
  if (selectors.some(selector => !selector)) throw new Error('Empty CSS selector');
  return selectors;
}

module.exports = { splitCssSelectors };
