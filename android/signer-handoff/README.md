# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `b65a3712cf9fc2d59d462182230f835a58845fa1ec93df4475bf8b3ebf93feac`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `eac6b5424de81b366de533bbb6d01890963e9d5c`. Дерево `c4d85de945f5ca67d8bfbad524ddd0ea079e954f`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

При наличии доступа на запись отправьте эту проверенную ветку в собственный форк подписанта и создайте draft PR в `Okta-Desk/Okta-Desk-Android-Signer:main`. Убедитесь, что владелец, номер исходной ветки и SHA удалённой ветки совпадают. Доступ к рабочему `.p12` для передачи кода не нужен. Состояние подписи, GitHub Actions и устройств фиксируется в [issue #84](https://github.com/afinon999-rgb/Okta-Desk/issues/84). Настройки защиты, реальные идентичности исполнителей и первый настоящий подписанный файл должны быть проверены до выдачи сотрудникам.
