'use strict';

// Inspect Chromium's accessibility tree for the real child WebContents.
// This does not emulate a screen reader or assert that an utterance was spoken.
function readSearchStatusAX(run, url) {
  return run.app.evaluate(async ({ webContents }, pageURL) => {
    const wc = webContents.getAllWebContents().find(item => item.getURL() === pageURL);
    const cdp = wc.debugger;
    const alreadyAttached = cdp.isAttached();
    if (!alreadyAttached) cdp.attach('1.3');
    try {
      const { nodes } = await cdp.sendCommand('Accessibility.getFullAXTree');
      const status = nodes.find(n => !n.ignored && n.role?.value === 'status');
      if (!status) return null;
      const byId = new Map(nodes.map(n => [n.nodeId, n]));
      function content(node) {
        if (!node) return '';
        if (node.role?.value === 'StaticText') return node.name?.value || '';
        return (node.childIds || []).map(id => content(byId.get(id))).join('');
      }
      const value = key => status.properties?.find(property => property.name === key)?.value?.value;
      return { live: value('live'), atomic: value('atomic'), text: content(status) };
    } finally {
      if (!alreadyAttached) cdp.detach();
    }
  }, url);
}

module.exports = { readSearchStatusAX };
