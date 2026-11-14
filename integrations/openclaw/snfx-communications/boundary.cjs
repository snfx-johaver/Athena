'use strict';

const SIGNAL_READS = new Set(['fetch_messages', 'get_contacts', 'list_groups', 'prompts_get', 'prompts_list',
  'resources_list', 'resources_read', 'download_attachment']);
const WHATSAPP_READS = new Set(['get_connection_status', 'list_chats', 'list_messages', 'search_messages',
  'search_contacts', 'get_tool_info', 'get_group_info', 'get_joined_groups', 'get_user_info', 'is_on_whatsapp',
  'get_profile_picture', 'prompts_get', 'prompts_list', 'resources_list', 'resources_read']);
const MESSAGING_CORE_DENY = Object.freeze(['message', 'whatsapp_call', 'whatsapp_login']);
const MESSAGING_MCP_INCLUDE = Object.freeze({
  whatsapp: Object.freeze(['get_connection_status', 'list_chats', 'list_messages', 'search_messages', 'search_contacts',
    'get_user_info', 'is_on_whatsapp', 'get_profile_picture', 'get_tool_info']),
  signal: Object.freeze(['fetch_messages', 'get_contacts']),
});

function hasCoreMessagingDenials(config) {
  if (!Array.isArray(config?.tools?.deny) || !MESSAGING_CORE_DENY.every(name => config.tools.deny.includes(name))) return false;
  for (const [name, allowed] of Object.entries(MESSAGING_MCP_INCLUDE)) {
    const server = config.mcp?.servers?.[name];
    if (!server || server.enabled === false) continue;
    const filter = server.toolFilter;
    if (!filter || !Array.isArray(filter.include) || !filter.include.length
        || filter.include.some(tool => !allowed.includes(tool))
        || Object.keys(filter).some(key => !['include', 'exclude'].includes(key))
        || filter.exclude !== undefined && (!Array.isArray(filter.exclude)
          || filter.exclude.some(tool => typeof tool !== 'string'))) return false;
  }
  return true;
}

function communicationOperation(event, normalizeChannel = value => value.trim().toLowerCase()) {
  const name = typeof event.toolName === 'string' ? event.toolName.trim().toLowerCase() : undefined;
  if (name === 'message') {
    const channel = typeof event.params?.channel === 'string' && normalizeChannel(event.params.channel);
    if (channel && !['signal', 'whatsapp', 'all'].includes(channel)) return null;
    return 'native';
  }
  if (['whatsapp_call', 'whatsapp_login'].includes(name)) return 'unsupported';
  for (const [prefix, reads] of [['signal__', SIGNAL_READS], ['whatsapp__', WHATSAPP_READS]]) {
    if (typeof name === 'string' && name.startsWith(prefix)) {
      const operation = name.slice(prefix.length);
      if (reads.has(operation)) return 'read';
      return name === 'whatsapp__send_message' ? 'whatsapp' : 'unsupported';
    }
  }
  return null;
}

module.exports = { communicationOperation, MESSAGING_CORE_DENY, MESSAGING_MCP_INCLUDE, hasCoreMessagingDenials };
