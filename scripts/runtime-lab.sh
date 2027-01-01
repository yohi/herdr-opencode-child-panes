#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
LAB_SOURCE="$REPO_ROOT/scripts/runtime-lab"
BASE_IMAGE=${HERDR_RUNTIME_LAB_BASE_IMAGE:-herdr-opencode251-issue68:20261213-66e5760}
ENTRY_MODE=${HERDR_RUNTIME_ENTRY:-lab}
ENTRY_MODE_LABEL=org.herdr.runtime.entry
case "$ENTRY_MODE" in
  lab)
    ENTRY_ARTIFACT=lab-tui.js
    DEFAULT_BUILD_DIR="$REPO_ROOT/dist-lab"
    ;;
  product)
    ENTRY_ARTIFACT=tui.js
    DEFAULT_BUILD_DIR="$REPO_ROOT/dist"
    ;;
  *)
    echo "HERDR_RUNTIME_ENTRY must be 'lab' or 'product'." >&2
    exit 2
    ;;
esac
BUILD_DIR=${HERDR_RUNTIME_BUILD_DIR:-$DEFAULT_BUILD_DIR}
LAB_ROOT=${HERDR_RUNTIME_LAB_ROOT:-/tmp/opencode/herdr-issue68-lifecycle/runtime-labs}
EVIDENCE_ROOT=${HERDR_RUNTIME_EVIDENCE_ROOT:-/tmp/opencode/herdr-issue68-lifecycle/evidence}
SERVER_READY_TIMEOUT_SEC=${HERDR_RUNTIME_SERVER_READY_TIMEOUT_SEC:-30}

if [[ ${HERDR_RUNTIME_EXPECTED_HERDR_VERSION+x} ]]; then
  EXPECTED_HERDR_VERSION=$HERDR_RUNTIME_EXPECTED_HERDR_VERSION
else
  EXPECTED_HERDR_VERSION=0.9.4
fi

validate_expected_herdr_version() {
  case "$EXPECTED_HERDR_VERSION" in
    0.9.4|0.9.5) ;;
    *)
      echo "HERDR_RUNTIME_EXPECTED_HERDR_VERSION must be exactly 0.9.4 or 0.9.5." >&2
      return 2
      ;;
  esac
}

usage() {
  cat <<'EOF'
Runtime Lab operations (set HERDR_RUNTIME_LAB_ID to a unique slug):
  scripts/runtime-lab.sh preflight
  scripts/runtime-lab.sh build
  scripts/runtime-lab.sh start
  scripts/runtime-lab.sh attach
  scripts/runtime-lab.sh root
  scripts/runtime-lab.sh smoke
  scripts/runtime-lab.sh evidence
  scripts/runtime-lab.sh stop
  scripts/runtime-lab.sh cleanup

Build input defaults to dist-lab/ (`npm run build:lab`). For formal-policy
acceptance, set HERDR_RUNTIME_ENTRY=product to build dist/ with the normal
./tui entry; this remains inside the isolated Runtime Lab.
Evidence is copied out; no host directory is mounted into the Lab.
EOF
}

lab_id() {
  local value=${HERDR_RUNTIME_LAB_ID:-}
  if [[ ! "$value" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$ ]]; then
    echo "Set HERDR_RUNTIME_LAB_ID to a unique 1-48 character slug." >&2
    return 2
  fi
  printf '%s' "$value"
}

lab_image() {
  printf 'herdr-opencode251-runtime-lab:%s' "$LAB_ID"
}

lab_container() {
  printf 'herdr-opencode251-runtime-lab-%s' "$LAB_ID"
}

microseconds_now() {
  local value=${EPOCHREALTIME/./}
  printf '%s' "$((10#$value))"
}

context_dir() {
  printf '%s/build-context-%s' "$LAB_ROOT" "$LAB_ID"
}

require_build() {
  local artifact
  for artifact in "$ENTRY_ARTIFACT" passive-launcher.js; do
    if [[ ! -f "$BUILD_DIR/$artifact" || -L "$BUILD_DIR/$artifact" ]]; then
      echo "missing isolated build artifact: $BUILD_DIR/$artifact" >&2
      return 1
    fi
  done
  if [[ ! -f "$REPO_ROOT/package.json" ]]; then
    echo "missing plugin package manifest: $REPO_ROOT/package.json" >&2
    return 1
  fi
}

