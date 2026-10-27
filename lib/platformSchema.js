'use strict';

function platformSchema(sql, env = process.env) {
  if (env.ATHENA_INSTANCE_MODE !== 'clean') return sql;
  const startMarker = '-- One canonical identity may be available in Scout, OpenClaw, or both.';
  const endMarker = 'CREATE TABLE IF NOT EXISTS frost_widget_layouts';
  const start = sql.indexOf(startMarker), end = sql.indexOf(endMarker);
  if (start < 0 && !/\bINSERT\s+INTO\s+frost_(?:agents|boards)\b/i.test(sql)
      && sql.includes('CREATE TABLE IF NOT EXISTS frost_agents')
      && sql.includes('CREATE TABLE IF NOT EXISTS frost_boards')) return sql;
  if (start < 0 || end <= start || sql.indexOf(startMarker, start + 1) >= 0) {
    throw new Error('Cannot isolate legacy instance seed; refusing clean schema initialization');
  }
  return sql.slice(0, start) + sql.slice(end);
}
module.exports = { platformSchema };
