# Команда ИИ: очередь на REG.RU, исполнитель на WSL

Это подготовленный локальный код. Не развёртывался. Москва-3 не является поддерживаемым OpenAI регионом. Серверная служба НИКОГДА не запускает Codex. Она хранит отдельную SQLite и принимает запросы приложения через приватный Unix socket. Компьютер в поддерживаемой стране опрашивает только HTTPS /api/owner-ai-worker; входящих портов нет. Отключённый компьютер означает сохранённую очередь. При обрыве связи lease истекает через 60 секунд, новая попытка получает новую generation. Поздние результаты отклоняются. Пауза/стоп/отзыв прекращают процесс после heartbeat (до 5 секунд при рабочей сети, до 20 секунд при обрыве). Рабочие каталоги хранятся на компьютере; автоматических публикаций нет.

## Установка очереди оператором

Сайт работает независимо от компьютера и очереди. Никаких preload, NODE_OPTIONS, замены ExecStart или новых импортов при запуске сайта нет. Приватный HTTP adapter вызывается лениво только в маршрутах ИИ через Node 24 getBuiltinModule. Требуются штатные REG.RU env и строго OWNER_AI_SOCKET=/run/okta-owner-ai/team.sock. При отсутствующей службе только маршруты ИИ возвращают 503.

Каталоги /srv/okta-desk и releases защищены 0750 root:okta-desk. Не расширять их права и не добавлять пользователя очереди в группу сайта. Штатный runtime находится в /srv/okta-desk/node; /usr/bin/node может отсутствовать. Publisher доставляет ASSETS; установку очереди выполнять отдельно из принятого исходного комплекта оператором.

На проверенной машине ревьюера сформировать SHA256 manifest и записать два независимых значения: SHA256 файла queue.sha256 из принятого комплекта и SHA256 принятого Node бинарника. Не брать ожидаемый digest из непроверенного комплекта на сервере. Пример сверки (SOURCE — root-owned каталог извлечённого принятого комплекта):

```sh
SOURCE=/root/accepted-kit/deploy/reg-ru/owner-ai
sha256sum "$SOURCE/queue.sha256"
(cd "$SOURCE" && sha256sum --strict -c queue.sha256)
sha256sum /srv/okta-desk/node
# Подставить digests, сверенные с принятым комплектом и установленным runtime:
MANIFEST_SHA=REVIEWED_MANIFEST_SHA256
NODE_SHA=REVIEWED_NODE_SHA256
python3 "$SOURCE/install-queue.py" --source "$SOURCE" --manifest-sha256 "$MANIFEST_SHA" --node-sha256 "$NODE_SHA" --verify-only
```

Перед повторной установкой остановить только очередь, сохранить прежние модули для отката. На первой установке резервная копия отсутствует:

```sh
sudo systemctl stop okta-owner-ai.service  # только если уже установлена
sudo cp -a /opt/okta-owner-ai /opt/okta-owner-ai.rollback  # только при существующем каталоге; не перезаписывать прежнюю копию
sudo python3 "$SOURCE/install-queue.py" --source "$SOURCE" --manifest-sha256 "$MANIFEST_SHA" --node-sha256 "$NODE_SHA"
```

Скрипт копирует только проверенные Node, service.mjs, protocol.mjs, unit и сам installer в /opt/okta-owner-ai (root-owned 0755 каталог/бинарник, 0644 модули). Он не запускает службы и не меняет дерево сайта, пароли или ключи. Для первой установки создать отдельного системного пользователя okta-ai с одноимённой группой, без shell и входа. Пользователю сайта дать дополнительное членство в группе через учётную запись, без SupplementaryGroups в unit: удаление группы тогда не блокирует старт сайта. Затем:

