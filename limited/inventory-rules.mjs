// Rules come from the client. A tooltip can supply evidence, never a new rule or action.
const slug=s=>/^[a-z][a-z0-9._-]{0,39}$/.test(s)&&!["constructor","prototype","__proto__"].includes(s);
const phraseText=s=>/[\p{L}\p{N}]/u.test(s)&&!/\p{C}/u.test(s);
const clean=s=>s.normalize("NFC").replace(/[\p{C}\s]+/gu," ").trim();
const fold=s=>clean(s).toLowerCase();
// Match protective phrases in the same compatibility form as tooltip OCR.
const markerWords=s=>fold(s.normalize("NFKC")).match(/[\p{L}\p{M}\p{N}]+/gu)??[];

export function ruleSchema(z){
  const phrases=z.array(z.string().trim().min(1).max(80).refine(phraseText)).min(1).max(16);
  const rows=z.union([z.literal("title"),z.number().int().min(1).max(8),
    z.array(z.number().int().min(1).max(128)).min(1).max(8).refine(ids=>new Set(ids).size===ids.length)]);
  const rule=z.object({category:z.string().refine(slug),phrases,rows:rows.optional()}).strict();
  return z.object({protect:phrases,classify:z.array(rule).min(1).max(32).optional()}).strict();
}

// Tasks default to exact title evidence. Keep unscoped legacy rules intact
// for clients using the original triage API outside the task planner.
export function taskRules(rules){
  if(!rules.classify)return rules;
  return {...rules,classify:rules.classify.map(r=>({...r,rows:r.rows??"title"}))};
}

// One substitution, omission or extra character is enough to hold an item.
// Compare Unicode code points, including scripts outside the basic plane.
function near(a,b,lockDigits){
  let i=0;
  while(i<a.length&&i<b.length&&a[i]===b[i])i++;
  if(i===a.length&&i===b.length)return true;
  if(lockDigits&&(a.length>=b.length&&/\p{N}/u.test(a[i])||
                  b.length>=a.length&&/\p{N}/u.test(b[i])))return false;
  let j=i;
  if(a.length>=b.length)i++;
  if(b.length>=a.length)j++;
  while(i<a.length&&j<b.length&&a[i]===b[j]){i++;j++}
  return i>=a.length&&j>=b.length;
}

function protectedMark(tokens,phrases){
  // Skip gaps within a marker but retain the outer word boundaries. Check
  // only spans of the right length even if OCR separates every glyph.
  const text=[],edges=new Set([0]);
  for(const word of tokens){text.push(...word);edges.add(text.length)}
  for(const phrase of phrases){
    const target=markerWords(phrase).join("");
    const chars=Array.from(target);
    // Keep numerical exceptions exact even when the name is long.
    const lockDigits=/\p{N}/u.test(target);
    const tolerance=chars.filter(c=>!/\p{N}/u.test(c)).length>=8?1:0;
    for(const start of edges){
      const end=start+chars.length;
      if(end>text.length+tolerance)break;
      for(let j=end-tolerance;j<=end+tolerance;j++){
        if(!edges.has(j))continue;
        const segment=text.slice(start,j);
        if(tolerance?near(chars,segment,lockDigits):target===segment.join(""))return true;
      }
    }
  }
  return false;
}

// Only literal matches on a single line can name a category. In particular
// a joined word, a compound and the integer part of a decimal are insufficient.
function literal(line,phrase){
  if(!phrase)return false;
  for(let i=line.indexOf(phrase);i>=0;i=line.indexOf(phrase,i+1)){
    const left=line.slice(0,i),right=line.slice(i+phrase.length);
    if(/[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}'’]$/u.test(left)||/^[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}'’]/u.test(right))continue;
    if(/^\p{N}/u.test(phrase)&&/\p{N}[.,]$/u.test(left))continue;
    if(/\p{N}$/u.test(phrase)&&/^[.,]\p{N}/u.test(right))continue;
    return true;
  }
  return false;
}

export function classifyLines(lines,rules){
  // Reject incomplete/oversized evidence as a whole. Truncating the tail
  // before matching could hide the one line that prevents a transfer.
  if(!Array.isArray(lines)||lines.length>128||lines.some(s=>typeof s!=="string"||s.length>512)||
     lines.join("").length>8192)return {state:"review"};
  const rows=lines.map(clean);
  const labels=rows.map(s=>s.toLowerCase()),tokens=markerWords(rows.join(" "));
  if(!tokens.length)return {state:"review"};
  if(protectedMark(tokens,rules.protect))return {state:"protected"};
  const scoped=rules.classify?.some(rule=>rule.rows!==undefined);
  if(scoped&&lines.some(s=>/[\r\n\u0085\u2028\u2029]/u.test(s)))return {state:"review"};
  const matches=new Set(),hits=new Map();
  for(const {category,phrases,rows:selector} of rules.classify??[]){
    // Count original OCR rows, including blanks. Exact whole-row matches
    // keep descriptions from acting as types when the title is lost.
    const selected=selector===undefined?undefined:selector==="title"?[labels[0]]:
      Array.isArray(selector)?selector.map(n=>labels[n-1]):labels.slice(0,selector);
    if(phrases.some(p=>{
      const phrase=fold(p);
      if(selected)return selected.includes(phrase);
      if(!hits.has(phrase))hits.set(phrase,labels.some(line=>literal(line,phrase)));
      return hits.get(phrase);
    }))matches.add(category);
    if(matches.size>1)break;
  }
  if(matches.size===1)return {state:"matched",category:[...matches][0]};
  const title=scoped?rows[0]:rows.find(Boolean);
  return title?{state:"review",title:Array.from(title).slice(0,64).join("")}:{state:"review"};
}
