const positive=n=>Number.isSafeInteger(n)&&n>0;
const origin=n=>Number.isSafeInteger(n)&&n>=0;
const overlaps=(a,b)=>a.buffer===b.buffer&&a.byteOffset<b.byteOffset+b.length&&b.byteOffset<a.byteOffset+a.length;
const inside=(r,x,y)=>r&&x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height;
const clear=1,conflict=2,covered=3,fragment=4;

// A secondary panel can display shortcut labels outside the main card.
// Only include newly appeared, persistent text strokes close to the pointer.
// The mask can withhold evidence. It can never count as a visible border.
function hintPanel(grid,cell,card,width,a,b,c){
  const {x,y,pitch,columns,rows}=grid,col=(cell-1)%columns,row=Math.floor((cell-1)/columns);
  const x0=x+Math.round(Math.max(col-2,0)*pitch)+1,x1=x+Math.round(Math.min(col+3,columns)*pitch);
  const y0=y+Math.round(Math.max(row-2,0)*pitch),y1=y+Math.round(Math.min(row+3,rows)*pitch);
  const stroke=(v,p)=>v[p]+v[p+1]+v[p+2]-v[p-4]-v[p-3]-v[p-2];
  const maxStroke=Math.ceil(.12*pitch);
  const bands=[];
  let l=x1,r=x0,t=y1,d=y0,lines=0,band;
  for(let j=y0;j<y1;j++){
    let first=x1,last=x0,n=0,prev=0,at=0;
    for(let i=x0,k=4*(width*j+x0);i<x1;i++,k+=4){
      if(inside(card,i,j)||inside(card,i-1,j))continue;
      const edge=stroke(b,k);
      if(Math.abs(edge)<90||Math.abs(edge)<Math.abs(stroke(a,k))+72||Math.abs(edge-stroke(c,k))>20)continue;
      if(Math.min(a[k-1],a[k+3],b[k-1],b[k+3],c[k-1],c[k+3])<240)continue;
      // Require opposing edges close enough to be a stroke. A uniform
      // colour change or a long border cannot enlarge this mask.
      if(i-at<=maxStroke&&edge*prev<0){
        first=Math.min(first,at);last=i;n++;
      }
      at=i;prev=edge;
    }
    if(n<2)continue;
    if(!band||j-band.bottom>.14*pitch){
      band={left:first,right:last,top:j,bottom:j};
      bands.push(band);
    }
    band.left=Math.min(band.left,first);band.right=Math.max(band.right,last);band.bottom=j;
    lines++;
    l=Math.min(l,first);r=Math.max(r,last);t=Math.min(t,j);d=j;
  }
  if(lines<3||r-l<.7*pitch)return;
  // A short label above a long one creates a stepped outline. The intervening
  // pixels are evidence only if they independently pass the two-frame tests.
  const stepped=bands.length>1&&bands.length<=12&&
    bands.some(b=>b.left-l>.5*pitch||r-b.right>.5*pitch);
  const marginX=Math.ceil((stepped ? .085 : .18)*pitch),marginY=Math.ceil((stepped ? .17 : .24)*pitch);
  // The text can end above the panel. Extend its bottom edge only across
  // a continuous changed band followed by a visibly unchanged row.
  const changed=(v,p)=>Math.max(Math.abs(v[p]-a[p]),Math.abs(v[p+1]-a[p+1]),Math.abs(v[p+2]-a[p+2]))>=8;
  let end=d+marginY+1;
  for(let j=d+1;j<Math.min(y1,d+.5*pitch);j++){
    let active=0,unchanged=0;
    for(let i=l,k=4*(width*j+l);i<=r;i++,k+=4){
      if(inside(card,i,j))continue;
      const current=changed(b,k),last=changed(c,k);
      if(current&&last)active++;
      if(!current&&!last)unchanged++;
    }
    if(active<.6*(r-l+1)){
      if(unchanged>=.8*(r-l+1))end=Math.max(end,j);
      break;
    }
  }
  if(stepped)return bands.map(({left,right,top,bottom})=>({
    x:left-marginX,y:top-marginY,width:right-left+2*marginX+1,
    height:(bottom===d?end:bottom+marginY+1)-top+marginY
  }));
  return [{x:l-marginX,y:t-marginY,width:r-l+2*marginX+1,height:end-t+marginY}];
}

