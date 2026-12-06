#!/usr/bin/env bash
# Steam launch auto-updater for Street Brawl Companion.
# Usage in Steam Launch Options:
#   /path/to/sbc-launch.sh %command%
#   (or chained before another wrapper, e.g. sbc-launch /path/to/deadlock-launch %command% -condebug)
# Standalone CLI:
#   sbc-launch --check [--game <dir>] [--manifest-url <url>]
#   sbc-launch --update-only [--game <dir>] [--manifest-url <url>]

set -u

SELF="$(readlink -f "${BASH_SOURCE[0]}")"
DEFAULT_UPDATE_URL="https://rndaom.github.io/deadlock-street-brawl-companion/version.json"
REPO_URL_PREFIX="https://github.com/rndaom/deadlock-street-brawl-companion/"
MARK_MOD="street-brawl-companion-mod"
MARK_POC="street-brawl-companion-poc"

MODE="launch"
INTERNAL=0
GAME_ARG=""
MANIFEST_URL_ARG=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --internal-update)
      INTERNAL=1
      shift
      ;;
    --check)
      MODE="check"
      shift
      ;;
    --update-only)
      MODE="update_only"
      shift
      ;;
    --game)
      GAME_ARG="${2:-}"
      shift 2
      ;;
    --manifest-url)
      MANIFEST_URL_ARG="${2:-}"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *)
      break
      ;;
  esac
done

extract_game_hint() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      */game/bin/win64/deadlock.exe)
        printf '%s\n' "${arg%/game/bin/win64/deadlock.exe}"
        return 0
        ;;
    esac
  done
  return 1
}

if [ "$INTERNAL" -eq 0 ]; then
  uargs=()
  [ "$MODE" = "check" ] && uargs+=(--check)
  [ "$MODE" = "update_only" ] && uargs+=(--update-only)
  [ -n "$GAME_ARG" ] && uargs+=(--game "$GAME_ARG")
  [ -n "$MANIFEST_URL_ARG" ] && uargs+=(--manifest-url "$MANIFEST_URL_ARG")
  hint=""
  if [ "$#" -gt 0 ]; then
    hint="$(extract_game_hint "$@" || true)"
  fi

  # Keep Steam's runtime LD_LIBRARY_PATH / LD_PRELOAD out of curl/awk, while leaving the
  # final game command's environment completely untouched.
  if [ -n "$hint" ]; then
    LD_PRELOAD='' env -u LD_LIBRARY_PATH -u LD_PRELOAD -u STEAM_RUNTIME \
      SBC_GAME_HINT="$hint" "$SELF" --internal-update "${uargs[@]}" || true
  else
    LD_PRELOAD='' env -u LD_LIBRARY_PATH -u LD_PRELOAD -u STEAM_RUNTIME \
      "$SELF" --internal-update "${uargs[@]}" || true
  fi

  if [ "$MODE" = "launch" ] && [ "$#" -gt 0 ]; then
    exec "$@"
  fi
  exit 0
fi

# ---- Isolated updater execution (--internal-update) ----------------------------------------
STATE_DIR="${SBC_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/street-brawl-companion}"
LOG_FILE="$STATE_DIR/updater.log"
STATE_FILE="$STATE_DIR/installed.txt"
UPDATE_URL="${MANIFEST_URL_ARG:-${SBC_UPDATE_URL:-$DEFAULT_UPDATE_URL}}"
CONNECT_TIMEOUT="${SBC_CONNECT_TIMEOUT:-2}"
MANIFEST_TIMEOUT="${SBC_MANIFEST_TIMEOUT:-4}"
DOWNLOAD_TIMEOUT="${SBC_DOWNLOAD_TIMEOUT:-15}"

