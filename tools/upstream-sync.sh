#!/bin/sh
# Brings what TesFlix itself has released into this copy: merges its main branch into the branch checked out here.
# Run by .github/workflows/upstream.yml each day, and by hand:  sh tools/upstream-sync.sh [upstream address] [branch]
#
# What it says, as key=value lines (to $GITHUB_OUTPUT when a workflow runs it, else to the screen):
#   result=none       nothing new upstream
#   result=merged     merged and committed here (not pushed): commits=<how many>, upstream=<its commit>
#   result=conflict   both changed the same lines: nothing is changed here; files=<the files, comma separated>
#
# This copy's own .github folder (its workflows, code owners) is kept as it is: upstream's changes to it are left
# out of the merge, so the copy's image name and its own workflows stay, and a workflow's own token may push the result.
set -eu
UP="${1:-https://github.com/TesFlix/tesflix}"
BR="${2:-main}"
say() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >> "$GITHUB_OUTPUT"; fi; echo "$1"; }

if git remote get-url upstream >/dev/null 2>&1; then git remote set-url upstream "$UP"; else git remote add upstream "$UP"; fi
git fetch --quiet upstream "$BR"
THEIRS="$(git rev-parse "upstream/$BR")"
if git merge-base --is-ancestor "$THEIRS" HEAD; then say "result=none"; exit 0; fi
COUNT="$(git rev-list --count "HEAD..$THEIRS")"

git merge --no-commit --no-ff "$THEIRS" >/dev/null 2>&1 || true
# This copy's .github, whatever upstream did to it.
git reset -q HEAD -- .github >/dev/null 2>&1 || true
git checkout -q HEAD -- .github 2>/dev/null || true
git clean -fdq -- .github
LEFT="$(git diff --name-only --diff-filter=U | tr '\n' ',' | sed 's/,$//')"
if [ -n "$LEFT" ]; then
  git merge --abort 2>/dev/null || git reset -q --hard HEAD
  say "result=conflict"; say "files=$LEFT"; say "commits=$COUNT"; say "upstream=$THEIRS"
  exit 0
fi
if git diff --cached --quiet && ! [ -f .git/MERGE_HEAD ]; then say "result=none"; exit 0; fi
SHORT="$(git rev-parse --short "$THEIRS")"
if [ "$COUNT" = 1 ]; then WORD="1 commit"; else WORD="$COUNT commits"; fi
git commit -q -m "Merge TesFlix $SHORT ($WORD from upstream)"
say "result=merged"; say "commits=$COUNT"; say "upstream=$THEIRS"
