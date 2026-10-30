#!/bin/sh
# Router platform adapter, not an alteration of the APK native client.
# Android installs server DNS through VpnService.Builder; this adapter scopes
# classic UDP/TCP DNS to devices whose default Xray selection is CSQTT.
set -u
PATH=/opt/bin:/opt/sbin:/usr/sbin:/usr/bin:/sbin:/bin
ROOT=/opt/csqtt250
CONFIG=/opt/etc/xray/configs/00_config.json
EVENT="$ROOT/internet-dns.json"
CHAIN=XKCSQTT_DNS
OWNER=csqtt250-dns
MARK=0x4250/0xffff
TABLE=4250
PREF=1050
STATE="$ROOT/dns-policy.state"
POLICY="$ROOT/dns-policy.owned"
PLAN="$ROOT/dns-policy.plan"
IFACE=csqtt0
LOCK_HELPER=/opt/etc/csqtt/csqtt-flock
ACTION=${1:-sync}
case "$ACTION" in sync|clear) ;; *) echo 'Usage: csqtt-dns-sync.sh sync|clear' >&2; exit 2 ;; esac
umask 077
mkdir -p "$ROOT" || exit 1
[ -x "$LOCK_HELPER" ] || { echo 'DNS adapter requires private csqtt-flock helper' >&2; exit 1; }
exec 9>"$ROOT/dns-policy.lock" || exit 1
"$LOCK_HELPER" -x 9 || exit 1
for tool in ip iptables jq awk sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || { echo "DNS adapter requires $tool" >&2; exit 1; }
done

