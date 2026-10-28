#!/usr/bin/env node
'use strict';

/**
 * prebump hook for commit-and-tag-version.
 *
 * Prints an explicit release version when a commit since the last tag carries
 * a `Release-As: <version>` Git trailer, and prints nothing otherwise.
 *
 * Why this exists
 * ---------------
 * The changelog writer bundled with commit-and-tag-version already recognises
 * a `Release-As:` footer and adds a heading for it. The version bump does not:
 * it only reads the `--release-as` CLI flag or the stdout of this hook. So on
 * a repository without this hook the footer produces a CHANGELOG that claims
 * one version while package.json and the git tag say another -- the two
 * disagree silently and the release looks fine until someone compares them.
 *
 * This hook closes that gap, so the footer means the same thing everywhere.
 *
 * It matters for a major release in particular. Conventional Commits can only
 * reach a major bump through `BREAKING CHANGE:`, which is a claim about
 * compatibility, not about version numbering. A release that is major for
 * product reasons but breaks nothing has no honest way to say so otherwise --
 * and inventing a breaking change to move a number would put a false entry in
 * the changelog forever.
 *
 * Printing nothing is the normal case and leaves the usual Conventional
 * Commits behaviour completely untouched.
 */

const { execFileSync } = require('node:child_process');

// Kept deliberately close to the writer's own regex so the bump and the
// changelog can never disagree about what counts as a footer.
const RELEASE_AS = /^[ \t]*Release-As:[ \t]*v?([0-9]+\.[0-9]+\.[0-9A-Za-z]+(?:-[0-9A-Za-z.]+)?)[ \t]*$/im;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function lastTag() {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', 'v*']).trim();
  } catch {
    return null; // no tags yet: scan the whole history
  }
}

function main() {
  let log;
  try {
    const tag = lastTag();
    const range = tag ? `${tag}..HEAD` : 'HEAD';
    log = git(['log', range, '--format=%(trailers:key=Release-As)%x00']);
  } catch {
    return; // not a git checkout, or no commits -- say nothing
  }

  // git log is newest-first, so the first match is the most recent
  // instruction. A later commit overrides an earlier one, which is the
  // behaviour you want if a release is re-targeted before it ships.
  for (const message of log.split('\0')) {
    const found = message.match(RELEASE_AS);
    if (found) {
      process.stdout.write(found[1]);
      return;
    }
  }
}

main();
