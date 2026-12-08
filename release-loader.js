/* Serve the original payloads from verified gzip parts. No complete compressed
 * archive or extra decompressed payload copy is assembled in JavaScript. */
(function () {
  'use strict';
  const base=new URL('.',document.currentScript.src),originalFetch=window.fetch.bind(window);
  const mapped=new Set(['index.wasm','index.data','image.bin']);
  let manifestPromise,gate=Promise.resolve(),downloaded=0,lastPaint=0,total=0;
  const stats=globalThis.releaseTelemetry={compressedBytes:0,verifiedParts:0,decoded:{},completed:[],peakPartBytes:0};
  function fail(error){
    console.error('[release]',error);
    const show=()=>globalThis.portLoading?.fail(error.message||String(error));
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show,{once:true});else show();
  }
  function progress(bytes){
    downloaded+=bytes;stats.compressedBytes=downloaded;
    if(performance.now()-lastPaint<100)return;lastPaint=performance.now();
    const note=document.getElementById('startup-note');
    if(note&&document.getElementById('startup')?.dataset.state!=='error')note.textContent='Downloading game files: '+(downloaded/1e6).toFixed(1)+' / '+(total/1e6).toFixed(1)+' MB. The game will open automatically.';
  }
  function validate(m){
    if(m.format!=='bitlife-gzip-parts-v1'||m.part_limit_bytes!==20000000)throw Error('Unsupported release manifest.');
    if(!Array.isArray(m.payloads)||m.payloads.length!==3)throw Error('Release manifest must contain the three original payloads.');
    const seen=new Set();
    for(const p of m.payloads){
      if(!mapped.has(p.name)||seen.has(p.name)||p.encoding!=='gzip'||!Number.isSafeInteger(p.bytes)||p.bytes<=0||!/^[a-f0-9]{64}$/.test(p.sha256))throw Error('Invalid release payload entry.');
      seen.add(p.name);let sum=0;
      if(!Array.isArray(p.parts)||!p.parts.length)throw Error('Missing parts for '+p.name);
      p.parts.forEach((part,i)=>{
        if(part.order!==i+1||!Number.isSafeInteger(part.bytes)||part.bytes<=0||part.bytes>m.part_limit_bytes||
          !/^payloads\/[a-z0-9.-]+\.gz\.part[0-9]{3}$/.test(part.path)||!/^[a-f0-9]{64}$/.test(part.sha256))throw Error('Invalid numbered part for '+p.name);
        sum+=part.bytes;
      });
      if(sum!==p.compressed_bytes)throw Error('Compressed sizes do not match '+p.name);
      total+=sum;
    }
    return m;
  }
  function manifest(){
    if(!manifestPromise)manifestPromise=originalFetch(new URL('payload-manifest.json',base)).then(async response=>{
      if(!response.ok)throw Error('Release manifest: HTTP '+response.status+'. Check the uploaded files and retry.');
      return validate(await response.json());
    });
    return manifestPromise;
  }
  async function acquire(){
    let unlock;const previous=gate;gate=new Promise(resolve=>unlock=resolve);await previous;return unlock;
  }
  async function verified(part){
    const response=await originalFetch(new URL(part.path,base));
    if(!response.ok)throw Error(part.path+': HTTP '+response.status+'. Upload the missing part and retry.');
    if(!response.body)throw Error('This browser cannot stream release downloads.');
    const data=new Uint8Array(part.bytes),reader=response.body.getReader();let offset=0;
    stats.peakPartBytes=Math.max(stats.peakPartBytes,data.length);
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(offset+value.length>data.length){await reader.cancel();throw Error('Oversized release part: '+part.path);}
      data.set(value,offset);offset+=value.length;progress(value.length);
    }
    if(offset!==part.bytes)throw Error('Incomplete release part: '+part.path+'. Reload to retry.');
    const digest=await crypto.subtle.digest('SHA-256',data);
    const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==part.sha256)throw Error('Checksum mismatch: '+part.path+'. Replace this part with the manifest-matching file.');
    stats.verifiedParts++;return data;
  }
  function body(payload){
    let index=0,bytes=null,offset=0,unlock=null;
    const release=()=>{bytes=null;if(unlock){unlock();unlock=null;}};
    const compressed=new ReadableStream({async pull(controller){
      try{
        if(!bytes){
          if(index===payload.parts.length){controller.close();return;}
          unlock=await acquire();bytes=await verified(payload.parts[index++]);offset=0;
        }
        // Feed small slices to the native decoder, with backpressure.
        const end=Math.min(offset+65536,bytes.length);controller.enqueue(bytes.subarray(offset,end));offset=end;
        if(offset===bytes.length)release();
      }catch(error){release();fail(error);controller.error(error);}
    },cancel(){release();}},{highWaterMark:0});
    let count=0;
    return compressed.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TransformStream({
      transform(chunk,controller){
        count+=chunk.byteLength;stats.decoded[payload.name]=count;
        if(count>payload.bytes)throw Error('Unpacked payload exceeds expected size: '+payload.name);
        controller.enqueue(chunk);
      },flush(){
        if(count!==payload.bytes)throw Error('Unpacked payload is incomplete: '+payload.name);
        stats.completed.push(payload.name);
      }
    }));
  }
  window.fetch=async function(input,init){
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
    if(!/^https?:$/.test(url.protocol))throw Error('The public build loads assets only over HTTP(S). Open the hosted game URL.');
    const name=url.pathname.slice(base.pathname.length);
    if(url.origin!==base.origin||!mapped.has(name))return originalFetch(input,init);
    try{
      if(typeof DecompressionStream==='undefined')throw Error('This build needs a browser with streaming gzip support. Update Chrome and retry.');
      if(!globalThis.crypto?.subtle)throw Error('Checksum verification needs a secure HTTPS page.');
      const m=await manifest(),p=m.payloads.find(p=>p.name===name);
      return new Response(body(p),{headers:{'Content-Type':p.mime,'Content-Length':String(p.bytes)}});
    }catch(error){fail(error);throw error;}
  };
})();
