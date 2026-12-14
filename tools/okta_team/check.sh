#!/bin/sh
set -eu
mkdir /tmp/app
cd /tmp/app
tar --no-same-owner -xf /candidate.tar
sha256sum -c /deps/lock.sha256
cp -a /deps/node_modules .
exec node /checks/check-source.mjs
