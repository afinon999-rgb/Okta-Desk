# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `a1128d350c04164938d6a138be158615ccabd376a1d95817fc9c5202a67223c4`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `ee6b9d60e28aa33d2fc454559a5df161ec4d3dd2`. Дерево `03839fe869757c45c13163d64a2f372d98e9e2fa`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

При наличии доступа на запись отправьте эту проверенную ветку в собственный форк подписанта и создайте draft PR в `Okta-Desk/Okta-Desk-Android-Signer:main`. Убедитесь, что владелец, номер исходной ветки и SHA удалённой ветки совпадают. Доступ к рабочему `.p12` для передачи кода не нужен. Состояние подписи, GitHub Actions и устройств фиксируется в [issue #84](https://github.com/afinon999-rgb/Okta-Desk/issues/84). Настройки защиты, реальные идентичности исполнителей и первый настоящий подписанный файл должны быть проверены до выдачи сотрудникам.
