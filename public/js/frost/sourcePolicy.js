(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostSourcePolicy = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function affirmative(text, pattern) {
    return [...text.matchAll(pattern)].some(match => {
      const before = text.slice(0, match.index).split(/[.!?;\n]/).at(-1);
      return !/\b(?:do\s+not|don't|never|without|no|not|rather\s+than)\s+(?:(?:use|using|perform|performing|a|the|any|live|public|web|online|official|canonical)\s+){0,6}$/i.test(before);
    });
  }

  // Shared with the existing ENVOY public-research execution contract.
  function publicResearchForObjective(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 8000);
    return affirmative(text, /\b(?:web[_-]search|research(?:ing)?|search(?:ing)?|find|look[\s_-]+up)\b/gi)
      && affirmative(text, /\b(?:web[_-]search|public|web|online|internet|official|canonical)\b/gi);
  }

  function sourceRequestPolicy(value) {
    const text = String(value || '').slice(0, 10000).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
      .replace(/"[^"]*"|`[^`]*`|(?<![a-z])'[^'\n]+'(?![a-z])/gi, '');
    const researchDirective = /(?:^|[.!?;\n])\s*(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:find|look\s+up|research|search|browse)\b/i.test(text);
    const researchDenied = /(?:^|[.!?;\n])\s*(?:please\s+)?(?:do not|don't|never)\s+(?:(?:perform|use)\s+(?:(?:a|live|public)\s+)*web[_ -]search|search\s+(?:online|(?:the\s+)?(?:public\s+)?web|(?:public|official)\s+(?:sources?|documentation|docs))|browse\s+(?:the\s+)?web|research\s+(?:(?:the|any|latest|current|official|public|canonical)\s+)*(?:documentation|docs|sources?))\b/i.test(text)
      || /\bwithout\s+(?:(?:using|performing|a|live|public)\s+)*web[_ -]search\b/i.test(text)
      || (!researchDirective && /^\s*(?:please\s+)?(?:translate\b|(?:summari[sz]e|rewrite|explain)\s+(?:this|these|the\s+(?:following|supplied|provided))\b)/i.test(text));
    const publicDirective = researchDirective && publicResearchForObjective(text) && affirmative(text,
      /\b(?:(?:official|canonical|authoritative)\s+(?:public\s+)?(?:documentation|docs|sources?|websites?)|public\s+(?:sources?|documentation|docs|web)|(?:on|search|browse)\s+(?:the\s+)?web)\b/gi);
    const excludesPrivate = /(?:^|[.!?;\n])\s*(?:please\s+)?(?:do not|don't|never)\s+(?:access|use|query|read|search)\s+(?:any\s+)?(?:private|internal|personal|local)\s+(?:sources?|data|tools?|integrations?|mcp)\b/i.test(text)
      || /(?:^|[.!?;\n])\s*(?:please\s+)?(?:use|consult|search)\s+(?:only\s+public\s+(?:sources?|documentation|docs)|public\s+(?:sources?|documentation|docs)\s+only)\b/i.test(text);
    return { publicOnly: publicDirective || excludesPrivate, research: !researchDenied && publicDirective,
      researchDenied, requestText: text };
  }

  return { publicResearchForObjective, sourceRequestPolicy };
}));
