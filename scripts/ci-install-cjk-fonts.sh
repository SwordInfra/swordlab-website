#!/usr/bin/env bash
# Same Noto CJK package as Ubuntu 24.04; avoid apt updates and dependency downloads.
set -euo pipefail

readonly version='20230817+repack1-3'
readonly filename="fonts-noto-cjk_${version}_all.deb"
# https://packages.ubuntu.com/noble/all/fonts-noto-cjk/download
readonly checksum='7d64b985f6fe128c99eae5610d5c047338e572bdcfb2bb09736be01b824a7f6c'
readonly package_path="pool/main/f/fonts-noto-cjk/$filename"
readonly cache_dir="$HOME/.cache/swordlab-ci/fonts"
readonly package="$cache_dir/$filename"

verify() {
    printf '%s  %s\n' "$checksum" "$1" | sha256sum --check --status
}

mkdir -p "$cache_dir"
if ! verify "$package" 2>/dev/null; then
    rm -f "$package"
    tmp="$(mktemp "$cache_dir/font.XXXXXXXX.deb")"
    trap 'rm -f "$tmp"' EXIT
    for mirror in https://archive.ubuntu.com/ubuntu https://mirrors.edge.kernel.org/ubuntu; do
        if curl --fail --location --silent --show-error --connect-timeout 10 --max-time 50 \
            --output "$tmp" "$mirror/$package_path" && verify "$tmp"; then
            mv "$tmp" "$package"
            break
        fi
        echo "::warning::CJK font download or checksum verification failed: $mirror"
    done
fi
verify "$package"
# dpkg verifies package installation locally; no apt network access.
sudo dpkg -i "$package"
for family in 'Noto Sans CJK SC' 'Noto Sans CJK TC' 'Noto Sans CJK JP'; do
    fc-match --format='%{family}\n' "$family" | grep -F "$family"
done
