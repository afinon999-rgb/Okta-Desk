# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `7667f9eb8dacd0c9e692d2b36b8bcddbf408f392bf43ae62bd4aec597f028f15`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `2208c30c523df72c40b824ee292799cae47ba35b`. Дерево `82363b98de40317c334df4d47e9173823e932af8`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

Ветка уже передана в [форк владельца](https://github.com/afinon999-rgb/Okta-Desk-Android-Signer/tree/codex/android-signing-workflow). Для владельца подготовлено [создание PR в организацию](https://github.com/Okta-Desk/Okta-Desk-Android-Signer/compare/main...afinon999-rgb:Okta-Desk-Android-Signer:codex/android-signing-workflow?expand=1). Проверьте фактический SHA ветки и наличие открытого PR перед продолжением. Код работоспособности и условия подключения подписывающей среды описаны в README самого подписанта. Установку на физическом устройстве и рабочую подпись учитывайте отдельно. [Оперативный журнал](https://github.com/afinon999-rgb/Okta-Desk/issues/84)