log_msg() {
  mkdir -p "$STATE_DIR" 2>/dev/null || return 0
  if [ -f "$LOG_FILE" ]; then
    local sz
    sz="$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)"
    if [ "$sz" -gt 102400 ]; then
      local tail_tmp
      tail_tmp="$(mktemp "$STATE_DIR/.log.XXXXXX" 2>/dev/null || true)"
      if [ -n "$tail_tmp" ]; then
        if tail -n 200 "$LOG_FILE" > "$tail_tmp" 2>/dev/null; then
          mv -f "$tail_tmp" "$LOG_FILE" || rm -f "$tail_tmp"
        else
          rm -f "$tail_tmp"
        fi
      fi
    fi
  fi
  printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG_FILE" 2>/dev/null || true
}

say() {
  if [ "$MODE" = "check" ] || [ "$MODE" = "update_only" ]; then
    printf '%s\n' "$1"
  fi
}

notify_user() {
  [ "${SBC_NO_NOTIFY:-0}" = "1" ] && return 0
  [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && return 0
  command -v notify-send >/dev/null 2>&1 || return 0
  notify-send -a "Street Brawl Companion" "$1" "$2" >/dev/null 2>&1 || true
}

is_valid_game_dir() {
  [ -n "$1" ] && [ -f "$1/game/citadel/pak01_dir.vpk" ]
}

find_game_dir() {
  local cand
  for cand in "$GAME_ARG" "${SBC_GAME_DIR:-}" "${SBC_GAME_HINT:-}"; do
    if is_valid_game_dir "$cand"; then
      printf '%s\n' "$cand"
      return 0
    fi
  done

  local vdf lib_path
  for vdf in "$HOME/.local/share/Steam/steamapps/libraryfolders.vdf" "$HOME/.steam/steam/steamapps/libraryfolders.vdf"; do
    [ -f "$vdf" ] || continue
    while IFS= read -r lib_path; do
      cand="$lib_path/steamapps/common/Deadlock"
      if is_valid_game_dir "$cand"; then
        printf '%s\n' "$cand"
        return 0
      fi
    done < <(awk -F'"' '/"path"[ \t]+"[^"]+"/ { print $4 }' "$vdf" 2>/dev/null)
  done

  for cand in \
    "/mnt/fast/SteamLibrary/steamapps/common/Deadlock" \
    "$HOME/.local/share/Steam/steamapps/common/Deadlock" \
    "$HOME/.steam/steam/steamapps/common/Deadlock"; do
    if is_valid_game_dir "$cand"; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

json_field() {
  local json="$1" key="$2"
  printf '%s' "$json" | awk -v k="$key" '
    BEGIN { RS = "\0"; ORS = "" }
    {
      pat = "\"" k "\"[ \t\r\n]*:[ \t\r\n]*\""
      if (!match($0, pat)) exit
      rest = substr($0, RSTART + RLENGTH)
      out = ""
      esc = 0
      for (i = 1; i <= length(rest); i++) {
        c = substr(rest, i, 1)
        if (esc) {
          if (c == "n") out = out "\n"
          else if (c == "t") out = out "\t"
          else out = out c
          esc = 0
        } else if (c == "\\") {
          esc = 1
        } else if (c == "\"") {
          print out
          exit
        } else {
          out = out c
        }
      }
    }
  '
}

is_newer_version() {
  local rver="$1" rcli="$2" lver="$3" lcli="$4"
  awk -v rv="$rver" -v rc="$rcli" -v lv="$lver" -v lc="$lcli" '
    function clean(s,   a) {
      sub(/^[vV]/, "", s)
      sub(/[-+].*$/, "", s)
      split(s, a, ".")
      return sprintf("%09d.%09d.%09d", a[1] + 0, a[2] + 0, a[3] + 0)
    }
    BEGIN {
      rs = clean(rv)
      ls = clean(lv)
      if (rs > ls) exit 0
      if (rs < ls) exit 1
      if ((rc + 0) > 0 && (lc + 0) > 0 && (rc + 0) > (lc + 0)) exit 0
      exit 1
    }
  '
}

allowed_download_url() {
  local u="$1"
  case "$u" in
    "${REPO_URL_PREFIX}"*)
      return 0
      ;;
    http://127.0.0.1:*|http://localhost:*)
      [ "${SBC_ALLOW_LOCALHOST:-0}" = "1" ] && return 0
      return 1
      ;;
    *)
      return 1
      ;;
  esac
}

