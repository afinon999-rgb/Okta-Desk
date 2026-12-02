export function captureMime(Recorder){
  return ['audio/webm;codecs=opus','audio/mp4;codecs=mp4a.40.2','audio/mp4'].find(type=>Recorder?.isTypeSupported?.(type))||'';
}

export function voiceFileMime(file){
  const type=file.type.split(';')[0].trim().toLowerCase();
  if(['audio/mp4','audio/x-m4a','audio/m4a'].includes(type))return 'audio/mp4';
  if(type==='audio/webm')return type;
  if(!type&&/\.(m4a|mp4)$/i.test(file.name))return 'audio/mp4';
  if(!type&&/\.(webm|weba)$/i.test(file.name))return 'audio/webm';
  return '';
}

export function fileDuration(url,signal){
  return new Promise((resolve,reject)=>{
    const audio=new Audio();
    function finish(duration){
      clearTimeout(timer);signal.removeEventListener('abort',abort);audio.onloadedmetadata=null;audio.onerror=null;audio.removeAttribute('src');audio.load();
      if(Number.isFinite(duration)&&duration>0)resolve(Math.ceil(duration*1000));else reject(Error('Не удалось прочитать длительность файла. Выберите запись M4A или WebM с длительностью до двух минут.'));
    }
    const abort=()=>finish(NaN),timer=setTimeout(abort,10000);signal.addEventListener('abort',abort,{once:true});
    audio.preload='metadata';audio.onloadedmetadata=()=>finish(audio.duration);audio.onerror=abort;audio.src=url;
  });
}
