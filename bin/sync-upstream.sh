#!/bin/bash
# Moves this fork's commits onto an upstream release, on a new branch. Backs up
# main first and never pushes it. See "Taking upstream's changes" in FORK.md.
#
#   bin/sync-upstream.sh [tag or commit]   # default: the newest release tag
#   bin/sync-upstream.sh --finish          # after resolving conflicts
#
# FORK_REMOTE overrides the fork's remote.

set -euo pipefail

main() {
  cd "$(git rev-parse --show-toplevel)"

  KEEP_WORKFLOWS="build.yml check.yml docker-fork.yml docs-spelling.yml e2e-test.yml"

  # The post-checkout hook would install dependencies halfway through.
  export HUSKY=0

  fail() {
    echo "sync-upstream: $*" >&2
    exit 1
  }

  version_of() {
    git show "$1:packages/sync-server/package.json" |
      sed -n 's/^  "version": "\(.*\)",$/\1/p'
  }

  remote_sha() {
    git ls-remote "$FORK_REMOTE" "refs/heads/$1" | cut -f 1
  }

  push() {
    if bin/with-actual-github.sh --check > /dev/null 2>&1; then
      bin/with-actual-github.sh git push "$FORK_REMOTE" "$1"
    else
      git push "$FORK_REMOTE" "$1"
    fi
  }

  # Deletes workflows upstream added, inside the fork's own CI commit.
  finish() {
    local base file ci_commit
    if [ -d "$(git rev-parse --git-path rebase-merge)" ] ||
      [ -d "$(git rev-parse --git-path rebase-apply)" ]; then
      fail "the rebase is not finished; resolve it and run git rebase --continue"
    fi
    case "$(git branch --show-current)" in
      sync/*) ;;
      *) fail "not on a sync branch; check out the branch bin/sync-upstream.sh created" ;;
    esac
    [ -z "$(git status --porcelain)" ] || fail "commit or stash your changes first"
    base=$(git merge-base HEAD upstream/release)

    for file in .github/workflows/*; do
      [ -e "$file" ] || continue
      case " $KEEP_WORKFLOWS " in
        *" ${file##*/} "*) ;;
        *) git rm -q -- "$file" ;;
      esac
    done
    if ! git diff --cached --quiet; then
      # The commit that added docker-fork.yml is the fork's CI commit.
      ci_commit=$(git log --diff-filter=A --format=%H "$base..HEAD" \
        -- .github/workflows/docker-fork.yml | tail -n 1)
      [ -n "$ci_commit" ] || fail "could not find the commit that added docker-fork.yml"
      git commit -q --fixup="$ci_commit"
      if ! GIT_SEQUENCE_EDITOR=: git rebase -q -i --autosquash "$base"; then
        # Keep the deletions as a commit of their own.
        git rebase --abort 2> /dev/null || true
        git commit -q --amend -m "[AI] Remove workflows the fork does not use"
      fi
    fi

    echo
    echo "$(git branch --show-current) is upstream $(version_of HEAD) plus" \
      "$(git rev-list --count "$base..HEAD") commits. main has not been pushed."
    echo "Next: follow \"Taking upstream's changes\" in FORK.md from step 3."
  }

  if [ -z "${FORK_REMOTE:-}" ]; then
    FORK_REMOTE=origin
    if git remote get-url github > /dev/null 2>&1; then FORK_REMOTE=github; fi
  fi
  git remote get-url upstream > /dev/null 2>&1 ||
    fail "add upstream first: git remote add upstream https://github.com/actualbudget/actual.git"

  if [ "${1:-}" = "--finish" ]; then
    finish
    exit 0
  fi

  [ -z "$(git status --porcelain)" ] || fail "commit or stash your changes first"
  git fetch --tags upstream "+release:refs/remotes/upstream/release"
  git fetch "$FORK_REMOTE" "+main:refs/remotes/$FORK_REMOTE/main"

  TARGET="${1:-}"
  if [ -z "$TARGET" ]; then
    TARGET=$(git tag -l --merged upstream/release --sort=v:refname |
      grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | tail -n 1 || true)
    [ -n "$TARGET" ] || fail "no release tag found on upstream's release branch"
  fi
  TARGET_SHA=$(git rev-parse --verify --quiet "$TARGET^{commit}") ||
    fail "$TARGET is not a known tag or commit"
  git merge-base --is-ancestor "$TARGET_SHA" upstream/release ||
    fail "$TARGET is not on upstream's release branch"

  MAIN=$(git rev-parse "$FORK_REMOTE/main")
  if git merge-base --is-ancestor "$TARGET_SHA" "$MAIN"; then
    echo "Already up to date: main contains $TARGET."
    exit 0
  fi

  # From history, not the nearest tag: main may sit on a release commit that was
  # tagged later or never.
  BASE=$(git merge-base "$MAIN" upstream/release)
  git merge-base --is-ancestor "$BASE" "$TARGET_SHA" ||
    fail "$TARGET is older than main's base ${BASE:0:9}"
  [ -z "$(git rev-list --merges "$BASE..$MAIN")" ] ||
    fail "main has merge commits after ${BASE:0:9}"

  NEW_VERSION=$(version_of "$TARGET_SHA")
  OLD_VERSION=$(version_of "$MAIN")
  [ -n "$NEW_VERSION" ] && [ -n "$OLD_VERSION" ] ||
    fail "could not read the versions from packages/sync-server/package.json"

  BRANCH="sync/v$NEW_VERSION"
  if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
    fail "the branch $BRANCH already exists; rename or delete it first"
  fi

  # main moves between releases, so a name can already hold an older backup.
  NAME="fork/v$OLD_VERSION"
  BACKUP=$NAME
  n=2
  while existing=$(remote_sha "$BACKUP") && [ -n "$existing" ] && [ "$existing" != "$MAIN" ]; do
    BACKUP="$NAME-$n"
    n=$((n + 1))
  done
  [ "$existing" = "$MAIN" ] ||
    push "$MAIN:refs/heads/$BACKUP" ||
    fail "could not push the backup $BACKUP; nothing was changed"
  [ "$(remote_sha "$BACKUP")" = "$MAIN" ] ||
    fail "the backup $BACKUP did not reach $FORK_REMOTE; nothing was changed"
  echo "Backed up main (${MAIN:0:9}) to $BACKUP."

  git switch --no-track -c "$BRANCH" "$MAIN"
  if ! git rebase --onto "$TARGET_SHA" "$BASE"; then
    echo
    echo "Resolve the conflicts, git add them and run git rebase --continue."
    echo "When the rebase is done, run bin/sync-upstream.sh --finish."
    exit 1
  fi
  finish
}

main "$@"