check_or_repair_gameinfo() {
  local game_dir="$1"
  local dry_run="$2"
  local gi="$game_dir/game/citadel/gameinfo.gi"
  [ -f "$gi" ] || return 0

  if tr -d '\r' < "$gi" | grep -Eq '^[[:space:]]*Game[[:space:]]+citadel/addons([[:space:]]|$)'; then
    return 0
  fi

  if [ "$dry_run" = "1" ]; then
    say "[sbc-launch] gameinfo.gi is missing Game citadel/addons (would repair on launch)."
    return 0
  fi

  local has_crlf=0 has_mod=0 has_write=0
  grep -q $'\r' "$gi" 2>/dev/null && has_crlf=1
  tr -d '\r' < "$gi" | grep -Eq '^[[:space:]]*Mod[[:space:]]+' && has_mod=1
  tr -d '\r' < "$gi" | grep -Eq '^[[:space:]]*Write[[:space:]]+' && has_write=1

  local tmp_gi
  tmp_gi="$(mktemp "$game_dir/game/citadel/.gameinfo.XXXXXX" 2>/dev/null || true)"
  [ -n "$tmp_gi" ] || return 0

  if tr -d '\r' < "$gi" | awk -v hm="$has_mod" -v hw="$has_write" '
    BEGIN { inserted = 0 }
    {
      if (!inserted && $0 ~ /^[ \t]*Game[ \t]+citadel([ \t]*$|[ \t]*\/\/)/) {
        if (hm == 0) printf "\t\t\tMod\t\t\t\tcitadel\n"
        if (hw == 0) printf "\t\t\tWrite\t\t\t\tcitadel\n"
        printf "\t\t\tGame\t\t\t\tcitadel/addons\n"
        inserted = 1
      }
      print $0
    }
    END { if (!inserted) exit 2 }
  ' > "$tmp_gi"; then
    if [ "$has_crlf" -eq 1 ]; then
      local crlf_tmp
      crlf_tmp="$(mktemp "$game_dir/game/citadel/.gameinfo-crlf.XXXXXX" 2>/dev/null || true)"
      if [ -n "$crlf_tmp" ] && awk '{ printf "%s\r\n", $0 }' "$tmp_gi" > "$crlf_tmp"; then
        mv -f "$crlf_tmp" "$tmp_gi"
      else
        rm -f "$crlf_tmp" "$tmp_gi"
        return 0
      fi
    fi
    mv -f "$tmp_gi" "$gi"
    log_msg "Repaired gameinfo.gi: added SearchPaths entry for citadel/addons"
    say "[sbc-launch] Repaired gameinfo.gi (added Game citadel/addons)."
  else
    rm -f "$tmp_gi"
  fi
}

GAME_DIR="$(find_game_dir || true)"
if [ -z "$GAME_DIR" ]; then
  log_msg "Deadlock installation not found; skipping update check"
  say "[sbc-launch] Deadlock installation not found."
  exit 0
fi

ADDONS_DIR="$GAME_DIR/game/citadel/addons"
mkdir -p "$ADDONS_DIR" 2>/dev/null || true

MINE_VPK=""
FREE_VPK=""
for n in $(seq -w 1 99); do
  cand="$ADDONS_DIR/pak${n}_dir.vpk"
  if [ ! -f "$cand" ]; then
    [ -z "$FREE_VPK" ] && FREE_VPK="$cand"
  else
    sz="$(wc -c < "$cand" 2>/dev/null || echo 0)"
    if [ "$sz" -lt 16777216 ]; then
      if grep -a -q -E "$MARK_MOD|$MARK_POC" "$cand" 2>/dev/null; then
        MINE_VPK="$cand"
        break
      fi
    fi
  fi