preflight() {
  require_build
  for file in Dockerfile container-entrypoint.sh root-shell.sh event-observer.mjs \
    provider/dummy-provider-trial.mjs provider/provider-classification.mjs; do
    if [[ ! -f "$LAB_SOURCE/$file" ]]; then
      echo "missing Runtime Lab source: $LAB_SOURCE/$file" >&2
      return 1
    fi
  done
  if ! command -v docker >/dev/null 2>&1; then
    echo "Docker CLI is unavailable." >&2
    return 1
  fi
  if ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
    echo "pinned base image is unavailable: $BASE_IMAGE" >&2
    return 1
  fi
  local container
  container=$(lab_container)
  if docker container inspect "$container" >/dev/null 2>&1; then
    echo "Lab container name already exists; inspect or clean only this Lab: $container" >&2
    return 1
  fi
  printf 'preflight=ready\nbase_image=%s\nbuild_dir=%s\nentry_mode=%s\nexpected_herdr_version=%s\n' \
    "$BASE_IMAGE" "$BUILD_DIR" "$ENTRY_MODE" "$EXPECTED_HERDR_VERSION"
}

build_lab() {
  preflight
  local image context
  image=$(lab_image)
  context=$(context_dir)
  if docker image inspect "$image" >/dev/null 2>&1; then
    echo "Lab image tag already exists; refusing to overwrite: $image" >&2
    return 1
  fi
  if [[ -e "$context" || -L "$context" ]]; then
    echo "Lab build context already exists; refusing to overwrite: $context" >&2
    return 1
  fi
  mkdir -p "$LAB_ROOT"
  mkdir "$context"
  mkdir -p "$context/plugin/dist" "$context/provider"
  cp "$LAB_SOURCE/Dockerfile" "$context/Dockerfile"
  # The Lab loads its own TUI entry; the product manifest still maps ./tui to tui.js.
  if [[ "$ENTRY_MODE" == lab ]]; then
    node -e '
const fs = require("node:fs");
const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
manifest.exports["./tui"].default = "./dist/lab-tui.js";
delete manifest.exports["./tui"].types;
fs.writeFileSync(process.argv[2], `${JSON.stringify(manifest, null, 2)}\n`);
' "$REPO_ROOT/package.json" "$context/plugin/package.json"
  else
    cp "$REPO_ROOT/package.json" "$context/plugin/package.json"
  fi
  cp "$BUILD_DIR/"*.js "$context/plugin/dist/"
  cp "$LAB_SOURCE/container-entrypoint.sh" "$LAB_SOURCE/root-shell.sh" \
    "$LAB_SOURCE/event-observer.mjs" "$context/"
  cp "$LAB_SOURCE/provider/"*.mjs "$context/provider/"
  docker build --pull=false --network=none --tag "$image" \
    --label "$ENTRY_MODE_LABEL=$ENTRY_MODE" \
    --build-arg "BASE_IMAGE=$BASE_IMAGE" "$context"
  printf 'lab_image=%s\nbuild_context=%s\nentry_mode=%s\n' "$image" "$context" "$ENTRY_MODE"
}

