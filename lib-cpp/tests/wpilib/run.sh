#!/usr/bin/env bash
# Builds and runs the adapter headers (WPILib + Phoenix 6) against the real libraries.
# Usage: run.sh [2026|2027]   (default: both). Linux x86-64; needs g++ 13+, curl and python3.
# Libraries are downloaded once to $MAYHEM_WPILIB_DEPS (default lib-cpp/build/wpilib-deps).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [ $# -eq 0 ]; then "$0" 2026; "$0" 2027; exit 0; fi
case "$1" in
  2026) WPI=2026.2.2 PHOENIX=26.3.0 STD=c++20
        SIMS="" GROUP=edu/wpi/first COMMANDS=wpilibNewCommands
        MODULES="wpilibc hal cameraserver cscore ntcore apriltag wpimath wpinet wpiutil" ;;
  2027) WPI=2027.1-1.0-beta PHOENIX=27.0.0-beta-1 STD=c++23
        SIMS="simProPigeon3" GROUP=org/wpilib COMMANDS=commandsv2
        MODULES="wpilibc hal ntcore telemetry tunables fields datalog wpimath wpinet wpiutil" ;;
  *) echo "usage: run.sh [2026|2027]" >&2; exit 2 ;;
esac
DEPS="${MAYHEM_WPILIB_DEPS:-$ROOT/build/wpilib-deps}/$WPI+$PHOENIX"
if [ ! -f "$DEPS/complete" ]; then
  rm -rf "$DEPS"; mkdir -p "$DEPS/zip" "$DEPS/include" "$DEPS/libs"
  fetch() {  # url directory
    curl -fsSL --retry 3 -o "$DEPS/zip/part.zip" "$1"
    python3 -I -c "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$DEPS/zip/part.zip" "$2"
  }
  for m in $MODULES $COMMANDS; do
    base="https://frcmaven.wpi.edu/artifactory/release/$GROUP/$m/$m-cpp/$WPI/$m-cpp-$WPI"
    fetch "$base-headers.zip" "$DEPS/include"
    fetch "$base-linuxx86-64.zip" "$DEPS/libs"
  done
  if [ "$1" = 2027 ]; then
    # hal's transitive dependency, versioned on its own.
    fetch "https://frcmaven.wpi.edu/artifactory/release/org/wpilib/mrclib/mrclib-cpp/2027.1.3/mrclib-cpp-2027.1.3-headers.zip" "$DEPS/include"
    fetch "https://frcmaven.wpi.edu/artifactory/release/org/wpilib/mrclib/mrclib-cpp/2027.1.3/mrclib-cpp-2027.1.3-linuxx86-64.zip" "$DEPS/libs"
  fi
  phoenix="https://maven.ctr-electronics.com/release/com/ctre/phoenix6"
  for a in wpiapi-cpp tools; do fetch "$phoenix/$a/$PHOENIX/$a-$PHOENIX-headers.zip" "$DEPS/include"; done
  for a in wpiapi-cpp-sim tools-sim simTalonSRX simVictorSPX simPigeonIMU simProTalonFX simProTalonFXS \
           simProCANcoder simProPigeon2 simProCANrange simProCANdi simProCANdle $SIMS; do
    fetch "$phoenix/sim/$a/$PHOENIX/$a-$PHOENIX-linuxx86-64.zip" "$DEPS/libs"
  done
  # One folder to link and load from.
  mkdir -p "$DEPS/lib"; find "$DEPS/libs" -name '*.so*' ! -name '*.debug' -exec mv {} "$DEPS/lib/" \;
  rm -rf "$DEPS/zip" "$DEPS/libs"; touch "$DEPS/complete"
fi
OUT="$ROOT/build/wpilib-$1"; mkdir -p "$OUT"
LIBS=""; for so in "$DEPS"/lib/*.so; do LIBS="$LIBS -l:$(basename "$so")"; done
# shellcheck disable=SC2086
"${CXX:-g++}" -std=$STD -O1 -Wall -Wextra -Wno-unused-parameter -Wno-misleading-indentation -I"$ROOT/include" -isystem "$DEPS/include" \
  "$ROOT/tests/wpilib/adapters_test.cpp" -o "$OUT/adapters_test" \
  -L"$DEPS/lib" $LIBS -Wl,-rpath,"$DEPS/lib" -Wl,-rpath-link,"$DEPS/lib" -lpthread
echo "WPILib $WPI, Phoenix 6 $PHOENIX:"
"$OUT/adapters_test"
