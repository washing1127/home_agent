#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
tools="$sdk/build-tools/34.0.0"
android="$sdk/platforms/android-34/android.jar"
test -f "$android" && test -x "$tools/aapt2" || { echo "需要 Android SDK 34 和 Build Tools 34.0.0" >&2; exit 1; }
mkdir -p dist
tmp=$(mktemp -d "$PWD/dist/build.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/classes" "$tmp/gen"
javac --release 8 -encoding UTF-8 -d "$tmp" src/space/washing/home/Policy.java test/PolicyTest.java
java -ea -cp "$tmp" space.washing.home.PolicyTest
"$tools/aapt2" compile --dir res -o "$tmp/resources.zip"
"$tools/aapt2" link -I "$android" --manifest AndroidManifest.xml --java "$tmp/gen" \
  -A assets -o "$tmp/app.apk" "$tmp/resources.zip"
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$android:$tools/core-lambda-stubs.jar" -d "$tmp/classes" \
  src/space/washing/home/*.java "$tmp/gen/space/washing/home/R.java"
if [[ "${CHECK_LINT:-0}" == 1 ]]; then
  ANDROID_HOME="$sdk" "$sdk/cmdline-tools/latest/bin/lint" --offline --exitcode --quiet --sources src --classpath "$tmp/classes" .
fi
"$tools/d8" --min-api 29 --lib "$android" --output "$tmp" "$tmp"/classes/space/washing/home/*.class
(cd "$tmp" && zip -q app.apk classes.dex)
"$tools/zipalign" -f 4 "$tmp/app.apk" "$tmp/aligned.apk"
# A machine-local test identity. Never use the test key for production distribution.
umask 077
keys="$HOME/.android/home-assistant-test"
mkdir -p "$keys"
if [[ ! -e "$keys/key.p12" ]]; then
  if [[ ! -e "$keys/pass" ]]; then openssl rand -hex 24 > "$keys/pass"; fi
  keytool -genkeypair -keystore "$keys/key.p12" -storepass:file "$keys/pass" -alias test \
    -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Family Assistant Local Test"
fi
"$tools/apksigner" sign --ks "$keys/key.p12" --ks-pass "file:$keys/pass" --out "$tmp/signed.apk" "$tmp/aligned.apk"
"$tools/apksigner" verify --verbose "$tmp/signed.apk"
mv "$tmp/signed.apk" dist/family-assistant.apk
ls -lh dist/family-assistant.apk
