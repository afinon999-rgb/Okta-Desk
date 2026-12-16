export const latestAndroidPath='/download/android/latest.apk';
export const legacyAndroidId='ru.oktabrew.desk';
export const mobileAndroidId='ru.oktabrew.desk.mobile';
export const mobileInstallPage='/android-mobile/install';
export const androidChannels={
  legacy:{id:legacyAndroidId,metadata:'/api/mobile/release',download:'/download/android/legacy.apk'},
  mobile:{id:mobileAndroidId,metadata:'/api/mobile/release/mobile',download:'/download/android/mobile.apk'}
};

// Display identity follows the offered APK, including future metadata-only offers.
export function androidAppName(apk){
  return apk?.versionCode>=17||apk?.versionCode<12||apk?.packageName===legacyAndroidId?'Okta-Desk':'Okta-Desk Mobile';
}
export function androidInstallHint(apk){
  return apk?.versionCode>=17
    ?'Откройте скачанный APK и подтвердите установку в Android. Версии 2.0 и новее обновляются без удаления. Для версии 1.x установится отдельное приложение.'
    :'Откройте скачанный APK и подтвердите установку в Android. Если Okta-Desk Mobile уже установлена, Android предложит обновить её.';
}

// Old APKs baked this metadata endpoint into their native code. Even after a
// migration it may only advertise a file that installs over the old package.
export function installerHeads(current,archive){
  if(current.packageName===undefined||current.packageName===legacyAndroidId)return {legacy:current.file,mobile:null};
  if(current.packageName!==mobileAndroidId)throw new Error('Unrecognized Android application ID');
  const legacy=archive.filter(entry=>(entry.packageName===undefined||entry.packageName===legacyAndroidId)&&
    Number.isSafeInteger(entry.versionCode)&&entry.versionCode>0).sort((a,b)=>b.versionCode-a.versionCode)[0];
  if(!legacy)throw new Error('The previous Android installation needs its compatible installer');
  return {legacy:legacy.file,mobile:current.file};
}

// Only official distribution links belong on the employee sign-in screen.
export function validAppleRelease(url){
  return url===null||typeof url==='string'&&(
    /^https:\/\/apps\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[\w%.-]+\/)?id[1-9]\d*\/?$/i.test(url)||
    /^https:\/\/testflight\.apple\.com\/join\/[a-zA-Z0-9]{8}$/.test(url)
  );
}
