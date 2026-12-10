# Закрытый пилот Okta-Desk Mobile

Действующий Okta-Desk 1.8.0 (11) использует идентификатор `ru.oktabrew.desk`. Для установки поверх него Android требует прежнюю подпись. Пилот имеет отдельный идентификатор `ru.oktabrew.desk.mobile`, название Okta-Desk Mobile, отдельный поставщик файлов и отдельную ссылку настроек разрешений. Он устанавливается рядом. Каждый следующий APK Mobile должен иметь тот же сертификат Mobile и больший `versionCode`. [Журнал двух исполнителей](https://github.com/afinon999-rgb/Okta-Desk/issues/84)

## Постоянная подпись под контролем владельца

1. На доверенном компьютере с JDK 21 выберите два существующих приватных каталога вне Git. Один оставьте на постоянном носителе владельца, другой разместите на отдельном зашифрованном носителе для восстановления. Проверьте `java -version`. Сохраните просмотренный `OwnerKey.java` по ссылке на конкретный commit из #84.
2. Запустите команду ниже. В Windows замените обе буквы дисков и каталоги на ваши. Выберите уникальную парольную фразу от 16 символов и сохраните её в своём менеджере паролей. Ввод в терминале скрыт. Если создание прервалось после записи основной копии, повторите с `backup`. Для последующих проверок используйте `verify`.

```powershell
java .\OwnerKey.java init "C:\OktaSigning\Okta-Desk-Mobile.p12" "E:\OktaRecovery\Okta-Desk-Mobile.p12"
```

3. Инструмент проверяет обе копии подписью случайного сообщения и печатает `OKTA_MOBILE_SIGNER_READY <SHA-256 сертификата>`. Только эту строку можно передать исполнителю. Закрытый ключ и пароль остаются у владельца. Отпечаток позволяет **проверять** подпись. Для **подписания** необходим сам защищённый подписант. Codex и Kimi могут передавать владельцу один и тот же формат заявки с commit, версией и SHA-256 проверенного неподписанного APK. В ответ получают только подписанный APK по закрытому каналу. Для автономной подписи потребуется отдельно предоставленный доступ к этому подписанту.
4. На защищённой машине подписанта используйте заранее просмотренную копию `sign.py` из согласованного commit. Входной APK берите отдельно от значения ожидаемого SHA-256 в #84. Нужны JDK 21, Python 3.10+ и SDK Build Tools 35.0.0 (`ANDROID_BUILD_TOOLS_DIR`). Каталог назначения должен существовать. Подписант не собирает код из PR. Для обслуживания без оператора допускается защищённая передача пароля локальным секретным файлом `OKTA_MOBILE_PASSWORD_FILE` на выделенном подписанте. Права чтения имеет только его учётная запись. Публичный workflow, логи и выходные артефакты не получают этот файл. Для такой настройки требуется отдельное решение владельца.

## Сборка, подпись, проверка

Рабочая копия для сборки использует Bash, JDK 21, Python 3.10+, SDK Platform 35 и Build Tools 35.0.0, minSdk 23, targetSdk 35. Применяется существующая цепочка aapt2 → javac → R8 → zipalign. Gradle и AGP в этой сборке не используются. Зависимости TWA закреплены в `android/twa/libraries.lock.json`. Из проверенного корня, задав `private` как абсолютный путь к закрытому каталогу вне Git, соберите:

```bash
export ANDROID_BUILD_TOOLS_DIR="$ANDROID_HOME/build-tools/35.0.0"
export ANDROID_PLATFORM="$ANDROID_HOME/platforms/android-35"
python3 android/mobile/build.py --version-name 2.0.0 --version-code 12 "$private/mobile-12-unsigned.apk"
sha256sum "$private/mobile-12-unsigned.apk"
```

На подписанте задайте `store` как путь к защищённому PKCS12, `owner_pin` как независимо сверенный SHA-256 сертификата и `approved_sha256` как SHA-256 принятого после сборки и проверок файла. Перед каждым новым выпуском определите следующий номер по фактической текущей версии.

```bash
python3 sign.py --store "$store" --cert-sha256 "$owner_pin" --approved-sha256 "$approved_sha256" --version-name 2.0.0 --version-code 12 "$private/mobile-12-unsigned.apk" "$private/mobile-12-signed.apk"
"$ANDROID_BUILD_TOOLS_DIR/apksigner" verify -Werr --verbose --print-certs "$private/mobile-12-signed.apk"
sha256sum "$private/mobile-12-signed.apk"
```

Сверьте один сертификат с записью владельца, схемы v1/v2/v3, номер сборки, исполнение на Android и SHA-256 передаваемых **подписанных** байтов. Подпись из резервной копии должна успешно обновить APK, подписанный основной копией. Проверка повторным чтением хеша файла ключа этой проверки не заменяет.

## Воспроизвести испытание без рабочих аккаунтов

На отдельном пустом Android-эмуляторе используйте две тестовые сборки и отдельную тестовую подпись. Создайте локальный тестовый TLS-сертификат для localhost с SAN DNS:localhost, серверную часть и открытый сертификат `pilot-ca.pem`. Храните их в `$private`. Для одноразовой изолированной проверки можно использовать следующие команды (OpenSSL 3).

```bash
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Desk loopback test CA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$private/ca.key" -out "$private/pilot-ca.pem"
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout "$private/loopback.key" -out "$private/loopback.csr"
printf '%s\n' 'subjectAltName=DNS:localhost' 'basicConstraints=critical,CA:FALSE' 'keyUsage=digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' > "$private/localhost.ext"
openssl x509 -req -in "$private/loopback.csr" -CA "$private/pilot-ca.pem" -CAkey "$private/ca.key" -CAcreateserial -days 2 -extfile "$private/localhost.ext" -out "$private/loopback.pem"
python3 android/mobile/build.py --test-ca "$private/pilot-ca.pem" --version-name 2.0.0 --version-code 12 "$private/test-12-unsigned.apk"
python3 android/mobile/build.py --test-ca "$private/pilot-ca.pem" --version-name 2.0.1 --version-code 13 "$private/test-13-unsigned.apk"
```

Подпишите каждый файл командой `sign.py` с флагом `--rehearsal`, его SHA-256 и соответствующими кодом/версией. Для 12 используйте основной **тестовый** PKCS12, для 13 — его проверенную резервную копию. Сохраните результаты как `test-12.apk` и `test-13.apk`. Тестовые сборки имеют `android:testOnly` и обращаются к `https://localhost:8443`. В одном терминале запустите стенд, в другом — проверку с идентификатором пустого эмулятора из `adb devices`. Для следующего испытания выберите новый файл квитанций.

```bash
python3 tests/android/mobile_fixture.py --cert "$private/loopback.pem" --key "$private/loopback.key" --receipts "$private/receipts.jsonl"
```

```bash
python3 tests/android/mobile_upgrade.py --serial "$test_emulator" --official android/artifacts/Okta-Desk-1.8.0.apk --first "$private/test-12.apk" --next "$private/test-13.apk" --receipts "$private/receipts.jsonl"
```

Стенд проверяет сохранение старой установки, разрешения микрофона и локальных тестовых записей **внутри** Mobile при 12 → 13. Это отдельные Android-контейнеры. На контрольном телефоне оставьте оба приложения, войдите под одним тестовым аккаунтом, сравните серверные записи, проверьте доступ к локальным файлам в старой оболочке, открытие ссылок, уведомления и камеру. Режим TWA также должен пройти проверку привязки домена. На старом телефоне нельзя удалять исходное приложение или очищать его хранилище, пока сотруднику нужны локальные вложения, черновики или сохранённые коды анонимных обращений.

## Включение и откат

1. Запишите SHA исходников, фактическую версию, утверждённый **отпечаток владельца**, хеши входного и подписанного файлов, результаты сравнения кода/ресурсов, антивирусной проверки, установки и восстановления. В `scripts/verify-android-release.py` закрепите отдельную пару пакет/сертификат для Mobile, проверку его исходников и digest 1.8.0 для архива. Добавьте запись Mobile рядом со старой в `public/.well-known/assetlinks.json`. Проверьте обе привязки в контроле REG.RU. В отдельном согласованном изменении адаптируйте Android-задание `.github/workflows/storage-platforms.yml` к установке обоих идентификаторов и обновлению внутри Mobile. Сейчас оно сравнивает код скачанного APK с записью старого пакета. До этого штатная проверка принимает только прежнюю подпись.
2. Присвойте подписанному файлу штатное имя `Okta-Desk-<версия>.apk`. Поместите проверенные байты в `android/artifacts`, запишите пакет, версию, размер, оба SHA-256 и протокол сканирования в `android/release.json`. Перенесите прежнюю запись 1.8.0 в `android/archive.json`, сохраните карантин. Сверьте `deploy/sites-handoff`, рабочие страницы скачивания и таблицу ниже. Размещение в публичном Git и опубликованных Releases выполняется только для разрешённых байтов.
3. Проведите полный порог из `agents.md`, включая неизменённый `npm run release:check`, проверку подписи/исходников и REG.RU. Решение о Safari принимается по фактически изменённому общему клиенту. Сверьте APK после независимого скачивания из GitHub Release и с REG.RU по SHA-256, имени пакета и сертификату. После согласования включите только проверенный тег и зафиксируйте фактические ответы в #84 и обоих журналах.
4. При проблеме верните последний проверенный веб-выпуск штатным откатом или приостановите выдачу проблемного APK через `android/quarantine.json`. Установленный Mobile продолжит хранить данные. Исправление для него выпускается с тем же сертификатом и **большим** кодом. Сохранённая 1.8.0 и веб-страница дают доступ к прежнему рабочему интерфейсу. Установка меньшего кода поверх или удаление с очисткой данных не являются порядком отката.

| Поверхность | Что сверять при включении |
| --- | --- |
| Вход, профиль, страница Android, прежняя ссылка Sites, ссылка для сотрудников | `/?install=android` и `/download/android/latest.apk` предлагают проверенный текущий выпуск. При смене пакета видна подсказка об установке рядом. |
| Старая 1.8.0, её автоматическая и ручная проверка | `/api/mobile/release`, `/api/install/android` и `/download/android/legacy.apk` сохраняют совместимый APK. На странице предложен переход на Mobile. |
| Новая оболочка и её проверка | `/api/mobile/release/mobile`, `/android-mobile/install`, `/download/android/mobile.apk`. До включения файл закрыт. Гость получает 401 у API метаданных. |
| Архив | Именованные APK и исторические GitHub Releases сохраняют первоначальные байты. Новый Release содержит точный новый подписанный файл. |
