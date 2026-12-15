const placeholder = /^(?:_?no response_?|n\/a|none|tbd|todo|fill this out|[-.]+)$/i;

// GitHub forms emit ###, while agents and the PR template use ##.
function sections(body, { issue = false } = {}) {
  const fields = new Map();
  const visible = [];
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
    visible.push(line);
    const heading = /^(#{1,6})[ \t]+(.*)$/.exec(line);
    if (heading) {
      key = heading[1] === '##' || (issue && heading[1] === '###') ? heading[2].trim().toLowerCase() : undefined;
      if (key) fields.set(key, fields.has(key) ? null : []);
    } else if (key) fields.get(key)?.push(line);
  }
  function field(name) {
    const value = fields.get(name.toLowerCase())?.join('\n').trim() || '';
    return placeholder.test(value) ? '' : value;
  }
  return { field, text: visible.join('\n') };
}

module.exports = { sections, placeholder };