```sh
sudo usermod -aG okta-ai okta-desk
sudo install -o root -g root -m 0644 /opt/okta-owner-ai/okta-owner-ai.service /etc/systemd/system/okta-owner-ai.service
sudo install -d -o root -g root -m 0755 /etc/systemd/system/okta-desk.service.d
sudo tee /etc/systemd/system/okta-desk.service.d/owner-ai.conf >/dev/null <<'CONF'
[Service]
Environment=OWNER_AI_SOCKET=/run/okta-owner-ai/team.sock
CONF
sudo systemctl daemon-reload
sudo systemctl enable --now okta-owner-ai.service
sudo systemctl restart okta-desk.service
```

Drop-in добавляет только опциональный env; членство в группе задаётся через usermod и применяется после перезапуска, штатный ExecStart сайта остаётся без изменений. Не добавлять dependency Requires/BindsTo между сайтом и очередью. StateDirectory /var/lib/okta-owner-ai имеет 0700, RuntimeDirectory 0750, socket 0660; пользователь сайта не читает SQLite. Unit запрещает очереди доступ к /srv/okta-desk, /etc/okta-desk и рабочей БД сайта. Не журналировать тела, коды и токены. Проверить работу сайта при остановленной очереди и сохранение синтетического поручения при выключенном компьютере. Установка в этой сессии не выполнялась.

## Личный компьютер: WSL Linux

Нужны Node 24, git, установленный официальный Codex CLI с app-server и текущей поддержкой всех заданных моделей. Если модель или усилие недоступны, поручение останется на паузе с причиной. Нет резервного API key, кредитов или платного API. Авторизация `codex login` только ChatGPT Pro (pro/prolite/promax). До каждого этапа проверяются account/read, account/rateLimits/read и model/list. Остаток должен быть строго больше 20%; неизвестные проценты, запрет ordinary usage и spendControlReached блокируют старт. Подтверждение региона — ответственность владельца; не подтверждайте для России и иных неподдерживаемых стран.

Безопасная конфигурация требует двух отдельных Linux-пользователей: `okta-controller` хранит connection token в `/var/lib/okta-controller/connection.json` (каталог 0700), `okta-codex` имеет только собственную авторизацию ChatGPT и синтетический каталог `/var/lib/okta-ai-work`. Пользователь Codex не должен иметь доступ к /mnt/c, личному home, серверу, браузерным профилям и токену controller. Используйте отдельную WSL-дистрибуцию без automount Windows, без личных файлов и без ключей REG.RU. Рабочий каталог общий для этих двух пользователей через отдельную группу; никакого доступа к БД сайта.

Для запуска от controller администратор создаёт root-owned wrapper `/usr/local/bin/okta-codex`:

```sh
#!/bin/sh
exec sudo -n -u okta-codex /usr/bin/env HOME=/home/okta-codex CODEX_HOME=/home/okta-codex/.codex /usr/local/bin/codex "$@"
```

Sudoers разрешает controller только этот конкретный бинарник с `app-server --listen stdio://`, без произвольного shell. Не используйте общий домашний каталог для controller и Codex. Внешние MCP/плагины должны быть отключены в чистом профиле Codex. Helper устанавливает профили `okta-read`/`okta-write`: минимальное чтение системных файлов, deny для `/mnt`, `.codex` и домашней авторизации Codex; `.git` доступен только на чтение. В обоих профилях сеть инструментов отключена. Клиент проверяет permissionProfile/list и activePermissionProfile каждого thread; legacy sandboxPolicy не используется. Профиль выбирается только из доверенных фиксированных идентификаторов.

Для чистой WSL-дистрибуции есть проверяемый установочный helper `sudo bash setup-wsl.sh` (Node 24 и официальный Codex установить заранее). Он создаёт двух пользователей, общую группу и default ACL рабочего дерева, приватный connection directory и ограниченный launcher. Helper интерактивно выполняет `codex login` от `okta-codex`, затем ставит config.toml и проверяет доступность профилей реальным app-server без выполнения поручения. Домашний каталог и `.codex` остаются приватными 0700, принадлежат `okta-codex`; connection token остаётся у controller. Сам клиент запускать через `sudo -iu okta-controller`, скопировав client.mjs и protocol.mjs в читаемый каталог. Helper не подключается к REG.RU. Установка реальных системных пользователей в этой сессии не выполнялась.

