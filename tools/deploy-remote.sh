#!/usr/bin/env bash
# Deploy the latest pushed code to the live server over SSH (host alias "daysafaris" in ~/.ssh/config).
#   tools/deploy-remote.sh            # deploy.sh on the server: backup, pull (ff-only), migrate, collectstatic, restart
# Run it from your computer after `git push`. Needs the SSH key set up in cPanel > SSH Access (name: claude_deploy).
set -euo pipefail
ssh daysafaris 'cd ~/DaySafaris && PYTHON=/home/daysafaris/virtualenv/DaySafaris/3.12/bin/python ./deploy.sh && mkdir -p tmp && touch tmp/restart.txt && echo "App restart requested." && git log --oneline -1'
