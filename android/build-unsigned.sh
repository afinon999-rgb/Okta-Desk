#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
build_tools=${ANDROID_BUILD_TOOLS_DIR:-${ANDROID_HOME:-}/build-tools/35.0.0}
platform=${ANDROID_PLATFORM:-${ANDROID_HOME:-}/platforms/android-35}/android.jar
destination=${1:?Pass an output APK path}
project_tmp=$(mktemp -d)
trap 'rm -rf -- "$project_tmp"' EXIT
mkdir -p "$project_tmp/res" "$project_tmp/classes" "$project_tmp/generated" "$project_tmp/dex"
cp -R "$src/res/." "$project_tmp/res/"
maven_cache=${DESK_ANDROID_MAVEN_CACHE:-$src/../.sites-runtime/android-maven}
python3 "$src/twa/dependencies.py" "$project_tmp" "$maven_cache"
"$build_tools/aapt2" compile --dir "$project_tmp/res" -o "$project_tmp/resources.zip"
resource_packages=com.google.androidbrowserhelper
if [[ -f "$project_tmp/resource-packages.txt" ]]; then
  resource_packages+=":$(cat "$project_tmp/resource-packages.txt")"
fi
"$build_tools/aapt2" link -I "$platform" --manifest "$src/AndroidManifest.xml" --java "$project_tmp/generated" \
  --extra-packages "$resource_packages" -o "$project_tmp/base.apk" "$project_tmp/resources.zip"
mapfile -t sources < <(find "$project_tmp/generated" "$src/src" -name '*.java' | LC_ALL=C sort)
libs=("$project_tmp"/dependencies/*.jar)
classpath=$(IFS=:; echo "${libs[*]}")
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -Xlint:-options -encoding UTF-8 \
  -bootclasspath "$platform:$build_tools/core-lambda-stubs.jar" -classpath "$classpath" -d "$project_tmp/classes" "${sources[@]}"
(cd "$project_tmp/classes" && zip -q -r "$project_tmp/program.jar" .)
# The application and manifest entry points keep their original names. Only used library code ships.
java -Xmx1200m -cp "$build_tools/lib/d8.jar" com.android.tools.r8.R8 --release --no-data-resources \
  --min-api 23 --lib "$platform" --pg-conf "$src/twa/keep-rules.pro" --output "$project_tmp/dex" \
  "$project_tmp/program.jar" "${libs[@]}"
(cd "$project_tmp/dex" && zip -q -0 "$project_tmp/base.apk" classes.dex)
"$build_tools/zipalign" -f -p 4 "$project_tmp/base.apk" "$destination"
