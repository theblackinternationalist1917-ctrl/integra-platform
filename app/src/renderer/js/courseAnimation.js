/* Deterministic offline player for original SVG scenes. No generated JavaScript runs. */
import { el } from './goalsKit.js';
import { SHAPES, animationSampler } from './courseAnimationSpec.js';
const NS='http://www.w3.org/2000/svg';
const COLOR={none:'none',ink:'var(--heading)',muted:'var(--muted)',accent:'var(--accent)',gold:'var(--g-done-ink)',surface:'var(--panel)'};
export function animationPlayer(spec) {
  const root=el('div','cv-animation'),svg=document.createElementNS(NS,'svg');
  svg.setAttribute('viewBox',`0 0 ${spec.width} ${spec.height}`);svg.setAttribute('role','img');svg.setAttribute('aria-label',spec.alt);
  const nodes=new Map(spec.elements.map(e=>{
    const n=document.createElementNS(NS,e.type);n.dataset.element=e.id;
    n.setAttribute('fill',COLOR[e.fill]);n.setAttribute('stroke',COLOR[e.stroke]);n.setAttribute('stroke-width',e.strokeWidth);
    if(e.type==='text'){n.textContent=e.text;n.setAttribute('text-anchor',e.anchor);}
    if(e.type==='path')n.setAttribute('d',e.d);
    svg.append(n);return [e.id,n];
  }));
  const sample=animationSampler(spec);
  const controls=el('div','cv-animation-controls'),play=el('button','g-secondary','Play'),restart=el('button','g-link','Restart');
  play.type=restart.type='button';
  const slider=el('input'),time=el('output','cv-animation-time');slider.type='range';slider.min='0';slider.max='1000';slider.step='1';slider.value='0';slider.setAttribute('aria-label','Animation position');
  controls.append(play,restart,slider,time);root.append(svg,controls);
  let current=0,playing=false,frame=0,previous=0,stopped=false;
  function draw(t) {
    current=Math.max(0,Math.min(spec.duration,t));
    for(const [id,value] of sample(current)) {
      const n=nodes.get(id);
      for(const property of SHAPES[value.type]) n.setAttribute(property==='fontSize'?'font-size':property,value[property]);
      n.setAttribute('opacity',value.opacity);
      n.setAttribute('transform',`translate(${value.translateX} ${value.translateY}) translate(${value.originX} ${value.originY}) rotate(${value.rotation}) scale(${value.scale}) translate(${-value.originX} ${-value.originY})`);
    }
    slider.value=String(Math.round(current/spec.duration*1000));time.textContent=`${current.toFixed(1)} / ${spec.duration}s`;
  }
  function pause(){playing=false;cancelAnimationFrame(frame);frame=0;play.textContent='Play';root.dataset.playing='false';}
  function tick(now) {
    if(stopped||!root.isConnected||document.hidden){pause();return;}
    const delta=Math.min(.1,(now-previous)/1000);previous=now;
    if(current+delta>=spec.duration) {
      draw(spec.loop?(current+delta)%spec.duration:spec.duration);
      if(!spec.loop){pause();return;}
    } else draw(current+delta);
    frame=requestAnimationFrame(tick);
  }
  play.onclick=()=>{if(playing){pause();return;}if(stopped)return;if(current>=spec.duration)draw(0);
    playing=true;play.textContent='Pause';root.dataset.playing='true';previous=performance.now();frame=requestAnimationFrame(tick);};
  restart.onclick=()=>{pause();draw(0);};slider.oninput=()=>{pause();draw(Number(slider.value)/1000*spec.duration);};
  const visibility=()=>{if(document.hidden)pause();};document.addEventListener('visibilitychange',visibility);
  const observer=new IntersectionObserver(entries=>{if(entries.some(e=>!e.isIntersecting))pause();});observer.observe(root);
  // Size the viewport to the union of sampled motion and text bounds, including rotations.
  requestAnimationFrame(()=>{
    if(stopped||!root.isConnected)return;
    let x=0,y=0,right=spec.width,bottom=spec.height;
    for(let i=0;i<=40;i++){draw(spec.duration*i/40);const b=svg.getBBox();x=Math.min(x,b.x);y=Math.min(y,b.y);right=Math.max(right,b.x+b.width);bottom=Math.max(bottom,b.y+b.height);}
    svg.setAttribute('viewBox',`${x-16} ${y-16} ${right-x+32} ${bottom-y+32}`);draw(0);root.dataset.ready='true';
  });
  draw(0);root.dataset.playing='false';
  return {el:root,stop(){stopped=true;pause();observer.disconnect();document.removeEventListener('visibilitychange',visibility);},seek:draw};
}
