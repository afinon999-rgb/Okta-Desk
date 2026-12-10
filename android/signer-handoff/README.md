# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `b465e65c6bdfe149fe6c1a7cd080cc51eaf310be675504434af91ec16e75fdc4`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `6f82cc7ac947e38ecb1150329570d0b4f27d5cef`. Дерево `d53cc0a714a4196f73d116757191cd6f6a86054a`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

Ветка уже передана в [форк владельца](https://github.com/afinon999-rgb/Okta-Desk-Android-Signer/tree/codex/android-signing-workflow). Для владельца подготовлено [создание PR в организацию](https://github.com/Okta-Desk/Okta-Desk-Android-Signer/compare/main...afinon999-rgb:Okta-Desk-Android-Signer:codex/android-signing-workflow?expand=1). Проверьте фактический SHA ветки и наличие открытого PR перед продолжением. Код работоспособности и условия подключения подписывающей среды описаны в README самого подписанта. Установку на физическом устройстве и рабочую подпись учитывайте отдельно. [Оперативный журнал](https://github.com/afinon999-rgb/Okta-Desk/issues/84)
