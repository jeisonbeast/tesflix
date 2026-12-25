// The score bar's balls and its acted-out moments (public/scorecard.js, public/scores.js), all line drawings worked out here:
// nothing is loaded. Each ball is the real one's own markings on a round (or a football's) surface, turned by an angle and
// drawn as seen from the front: a line is cut where it goes over the edge, so nothing appears or disappears while it turns.
// Sizes are against each other (a baseball smaller than a basketball), in a 24 by 24 square. A moment is drawn in a box 236 by
// 67, played towards the right; for the home team it is turned round (scorecard.js).
const SIZE={football:11,basketball:9.5,soccer:8.7,volleyball:8.2,hockey:6.4,baseball:5.9,lacrosse:5};
const f=n=>n.toFixed(2),TAU=2*Math.PI;
const unit=v=>{const l=Math.hypot(...v);return v.map(x=>x/l)},dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const rx=(p,a)=>{const c=Math.cos(a),n=Math.sin(a);return[p[0],p[1]*c-p[2]*n,p[1]*n+p[2]*c]},ry=(p,a)=>{const c=Math.cos(a),n=Math.sin(a);return[p[0]*c+p[2]*n,p[1],p[2]*c-p[0]*n]},rz=(p,a)=>{const c=Math.cos(a),n=Math.sin(a);return[p[0]*c-p[1]*n,p[0]*n+p[1]*c,p[2]]};
// The part of a line in front, cut exactly at the ball's edge (z = 0).
const cut=(pts,put)=>{let d='',was=null;for(const p of pts){if(was&&(was[2]>=0)!==(p[2]>=0)){const t=was[2]/(was[2]-p[2]),q=was.map((v,i)=>v+(p[i]-v)*t);d+=(was[2]>=0?'L':'M')+put(q)}if(p[2]>=0)d+=(was&&d?'L':'M')+put(p);was=p}return d};
const front=(pts,R)=>cut(pts,([x,y])=>f(12+x*R)+' '+f(12+y*R));
// A patch in front: what has gone over the edge is drawn along the edge, so it slides out of sight a little at a time.
const patch=(l,R)=>l.some(q=>q[2]>0)?'M'+l.map(q=>{const m=q[2]>=0?1:1/Math.hypot(q[0],q[1]);return f(12+q[0]*m*R)+' '+f(12+q[1]*m*R)}).join('L')+'z':'';
const mix=(a,b,t)=>unit(a.map((v,i)=>v+(b[i]-v)*t)),line=(a,b,n=10)=>Array.from({length:n+1},(_,i)=>mix(a,b,i/n)),loop=(fn,n=72)=>Array.from({length:n+1},(_,i)=>fn(i/n*TAU));
const path=(ls,R,w)=>`<path stroke-width="${w}" d="${ls.map(l=>front(l,R)).join('')}"/>`,rim=R=>`<circle cx="12" cy="12" r="${R}"/>`;
// Basketball: one seam round each way, and the curved seam on either side that bows towards the middle.
const HOOP=[loop(t=>[0,Math.sin(t),Math.cos(t)]),loop(t=>[Math.sin(t),0,Math.cos(t)]),...[-1,1].map(s=>loop(t=>{const r=(54+11*Math.cos(2*t))*Math.PI/180;return[s*Math.cos(r),Math.sin(r)*Math.sin(t),Math.sin(r)*Math.cos(t)]}))];
// Baseball: its single seam, the figure-eight curve that closes on itself, with stitches across it.
const seam=t=>{const x=.72*Math.cos(t)+.28*Math.cos(3*t),y=.72*Math.sin(t)-.28*Math.sin(3*t),z=.898*Math.sin(2*t);return rz(unit([x,y,z]),Math.PI/4)};
const SEAM=loop(seam,160),STITCH=Array.from({length:28},(_,i)=>{const t=(i+.5)/28*TAU,q=seam(t),w=unit(cross(q,seam(t+.01).map((v,k)=>v-q[k])));return[-1,1].map(k=>unit(q.map((v,n)=>v+k*.17*w[n])))});
// Soccer: 12 five-sided patches with a seam from each corner to the next, 20 six-sided ones between them.
const PH=(1+5**.5)/2,V=[];for(const a of[-1,1])for(const b of[-PH,PH])V.push(unit([0,a,b]),unit([a,b,0]),unit([b,0,a]));
const near=(a,b)=>a!==b&&dot(a,b)>.4,sq=(()=>{const c=V[0],n=V.find(v=>near(v,c)),u=unit(n.map((v,i)=>v-c[i]*dot(n,c))),r=cross(u,c);return p=>[dot(p,r),-dot(p,u),dot(p,c)]})();
const PATCH=[],FIVE=[];for(const v of V){const n=V.filter(w=>near(v,w)),ring5=[n[0]];while(ring5.length<5)ring5.push(n.find(w=>!ring5.includes(w)&&near(w,ring5[ring5.length-1])));const c5=ring5.map(k=>mix(v,k,.355));FIVE.push(c5.flatMap((c,i)=>line(c,c5[(i+1)%5],6).slice(0,-1)).map(sq));for(const k of n){if(V.indexOf(k)>V.indexOf(v))PATCH.push(line(mix(v,k,.355),mix(v,k,.645),6).map(sq))}}
// Volleyball: 18 panels, six sets of three strips, each set lying across its neighbours; seen on a corner, where they swirl.
const VOL=[];for(let ax=0;ax<3;ax++)for(const s of[-1,1])for(const q of[-1,-.33,.33,1]){const pt=t=>{const v=[0,0,0];v[ax]=s;v[(ax+1)%3]=q;v[(ax+2)%3]=t;return unit(v)};VOL.push(Array.from({length:17},(_,i)=>rx(ry(pt(-1+i/8),Math.PI/4),.6155)))}
const D={
football:(a,R=11)=>{const W=R*.61,hw=x=>W*Math.max(0,1-(x/R)**2)**.72,pt=(x,q)=>[12+x,12-hw(x)*Math.sin(q),Math.cos(q)];
 const seg=ps=>cut(ps,([x,y])=>f(x)+' '+f(y));
 const along=(x,q)=>seg(Array.from({length:25},(_,i)=>pt(-x+i*x/12,q))); // (follows the ball's curve, so at the edge it lies on the outline)
 let d=along(3.6,a);for(const x of[-2.7,-.9,.9,2.7])d+=seg([-.24,-.12,0,.12,.24].map(q=>pt(x,a+q)));
 let e='';for(const q of[.5,1,1.5]){const t=a+q*Math.PI,c=Math.cos(t);if(c>0)e+=`<path d="${along(R*.62,t)}" stroke-width="${f(.35+.45*c)}"/>`} // (the seams between its four panels)
 const side=s=>Array.from({length:23},(_,i)=>{const x=-R+i*R/11;return f(12+x)+' '+f(12+s*hw(x))}),st=[-1,1].map(s=>{const x=s*R*.62;return`M${f(12+x)} ${f(12-hw(x))}V${f(12+hw(x))}`}).join('');
 return`<g transform="rotate(-38 12 12)"><path d="M${side(-1).join('L')}L${side(1).reverse().join('L')}z"/><path d="${st}" stroke-width="1.3"/><g opacity=".75">${e}</g><path d="${d}" stroke-width="1.15"/></g>`},
baseball:(a,R=SIZE.baseball)=>rim(R)+path([SEAM.map(q=>rx(q,a))],R,1)+path(STITCH.map(l=>l.map(q=>rx(q,a))),R,.75),
basketball:(a,R=SIZE.basketball)=>rim(R)+path(HOOP.map(l=>l.map(q=>rx(q,a))),R,1.3),
hockey:(a,R=SIZE.hockey)=>{const t=.42,h=R*.667*Math.cos(t),e=R*Math.sin(t),y=12-h/2;let d='';for(let k=0;k<14;k++){const q=a+(k+.5)/14*TAU,z=Math.sin(q);if(z>.1){const x=12+R*Math.cos(q),yy=y+e*z;d+=`M${f(x)} ${f(yy+h*.3)}v${f(h*.4)}`}}
 return`<ellipse cx="12" cy="${f(y)}" rx="${R}" ry="${f(e)}"/><path d="M${12-R} ${f(y)}v${f(h)}A${R} ${f(e)} 0 0 0 ${12+R} ${f(y+h)}v${f(-h)}"/><path d="${d}" stroke-width=".8"/>`},
soccer:(a,R=SIZE.soccer)=>rim(R)+path(PATCH.map(l=>l.map(q=>rx(q,a))),R,1)+`<path fill="currentColor" stroke-width=".5" d="${FIVE.map(l=>patch(l.map(q=>rx(q,a)),R)).join('')}"/>`,
volleyball:(a,R=SIZE.volleyball)=>rim(R)+path(VOL.map(l=>l.map(q=>rx(q,a))),R,1),
// Lacrosse: a smooth rubber ball, its maker's stamp the only thing on it.
lacrosse:(a,R=SIZE.lacrosse)=>rim(R)+path([-.16,.16].map(y=>Array.from({length:9},(_,i)=>rx(unit([-.42+i*.105,y,1]),a))),R,1)};
const REST={football:.1,baseball:Math.PI,basketball:0,hockey:0,soccer:0,volleyball:0,lacrosse:0};

