/* Original animated SVG scenes: model-designed shapes and motion in the existing arithmetic language. */
import { str, num, list } from './courseFigureSpec.js';
import { compile } from './courseFormula.js';
export const SHAPES = { rect: ['x','y','width','height','rx'], circle: ['cx','cy','r'], ellipse: ['cx','cy','rx','ry'],
  line: ['x1','y1','x2','y2'], path: [], text: ['x','y','fontSize'] };
export const INKS = ['none','ink','muted','accent','gold','surface'];
export const MOTION = ['translateX','translateY','rotation','scale','opacity'];
const text = (v,max,where,required=true) => str(v,max,where,{required});
function checkPath(path,where) {
  const pattern=/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
  if(path.replace(pattern,'').replace(/[\s,]/g,''))throw new Error(`${where}.d has invalid path tokens`);
  const tokens=path.match(pattern)||[];
  const count={m:2,l:2,h:1,v:1,c:6,s:4,q:4,t:2,a:7,z:0}; let at=0;
  while(at<tokens.length) {
    const command=tokens[at++].toLowerCase(), size=count[command];
    if(size==null)throw new Error(`${where}.d has an invalid path command`);
    let n=0;
    while(at<tokens.length&&!/^[a-z]$/i.test(tokens[at])) {
      const value=Number(tokens[at++]);
      if(!Number.isFinite(value)||Math.abs(value)>5000)throw new Error(`${where}.d has an out-of-range coordinate`);
      if(command==='a'&&[3,4].includes(n%7)&&![0,1].includes(value))throw new Error(`${where}.d has an invalid arc flag`);
      n++;
    }
    if(size===0?n!==0:n===0||n%size!==0)throw new Error(`${where}.d has incomplete path coordinates`);
  }
}
function element(raw, where) {
  if (!raw || !Object.hasOwn(SHAPES,raw.type)) throw new Error(`${where}.type must be a supported SVG shape`);
  const id=text(raw.id,24,`${where}.id`);
  if (!/^[a-z][a-z0-9_-]*$/i.test(id)) throw new Error(`${where}.id must be a plain short identifier`);
  const out={id,type:raw.type};
  const defaults={x:0,y:0,cx:0,cy:0,x1:0,y1:0,x2:100,y2:100,width:100,height:60,r:20,rx:0,ry:20,fontSize:18};
  for(const key of SHAPES[raw.type]) out[key]=num(raw[key]??(key==='rx'?(raw.type==='rect'?6:20):defaults[key]),`${where}.${key}`,{min:key==='fontSize'?12:['width','height','r','rx','ry'].includes(key)?0:-5000,max:key==='fontSize'?72:5000});
  out.fill=raw.fill??(['path','line'].includes(raw.type)?'none':raw.type==='text'?'ink':'surface');
  out.stroke=raw.stroke??(raw.type==='text'?'none':'ink');
  if(!INKS.includes(out.fill)||!INKS.includes(out.stroke)) throw new Error(`${where} must use Integra color tokens`);
  out.strokeWidth=num(raw.strokeWidth??1.5,`${where}.strokeWidth`,{min:0,max:6});
  out.opacity=num(raw.opacity??1,`${where}.opacity`,{min:0,max:1});
  out.originX=num(raw.originX??raw.cx??raw.x??0,`${where}.originX`,{min:-5000,max:5000});
  out.originY=num(raw.originY??raw.cy??raw.y??0,`${where}.originY`,{min:-5000,max:5000});
  if(raw.type==='text') {
    out.text=text(raw.text,120,`${where}.text`);
    out.anchor=raw.anchor??'middle';
    if(!['start','middle','end'].includes(out.anchor)) throw new Error(`${where}.anchor is invalid`);
  }
  if(raw.type==='path') {
    out.d=text(raw.d,3000,`${where}.d`);
    if(!/^[Mm]/.test(out.d)||!/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/.test(out.d)) throw new Error(`${where}.d must contain only SVG path coordinates`);
    checkPath(out.d,where);
  }
  return out;
}
export function animationSpec(raw,base,where='animation') {
  if(raw.code!=null||raw.html!=null||raw.svg!=null) throw new Error(`${where} uses shapes and motion expressions, not code or markup`);
  const width=num(raw.width,`${where}.width`,{min:240,max:1200}),height=num(raw.height,`${where}.height`,{min:160,max:800});
  const duration=num(raw.duration,`${where}.duration`,{min:2,max:30});
  if(raw.loop!=null&&typeof raw.loop!=='boolean') throw new Error(`${where}.loop must be boolean`);
  const elements=list(raw.elements,`${where}.elements`,1,64).map((e,i)=>element(e,`${where}.elements[${i}]`));
  const ids=new Map(elements.map(e=>[e.id,e]));
  if(ids.size!==elements.length) throw new Error(`${where} repeats an element id`);
  const bindings=new Set();
  const tracks=list(raw.tracks,`${where}.tracks`,1,48).map((track,i)=>{
    const target=ids.get(track?.target), property=track?.property, at=`${where}.tracks[${i}]`;
    if(!target||![...MOTION,...SHAPES[target.type]].includes(property)) throw new Error(`${at} needs a known target and numeric property`);
    const key=`${target.id}:${property}`;
    if(bindings.has(key)) throw new Error(`${at} repeats a target/property`);
    bindings.add(key);
    const expression=text(track.expression,300,`${at}.expression`), fn=compile(expression,['t','p']);
    for(let n=0;n<=120;n++) {
      const value=fn.at({t:duration*n/120,p:n/120});
      if(!Number.isFinite(value)||Math.abs(value)>10000||(property==='scale'&&(value<.05||value>10))
        ||(property==='opacity'&&(value<0||value>1))||(['width','height','r','rx','ry','fontSize'].includes(property)&&value<0))
        throw new Error(`${at} must remain finite and within the property's range for the whole animation`);
    }
    return {target:target.id,property,expression};
  });
  const out={...base,library:'integra-svg',width,height,duration,loop:raw.loop===true,elements,tracks};
  if(JSON.stringify(out).length>24000) throw new Error(`${where} exceeds the 24,000-character scene budget`);
  return out;
}
export function animationSampler(spec) {
  const tracks=spec.tracks.map(track=>({...track,fn:compile(track.expression,['t','p'])}));
  return time=>{
    const t=Math.max(0,Math.min(spec.duration,time)), p=t/spec.duration;
    const values=new Map(spec.elements.map(e=>[e.id,{...e,translateX:0,translateY:0,rotation:0,scale:1}]));
    for(const track of tracks) values.get(track.target)[track.property]=track.fn.at({t,p});
    return values;
  };
}
