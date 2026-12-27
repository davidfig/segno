/**
 * How a counted-in take begins, straight to the follower (no audio, instant): the first note late by some beats, a
 * stray sound before it, or a first note that is only air, with the metronome heard and not. Each line lists the event
 * shown after each note.
 *
 *   pnpm practice:entry
 */
import { CountFollower } from '../src/practice/count-follower'
const ev=(q:number,i:number,m=60,dur=1)=>({index:i,ids:[],midi:[m],transpose:0,q,dur,ms:q*1000,measureId:'',bar:1+Math.floor(q/4)})
const scale=[60,62,64,65,67,69,71,72]
const lines:Record<string,any[]>={scale:Array.from({length:40},(_,i)=>ev(i,i,scale[i%8])),'one note':Array.from({length:40},(_,i)=>ev(i,i)),'one note, 8ths':Array.from({length:60},(_,i)=>ev(i/2,i,60,.5)),
 'mixed, one note':[0,1,2,2.5,3,4,6,8,9,10,10.5,11,12,14,16].map((q,i,a)=>ev(q,i,60,(a[i+1]??q+1)-q))}
let bad=0
const run=(name:string,tl:any[],starts:[number,number|null][],clicks:boolean,off=0,unclear:any[]=[],q=0,bar=q)=>{const f=new CountFollower(tl,{q,bar,secondsPerQuarter:1,at:()=>0,clicking:()=>clicks},unclear);const got:number[]=[];starts.forEach(([t,k],i)=>{f.noteStart({id:i,start:t,end:t+.4,midi:(k===null?66:tl[k].midi[0])+off*(i%2?1:-1),exact:true,level:1,chroma:new Float32Array(12)} as any);got.push(f.position)})
 const want=starts.map(s=>s[1]);const wrong=want.filter((w,i)=>w!==null&&w!==got[i]).length;if(wrong)bad++;console.log(wrong?'FAIL':'ok  ',name.padEnd(52),got.join(' '))}
for(const clicks of [false,true])for(const [n,tl] of Object.entries(lines))for(const e of [0,.5,1,2,4,7])run(`${n}, in ${e} late${clicks?', clicks':''}`,tl,tl.slice(0,7).map(x=>[x.q+e,x.index]),clicks,.8)
for(const clicks of [false,true]){const c=clicks?', clicks':''
 run('a stray sound in the count-in'+c,lines.scale,[[-2,null],...lines.scale.slice(0,6).map(x=>[x.q,x.index] as [number,number])],clicks)
 run('a stray sound, then in 3 late'+c,lines.scale,[[.4,null],...lines.scale.slice(0,6).map(x=>[x.q+3,x.index] as [number,number])],clicks)
 run('first note only air, second on time'+c,lines.scale,lines.scale.slice(1,7).map(x=>[x.q,x.index]),clicks,0,[{start:0,end:.8}])}

for (const clicks of [false, true]) for (const [n, tl] of Object.entries(lines)) {
  if (n === 'scale' || n.startsWith('mixed')) continue
  const c = clicks ? ', clicks' : ''
  for (const airy of [1, 2]) run(`${n}, first ${airy} only air${c}`, tl, tl.slice(airy, airy + 6).map((x) => [x.q, x.index]), clicks, 0, tl.slice(0, airy).map((x) => ({ start: x.q, end: x.q + x.dur * 0.8 })))
  run(`${n}, a breath on the beat, in 2 late${c}`, tl, tl.slice(0, 6).map((x) => [x.q + 2, x.index]), clicks, 0, [{ start: 0, end: 0.12 }])
}
// from the first bar of a later page: never a note of the page before. And a pickup of half a beat, counted to the beat
// after or before it, on time or a beat late
const sixteenths = Array.from({ length: 80 }, (_, i) => ev(i / 4, i, 60, 0.25))
for (const clicks of [false, true]) {
  const c = clicks ? ', clicks' : ''
  for (const [n, tl] of Object.entries({ ...lines, '16ths': sixteenths })) {
    const at = tl.filter((e) => e.q >= 8).slice(0, 7)
    for (const e of [-0.05, 0.05, 0.5, 3]) run(`${n}, page 2, in ${e} late${c}`, tl, at.map((x) => [x.q - 8 + e, x.index]), clicks, 0, [], 8)
  }
  // the bar map and the timeline can differ by some thousandths of a quarter
  run(`8ths, page 2, its bar a hair after its first note${c}`, lines['one note, 8ths'], lines['one note, 8ths'].slice(16, 23).map((x) => [x.q - 8, x.index]), clicks, 0, [], 8.004)
  const pickup = Array.from({ length: 20 }, (_, i) => ev(i / 2, i, 60, 0.5))
  for (const q of [0.5, -0.5]) for (const e of [0, 1]) run(`pickup, counted to ${q}, in ${e} late${c}`, pickup, pickup.slice(0, 7).map((x) => [x.q - q + e, x.index]), clicks, 0, [], q, 0)
}
console.log(bad ? `entry: ${bad} WRONG` : 'entry: all right')
process.exit(bad ? 1 : 0)
