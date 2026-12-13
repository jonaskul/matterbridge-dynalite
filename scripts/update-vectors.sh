#!/usr/bin/env bash
# Take the shared DyNet test vectors (vectors/vectors.json of jonaskul/dynet-py, a private repo)
# at a tag into test/vectors/vectors.json, and note which in test/vectors/VERSION (the tag and
# the file's sha256; the tests check the hash).
#
#   scripts/update-vectors.sh v0.2.0
#
# This repository is public: before taking a new tag, look at the diff for anything that names
# a site (addresses, MACs, names). Change the vectors in dynet-py, not here.
set -euo pipefail

ref="${1:?usage: scripts/update-vectors.sh <tag of jonaskul/dynet-py>}"
repo="jonaskul/dynet-py"
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/test/vectors/vectors.json"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh api "repos/$repo/contents/vectors/vectors.json?ref=$ref" -H "Accept: application/vnd.github.raw" > "$tmp/vectors.json"
else
  git -C "$tmp" init -q
  git -C "$tmp" fetch -q --depth 1 "https://github.com/$repo" "$ref"
  git -C "$tmp" show FETCH_HEAD:vectors/vectors.json > "$tmp/vectors.json"
fi

version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$tmp/vectors.json")"
# A tag made before its version was merged names older vectors: refuse it.
if [[ "$ref" == v[0-9]* && "$ref" != "v$version" ]]; then
  echo "$ref holds vectors $version, not ${ref#v}: was the tag made before the version was merged?" >&2
  exit 1
fi
mkdir -p "$(dirname "$out")"
cp "$tmp/vectors.json" "$out"
hash="$(sha256sum "$out" | cut -d' ' -f1)"
echo "$ref $hash" > "$root/test/vectors/VERSION"
echo "test/vectors/vectors.json is now dynet-py's vectors $version ($ref). Look at the diff, run the tests, then open the PR."
