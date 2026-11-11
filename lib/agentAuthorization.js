'use strict';

const RANK = Object.freeze({ observe: 0, prepare: 1, execute: 2 });

function authorizationSatisfies(granted, required) {
  return Object.hasOwn(RANK, granted) && Object.hasOwn(RANK, required)
    && RANK[granted] >= RANK[required];
}

module.exports = { authorizationSatisfies };
