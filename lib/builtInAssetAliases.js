'use strict';

const path = require('node:path');

const ASSET_ALIASES = Object.freeze({
  '/images/agents/curator-tag.png': '/images/agents/curator.png',
  '/images/agents/grid-tag.png': '/images/agents/grid.png',
  '/images/agents/heart-tag.png': '/images/agents/hearth.png',
  '/images/fox-head-3d-2.png': '/images/fox3.png',
  '/images/fox-head-3d-3.png': '/images/fox.png',
  '/models/fox-white.glb': '/models/fox.glb',
});

function createBuiltInAssetAliases(publicDir) {
  return (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    let pathname;
    try {
      pathname = decodeURIComponent(req.path);
    } catch (error) {
      if (error instanceof URIError) error.status = 400;
      return next(error);
    }
    const target = Object.hasOwn(ASSET_ALIASES, pathname) ? ASSET_ALIASES[pathname] : null;
    if (!target) return next();
    return res.sendFile(target.slice(1), {
      root: publicDir,
      maxAge: process.env.NODE_ENV === 'production' ? '7d' : '0',
      immutable: process.env.NODE_ENV === 'production',
    }, error => { if (error) next(error); });
  };
}

function includeAssetAliases(files, directory) {
  const directoryPath = `/${directory}`;
  const aliases = Object.entries(ASSET_ALIASES)
    .filter(([alias, target]) => path.posix.dirname(alias) === directoryPath && files.includes(path.posix.basename(target)))
    .map(([alias]) => path.posix.basename(alias));
  return [...new Set([...files, ...aliases])];
}

module.exports = { ASSET_ALIASES, createBuiltInAssetAliases, includeAssetAliases };
