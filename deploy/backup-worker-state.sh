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
# Checked on every path that reaches --mount AFTER realpath, because a
# symlink can carry the comma the typed argument did not have.
plain_path() {
  [[ $1 != *[,\"\'$'\n']* ]] || die "Refusing a path containing a comma, quote or newline (directly or through a symlink): use a plain directory."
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
plain_path "$config"
[[ -d $config && -f $config/env && -r $config/env ]] || die "Expected a dedicated restic config directory containing env."
# The env and password files open the whole backup. Anyone but the operator
# able to read them is a leak, so refuse rather than warn.
loose=$(find "$config" -perm /077 -print -quit)
[[ -z $loose ]] || die "Backup config is readable beyond its owner: chmod 700 the directory and 600 every file in it."
# Film media stays on our server and in our own off-site repository; Supabase
# Storage (including its S3-compatible endpoint) is never a home for it.
# Neither the URL nor the file holding it is ever printed: it can carry keys.
# docker --env-file fills a line holding only a name from the caller's shell,
# so its value would escape every check below. The file is the whole config.
bare=$(grep -Evc '^[[:space:]]*(#.*)?$|=' "$config/env" || true)
(( bare == 0 )) || die "$config/env has a line with a name but no '=': docker would take its value from your shell. Write NAME=value for every line."
supabase_repo="RESTIC_REPOSITORY points at Supabase. Private media is never copied to Supabase Storage; use a dedicated off-site repository."
if grep -Eiq '^[[:space:]]*(export[[:space:]]+)?RESTIC_REPOSITORY=.*supabase' "$config/env"; then
  die "$supabase_repo"
fi
repo_file=$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?RESTIC_REPOSITORY_FILE=//p' "$config/env" | tail -n 1)
if [[ -n $repo_file ]]; then
  # The container sees only $config, mounted at /run/backup.
  [[ $repo_file == /run/backup/* && $repo_file != *..* ]] || die "RESTIC_REPOSITORY_FILE must name a file under /run/backup (the config directory)."
  host_repo_file=$config/${repo_file#/run/backup/}
  [[ -f $host_repo_file && -r $host_repo_file ]] || die "RESTIC_REPOSITORY_FILE names a file that is not in $config."
  ! grep -qi supabase -- "$host_repo_file" || die "$supabase_repo"
fi
image=restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a
tag=nightshift-worker-state-v1
incomplete_tag=nightshift-worker-state-incomplete
volumes=(media worker_output worker_history)
project=${COMPOSE_PROJECT_NAME:-nightshift}
names=()
for volume in "${volumes[@]}"; do names+=("${project}_${volume}"); done
docker_args=(run --rm --env-file "$config/env" --mount "type=bind,src=$config,dst=/run/backup,readonly")

# Prints one line per container that could make the snapshot inconsistent:
# running with a read-write mount of a source volume, or (given SINCE, epoch
# seconds) started at or after SINCE, i.e. during the backup window.
unsafe_writers() {
  local since=$1 ids=() out name
  for name in "${names[@]}"; do
    out=$(docker ps --all --quiet --filter "volume=$name") || die "Could not list containers using $name."
    ids+=($out)
  done
  (( ${#ids[@]} )) || return 0
  out=$(docker inspect -- "${ids[@]}") || die "Could not inspect the containers using the source volumes."
  printf '%s' "$out" | python3 -c '
import json, re, sys
from datetime import datetime, timezone
since, names = sys.argv[1], set(sys.argv[2:])
seen = set()
for c in json.load(sys.stdin):
    who = (c.get("Name") or c.get("Id", "?")).lstrip("/")
    if who in seen:
        continue
    seen.add(who)
    state = c.get("State") or {}
    # A read-only mount cannot change the snapshot, running or restarted.
    rw = [m["Name"] for m in c.get("Mounts") or []
          if m.get("Type") == "volume" and m.get("Name") in names and m.get("RW")]
    if not rw:
        continue
    if state.get("Running"):
        print(who, "can still write", rw[0])
    if since:
        match = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)", state.get("StartedAt") or "")
        if not match:
            print(who, "has an unreadable start time")
            continue
        started = datetime.fromisoformat(match.group(1)).replace(tzinfo=timezone.utc).timestamp()
        if started >= int(since):
            print(who, "started during the backup")
' "$since" "${names[@]}"
}

# Replaces a snapshot's tags so neither restore nor an operator listing by DB
# label can pick it. (restic gives the re-tagged snapshot a new ID.)
quarantine() {
  local snapshot=$1 why=$2
  docker "${docker_args[@]}" "$image" tag --set "$incomplete_tag" -- "$snapshot" >/dev/null \
    || die "$why, and snapshot $snapshot could NOT be re-tagged. Run 'forget $snapshot' before anything else."
  die "$why. The snapshot is re-tagged $incomplete_tag and restore refuses it."
}

case "$action" in
  backup)
    (( $# == 3 )) || usage
    label=$3
    [[ $label =~ ^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,100}$ ]] || die "Use a short, non-secret DB recovery label."
    sources=()
    for name in "${names[@]}"; do
      # Docker's volume mount would silently create an empty source on a typo,
      # and a wrong COMPOSE_PROJECT_NAME could name a stale project's volume.
      owner=$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$name") \
        || die "Missing source volume: $name"
      [[ $owner == "$project" ]] || die "Volume $name is not owned by Compose project '$project'. Set COMPOSE_PROJECT_NAME to the project that actually runs."
      volume=${name#"${project}_"}
      docker_args+=(--mount "type=volume,src=$name,dst=/state/$volume,readonly,volume-nocopy")
      sources+=("/state/$volume")
    done
    # A file half-written during the snapshot, or a checkpoint naming a file
    # not yet captured, restores as a corrupt state that looks complete, so
    # the runbook's "writers stopped" precondition is enforced here.
    unsafe=$(unsafe_writers "")
    [[ -z $unsafe ]] || die "Writers are still running: ${unsafe//$'\n'/; }. Stop them (docker compose --profile worker --profile brandscan stop), wait for them to exit, then retry."
    # Taken before the snapshot so a container started in the same second
    # still counts as "during".
    started=$(date -u +%s)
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
      # restic exit 3 still saves a snapshot with the same tags as a good one.
      [[ -z $snapshot ]] || quarantine "$snapshot" "Backup was partial (restic exit $status): some files could not be read (listed above). Fix the read errors and back up again"
      restic_failed "$status" "Backup"
    fi
    [[ -n $snapshot ]] || die "restic exited 0 but reported no snapshot ID; treat this backup as failed."
    # The snapshot takes minutes; a deploy or restart in that window can bring
    # a worker back, and the first check would never see it.
    unsafe=$(unsafe_writers "$started")
    [[ -z $unsafe ]] || quarantine "$snapshot" "A writer ran during the backup (${unsafe//$'\n'/; }). Disable the deploy workflow, stop the workers and back up again"
    printf '%s\n' "$snapshot"
    ;;
  restore)
    (( $# == 4 )) || usage
    snapshot=$3
    [[ $snapshot =~ ^[0-9a-f]{64}$ ]] || die "Restore requires the full snapshot ID recorded at backup."
    plain_path "$4"
    parent=$(realpath -e -- "$(dirname -- "$4")") || die "Restore needs a new directory under an existing parent."
    plain_path "$parent"
    leaf=$(basename -- "$4")
    [[ $leaf != . && $leaf != .. ]] || die "Restore needs a new directory name, not . or .."
    target=$parent/$leaf
    # A drill writes only into a fresh directory. Inside Docker's data root it
    # would land in (or beside) a live volume that a worker reads.
    root=$(docker info --format '{{.DockerRootDir}}') || die "Could not read Docker's data root."
    [[ -n $root ]] || die "Could not read Docker's data root; refusing to choose a restore target blind."
    guarded=("$root")
    for name in "${names[@]}"; do
      if mp=$(docker volume inspect --format '{{.Mountpoint}}' "$name" 2>/dev/null) && [[ -n $mp ]]; then
        guarded+=("$mp")
      fi
    done
    outside_live() {
      local g
      for g in "${guarded[@]}"; do
        [[ $1 != "$g" && $1 != "$g"/* ]] || die "Restore target is inside Docker's data root or a live volume ($g). Choose a directory outside it."
      done
    }
    outside_live "$parent"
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
    mkdir -m 700 -- "$target" || die "Restore needs a new directory under an existing parent."
    # What --mount receives is the resolved path; it must be the one checked.
    resolved=$(realpath -e -- "$target")
    [[ $resolved == "$target" ]] || die "Restore directory $target resolved elsewhere after creation; refusing to write."
    plain_path "$resolved"
    outside_live "$resolved"
    # --verify reads every restored file back and checks it against the
    # snapshot's content hashes; an exit code alone is not the proof.
    docker "${docker_args[@]}" --mount "type=bind,src=$resolved,dst=/restore" "$image" \
      restore "$snapshot:/state" --target /restore --verify || die "Restore incomplete or failed verification; keep $resolved isolated and do not use it."
    for volume in "${volumes[@]}"; do
      [[ -d $resolved/$volume ]] || die "Restore finished but $volume is missing from $resolved; do not use it."
    done
    echo "Restored and verified into $resolved"
    ;;
  *) usage ;;
esac
