// A tooltip changes a rectangle when the pointer arrives, then stays put.
// Count pixels that changed relative to the empty scene but barely changed
// between the two hovered frames. Samples at both times must agree even if
// a translucent panel still shows some of the motion underneath.
function evidence(before,first,last,r){
  const a=before.data,b=first.data,c=last.data,w=r.width,h=r.height;
  const rows=new Int32Array(h),cols=new Int32Array(w);
  const sum=new Int32Array((w+1)*(h+1));
  for(let y=0;y<h;y++){
    let count=0,p=4*((y+r.y)*before.width+r.x),k=(y+1)*(w+1)+1;
    for(let x=0;x<w;x++,p+=4,k++){
      const dr=b[p]+c[p]-2*a[p],dg=b[p+1]+c[p+1]-2*a[p+1],db=b[p+2]+c[p+2]-2*a[p+2];
      const delta=Math.abs(dr+dg+db);
      const drift=Math.abs(b[p]-c[p])+Math.abs(b[p+1]-c[p+1])+Math.abs(b[p+2]-c[p+2]);
      // Mean brightness shifted by >=8 levels, with <=7 levels of RGB
      // drift or a third of that shift for a high-contrast change.
      if(delta>=48&&drift<=Math.max(21,delta/6)){
        cols[x]++;
        count++;
      }
      sum[k]=sum[k-w-1]+count;
    }
    rows[y]=count;
  }
  return {rows,cols,sum};
}

// Peaks in the difference of adjacent bands locate straight sides. Keep
// several alternatives because a second panel can be larger than the first.
const band=8,minWidth=32,minHeight=20;
function sides(counts){
  const n=counts.length,prefix=new Int32Array(n+1),edges=[];
  for(let i=0;i<n;i++)prefix[i+1]=prefix[i]+counts[i];
  for(let i=0;i<=n;i++){
    const change=prefix[Math.min(n,i+band)]+prefix[Math.max(0,i-band)]-2*prefix[i];
    if(Math.abs(change)>=8*band)edges.push({i,change});
  }
  const starts=[],ends=[];
  for(const {i,change} of edges.sort((a,b)=>Math.abs(b.change)-Math.abs(a.change))){
    const list=change>0?starts:ends;
    if(list.length<8&&list.every(v=>Math.abs(i-v)>=band))list.push(i);
  }
  return [starts,ends];
}

// A uniform highlight or a dimmed scene has no new strokes. Require
// several strong, persistent horizontal intensity transitions inside the
// panel, away from its frame. OCR must still establish what they mean.
function strokes({x,y,width,height},before,first,last,requireStable,minSpan,ignoreStroke){
  const edge=(data,p)=>data[p]+data[p+1]+data[p+2]-data[p-4]-data[p-3]-data[p-2];
  const inset=Math.min(band,Math.floor(height/5));
  let rows=0,changed=0,top=0,bottom=0;
  for(let j=y+inset;j<y+height-inset;j++){
    let p=4*(j*before.width+x+inset),count=0;
    for(let i=inset;i<width-inset;i++,p+=4){
      const a=edge(first.data,p),b=edge(last.data,p);
      // Check the whole card when acquiring it. A few edges changing by
      // 85 brightness levels can be a new digit below a stable title.
      // When waiting for dismissal, any remaining text is enough to wait.
      if(requireStable&&Math.abs(a-b)>=3*85&&++changed>=4)return false;
      if(Math.abs(a)>=90&&a*b>0&&Math.min(Math.abs(a),Math.abs(b))>=Math.abs(edge(before.data,p))+72&&
        (requireStable||ignoreStroke?.(p)!==true))
        count++;
    }
    if(count>=4){
      if(!rows)top=j;
      bottom=j;
      rows++;
    }
    if(!requireStable&&rows>=3)return true;
  }
  return rows>=3&&bottom-top>=minSpan;
}

// Only the dismissal check may discount an independently observed moving
// edge. The callback receives the byte offset of the edge's right pixel.
export function hasTooltipStrokes(box,before,first,last,requireStable=false,ignoreStroke){
  return strokes(box,before,first,last,requireStable,0,ignoreStroke);
}

// A compact shortcut strip can sit closer to the pointer than the card.
// Only demote it when the two rectangles bracket the pointer, the card
// spans the pointer on its other axis, and both are nearby at this scale.
function companion(hint,card,{x,y}){
  if(2*hint.width>card.width||3*hint.height>card.height)return false;
  const across=(v,l,size,a,length)=>
    v>=l+size&&v<=a&&v-l-size<=size/3&&a-v<=hint.height||
    v<l&&v>=a+length&&l-v<=size/3&&v-a-length<=hint.height;
  const aligned=(v,l,size,a,length)=>v>=l&&v<l+size&&
    a<l+size&&l<a+length&&Math.max(a-v,v-a-length)<=hint.height;
  return across(y,card.y,card.height,hint.y,hint.height)&&aligned(x,card.x,card.width,hint.x,hint.width)||
    across(x,card.x,card.width,hint.x,hint.width)&&aligned(y,card.y,card.height,hint.y,hint.height);
}

