import React from 'react';
import {MentionPushSetting} from './mention-push.jsx';

export function AndroidNoticePage({viewer,push,accountMenu}){
  return <main className="format-welcome android-notice-page"><section className="format-sheet">
    <div className="android-notice-account"><span className="login-brand">Okta-Desk</span>{accountMenu}</div>
    <h1>Уведомления на Android</h1>
    <p>Аккаунт в этом браузере <strong>{viewer.name}</strong>. Проверьте, что вы используете его в приложении.</p>
    <MentionPushSetting push={push}/>
    <p>Если включить уведомления здесь, этот браузер сможет получать их, даже когда Okta-Desk закрыт. Звук зависит от настроек Android и режима «Не беспокоить».</p>
    <p>На общем телефоне выключите уведомления здесь или выйдите из аккаунта через профиль браузера перед передачей устройства.</p>
    <a className="text-button" href="/">В рабочее пространство</a>
  </section></main>;
}
