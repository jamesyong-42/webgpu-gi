struct Settings {
  sampleInfo: vec4f, // subpixel jitter xy and previous sample count
  view: vec4f, // yaw, pitch, distance, aspect
  light: vec4f, // sun slope, strength, frame, exposure
  display: vec4f, // split, mode, width, height
}
struct Box { center: vec4f, halfSize: vec4f, color: vec4f }
struct Hit { t:f32, id:u32, normal:vec3f }
@group(0) @binding(0) var<uniform> s:Settings;
@group(0) @binding(1) var<storage, read> boxes:array<Box>;
@group(0) @binding(2) var history:texture_2d<f32>;
@group(0) @binding(3) var linearSampler:sampler;
@group(0) @binding(4) var result:texture_storage_2d<rgba16float,write>;

@group(0) @binding(5) var previousView:texture_2d<f32>;

const RES=48u;
const MISS=999u;
const MIRROR=998u;
const BALL=vec3f(0.94,1.84,-0.25);
fn trace(o:vec3f,d:vec3f)->Hit {
  var h=Hit(1000.,MISS,vec3f(0));
  let inv=1./select(d,vec3f(0.000001),abs(d)<vec3f(0.000001));
  for(var i=0u;i<arrayLength(&boxes);i++){
    let b=boxes[i];
    let a=(b.center.xyz-o)*inv;
    let r=b.halfSize.xyz*abs(inv);
    let lo=a-r;
    let hi=a+r;
    let t=max(lo.x,max(lo.y,lo.z));
    if(t>0.0001 && t<h.t && t<=min(hi.x,min(hi.y,hi.z))){
      let axis=select(select(vec3f(0,0,1),vec3f(0,1,0),t==lo.y),vec3f(1,0,0),t==lo.x);
      h=Hit(t,i,-sign(d)*axis);
    }
  }
  let v=o-BALL;
  let b=dot(v,d);
  let disc=b*b-dot(v,v)+0.81;
  if(disc>0.){
    let t=-b-sqrt(disc);
    if(t>0.0001 && t<h.t){h=Hit(t,MIRROR,normalize(v+d*t));}
  }
  return h;
}
fn sun()->vec3f {return normalize(vec3f(s.light.x,1,0.42));}
fn sky(d:vec3f)->vec3f {
  return vec3f(.42,.58,.85)*(.54+.46*d.y)*s.light.y;
}
fn direct(p:vec3f,n:vec3f)->vec3f {
  let c=dot(n,sun());
  if(c<=0.){return vec3f(0);}
  if(trace(p+n*.002,sun()).id!=MISS){return vec3f(0);}
  return vec3f(5.2,4.35,3.25)*c*s.light.y;
}
// A 48-square slot per face keeps addressing constant. Only populate
// the workgroups needed for roughly uniform sampling in world space.
fn extent(halfSize:vec3f,axis:u32)->vec2u {
  let halfUV=select(select(halfSize.xy,halfSize.xz,axis==1u),halfSize.yz,axis==0u);
  return vec2u(clamp(ceil(halfUV*1.5),vec2f(1),vec2f(6)))*8u;
}
fn lookup(id:u32,p:vec3f,n:vec3f,filtered:bool)->vec3f {
  let b=boxes[id];
  let q=(p-b.center.xyz)/b.halfSize.xyz;
  let axis=select(select(2u,1u,abs(n.y)>.5),0u,abs(n.x)>.5);
  let face=axis*2u+select(0u,1u,n[axis]>0.);
  let uv=select(select(q.xy,q.xz,axis==1u),q.yz,axis==0u);
  let size=vec2f(extent(b.halfSize.xyz,axis));
  let local=clamp((uv*.5+.5)*size,vec2f(.5),size-.5);
  let base=vec2f(vec2u(face,id)*RES);
  let scale=1./vec2f(textureDimensions(history));
  if(!filtered){return textureSampleLevel(history,linearSampler,(base+local)*scale,0).rgb;}
  // Separable five-tap binomial kernel using hardware interpolation.
  var total=vec3f(0);
  for(var j=-1;j<=1;j++){
    for(var i=-1;i<=1;i++){
      let offset=vec2f(f32(i),f32(j))*1.2;
      let tap=clamp(local+offset,vec2f(.5),size-.5);
      let w=select(5.,6.,i==0)*select(5.,6.,j==0);
      total+=textureSampleLevel(history,linearSampler,(base+tap)*scale,0).rgb*w;
    }
  }
  return total/256.;
}
fn hash(x:u32)->f32 {
  var a=x*747796405u+2891336453u;
  a=((a>>((a>>28u)+4u))^a)*277803737u;
  return f32((a>>22u)^a)/4294967296.;
}
fn incoming(o:vec3f,d:vec3f)->vec3f {
  var h=trace(o,d);
  var p=o+d*h.t;
  var ray=d;
  var weight=1.;
  if(h.id==MIRROR){
    ray=reflect(d,h.normal);
    let origin=p+h.normal*.002;
    h=trace(origin,ray);
    p=origin+ray*h.t;
    weight=.86;
  }
  if(h.id==MISS){return sky(ray)*weight;}
  if(h.id==MIRROR){return vec3f(0);}
  var indirect=vec3f(0);
  if(s.light.z>0.){indirect=lookup(h.id,p,h.normal,false);}
  return boxes[h.id].color.rgb*(direct(p,h.normal)+indirect)*weight;
}
@compute @workgroup_size(8,8)
fn update(@builtin(global_invocation_id) tid:vec3u){
  let id=tid.y/RES;
  let face=tid.x/RES;
  let b=boxes[id];
  if((u32(b.center.w)&(1u<<face))==0u){return;}
  let axis=face/2u;
  let side=select(-1.,1.,face%2u==1u);
  var n=vec3f(0);
  n[axis]=side;
  let local=tid.xy%vec2u(RES);
  let size=extent(b.halfSize.xyz,axis);
  if(any(local>=size)){return;}
  let uv=(vec2f(local)+.5)*2./vec2f(size)-1.;
  let q=select(select(vec3f(uv,side),vec3f(uv.x,side,uv.y),axis==1u),vec3f(side,uv),axis==0u);
  let o=b.center.xyz+q*b.halfSize.xyz+n*.002;
  let tangent=select(vec3f(1,0,0),vec3f(0,1,0),axis==0u);
  let seed=tid.x+tid.y*RES*6u;
  let offset=vec2f(hash(seed),hash(seed+900001u));
  var sum=vec3f(0);
  for(var i=0u;i<4u;i++){
    let u=fract(offset+vec2f(.754877666,.569840296)*(s.light.z*4.+f32(i)));
    let a=6.2831853*u.x;
    let d=n*sqrt(1.-u.y)+sqrt(u.y)*(tangent*cos(a)+cross(n,tangent)*sin(a));
    sum+=incoming(o,d);
  }
  let old=textureLoad(history,tid.xy,0).rgb;
  let blend=1./min(96.,s.light.z+1.);
  textureStore(result,tid.xy,vec4f(mix(old,sum*.25,blend),1));
}

