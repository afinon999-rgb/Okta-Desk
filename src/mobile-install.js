export const latestAndroidPath='/download/android/latest.apk';

// Only official distribution links belong on the employee sign-in screen.
export function validAppleRelease(url){
  return url===null||typeof url==='string'&&(
    /^https:\/\/apps\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[\w%.-]+\/)?id[1-9]\d*\/?$/i.test(url)||
    /^https:\/\/testflight\.apple\.com\/join\/[a-zA-Z0-9]{8}$/.test(url)
  );
}
