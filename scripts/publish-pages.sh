#!/usr/bin/env bash
# Publish a vendordep to the gh-pages branch, which GitHub Pages serves at
# https://<owner>.github.io/<repo>/ :
#   maven/...         maven repo (what the vendordep JSON's mavenUrls points at)
#   <name>.json       vendordep JSON (its jsonUrl; WPILib's "Install new libraries (online)" and
#                     "Check for updates" read it)
#
# Usage: scripts/publish-pages.sh <maven-repo-dir> <vendordep.json> <version> [<more-vendordep.json>...]
#   For MayhemCpp: scripts/build-cpp-vendordep.py --output <dir> writes <dir>/repos/releases and
#   <dir>/MayhemCpp.json and MayhemCpp-2027.json (WPILib 2027); pass ARTIFACT_DIR=mayhemlib/MayhemCpp-cpp.
# Environment:
#   PAGES_REMOTE  git remote URL to push to (CI sets this to an authenticated https URL)
#   PAGES_BRANCH  default gh-pages
#   ARTIFACT_DIR  maven path of the artifact, default mayhemlib/MayhemLib-java (the Java vendordep
#                 published up to v0.9.59, still hosted). MayhemCpp uses mayhemlib/MayhemCpp-cpp.
#
# A published version is never overwritten: Gradle caches artifacts by version, so changing one in
# place would leave users with stale or mismatched jars. If <version> is already hosted this does
# nothing; bump the library's version (lib-cpp/include/mayhem/version.hpp for MayhemCpp) to ship changes.
set -euo pipefail

[[ $# -ge 3 ]] || { echo "usage: $0 <maven-repo-dir> <vendordep.json> <version> [<more-vendordep.json>...]" >&2; exit 2; }
REPO_DIR="$(cd "$1" && pwd)"
JSONS=()
for json in "$2" "${@:4}"; do JSONS+=("$(cd "$(dirname "$json")" && pwd)/$(basename "$json")"); done
JSON_NAME="$(basename "$2")"
VERSION="$3"
ARTIFACT_DIR="${ARTIFACT_DIR:-mayhemlib/MayhemLib-java}"
LABEL="${JSON_NAME%.json}"
BRANCH="${PAGES_BRANCH:-gh-pages}"
REMOTE="${PAGES_REMOTE:?set PAGES_REMOTE to the git remote URL}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"

# Start a fresh branch only when the remote really has none (ls-remote exits 2); a network or
# auth error (exit 128) must not be mistaken for that.
set +e
git ls-remote --exit-code --heads "$REMOTE" "$BRANCH" >/dev/null
EXISTS=$?
set -e
if [[ $EXISTS -eq 0 ]]; then
  git clone --quiet --depth 1 --branch "$BRANCH" "$REMOTE" pages
  cd pages
elif [[ $EXISTS -eq 2 ]]; then
  # First publish: start the branch from scratch (it holds only hosted files, no source history).
  mkdir pages && cd pages
  git init --quiet -b "$BRANCH"
  git remote add origin "$REMOTE"
else
  echo "cannot reach $REMOTE (git ls-remote exit $EXISTS); nothing published" >&2
  exit 1
fi

if [[ -d "maven/$ARTIFACT_DIR/$VERSION" ]]; then
  echo "::notice::$LABEL $VERSION is already hosted on $BRANCH; leaving it unchanged. Bump the lib version to publish library changes."
  exit 0
fi

# Only this version (a local build/repos/releases can hold older ones), plus the artifact's
# maven-metadata.xml. ARTIFACT_DIR must match the groupId/artifactId the vendordep JSON names.
[[ -d "$REPO_DIR/$ARTIFACT_DIR/$VERSION" ]] || { echo "no $ARTIFACT_DIR/$VERSION under $REPO_DIR" >&2; exit 1; }
mkdir -p "maven/$ARTIFACT_DIR"
cp -R "$REPO_DIR/$ARTIFACT_DIR/$VERSION" "maven/$ARTIFACT_DIR/"
cp "$REPO_DIR/$ARTIFACT_DIR"/maven-metadata.xml* "maven/$ARTIFACT_DIR/"
cp "${JSONS[@]}" .
touch .nojekyll   # serve files as-is (no Jekyll processing)

git add -A
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "$LABEL $VERSION"
git push --quiet origin "HEAD:$BRANCH"
echo "Published $LABEL $VERSION to $BRANCH"
