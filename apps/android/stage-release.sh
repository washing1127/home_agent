#!/usr/bin/env bash
# Stage only the family's signed APK and its public metadata before building the PWA.
set -euo pipefail
cd "$(dirname "$0")"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
tools="$sdk/build-tools/34.0.0"
apk=dist/family-assistant.apk
"$tools/zipalign" -c 4 "$apk"
certs=$("$tools/apksigner" verify --print-certs "$apk")
signers=$(printf '%s\n' "$certs" | awk '/^Signer #[0-9]+ certificate SHA-256 digest:/ {print $NF}')
if [[ "$signers" != 4d87d47053ad39f96ababd391d07757d9ff9e975bf5d700a41c8856b12e300f3 ]]; then
  echo '签名与家庭助手 0.1.0 不一致，停止发布。' >&2
  exit 1
fi
badging=$("$tools/aapt2" dump badging "$apk")
node --input-type=module - "$badging" <<'NODE'
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const info=process.argv[2];
const entry=/^package: name='space\.washing\.home' versionCode='(\d+)' versionName='(\d+\.\d+\.\d+)'/.exec(info);
if (!entry || Number(entry[1])<2 || !/^sdkVersion:'29'$/m.test(info)) throw new Error('请检查包名、版本和最低 Android 版本。');
const apk=readFileSync('dist/family-assistant.apk');
const metadata={version:entry[2],sizeBytes:apk.length,sha256:createHash('sha256').update(apk).digest('hex')};
const dir='../pwa/public/downloads';
mkdirSync(dir,{recursive:true});
writeFileSync(dir+'/family-assistant.apk',apk);
writeFileSync(dir+'/android.json',JSON.stringify(metadata)+'\n');
console.log(metadata);
NODE