// Sample the interior, away from grid lines. Measure the direction of the RGB
// change, so the highlight need not be a particular colour or even brighten.
function sample(col,row,grid,card,hint,width,a,b,c){
  const {pitch}=grid,n=Math.min(16,2*Math.floor(.4*pitch)),quadrants=[0,0,0,0],edges=[0,0,0,0];
  let alongX=0,alongY=0;
  let visible=0,masked=0,secondary=0,moving=0,changed=0,r=0,g=0,blue=0,length=0;
  for(let j=0;j<n;j++){
    const y=Math.floor(grid.y+(row+.05+.9*(j+.5)/n)*pitch);
    for(let i=0;i<n;i++){
      const x=Math.floor(grid.x+(col+.05+.9*(i+.5)/n)*pitch);
      if(inside(card,x,y)){masked++;continue}
      if(hint?.some(band=>inside(band,x,y))){secondary++;masked++;continue}
      const p=4*(width*y+x),alpha=Math.min(a[p+3],b[p+3],c[p+3]);
      if(Math.max(a[p+3],b[p+3],c[p+3])-alpha>5){moving++;continue}
      if(alpha<24)continue;
      visible++;
      const drift=Math.max(Math.abs(c[p]-b[p]),Math.abs(c[p+1]-b[p+1]),Math.abs(c[p+2]-b[p+2]));
      if(drift>5){
        moving++;
        continue;
      }
      const dr=b[p]-a[p],dg=b[p+1]-a[p+1],db=b[p+2]-a[p+2];
      const strength=Math.max(Math.abs(dr),Math.abs(dg),Math.abs(db));
      if(strength<3)continue;
      const end=Math.max(Math.abs(c[p]-a[p]),Math.abs(c[p+1]-a[p+1]),Math.abs(c[p+2]-a[p+2]));
      // Faint tints require closer agreement between the hover frames.
      const signal=Math.min(strength,end)*alpha;
      if(signal<8*255||signal<14*255&&drift>2){
        if(Math.max(strength,end)*alpha>=8*255)moving++;
        continue;
      }
      changed++;
      alongX|=1<<i;alongY|=1<<j;
      quadrants[(j>=n/2?2:0)+(i>=n/2?1:0)]++;
      if(i<n/4)edges[0]++;
      if(i>=3*n/4)edges[1]++;
      if(j<n/4)edges[2]++;
      if(j>=3*n/4)edges[3]++;
      r+=dr;g+=dg;blue+=db;
      length+=Math.sqrt(dr*dr+dg*dg+db*db);
    }
  }
  if(moving>.05*(n*n-masked))return;
  if(visible<.6*(n*n-masked))return;
  if(secondary===n*n)return "covered";
  const narrow=visible<.35*n*n;
  if(narrow){
    if(changed<=.04*visible)return "masked";
    // A tiny fragment can only corroborate a missing corner.
    if(!secondary||changed<.35*visible||
       changed<.06*n*n&&!(hint.length>1&&changed>=8&&changed===visible))return;
  }
  if(changed<=.04*visible)return "clear";
  // An opaque icon may leave only a narrow rim. Require support on
  // three edges to distinguish that rim from a small central pointer.
  const broad=changed>=.4*n*n&&quadrants.filter(q=>q>=.06*n*n).length>=3;
  const rim=changed>=.15*n*n&&edges.filter(e=>e>=.05*n*n).length>=3;
  const partial=masked>.2*n*n&&changed>=.75*visible;
  const norm=Math.hypot(r,g,blue);
  // Under stepped labels, a coherent strip covering an entire axis can
  // supplement a strong neighbouring cell in a reciprocal inspection only.
  const full=(1<<n)-1;
  const strip=secondary>0&&hint.length>1&&!moving&&changed>=.06*n*n&&changed>=.65*visible&&
    (alongX===full||alongY===full)&&norm>=.99*length;
  if(!broad&&!rim&&!partial&&!narrow&&!strip)return;
  if(norm<(narrow ? .95 : .82)*length)return;
  return {r:r/norm,g:g/norm,b:blue/norm,strength:norm/changed,narrow,
    strip:strip&&(narrow||!broad&&!rim&&!partial)};
}

