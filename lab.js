const $ = selector => document.querySelector(selector);
const canvas = $('canvas'), divider = $('aside');
let yaw, pitch, distance, frame, mode = 1, split = .5;
function reset() {
  yaw = -.075; pitch = .11; distance = 7.5; frame = 0;
  $('#angle').value = -68;
  $('#exposure').value = 108;
}
reset();
$('#reset').onclick = reset;
$('#angle').oninput = () => { frame = 0; };
for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = () => {
    mode = Number(button.dataset.mode);
    divider.hidden = mode !== 3;
    for (const b of $('nav').children) b.setAttribute('aria-pressed', b === button);
  };
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
for (const el of [canvas, divider]) {
  el.onpointerdown = e => el.setPointerCapture(e.pointerId);
  el.onpointermove = e => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    if (el === divider) {
      split = clamp((e.clientX - canvas.getBoundingClientRect().left)/canvas.clientWidth,.03,.97);
      divider.style.left = split*100 + '%';
    } else {
      yaw = clamp(yaw - e.movementX*.004, -.46, .46);
      pitch = clamp(pitch + e.movementY*.004, -.22, .32);
    }
  };
}
canvas.onwheel = e => {
  e.preventDefault();
  distance = clamp(distance + e.deltaY*.006, 4.7, 9);
};

// Face mask order is -X,+X,-Y,+Y,-Z,+Z. Skip inaccessible wall faces.
const scene = [];
const stone = [.74,.69,.6];
function box(center, half, color=stone, mask=63) {
  scene.push(...center,mask,...half,0,...color,0);
}
box([0,-.1,0],[4,.1,4],stone,8);
box([0,2.5,-4.1],[4,2.5,.1],stone,32);
box([-4.1,2.5,0],[.1,2.5,4],[.82,.115,.043],2);
box([4.1,2.5,0],[.1,2.5,4],[.026,.45,.48],1);
box([0,5.1,-3.5],[4,.1,.5]);
box([0,5.1,2.55],[4,.1,1.45]);
for(let x=-3.7;x<4;x+=1.48) box([x,5.1,-.95],[.19,.1,2.05]);
box([.94,.47,-.25],[1,.47,1],[.51,.54,.56]);
box([-1.55,1.35,-1.3],[.72,1.35,.75],[.83,.79,.69]);
box([-1.8,.37,.54],[.86,.37,.8],[.72,.105,.034]);
box([2.8,1.76,-2.95],[.41,1.76,1.05],[.03,.4,.42]);

function fail(error) {
  console.error(error);
  $('#error').textContent = error.message || String(error);
  $('output').textContent = 'Rendering unavailable';
}
async function start() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error('WebGPU unavailable. Try a current browser with GPU acceleration enabled.');
  const device = await adapter.requestDevice();
  device.lost.then(info => fail(Error('GPU device lost. Reload to restart. '+info.message)));
  device.onuncapturederror = e => fail(e.error);
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({device,format,alphaMode:'opaque',
    usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const module = device.createShaderModule({code:await (await fetch('light.wgsl')).text()});
  const errors = (await module.getCompilationInfo()).messages.filter(m=>m.type==='error');
  if(errors.length) throw Error(errors.map(m=>m.lineNum+' '+m.message).join('\n'));
  const [compute,render] = await Promise.all([
    device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'update'}}),
    device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format}]}})
  ]);
  const params = device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const geometry = device.createBuffer({size:scene.length*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  device.queue.writeBuffer(geometry,0,new Float32Array(scene));
  const sampler = device.createSampler({minFilter:'linear',magFilter:'linear'});
  const size = [48*6,48*scene.length/12];
  const atlas = [0,1].map(()=>device.createTexture({size,format:'rgba16float',
    usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING}).createView());
  function group(pipeline,read,write) {
    const resources = [{buffer:params},{buffer:geometry},read,sampler];
    const entries=resources.map((resource,binding)=>({resource,binding}));
    if(write) entries.push({binding:4,resource:write});
    else entries.push({binding:5,resource:screenHistory.createView()});
    return device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries});
  }
  const updates = atlas.map((src,i)=>group(compute,src,atlas[1-i]));
  let screenHistory, draws, previousView, samples=0;
  // Eight stratified subpixel positions, reused only for a stationary view.
  const jitter=[[1,-3],[-1,3],[5,1],[-3,-5],[-5,5],[-7,-1],[3,7],[7,-7]];
  let index=0,last=performance.now(),count=0;
  async function draw() {
    const aspect=canvas.clientWidth/canvas.clientHeight;
    const width=Math.min(1440,Math.round(canvas.clientWidth*devicePixelRatio));
    if(canvas.width!==width || canvas.height!==Math.round(width/aspect)){
      canvas.width=width;canvas.height=Math.round(width/aspect);
    }
    if(!screenHistory || screenHistory.width!==canvas.width || screenHistory.height!==canvas.height){
      screenHistory?.destroy();
      screenHistory=device.createTexture({size:[canvas.width,canvas.height],format,
        usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
      draws=atlas.map(src=>group(render,src));
      samples=0;
    }
    const viewKey=[yaw,pitch,distance,mode,split,$("#exposure").value,canvas.width,canvas.height].join(",");
    if(frame===0 || previousView!==viewKey) samples=0;
    if(frame>=192 && samples>=8){
      $("output").textContent="CONVERGED · 768 RAYS / TEXEL";
      last=performance.now();count=0;
      requestAnimationFrame(()=>draw().catch(fail));
      return;
    }
    previousView=viewKey;
    device.queue.writeBuffer(params,0,new Float32Array([
      ...jitter[samples%8].map(v=>v/16),Math.min(samples,7),0,
      yaw,pitch,distance,aspect,$('#angle').value/100,1,frame,$('#exposure').value/100,
      mode===3?split:0,mode===3?1:mode,canvas.width,canvas.height
    ]));
    const encoder=device.createCommandEncoder();
    if(frame<192){
      const pass=encoder.beginComputePass();
      pass.setPipeline(compute);pass.setBindGroup(0,updates[index]);
      pass.dispatchWorkgroups(size[0]/8,size[1]/8);pass.end();
      index=1-index;frame++;
    }
    const target=context.getCurrentTexture();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:target.createView(),
      loadOp:'clear',storeOp:'store'}]});
    pass.setPipeline(render);pass.setBindGroup(0,draws[index]);pass.draw(3);pass.end();
    encoder.copyTextureToTexture({texture:target},{texture:screenHistory},[canvas.width,canvas.height]);
    samples++;
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    canvas.dataset.samples=samples;
    canvas.dataset.frame=frame;
    const now=performance.now();
    count++;
    if(now-last>500){
      $('output').textContent=Math.round(count*1000/(now-last))+' FPS · '+frame*4+' RAYS / TEXEL';
      last=now;count=0;
    }
    requestAnimationFrame(()=>draw().catch(fail));
  }
  await draw();
}
start().catch(fail);
