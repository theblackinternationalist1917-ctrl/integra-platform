/* Literal, two-dimensional teaching diagrams for existing portable simulation data. */
import { shown } from './courseFormula.js';
const NS = 'http://www.w3.org/2000/svg';
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
function node(tag, attrs = {}, text) {
  const n = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k,v]) => n.setAttribute(k, String(v)));
  if (text != null) n.textContent = text;
  return n;
}
function drawing(spec, draw, height = 360) {
  const svg = node('svg', { viewBox: `-20 -20 680 ${height+40}`, class: 'cf-flat-svg', role: 'img', 'aria-label': spec.title || `${spec.kind} diagram` });
  const line = (x1,y1,x2,y2,cls='cf-flat-line') => node('line',{x1,y1,x2,y2,class:cls});
  const label = (x,y,text,anchor='middle') => node('text',{x,y,'text-anchor':anchor,class:'cf-flat-text'},text);
  const box = (x,y,width,h,cls='cf-flat-box') => node('rect',{x,y,width,height:h,rx:6,class:cls});
  return { svg, update(values,actual=values) { svg.replaceChildren(...draw(values,{line,label,box},actual)); } };
}
export function balance(spec) {
  return drawing(spec, (v,{line,label,box},actual) => {
    const left=Math.max(0,spec.left.compiled.at(v)), right=Math.max(0,spec.right.compiled.at(v));
    const armL=clamp(spec.leftArm?.compiled.at(v)||4,1,6),armR=clamp(spec.rightArm?.compiled.at(v)||4,1,6);
    const a=36*armL, b=36*armR;
    const tilt=clamp((right*b-left*a)/(Math.abs(right*b)+Math.abs(left*a)||1),-1,1)*.22;
    const pivot=300, x1=pivot-a*Math.cos(tilt), y1=115-a*Math.sin(tilt), x2=pivot+b*Math.cos(tilt), y2=115+b*Math.sin(tilt);
    const nx=-Math.sin(tilt)*3,ny=Math.cos(tilt)*3;
    const bx=216*Math.cos(tilt),by=216*Math.sin(tilt);
    const beam=node('g',{class:'cf-beam'}); beam.append(node('path',{d:`M ${pivot-bx+nx} ${115-by+ny} L ${pivot+bx+nx} ${115+by+ny} L ${pivot+bx-nx} ${115+by-ny} L ${pivot-bx-nx} ${115-by-ny} Z`,class:'cf-flat-beam'}));
    const parts=[box(pivot-6,122,12,157,'cf-flat-hardware'),
      node('path',{d:`M ${pivot-17} 267 L ${pivot+17} 267 L ${pivot+43} 291 L ${pivot-43} 291 Z`,class:'cf-flat-hardware'}),
      box(pivot-57,291,114,11,'cf-flat-hardware'),beam];
    for(const side of [-1,1]) for(let notch=1;notch<=6;notch++) {
      const x=pivot+side*36*notch*Math.cos(tilt),y=115+side*36*notch*Math.sin(tilt);
      parts.push(line(x-2*nx,y-2*ny,x+2*nx,y+2*ny,'cf-flat-notch'));
    }
    if(spec.leftArm||spec.rightArm) for(const [side,arm,x,y,binding] of [[-1,armL,x1,y1,spec.leftArm],[1,armR,x2,y2,spec.rightArm]]) {
      const end=pivot+side*36*arm;
      const distance=binding?.compiled.at(actual)??4;
      parts.push(line(pivot,48,end,48),line(pivot,43,pivot,53),line(end,43,end,53),
        line(end,55,x,y-12,'cf-flat-guide'),label(side<0?150:450,33,`${shown(distance)} ${distance===1?'notch':'notches'} from pivot`));
    }
    for(const [x,y,side] of [[x1,y1,'left'],[x2,y2,'right']]) {
      const pan=y+106,weight=pan-33;
      const amount=spec[side].compiled.at(actual);
      const input=spec.inputs.find(i=>i.name===spec[side].formula),unit=spec.unit||input?.unit||'';
      const title=spec[`${side}Label`]||(side==='left'?'Left':'Right');
      const text=unit&&!title.endsWith(` ${unit}`)?`${title}: ${shown(amount)} ${unit}`:title.replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g,word=>Object.hasOwn(actual,word)?`${word} = ${shown(actual[word])}`:word);
      parts.push(node('path',{d:`M ${x} ${y+7} L ${x-32} ${pan} M ${x} ${y+7} L ${x+32} ${pan}`,class:'cf-flat-cable'}),
        node('path',{d:`M ${x-32} ${pan} Q ${x} ${pan+24} ${x+32} ${pan} Z`,class:'cf-flat-hardware'}),
        node('path',{d:`M ${x-18} ${weight} L ${x+18} ${weight} L ${x+28} ${pan+3} L ${x-28} ${pan+3} Z`,class:'cf-flat-weight'}),
        node('path',{d:`M ${x-7} ${weight} V ${weight-8} Q ${x} ${weight-15} ${x+7} ${weight-8} V ${weight}`,class:'cf-flat-cable'}),
        label(x,pan-10,shown(amount)),label(side==='left'?150:450,335,text),node('circle',{cx:x,cy:y,r:3,class:'cf-flat-joint','data-side':side}));
    }
    parts.push(node('circle',{cx:pivot,cy:115,r:8,class:'cf-flat-hardware'}),node('circle',{cx:pivot,cy:115,r:2,class:'cf-flat-dot'}));
    return parts;
  });
}
export function tank(spec) {
  return drawing(spec,(v,{line,label,box})=>{
    const value=clamp(spec.level.compiled.at(v)||0,0,spec.capacity), h=220*value/spec.capacity;
    const water=node('rect',{x:191,y:280-h,width:218,height:h,class:'cf-water'});
    const parts=[box(190,60,220,220),water,node('path',{d:'M 190 60 V 280 H 410 V 60',class:'cf-flat-line'}),label(300,315,spec.label||'Stored quantity')];
    for(let i=0;i<=4;i++) parts.push(line(418,280-i*55,426,280-i*55),label(440,285-i*55,shown(i*spec.capacity/4),'start'));
    if(spec.inflow) parts.push(label(100,90,`In ${shown(spec.inflow.compiled.at(v))}`),line(100,110,180,110,'cf-flat-accent'));
    if(spec.outflow) parts.push(label(100,250,`Out ${shown(spec.outflow.compiled.at(v))}`),line(180,230,100,230,'cf-flat-accent'));
    return parts;
  });
}
export function plot(spec) {
  return drawing(spec,(v,{line,label})=>{
    const x=n=>70+(n-spec.x.min)/(spec.x.max-spec.x.min)*470, y=n=>285-(n-spec.y.min)/(spec.y.max-spec.y.min)*235;
    const parts=[line(70,50,70,285),line(70,285,540,285),label(305,340,spec.x.label),label(305,25,spec.y.label)];
    for(let i=0;i<=4;i++) {
      parts.push(label(70+i*117.5,310,shown(spec.x.min+i*(spec.x.max-spec.x.min)/4)),label(58,290-i*58.75,shown(spec.y.min+i*(spec.y.max-spec.y.min)/4),'end'));
    }
    const group=node('g',{class:'cf-curves'});
    for(const c of spec.curves) {
      let d='', inRun=false;
      for(let i=0;i<=240;i++) {
        const vx=spec.x.min+i*(spec.x.max-spec.x.min)/240, vy=c.compiled.at({...v,x:vx});
        if(!Number.isFinite(vy)||vy<spec.y.min||vy>spec.y.max){inRun=false;continue;}
        d+=`${inRun?'L':'M'} ${x(vx)} ${y(vy)} `; inRun=true;
      }
      group.append(node('path',{d,class:`cf-flat-curve is-${c.tone}`}));
    }
    parts.push(group);
    if(spec.marker) {const n=clamp(spec.marker.compiled.at(v),spec.x.min,spec.x.max);parts.push(line(x(n),50,x(n),285,'cf-flat-accent'));}
    return parts;
  });
}
export function timeline(spec) {
  return drawing(spec,(v,{line,label})=>{
    const x=n=>70+(n-spec.from)/(spec.to-spec.from)*460, parts=[line(70,175,530,175),label(70,225,`${shown(spec.from)} ${spec.unit}`),label(530,225,`${shown(spec.to)} ${spec.unit}`)];
    spec.events.forEach((e,i)=>{const up=i%2===0;parts.push(line(x(e.at),175,x(e.at),up?120:250),node('circle',{cx:x(e.at),cy:175,r:4,class:'cf-flat-dot'}),label(x(e.at),up?105:275,e.label));});
    if(spec.cursor) {const n=clamp(spec.cursor.compiled.at(v),Math.min(spec.from,spec.to),Math.max(spec.from,spec.to));parts.push(line(x(n),75,x(n),290,'cf-flat-accent'));}
    return parts;
  });
}
export function cycle(spec) {
  return drawing(spec,(v,{line,label,box})=>{
    const n=spec.stations.length, pos=i=>[300+180*Math.cos(-Math.PI/2+i*2*Math.PI/n),180+120*Math.sin(-Math.PI/2+i*2*Math.PI/n)];
    const parts=[];
    spec.stations.forEach((s,i)=>{const a=pos(i),b=pos((i+1)%n);parts.push(line(...a,...b));});
    spec.stations.forEach((s,i)=>{const [x,y]=pos(i);parts.push(box(x-65,y-23,130,46),label(x,y-2,s.label));if(s.amount)parts.push(label(x,y+16,`${shown(s.amount.compiled.at(v))} ${spec.unit}`));});
    if(spec.marker){const [x,y]=pos(spec.marker.compiled.at(v)||0);parts.push(node('circle',{cx:x,cy:y-30,r:5,class:'cf-flat-dot'}));}
    return parts;
  },380);
}
export function tree(spec) {
  const root=spec.nodes.find(n=>n.parent===null), children=new Map(spec.nodes.map(n=>[n.key,[]]));
  spec.nodes.forEach(n=>{if(n.parent!==null)children.get(n.parent).push(n);});
  const rows=new Map(); let row=0;
  function place(n){const kids=children.get(n.key);kids.forEach(place);rows.set(n.key,kids.length?kids.reduce((s,c)=>s+rows.get(c.key),0)/kids.length:row++);}
  place(root);
  const height=Math.max(360,row*36+100), x=t=>60+(t-spec.from)/(spec.to-spec.from)*400, y=n=>50+rows.get(n.key)*(height-120)/Math.max(1,row-1);
  return drawing(spec,(v,{line,label})=>{
    const parts=[];
    spec.nodes.forEach(n=>{
      const end=n.end??spec.to;
      parts.push(line(x(n.at),y(n),x(end),y(n)),label(x(end)+10,y(n)+5,n.label,'start'));
      if(n.parent!==null){const p=spec.nodes.find(p=>p.key===n.parent);parts.push(line(x(n.at),y(p),x(n.at),y(n)));}
    });
    if(spec.cursor){const n=clamp(spec.cursor.compiled.at(v),Math.min(spec.from,spec.to),Math.max(spec.from,spec.to));parts.push(line(x(n),25,x(n),height-35,'cf-flat-accent'));}
    return parts;
  },height);
}
export function strata(spec) {
  return drawing(spec,(v,{line,label,box})=>{
    const values=spec.layers.map(l=>Math.max(0,l.thickness.compiled.at(v)||0)), total=values.reduce((a,b)=>a+b,0)||1;
    const parts=[];let y=285;
    spec.layers.forEach((l,i)=>{const h=230*values[i]/total;y-=h;parts.push(box(130,y,250,h,`cf-flat-layer is-${l.tone}`),label(410,y+h/2+5,`${l.label}: ${shown(values[i])}`,'start'));});
    parts.push(label(255,325,`${shown(total)} ${spec.unit}`));
    if(spec.marker){const m=clamp(spec.marker.compiled.at(v)||0,0,total);parts.push(line(115,285-m*230/total,390,285-m*230/total,'cf-flat-accent'));}
    return parts;
  });
}
