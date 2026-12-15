const placeholder = /^(?:_?no response_?|n\/a|none|tbd|todo|fill this out|[-.]+)$/i;

// GitHub forms emit ###, while agents and the PR template use ##.
function sections(body) {
  const fields = new Map();
  let key, fence;
  for (const line of (body || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker || fence) {
      // An example inside the checklist invalidates it; never silently drop a condition.
      if (key === 'acceptance criteria') fields.get(key)?.push('example');
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+(.*)$/.exec(line);
    if (heading) {
      key = [2, 3].includes(heading[1].length) ? heading[2].trim().toLowerCase() : undefined;
      if (key) fields.set(key, fields.has(key) ? null : []);
    } else if (key) fields.get(key)?.push(line);
  }
  return name => {
    const value = fields.get(name.toLowerCase())?.join('\n').trim() || '';
    return placeholder.test(value) ? '' : value;
  };
}

module.exports = { sections, placeholder };
