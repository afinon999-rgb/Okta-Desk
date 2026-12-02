import React from 'react';

export function onAppleMobile(){
  return /iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
}

export function fromHomeScreen(){
  return navigator.standalone===true||window.matchMedia?.('(display-mode: standalone)')?.matches===true;
}

export function AppleInstallGuide({summary='На экран «Домой»'}={}){
  return <details className="ios-install">
    <summary>{summary}</summary>
    <ol>
      <li>Откройте эту страницу в Safari на iPhone или iPad. Нажмите «Поделиться» и выберите «На экран „Домой“».</li>
      <li>Если есть переключатель «Открыть как веб-приложение», включите его. Нажмите «Добавить».</li>
      <li>Открывайте Okta-Desk с новой иконки. Адресная строка и вкладки Safari будут скрыты.</li>
    </ol>
  </details>;
}
