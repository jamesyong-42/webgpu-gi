const {chromium}=require('playwright');
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROME||'/usr/bin/chromium',args:['--no-sandbox','--enable-unsafe-webgpu','--use-webgpu-adapter=swiftshader','--disable-gpu']});
try{
const page=await browser.newPage({viewport:{width:800,height:600}});
page.setDefaultTimeout(120000);
page.on('console',m=>console.log(m.text()));
page.on('pageerror',console.error);
// Headless Linux may lack swapchain sharing. Read the real WebGPU render
// attachment back to a 2D canvas for pixel tests on SwiftShader.
await page.addInitScript(()=>{
 const get=HTMLCanvasElement.prototype.getContext;
 HTMLCanvasElement.prototype.getContext=function(name,...args){
   if(name!=='webgpu') return get.call(this,name,...args);
   const ctx=get.call(this,'2d',{willReadFrequently:true});
   let gpu,texture;
   return {
     configure({device,format}){
       gpu=device;
       const done=device.queue.onSubmittedWorkDone.bind(device.queue);
       device.queue.onSubmittedWorkDone=async()=>{
         const {width:w,height:h}=texture;
         const bytesPerRow=Math.ceil(w/64)*256;
         const buffer=device.createBuffer({size:bytesPerRow*h,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
         const cmd=device.createCommandEncoder();
         cmd.copyTextureToBuffer({texture},{buffer,bytesPerRow},[w,h]);
         device.queue.submit([cmd.finish()]);
         await done();
         await buffer.mapAsync(GPUMapMode.READ);
         const raw=new Uint8Array(buffer.getMappedRange());
         const img=ctx.createImageData(w,h);
         for(let y=0;y<h;y++) img.data.set(raw.subarray(y*bytesPerRow,y*bytesPerRow+4*w),4*w*y);
         if(format.startsWith('bgra')) for(let i=0;i<img.data.length;i+=4){
           const r=img.data[i];img.data[i]=img.data[i+2];img.data[i+2]=r;
         }
         ctx.putImageData(img,0,0);
         buffer.destroy();
       };
     },
     getCurrentTexture:()=>{
       texture?.destroy();
       texture=gpu.createTexture({size:[this.width,this.height],format:navigator.gpu.getPreferredCanvasFormat(),usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.RENDER_ATTACHMENT});
       return texture;
     }
   }
 };
});
await page.goto('http://localhost:3000');
await page.waitForFunction(()=>Number(document.querySelector("canvas").dataset.frame)>=12 || document.querySelector("#error").textContent);
if(await page.innerText("#error")) throw Error(await page.innerText("#error"));
await page.screenshot({path:"gallery.png"});
const assert=require('node:assert/strict');
async function measure(mode) {
  await page.click('[data-mode="'+mode+'"]');
  await page.evaluate(()=>new Promise(resolve=>{
    let n=0;
    const obs=new MutationObserver(()=>{if(++n===2){obs.disconnect();resolve()}});
    obs.observe(document.querySelector('canvas'),{attributes:true,attributeFilter:['data-frame']});
  }));
  return page.evaluate(()=>{
    const c=document.querySelector('canvas');
    const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let sum=0;
    for(let i=0;i<data.length;i+=4)sum+=data[i]+data[i+1]+data[i+2];
    return sum/(c.width*c.height*3);
  });
}
const full=await measure(1),direct=await measure(0),indirect=await measure(2),split=await measure(3);
console.log({full,direct,indirect,split});
assert(full>direct+10 && indirect>10 && direct<split && split<full);
await page.locator("canvas").dispatchEvent("wheel",{deltaY:200});
await page.waitForFunction(()=>Number(document.querySelector("canvas").dataset.samples)===1);
assert(Number(await page.locator("canvas").getAttribute("data-frame"))>12);
await page.locator('#angle').fill('60');
await page.waitForFunction(()=>Number(document.querySelector("canvas").dataset.frame)<5);
assert.equal(await page.innerText('#error'),'');
}finally{await browser.close()}
})();
