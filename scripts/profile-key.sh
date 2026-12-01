#!/bin/sh
# Give the nightly workflow write access to the profile repository, one time.
#
# Usage: scripts/profile-key.sh [LOGIN]
# Needs: gh, logged in as the owner of both repositories, and ssh-keygen.
#
# The script makes a new SSH key. It adds the public key to LOGIN/LOGIN as a
# deploy key with write access, and the private key to LOGIN/koi-grain as the
# secret PROFILE_DEPLOY_KEY. Then it deletes the key files. The key never shows
# on the screen.
#
# Undo:
#   gh repo deploy-key list -R LOGIN/LOGIN    (find the id of "koi-grain nightly")
#   gh repo deploy-key delete ID -R LOGIN/LOGIN
#   gh secret delete PROFILE_DEPLOY_KEY -R LOGIN/koi-grain
set -eu
login=${1:-tonywonguf}
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
ssh-keygen -q -t ed25519 -N "" -C "koi-grain nightly" -f "$dir/key"
gh repo deploy-key add "$dir/key.pub" -R "$login/$login" --allow-write --title "koi-grain nightly"
gh secret set PROFILE_DEPLOY_KEY -R "$login/koi-grain" <"$dir/key"
echo "The deploy key and the secret PROFILE_DEPLOY_KEY are set."