valid_ip() {
    # Canonical decimal addresses only; no multicast, unspecified, loopback,
    # link-local or limited broadcast. Private DNS/TUN addresses are allowed.
    printf '%s\n' "$1" | awk -F. '
      NF != 4 {exit 1}
      {for(i=1;i<=4;i++) if($i !~ /^[0-9]+$/ || length($i)>3 ||
          ($i != "0" && substr($i,1,1)=="0") || $i+0>255) exit 1;
       if($1+0==0 || $1+0==127 || $1+0>=224 ||
          ($1+0==169 && $2+0==254)) exit 1; exit 0}'
}
valid_device() {
    valid_ip "$1" || return 1
    [ "$1" != "$LAN_IP" ] || return 1
    printf '%s\n' "$1" | awk -F. -v cidr="$LAN_CIDR" '
      function number(ip, a) {split(ip,a,"."); return ((a[1]*256+a[2])*256+a[3])*256+a[4]}
      BEGIN {split(cidr,c,"/"); block=2^(32-c[2]); base=int(number(c[1])/block)*block}
      {n=number($0); exit !(n>=base && n<base+block && (block<=2 || (n>base && n<base+block-1)))}'
}
chain_exists() { iptables -w 5 -t "$1" -S "$CHAIN" >/dev/null 2>&1; }
chain_owned() {
    rules=$(iptables -w 5 -t "$1" -S "$CHAIN") || return 1
    printf '%s\n' "$rules" | awk -v c="$CHAIN" -v o="$OWNER" '
      $1=="-N" && $2==c {next}
      $1=="-A" && $2==c {if(index($0,"--comment " o)==0 &&
          index($0,"--comment \"" o "\"")==0) bad=1; n++; next}
      {bad=1} END {exit(bad || n==0)}' && return 0
    # A failed creation can leave just the chain declaration, before its marker.
    # Only an existing private ownership manifest permits this cleanup case.
    [ -r "$POLICY" ] || return 1
    printf '%s\n' "$rules" | awk -v c="$CHAIN" '
      $1=="-N" && $2==c {n++; next} {bad=1}
      END {exit(bad || n!=1)}'
}
check_chains() {
    for tab in nat mangle; do
        if chain_exists "$tab" && ! chain_owned "$tab"; then
            echo "Refusing foreign $tab/$CHAIN chain" >&2; return 1
        fi
    done
}
delete_rule() {
    tab=$1; shift
    while iptables -w 5 -t "$tab" -C "$@" >/dev/null 2>&1; do
        iptables -w 5 -t "$tab" -D "$@" || return 1
    done
}
policy_owned() {
    [ -r "$POLICY" ] || return 1
    # Empty policy is valid during interrupted creation/cleanup. Any occupied
    # preference/table entry must match exactly what this adapter owns.
    ip rule show | awk -v p="$PREF:" '
      $1==p || /lookup 4250([ ]|$)/ {
        if(NF!=7 || $1!=p || $2!="from" || $3!="all" ||
           $4!="fwmark" || $5!="0x4250/0xffff" ||
           $6!="lookup" || $7!="4250") bad=1
      } END {exit bad}' || return 1
    routes=$(ip route show table "$TABLE" 2>/dev/null) || routes=''
    printf '%s\n' "$routes" | awk '
      NF==0 {next}
      $1=="default" && $2=="dev" && $3=="csqtt0" &&
        (NF==3 || (NF==5 && $4=="scope" && $5=="link")) {n++;next}
      {bad=1} END {exit(bad || n>1)}'
}
clear_owned() {
    # Never flush unrelated tables/chains or change the main route/TUN device.
    check_chains || return 1
    if [ -r "$POLICY" ] && ! policy_owned; then
        echo 'Foreign mutation of owned policy 1050/4250; refusing cleanup' >&2
        return 1
    fi
    failed=0
    for tab in nat mangle; do
        delete_rule "$tab" PREROUTING -m comment --comment "$OWNER" -j "$CHAIN" || failed=1
    done
    for proto in udp tcp; do
        delete_rule nat POSTROUTING -m mark --mark "$MARK" -o "$IFACE" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j MASQUERADE || failed=1
    done
    if [ -r "$POLICY" ]; then
        old_ip=$(cat "$POLICY")
        if valid_ip "$old_ip"; then
            for proto in udp tcp; do
                delete_rule nat POSTROUTING -m mark --mark "$MARK" -o "$IFACE" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j SNAT --to-source "$old_ip" || failed=1
            done
        fi
        # Only delete our exact policy selector and expected single route.
        while ip rule del priority "$PREF" fwmark "$MARK" table "$TABLE" 2>/dev/null; do :; done
        ip route del table "$TABLE" default dev "$IFACE" 2>/dev/null || true
    fi
    for tab in nat mangle; do
        if chain_exists "$tab"; then
            iptables -w 5 -t "$tab" -F "$CHAIN" || failed=1
            if ! iptables -w 5 -t "$tab" -X "$CHAIN"; then
                # A foreign reference must never be deleted. Retain our marker
                # so the next clear can retry without misidentifying the chain.
                iptables -w 5 -t "$tab" -A "$CHAIN" -m comment --comment "$OWNER" -j RETURN || true
                failed=1
            fi
        fi
    done
    rm -f "$STATE" "$PLAN"
    [ "$failed" -ne 0 ] || rm -f "$POLICY"
    [ "$failed" -eq 0 ]
}
if [ "$ACTION" = clear ]; then clear_owned; exit $?; fi
# Mihomo owns its DNS policy; never apply stale Xray device selections to it.
if ! pidof xray >/dev/null 2>&1; then clear_owned; exit $?; fi

# Malformed/missing configuration or stale server state removes our adaptation
# instead of retaining a previous device's DNS interception indefinitely.
if [ ! -r "$EVENT" ] || [ ! -r "$CONFIG" ] ||
    ! jq -e 'type=="object" and (.dns|type=="array")' "$EVENT" >/dev/null 2>&1 ||
    ! jq -e '.routing.rules|type=="array"' "$CONFIG" >/dev/null 2>&1; then
    clear_owned; exit $?
