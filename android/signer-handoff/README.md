# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `f61388647ed372bc425b7991aa93e2d4ac93253e252b86f4f158adcb54dda2b8`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `6c36e75c6b66dd87c9deba8d755b915930133a12`. Дерево `c1859bc4d0da72a2e67ae2099137f2ce4a5bfd21`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

Ветка уже передана в [форк владельца](https://github.com/afinon999-rgb/Okta-Desk-Android-Signer/tree/codex/android-signing-workflow). Для владельца подготовлено [создание PR в организацию](https://github.com/Okta-Desk/Okta-Desk-Android-Signer/compare/main...afinon999-rgb:Okta-Desk-Android-Signer:codex/android-signing-workflow?expand=1). Проверьте фактический SHA ветки и наличие открытого PR перед продолжением. Код работоспособности и условия подключения подписывающей среды описаны в README самого подписанта. Установку на физическом устройстве и рабочую подпись учитывайте отдельно. [Оперативный журнал](https://github.com/afinon999-rgb/Okta-Desk/issues/84)
