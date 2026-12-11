#!/bin/sh
# Decide whether a planned-outage power off may run now.
#
# Usage: outage-poweroff-guard.sh <window_start_epoch> <window_end_epoch>
# Exit 0 means "power off now is allowed". Any non-zero exit means "do not".
#
# Fail-closed rule: any error (bad arguments, date or timedatectl missing,
# failing or printing anything unexpected) denies the power off.
#
# Allowed only when all of these hold:
#   - both arguments are integers and start < end
#   - start <= now < end, with now from `date +%s`
#   - the kernel clock is synchronized (timedated NTPSynchronized is "yes")
# Raspberry Pis have no battery-backed clock, so after an outage the clock
# starts at the last shutdown time. A leftover timer would fire as soon as
# NTP corrects the clock; the window check keeps it from powering off again.

deny() {
  echo "outage-poweroff-guard: deny: $1" >&2
  exit "$2"
}

[ "$#" -eq 2 ] || deny "expected 2 arguments" 2
start=$1
end=$2
case $start in ''|*[!0-9]*) deny "window start is not an integer" 2 ;; esac
case $end in ''|*[!0-9]*) deny "window end is not an integer" 2 ;; esac
[ "$start" -lt "$end" ] || deny "window start is not before end" 2

now=$(date +%s 2>/dev/null) || deny "date failed" 2
case $now in ''|*[!0-9]*) deny "date printed no epoch" 2 ;; esac

synced=$(LC_ALL=C timedatectl show -p NTPSynchronized --value 2>/dev/null) ||
  deny "timedatectl failed" 2
[ "$now" -ge "$start" ] || deny "before window (now=$now start=$start)" 1
[ "$now" -lt "$end" ] || deny "after window (now=$now end=$end)" 1
[ "$synced" = "yes" ] || deny "clock is not synchronized" 1

echo "outage-poweroff-guard: allow: now=$now in [$start,$end) and clock synchronized" >&2
exit 0
