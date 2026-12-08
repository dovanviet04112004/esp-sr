#!/usr/bin/env bash
# The bench CA, kept when it exists, and certificates it signs for the broker's mqtts and the web's HTTPS, valid for
# every name or IP given, written to deploy/certs/{ca,broker,web}/ (KEHOACH 10.14).
set -euo pipefail

[[ $# -ge 1 ]] || { echo "usage: gen_certs.sh <host name or IP>..." >&2; exit 1; }
out="$(cd "$(dirname "$0")" && pwd)/certs"
ca_days=3650
# Apple refuses a TLS certificate valid longer than 825 days, even from a CA the phone trusts.
leaf_days=825

sans=()
for host in "$@"; do
  if [[ "$host" =~ ^[0-9.]+$ ]]; then sans+=("IP:$host"); else sans+=("DNS:$host"); fi
done
san="$(IFS=,; echo "${sans[*]}")"
mkdir -p "$out/ca" "$out/broker" "$out/web"
# A new CA would orphan every phone and firmware image that trusts the old one.
if [[ ! -f "$out/ca/ca.key" ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days "$ca_days" -subj "/CN=esp-sr bench CA" \
    -keyout "$out/ca/ca.key" -out "$out/ca/ca.crt"
fi
for leaf in broker web; do
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$1" -keyout "$out/$leaf/$leaf.key" -out "$out/$leaf/$leaf.csr"
  openssl x509 -req -in "$out/$leaf/$leaf.csr" -CA "$out/ca/ca.crt" -CAkey "$out/ca/ca.key" -CAcreateserial \
    -days "$leaf_days" -out "$out/$leaf/$leaf.crt" -extfile <(printf "subjectAltName=%s\nextendedKeyUsage=serverAuth\n" "$san")
  rm -f "$out/$leaf/$leaf.csr"
done
cp "$out/ca/ca.crt" "$out/broker/ca.crt"
rm -f "$out/ca/ca.srl"
chmod 600 "$out"/*/*.key
echo "certificates for $san in $out; install $out/ca/ca.crt on each computer and phone, and embed it for NET_MQTT_REQUIRE_TLS"
