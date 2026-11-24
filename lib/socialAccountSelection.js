'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function selectLinkedInAccount(db, username, settings, columns) {
  const shared = settings.linkedin?.sharedConnection === true;
  const id = settings.linkedin?.sharedAccountId;
  if (shared && !id) return null;
  if (shared && !UUID.test(id)) throw new Error('Invalid shared LinkedIn connection');
  const result = await db.query(
    `SELECT ${columns}
     FROM social_accounts a JOIN social_users u ON u.id = a.user_id
     WHERE ${shared ? 'a.id = $1' : 'u.session_username = $1'} AND a.provider = 'linkedin'
     ORDER BY a.updated_at DESC, a.id DESC LIMIT 1`,
    [shared ? id : username]);
  return result.rows[0] || null;
}

module.exports = { selectLinkedInAccount };