Скопировать client.mjs и protocol.mjs. В приложении основной владелец нажимает «Подключить компьютер». Код одноразовый, срок 5 минут, новое сопряжение отзывает прежнее. В терминале controller:

```sh
export OWNER_AI_URL=https://YOUR-DESK-HOST
export OWNER_AI_WORK=/var/lib/okta-ai-work
export OWNER_AI_CONNECTION=/var/lib/okta-controller/connection.json
export OWNER_AI_CODEX_COMMAND=/usr/local/bin/okta-codex
export OWNER_AI_CODEX_HOME=/home/okta-codex
export OWNER_AI_SUPPORTED_REGION=confirmed
read -rs -p 'Одноразовый код: ' OWNER_AI_PAIR_CODE
export OWNER_AI_PAIR_CODE
node client.mjs
unset OWNER_AI_PAIR_CODE
```

Следующий запуск: те же переменные без OWNER_AI_PAIR_CODE, `node client.mjs`. Клиент хранит только scope token, без паролей REG.RU. Токен позволяет забирать поручения и возвращать результат, не даёт прав сотрудника или доступа к любым другим API. «Отозвать подключение» удаляет токен; для нового запуска нужно новое сопряжение. Код и токен нельзя отправлять в чаты или коммитить. Приёмка и QA должны вернуть `ACCEPTED SHA <sha>` ровно первой строкой и не менять рабочую копию; иначе поручение приостанавливается. Ответы ограничены по объёму. Показывается только завершённый final_answer (или legacy agentMessage без phase); промежуточные дельты и commentary не сохраняются. Результат поручения — отдельный итог приёмки. В режиме «Проверка» разработчик пропускается без вызова модели; дизайнер вызывается только после явного DESIGN_REQUIRED: yes руководителя. Единственный редактор — разработчик; файлы и git-коммиты сохраняются локально, автоматической доставки файлов на сайт нет.

## Проверка и откат

Локальные синтетические проверки: `node --test tests/owner-ai.test.mjs`; отдельная проверка client bundle через build-client.mjs; полный `npm run release:check`. Первичная сборка пройдена с базами ClamAV 28211, браузерные проверки выполнены в Chromium и WebKit в тестовом окружении. Физического телефона в проверке не было. Протокол с фиктивным app-server проверяется без реального аккаунта. Регион, доступность моделей, подписку и реальный sandbox оператор проверяет до разрешения реальных поручений. Не считайте имитацию доказательством реального подключения.

Откат: отозвать подключение в приложении и остановить клиент, затем остановить только okta-owner-ai. Для возврата прежнего комплекта сохранить новую версию отдельно и вернуть /opt/okta-owner-ai.rollback в /opt/okta-owner-ai, установить прежний unit и выполнить daemon-reload/start очереди. Для полного отключения удалить только /etc/systemd/system/okta-desk.service.d/owner-ai.conf, выполнить daemon-reload и перезапустить сайт его штатным unit. Никогда не заменять дерево сайта или /srv/okta-desk/node и не менять ключи. SQLite отдельно от рабочей БД; сохранить её с mode 0600. Не откатывать БД сайта. Клиент хранит изменения и git-коммиты только локально на компьютере; автоматической публикации, передачи изменений на сайт или в GitHub нет.


Перед запуском поручений оператор должен подтвердить поддержку профилей текущей версией CLI и проверить в выделенной WSL, что инструменты не могут читать `.codex`, `/mnt/c` и connection.json либо изменять `.git`. В тестовой среде выбор профилей проверен CLI 0.172.0-alpha.2; полноценный запуск sandbox здесь заблокирован NETLINK_ROUTE EPERM. Это не является проверкой изоляции на компьютере владельца. Подробности профилей: https://developers.openai.com/codex/permissions/ .
