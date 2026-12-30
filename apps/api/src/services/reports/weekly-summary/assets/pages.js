const PD=window.weeklyPageData;
const D=PD.self,COV=PD.coverage,I=PD.daily,RES=PD.resourceNames,T=PD.thresholds,LAY=PD.layout,LB=PD.labels,TH=T.cpk;
const parts=D.parts,root=document.getElementById('root');
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const tp=v=>`${+(v*100).toFixed(1)}%`;
const enough=p=>p.sampleCount>=T.few&&p.worstCpk!=null;
const color=p=>!enough(p)?'var(--none)':p.worstCpk>=TH?'var(--ok)':p.worstCpk>=T.almost?'var(--warn)':'var(--ng)';
const pct=v=>(v*100).toFixed(1)+'%';
const gapNg=v=>v>T.gap+1e-9;
const total=p=>p.items.reduce((a,i)=>a+i.pts.length,0);
const low=p=>enough(p)&&p.worstCpk<T.almost?[...p.items].filter(i=>i.cpk!=null).sort((a,b)=>a.cpk-b.cpk)[0]:null;
const cause=it=>diag(it)[0].split('・寸法')[0].replace(/\(.*/,'');
const nm=l=>/[!-~①-⑳㉑-㉟]$/.test(l)?l+' ':l;
const why1=it=>{const c=cause(it);return c==='公差の登録を確認'?`${nm(it.label)}の公差の登録を確認`:c==='中心がずれている'?`${nm(it.label)}の中心がずれている`:c.startsWith('平均が')?`${nm(it.label)}の${c.slice(0,5)}を超え${c.includes('・')?'、ばらつきも大きい':'ている'}`:c.endsWith('寄っている')?`${nm(it.label)}が${c}`:c.includes('・')?`${nm(it.label)}が${c.slice(0,2)}寄りで、ばらつきも大きい`:`${nm(it.label)}の${c}`};
const regs=p=>p.items.filter(i=>i.far);
const low2=p=>{const l=low(p);return l&&l.far?[...p.items].filter(i=>i.cpk!=null&&i.cpk<T.almost&&i.pts.length>=T.few&&!i.far).sort((a,b)=>a.cpk-b.cpk)[0]:null};
const regTxt=p=>regs(p).length?`${nm(regs(p).map(i=>i.label).join('・'))}の公差の登録を確認`:'';
const full=p=>p.verdict==='restore'&&!p.target;
const dstate=p=>p.checks.drift==='ng'?'ng':p.items.length&&p.items.every(i=>i.shift!=null)?'ok':'hold';
const cpkTxt=v=>v==null?'—':v.toFixed(2);
function shortWhy(p){
  if(p.verdict==='reduce')return '検査を減らす条件をすべて満たしている';
  const gi=p.items.filter(i=>i.gap!=null).sort((a,b)=>b.gap-a.gap)[0], c=p.checks;
  if(p.verdict==='restore'){
    const lo=low(p), w=[p.oot?`公差外が${p.oot}件`:'',p.nonconf?`不適合が${p.nonconf}件`:''].filter(Boolean).join('、');
    const q=w?`直近${D.periodDays}日に${w}出た`:'', l2=low2(p),k=l2?`${why1(l2)}。${regTxt(p)}`:lo?why1(lo):regTxt(p);
    return [q,k,full(p)?'すでに全数なので増やせない':''].filter(Boolean).join('。');
  }
  if(c.sample==='hold')return `${c.gap==='ng'&&gi?`${nm(gi.label)}の作業者と検査員の差が${pct(gi.gap)}。`:''}測定が1か所あたり${p.sampleCount}個しかない(判断には${p.minSample}個必要)`;
  if(c.cpk!=='ok')return p.worstItem==null||p.worstCpk==null?'Cpk を計算できない':`${p.worstItem}のばらつきが大きく、Cpk が${TH}に届かない`;
  if(c.gap==='ng'&&gi)return `${gi.label}で、作業者と検査員の測定値が公差幅の${pct(gi.gap)}ずれている(${tp(T.gap)}以下が条件)`;
  if(c.drift==='ng'&&dworst(p)){const w=dworst(p);return `${w[0].label}の寸法が安定していない(最近の平均が公差幅の${pct(w[1])}動いた。${tp(T.drift)}未満が条件)`}
  if(c.streak==='hold')return `続けて合格したロットが${p.streak}回(${p.needStreak}回必要)`;
  return '';
}
const dworst=p=>p.items.map(i=>[i,i.shift]).filter(x=>x[1]!=null).sort((a,b)=>b[1]-a[1])[0];
const freq=p=>p.verdict==='reduce'?['減らすべき','var(--ok)']:p.verdict==='restore'&&p.target?['増やすべき','var(--ng)',p.target]:p.verdict==='unjudgeable'?['判定できない','var(--sub)']:['現状維持','var(--ink)'];
function num(v,dp){return v==null?'—':(+v).toFixed(dp)}
function tolTxt(it){
  const dp=it.dp??3;
  if(it.oneSided)return `${it.hi==null?'—':String(+(+it.hi).toFixed(dp))} 以下`;
  const f=v=>String(+(+v).toFixed(dp));
  return `${f(it.lo)} 〜 ${f(it.hi)}`;
}
function icol(it){return it.cpk==null||it.pts.length<T.few?'var(--none)':it.cpk>=TH?'var(--ok)':it.cpk>=T.almost?'var(--warn)':'var(--ng)'}
function diag(it){const s=it;
  if(s.far)return ['公差の登録を確認','var(--ng)'];
  if(s.n<T.few)return ['測定がまだ少ない','var(--sub)'];
  if(!s.sd)return ['値がすべて同じ・記録を確認','var(--warn)'];
  if(it.cpk>=TH){const w=[it.drift?'寸法が安定していない':'',gapNg(it.gap)?'検査員との差が大きい':''].filter(Boolean);return w.length?['Cpkは十分・'+w.join('・'),'var(--warn)']:['十分','var(--ok)']}
  const out=[];
  if(s.cp!=null&&s.cp>=TH)out.push(`中心がずれている(合わせれば ${cpkTxt(s.cp)})`);
  else{const k=(s.mean-(it.lo+it.hi)/2)/(it.hi-it.lo)*2;const lean=it.oneSided?k>=.25:Math.abs(k)>=.25;if(lean)out.push(k>1?'平均が上限を超えている':k<-1?'平均が下限を下回っている':k>0?'上限に寄っている':'下限に寄っている');if(!(it.oneSided&&lean&&it.hi/6/s.sd>=TH))out.push('ばらつきが大きい')}
  if(it.drift)out.push('寸法が安定していない');
  return [out.join('・'),'var(--ng)'];
}
function scale(it,H,padT,padB){
  const w=it.hi-it.lo, v=it.pts.map(x=>x.v);
  let y0,y1,lim0,lim1;
  if(it.oneSided){y0=0;y1=it.hi*1.4;lim0=0;lim1=it.hi*3}
  else{y0=it.lo-w*.35;y1=it.hi+w*.35;lim0=it.lo-w*1.5;lim1=it.hi+w*1.5}
  const outN=v.filter(x=>x<lim0||x>lim1).length;
  if(outN>Math.max(3,v.length*.2)){lim0=-Infinity;lim1=Infinity}
  for(const x of v){if(x<y0&&x>=lim0)y0=x-w*.06;if(x>y1&&x<=lim1)y1=x+w*.06}
  if(!(y1>y0)){y0-=1;y1+=1}
  const Y=x=>padT+(1-(Math.max(y0,Math.min(x,y1))-y0)/(y1-y0))*(H-padT-padB);
  return {y0,y1,Y,off:x=>x<y0?-1:x>y1?1:0};
}
function runChart(it,p,H,last){const tiny=H<34;
  const W=(R=>R<54?295:R<76?363:465)(H),padT=tiny?2:4,padB=tiny?1:11,pts=it.pts,n=pts.length,sc=scale(it,H,padT,padB),Y=sc.Y;
  const step=(W-6)/Math.max(n,1),X=i=>3+(i+.5)*step;
  let s=`<svg width="100%" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px;display:block;overflow:visible">`;
  // ロットの帯(今週は青)
  let i=0,alt=0;
  while(i<n){let j=i;while(j+1<n&&pts[j+1].lot===pts[i].lot)j++;
    const lot=p.lotList[pts[i].lot];
    const fill=(alt++%2?'#f7f8fa':'#ffffff');
    s+=`<rect x="${X(i)-step/2}" y="${padT}" width="${(j-i+1)*step}" height="${H-padT-padB}" fill="${fill}"/>`;
    i=j+1;}
  // 公差
  const lines=it.oneSided?[it.hi]:[it.lo,it.hi];
  for(const t of lines)s+=`<line x1="0" x2="${W}" y1="${Y(t)}" y2="${Y(t)}" stroke="#5b616a" stroke-width="1" stroke-dasharray="5 3"/>`;
  if(it.oneSided)s+=`<line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="#c9ced4"/>`;
  else if(it.nom!=null&&it.nom>it.lo&&it.nom<it.hi)s+=`<line x1="0" x2="${W}" y1="${Y(it.nom)}" y2="${Y(it.nom)}" stroke="#c9ced4"/>`;
  // 点
  const r=n>60?1.5:n>25?2:2.6;
  if(n>1)s+=`<polyline points="${pts.map((q,k)=>`${X(k)},${Y(q.v)}`).join(' ')}" fill="none" stroke="#b9bfc6" stroke-width=".8"/>`;
  const offs=[];
  pts.forEach((q,k)=>{const o=sc.off(q.v),out=q.v<it.lo||q.v>it.hi,x=X(k),y=Y(q.v);
    if(o){offs.push([x,y,o,q.v]);s+=`<path d="M${x-3.5},${o<0?y-4:y+4} L${x+3.5},${o<0?y-4:y+4} L${x},${o<0?y+1:y-1}Z" fill="var(--ng)"/>`}
    else s+=`<circle cx="${x}" cy="${y}" r="${out?r+.8:r}" fill="${out?'var(--ng)':'#2f353d'}"/>`;});
  if(offs.length<=3)offs.forEach(([x,y,o,v])=>{s+=`<text x="${Math.min(x+6,W-40)}" y="${o<0?y+7:y+4}" font-size="9" fill="var(--ng)">${num(v,it.dp??3)}</text>`});
  // 月の目盛り
  let prevM=null;
  pts.forEach((q,k)=>{const m=new Date(Date.parse(p.lotList[q.lot].at)+324e5).getUTCMonth()+1;if(m!==prevM&&(!tiny||last)){s+=`<text x="${X(k)-step/2+1}" y="${tiny?H+18:H-1.5}" font-size="8.5" fill="#8a9099">${m}月</text>`;prevM=m}});
  return s+'</svg>';
}
function verdictTxt(p){
  return {reduce:['検査を減らせる','var(--ok)'],almost:['あと少し','var(--warn)'],keep:['今のまま','var(--ink)'],
    restore:[p.target?`検査を戻す(→${p.target})`:'全数のまま','var(--ng)'],unjudgeable:['判定できない','var(--sub)']}[p.verdict]??[p.verdict,'var(--ink)'];
}
function checkCells(p){
  const items=p.items;
  const gapItem=items.filter(i=>i.gap!=null).sort((a,b)=>b.gap-a.gap)[0];
  const MK={ok:'<svg viewBox="0 0 16 16"><path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',ng:'<svg viewBox="0 0 16 16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',hold:'<svg viewBox="0 0 16 16"><path d="M8 2.5l6 11H2z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>'};
  const S={ok:['✓','var(--ok)'],hold:['△','var(--warn)'],ng:['×','var(--ng)']};
  const c=(k,t,v,need)=>{const st=k==='drift'?dstate(p):k==='cpk'&&low(p)?'ng':p.checks[k];const [m,col]=S[st]??['','var(--sub)'];return `<div class="ck"><div class="t">${t}</div><div class="v" style="color:${col}">${MK[st]??''}<span>${v}</span></div><div class="n">${need}</div></div>`};
  return {gapItem,html:`<div class="checks">
${c('sample','1か所の測定数',`${p.sampleCount}個`,`${p.minSample}個以上`)}
${c('cpk','いちばん低い Cpk',enough(p)?cpkTxt(p.worstCpk):'—',`${TH} 以上`)}
${c('streak','続けて合格',`${p.streak}ロット`,`${p.needStreak}ロット以上`)}
${(()=>{const w=dworst(p);return c('drift','寸法の安定',w&&dstate(p)!=='hold'?pct(w[1]):'—',`動きが公差幅の${tp(T.drift)}未満`)})()}
${c('gap','作業者と検査員の差',gapItem?pct(gapItem.gap):'—',`公差幅の${tp(T.gap)}以下`)}
${c('quality','公差外・不適合',`${p.oot}件・${p.nonconf||0}件`,'どちらも0件')}
</div>`};
}
function conclusion(p,gapItem){
  if(p.verdict==='reduce')return '条件をすべて満たしています。';
  const main=[],rest=[],lo=low(p),inc=p.verdict==='restore'&&p.target;
  if(p.checks.quality==='ng')main.push([p.oot?`公差外 ${p.oot}件`:'',p.nonconf?`不適合 ${p.nonconf}件`:''].filter(Boolean).join('・'));
  if(lo)main.push(`${nm(lo.label)}の Cpk ${cpkTxt(lo.cpk)}(${cause(lo)})`);
  if(low2(p)){const l=low2(p);main.push(`${nm(l.label)}の Cpk ${cpkTxt(l.cpk)}(${cause(l)})`)}
  else if(!lo&&regs(p).length)main.push(regTxt(p));
  if(!lo&&p.checks.cpk==='hold'&&p.checks.sample==='ok')main.push(p.worstItem==null||p.worstCpk==null?'Cpk を計算できない':`${nm(p.worstItem)}の Cpk ${cpkTxt(p.worstCpk)}`);
  {const w=p.checks.drift==='ng'&&dworst(p);if(w)rest.push(`${nm(w[0].label)}の寸法が安定していない(${pct(w[1])}動いた)`)}
  if(p.checks.gap==='ng'&&gapItem)rest.push(`${nm(gapItem.label)}の作業者と検査員の差 ${pct(gapItem.gap)}`);
  if(p.checks.sample==='hold')rest.push(`測定数が1⁠か⁠所 ${p.sampleCount}個(${p.minSample}個必要)`);
  if(p.checks.streak==='hold')rest.push(`続けて合格が ${p.streak}ロット(${p.needStreak}ロット必要)`);
  if(!main.length&&!rest.length)return full(p)?'すでに全数なので増やせない。':'';
  if(inc&&main.length)return `増やすべき理由は ${main.join('、')}。${rest.length?`ほかに ${rest.join('、')}。`:''}`;
  const all=[...main,...rest].join('、');
  if(inc)return `増やすべき理由は ${all}。`;
  if(p.level==='1件')return `現在の1件が最も少ない頻度。満たしていない条件は ${all}。`;
  return `${full(p)?'すでに全数なので増やせない。':''}${p.checks.cpk==='ok'?'Cpk は届いています。残りは':'減らせない理由は'} ${all}。`;
}
/* ---------- ページの組み立て ---------- */
const FOOT='\u0002',PP=i=>`\u0001${i}\u0001`;
const fillFoot=(h,t='')=>h.replaceAll(FOOT,t);
const fillPP=(h,f)=>h.replace(/\u0001(\d+)\u0001/g,(_,i)=>f(+i));
const foot=per=>`<div class="foot"><span></span><b class="fper">${esc(per)}</b><span>${FOOT}</span></div>`;
const measure=html=>{root.innerHTML=fillFoot(fillPP(html,()=>'00'));return root.firstElementChild};
/* 中身を置ける下の端。フッターの手前(-4px)と、ページ下の余白の上端の、高いほう */
const bottomLimit=s=>Math.min(s.querySelector('.foot').getBoundingClientRect().top-4,s.getBoundingClientRect().bottom-parseFloat(getComputedStyle(s).paddingBottom));
/* 項目を上から詰め、置ける下の端からあふれる最初の項目で次のページに送る。見出しだけがページ末に残らない。join はページに載せる項目から中身を作る */
function flow(items,wrap,host,join=xs=>xs.map(x=>x.html).join('')){
  const out=[];let s=0;
  while(!out.length||s<items.length){
    const rest=items.slice(s),k=out.length,rep=rest.length&&!rest[0].h&&rest[0].head?rest[0].head:'';
    let cut=rest.length;
    if(rest.length){
      const sec=measure(wrap(k,rep+join(rest.map((x,i)=>({...x,html:x.html.replace(/^<(\w+)/,`<$1 data-fi="${i}"`)})))));
      const lim=bottomLimit(sec),cont=host(sec);
      for(let i=0;i<rest.length;i++)if(cont.querySelector(`[data-fi="${i}"]`).getBoundingClientRect().bottom>lim){cut=i;break}
      if(cut<rest.length){cut=Math.max(cut,1);while(cut>1&&rest[cut-1].h)cut--;if(cut===1&&rest[0].h&&rest.length>1)cut=2}
    }
    out.push(wrap(k,rep+join(rest.slice(0,cut))));s+=cut;
  }
  return out;
}
const pages=[];
const add=(html,key,per,extra)=>pages.push({html,key,per,...extra});

/* 自主検査サマリー */
const SUM_SUB=`<div class="sub" style="white-space:nowrap">左の数字は Cpk(測定箇所のうち最も低い値)。${TH} 以上で、他の条件も満たせば検査頻度を減らせる<br>— は1か所の測定が ${T.few}個未満で、Cpk をまだ計算できないもの</div>`;
const GN={'増やすべき':'検査頻度を増やすべき','現状維持':'検査頻度は現状維持','判定できない':'検査頻度は判定できない','減らすべき':'検査頻度を減らすべき'};
const sumItems=all=>['増やすべき','現状維持','判定できない','減らすべき'].flatMap(gn=>{
  const ps=all.filter(x=>freq(x[0])[0]===gn);if(!ps.length)return [];const gc=freq(ps[0][0])[1];
  const head=`<div class="g2" style="border-color:${gc}"><b style="color:${gc}">${GN[gn]}</b><span>${ps.length}件</span></div>`;
  return [{html:head,h:true},...ps.map(([p,i])=>({head,html:`<div class="r2">
<div class="c2"><b style="color:${color(p)}">${enough(p)?cpkTxt(p.worstCpk):'—'}</b></div>
<div class="m2"><div class="n2">${esc(p.name)}</div><div class="i2 b2">${esc(p.fhincd)}<br>${esc(p.machine)}</div></div>
<div class="w2" style="color:${p.verdict==='reduce'?'var(--ok)':'var(--ink)'}"><i class="lb">理由</i>${esc(shortWhy(p))}</div>
<div class="f2"><div class="fv"><i class="lb">頻度</i>現在:${esc(p.level)}${freq(p)[2]?` → ${esc(freq(p)[2])}`:''}</div>
<div class="s2"><i class="lb"></i>直近${D.periodDays}日 総測定数 ${total(p)}個</div><div class="s2"><i class="lb"></i>${esc(p.process)} ${esc(RES[p.resourceCd]??p.resourceCd)}</div></div>
<div class="pg">${PP(i)}</div></div>`}))];
});
/* 切削と研削でページを分ける */
const PROCS=['切削','研削'],procOf=p=>PROCS.includes(p.process)?p.process:p.process||'';
[...PROCS,...new Set(parts.map(procOf).filter(x=>!PROCS.includes(x)))].forEach(proc=>{const all=parts.map((p,i)=>[p,i]).filter(x=>procOf(x[0])===proc);if(!all.length)return;
flow(sumItems(all),(k,inner)=>`<section class="page">
<h1>自主検査サマリー${proc?` ${esc(proc)}`:''}</h1>
${k?'':SUM_SUB}
${inner}
${foot(LB.selfPeriod)}
</section>`,s=>s).forEach((h,k)=>add(h,k?null:`自主検査サマリー${proc?` ${proc}`:''}`,LB.selfPeriod));
});

/* 機種別自主検査マップ */
const mapLegend = [
  ['done','検査済み'], ['miss','加工済み・未検査'], ['nd','検査図面なし'], ['todo','加工前']
];

// 短辺に沿って、最も細長い区画の縦横比が改善する間だけ同じ列に加える。
function squarify(items, x, y, w, h) {
  const sorted = [...items].sort((a,b)=>b.total-a.total);
  const scale = w*h / sorted.reduce((sum,item)=>sum+item.total,0);
  const boxes = [];
  let start = 0;
  while (start < sorted.length) {
    const side = Math.min(w,h);
    const largest = sorted[start].total*scale;
    let end = start, sum = 0, best = Infinity;
    while (end < sorted.length) {
      const smallest = sorted[end].total*scale;
      const thickness = (sum+smallest)/side;
      const worst = Math.max(largest/thickness**2, thickness**2/smallest);
      if (worst > best) break;
      best = worst;
      sum += smallest;
      end++;
    }
    const vertical = w >= h, thickness = sum/side;
    let offset = 0;
    for (; start < end; start++) {
      const item = sorted[start], length = item.total*scale/thickness;
      // 元の集計値と座標を分離する。
      boxes.push(vertical
        ? {item,x,y:y+offset,w:thickness,h:length}
        : {item,x:x+offset,y,w:length,h:thickness});
      offset += length;
    }
    if (vertical) { x += thickness; w -= thickness; }
    else { y += thickness; h -= thickness; }
  }
  return boxes;
}

function areaLabel({item,x,y,w,h}) {
  if (w < 14 || h < 20) return '';
  const name = item.name.normalize('NFKC').replace(/\s+/g,' ').trim();
  const choices = [[name]];
  const split = name.search(/[ (]/);
  if (split > 0) choices.push([name.slice(0,split),name.slice(split).trim()]);
  const chars = [...name], mid = Math.ceil(chars.length/2);
  if (chars.length > 3) choices.push([chars.slice(0,mid).join(''),chars.slice(mid).join('')]);
  if (item.code) choices.push([item.code.normalize('NFKC').trim()]); // 名前が入らないときは部品番号だけ
  const size = Math.min(26,Math.max(10,Math.sqrt(w*h)/6));
  return `<g class="area" transform="translate(${x+w/2} ${y+h/2})" data-width="${w-2}" data-height="${h-4}" font-size="${size}">`+
    choices.map(lines=>`<g>${lines.map((line,i)=>`<text y="${i*1.1}em">${esc(line)}</text>`).join('')}
      <text y="${lines.length*1.1*size}" font-size="82%">${item.total}</text></g>`).join('')+'</g>';
}

// マスの刻みは図(機械ごと・部品ごと)で1つ。区画は整数のマス目に置き、区画の間は空きマス1つ、機種の枠の間は空きマス2つにする。
const MAP_W = 688, MAP_H = 430;

// 枠の中の区画は同じ列数 c の塊にそろえ、左上から段に並べる(区画の左端が縦にそろう)。
// 各区画は (c+1) 列 × (行数+1) 行の場所を取る(+1 が区画の間の空き)。段の高さはその段で一番高い区画に合わせる。
// 収まる c のうち、使う範囲が一番小さいものを選ぶ。収まらなければ null。
function gridFlow(items, W, H) {
  const sorted = [...items].sort((a,b)=>b.total-a.total);
  const fits = [];
  for (let c = 1; c < W; c++) {
    const perRow = Math.min(sorted.length,Math.floor(W/(c+1)));
    let height = 0;
    for (let i = 0; i < sorted.length; i += perRow) height += Math.ceil(sorted[i].total/c)+1;
    if (height <= H) fits.push({c,perRow,used:perRow*(c+1)*height});
  }
  if (!fits.length) return null;
  // 使う範囲がほぼ同じなら、一番大きい区画が正方形に近い塊を選ぶ(名前が入りやすい)。
  const least = Math.min(...fits.map(f=>f.used)), top = sorted[0].total;
  const square = ({c})=>{ const r = Math.ceil(top/c); return Math.max(c/r,r/c); };
  const best = fits.filter(f=>f.used <= least*1.1).reduce((a,b)=>square(b) < square(a) ? b : a);
  const {c,perRow} = best, boxes = [];
  let y = 0;
  for (let i = 0; i < sorted.length; i += perRow) {
    sorted.slice(i,i+perRow).forEach((item,k)=>boxes.push({item,gx:k*(c+1),gy:y,cols:c,rows:Math.ceil(item.total/c)}));
    y += Math.ceil(sorted[i].total/c)+1;
  }
  boxes.used = best.used;
  return boxes;
}

// 枠の大きさは見積もりから始め、収まらない枠は広げ、余る枠は使った分まで縮めて数回やり直す。
function layoutMap(groups, key, pitch, GH = Math.floor(MAP_H/pitch)) {
  const GW = Math.floor(MAP_W/pitch), head = Math.ceil(19/pitch);
  const weights = groups.map(group=>{
    const inner = group[key].reduce((sum,{total})=>{
      const cols = Math.ceil(Math.sqrt(total));
      return sum+(cols+1)*(Math.ceil(total/cols)+1);
    },0);
    return (Math.sqrt(inner)+1)*(Math.sqrt(inner)+head);
  });
  for (let round = 0; round < 8; round++) {
    const frames = [];
    let ok = true;
    for (const {item,x,y,w,h} of squarify(groups.map((group,index)=>({group,index,total:weights[index]})),0,0,GW,GH)) {
      const x0 = Math.round(x), y0 = Math.round(y), x1 = Math.round(x+w), y1 = Math.round(y+h);
      const showHead = (x1-x0-2)*pitch > 60 && y1-y0-head > 3;
      const top = showHead ? head : 1, W = x1-x0-1, H = y1-y0-top;
      const areas = W > 1 && H > 1 ? gridFlow(item.group[key],W,H) : null;
      if (!areas) { ok = false; weights[item.index] *= 1.25; continue; }
      weights[item.index] *= Math.max(0.5,(areas.used+(x1-x0)*(y1-y0)-W*H)/((x1-x0)*(y1-y0)));
      frames.push({group:item.group,x0,y0,x1,y1,showHead,areas:areas.map(a=>({...a,gx:x0+1+a.gx,gy:y0+top+a.gy}))});
    }
    if (ok) return {GW,GH,frames};
  }
  return null;
}

// 図ごとに、全部の枠が収まる最大の刻みを探す(マスは最大 MAP_PITCH)。最大の刻みで余るときは、図の高さを収まる所まで詰める。
const MAP_PITCH = 22;
function fitMap(groups, key) {
  const cells = groups.reduce((sum,{total})=>sum+total,0);
  for (let pitch = Math.min(MAP_PITCH,Math.sqrt(MAP_W*MAP_H/cells)); pitch > 1; pitch *= 0.97) {
    let layout = layoutMap(groups,key,pitch);
    if (!layout) continue;
    const heads = layout.frames.filter(f=>f.showHead).length;
    for (let rows = layout.GH-1; rows > 2; rows--) {
      const shorter = layoutMap(groups,key,pitch,rows);
      if (!shorter || shorter.frames.filter(f=>f.showHead).length < heads) break;
      layout = shorter;
    }
    return {...layout,pitch};
  }
  return null;
}

function drawMap(layout) {
  if (!layout) return '';
  const {GW,GH,frames,pitch} = layout;
  const ox = (MAP_W-GW*pitch)/2, oy = 0, size = pitch*0.82, nudge = (pitch-size)/2;
  const px = n=>n.toFixed(1);
  const height = Math.min(MAP_H,Math.ceil(GH*pitch));
  let svg = `<svg viewBox="0 0 ${MAP_W} ${height}" style="height:${height}px">`, labels = '';
  for (const {group,x0,y0,x1,y1,showHead,areas} of frames) {
    svg += `<rect class="frame" x="${px(ox+(x0+.25)*pitch)}" y="${px(oy+(y0+.25)*pitch)}" width="${px((x1-x0-.5)*pitch)}" height="${px((y1-y0-.5)*pitch)}" rx="3"/>`;
    if (showHead) {
      svg += `<text class="model" x="${px(ox+(x0+1)*pitch+nudge)}" y="${px(oy+(y0+.25)*pitch+14)}" data-width="${px((x1-x0-2)*pitch)}">${esc(group.name)} ${group.total.toLocaleString('ja-JP')}工程</text>`;
    }
    for (const {item,gx,gy,cols,rows} of areas) {
      let i = 0;
      for (const [state] of mapLegend) {
        for (let n=0; n<item.counts[state]; n++,i++) {
          svg += `<rect x="${px(ox+(gx+i%cols)*pitch+nudge)}" y="${px(oy+(gy+Math.floor(i/cols))*pitch+nudge)}" width="${px(size)}" height="${px(size)}" fill="var(--${state})"/>`;
        }
      }
      labels += areaLabel({item,x:ox+(gx-.4)*pitch,y:oy+gy*pitch,w:(cols+.8)*pitch,h:rows*pitch}); // 名前は塊の左右の空きに少しかかってよい
    }
  }
  return svg+labels+'</svg>';
}

// 名前の縁取りは、濃い字の写しを周りに16個ずらして下に重ねて描く(ずらす幅 1.5 は元の縁の太さ 3px の半分)。
// stroke の縁は、字の大きさと縁の太さの組ごとに別の字体として PDF に入り、PDF が数 MB 大きくなるため。
function addOutline(lines) {
  const texts = [...lines.children], outline = document.createElementNS('http://www.w3.org/2000/svg','g');
  outline.setAttribute('class','outline');
  for (let i = 0; i < 16; i++) {
    const a = 2*Math.PI*i/16, move = `translate(${(1.5*Math.cos(a)).toFixed(3)} ${(1.5*Math.sin(a)).toFixed(3)})`;
    for (const text of texts) {
      const copy = text.cloneNode(true);
      copy.setAttribute('transform',move);
      outline.append(copy);
    }
  }
  lines.prepend(outline);
}

// 太字の実寸で改行候補を選ぶ。工程数も含めて収め、8px 未満になる名前は省く。
function fitMapLabels() {
  for (const label of root.querySelectorAll('.covmap .area')) {
    const fontSize = +label.getAttribute('font-size');
    let best = null;
    for (const lines of label.children) {
      const box = lines.getBBox();
      const scale = Math.min(1,label.dataset.width/box.width,label.dataset.height/box.height);
      if (scale*fontSize < 8) continue;
      if (!best || scale > best.scale*1.15) {
        best = {lines,box,scale};
      }
    }
    if (!best) { label.remove(); continue; }
    const {lines,box,scale} = best;
    label.replaceChildren(lines);
    lines.setAttribute('transform',`scale(${scale}) translate(${-box.x-box.width/2} ${-box.y-box.height/2})`);
    addOutline(lines);
  }
  for (const label of root.querySelectorAll('.covmap .model')) {
    const limit = +label.dataset.width;
    if (label.getComputedTextLength() > limit) label.textContent = label.textContent.replace(/ [\d,]+工程$/,'');
    const size = Math.min(13,13*limit/label.getComputedTextLength());
    if (size < 8) label.remove();
    else label.style.fontSize = size+'px';
  }
}

for (const {category,groups,serials,total,counts} of PD.maps) {
  const title = '機種別自主検査マップ', period = `${LB.asOf} 時点`;
  const legend = mapLegend.map(([state,name])=>
    `<span><i style="background:var(--${state})"></i>${name}<b>${Math.round(counts[state]*100/total)}%</b></span>`).join('');
  add(`<section class="page covmap"><h1>${title}</h1>
    <div class="sub">${category} ${groups.length}機種・製番${serials}台 計${total.toLocaleString('ja-JP')}工程/1マス=1工程</div>
    <div class="legend">${legend}</div>
    <div class="ch">機械ごと</div>${drawMap(fitMap(groups,'resources'))}
    <div class="ch">部品ごと</div>${drawMap(fitMap(groups,'parts'))}
    ${foot(period)}</section>`,title,period,{l2:{a:category,b:'',c:''}});
}

/* 機種別自主検査状況 */
function covPage(L){
  const mc=COV.machines[L.machine],cols=mc.cols.slice(L.cols.start,L.cols.end),rows=mc.rows.slice(L.rows.start,L.rows.end).map(r=>({s:r.s,cells:r.cells.slice(L.cols.start,L.cols.end)}));
  const key=i=>cols[i].nm+cols[i].h, g=i=>i>0&&key(i)!==key(i-1)?' g':'', sp=i=>g(i)?'<td class="sp"></td>':'';
  const has=s=>rows.some(r=>r.cells.some(c=>c===s));
  const mk=c=>`<i class="q q-${/^[a-z]+$/.test(c)?c:'none'}"></i>`;
  const rh=Math.min(12.5,183/Math.max(rows.length,1));
  const head=`<tr class="dr"><th>検査図面</th>${cols.map((c,i)=>`${sp(i)}<th class="${g(i).trim()}${c.dr?'':' no'}">${c.dr?'有':'無'}</th>`).join('')}</tr>
<tr><th class="pg"></th>${cols.map((c,i)=>`${sp(i)}<th class="pg${g(i)}"><div class="vn">${esc(c.pg)}</div></th>`).join('')}</tr>
<tr class="nm"><th></th>${cols.map((c,i)=>i>0&&key(i-1)===key(i)?'':`${sp(i)}<th colspan="${cols.filter((_,j)=>key(j)===key(i)).length}" class="${g(i).trim()}"><div class="vn">${esc(c.nm)}${c.h?`<small> ${esc(c.h.slice(-4))}</small>`:''}</div></th>`).join('')}</tr>`;
  const body=rows.map(r=>`<tr class="b"><td class="s">${esc(r.s)}</td>${r.cells.map((c,i)=>`${sp(i)}<td class="c${g(i)}">${mk(c)}</td>`).join('')}</tr>`).join('');
  const LG=[['done','検査済み'],['wip','検査中'],['miss','加工済み・未検査'],['missm','加工済み(手動)・未検査'],['todo','加工前'],['nd','検査図面なし・加工済み'],['nt','検査図面なし・加工前'],['before','検査図面登録前に加工'],['none','この製番に無い工程']];
  return `<section class="page cov">
<h1>機種別自主検査状況</h1>
<div class="legend lg">${LG.filter(x=>has(x[0])).map(x=>`<span>${mk(x[0])}${x[1]}</span>`).join('')}</div>
<div class="ch">${esc(mc.m)}</div><table class="cm rc nw" style="--rh:${rh}mm"><colgroup><col style="width:17mm">${cols.map((_,i)=>(g(i)?'<col style="width:1.7mm">':'')+'<col>').join('')}</colgroup>${body}${head}</table>
${foot(`${LB.asOf} 時点`)}</section>`;
}
LAY.coverage.forEach((L,i)=>add(covPage(L),'機種別自主検査状況',`${LB.asOf} 時点`,{l2:i&&LAY.coverage[i-1].machine===L.machine?null:{a:COV.machines[L.machine].m,b:'',c:''}}));

/* 詳細ページ(測定箇所の行の高さは、見出しの下端を測ってから決める) */
function detail(p,L,ci,cn,h){
  const all=p.items,items=all.slice(L.items.start,L.items.end),first=L.items.start===0,rowH=h;
  const [vt,vc]=verdictTxt(p);
  const {gapItem,html}=checkCells(p);
  const title=`${esc(p.name)}<span class="pr">${esc(p.process)} ${esc(RES[p.resourceCd]??p.resourceCd)}</span>${cn>1?` (${ci+1}/${cn})`:''}`;
  const head=first?`<div class="dh"><div><h1>${title}</h1>
<div class="sub">${esc(p.fhincd)} ・ ${esc(p.machine)}</div>
<div class="sub">${p.lotList.length}ロット ・ 測定 ${total(p)}個</div></div>
<div class="dv"><b style="color:${color(p)}">${enough(p)?cpkTxt(p.worstCpk):'—'}</b>${(()=>{const f=freq(p);return `<div class="fq"><div>検査頻度</div><div>現在：${esc(p.level)}</div><div>判定：<span style="color:${f[1]}">${f[0]}</span></div>${f[2]?`<div>→ ${esc(f[2])}</div>`:''}</div>`})()}</div></div>
<div class="concl">${esc(conclusion(p,gapItem))}</div>
${html}
<div class="legend"><span><i style="width:10px;height:10px;border-radius:50%;background:#2f353d"></i>測った値</span><span><i style="width:10px;height:10px;border-radius:50%;background:var(--ng)"></i>公差外</span><span><i style="width:16px;border-top:1.5px dashed #5b616a"></i>公差</span><span><i style="width:14px;height:10px;background:#f7f8fa;border:1px solid #e3e6ea"></i>ロットの区切り</span></div>`:`<div class="dh"><div><h1>${title}</h1></div></div>`;
  return `<section class="page d">
${head}
<div class="ihead"><span>測定箇所</span><span>値の動き</span></div>
${items.map((it,ii)=>{const s=it,[dt,dc]=diag(it),dp=it.dp??3;
return `<div class="irow${rowH<76?' tight':''}${rowH<54?' xt':''}${s.n===1?' one':''}" style="height:${rowH+9}px">
<div><div class="ilh"><span class="il">${esc(it.label)}</span><span class="ic" style="color:${icol(it)}">${s.n<T.few?'—':cpkTxt(it.cpk)}</span></div>
<div class="it">公差 ${tolTxt(it)}</div>
${s.n===1?`<div class="is">測定値 ${num(s.mean,dp)} ・ 公差外 ${s.oot}件${rowH<76?' ・ ':'<br>'}検査員との差 ${it.gap==null?'—':`<span style="color:${gapNg(it.gap)?'var(--ng)':'inherit'}">${pct(it.gap)}</span>`}</div>`:`<div class="is">平均 ${num(s.mean,dp)} ・ σ ${num(s.sd,dp+1)} ・ 公差外 ${s.oot}件<br>範囲 ${num(s.min,dp)}〜${num(s.max,dp)} ・ 検査員との差 ${it.gap==null?'—':`<span style="color:${gapNg(it.gap)?'var(--ng)':'inherit'}">${pct(it.gap)}</span>`}</div>`}
<div class="id" style="color:${dc}">${esc(dt)}</div></div>
<div>${runChart(it,p,rowH,ii===items.length-1)}</div>
</div>`}).join('')}
${foot(LB.selfPeriod)}
</section>`;
}
LAY.details.forEach((L,i)=>{
  const p=parts[L.part],same=LAY.details.filter(x=>x.part===L.part),ci=same.indexOf(L),cn=same.length,n=Math.max(L.items.end-L.items.start,1);
  const sec=measure(detail(p,L,ci,cn,Math.max(60,Math.min(240,Math.floor((1123-46-235-30)/n)-9))));
  const hb=sec.querySelector('.ihead').getBoundingClientRect().bottom-sec.getBoundingClientRect().top;
  const html=detail(p,L,ci,cn,Math.max(20,Math.min(240,Math.floor((1123-hb-52)/n)-9)));
  const f=freq(p);
  add(html,ci?null:GN[f[0]],LB.selfPeriod,{part:L.part,first:!ci,l2:ci?null:{a:p.name,b:`${p.fhincd} ・ ${p.machine}`,c:`${p.process} ${RES[p.resourceCd]??p.resourceCd}`}});
});

/* 数値データ */
const numSegs=LAY.numeric.filter(sg=>sg.length);
numSegs.forEach((segs,k)=>{
  const tr=segs.map(({part,start,end})=>{const p=parts[part];
    return `<tr class="g"><td colspan="11">${esc(p.name)}<small>${esc(p.fhincd)} ・ ${esc(p.process)} ${esc(RES[p.resourceCd]??p.resourceCd)} ・ ${esc(freq(p)[0])} ・ ${PP(part)}頁</small></td></tr>`+
    p.items.slice(start,end).map(it=>{const s=it,dp=it.dp??3,few=s.n<T.few;
      const g=it.gap==null?'—':`<span style="color:${gapNg(it.gap)?'var(--ng)':'inherit'}">${pct(it.gap)}</span>`;
      return `<tr><td>${esc(it.label)}</td><td>${tolTxt(it)}</td><td>${s.n}</td><td>${num(s.mean,dp)}</td><td>${num(s.sd,dp+1)}</td><td>${num(s.min,dp)}</td><td>${num(s.max,dp)}</td><td>${s.cp==null||few?'—':cpkTxt(s.cp)}</td><td style="font-weight:700;color:${few||!s.sd?'var(--none)':icol(it)}">${few||!s.sd?'—':cpkTxt(it.cpk)}</td><td style="color:${s.oot?'var(--ng)':'inherit'}">${s.oot}</td><td>${g}</td></tr>`}).join('')}).join('');
  add(`<section class="page"><h1>数値データ${numSegs.length>1?` (${k+1}/${numSegs.length})`:''}</h1>
<div class="sub">直近${D.periodDays}日の全測定。Cp・Cpk は測定 ${T.few}個未満か、値がすべて同じなら —。片側公差(以下)は Cp なし</div>
<table class="apx"><thead><tr><th>測定箇所</th><th>公差</th><th>個数</th><th>平均</th><th>σ</th><th>最小</th><th>最大</th><th>Cp</th><th>Cpk</th><th>公差外</th><th>検査員との差</th></tr></thead><tbody>${tr}</tbody></table>
${foot(LB.selfPeriod)}</section>`,'数値データ',LB.selfPeriod);
});

/* 日常点検 */
const days=I.days;
const md=d=>`${+d.slice(5,7)}/${+d.slice(8)}`,mon=d=>new Date(d+'T00:00Z').getUTCDay()===1;
const Q={r:'q-ret',t:'q-out',a:'q-miss',o:'q-done',u:'q-nd'},QL={r:'持ち出し・返却',t:'持ち出し',a:'異常',o:'正常',u:'未使用'};
const lg=ks=>`<div class="legend lg">${ks.map(k=>`<span><i class="q ${Q[k]}"></i>${QL[k]}</span>`).join('')}<span><i class="q q-none"></i>記録なし</span></div>`;
const tbl=(rows,rh,w0=26,w1=61.5)=>`<table class="cm nw rc insp" style="--rh:${rh}mm"><colgroup><col style="width:${w0}mm"><col style="width:${w1}mm">${days.map((d,i)=>`${i&&mon(d)?'<col style="width:1.6mm">':''}<col>`).join('')}</colgroup>
${rows.map(r=>`<tr class="b${r.first?' first':''}"><td class="n0">${esc(r.a)}</td><td class="n1">${r.b}</td>${days.map((d,i)=>`${i&&mon(d)?'<td class="sp"></td>':''}<td class="c"><i class="q ${Q[(r.c||{})[d]]||'q-none'}"></i></td>`).join('')}</tr>`).join('')}
<tr class="dt"><th></th><th></th>${days.map((d,i)=>`${i&&mon(d)?'<th></th>':''}<th><b>${md(d)}</b></th>`).join('')}</tr></table>`;
const group=(xs,f)=>xs.map((x,i)=>({...x,first:!i||f(xs[i-1])!==f(x),a:!i||f(xs[i-1])!==f(x)?f(x):''}));
const dailySec=h=>`<section class="page insp-p">${h}${foot(LB.dailyPeriod)}</section>`;
const dailyKey={m:'加工機日常点検',g:'吊り具日常点検',k:'計測機器持出状況'};

const ab=[];I.m.forEach(x=>(x.ab||[]).forEach(([d,it])=>it.forEach(t=>{const k=x.nm+' '+x.no+'|'+t;let e=ab.find(z=>z.k===k);if(!e)ab.push(e={k,m:x,t,d:[]});e.d.push(md(d))})));
const abHead='<div class="ch">異常</div>';
const abItems=ab.length?[{html:abHead,h:true},...ab.map(e=>({head:abHead,html:`<div class="abr"><b>${esc(e.m.nm)} <small>${esc(e.m.no)}</small></b><span>${esc(e.t)}</span><span>${e.d.map(esc).join('、')}</span></div>`}))]:[];
LAY.daily.machines.forEach((sp,i,all)=>{
  if(sp.end<=sp.start)return;
  const rows=group(I.m.slice(sp.start,sp.end),x=>x.cl).map(x=>({...x,b:`${esc(x.nm)} <small>${esc(x.no)}</small>`}));
  const top=`<h1>加工機日常点検</h1>${lg(['o','a','u'])}${tbl(rows,4.35)}`;
  if(i<all.length-1)add(dailySec(top),dailyKey.m,LB.dailyPeriod);
  else flow(abItems,(k,inner)=>dailySec(k?`<h1>加工機日常点検</h1>${inner}`:`${top}${inner}`),s=>s).forEach((h,k)=>add(h,k?null:dailyKey.m,LB.dailyPeriod));
});
LAY.daily.riggings.forEach(sp=>{if(sp.end<=sp.start)return;
  const r=group(I.g.slice(sp.start,sp.end),x=>x.loc).map(x=>({...x,b:`${esc(x.k)} <small>${esc(x.nm)}</small>`}));
  add(dailySec(`<h1>吊り具日常点検</h1>${lg(['o','a'])}${tbl(r,4.35)}`),dailyKey.g,LB.dailyPeriod)});
LAY.daily.instruments.forEach(sp=>{if(sp.end<=sp.start)return;
  add(dailySec(`<h1>計測機器持出状況</h1>${lg(['r','t'])}${tbl(group(I.k.slice(sp.start,sp.end),x=>x.nm).map(x=>({...x,b:esc(x.k)})),4.35,48,39.5)}`),dailyKey.k,LB.dailyPeriod)});

/* 在庫の持出 */
{
  const inv=PD.inventory,per=LB.inventoryPeriod;
  const W=inv.weeks.map(w=>w.weekStart.slice(5)),CW=W.length-1;
  const wt=inv.weeks.map(w=>w.issued),mx=Math.max(1,...wt);
  const labels=W.map((w,i)=>!i||w.slice(0,2)!==W[i-1].slice(0,2)?w.split('-').map(Number).join('/'):+w.slice(3));
  const kp=`<div class="kp">
    <div><span>${inv.lastWeekLabel}の持出</span><b>${wt[CW]}</b><small>${inv.previousWeekLabel} ${wt[CW-1]}</small></div>
    <div><span>12週の持出</span><b>${inv.total}</b><small>${inv.itemCount-inv.idle.length}品目</small></div>
    <div><span>発注点以下</span><b class="ng">${inv.low.length}</b><small>品目</small></div>
    <div><span>12週持出なし</span><b>${inv.idle.length}</b><small>/ ${inv.itemCount}品目</small></div></div>`;
  const weekly=`<div class="ch">週ごとの持出</div>
    <div class="wk">${wt.map((q,i)=>`<div class="${i===CW?'cw':''}">${q}<i style="height:${q/mx*18}mm"></i></div>`).join('')}</div>
    <div class="wl">${labels.map(w=>`<span>${w}</span>`).join('')}</div>`;
  const mmx=Math.max(1,...inv.machines.map(m=>m.issued));
  const machine=m=>`<div class="${m.unrecorded?'no':''}"><span class="n1">${esc(m.name)}</span><i style="width:${m.issued/mmx*100}%"></i><b>${m.issued}</b></div>`;
  const charts=(left,right)=>`<div class="two"><div>${left}</div><div><div class="ch">加工機ごとの持出<span>12週</span></div><div class="mc">${right}</div></div></div>`;
  const LG=`<div class="ilg"><span>持出<i class="h1">1</i><i class="h2">2</i><i class="h3">3</i>3以上</span><span><i class="bk"></i><i class="cw"></i>${inv.lastWeekLabel}</span><span><b>赤</b>在庫が発注点以下</span></div>`;
  const heat=q=>q?`<i class="h${Math.min(q,3)}">${q}</i>`:'';
  const colg=`<colgroup><col style="width:36mm"><col style="width:27mm">${W.map(()=>'<col>').join('')}<col style="width:8mm"><col style="width:11mm"><col style="width:10mm"><col style="width:12mm"></colgroup>`;
  const thead=`<tr><th class="l">名前</th><th class="l">型式</th>
    ${labels.map((w,i)=>`<th class="${i===CW?'cw':''}">${w}</th>`).join('')}
    <th>計</th><th>在庫</th><th>発注点</th><th>最終持出</th></tr>`;
  const row=(x,red)=>`<tr><td class="nm">${esc(x.name)}</td><td class="md">${esc(x.model)}</td>
    ${x.weekly.map((q,i)=>`<td class="w${i===CW?' cw':''}">${heat(q)}</td>`).join('')}
    <td class="t n1">${x.issued||''}</td><td class="r${red?' lo':''}">${x.stock}</td>
    <td class="r">${x.reorderPoint??'—'}</td><td class="r">${esc(x.lastIssued??'—')}</td></tr>`;
  const lowHead=`<div class="ch"><div>発注点以下<span class="cn">${inv.low.length}品目</span></div>${LG}</div>`;
  const topHead='<div class="ch">持出の多い品目<span>発注点以下を除く</span></div>';
  const idleHead=`<div class="ch">12週持出なし<span>${inv.idle.length}品目</span></div>`;
  const table=rows=>`<table class="inv">${colg}<thead>${thead}</thead><tbody>${rows}</tbody></table>`;
  const tableItems=(rows,heading)=>rows.length?rows.map(x=>({heading,html:row(x,heading===lowHead)})):[{html:`<div>${heading}${table('')}</div>`}];
  // 加工機が多い場合は1行ずつ改ページできるようにする。
  const items=[{html:kp}, {chart:true,html:`<div>${weekly}</div>`},
    ...inv.machines.map(m=>({machine:true,html:machine(m)})),
    ...tableItems(inv.low,lowHead),...tableItems(inv.top,topHead)];
  if(!inv.idle.length)items.push({html:idleHead});
  for(let i=0;i<inv.idle.length;i+=3){
    const cells=inv.idle.slice(i,i+3).map(x=>`<div><span>${esc(x.name)} <small>${esc(x.model)}</small></span><b>${x.stock}</b></div>`);
    items.push({idle:true,html:`<div class="idle">${cells.join('')}</div>`});
  }
  // 各ページで見出しと列名を組み直す。flow は表の行と3段組の各段の下端を測る。
  const join=xs=>{
    let html='';
    for(let i=0;i<xs.length;){
      const x=xs[i++];
      if(x.chart||x.machine){
        let right=x.machine?x.html:'';
        while(xs[i]?.machine)right+=xs[i++].html;
        html+=charts(x.chart?x.html:'',right);
      }else if(x.heading){
        let rows=x.html;
        while(xs[i]?.heading===x.heading)rows+=xs[i++].html;
        html+=x.heading+table(rows);
      }else if(x.idle){
        html+=idleHead+x.html;
        while(xs[i]?.idle)html+=xs[i++].html;
      }else html+=x.html;
    }
    return html;
  };
  flow(items,(k,inner)=>`<section class="page inventory"><div class="dh"><h1>在庫の持出</h1><div class="sub">${esc(per)}(12週)</div></div>${inner}${foot(per)}</section>`,s=>s,join)
    .forEach((h,k)=>add(h,k?null:'在庫の持出',per));
}

/* 機器台帳(入りきらない行は次のページへ続ける) */
const ledgerRow=cells=>`<tr>${cells.map(v=>`<td><span class="n1">${esc(v)}</span></td>`).join('')}</tr>`;
const ledgerTable=(heads,widths,rows)=>`<table class="t">
<colgroup>${widths.map(w=>`<col style="width:${w}%">`).join('')}</colgroup>
<thead><tr>${heads.map(h=>`<th><span class="n1">${h}</span></th>`).join('')}</tr></thead>
<tbody>${rows}</tbody></table>`;
const DEV=[['端末','本体','CPU','メモリ','ストレージ','種類','容量'],[21,22,22,7,13,9,6]],NET=[['役割','メーカー','型番','規格'],[22,23,30,25]];
const ledgerItems=[...['サーバー','キオスク','サイネージ'].flatMap(group=>{
  const rows=PD.ledger.clients.filter(x=>x.group===group),g=`<tr class="g"><td colspan="7">${group}</td></tr>`;
  return rows.length?[{t:DEV,h:true,html:g},...rows.map(x=>({t:DEV,grp:g,html:ledgerRow([x.name,x.body,x.cpu,x.memory,x.storage,x.storageType,x.capacity])}))]:[];
}),...(()=>{const g='<div class="ch">ネットワーク機器</div>';return PD.ledger.network.length?[{t:NET,h:true,html:g},...PD.ledger.network.map(x=>({t:NET,grp:g,html:ledgerRow([x.role,x.maker,x.model,x.spec])}))]:[]})()];
/* 続きのページの先頭には、分類の見出しをもう一度置く。端末が1台も無ければ、端末の表は見出しの行だけ出す */
const ledgerJoin=xs=>{const ys=xs.length&&!xs[0].h&&xs[0].grp?[{t:xs[0].t,h:true,html:xs[0].grp},...xs]:xs,d=ys.filter(x=>x.t===DEV),n=ys.filter(x=>x.t===NET);
  return (d.length||!PD.ledger.clients.length?ledgerTable(...DEV,d.map(x=>x.html).join('')):'')+(n.length?n.filter(x=>x.h).map(x=>x.html).join('')+ledgerTable(...NET,n.filter(x=>!x.h).map(x=>x.html).join('')):'')};
flow(ledgerItems,(k,inner)=>`<section class="page insp-p"><h1>機器台帳</h1><div class="ledger">${inner}</div>${foot(LB.asOf)}</section>`,s=>s,ledgerJoin)
  .forEach((h,k)=>add(h,k?null:'機器台帳',LB.asOf));

/* 番号を振り、目次(表紙)を作る */
const N=pages.length,firstPage={};
pages.forEach((pg,i)=>{if(pg.first)firstPage[pg.part]=i+1});
const toc=[];let lastKey=null;
pages.forEach((pg,i)=>{if(pg.key==null)return;
  if(pg.key!==lastKey){toc.push({l:1,a:pg.key,b:'',c:pg.per,n:i+1});lastKey=pg.key}
  if(pg.l2)toc.push({l:2,...pg.l2,n:i+1})});
const tocItems=toc.map(r=>({html:`<a class="l${r.l}${r.b?'':' w'}" href="#p${r.n}"><b>${esc(r.a)}</b>${r.b?`<span>${esc(r.b)}</span>`:''}<span>${esc(r.c)}</span><i>${r.n}</i></a>`}));
const cover=flow(tocItems,(k,inner)=>`<section class="page insp-p cover"><h1>週次サマリー</h1><div class="toc">${inner}</div><div class="foot"><span></span><b class="fper">${esc(LB.asOf)}</b><span></span></div></section>`,s=>s.querySelector('.toc'));
root.innerHTML=cover.join('')+pages.map((pg,i)=>fillFoot(fillPP(pg.html,j=>firstPage[j]??'—'),`${i+1} / ${N}`).replace(/^<section/,`<section id="p${i+1}"`)).join('');

fitMapLabels();

/* 枠に収まらない長い文字だけ、収まるまで小さくする */
const shrink=(e,r)=>[e,...e.querySelectorAll('*')].map(x=>[x,parseFloat(getComputedStyle(x).fontSize)*r]).forEach(([x,v])=>{x.style.fontSize=`${v}px`});
for(const e of root.querySelectorAll('.n0,.n1,.toc a>*,.abr>*,.il,.fv,.name small,.m2'))for(let i=0;i<20&&e.scrollWidth>e.clientWidth+1;i++)shrink(e,Math.min(.95,e.clientWidth/e.scrollWidth));
for(const s of root.querySelectorAll('section.cov')){const t=s.querySelector('table');
  for(let i=0;i<20&&t.getBoundingClientRect().bottom>bottomLimit(s);i++)s.querySelectorAll('tr.nm .vn').forEach(e=>shrink(e,.9))}
/* 詳細の行と数値データの表で、隣の文字と重なったら、重ならなくなるまで小さくする */
const lines=e=>{const g=document.createRange();g.selectNodeContents(e);return [...g.getClientRects()]};
const hits=(a,b,w=1)=>lines(a).some(x=>lines(b).some(y=>Math.min(x.right,y.right)-Math.max(x.left,y.left)>w&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>5));
window.weeklyOverlaps=s=>[...[...s.querySelectorAll('.apx tbody td+td')].map(b=>[b.previousElementSibling,b]).filter(([a,b])=>hits(a,b,-6)),
  ...[...s.querySelectorAll('.irow')].flatMap(r=>{
  const t=[...r.firstElementChild.querySelectorAll('.il,.it,.ic,.is,.id')];
  return t.flatMap((a,i)=>t.slice(i+1).filter(b=>!a.contains(b)&&!b.contains(a)&&hits(a,b)).map(b=>[a,b]))})];
/* 詳細の行の高さに収まらない統計は、行からはみ出さなくなるまで小さくする */
window.weeklyClipped=s=>[...s.querySelectorAll('.irow')].filter(r=>{const b=r.getBoundingClientRect().bottom;return [...r.firstElementChild.querySelectorAll('.ilh,.it,.is,.id')].some(e=>lines(e).some(x=>x.bottom>b-1))});
for(let i=0;i<12;i++){const o=window.weeklyClipped(root);if(!o.length)break;o.forEach(r=>r.querySelectorAll('.ilh,.is,.id').forEach(e=>shrink(e,.95)))}
for(let i=0;i<24;i++){const o=new Set(window.weeklyOverlaps(root).flat());if(!o.size)break;o.forEach(e=>shrink(e,.95))}
/* 斜線のマスは、グラデーションだと PDF でページ全体の画像になるので、マスの大きさが決まってから線で描く */
for(const e of root.querySelectorAll('.q-before')){const w=e.clientWidth,h=e.clientHeight;let d='';for(let x=-h;x<w;x+=4*Math.SQRT2)d+=`M${x.toFixed(2)} ${h}L${(x+h).toFixed(2)} 0`;
  e.innerHTML=`<svg width="${w}" height="${h}" style="display:block"><path d="${d}" stroke="#aeb6be" stroke-width="1"/></svg>`}
