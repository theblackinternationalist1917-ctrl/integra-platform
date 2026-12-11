import {test} from 'node:test';
import assert from 'node:assert/strict';
import {visualSpec} from '../src/renderer/js/courseVisualSpec.js';
import {animationSampler} from '../src/renderer/js/courseAnimationSpec.js';
import {capabilityCatalog} from '../src/renderer/js/courseVisualCatalog.js';
import {checkCourse} from '../src/renderer/js/courseFormat.js';
const scene=()=>({kind:'animation',title:'Constant velocity',alt:'A particle moves steadily from left to right.',purpose:'Relate elapsed time to distance at constant velocity.',caption:'Equal distances in equal times.',
  width:600,height:260,duration:6,loop:true,elements:[{id:'particle',type:'circle',cx:80,cy:130,r:16,fill:'accent',stroke:'none'},
    {id:'label',type:'text',x:300,y:50,text:'Constant velocity',fontSize:20}],tracks:[{target:'particle',property:'cx',expression:'80+440*p'}]});
test('original motion evaluates deterministically and transfers as data through course files',()=>{
  const spec=visualSpec(scene()),at=animationSampler(spec);
  assert.equal(at(0).get('particle').cx,80);assert.equal(at(3).get('particle').cx,300);assert.equal(at(6).get('particle').cx,520);
  const course=checkCourse({title:'Motion',units:[{title:'Time and distance',items:[{kind:'lesson',title:'Explore',steps:[{type:'visual',visual:spec}]}]}]});
  assert.deepEqual(checkCourse(JSON.parse(JSON.stringify(course))),course);
  assert.equal(course.version,2);assert.ok(!capabilityCatalog().includes('animation ('));
  assert.ok(capabilityCatalog(true).includes('animation ('));
});
test('motion rejects unknown targets, code, undefined values and invalid paths',()=>{
  const bad=scene();bad.tracks[0].target='missing';assert.throws(()=>visualSpec(bad),/target/);
  for(const expression of ['window.alert(1)','1/(p-.5)','sqrt(-1)','100000*t']) {
    const bad=scene();bad.tracks[0].expression=expression;assert.throws(()=>visualSpec(bad),/formula|cannot|finite/);
  }
  assert.throws(()=>visualSpec({...scene(),code:'alert(1)'}),/not code/);
  assert.throws(()=>visualSpec({...scene(),elements:[{id:'particle',type:'path',d:'M 0 0 L 10'}]}),/incomplete/);
  assert.throws(()=>visualSpec({...scene(),elements:[{id:'particle',type:'path',d:'M0 0 <script>'}]}),/path coordinates/);
  assert.throws(()=>visualSpec({...scene(),elements:[{id:'particle',type:'image',src:'https://x'}]}),/supported SVG/);
  const duplicate=scene();duplicate.tracks.push({...duplicate.tracks[0]});assert.throws(()=>visualSpec(duplicate),/repeats/);
});