done

INSTALLED_VER="0.0.0"
INSTALLED_CLIENT="0"
if [ -n "$MINE_VPK" ]; then
  v_from_vpk="$(grep -a -o 'addonversion "[^"]*"' "$MINE_VPK" 2>/dev/null | head -n1 | sed 's/addonversion "\([^"]*\)"/\1/' || true)"
  c_from_vpk="$(grep -a -o 'builtforclient "[^"]*"' "$MINE_VPK" 2>/dev/null | head -n1 | sed 's/builtforclient "\([^"]*\)"/\1/' || true)"
  [ -n "$v_from_vpk" ] && INSTALLED_VER="$v_from_vpk"
  [ -n "$c_from_vpk" ] && INSTALLED_CLIENT="$c_from_vpk"
elif [ -f "$STATE_FILE" ]; then
  v_from_state="$(awk -F= '$1=="version"{print $2}' "$STATE_FILE" 2>/dev/null | head -n1 || true)"
  c_from_state="$(awk -F= '$1=="client"{print $2}' "$STATE_FILE" 2>/dev/null | head -n1 || true)"
  [ -n "$v_from_state" ] && INSTALLED_VER="$v_from_state"
  [ -n "$c_from_state" ] && INSTALLED_CLIENT="$c_from_state"
fi

if [ "$MODE" = "check" ]; then
  check_or_repair_gameinfo "$GAME_DIR" 1
else
  check_or_repair_gameinfo "$GAME_DIR" 0
fi

FETCH_URL="$UPDATE_URL"
case "$FETCH_URL" in
  *\?*) ;;
  *) FETCH_URL="${FETCH_URL}?t=$(( $(date +%s) / 60 ))" ;;
esac

MANIFEST="$(curl -fsSL --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MANIFEST_TIMEOUT" "$FETCH_URL" 2>/dev/null || true)"
if [ -z "$MANIFEST" ]; then
  log_msg "Manifest unavailable at $UPDATE_URL (installed: v$INSTALLED_VER client $INSTALLED_CLIENT)"
  say "[sbc-launch] Update manifest unavailable (installed: v$INSTALLED_VER, client $INSTALLED_CLIENT)."
  exit 0
fi

REMOTE_VER="$(json_field "$MANIFEST" "version")"
REMOTE_CLIENT="$(json_field "$MANIFEST" "clientVersion")"
DOWNLOAD_URL="$(json_field "$MANIFEST" "downloadUrl")"
REMOTE_SHA="$(json_field "$MANIFEST" "sha256")"

if [ -z "$REMOTE_VER" ] || [ -z "$DOWNLOAD_URL" ]; then
  log_msg "Invalid manifest JSON from $UPDATE_URL"
  say "[sbc-launch] Invalid update manifest from $UPDATE_URL."
  exit 0
fi

NEED_UPDATE=0
REASON=""
if [ -z "$MINE_VPK" ]; then
  NEED_UPDATE=1
  REASON="mod VPK missing from addons/"
elif is_newer_version "$REMOTE_VER" "$REMOTE_CLIENT" "$INSTALLED_VER" "$INSTALLED_CLIENT"; then
  NEED_UPDATE=1
  REASON="v$INSTALLED_VER ($INSTALLED_CLIENT) -> v$REMOTE_VER ($REMOTE_CLIENT)"
fi

if [ "$NEED_UPDATE" -eq 0 ]; then
  say "[sbc-launch] Up to date: v$INSTALLED_VER (client $INSTALLED_CLIENT) at $(basename "$MINE_VPK")."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  say "[sbc-launch] Update available ($REASON): $DOWNLOAD_URL"
  exit 0
fi

if ! allowed_download_url "$DOWNLOAD_URL"; then
  log_msg "Rejected untrusted downloadUrl: $DOWNLOAD_URL"
  say "[sbc-launch] Rejected untrusted downloadUrl: $DOWNLOAD_URL"
  exit 0
