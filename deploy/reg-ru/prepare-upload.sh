#!/bin/sh
(
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 022
account=okta-upload
home_dir=/srv/okta-desk-upload
host_print='SHA256:5/Io0NVDbJPr9xESeFv0XOt2D+xfpeYOCuAUpFVvhZg'
public_key='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEsRKn2nAagL3J/M30ESjHcypi9og0yIoyELLHtER6t/ okta-desk'

stop() { printf '%s\n' "$1" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || stop 'Откройте консоль сервера под root.'
actual=$(ssh-keygen -E sha256 -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')
[ "$actual" = "$host_print" ] || stop 'Ключ сервера отличается от проверенного. Установка остановлена.'
command -v flock >/dev/null || stop 'На сервере отсутствует утилита flock.'
exec 9>/run/okta-desk-upload-setup.lock
flock -n 9 || stop 'Другая настройка ещё выполняется.'

if [ -e "$home_dir" ] || [ -L "$home_dir" ]; then
    [ ! -L "$home_dir" ] && [ "$(stat -c '%u:%a' "$home_dir")" = '0:755' ] &&
        [ -f "$home_dir/.okta-upload-v1" ] || stop 'Этот каталог уже занят.'
else
    if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then
        stop 'Имя okta-upload уже занято.'
    fi
    mkdir -m 0755 -- "$home_dir"
    touch "$home_dir/.okta-upload-v1"
fi
if getent passwd "$account" >/dev/null; then
    [ "$(getent passwd "$account" | cut -d: -f6-7)" = "$home_dir:/bin/sh" ] &&
        [ "$(id -u "$account")" -ne 0 ] && [ "$(id -Gn "$account")" = "$account" ] ||
        stop 'Параметры учётной записи отличаются от ожидаемых.'
else
    useradd --system --user-group --no-create-home --home-dir "$home_dir" --shell /bin/sh "$account"
fi
install -d -o root -g root -m 0755 "$home_dir/.ssh"
install -d -o "$account" -g "$account" -m 0700 "$home_dir/incoming"
build=$(mktemp -d "$home_dir/.setup.XXXXXXXX")
trap 'rm -rf -- "$build"' EXIT
printf '%s %s\n' 'restrict,command="/bin/sh /srv/okta-desk-upload/receive"' "$public_key" > "$build/authorized_keys"
auth="$home_dir/.ssh/authorized_keys"
if [ -e "$auth" ] && ! cmp -s "$auth" "$build/authorized_keys"; then
    stop 'В учётной записи уже настроен другой ключ. Требуется проверка владельца.'
fi
cat > "$build/receive" <<'OKTA_RECEIVER'
set -eu
case ${SSH_ORIGINAL_COMMAND:-} in
    ready) echo OKTA_DESK_READY; exit 0 ;;
    publish-ready|publish\ *)
        [ -f /srv/okta-desk-publish/controller.pyz ] || { echo OKTA_DESK_PUBLISH_DISABLED; exit 69; }
        exec /usr/bin/python3 -I /srv/okta-desk-publish/controller.pyz "$SSH_ORIGINAL_COMMAND" ;;
esac
sum=${SSH_ORIGINAL_COMMAND:-}
[ "${#sum}" -eq 64 ] || exit 64
case "$sum" in *[!0-9a-f]*) exit 64 ;; esac
umask 077
cd /srv/okta-desk-upload/incoming
exec 8>.receive.lock
flock -n 8 || exit 75
trap 'rm -f -- .partial' EXIT
head -c 16777217 > .partial
[ "$(wc -c < .partial)" -le 16777216 ] || exit 65
printf '%s  .partial\n' "$sum" | sha256sum --check --status
mv -fT -- .partial candidate.tar
printf '%s\n' "$sum"
OKTA_RECEIVER
chmod 0644 "$build/receive" "$build/authorized_keys"
mv -fT -- "$build/receive" "$home_dir/receive"
mv -fT -- "$build/authorized_keys" "$auth"
echo OKTA_DESK_UPLOAD_READY
)
