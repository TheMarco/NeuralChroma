import type { InlineStyle, TypeRun } from "../protocol";

function expand(runs: TypeRun[], n: number) {
  const chars: InlineStyle[] = Array(n).fill({});
  for (const {start,end,...style} of runs) chars.fill(style,start,end);
  return chars;
}

const keys = ["bold","italic","underline","strike","colorHex","font","fontSize"] as const;
function compress(chars: InlineStyle[]) {
  const runs: TypeRun[] = [];
  chars.forEach((style,i) => {
    if(!keys.some(key => style[key])) return;
    const last = runs.at(-1);
    if (last && last.end === i && keys.every(key=>style[key]===last[key])) last.end++;
    else runs.push({...style,start:i,end:i+1});
  });
  return runs;
}

// Offsets in snapshots count Unicode scalars, while DOM selections count UTF-16 units.
export function changeInline(text:string,runs:TypeRun[],start:number,end:number,change:InlineStyle|null) {
  const chars=expand(runs,Array.from(text).length);
  for (let i=start;i<Math.min(end,chars.length);i++) chars[i]=change?{...chars[i],...change}:{};
  return compress(chars);
}

export function reflowType(before:string,after:string,runs:TypeRun[]) {
  if(before===after||!runs.length)return runs;
  const a=Array.from(before),b=Array.from(after);
  let left=0,right=0;
  while(left<a.length&&left<b.length&&a[left]===b[left]) left++;
  while(right<Math.min(a.length,b.length)-left && a[a.length-1-right]===b[b.length-1-right])right++;
  const chars=expand(runs,a.length);
  const inherit=left+right<a.length?chars[left]:chars[left-1]??chars[left];
  return compress([...chars.slice(0,left),...Array(b.length-left-right).fill(inherit??{}),...chars.slice(a.length-right)]);
}

// Inherit the first matched character’s style, keeping unaffected runs intact.
// Native ranges use Unicode code point offsets.
export function replaceType(before:string,find:string,replacement:string,runs:TypeRun[]=[]){
  if(!find)return {content:before,styleRuns:runs,count:0};
  const parts=before.split(find);
  const chars=expand(runs,Array.from(before).length);
  const result:InlineStyle[]=[];
  let offset=0;
  for(let i=0;i<parts.length;i++){
    const end=offset+Array.from(parts[i]).length;
    result.push(...chars.slice(offset,end));
    if(i+1<parts.length)result.push(...Array(Array.from(replacement).length).fill(chars[end]??{}));
    offset=end+Array.from(find).length;
  }
  return {content:parts.join(replacement),styleRuns:compress(result),count:parts.length-1};
}