// A visual hypothesis only. Callers must verify it independently on each
// covered slot before treating multiple cells as a single object.
function analyze({grid,cell,before,first,last,card}={},allowCorner=false){
  const {width:w,height:h}=before??{},{x,y,pitch,columns,rows}=grid??{};
  if(!positive(w)||!positive(h)||w*h>33554432||!origin(x)||!origin(y)||
     !positive(columns)||!positive(rows)||columns*rows>256||!positive(cell)||cell>columns*rows||
     !Number.isFinite(pitch)||pitch<12||pitch>256||x+Math.round(pitch*columns)>w||y+Math.round(pitch*rows)>h)return;
  if(card!==undefined&&(!card||!origin(card.x)||!origin(card.y)||!positive(card.width)||!positive(card.height)||
     card.x+card.width>w||card.y+card.height>h))return;
  for(const frame of [before,first,last])
    if(frame?.width!==w||frame.height!==h||!Buffer.isBuffer(frame.data)||frame.data.length!==w*h*4)return;
  const a=before.data,b=first.data,c=last.data;
  if(overlaps(a,b)||overlaps(a,c)||overlaps(b,c))return;

  // Anchor the comparison on the hovered cell. A different overlay or
  // animation elsewhere is relevant only if it touches a candidate side.
  // One-pixel halo excludes interpolation and the edge shadow of the
  // known primary card. Do not mask an unrelated shift farther out.
  if(card)card={x:card.x-1,y:card.y-1,width:card.width+2,height:card.height+2};
  const hint=hintPanel(grid,cell,card,w,a,b,c);
  const reference=sample((cell-1)%columns,Math.floor((cell-1)/columns),grid,card,hint,w,a,b,c);
  if(!reference?.strength||reference.narrow&&!reference.strip)return;
  const boundary=new Uint8Array(columns*rows);
  let strips=0;
  let left=columns,top=rows,right=-1,bottom=-1,count=0;
  for(let i=0;i<columns*rows;i++){
    const col=i%columns,row=Math.floor(i/columns),s=i===cell-1?reference:sample(col,row,grid,card,hint,w,a,b,c);
    if(s==="clear"){boundary[i]=clear;continue}
    if(s==="masked")continue;
    if(s==="covered"){boundary[i]=covered;continue}
    const strict=s?.strip||reference.strip||s?.narrow&&hint?.length>1;
    if(!s||s.r*reference.r+s.g*reference.g+s.b*reference.b<(strict ? .98 : .85)||
       Math.max(s.strength,reference.strength)>(strict?1.3:3)*Math.min(s.strength,reference.strength)){
      boundary[i]=conflict;
      continue;
    }
    if(s.strip)strips++;
    else if(s.narrow){boundary[i]=fragment;continue}
    count++;
    left=Math.min(left,col);right=Math.max(right,col);
    top=Math.min(top,row);bottom=Math.max(bottom,row);
  }
  const width=right-left+1,height=bottom-top+1;
  if(strips&&(!allowCorner||strips===count||width<2||height<2))return;
  if(width*height===columns*rows)return;
  // Only the reciprocal survey can validate a rectangle with a missing
  // corner. A masked centre, an arbitrary hole or a second gap is unsafe.
  if(count!==width*height){
    if(!allowCorner||width<2||height<2||count!==width*height-1)return;
    const corners=[top*columns+left,top*columns+right,bottom*columns+left,bottom*columns+right];
    if(!corners.some(i=>boundary[i]===covered||boundary[i]===fragment))return;
  }
  // A full side hidden behind a tooltip could conceal another row or column.
  const hidden=[];
  for(const col of [left-1,right+1]){
    if(col<0||col>=columns)continue;
    let seen=false;
    for(let r=top;r<=bottom;r++){
      const state=boundary[r*columns+col];
      if(state===conflict||state===fragment)return;
      if(state===clear)seen=true;
    }
    if(!seen)hidden.push(col<left?"left":"right");
  }
  for(const row of [top-1,bottom+1]){
    if(row<0||row>=rows)continue;
    const side=boundary.subarray(row*columns+left,row*columns+right+1);
    if(side.includes(conflict)||side.includes(fragment))return;
    if(!side.includes(clear))hidden.push(row<top?"top":"bottom");
  }
  return {cell:top*columns+left+1,width,height,hidden};
}

export function highlightEvidence(input){
  return analyze(input,true);
}

export function detectHighlight(input){
  const reading=analyze(input);
  if(!reading||reading.hidden.length)return;
  const {cell,width,height}=reading;
  return {cell,width,height};
}
