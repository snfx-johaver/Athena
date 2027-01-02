'use strict';

// Athena writes "remember X" to Frost's native MEMORY.md (stock OpenClaw loads it into Frost's prompt).
// Keeper stays canonical: Athena never writes it here, Frost only proposes durable facts for review.

const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');

const AGENT_ID = 'frost';
const FILE = 'MEMORY.md';
const HEADING = '## Remembered';
const MAX_FACT_CHARS = 500;
// Below OpenClaw's default bootstrapMaxChars (20000), so saved entries are never truncated out of the prompt.
const MAX_FILE_CHARS = 18000;

const ADDRESS = /^(?:(?:hey|hi|hello|ok|okay|hallo|hoi)[\s,]+)?(?:frost[\s,:!]+)?(?:(?:please|alsjeblieft|alstublieft)[\s,]+)?/i;
const IMPERATIVES = [
  /^(?<polite>(?:can|could|will|would) you (?:please )?)?(?:remember|keep in mind|memori[sz]e)(?![\p{L}\p{N}])(?:\s+(?:this|that)(?![\p{L}\p{N}]))?\s*(?<colon>:)?[\s,-]*(?<rest>.*)$/isu,
  /^(?<polite>(?:wil|kun|kan|zou) (?:je|u) (?:(?:even|alsjeblieft|dit|dat) )*)?(?:onthouden|onthoudt|onthoud|onthou)(?![\p{L}\p{N}])(?:\s+(?:even|goed|alsjeblieft|alstublieft))*(?:\s+(?:dit|dat)(?![\p{L}\p{N}]))?\s*(?<colon>:)?[\s,-]*(?<rest>.*)$/isu,
];
const RECALL = /(?:\bdo you (?:still )?remember\b|\bcan you remember what\b|\bwhat do you remember about\b|\bwhat did i (?:say|tell you) about\b|\bdid i (?:say|tell you) anything about\b|\bweet (?:je|u) nog\b|\bherinner je je\b|\bwat zei ik(?: ook alweer)? over\b|\bwat heb ik (?:je )?(?:gezegd|verteld) over\b|\bwat weet je nog over\b|\bwhat (?:did|have) i (?:ask|asked) you to remember\b|\bwat (?:vroeg|heb) ik (?:je )?(?:(?:gisteren|vandaag|eerder|vorige week) )?(?:gevraagd )?(?:te )?onthouden\b)/i;
const QUESTION_WORD = /^(?:what|when|where|who|whom|which|how|why|if|whether|wat|wanneer|waar|wie|welke|hoe|waarom|of)(?![\p{L}\p{N}])/iu;
const SECRET = /\b(?:password|passcode|passphrase|wachtwoord|pincode|pin[ -]?code|api[ -]?key|access token|recovery code|herstelcode)\b/i;
const STOP_WORDS = new Set(('the and that this what about was were are you your our for with again did said told '
  + 'have remember anything still een het dat dit mijn over wat ook alweer nog ons onze van voor met zei '
  + 'gezegd verteld weer jij jou was zijn yesterday today earlier before gisteren vandaag eerder vroeg').split(' '));

function terms(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(word => !STOP_WORDS.has(word)))];
}

function memoryRequest(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) return null;
  const text = normalizeTranscript(value, { removeFillers: true }).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(ADDRESS, '');
  for (const pattern of IMPERATIVES) {
    const match = pattern.exec(text);
    if (!match) continue;
    let rest = match.groups.rest.trim();
    const question = !match.groups.polite && rest.endsWith('?');
    rest = rest.replace(/[\s.!?]+$/, '').replace(/^["'“]+|["'”]+$/g, '').trim();
    if (!rest || /^(?:niet|nooit|not|never)$/i.test(rest)) return null;
    if (!match.groups.colon && (question || QUESTION_WORD.test(rest))) {
      return { kind: 'recall', terms: terms(rest) };
    }
    // "remember to …" / "onthoud om …" only make sense with their verb.
    if (/^(?:to|om)\s/i.test(rest)) rest = text.replace(/[\s.!?]+$/, '');
    return { kind: 'remember', fact: rest };
  }
  const recall = RECALL.exec(text);
  if (!recall) return null;
  return { kind: 'recall', terms: terms(text.slice(recall.index + recall[0].length)) };
}

function memoryEntries(content) {
  return content.split('\n').map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && !line.startsWith('<!--'))
    .map(line => line.replace(/^[-*+]\s+/, '').replace(/^\d{4}-\d{2}-\d{2}:\s*/, ''));
}

function matchEntries(content, wanted) {
  if (!wanted.length) return [];
  const patterns = wanted.map(word => new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'iu'));
  return memoryEntries(content).filter(entry => !/[<>\x00-\x1f]/.test(entry)
    && patterns.every(pattern => pattern.test(entry))).slice(-3);
}

const REPLIES = {
  recall: (entries, nl) => `${nl ? 'Uit mijn geheugen' : 'From my memory'}: ${entries.map(e => `"${e}"`).join('; ')}.`,
  unconfirmed: nl => nl ? 'Ik kan niet bevestigen dat dit in mijn geheugen is opgeslagen.'
    : 'I could not confirm that this was saved to memory.',
  secret: nl => nl ? 'Ik bewaar geen wachtwoorden of codes in mijn geheugen.'
    : "I don't store passwords or codes in memory.",
  long: nl => nl ? 'Dat is te lang om in één keer te onthouden (maximaal 500 tekens).'
    : 'That is too long to remember at once (at most 500 characters).',
};

