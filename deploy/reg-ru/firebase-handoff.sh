#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

if [[ $# != 2 || ! $1 =~ ^[a-z][a-z0-9-]{5,29}$ || ! $2 =~ ^1:([0-9]{6,20}):android:[0-9a-f]{12,40}$ ]]; then
  echo 'Usage: firebase-handoff.sh PROJECT_ID ANDROID_APP_ID < recipient.pem' >&2
  exit 2
fi

project_id=$1
app_id=$2
sender_id=${BASH_REMATCH[1]}
sender_email="okta-desk-fcm-server@${project_id}.iam.gserviceaccount.com"
role_id=OktaDeskFcmSender
role_name="projects/${project_id}/roles/${role_id}"
download_tool=$(command -v cloudshell || true)
download_root=${TMPDIR:-/tmp}
if [[ -n "$download_tool" ]]; then
  download_root="$HOME"
fi
delivery=$(mktemp -d "$download_root/okta-fcm.XXXXXXXX")
scratch=$(mktemp -d)
bundle="$delivery/okta-desk-fcm.cms"
key_file="$scratch/service-account.json"
delivered=0

cleanup() {
  if (( !delivered )); then
    if [[ -s "$key_file" ]]; then
      if key_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["private_key_id"])' "$key_file") &&
        [[ "$key_id" =~ ^[a-f0-9]{40}$ ]]; then
        gcloud iam service-accounts keys delete "$key_id" --iam-account="$sender_email" \
          --project="$project_id" --quiet >&2 || echo "Remove the unused service-account key $key_id in Google Cloud IAM." >&2
      fi
    fi
    rm -rf -- "$delivery"
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

cat > "$scratch/recipient.pem"
openssl x509 -in "$scratch/recipient.pem" -noout -checkend 0 >/dev/null
project_number=$(gcloud projects describe "$project_id" --format='value(projectNumber)')
if [[ "$project_number" != "$sender_id" ]]; then
  echo 'The selected Google Cloud project and Android app have different project numbers.' >&2
  exit 1
fi

token=$(gcloud auth print-access-token)
printf 'header = "Authorization: Bearer %s"\n' "$token" | curl --disable --config - \
  --fail --silent --show-error --proto '=https' --max-time 25 \
  "https://firebase.googleapis.com/v1beta1/projects/$project_id/androidApps/$app_id/config" \
  --output "$scratch/sdk-response.json"
unset token
python3 - "$scratch" "$project_id" "$sender_id" "$app_id" <<'PY'
import base64
import json
from pathlib import Path
import re
import sys

scratch = Path(sys.argv[1])
project_id, sender_id, app_id = sys.argv[2:]
response = json.loads((scratch / 'sdk-response.json').read_bytes())
sdk = json.loads(base64.b64decode(response['configFileContents'], validate=True))
project = sdk['project_info']
if (project['project_id'], project['project_number']) != (project_id, sender_id):
    sys.exit('Firebase SDK configuration identifies another project.')
clients = [item for item in sdk['client'] if item['client_info']['mobilesdk_app_id'] == app_id]
if len(clients) != 1 or clients[0]['client_info']['android_client_info']['package_name'] != 'ru.oktabrew.desk.mobile':
    sys.exit('Firebase app must be registered for ru.oktabrew.desk.mobile.')
api_key = clients[0]['api_key'][0]['current_key']
if not re.fullmatch(r'AIza[A-Za-z0-9_-]{35}', api_key):
    sys.exit('Missing Android API key in Firebase SDK configuration.')
(scratch / 'android.json').write_text(json.dumps({
    'projectId': project_id, 'senderId': sender_id, 'appId': app_id, 'apiKey': api_key,
}, separators=(',', ':')))
PY

gcloud services enable fcm.googleapis.com --project="$project_id" --quiet
role=$(gcloud iam roles list --project="$project_id" --filter="name=$role_name" --format='value(name)')
if [[ -z "$role" ]]; then
  gcloud iam roles create "$role_id" --project="$project_id" --title='Okta-Desk FCM sender' \
    --permissions=cloudmessaging.messages.create --stage=GA --quiet
fi
permissions=$(gcloud iam roles describe "$role_id" --project="$project_id" --format='value(includedPermissions)')
if [[ "$permissions" != 'cloudmessaging.messages.create' ]]; then
  echo 'The existing Okta-Desk role has different permissions. Review it in Google Cloud IAM.' >&2
  exit 1
fi

sender=$(gcloud iam service-accounts list --project="$project_id" --filter="email=$sender_email" --format='value(email)')
if [[ -z "$sender" ]]; then
  gcloud iam service-accounts create okta-desk-fcm-server --project="$project_id" --display-name='Okta-Desk FCM server' --quiet
fi
gcloud projects add-iam-policy-binding "$project_id" --member="serviceAccount:$sender_email" --role="$role_name" \
  --condition=None --quiet >/dev/null
gcloud iam service-accounts keys create "$key_file" --iam-account="$sender_email" --key-file-type=json \
  --project="$project_id" --quiet

python3 - "$scratch" "$project_id" "$sender_email" <<'PY' | openssl cms -encrypt -binary -aes-256-gcm \
    -outform DER -out "$bundle" "$scratch/recipient.pem"
import json
from pathlib import Path
import sys

scratch = Path(sys.argv[1])
project_id, sender_email = sys.argv[2:]
account = json.loads((scratch / 'service-account.json').read_bytes())
if (account['type'], account['project_id'], account['client_email']) != ('service_account', project_id, sender_email):
    sys.exit('Google Cloud returned a key for another service account.')
credential = {name: account[name] for name in ('type', 'project_id', 'client_email', 'private_key', 'private_key_id')}
android = json.loads((scratch / 'android.json').read_bytes())
json.dump({'serviceAccount': credential, 'android': android}, sys.stdout, separators=(',', ':'))
PY
delivered=1

printf 'Зашифрованный файл готов. Путь — %s\n' "$bundle"
if [[ -n "$download_tool" ]]; then
  "$download_tool" download "$bundle"
fi
