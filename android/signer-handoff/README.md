# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `d00e154fe20f21dfa9dd1e084fe26ddb61e1735b80dcdd356d7d7cfaa72eee79`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `4b4838a398037def9232c04ed9948e462835e298`. Дерево `1306f590202dc8d1afb0ee4aefd1da076c561433`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

Ветка уже передана в [форк владельца](https://github.com/afinon999-rgb/Okta-Desk-Android-Signer/tree/codex/android-signing-workflow). Владелец открыл [PR организации №1](https://github.com/Okta-Desk/Okta-Desk-Android-Signer/pull/1). Проверьте фактический SHA ветки и наличие открытого PR перед продолжением. Код работоспособности и условия подключения подписывающей среды описаны в README самого подписанта. Установку на физическом устройстве и рабочую подпись учитывайте отдельно. [Оперативный журнал](https://github.com/afinon999-rgb/Okta-Desk/issues/84)
