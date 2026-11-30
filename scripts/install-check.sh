#!/usr/bin/env bash
# Installs the published skill exactly as users do (npx skills add, from GitHub main) into a throwaway
# project and HOME, then checks that the installed files hash to the same content hash as skills/countersign
# here. Run it right before registering: the registered version is that content hash, so an installer that
# added or changed a file would make every user's pre-flight say "not registered".
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/home" "$WORK/proj"
(cd "$WORK/proj" && HOME="$WORK/home" npm_config_cache="${npm_config_cache:-$HOME/.npm}" CI=1 \
  npx -y skills add https://github.com/kaustubh76/countersign --skill countersign -y -a claude-code >/dev/null)
INSTALLED="$WORK/proj/.claude/skills/countersign"
[ -f "$INSTALLED/SKILL.md" ] && [ -f "$INSTALLED/scripts/countersign.mjs" ] || { echo "✗ install did not produce the skill"; exit 1; }
hash() { node "$ROOT/skills/countersign/scripts/countersign.mjs" hash "$1" --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).data.contentHash))'; }
A=$(hash "$INSTALLED"); B=$(hash "$ROOT/skills/countersign")
echo "installed  $A"; echo "this repo  $B"
[ "$A" = "$B" ] && echo "✓ the installed skill is byte-identical (push first if this repo has unpushed changes)" || { diff -r "$INSTALLED" "$ROOT/skills/countersign" || true; exit 1; }
