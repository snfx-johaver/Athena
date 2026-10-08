const BASE_URL = 'https://api.agntdata.dev/v1/data/agnt';
const DEFAULT_MAX_COST_CENTS = 10;
const ABSOLUTE_MAX_COST_CENTS = 25;

const COMPANY_FIELDS = [
  'name',
  'domain',
  'description',
  'industry',
  'employee_count_range',
  'employee_count',
  'hq_location',
  'founded_year',
  'linkedin_url',
  'twitter_url',
  'technologies',
  'funding',
  'competitors',
];

const PERSON_FIELDS = [
  'linkedin_url',
  'twitter_url',
  'full_name',
  'first_name',
  'last_name',
  'job_title',
  'seniority',
  'department',
  'company_name',
  'company_domain',
  'location',
];

function requireObject(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  throw new Error('Invalid tool input: expected a JSON object');
}

function boundedCost(value) {
  if (value === undefined) return DEFAULT_MAX_COST_CENTS;
  if (!Number.isFinite(value) || value < 0 || value > ABSOLUTE_MAX_COST_CENTS) {
    throw new Error(`max_cost_cents must be between 0 and ${ABSOLUTE_MAX_COST_CENTS}`);
  }
  return value;
}

function selectedFields(value, allowed) {
  if (value === undefined) return allowed;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('fields must be a non-empty array');
  }
  const unique = [...new Set(value)];
  if (unique.some((field) => !allowed.includes(field))) {
    throw new Error('fields contains a value outside the approved public research set');
  }
  return unique;
}

async function callLead(apiKey, path, body) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      Authorization: ['Bearer', apiKey].join(' '),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload?.error?.code || `HTTP_${response.status}`;
    throw new Error(`agntdata Lead request failed: ${code}`);
  }
  if (!payload || payload.success !== true || payload.data == null) {
    throw new Error('agntdata Lead request returned empty or failed data');
  }
  return payload;
}

export default function register(api) {
  const apiKey = api.pluginConfig.apiKey || process.env.AGNTDATA_API_KEY;
  const requireKey = () => {
    if (apiKey) return apiKey;
    throw new Error('[snfx-agntdata-lead] AGNTDATA_API_KEY is not configured');
  };

  api.registerTool({
    name: 'agntdata_lead_enrich_company',
    description: 'Enrich one company with bounded public firmographic fields.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        linkedin_url: { type: 'string', format: 'uri' },
        fields: { type: 'array', items: { type: 'string', enum: COMPANY_FIELDS } },
        max_cost_cents: {
          type: 'number',
          minimum: 0,
          maximum: ABSOLUTE_MAX_COST_CENTS,
          default: DEFAULT_MAX_COST_CENTS,
        },
      },
      anyOf: [
        { required: ['domain'] },
        { required: ['name'] },
        { required: ['linkedin_url'] },
      ],
      additionalProperties: false,
    },
    execute: async (input) => {
      const params = requireObject(input);
      const identifiers = Object.fromEntries(
        ['domain', 'name', 'linkedin_url']
          .filter((key) => params[key])
          .map((key) => [key, params[key]]),
      );
      return callLead(requireKey(), '/companies/enrich', {
        identifiers,
        fields: selectedFields(params.fields, COMPANY_FIELDS),
        max_cost_cents: boundedCost(params.max_cost_cents),
      });
    },
  });

  api.registerTool({
    name: 'agntdata_lead_enrich_person',
    description: 'Enrich one person by LinkedIn URL with bounded public professional fields.',
    inputSchema: {
      type: 'object',
      properties: {
        linkedin_url: { type: 'string', format: 'uri' },
        fields: { type: 'array', items: { type: 'string', enum: PERSON_FIELDS } },
        max_cost_cents: {
          type: 'number',
          minimum: 0,
          maximum: ABSOLUTE_MAX_COST_CENTS,
          default: DEFAULT_MAX_COST_CENTS,
        },
      },
      required: ['linkedin_url'],
      additionalProperties: false,
    },
    execute: async (input) => {
      const params = requireObject(input);
      return callLead(requireKey(), '/people/enrich', {
        identifiers: { linkedin_url: params.linkedin_url },
        fields: selectedFields(params.fields, PERSON_FIELDS),
        max_cost_cents: boundedCost(params.max_cost_cents),
      });
    },
  });
}