start_lab() {
  local id image container image_entry_mode
  local -a entry_environment=()
  id=$LAB_ID
  image=$(lab_image)
  container=$(lab_container)
  docker image inspect "$image" >/dev/null 2>&1 || {
    echo "Lab image is missing; run build first: $image" >&2
    return 1
  }
  if ! image_entry_mode=$(docker image inspect \
    --format "{{ index .Config.Labels \"$ENTRY_MODE_LABEL\" }}" "$image" 2>/dev/null); then
    echo "Unable to inspect the Lab image entry mode; refusing to start." >&2
    return 1
  fi
  case "$image_entry_mode" in
    lab|product) ;;
    *)
      echo "Lab image has no valid entry mode identity; refusing to start." >&2
      return 1
      ;;
  esac
  if [[ "$image_entry_mode" != "$ENTRY_MODE" ]]; then
    echo "Lab image entry mode mismatch (requested $ENTRY_MODE, image $image_entry_mode); refusing to start." >&2
    return 1
  fi
  if docker container inspect "$container" >/dev/null 2>&1; then
    echo "Lab container name already exists; refusing to reuse mutable state: $container" >&2
    return 1
  fi
  if [[ "$ENTRY_MODE" == lab ]]; then
    entry_environment=(
      --env HERDR_CHILD_PANES_LIMITED_USE=1
      --env "HERDR_CHILD_PANES_LAB_IDLE_CLOSE=${HERDR_CHILD_PANES_LAB_IDLE_CLOSE:-0}"
    )
  fi
  docker run --detach --pull=never \
    --name "$container" \
    --hostname "issue68-$id" \
    --network none \
    --read-only \
    --user 1001:1001 \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --tmpfs /home/issue68-lab:rw,nosuid,nodev,size=512m,uid=1001,gid=1001 \
    --tmpfs /tmp:rw,nosuid,nodev,size=256m,uid=1001,gid=1001,exec \
    --tmpfs /work:rw,nosuid,nodev,size=128m,uid=1001,gid=1001,exec \
    --tmpfs /evidence:rw,nosuid,nodev,size=256m,uid=1001,gid=1001 \
    --env HOME=/tmp/h \
    --env XDG_CONFIG_HOME=/home/issue68-lab/.config \
    --env XDG_DATA_HOME=/home/issue68-lab/.local/share \
    --env XDG_CACHE_HOME=/home/issue68-lab/.cache \
    --env XDG_STATE_HOME=/home/issue68-lab/.local/state \
    --env HERDR_CONFIG_PATH=/home/issue68-lab/.config/herdr/config.toml \
    --env "HERDR_RUNTIME_EXPECTED_HERDR_VERSION=$EXPECTED_HERDR_VERSION" \
    --env HERDR_CHILD_PANES=true \
    --env HERDR_CHILD_PANES_DEBUG=true \
    --env HERDR_RUNTIME_LAB_ID="$id" \
    "${entry_environment[@]}" \
    --env HERDR_CHILD_PANES_AUTH_PROFILE=candidate-a-local-service-2.5.1 \
    --env HERDR_CHILD_PANES_MAX="${HERDR_CHILD_PANES_MAX:-1}" \
    --env HERDR_CHILD_PANES_IDLE_MS="${HERDR_CHILD_PANES_IDLE_MS:-10000}" \
    --env OPENCODE_PASSWORD=issue68-runtime-lab-dummy-only \
    --env ISSUE68_RUN_ID="$id" \
    --env DUMMY_CHILD_HOLD_MS="${DUMMY_CHILD_HOLD_MS:-10000}" \
    --env TERM=xterm-256color \
    --env TMPDIR=/tmp \
    --env BUN_TMPDIR=/tmp/opentui \
    --env PATH=/usr/local/bin:/usr/bin:/bin \
    "$image"
  docker inspect "$container" --format \
    'container={{.Name}} user={{.Config.User}} network={{.HostConfig.NetworkMode}} read_only={{.HostConfig.ReadonlyRootfs}} mounts={{len .Mounts}} pid_mode={{if .HostConfig.PidMode}}{{.HostConfig.PidMode}}{{else}}private{{end}}'
}

attach_lab() {
  local container id socket
  container=$(lab_container)
  id=$LAB_ID
  socket="/home/issue68-lab/.config/herdr/sessions/issue68-$id/herdr.sock"
  docker exec -it --env "HERDR_SOCKET_PATH=$socket" "$container" herdr --session "issue68-$id"
}

