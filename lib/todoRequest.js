'use strict';

// To Do questions: what the owner asked for (summary, everything, one list) and how the answer is worded.
// EN and NL stay in step. Requests are matched against the router-normalized turn (lower case, no punctuation).

const SUMMARY = /^(?:what(?:'s| is) on my to[ -]?do[ -]?list|what are my (?:open )?tasks|show my (?:to[ -]?do[ -]?list|tasks)|wat staat er op mijn (?:takenlijst|to[ -]?do[ -]?(?:lijst|list))|wat zijn mijn (?:open )?taken|toon mijn (?:takenlijst|to[ -]?do[ -]?(?:lijst|list)))$/;
const TODO_WORDS = /\b(?:to[ -]?do(?:[ -]?(?:list|lijst))?|tasks?|task list|taken|takenlijst)\b/;
const ALL = /\b(?:show all|show everything|full list|complete list|hele lijst|volledige lijst|alles|allemaal)\b|\ball (?:my )?(?:open )?(?:tasks|to[ -]?dos?)\b|\balle (?:mijn )?(?:open )?(?:taken|to[ -]?do'?s?)\b|\bhele (?:takenlijst|to[ -]?do[ -]?(?:lijst|list))\b|\bfull (?:to[ -]?do[ -]?list|task list)\b/;
const LIST_EN = /^(?:what(?:'s| is| are)(?: there)? (?:on|in)|show(?: me)?|open|check|read) (?:my|the) ([\p{L}\p{N}][\p{L}\p{N} &'-]{0,39}?) list$/u;
const LIST_NL = /^(?:wat (?:staat|is) er (?:op|in)|toon|laat|check|lees|bekijk) (?:mijn|de) ([\p{L}\p{N}][\p{L}\p{N} &'-]{0,39}?) ?lijst(?: zien)?$/u;
const GENERIC_NAME = /^(?:to[ -]?do|todo|tasks?|open tasks?|taken|open taken|taak|my|the|mijn|de|full|hele|volledige|complete)$/;
// Lists that are not To Do lists must not be captured as a list name.
const NOT_TODO_LIST = /(?:play|speel|afspeel|bucket|wish|verlang|guest|gast|mailing|contact|phone|call|inkoop)/;
const OFFER_EN = "Say 'show all' or name a list for more.";
const OFFER_NL = "Zeg 'hele lijst' of noem een lijst voor meer.";
const ACKNOWLEDGEMENT = /^(?:thanks|thank you|thx|ok|okay|yes|no|yep|nope|nice|great|cool|ja|nee|dank|dankje|dankjewel|bedankt|prima|goed|top|oke|hoi|hallo|hello|hi)$/;

function listNameOf(query) {
  const match = LIST_EN.exec(query) || LIST_NL.exec(query);
  const name = match?.[1]?.trim();
  if (!name || GENERIC_NAME.test(name) || NOT_TODO_LIST.test(name)) return null;
  return name;
}

// null when the question is not a To Do question this reader supports.
function parseTodoRequest(query) {
  if (typeof query !== 'string') return null;
  if (SUMMARY.test(query)) return { scope: 'summary' };
  if (ALL.test(query) && TODO_WORDS.test(query)
      && /^(?:show|toon|laat|list|what|wat|geef|open|check)\b/.test(query)) return { scope: 'all' };
  const name = listNameOf(query);
  if (name) return { scope: 'list', name };
  return null;
}

function isNamedListRequest(normalized) {
  return Boolean(listNameOf(normalized));
}

// Read request that continues an earlier answer ending in the "say 'show all'" offer.
function followUpQuery(objective, dialogue, normalize) {
  if (!Array.isArray(dialogue)) return null;
  const last = [...dialogue].reverse().find(message => message?.role === 'assistant'
    && typeof message.content === 'string');
  const nl = last?.content.includes(OFFER_NL);
  if (!last || !nl && !last.content.includes(OFFER_EN)) return null;
  const text = normalize(objective);
  if (!text || text.length > 60) return null;
  if (/^(?:show all|show everything|full list|everything|all|hele lijst|volledige lijst|alles|alle taken)$/.test(text)) {
    return nl ? 'toon alle taken' : 'show all my tasks';
  }
  const match = /^(?:(?:my|the|mijn|de) )?([\p{L}\p{N}][\p{L}\p{N} &'-]*?)(?: list| lijst)?$/u.exec(text);
  let name = match?.[1]?.trim();
  if (!name || name.split(' ').length > 4 || GENERIC_NAME.test(name) || ACKNOWLEDGEMENT.test(name)
      || NOT_TODO_LIST.test(name)) return null;
  if (nl && name.length > 5) name = name.replace(/lijst$/, '');
  return nl ? `wat staat er op mijn ${name} lijst` : `what's on my ${name} list`;
}

const normalizeName = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\b(?:list|lijst)\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Lists whose name equals, contains or is contained by the requested name.
function matchLists(lists, name) {
  const wanted = normalizeName(name);
  if (!wanted) return [];
  const exact = lists.filter(list => normalizeName(list.displayName) === wanted);
  if (exact.length) return exact;
  return lists.filter(list => {
    const actual = normalizeName(list.displayName);
    return actual && (actual.includes(wanted) || wanted.includes(actual));
  });
}

const rankOf = (task, today) => {
  if (task.due && task.due < today) return 0;
  if (task.due === today) return 1;
  if (task.important) return 2;
  return task.due ? 3 : 4;
};

function ordered(tasks, today) {
  return tasks.map((task, index) => ({ task, index, rank: rankOf(task, today) })).sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.rank < 4 && a.task.due !== b.task.due) return (a.task.due || '9999') < (b.task.due || '9999') ? -1 : 1;
    return a.index - b.index;
  }).map(item => item.task);
}

function line(task, language, withList) {
  const parts = [];
  if (withList && task.list) parts.push(task.list);
  if (task.due) parts.push(`${language === 'nl' ? 'deadline' : 'due'} ${task.due}`);
  return `- ${task.title}${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

function counts(tasks, today) {
  return {
    total: tasks.length,
    overdue: tasks.filter(task => task.due && task.due < today).length,
    dueToday: tasks.filter(task => task.due === today).length,
    flagged: tasks.filter(task => task.important).length,
  };
}

function headline(count, language) {
  if (language === 'nl') {
    return `Je hebt ${count.total} open ${count.total === 1 ? 'taak' : 'taken'} (${count.overdue} te laat, `
      + `${count.dueToday} vandaag, ${count.flagged} belangrijk).`;
  }
  return `You have ${count.total} open ${count.total === 1 ? 'task' : 'tasks'} (${count.overdue} overdue, `
    + `${count.dueToday} due today, ${count.flagged} flagged).`;
}

function grouped(tasks, today, language) {
  const groups = new Map();
  for (const task of ordered(tasks, today)) {
    const label = task.list || (language === 'nl' ? 'Taken' : 'Tasks');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(task);
  }
  return [...groups].flatMap(([label, rows]) => [`${label} (${rows.length}):`, ...rows.map(task => line(task, language, false))]);
}

// tasks: [{ title, list, due: 'YYYY-MM-DD' | null, important }]; today: 'YYYY-MM-DD' in the household zone.
function buildTodoAnswer({ tasks, request = { scope: 'summary' }, today, language, limit = 5, offer = true }) {
  const nl = language === 'nl';
  if (!tasks.length) return nl ? 'Je hebt geen open taken.' : 'You have no open tasks.';
  if (request.scope === 'all') return [headline(counts(tasks, today), language), ...grouped(tasks, today, language)].join('\n');
  if (request.scope === 'list') {
    return [headline(counts(tasks, today), language), ...grouped(tasks, today, language)].join('\n');
  }
  const top = ordered(tasks, today).slice(0, limit);
  const lines = [headline(counts(tasks, today), language), ...top.map(task => line(task, language, true))];
  if (offer && tasks.length > top.length) lines.push(nl ? OFFER_NL : OFFER_EN);
  return lines.join('\n');
}

module.exports = { parseTodoRequest, isNamedListRequest, followUpQuery, matchLists, buildTodoAnswer, OFFER_EN, OFFER_NL };
