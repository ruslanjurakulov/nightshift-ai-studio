#!/usr/bin/env bash
# Run on the Docker host. The operator pairs this snapshot with a database
# recovery point while writers are quiescent (docs/DEPLOY_AX42.md, section 12).
set -euo pipefail
umask 077

die() { echo "$*" >&2; exit 1; }

usage() {
  die "Usage: $0 backup CONFIG_DIR DB_RECOVERY_LABEL | $0 restore CONFIG_DIR SNAPSHOT_ID NEW_DIRECTORY"
}

# Docker parses --mount as CSV: a comma or quote in a path can add a second
# src= that wins, which would point a drill's write mount at a live volume.
plain_path() {
  [[ $1 != *[,\"\'$'\n']* ]] || die "Refusing a path containing a comma, quote or newline: use a plain directory name."
}

# restic's own exit codes, translated into the fix rather than the symptom.
restic_failed() {
  local status=$1 what=$2
  case "$status" in
    10) die "$what failed: the restic repository does not exist. Run 'init' once on an empty, dedicated repository." ;;
    11) die "$what failed: the restic repository is locked. Make sure no other restic run is active; 'unlock' only a stale lock." ;;
    12) die "$what failed: restic rejected the password. Check the password file named by RESTIC_PASSWORD_FILE." ;;
    *) die "$what failed with restic exit $status; read restic's message above." ;;
  esac
}