start_root() {
  local container id socket snapshot pane_id evidence_file attempt deadline rc
  local preflight_id preflight_status preflight_records previous_evidence lock_dir
  container=$(lab_container)
  id=$LAB_ID
  socket="/home/issue68-lab/.config/herdr/sessions/issue68-$id/herdr.sock"
  if [[ ! "$SERVER_READY_TIMEOUT_SEC" =~ ^[1-9][0-9]{0,2}$ ]] ||
    (( SERVER_READY_TIMEOUT_SEC > 120 )); then
    echo "HERDR_RUNTIME_SERVER_READY_TIMEOUT_SEC must be an integer from 1 to 120." >&2
    return 2
  fi
  preflight_id="${id}-$$-${RANDOM}-${RANDOM}"
  evidence_file="$EVIDENCE_ROOT/root-startup-$preflight_id.log"
  lock_dir="$EVIDENCE_ROOT/root-startup-$id.lock"
  mkdir -p "$EVIDENCE_ROOT"
  if ! mkdir "$lock_dir" 2>/dev/null; then
    echo "A Root startup attempt is already active or has uncertain completion; inspect its evidence before retrying: $lock_dir" >&2
    return 1
  fi
  for previous_evidence in \
    "$EVIDENCE_ROOT/root-startup-$id.log" \
    "$EVIDENCE_ROOT/root-startup-$id-"*.log; do
    [[ -f "$previous_evidence" ]] || continue
    if grep -Fqx 'root_helper_input=accepted' "$previous_evidence" &&
      ! grep -Fqx 'root_helper_preflight=blocked' "$previous_evidence"; then
      rmdir "$lock_dir"
      echo "A previous Root helper may still be active or was already started; inspect its evidence before retrying: $previous_evidence" >&2
      return 1
    fi
  done
  if [[ -e "$evidence_file" || -L "$evidence_file" ]]; then
    rmdir "$lock_dir"
    echo "Root startup evidence already exists; refusing to overwrite: $evidence_file" >&2
    return 1
  fi
  {
    printf 'lab_id=%s\nexpected_herdr_version=%s\nexpected_socket=%s\nreadiness_timeout_sec=%s\n' \
      "$id" "$EXPECTED_HERDR_VERSION" "$socket" "$SERVER_READY_TIMEOUT_SEC"
    printf 'readiness_api=herdr api snapshot\n'
  } >"$evidence_file"
  deadline=$((SECONDS + SERVER_READY_TIMEOUT_SEC))
  attempt=0
  snapshot=
  while (( attempt == 0 || SECONDS < deadline )); do
    attempt=$((attempt + 1))
    if snapshot=$(timeout 5s docker exec --env "HERDR_SOCKET_PATH=$socket" \
      "$container" herdr api snapshot 2>>"$evidence_file"); then
      printf 'readiness=ready\nreadiness_attempt=%s\nsnapshot=%s\n' \
        "$attempt" "$snapshot" >>"$evidence_file"
      break
    else
      rc=$?
      printf 'readiness_attempt=%s result=not-ready exit=%s\n' "$attempt" "$rc" >>"$evidence_file"
    fi
    if (( SECONDS >= deadline )); then
      break
    fi
    sleep 1
  done
  if [[ -z "$snapshot" ]]; then
    printf 'readiness=timeout\n' >>"$evidence_file"
    {
      printf '%s\n' '--- container state ---'
      timeout 5s docker inspect "$container" --format \
        'state={{.State.Status}} running={{.State.Running}} exit={{.State.ExitCode}}' || true
      printf '%s\n' '--- container process state ---'
      timeout 5s docker exec "$container" ps -eo pid,ppid,stat,args || true
      printf '%s\n' '--- expected socket metadata ---'
      timeout 5s docker exec "$container" stat -Lc \
        'dev=%d inode=%i mode=%a uid=%u gid=%g type=%F' "$socket" \
        || true
      printf '%s\n' '--- Herdr logs ---'
      timeout 5s docker exec "$container" sh -c \
        'for f in /home/issue68-lab/.config/herdr/sessions/*/herdr-server.log /home/issue68-lab/.config/herdr/sessions/*/herdr-client.log; do [ -f "$f" ] && { echo --- "$f"; tail -c 16000 "$f"; }; done' \
        || true
    } >>"$evidence_file" 2>&1
    rmdir "$lock_dir"
    echo "Herdr server readiness deadline expired; evidence: $evidence_file" >&2
    return 1
  fi
  pane_id=$(printf '%s\n' "$snapshot" | python3 -c '
import json
import sys

response = json.load(sys.stdin)
snapshot = response.get("result", {}).get("snapshot", {})
panes = snapshot.get("panes", [])
focused = snapshot.get("focused_pane_id")
if (
    len(panes) != 1
    or not isinstance(panes[0].get("pane_id"), str)
    or panes[0].get("pane_id") != focused
    or panes[0].get("agent") is not None
):
    raise SystemExit("Root startup requires exactly one focused, unoccupied initial pane.")
print(panes[0]["pane_id"])
')
  printf 'root_pane_id=%s\nroot_helper=starting\n' "$pane_id" >>"$evidence_file"
  deadline=$(($(microseconds_now) + SERVER_READY_TIMEOUT_SEC * 1000000))
  if docker exec --env "HERDR_SOCKET_PATH=$socket" "$container" \
    herdr pane run "$pane_id" \
    "HERDR_RUNTIME_PREFLIGHT_ID=$preflight_id HERDR_RUNTIME_EXPECTED_HERDR_VERSION=$EXPECTED_HERDR_VERSION /opt/herdr-issue68-runtime-lab/root-shell.sh" \
    >>"$evidence_file" 2>&1; then
    printf 'root_helper_input=accepted\n' >>"$evidence_file"
  else
    rc=$?
    printf 'root_helper_input=not-confirmed exit=%s\n' "$rc" >>"$evidence_file"
    rmdir "$lock_dir"
    return "$rc"
  fi
  attempt=0
  preflight_status=pending
  while (( attempt == 0 || $(microseconds_now) < deadline )); do
    attempt=$((attempt + 1))
    if preflight_records=$(timeout 1s docker exec "$container" cat /evidence/preflight.json \
      2>>"$evidence_file"); then
      preflight_status=$(printf '%s\n' "$preflight_records" | python3 -c '
import json

import sys

request_id = sys.argv[1]
records = sys.stdin.read().splitlines()
for line in reversed(records):
    try:
        record = json.loads(line)
    except json.JSONDecodeError:
        continue
    if (
        record.get("event") == "root-shell-preflight"
        and record.get("requestId") == request_id
    ):
        status = record.get("status")
        if status in ("ready", "blocked"):
            print(status)
            break
else:
    print("pending")
' "$preflight_id")
    fi
    case "$preflight_status" in
      ready|blocked) break ;;
      *) preflight_status=pending ;;
    esac
    if (( $(microseconds_now) >= deadline )); then
      break
    fi
    sleep 0.1
  done
  if [[ "$preflight_status" == pending ]]; then
    preflight_status='timeout'
  fi
  printf 'root_helper_preflight=%s\nroot_helper_preflight_id=%s\n' \
    "$preflight_status" "$preflight_id" >>"$evidence_file"
  if [[ "$preflight_status" == blocked ]]; then
    rmdir "$lock_dir"
    echo "Root helper explicitly blocked preflight; evidence: $evidence_file" >&2
    return 1
  fi
  if [[ "$preflight_status" != ready ]]; then
    echo "Root helper preflight evidence deadline expired; evidence: $evidence_file" >&2
    return 1
  fi
}

