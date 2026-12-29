#!/bin/bash
# Starts a merge of upstream's latest release into this fork, and stops before
# the commit so the conflicts can be resolved. See "Taking upstream's changes"
# in FORK.md.
#
#   bin/sync-upstream.sh [commit]
#
# `commit` is the upstream commit to merge, for when it cannot be found.
# FORK_REMOTE and SYNC_BRANCH override the fork's remote and the branch name.

set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

KEEP_WORKFLOWS="build.yml check.yml docker-fork.yml docs-spelling.yml e2e-test.yml"
# Only used by workflows this fork deletes.
DELETED_FILES=(
  .github/actions/handle-feature-requests.js
  .github/scripts/count-points.mjs
  packages/ci-actions/bin/update-bundle-stats-comment.mjs
)

fail() {
  echo "sync-upstream: $*" >&2
  exit 1
}

[ -z "$(git status --porcelain)" ] || fail "commit or stash your changes first"
git remote get-url upstream > /dev/null 2>&1 ||
  fail "add upstream first: git remote add upstream https://github.com/actualbudget/actual.git"

if [ -z "${FORK_REMOTE:-}" ]; then
  FORK_REMOTE=origin
  if git remote get-url github > /dev/null 2>&1; then FORK_REMOTE=github; fi
fi

git fetch upstream master release
git fetch "$FORK_REMOTE" main

# upstream/release is a squashed copy of a master commit with the versions
# bumped. Merging the copy conflicts everywhere, so find the original.
CUT="${1:-}"
if [ -z "$CUT" ]; then
  while read -r commit; do
    if git diff --quiet "$commit" upstream/release -- . ':!packages/*/package.json'; then
      CUT=$commit
      break
    fi
  done < <(git rev-list -n 1000 upstream/master)
fi
[ -n "$CUT" ] ||
  fail "no master commit matches upstream/release; pass the commit it was cut from"
CUT=$(git rev-parse --verify "$CUT^{commit}")

if git merge-base --is-ancestor "$CUT" "$FORK_REMOTE/main"; then
  echo "Already up to date: $FORK_REMOTE/main contains ${CUT:0:9}."
  exit 0
fi

VERSION=$(git show upstream/release:packages/sync-server/package.json |
  sed -n 's/^  "version": "\(.*\)",$/\1/p')
[ -n "$VERSION" ] || fail "could not read the version from upstream/release"
BRANCH="${SYNC_BRANCH:-sync/upstream-$VERSION}"
if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
  fail "the branch $BRANCH already exists; delete it or set SYNC_BRANCH"
fi

# The post-checkout hook would install dependencies halfway through.
export HUSKY=0

git switch --no-track -c "$BRANCH" "$FORK_REMOTE/main"
# Exits non-zero when there are conflicts, which is expected here.
git merge --no-ff --no-commit "$CUT" || true
git rev-parse -q --verify MERGE_HEAD > /dev/null || fail "the merge did not start"

for file in .github/workflows/*; do
  case " $KEEP_WORKFLOWS " in
    *" ${file##*/} "*) ;;
    *) git rm -qf --ignore-unmatch -- "$file" && rm -f "$file" ;;
  esac
done
for file in "${DELETED_FILES[@]}"; do
  git rm -qf --ignore-unmatch -- "$file"
  rm -f "$file"
done

for file in packages/*/package.json; do
  released=$(git show "upstream/release:$file" 2> /dev/null |
    sed -n 's/^  "version": "\(.*\)",$/\1/p') || true
  [ -n "$released" ] || continue
  sed -i.bak "s/^  \"version\": \".*\",$/  \"version\": \"$released\",/" "$file"
  rm -f "$file.bak"
  if [ -z "$(git ls-files -u -- "$file")" ]; then git add "$file"; fi
done

echo
echo "Merging ${CUT:0:9} ($VERSION) on $BRANCH. Nothing is committed yet."
echo "Conflicts to resolve:"
git diff --name-only --diff-filter=U | sed 's/^/  /'
echo
echo "Next: follow \"Taking upstream's changes\" in FORK.md from step 2."
