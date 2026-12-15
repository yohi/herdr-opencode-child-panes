#!/bin/sh
set -eu

mkdir -p \
  "$HOME" \
  "$XDG_CONFIG_HOME/opencode" \
  "$XDG_CONFIG_HOME/herdr" \
  "$XDG_DATA_HOME/opencode" \
  "$XDG_CACHE_HOME/opencode" \
  "$XDG_STATE_HOME/opencode" \
  "$HOME/.local/state/opencode-herdr-child-panes/recovery" \
  /tmp/opentui \
  /evidence \
  /work

chmod 0700 "$HOME/.local/state/opencode-herdr-child-panes/recovery"

cat >"$XDG_CONFIG_HOME/opencode/cli.json" <<'EOF'
{
  "plugins": [
    {
      "package": "/opt/herdr-issue68-runtime-lab/plugin"
    }
  ]
}
EOF

cat >"$XDG_CONFIG_HOME/opencode/opencode.json" <<'EOF'
{
  "model": "local/coder",
  "providers": {
    "local": {
      "name": "Issue 68 isolated Dummy Provider",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "http://127.0.0.1:8765/v1"
      },
      "models": {
        "coder": {
          "modelID": "issue68-dummy",
          "capabilities": {
            "tools": true,
            "input": ["text"],
            "output": ["text"]
          },
          "limit": {
            "context": 32768,
            "output": 8192
          }
        }
      }
    }
  }
}
EOF

cat >"$HERDR_CONFIG_PATH" <<'EOF'
[terminal]
default_shell = "/bin/sh"
shell_mode = "non_login"
new_cwd = "/work"

[update]
version_check = false
manifest_check = false
EOF

chmod 0600 "$XDG_CONFIG_HOME/opencode/cli.json" \
  "$XDG_CONFIG_HOME/opencode/opencode.json" \
  "$HERDR_CONFIG_PATH"

node /opt/herdr-issue68-runtime-lab/provider/dummy-provider-trial.mjs \
  >/evidence/provider-console.log 2>&1 &
PROVIDER_PID=$!

attempt=0
while [ "$attempt" -lt 50 ]; do
  if node --input-type=module -e \
    'const response = await fetch("http://127.0.0.1:8765/health"); if (!response.ok) process.exit(1); const body = await response.json(); if (body.provider !== "issue68-dummy") process.exit(1);' \
    >/dev/null 2>&1; then
    printf '{"event":"provider-health","status":"ok","pid":%s}\n' "$PROVIDER_PID" \
      >/evidence/provider-health.json
    break
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done

if [ "$attempt" -ge 50 ]; then
  printf '%s\n' '{"event":"provider-health","status":"failed"}' >/evidence/provider-health.json
  exit 1
fi

exec sleep infinity
