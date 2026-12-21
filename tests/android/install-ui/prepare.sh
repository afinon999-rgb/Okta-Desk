#!/usr/bin/env bash
set -euo pipefail
umask 077
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj '/CN=Desk ephemeral local QA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout ca.key -out ca.pem 2>/dev/null
openssl req -nodes -new -newkey rsa:2048 -keyout site.key -out site.csr -subj '/CN=localhost' 2>/dev/null
printf '%s\n' 'subjectAltName=DNS:localhost' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' > ext
openssl x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out site.pem -days 1 -extfile ext
rm ca.key
openssl verify -CAfile ca.pem -verify_hostname localhost site.pem
for alias in demo other;do
  openssl rand -hex 24 > "$alias.pass"
  keytool -genkeypair -alias "$alias" -keyalg RSA -keysize 3072 -validity 2 -storetype PKCS12 -keystore "$alias.p12" -storepass:file "$alias.pass" -dname 'CN=Temporary QA Only' -noprompt 2>/dev/null
done
for code in 19 20 21; do
  # All packages use the isolated CA and test label. The incoming package only
  # drops testOnly in its temporary generated manifest for the system installer.
  python3 - "$code" >build.log 2>&1 <<'PYBUILD' || { tail -25 build.log; exit 1; }
import os,runpy,subprocess,sys,tempfile
from pathlib import Path
import xml.etree.ElementTree as ET
code=int(sys.argv[1])
assert code in (19,20,21)
module=runpy.run_path(str(Path(os.environ['GITHUB_WORKSPACE'])/'candidate/android/mobile/build.py'))
with tempfile.TemporaryDirectory(prefix='installer-source-') as work:
    source=Path(work)
    module['prepare'](source,'2.0.'+str(code-12),code,Path('ca.pem').resolve())
    manifest=ET.parse(source/'AndroidManifest.xml')
    app=manifest.getroot().find('application')
    attr=module['ATTR']
    assert app.get(attr+'testOnly')=='true'
    assert manifest.getroot().get('package')=='ru.oktabrew.desk.mobile'
    assert app.get(attr+'label')=='@string/app_name'
    values=ET.parse(source/'res/values/app.xml').getroot()
    assert values.find("string[@name='app_name']").text=='Okta-Desk · Тест'
    if code==21:
        del app.attrib[attr+'testOnly']
        manifest.write(source/'AndroidManifest.xml',encoding='utf-8',xml_declaration=True)
    subprocess.run(['bash',str(source/'build-unsigned.sh'),str(Path('client.apk').resolve())],check=True)
PYBUILD
  apksigner sign --ks demo.p12 --ks-pass file:demo.pass --out "$code.apk" client.apk
  apksigner verify "$code.apk"
  echo "READY temporary test build $code"
done
apksigner sign --ks other.p12 --ks-pass file:other.pass --out different.apk client.apk
rm -f -- demo.pass other.pass demo.p12 other.p12 client.apk
