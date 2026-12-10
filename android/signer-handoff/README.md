# Передача подписанта Android

Полный bundle содержит только исходники отдельного [Okta-Desk-Android-Signer](https://github.com/Okta-Desk/Okta-Desk-Android-Signer), документацию и проверки. В нём нет паролей, ключа подписи либо APK. Эта ветка Okta-Desk служит для передачи кода и закрытой проверки. Не применяйте Git bundle поверх ветки приложения.

SHA-256 файла `proposal.bundle`: `f76e7318a5103be39f8145d5cccdcfd2748e70a6078dbf4e791fd556420bc753`. Основа подписанта `fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5`. Предлагаемый коммит `a0a258d547a446351c94ba705c9a298efab3781e`. Дерево `ab8baac2829b5621a6aa5389da4ad26c58c26a49`. Кими может независимо открыть содержимое следующими командами в новом каталоге.

```bash
git clone --branch codex/android-signing-workflow proposal.bundle signer-review
git -C signer-review rev-parse HEAD
git -C signer-review diff --stat fb80a4b2ac8710bdcc3b8c2a7af26d05eabcb9b5 HEAD
```

Ветка уже передана в [форк владельца](https://github.com/afinon999-rgb/Okta-Desk-Android-Signer/tree/codex/android-signing-workflow). Для владельца подготовлено [создание PR в организацию](https://github.com/Okta-Desk/Okta-Desk-Android-Signer/compare/main...afinon999-rgb:Okta-Desk-Android-Signer:codex/android-signing-workflow?expand=1). Проверьте фактический SHA ветки и наличие открытого PR перед продолжением. Код работоспособности и условия подключения подписывающей среды описаны в README самого подписанта. Установку на физическом устройстве и рабочую подпись учитывайте отдельно. [Оперативный журнал](https://github.com/afinon999-rgb/Okta-Desk/issues/84)