(( $# >= 3 )) || usage
action=$1
plain_path "$2"
config=$(realpath -e -- "$2")
[[ -d $config && -f $config/env && -r $config/env ]] || die "Expected a dedicated restic config directory containing env."
# The env and password files open the whole backup. Anyone but the operator
# able to read them is a leak, so refuse rather than warn.
loose=$(find "$config" -perm /077 -print -quit)
[[ -z $loose ]] || die "Backup config is readable beyond its owner: chmod 700 the directory and 600 every file in it."
# Film media stays on our server and in our own off-site repository; Supabase
# Storage (including its S3-compatible endpoint) is never a home for it.
if grep -Eiq '^[[:space:]]*(export[[:space:]]+)?RESTIC_REPOSITORY(_FILE)?=.*supabase' "$config/env"; then
  die "RESTIC_REPOSITORY points at Supabase. Private media is never copied to Supabase Storage; use a dedicated off-site repository."
fi
image=restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a
tag=nightshift-worker-state-v1
incomplete_tag=nightshift-worker-state-incomplete
volumes=(media worker_output worker_history)
project=${COMPOSE_PROJECT_NAME:-nightshift}
docker_args=(run --rm --env-file "$config/env" --mount "type=bind,src=$config,dst=/run/backup,readonly")

case "$action" in
  backup)
    (( $# == 3 )) || usage
    label=$3
    [[ $label =~ ^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,100}$ ]] || die "Use a short, non-secret DB recovery label."
    sources=()
    for volume in "${volumes[@]}"; do
      # Docker's volume mount would silently create an empty source on a typo.
      name="${project}_${volume}"
      docker volume inspect "$name" >/dev/null || die "Missing source volume: $name"
      # A file half-written during the snapshot, or a checkpoint naming a file
      # not yet captured, restores as a corrupt state that looks complete, so
      # the runbook's "writers stopped" precondition is enforced here.
      ids=$(docker ps --quiet --filter "volume=$name") || die "Could not list containers using $name."
      for id in $ids; do
        rw=$(docker inspect --format "{{range .Mounts}}{{if and (eq .Name \"$name\") .RW}}rw{{end}}{{end}}" "$id")
        if [[ -n $rw ]]; then
          who=$(docker inspect --format '{{.Name}}' "$id")
          die "Container ${who#/} can still write $name. Stop the workers (docker compose --profile worker --profile brandscan stop), wait for them to exit, then retry."
        fi
      done
      docker_args+=(--mount "type=volume,src=$name,dst=/state/$volume,readonly,volume-nocopy")
      sources+=("/state/$volume")
    done
    status=0
    out=$(docker "${docker_args[@]}" "$image" backup --json --host "$(hostname):$project" \
      --tag "$tag" --tag "db-$label" -- "${sources[@]}") || status=$?
    snapshot=$(printf '%s\n' "$out" | python3 -c '
import json, re, sys
for line in sys.stdin:
    line = line.strip()
    if not line.startswith("{"):
        continue
    event = json.loads(line)
    if event.get("message_type") == "summary" and re.fullmatch(r"[0-9a-f]{64}", event.get("snapshot_id") or ""):
        print(event["snapshot_id"])
        break
') || die "Could not parse restic's backup output; no snapshot ID was recorded."
    if (( status != 0 )); then
      if [[ -n $snapshot ]]; then
        # restic exit 3 still saves a snapshot with the same tags as a good
        # one. Replace them so neither restore nor an operator listing by DB
        # label can pick the partial one. (restic gives it a new ID.)
        docker "${docker_args[@]}" "$image" tag --set "$incomplete_tag" -- "$snapshot" >/dev/null \
          || die "Backup was partial (restic exit $status) and snapshot $snapshot could NOT be re-tagged. Run 'forget $snapshot' before anything else."
        die "Backup was partial (restic exit $status): some files could not be read (listed above). The snapshot is re-tagged $incomplete_tag and restore refuses it. Fix the read errors and back up again."
      fi
      restic_failed "$status" "Backup"
    fi
    [[ -n $snapshot ]] || die "restic exited 0 but reported no snapshot ID; treat this backup as failed."
    printf '%s\n' "$snapshot"
    ;;
  restore)
    (( $# == 4 )) || usage
    snapshot=$3
    [[ $snapshot =~ ^[0-9a-f]{64}$ ]] || die "Restore requires the full snapshot ID recorded at backup."
    plain_path "$4"
    parent=$(realpath -e -- "$(dirname -- "$4")") || die "Restore needs a new directory under an existing parent."
    # A drill writes only into a fresh directory. Inside Docker's data root it
    # would land in (or beside) a live volume that a worker reads.
    root=$(docker info --format '{{.DockerRootDir}}') || die "Could not read Docker's data root."
    [[ -n $root ]] || die "Could not read Docker's data root; refusing to choose a restore target blind."
    guarded=("$root")
    for volume in "${volumes[@]}"; do
      if mp=$(docker volume inspect --format '{{.Mountpoint}}' "${project}_${volume}" 2>/dev/null) && [[ -n $mp ]]; then
        guarded+=("$mp")
      fi
    done
    for g in "${guarded[@]}"; do
      [[ $parent != "$g" && $parent != "$g"/* ]] || die "Restore target is inside Docker's data root or a live volume ($g). Choose a directory outside it."
    done
    status=0
    listing=$(docker "${docker_args[@]}" "$image" snapshots --json "$snapshot") || status=$?
    (( status == 0 )) || restic_failed "$status" "Reading the snapshot"
    printf '%s' "$listing" | python3 -c '
import json, sys
rows = json.load(sys.stdin)
expected = {"/state/media", "/state/worker_output", "/state/worker_history"}
if len(rows) != 1 or rows[0].get("id") != sys.argv[1] or sys.argv[2] not in (rows[0].get("tags") or []) or set(rows[0].get("paths") or []) != expected:
    sys.exit("The selected snapshot is not a complete Nightshift worker-state backup (wrong ID, missing tag, partial, or other paths).")' "$snapshot" "$tag"
    # A restore that fills the host disk takes the live services down with
    # it, so the drill checks the room first.
    status=0
    stats=$(docker "${docker_args[@]}" "$image" stats --json --mode restore-size "$snapshot") || status=$?
    (( status == 0 )) || restic_failed "$status" "Sizing the snapshot"
    need=$(printf '%s' "$stats" | python3 -c '
import json, sys
size = json.load(sys.stdin).get("total_size")
if not isinstance(size, int) or isinstance(size, bool) or size < 0:
    sys.exit("restic did not report the restore size; refusing to restore blind.")
print(size + size // 10)')
    avail=$(df --output=avail -B1 -- "$parent" | tail -n 1 | tr -d ' ')
    [[ $avail =~ ^[0-9]+$ ]] || die "Could not read free space under $parent."
    (( avail >= need )) || die "Not enough space under $parent: need $need bytes (restore size + 10%), have $avail. Choose a larger disk."
    # mkdir refuses an existing directory, including a symlink or live mount.
    mkdir -m 700 -- "$4" || die "Restore needs a new directory under an existing parent."
    target=$(realpath -e -- "$4")
    # --verify reads every restored file back and checks it against the
    # snapshot's content hashes; an exit code alone is not the proof.
    docker "${docker_args[@]}" --mount "type=bind,src=$target,dst=/restore" "$image" \
      restore "$snapshot:/state" --target /restore --verify || die "Restore incomplete or failed verification; keep $target isolated and do not use it."
    for volume in "${volumes[@]}"; do
      [[ -d $target/$volume ]] || die "Restore finished but $volume is missing from $target; do not use it."
    done
    echo "Restored and verified into $target"
    ;;
  *) usage ;;
esac
