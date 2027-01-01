// Property registrations in a document stylesheet do not initialize properties
// for a stylesheet loaded only inside a shadow root.
export function shadowCss(css){
 const defaults=[...css.matchAll(/@property (--tw-[\w-]+)\s*\{([^}]+)\}/g)].map(([,name,body])=>{
  const value=body.match(/initial-value:\s*([^;]+);/)?.[1]??"initial";
  return name+":"+value+";";
 });
 return css.replace(/:root(\[[^\]]+\])/g,":host($1)").replaceAll(":root",":host")
  .replace(/^(\[data-(?:theme="(?:ash|dark|onyx|midnight|light)"|density="(?:compact|spacious)")\]) \{/gm,":host($1), $1 {")
  +"\n@layer properties { *, ::before, ::after, ::backdrop {"+defaults.join("")+"} }";
}
