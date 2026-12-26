#!/bin/sh
set -eu

ca_source=${AILA_ENTERPRISE_CA_DIR:-/etc/aila/ca}
ca_destination=/usr/local/share/ca-certificates/aila-enterprise
bundle=${AILA_GIT_CA_FILE:-/etc/ssl/certs/ca-certificates.crt}

if [ ! -d "$ca_source" ]; then
    echo "aila: enterprise CA directory is not mounted: $ca_source" >&2
    exit 1
fi

mkdir -p "$ca_destination"
rm -f "$ca_destination"/*.crt
imported=0
for certificate in "$ca_source"/*.pem "$ca_source"/*.crt; do
    [ -f "$certificate" ] || continue
    name=$(basename "$certificate")
    cp "$certificate" "$ca_destination/$name.crt"
    chmod 0644 "$ca_destination/$name.crt"
    imported=1
done

if [ "$imported" -eq 1 ] || [ -n "${AILA_GIT_CA_FILE:-}" ]; then
    if [ "$imported" -eq 1 ]; then
        update-ca-certificates
    fi
    if [ ! -f "$bundle" ]; then
        echo "aila: configured Git CA bundle does not exist: $bundle" >&2
        exit 1
    fi
    git config --system http.sslCAInfo "$bundle"
    export GIT_SSL_CAINFO="$bundle"
    export SSL_CERT_FILE="$bundle"
    export REQUESTS_CA_BUNDLE="$bundle"
    export CURL_CA_BUNDLE="$bundle"
    export NODE_EXTRA_CA_CERTS="$bundle"
fi

credential_file=${AILA_GIT_CREDENTIAL_FILE:-}
if [ -n "$credential_file" ]; then
    if [ ! -f "$credential_file" ] || [ ! -r "$credential_file" ]; then
        echo "aila: configured credential store is not a readable regular file" >&2
        exit 1
    fi
    git config --system credential.useHttpPath false
    git config --system --unset-all credential.helper 2>/dev/null || true
    git config --system credential.helper "store --file=$credential_file"
fi

if [ -n "${AILA_GIT_ASKPASS:-}" ]; then
    if [ ! -x "$AILA_GIT_ASKPASS" ]; then
        echo "aila: configured askpass program is not executable" >&2
        exit 1
    fi
    git config --system core.askPass "$AILA_GIT_ASKPASS"
fi

export GIT_TERMINAL_PROMPT=0
exec gosu aila aila "$@"
