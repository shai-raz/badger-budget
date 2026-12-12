#!/bin/sh
# Runs inside a throwaway node:22-bookworm-slim container (see README.md): installs the same
# Chromium as Badger's image, plus Xvfb for the headful runs, then runs check.mjs.
# Dependencies go to /app inside the container, so only out/ is written to this folder.
set -eu
apt-get update -qq
apt-get install -y -qq --no-install-recommends chromium fonts-liberation xvfb xauth ca-certificates >/dev/null
mkdir -p /app
cp /work/check.mjs /work/package.json /app/
cd /app
npm install --no-audit --no-fund --loglevel=error
OUT_DIR=/work/out xvfb-run -a node check.mjs "$@"