fi
LAN_CIDR=''
LAN_IP=''
for bridge in br0 br-lan; do
    candidate=$(ip -o -4 addr show dev "$bridge" scope global 2>/dev/null | awk 'NR==1 {print $4}')
    address=${candidate%/*}
    prefix=${candidate#*/}
    valid_ip "$address" || continue
    printf '%s\n' "$prefix" | awk '/^[0-9]+$/ && $0>=1 && $0<=32 {ok=1} END{exit !ok}' || continue
    LAN_IP=$address
    LAN_CIDR=$(printf '%s\n' "$address" | awk -F. -v p="$prefix" '
      {n=(($1*256+$2)*256+$3)*256+$4; b=2^(32-p); n=int(n/b)*b;
       a=int(n/16777216); n-=a*16777216; c=int(n/65536); n-=c*65536; d=int(n/256);
       printf "%d.%d.%d.%d/%d",a,c,d,n-d*256,p}')
    break
done
if [ -z "$LAN_CIDR" ]; then
    echo 'LAN bridge IPv4 is unavailable; DNS adaptation removed' >&2
    clear_owned; exit $?
fi
CLIENT_IP=$(jq -r '.client_ip // .ip // empty' "$EVENT") || exit 1
if ! valid_ip "$CLIENT_IP"; then
    echo 'No valid server tunnel IPv4: DNS adaptation removed' >&2
    clear_owned; exit $?
fi
DNS=77.88.8.8
dns_list=$(jq -r '.dns[] | select(type=="string")' "$EVENT") || exit 1
while IFS= read -r candidate; do
    if valid_ip "$candidate"; then DNS=$candidate; break; fi
done <<EOF
$dns_list
EOF

# Defaults come from ruleTag, since source can be null in generated Xray JSON.
# First matching default per device wins; service/site rules are not defaults.
rows=$(jq -r '
  [.routing.rules[] | select(.ruleTag|type=="string") |
   select(.ruleTag|test("^(device:[0-9.]+:)?VPN(\\|.*)?$")) |
   {device:(if (.ruleTag|startswith("device:")) then
       (.ruleTag|split(":"))[1] else "global" end),
    target:(.outboundTag // "")}] |
  reduce .[] as $r ([]; if any(.[]; .device==$r.device) then . else .+[$r] end) |
  .[] | [.device,.target] | @tsv' "$CONFIG") || exit 1
GLOBAL=0
SELECTED=''
EXCLUDED=''
TAB=$(printf '\t')
count=0
while IFS="$TAB" read -r device target; do
    [ -n "$device" ] || continue
    if [ "$device" = global ]; then
        [ "$target" != csqtt ] || GLOBAL=1
        continue
    fi
    valid_device "$device" || continue
    count=$((count+1))
    [ "$count" -le 253 ] || { echo 'Too many device defaults' >&2; clear_owned; exit 1; }
    if [ "$target" = csqtt ]; then SELECTED="$SELECTED $device"
    else EXCLUDED="$EXCLUDED $device"; fi
done <<EOF
$rows
EOF
if [ "$GLOBAL" -eq 0 ] && [ -z "$SELECTED" ]; then clear_owned; exit $?; fi
ip link show dev "$IFACE" >/dev/null 2>&1 || { clear_owned; exit 0; }

if [ -r "$POLICY" ] && ! policy_owned; then
    echo 'Foreign mutation of owned policy 1050/4250; refusing modification' >&2
    exit 1
fi

fingerprint=$(printf '%s\n' "$DNS" "$CLIENT_IP" "$GLOBAL" "$SELECTED" "$EXCLUDED" "$LAN_CIDR" "$LAN_IP" | sha256sum)
first_jump_owned() {
    iptables -w 5 -t "$1" -S PREROUTING | awk -v c="$CHAIN" -v o="$OWNER" '
      $1=="-A" {if(!seen++) good=(index($0,"-j " c)>0 &&
        (index($0,"--comment " o)>0 || index($0,"--comment \"" o "\"")>0))}
      END {exit !good}'
}
if [ -r "$STATE" ] && [ "$(cat "$STATE")" = "$fingerprint" ] &&
    chain_owned nat && chain_owned mangle &&
    first_jump_owned nat && first_jump_owned mangle &&
    ip rule show | awk -v p="$PREF:" '$1==p && /fwmark 0x4250\/0xffff/ && /lookup 4250/ {found=1} END{exit !found}' &&
    ip route show table "$TABLE" | awk '$1=="default" && $2=="dev" && $3=="csqtt0" {found=1} END{exit !found}'; then exit 0; fi
check_chains || exit 1
if [ ! -r "$POLICY" ]; then
    occupied=$(ip rule show | awk -v p="$PREF:" '$1==p || /lookup 4250([ ]|$)/ {print}')
    routes=$(ip route show table "$TABLE" 2>/dev/null) || routes=''
    if [ -n "$occupied" ] || [ -n "$routes" ]; then
        echo 'Refusing foreign policy rule/table 1050/4250' >&2; exit 1
    fi
fi
clear_owned || exit 1
applying=1
apply_failed() {
    trap - HUP INT TERM
    [ "$applying" -eq 0 ] || clear_owned
    echo 'DNS adaptation failed; owned rules removed' >&2
    exit 1
}
trap apply_failed HUP INT TERM
# Record ownership before the first mutation, allowing cleanup on a partial run.
printf '%s\n' "$CLIENT_IP" > "$POLICY" || apply_failed
for tab in nat mangle; do
    iptables -w 5 -t "$tab" -N "$CHAIN" || apply_failed
    # Ownership marker is also the terminal no-match return.
    iptables -w 5 -t "$tab" -A "$CHAIN" -m comment --comment "$OWNER" -j RETURN || apply_failed
    # Protect the router itself; full-bypass devices are in EXCLUDED below.
    for protected in "$LAN_IP"; do
        iptables -w 5 -t "$tab" -I "$CHAIN" 1 -s "$protected/32" -m comment --comment "$OWNER" -j RETURN || apply_failed
    done
    for excluded in $EXCLUDED; do
        iptables -w 5 -t "$tab" -I "$CHAIN" 1 -s "$excluded/32" -m comment --comment "$OWNER" -j RETURN || apply_failed
    done
done
sources=$SELECTED
[ "$GLOBAL" -eq 0 ] || sources="$LAN_CIDR"
for source in $sources; do
    case "$source" in */*) ;; *) source="$source/32" ;; esac
    for proto in udp tcp; do
        # Insert ahead of the terminal return but after protected/excluded rules.
        pos=$(iptables -w 5 -t mangle -S "$CHAIN" | awk '$1=="-A"{n++} END{print n}')
        iptables -w 5 -t mangle -I "$CHAIN" "$pos" -s "$source" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j MARK --set-xmark "$MARK" || apply_failed
        pos=$((pos+1))
        iptables -w 5 -t mangle -I "$CHAIN" "$pos" -s "$source" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j ACCEPT || apply_failed
        pos=$(iptables -w 5 -t nat -S "$CHAIN" | awk '$1=="-A"{n++} END{print n}')
        iptables -w 5 -t nat -I "$CHAIN" "$pos" -s "$source" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j DNAT --to-destination "$DNS:53" || apply_failed
    done
done
ip route add table "$TABLE" default dev "$IFACE" || apply_failed
ip rule add priority "$PREF" fwmark "$MARK" table "$TABLE" || apply_failed
for proto in udp tcp; do
    iptables -w 5 -t nat -I POSTROUTING 1 -m mark --mark "$MARK" -o "$IFACE" -p "$proto" --dport 53 -m comment --comment "$OWNER" -j SNAT --to-source "$CLIENT_IP" || apply_failed
done
# Expose only after all prerequisites exist: nat first, then the route mark.
iptables -w 5 -t nat -I PREROUTING 1 -m comment --comment "$OWNER" -j "$CHAIN" || apply_failed
iptables -w 5 -t mangle -I PREROUTING 1 -m comment --comment "$OWNER" -j "$CHAIN" || apply_failed
printf '%s\n' "$fingerprint" > "$STATE" || apply_failed
printf 'dns=%s\nip=%s\nglobal=%s\nselected=%s\nexcluded=%s\n' "$DNS" "$CLIENT_IP" "$GLOBAL" "$SELECTED" "$EXCLUDED" > "$PLAN" || apply_failed
applying=0
trap - HUP INT TERM
exit 0