const E={out:t=>1-(1-t)**2,in:t=>t*t,io:t=>t<.5?2*t*t:1-(2-2*t)**2/2},L=(a,b,t)=>a+(b-a)*t,cl=(t,a,b)=>Math.max(0,Math.min(1,(t-a)/(b-a)));
const S=1.08; // a ball's 24 grid to px
const ball=(k,x,y,a=0,r=0,z=1,o=1)=>`<g opacity="${o}" transform="translate(${f(x)} ${f(y)}) rotate(${f(r)}) scale(${f(S*z)}) translate(-12 -12)">${D[k](REST[k]+a)}</g>`;
const T=(d,w=2.2,o=1)=>`<path d="${d}" stroke-width="${w}" opacity="${f(o)}"/>`;
const arc=(p,a,b,h)=>[L(a[0],b[0],p),L(a[1],b[1],p)-h*4*p*(1-p)];
// Each scene: how long, and what is drawn at p (0 to 1). 236 x 67.
const post=o=>T('M178 66V46M157 46h42M157 46V5M199 46V5',2.6,o);
const kick=(end,from=[8,56])=>p=>{const q=E.out(p),[x,y]=arc(q,from,end,20);return ball('football',x,y,0,q*1080,L(1,.58,q))};
const net=(x,y,w,h,push,o)=>{let d='';for(let i=1;i<6;i++){const X=x+w*i/6;d+=`M${f(X)} ${y}Q${f(X+push*Math.sin(Math.PI*i/6))} ${f(y+h*.55)} ${f(X)} ${y+h}`}for(let i=1;i<4;i++){const Y=y+h*i/4;d+=`M${x} ${f(Y)}Q${f(x+w/2)} ${f(Y+push*.8)} ${x+w} ${f(Y)}`}return T(d,.9,.6*o)+T(`M${x} ${y+h}V${y}H${x+w}V${y+h}`,2.6,o)};
const wob=(p,a)=>p<a?0:9*Math.exp(-5*(p-a)/(1-a))*Math.cos(14*(p-a)/(1-a));
const SC={
fg:{ms:1500,at:.86,draw:p=>post(cl(p,0,.15))+kick([178,24])(p)},
miss:{ms:1500,at:.86,draw:p=>post(cl(p,0,.15))+kick([219,20])(p)},
td:{ms:1300,at:.3,draw:p=>{const y=p<.28?L(-14,49,E.in(p/.28)):p<.66?49-34*Math.sin(Math.PI*(p-.28)/.38):p<.88?49-12*Math.sin(Math.PI*(p-.66)/.22):49;const hit=cl(p,.28,.42);return T('M60 64H176',2.2,.55)+(hit>0&&hit<1?T(`M${f(92-22*hit)} 58l-8-6M${f(144+22*hit)} 58l8-6`,2,1-hit):'')+ball('football',118,y,p<.28?p*9:0,p<.28?0:L(0,360,cl(p,.28,.66)))}},
xp:{ms:1200,at:.86,draw:p=>post(cl(p,0,.15))+kick([178,24],[84,56])(p)},
two:{ms:1200,at:.6,draw:p=>{const q=E.out(cl(p,0,.75)),[x,y]=arc(q,[60,49],[188,49],18);return T('M30 64H206',2,.4)+T('M152 64V30',2.6,cl(p,0,.12))+ball('football',x,y,0,q*360)}},
safety:{ms:1200,at:.6,draw:p=>{const q=E.out(cl(p,0,.7)),i=wob(p,.7);return T('M30 64H206',2,.4)+T('M152 64V30',2.6,cl(p,0,.12))+ball('football',L(110,184,q),L(32,51,E.in(cl(p,.2,.7)))-Math.abs(i)*.5,0,q*200)}},
hr:{ms:1500,at:.8,draw:p=>{const q=E.out(p),[x,y]=arc(q,[14,52],[258,16],17);return T('M132 66V50H236M158 50v16M184 50v16M210 50v16',2,cl(p,0,.15)*.8)+T('M8 60l6-5M6 50h7',2,1-cl(p,.05,.25))+ball('baseball',x,y,q*TAU*2,0,L(1.05,.7,q))}},
puck:{ms:1200,at:.5,draw:p=>{const q=cl(p,0,.5),e=E.out(q),i=wob(p,.5);return T('M4 62H232',1.6,.4)+ball('hockey',L(6,176,e),L(54,50,e),L(0,TAU*1.5,E.out(p)),0,L(1.1,.95,e))+net(146,16,58,44,i,cl(p,0,.12))}},
goal:{ms:1400,at:.55,draw:(p,k)=>{const q=cl(p,0,.55),e=E.out(q),i=wob(p,.55),[x,y]=arc(e,[8,54],[186,25],8),d=E.in(cl(p,.6,.85));return net(126,10,84,51,i,cl(p,0,.12))+ball(k,x,L(y,51,d),E.out(p)*TAU,0,L(1,.72,e))}},
three:{ms:1700,at:.72,draw:p=>{const q=cl(p,0,.66),d=cl(p,.66,.9),[x,y]=arc(q,[8,54],[176,25],22),i=d>0&&d<1?Math.sin(d*Math.PI)*3:0,o=cl(p,0,.12);
 const back=T('M200 4V36M200 28h-8',2.6,o)+T('M160 27a16 4 0 0 1 32 0',2,o),frontR=T('M160 27a16 4 0 0 0 32 0',2.4,o)+T(`M162 30L${f(167-i)} 48M171 31L${f(172-i/2)} 48M181 31L${f(180+i/2)} 48M190 30L${f(185+i)} 48M165 38l13 9M187 38l-13 9`,1,.7*o);
 return back+ball('basketball',x,d?L(25,58,E.in(d)):y,-p*TAU*1.5,0,.72,1-cl(p,.86,1))+frontR}},
spike:{ms:1300,at:.62,draw:p=>{const q=cl(p,0,.35),d=cl(p,.35,.62),e=cl(p,.62,1),x=d?L(92,170,E.in(d)):L(22,92,E.out(q)),y=e?56-20*Math.sin(Math.PI*e):d?L(9,56,E.in(d)):L(54,9,E.out(q));return T('M118 66V22M108 22h20M108 36h20M108 29h20',2,cl(p,0,.12))+T('M150 64H214',2,.5)+ball('volleyball',x+(e?24*e:0),y,p*TAU*1.5)}},
card:{ms:900,at:.4,draw:p=>{const q=E.out(cl(p,0,.6));return`<g transform="translate(118 ${f(L(80,33,q))}) rotate(${f(L(-40,-10,q))})"><rect x="-13" y="-19" width="26" height="38" rx="3" fill="#FF3B30" stroke="none"/></g>`}},
plain:{ms:1200,at:.5,draw:(p,k)=>ball(k,118,33,E.out(p)*TAU,0,1.15)}};
/** Which drawing a sport's ball is. */
export const KIND={football:'football',baseball:'baseball',basketball:'basketball',hockey:'hockey',soccer:'soccer',volleyball:'volleyball',lacrosse:'lacrosse'};
/** A ball's drawing, `turn` turns round from how it rests. */
export const ballArt=(k,turn=0)=>D[k](REST[k]+turn*TAU);
/** A ball as a picture for a page: '' for a sport without one. */
export const ballSvg=(k,cls='',label='')=>D[k]?`<svg class="sc-art${cls?` ${cls}`:''}" viewBox="0 0 24 24"${label?` role="img" aria-label="${label}"`:' aria-hidden="true"'}>${ballArt(k)}</svg>`:'';
/** The moments: {ms: how long, at: when the score changes (0 to 1), draw(p, ball)}. */
export const SCENES=SC;
export const easeOut=E.out;

