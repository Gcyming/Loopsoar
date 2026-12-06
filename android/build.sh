#!/usr/bin/env bash
set -euo pipefail
cd /root/work/loopsoar-apk
BT=/usr/lib/android-sdk/build-tools/29.0.3
DJAR=/root/work/android-tools/android-14/lib/d8.jar
AJAR=/usr/lib/android-sdk/platforms/android-23/android.jar
rm -rf out
mkdir -p out/classes out/dex

echo "[1/7] compile java"
find src -name '*.java' > out/sources.txt
javac -source 8 -target 8 -Xlint:-options -classpath "$AJAR" -d out/classes @out/sources.txt

echo "[2/7] aapt2 compile"
"$BT/aapt2" compile --dir res -o out/res.zip

echo "[3/7] aapt2 link (with assets)"
"$BT/aapt2" link -o out/unsigned.apk -I "$AJAR" --manifest AndroidManifest.xml \
  --min-sdk-version 23 --target-sdk-version 28 --auto-add-overlay \
  -A assets out/res.zip

echo "[4/7] d8"
find out/classes -name '*.class' > out/classes.txt
java -cp "$DJAR" com.android.tools.r8.D8 --release --min-api 23 --lib "$AJAR" --output out/dex @out/classes.txt

echo "[5/7] merge dex"
python3 - <<'PY'
import shutil, zipfile, os
shutil.copy('out/unsigned.apk', 'out/withdex.apk')
with zipfile.ZipFile('out/withdex.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    z.write('out/dex/classes.dex', 'classes.dex')
print('dex added', os.path.getsize('out/dex/classes.dex'))
PY

echo "[6/7] align"
"$BT/zipalign" -f -p 4 out/withdex.apk out/aligned.apk

echo "[7/7] sign"
if [ ! -f loopsoar-release.jks ]; then
  keytool -genkeypair -keystore loopsoar-release.jks -storepass loopsoar2026 -keypass loopsoar2026 \
    -alias loopsoar -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Loopsoar Mobile, OU=Loopsoar, O=Loopsoar, L=Unknown, ST=Unknown, C=CN"
fi
"$BT/apksigner" sign --ks loopsoar-release.jks --ks-key-alias loopsoar \
  --ks-pass pass:loopsoar2026 --key-pass pass:loopsoar2026 \
  --v1-signing-enabled true --v2-signing-enabled true \
  --out out/Loopsoar-0.2.1.apk out/aligned.apk

echo "--- verify"
"$BT/apksigner" verify --print-certs out/Loopsoar-0.2.1.apk | head -12
"$BT/aapt" dump badging out/Loopsoar-0.2.1.apk | head -14
ls -lh out/Loopsoar-0.2.1.apk
