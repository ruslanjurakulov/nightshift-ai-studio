#!/usr/bin/env bash
# Run on the Docker host. The operator pairs this snapshot with a database
# recovery point while writers are quiescent (docs/DEPLOY_AX42.md, section 12).
set -euo pipefail
umask 077

die() { echo "$*" >&2; exit 1; }

usage() {
  die "Usage: $0 backup CONFIG_DIR DB_RECOVERY_LABEL | $0 restore CONFIG_DIR SNAPSHOT_ID NEW_DIRECTORY"
}

(( $# >= 3 )) || usage
action=$1
config=$(realpath -e -- "$2")
[[ -d $config && -f $config/env && -r $config/env ]] || die "Expected a dedicated restic config directory containing env."
image=restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a
tag=nightshift-worker-state-v1
volumes=(media worker_output worker_history)
docker_args=(run --rm --env-file "$config/env" --mount "type=bind,src=$config,dst=/run/backup,readonly")

case "$action" in
  backup)
    (( $# == 3 )) || usage
    label=$3
    [[ $label =~ ^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,100}$ ]] || die "Use a short, non-secret DB recovery label."
    project=${COMPOSE_PROJECT_NAME:-nightshift}
    sources=()
    for volume in "${volumes[@]}"; do
      # Docker's volume mount would silently create an empty source on a typo.
      name="${project}_${volume}"
      docker volume inspect "$name" >/dev/null || die "Missing source volume: $name"
      docker_args+=(--mount "type=volume,src=$name,dst=/state/$volume,readonly,volume-nocopy")
      sources+=("/state/$volume")
    done
    # A stable host groups repeated backups. A partial-read exit from restic
    # must never hand an apparently good snapshot ID to the recovery log.
    snapshot=$(docker "${docker_args[@]}" "$image" backup --json --host "$(hostname):$project" \
      --tag "$tag" --tag "db-$label" -- "${sources[@]}" | python3 -c '
import json, re, sys
for line in sys.stdin:
    event = json.loads(line)
    if event.get("message_type") == "summary" and re.fullmatch(r"[0-9a-f]{64}", event.get("snapshot_id", "")):
        print(event["snapshot_id"])
        break
else:
    sys.exit("Failed to read the backup snapshot ID.")')
    printf '%s\n' "$snapshot"
    ;;
  restore)
    (( $# == 4 )) || usage
    snapshot=$3
    [[ $snapshot =~ ^[0-9a-f]{64}$ ]] || die "Restore requires the full snapshot ID recorded at backup."
    docker "${docker_args[@]}" "$image" snapshots --json "$snapshot" | python3 -c '
import json, sys
rows = json.load(sys.stdin)
expected = {"/state/media", "/state/worker_output", "/state/worker_history"}
if len(rows) != 1 or rows[0].get("id") != sys.argv[1] or sys.argv[2] not in rows[0].get("tags", []) or set(rows[0].get("paths", [])) != expected:
    sys.exit("The selected snapshot does not contain the Nightshift worker volumes.")' "$snapshot" "$tag"
    # mkdir refuses an existing directory, including a symlink or live mount.
    mkdir -m 700 -- "$4" || die "Restore needs a new directory under an existing parent."
    target=$(realpath -e -- "$4")
    docker "${docker_args[@]}" --mount "type=bind,src=$target,dst=/restore" "$image" \
      restore "$snapshot:/state" --target /restore --verify || die "Restore incomplete; keep this directory isolated."
    ;;
  *) usage ;;
esac