// Fireworks either side of the middle's word, in a box 340 by 70 (the word has the middle of it). Each shell: when it leaves
// (ms), where it bursts, how big, which of the show's colors, how many streaks. A shell climbs, bursts, and its sparks fall and
// flicker out.
const UP=420,LIFE=1250,SHOW={
half:{ms:3600,shells:[[250,36,24,24,0,12],[480,304,22,24,1,12],[950,56,36,16,1,10],[1130,284,36,16,0,10],[1550,28,22,20,2,11],[1680,312,24,20,2,11],[2050,42,26,24,0,13],[2050,298,26,24,1,13]]},
win:{ms:3300,shells:[[120,30,24,23,2,13],[250,312,22,24,0,13],[740,36,38,19,0,11],[880,304,38,19,2,11],[1300,24,26,20,2,12],[1420,317,24,21,0,12],[1650,31,26,24,0,14],[1650,309,26,24,2,14]]}};
const shell=(t,[t0,x,y,r,c,n],cols,i)=>{const u=(t-t0)/UP,col=cols[c];if(u<0)return'';
 if(u<1){const yy=72-(72-y)*E.out(u);return`<path stroke="#fff" opacity="${f(.85-.4*u)}" stroke-width="1.6" d="M${f(x)} ${f(yy)}V${f(Math.min(74,yy+11*(1-u)+2))}"/>`}
 const q=(t-t0-UP)/LIFE;if(q>=1)return'';const out=p=>1-(1-p)**3,fade=(1-cl(q,.6,1))**1.5,p0=Math.max(0,q-.2),fl=1-cl(q,0,.16);let d='';
 for(let k=0;k<n;k++){const a=k/n*TAU+i*.7,s=r*(k%2?1:.72),at=(o,p)=>f(x+Math.cos(a)*s*o)+' '+f(y+Math.sin(a)*s*o*.92+13*p*p),tw=q>.5&&Math.sin(q*60+k*2.4)<-.2?.35:1;
  d+=`<path stroke="${col}" stroke-width="${f(2.5-1.1*q)}" opacity="${f(fade*tw)}" d="M${at(out(Math.max(0,q-.2-.06*q)),p0)}L${at(out(q),q)}"/>`}
 return(fl>0?`<circle cx="${x}" cy="${y}" r="${f(2+7*(1-fl))}" fill="#fff" stroke="none" opacity="${f(fl*.9)}"/>`:'')+d};
/** The fireworks at `t` ms: 'half' (halftime, the two teams' colors) or 'win' (a celebration); `cols`: three colors. */
export const FIREWORKS=SHOW;
export const fireworks=(show,t,cols)=>SHOW[show].shells.map((s,i)=>shell(t,s,cols,i)).join('');
/** The wave: how high (0 to 1) letter `k` stands at `t` ms after its word begins to land, and how far it has landed. The
 *  letters land one after another, then a wave runs along them, twice. */
export const waveAt=(t,k)=>{const a=cl((t-k*38)/300,0,1);let up=0;for(const at of[620,1500]){const u=(t-at-k*62)/380;if(u>0&&u<1)up=Math.max(up,Math.sin(u*Math.PI))}return{land:1-(1-a)**3,over:a>0&&a<1?Math.sin(a*Math.PI):0,up}};