@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.,0,1);
}
fn shade(o:vec3f,d:vec3f,mode:u32)->vec3f {
  var h=trace(o,d);
  var p=o+d*h.t;
  var ray=d;
  var tint=vec3f(1);
  if(h.id==MIRROR){
    ray=reflect(d,h.normal);
    let origin=p+h.normal*.002;
    h=trace(origin,ray);
    p=origin+ray*h.t;
    tint=vec3f(.84,.87,.93);
    if(h.id==MISS && dot(ray,sun())>.9996){return vec3f(20)*s.light.y;}
  }
  if(h.id>=MIRROR){return sky(ray)*tint;}
  let bounced=lookup(h.id,p,h.normal,true);
  let key=direct(p,h.normal);
  let irradiance=select(key,select(key+bounced,bounced,mode==2u),mode!=0u);
  return tint*boxes[h.id].color.rgb*irradiance;
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let uv=(pos.xy+s.sampleInfo.xy)/s.display.zw;
  let xy=(uv*2.-1.)*vec2f(s.view.w,-1);
  let a=s.view.x;
  let b=s.view.y;
  let back=vec3f(sin(a)*cos(b),sin(b),cos(a)*cos(b));
  let right=vec3f(cos(a),0,-sin(a));
  let eye=vec3f(0,1.88,-.5)+back*s.view.z;
  let ray=normalize(-back*1.95+right*xy.x+cross(back,right)*xy.y);
  let mode=select(u32(s.display.y),0u,pos.x/s.display.z<s.display.x);
  let x=shade(eye,ray,mode)*s.light.w;
  let mapped=(x*(2.51*x+.03))/(x*(2.43*x+.59)+.14);
  var color=clamp(mapped,vec3f(0),vec3f(1));
  if(s.sampleInfo.z>0.){
    let old=textureLoad(previousView,vec2i(pos.xy),0).rgb;
    color=mix(pow(old,vec3f(2.2)),color,1./(1.+s.sampleInfo.z));
  }
  return vec4f(pow(color,vec3f(1./2.2)),1);
}
