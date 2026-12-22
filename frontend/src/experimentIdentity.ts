// A frozen directory may still have writers. Reuse the label, never that path.
export function experimentKey(label: string, versions: {experiments?:string[]}[] = []) {
  const frozen = versions.slice(0, -1).some(v =>
    v.experiments?.some(n => n.toLowerCase() === label.toLowerCase()));
  return frozen ? label + '--KM' + versions.length : label;
}
