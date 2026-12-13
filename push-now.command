#!/bin/bash
cd "$(dirname "$0")"
git push origin voice-first-everything 2>&1 | tee data/push.log
echo "Done. You can close this window."
