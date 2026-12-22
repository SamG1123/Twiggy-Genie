#!/usr/bin/env bash
set -e

URL="https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip"
cd "$(dirname "$0")/../data"

curl -L -o twiggy_genie_v1.zip "$URL"
mkdir -p raw
unzip -o twiggy_genie_v1.zip -d raw
echo "done -> data/raw"