fi

DST_VPK="${MINE_VPK:-$FREE_VPK}"
if [ -z "$DST_VPK" ]; then
  log_msg "No free pakNN_dir.vpk slot in $ADDONS_DIR"
  say "[sbc-launch] No free pakNN_dir.vpk slot available in $ADDONS_DIR."
  exit 0
fi

TMP_VPK="$(mktemp "$ADDONS_DIR/.sbc-update.XXXXXX" 2>/dev/null || true)"
if [ -z "$TMP_VPK" ]; then
  log_msg "Failed to create temp file in $ADDONS_DIR"
  exit 0
fi
trap 'rm -f "$TMP_VPK"' EXIT

if ! curl -fsSL --connect-timeout "$CONNECT_TIMEOUT" --max-time "$DOWNLOAD_TIMEOUT" -o "$TMP_VPK" "$DOWNLOAD_URL" 2>/dev/null; then
  log_msg "Download failed for $DOWNLOAD_URL"
  say "[sbc-launch] Download failed for $DOWNLOAD_URL."
  exit 0
fi

MIN_BYTES=65536
[ "${SBC_ALLOW_SMALL_VPK:-0}" = "1" ] && MIN_BYTES=64
ACTUAL_BYTES="$(wc -c < "$TMP_VPK" 2>/dev/null || echo 0)"
if [ "$ACTUAL_BYTES" -lt "$MIN_BYTES" ]; then
  log_msg "Downloaded VPK too small ($ACTUAL_BYTES bytes < $MIN_BYTES)"
  say "[sbc-launch] Downloaded file failed size check ($ACTUAL_BYTES bytes)."
  exit 0
fi

MAGIC="$(od -An -tx1 -N4 "$TMP_VPK" 2>/dev/null | tr -d ' \n' || true)"
if [ "$MAGIC" != "3412aa55" ]; then
  log_msg "Downloaded file has invalid VPK magic ($MAGIC)"
  say "[sbc-launch] Downloaded file failed VPK header check ($MAGIC)."
  exit 0
fi

if ! grep -a -q "$MARK_MOD" "$TMP_VPK" 2>/dev/null; then
  log_msg "Downloaded VPK missing $MARK_MOD marker"
  say "[sbc-launch] Downloaded VPK missing mod marker."
  exit 0
fi

if [ "${#REMOTE_SHA}" -ne 64 ] || ! printf '%s' "$REMOTE_SHA" | LC_ALL=C grep -Eq '^[0-9a-fA-F]{64}$'; then
  log_msg "Missing or invalid manifest SHA-256 ($REMOTE_SHA)"
  say "[sbc-launch] Missing or invalid manifest SHA-256; keeping existing mod."
  exit 0
fi
GOT_SHA="$(sha256sum "$TMP_VPK" 2>/dev/null | awk '{print tolower($1)}' || true)"
WANT_SHA="$(printf '%s' "$REMOTE_SHA" | tr '[:upper:]' '[:lower:]')"
if [ -z "$GOT_SHA" ] || [ "$GOT_SHA" != "$WANT_SHA" ]; then
  log_msg "SHA-256 mismatch (got $GOT_SHA, expected $WANT_SHA)"
  say "[sbc-launch] SHA-256 mismatch; keeping existing mod."
  exit 0
fi

mv -f "$TMP_VPK" "$DST_VPK"
trap - EXIT

mkdir -p "$STATE_DIR" 2>/dev/null || true
printf 'version=%s\nclient=%s\npath=%s\n' "$REMOTE_VER" "$REMOTE_CLIENT" "$DST_VPK" > "$STATE_FILE" 2>/dev/null || true
log_msg "Updated $(basename "$DST_VPK"): $REASON"
say "[sbc-launch] Updated $(basename "$DST_VPK") ($REASON)."
notify_user "Street Brawl Companion updated" "Installed v$REMOTE_VER (client $REMOTE_CLIENT)"
exit 0