start_observer() {
  local container
  container=$(lab_container)
  if docker exec "$container" ps -eo args | grep -Fq '/event-observer.mjs'; then
    return
  fi
  docker exec "$container" node /opt/herdr-issue68-runtime-lab/event-observer.mjs \
    >/dev/null 2>&1 &
}

run_smoke() {
  local container id socket snapshot pane_id config_path smoke_prompt
  case "${HERDR_RUNTIME_LAB_SCENARIO:-single}" in
    single)
      smoke_prompt="ISSUE68_251_ROOT_CHILD_ACCEPTANCE: run the single designated isolated child workflow."
      ;;
    max2-lifecycle)
      smoke_prompt="ISSUE68_251_ROOT_CHILD_ACCEPTANCE ISSUE68_251_MAX2_PARALLEL ISSUE68_251_MAX2_STAGGER: run the isolated MAX=2 lifecycle workflow."
      ;;
    *)
      echo "Unknown HERDR_RUNTIME_LAB_SCENARIO: ${HERDR_RUNTIME_LAB_SCENARIO}" >&2
      return 2
      ;;
  esac
  container=$(lab_container)
  id=$LAB_ID
  socket="/home/issue68-lab/.config/herdr/sessions/issue68-$id/herdr.sock"
  config_path=/home/issue68-lab/.config/herdr/config.toml
  docker inspect "$container" >/dev/null
  docker exec "$container" grep -Fq 'default_shell = "/bin/sh"' "$config_path"
  start_observer
  snapshot=$(docker exec --env "HERDR_SOCKET_PATH=$socket" "$container" herdr api snapshot)
  pane_id=$(printf '%s\n' "$snapshot" | python3 -c '
import json
import sys

response = json.load(sys.stdin)
agents = response.get("result", {}).get("snapshot", {}).get("agents", [])
matching = [
    agent
    for agent in agents
    if agent.get("agent") == "opencode" and agent.get("agent_status") == "idle"
]
# Child panes also host idle OpenCode agents; the Root is always the initial pane.
root = [agent for agent in matching if agent.get("pane_id") == "w1:p1"]
if len(root) != 1:
    raise SystemExit("Smoke requires exactly one idle OpenCode Root agent in the initial pane.")
print(root[0]["pane_id"])
')
  docker exec --env "HERDR_SOCKET_PATH=$socket" "$container" \
    herdr agent prompt "$pane_id" \
    "$smoke_prompt" \
    --wait --timeout 120000
}