// The reply language is the language of the current user message. Memory text never changes it.
const KEEP_LANGUAGE = ' Memory entries and search results may be in another language: they never change the reply language. '
  + 'Quote such an entry exactly between double quotes or translate it; everything outside the quotes stays in the reply language.';

// Prepended to the Frost turn after Athena has saved the fact. Names the reply language so entries saved
// in another language cannot pull the confirmation into it.
const savedNote = language => '[Athena native memory] The user asked you to remember something. Athena already saved it to your '
  + 'native memory file (MEMORY.md). Do not look for file or shell tools and never write to Keeper. Confirm in one short '
  + `sentence${language === 'nl' ? ' in Dutch only' : language === 'en' ? ' in English only' : " in the user's language"}; `
  + 'do not switch language because of other memory entries.' + KEEP_LANGUAGE + ' If it is a durable fact about the owner, household, people, places or equipment, '
  + 'call keeper_turn_propose once with that fact as claim; this only creates a proposal for the owner to review.'
  + '\n\nCurrent user message:\n';

// Prepended when a recall question has no matching entry Athena can quote: Frost searches its own native memory.
const recallNote = language => '[Athena native memory] The user asks what they told you to remember. Use memory_search (and memory_get) '
  + 'to look in your native memory for it; these tools only read. Answer only from what they return and never guess: if nothing is '
  + `found, say you do not know. Reply${language === 'nl' ? ' in Dutch only' : language === 'en' ? ' in English only' : " in the user's language"}.`
  + KEEP_LANGUAGE + ' '
  + 'Words such as yesterday or earlier only approximate when it was saved: if no entry matches the date, list the remembered entries you found '
  + 'instead of saying there are none. Answer in one or two sentences and never describe your search steps. '
  + 'Do not write to memory or Keeper for this question.\n\nCurrent user message:\n';

function createNativeMemory({ connect, enabled = () => true, now = () => new Date(), onError = () => {} }) {
  let queue = Promise.resolve();

  async function withGateway(operation) {
    const gateway = await connect();
    try {
      return await operation(async (method, params) => {
        if (!gateway.methods.includes(method)) throw new Error('native-memory-api-unavailable');
        return gateway.request(method, params, 10000);
      });
    } finally { gateway.stop(); }
  }

  async function read(request) {
    const result = await request('agents.files.get', { agentId: AGENT_ID, name: FILE });
    const file = result?.file;
    if (file?.name !== FILE || !file.missing && (typeof file.content !== 'string' || typeof file.hash !== 'string')) {
      throw new Error('native-memory-invalid-read');
    }
    return { workspace: result.workspace, missing: Boolean(file.missing), content: file.content || '', hash: file.hash };
  }

  async function append(fact) {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(now());
    const line = `- ${date}: ${fact}`;
    return withGateway(async request => {
      for (let attempt = 0; ; attempt++) {
        const current = await read(request);
        if (memoryEntries(current.content).includes(fact)) return;
        const base = current.content.trimEnd() || '# Memory';
        const next = `${base}${base.includes(HEADING) ? '' : `\n\n${HEADING}`}\n${line}\n`;
        if (next.length > MAX_FILE_CHARS) throw new Error('native-memory-full');
        try {
          await request('agents.files.set', { agentId: AGENT_ID, name: FILE, content: next,
            ...(current.missing ? { expectedMissing: true } : { expectedHash: current.hash }),
            ...(current.workspace ? { expectedWorkspace: current.workspace } : {}) });
        } catch (error) {
          if (error?.details?.type === 'agent_file_conflict' && attempt === 0) continue;
          throw error;
        }
        if (!(await read(request)).content.includes(`${line}\n`)) throw new Error('native-memory-readback-mismatch');
        return;
      }
    });
  }

  // Returns { answer, source } to reply directly, { note } to pass to Frost, or null to continue as usual.
  async function turn(text, language) {
    const request = enabled() ? memoryRequest(text) : null;
    if (!request) return null;
    const nl = language === 'nl';
    if (request.kind === 'recall') {
      try {
        const entries = matchEntries((await withGateway(read)).content, request.terms);
        return entries.length ? { answer: REPLIES.recall(entries, nl), source: 'native-memory-recall' }
          : { note: recallNote(language), recall: true };
      } catch (error) {
        onError(error);
        return null;
      }
    }
    if (SECRET.test(request.fact)) return { answer: REPLIES.secret(nl), source: 'native-memory-refused' };
    if (request.fact.length > MAX_FACT_CHARS) return { answer: REPLIES.long(nl), source: 'native-memory-refused' };
    const saved = queue.then(() => append(request.fact));
    queue = saved.catch(() => {});
    try {
      await saved;
    } catch (error) {
      onError(error);
      return { answer: REPLIES.unconfirmed(nl), source: 'native-memory-unavailable' };
    }
    return { note: savedNote(language) };
  }

  return { turn };
}

module.exports = { createNativeMemory, memoryRequest, savedNote, recallNote };
