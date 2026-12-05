const encode=new TextEncoder();
const word=value=>encode.encode(value);

// A readable page copy contains just its page tree, drawing instructions and JPEG pixels.
export function pageImagePdf(pages){
  const parts=[],offsets=[0];let length=0;
  function append(value){const bytes=typeof value==='string'?word(value):value;parts.push(bytes);length+=bytes.byteLength;}
  function object(id,...content){offsets[id]=length;append(id+' 0 obj\n');for(const part of content)append(part);append('\nendobj\n');}
  append('%PDF-1.4\n');
  object(1,'<< /Type /Catalog /Pages 2 0 R >>');
  object(2,'<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+i*3)+' 0 R').join(' ')+'] >>');
  for(const [i,page] of pages.entries()){
    const id=3+i*3,{width,height,bytes}=page;
    object(id,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im1 ${id+1} 0 R >> >> /Contents ${id+2} 0 R >>`);
    object(id+1,`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,bytes,'\nendstream');
    const draw=`q\n${width} 0 0 ${height} 0 0 cm\n/Im1 Do\nQ\n`;
    object(id+2,'<< /Length '+word(draw).length+' >>\nstream\n'+draw+'endstream');
  }
  const xref=length;append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1))append(String(offset).padStart(10,'0')+' 00000 n \n');
  append('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(parts,{type:'application/pdf'});
}
export async function makeLessonPdf(file,maxSize,onPage){
  const {getDocumentProxy}=await import('unpdf');
  const doc=await getDocumentProxy(new Uint8Array(await file.arrayBuffer()),{
    isEvalSupported:false,useWorkerFetch:false,useWasm:false,maxImageSize:8000000,verbosity:0
  });
  const canvas=document.createElement('canvas'),pages=[];let total=0;
  try{
    if(doc.numPages>150)throw Error('Для этого PDF используйте ссылку на оригинал или разделите его на части.');
    for(let i=1;i<=doc.numPages;i++){
      onPage(i,doc.numPages);
      const page=await doc.getPage(i),size=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:Math.min(2,1800/Math.max(size.width,size.height))});
      canvas.width=Math.max(1,Math.ceil(viewport.width));canvas.height=Math.max(1,Math.ceil(viewport.height));
      await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport,background:'#fff',annotationMode:0}).promise;
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84));
      if(!blob)throw Error('Не удалось подготовить копию PDF.');
      total+=blob.size+650;
      if(total>maxSize)throw Error('Копия слишком большая. Разделите PDF на части или приложите ссылку.');
      pages.push({width:canvas.width,height:canvas.height,bytes:new Uint8Array(await blob.arrayBuffer())});page.cleanup();
    }
    const pdf=pageImagePdf(pages);
    if(pdf.size>maxSize)throw Error('Копия превышает допустимый размер файла.');
    return new File([pdf],file.name.replace(/\.pdf$/i,'')+' — копия.pdf',{type:'application/pdf'});
  }finally{canvas.width=canvas.height=1;await doc.loadingTask.destroy();}
}