copy_file_if_present() {
  local container source destination filename
  container=$1
  source=$2
  destination=$3
  filename=${source##*/}
  if docker exec "$container" test -f "$source"; then
    docker exec "$container" cat "$source" >"$destination/$filename"
  fi
}

copy_diagnostics_if_present() {
  local container source destination
  container=$1
  source=$2
  destination=$3
  if docker exec "$container" test -d "$source"; then
    docker exec "$container" tar -C "$source" -cf - . \
      >"$destination/runtime-diagnostics-instances.tar"
  fi
}

collect_evidence() {
  local id container destination config_path diagnostics_path
  id=$LAB_ID
  container=$(lab_container)
  destination="$EVIDENCE_ROOT/runtime-lab-$id"
  config_path=/home/issue68-lab/.config/herdr/config.toml
  diagnostics_path=/tmp/h/.local/state/opencode-herdr-child-panes/diagnostics/instances
  if [[ -e "$destination" || -L "$destination" ]]; then
    echo "evidence destination already exists; refusing to overwrite: $destination" >&2
    return 1
  fi
  mkdir -p "$destination"
  copy_file_if_present "$container" /evidence/preflight.json "$destination/"
  copy_file_if_present "$container" /evidence/provider-runtime.jsonl "$destination/"
  copy_file_if_present "$container" /evidence/provider-runtime-confirmation.jsonl "$destination/"
  copy_file_if_present "$container" /evidence/opencode-events-runtime.jsonl "$destination/"
  copy_file_if_present "$container" /evidence/event-observer.log "$destination/"
  copy_file_if_present "$container" /evidence/provider-health.json "$destination/"
  copy_file_if_present "$container" "$config_path" "$destination/"
  copy_file_if_present "$container" /opt/herdr-issue68-runtime-lab/root-shell.sh "$destination/"
  copy_diagnostics_if_present "$container" "$diagnostics_path" "$destination"
  printf 'evidence_dir=%s\n' "$destination"
}

stop_lab() {
  local container
  container=$(lab_container)
  if ! docker container inspect "$container" >/dev/null 2>&1; then
    echo "Lab container does not exist: $container" >&2
    return 1
  fi
  docker stop --time 10 "$container"
}

cleanup_lab() {
  local image container context
  image=$(lab_image)
  container=$(lab_container)
  context=$(context_dir)
  if docker container inspect "$container" >/dev/null 2>&1; then
    local running
    running=$(docker inspect "$container" --format '{{.State.Running}}')
    if [[ "$running" == "true" ]]; then
      echo "stop this exact Lab before cleanup: $container" >&2
      return 1
    fi
    docker rm "$container"
  fi
  if docker image inspect "$image" >/dev/null 2>&1; then
    docker image rm "$image"
  fi
  if [[ -d "$context" && ! -L "$context" ]]; then
    rm -rf -- "$context"
  fi
}

command=${1:-help}
case "$command" in
  preflight|build|start|attach|root|smoke|evidence|stop|cleanup)
    LAB_ID=$(lab_id) || exit $?
    ;;
esac
case "$command" in
  preflight|build|start|attach|root|smoke|evidence|stop|cleanup)
    validate_expected_herdr_version || exit $?
    ;;
esac

case "$command" in
  help|-h|--help) usage ;;
  preflight) preflight ;;
  build) build_lab ;;
  start) start_lab ;;
  attach) attach_lab ;;
  root) start_root ;;
  smoke) run_smoke ;;
  evidence) collect_evidence ;;
  stop) stop_lab ;;
  cleanup) cleanup_lab ;;
  *)
    echo "Unknown Runtime Lab operation: $command" >&2
    usage >&2
    exit 2
    ;;
esac
