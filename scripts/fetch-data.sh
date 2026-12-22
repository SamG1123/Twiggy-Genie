#!/usr/bin/env bash
# The json files are already committed in data/. This just re-downloads the original zip.
set -e

URL="https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip"
cd "$(dirname "$0")/../data"

curl -L -o twiggy_genie_v1.zip "$URL"
mkdir -p raw
python -c "import zipfile; zipfile.ZipFile('twiggy_genie_v1.zip').extractall('raw')"
cp raw/twiggy_genie_v1/{restaurants,dishes,intents}.json .
echo "done"