// Two peaks on one side of the same thin rim may yield rival crops.
// Prefer only the complete outline, with the other three edges identical.
const rim=(size,min)=>Math.max(band,Math.min(min,Math.floor(size/10)));
function insetCandidate(outer,inner){
  const dx=outer.width-inner.width,dy=outer.height-inner.height;
  return dx>0&&dx<=Math.min(outer.width/10,minWidth+band)&&dy===0&&inner.y===outer.y&&
      (inner.x===outer.x||inner.x===outer.x+dx)||
    dy>0&&dy<=Math.min(outer.height/10,minHeight+band)&&dx===0&&inner.x===outer.x&&
      (inner.y===outer.y||inner.y===outer.y+dy);
}

// All coordinates, including the returned crop, are absolute frame pixels.
export function detectTooltip({before,first,last,watch,point}){
  const {width:w,height:h}=watch;
  if(![watch.x,watch.y,w,h,point.x,point.y].every(Number.isSafeInteger)||
    watch.x<0||watch.y<0||w<minWidth||h<minHeight||w*h>33554432||
    watch.x+w>before.width||watch.y+h>before.height||
    [before,first,last].some(f=>f.width!==before.width||f.height!==before.height||
      !Buffer.isBuffer(f.data)||f.data.length!==4*f.width*f.height))return null;
  // Integral image for the rectangular tests below, independent of panel size.
  const {sum,cols,rows}=evidence(before,first,last,watch);
  const [lefts,rights]=sides(cols),[tops,bottoms]=sides(rows);
  const density=(l,t,r,b)=>{
    const u=t*(w+1),v=b*(w+1);
    return (sum[v+r]-sum[v+l]-sum[u+r]+sum[u+l])/((r-l)*(b-t));
  };
  const x=point.x-watch.x,y=point.y-watch.y,found=[];
  for(const l of lefts)for(const r of rights)for(const t of tops)for(const b of bottoms){
    const width=r-l,height=b-t;
    if(width<minWidth||height<minHeight||x>=l&&x<r&&y>=t&&y<b)continue;
    const fill=density(l,t,r,b);
    if(fill<0.65)continue;
    // All four sides need a jump in occupancy. Watch borders may
    // coincide with the outer edges of a tooltip.
    const edges=[
      density(l,t,l+band,b)-(l?density(Math.max(0,l-band),t,l,b):0),
      density(r-band,t,r,b)-(r<w?density(r,t,Math.min(w,r+band),b):0),
      density(l,t,r,t+band)-(t?density(l,Math.max(0,t-band),r,t):0),
      density(l,b-band,r,b)-(b<h?density(l,b,r,Math.min(h,b+band)):0)
    ];
    const weakest=Math.min(...edges);
    if(weakest<0.35)continue;
    // Even a one-pixel gutter can separate comparison cards. Ignore
    // only a narrow rim that cannot contain another complete candidate.
    const rx=rim(width,minWidth),ry=rim(height,minHeight);
    let gap=false;
    for(let i=l+rx;i+1<=r-rx;i++)if(density(i,t,i+1,b)<0.2){gap=true;break}
    for(let j=t+ry;j+1<=b-ry;j++)if(density(l,j,r,j+1)<0.2){gap=true;break}
    if(gap)continue;
    // Size helps suppress key hints. Distance to the nearest side helps
    // select the hovered panel even when a larger comparison is visible.
    const distance=Math.hypot(Math.max(l-x,x-r,0),Math.max(t-y,y-b,0));
    const mean=edges.reduce((a,b)=>a+b)/4;
    const score=(width*height)**0.25*fill*weakest*mean/(band+distance);
    found.push({box:{x:l+watch.x,y:t+watch.y,width,height},score});
  }
  found.sort((a,b)=>b.score-a.score);
  if(!found.length)return null;
  const best=found.find(c=>companion(found[0].box,c.box,point))??found[0];
  // A second credible card is still ambiguous. To override proximity,
  // require stable text across the body, not just a single strip of ink.
  let minSpan=0;
  for(const candidate of found){
    if(candidate.score<0.9*best.score)break;
    if(candidate===best)continue;
    if(!companion(candidate.box,best.box,point)&&!insetCandidate(best.box,candidate.box))return null;
    minSpan=best.box.height/3;
  }
  if(!strokes(best.box,before,first,last,true,minSpan))return null;
  return {box:best.box};
}
