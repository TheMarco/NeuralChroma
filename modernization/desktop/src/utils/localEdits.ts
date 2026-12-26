// Translate a small, explicit local vocabulary into editable GEGL filters.
// Reject a partial match rather than silently performing a subset of the request.
const controls = {
  exposure: ["Exposure", -4, 4, 0.05, " EV"],
  contrast: ["Contrast", -100, 100, 1, "%"],
  saturation: ["Saturation", -100, 100, 1, "%"],
  temperature: ["Warmth", -100, 100, 1, "%"],
  blur: ["Gaussian blur", 0, 250, 0.5, " px"],
  sharpen: ["Sharpen", 0, 300, 5, "%"],
  shadows: ["Shadows", -100, 100, 1, "%"],
  highlights: ["Highlights", -100, 100, 1, "%"],
  invert: ["Invert", 0, 0, 0, ""],
} as const;
export type LocalStep = {kind:keyof typeof controls; value:number};
export const controlFor=(step:LocalStep)=>controls[step.kind];

function phrase(raw:string):LocalStep {
  const clause=raw.trim().toLowerCase().replace(/^(please\s+)?(make (it|this|the (image|layer|photo)) |apply |add )?/,"")
    .replace(/\b(the |by )/g,"").replace(/\s+/g," ").trim();
  const match=clause.match(/^(.+?)(?:\s+([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(%|px|pixels?|ev|stops?)?)?$/);
  if (!match) throw Error("Add an edit between separators.");
  const word=match[1];
  const unit=match[3];
  const step=(kind:LocalStep["kind"],defaultValue:number,direction=1):LocalStep=>{
    const [label,min,max,,suffix]=controls[kind];
    const value=match[2]===undefined?defaultValue:Number(match[2])*direction;
    if(unit && !(suffix==="%"?unit==="%":suffix===" px"?unit.startsWith("p"):suffix===" EV"&&(unit==="ev"||unit.startsWith("stop"))))
      throw Error("Use "+label.toLowerCase()+" in "+suffix.trim()+".");
    if(!Number.isFinite(value)||value<min||value>max)
      throw Error(label+" must be between "+min+" and "+max+suffix+".");
    return {kind,value};
  };
  switch(word){
    case "brighter":case "brighten":case "lighten":case "exposure":case "increase exposure":return step("exposure",0.5);
    case "darker":case "darken":case "reduce exposure":return step("exposure",-0.5,-1);
    case "contrast":case "more contrast":case "increase contrast":return step("contrast",15);
    case "less contrast":case "reduce contrast":return step("contrast",-15,-1);
    case "saturation":case "saturate":case "more vibrant":case "increase saturation":return step("saturation",20);
    case "desaturate":case "less saturated":case "reduce saturation":return step("saturation",-20,-1);
    case "warm":case "warmer":case "warmth":case "warm up":return step("temperature",30);
    case "cool":case "cooler":case "cool down":return step("temperature",-30,-1);
    case "sharpen":case "sharper":case "sharpening":return step("sharpen",60);
    case "soften":case "blur":case "gaussian blur":return step("blur",3);
    case "shadows":case "lift shadows":case "brighten shadows":return step("shadows",25);
    case "highlights":return step("highlights",20);
    case "reduce highlights":case "recover highlights":return step("highlights",-25,-1);
    case "monochrome":case "grayscale":case "black and white":if(!match[2])return step("saturation",-100);break;
    case "invert":case "invert colors":if(!match[2])return step("invert",0);
  }
  throw Error("I don’t recognize “"+raw.trim()+"”. Try a phrase from the examples.");
}
export function parseEdits(text:string) {
  if(!text.trim()||text.length>512)throw Error("Enter 1–512 characters.");
  const parts=text.toLowerCase().trim().replace(/[.!]$/,"").replace(/\bblack (and|&) white\b/g,"grayscale")
    .split(/\s*(?:[,;\n]\s*(?:(?:and )?then |and )?|\band then\b|\bthen\b|\band\b)\s*/);
  if(parts.length>12)throw Error("Use at most twelve edits at a time.");
  return parts.map(phrase);
}
export function filtersFor(steps:LocalStep[]){
  // A GIMP stack is serialized top first and evaluated bottom to top.
  return steps.slice().reverse().map(({kind,value:v})=>{
    switch(kind){
      case "exposure":return {operation:"gegl:exposure",properties:{exposure:v}};
      case "saturation":return {operation:"gegl:saturation",properties:{scale:1+v/100}};
      case "contrast":return {operation:"gegl:brightness-contrast",properties:{contrast:1+v/100}};
      case "blur":return {operation:"gegl:gaussian-blur",properties:{stdDevX:v,stdDevY:v}};
      case "sharpen":return {operation:"gegl:unsharp-mask",properties:{stdDev:2,scale:v/100,threshold:0}};
      case "temperature":return {operation:"gegl:color-temperature",properties:{originalTemperature:6500,intendedTemperature:6500+v*35}};
      case "invert":return {operation:"gegl:invert-gamma",properties:{}};
      case "shadows":case "highlights":return {operation:"gegl:shadows-highlights",properties:{shadows:0,highlights:0,[kind]:v}};
    }
  });
}
