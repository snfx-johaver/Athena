'use strict';

const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const MAX_DEFINITION_FILES = 20;
const MAX_DEFINITION_BYTES = 2 * 1024 * 1024;

function yamlFiles(entries) {
  return entries
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

async function validateDefinition(directory, name) {
  const filePath = path.join(directory, name);
  const stat = await fs.promises.stat(filePath);
  if (stat.size > MAX_DEFINITION_BYTES) {
    return {
      name,
      valid: false,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      error: 'File exceeds the 2 MiB validation limit',
    };
  }

  const document = YAML.parseDocument(await fs.promises.readFile(filePath, 'utf8'), {
    prettyErrors: false,
    strict: true,
    uniqueKeys: true,
  });
  const keys = document.contents && document.contents.items
    ? document.contents.items
      .map((item) => item && item.key && item.key.value)
      .filter((key) => typeof key === 'string')
    : [];
  const parseError = document.errors[0] || null;
  const location = parseError && Array.isArray(parseError.linePos) && parseError.linePos[0]
    ? ' at line ' + parseError.linePos[0].line
    : '';
  const error = parseError ? ((parseError.code || 'YAML syntax error') + location) : null;
  return {
    name,
    valid: !error,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    keys,
    error,
  };
}

async function inspectDefinitions(directory) {
  try {
    const names = yamlFiles(await fs.promises.readdir(directory, { withFileTypes: true }));
    const visibleNames = names.slice(0, MAX_DEFINITION_FILES);
    const settled = await Promise.allSettled(
      visibleNames.map((name) => validateDefinition(directory, name)),
    );
    const files = settled.map((outcome, index) => outcome.status === 'fulfilled'
      ? outcome.value
      : {
          name: visibleNames[index],
          valid: false,
          size: null,
          modifiedAt: null,
          keys: [],
          error: 'Definition could not be read',
        });
    return {
      available: true,
      count: names.length,
      checked: files.length,
      valid: files.filter((file) => file.valid).length,
      invalid: files.filter((file) => !file.valid).length,
      truncated: names.length > files.length,
      files,
    };
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return {
        available: false,
        count: null,
        checked: 0,
        valid: null,
        invalid: null,
        truncated: false,
        files: [],
        error: 'Workit directory is not available',
      };
    }
    throw err;
  }
}

module.exports = {
  MAX_DEFINITION_FILES,
  MAX_DEFINITION_BYTES,
  inspectDefinitions,
};
