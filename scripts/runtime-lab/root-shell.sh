#!/bin/sh
set -eu

at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
preflight_evidence=/evidence/preflight.json
herdr_env=false
pane_present=false
socket_present=false
expected_version=${HERDR_RUNTIME_EXPECTED_HERDR_VERSION-0.9.4}
preflight_id=${HERDR_RUNTIME_PREFLIGHT_ID-}
preflight_id_valid=true
case "$preflight_id" in
  ''|*[!a-zA-Z0-9._-]*)
    preflight_id_valid=false
    preflight_id=invalid
    ;;
esac
expected_version_valid=true
case "$expected_version" in
  0.9.4|0.9.5) ;;
  *) expected_version_valid=false ;;
esac
if [ "${HERDR_ENV:-}" = "1" ]; then herdr_env=true; fi
if [ -n "${HERDR_PANE_ID:-}" ]; then pane_present=true; fi
if [ -n "${HERDR_SOCKET_PATH:-}" ]; then socket_present=true; fi

if [ "$preflight_id_valid" != true ] || [ "$expected_version_valid" != true ] ||
  [ "$herdr_env" != true ] ||
  [ "$pane_present" != true ] || [ "$socket_present" != true ]; then
  printf '{"event":"root-shell-preflight","status":"blocked","requestId":"%s","herdrEnv":%s,"panePresent":%s,"socketPresent":%s,"at":"%s"}\n' \
    "$preflight_id" "$herdr_env" "$pane_present" "$socket_present" "$at" >>"$preflight_evidence"
  exit 1
fi

if status=$(herdr status server 2>/dev/null); then
  status_rc=0
else
  status_rc=$?
  status=
fi
version=$(printf '%s\n' "$status" | sed -n 's/^version:[[:space:]]*//p' | head -n 1)
protocol=$(printf '%s\n' "$status" | sed -n 's/^private_protocol:[[:space:]]*//p' | head -n 1)
if [ "$status_rc" -ne 0 ] || [ "$version" != "$expected_version" ] || [ "$protocol" != "22" ]; then
  printf '{"event":"root-shell-preflight","status":"blocked","requestId":"%s","herdrEnv":true,"panePresent":true,"socketPresent":true,"herdrVersion":"%s","protocol":%s,"at":"%s"}\n' \
    "$preflight_id" "$version" "${protocol:-0}" "$at" >>"$preflight_evidence"
  exit 1
fi

printf '{"event":"root-shell-preflight","status":"ready","requestId":"%s","herdrEnv":true,"panePresent":true,"socketPresent":true,"herdrVersion":"%s","protocol":%s,"at":"%s"}\n' \
  "$preflight_id" "$version" "$protocol" "$at" >>"$preflight_evidence"
session_id="ses_issue68_$ISSUE68_RUN_ID"
/usr/local/bin/opencode api session.create \
  --data "{\"id\":\"$session_id\",\"title\":\"Issue 68 Runtime Lab\",\"location\":{\"directory\":\"/work\"}}" \
  >/dev/null
exec /usr/local/bin/opencode --session "ses_issue68_$ISSUE68_RUN_ID" /work
