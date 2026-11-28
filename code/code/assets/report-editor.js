/* In-place editing of the report renderer's small, safe rich-text vocabulary. */
'use strict';

window.DexReportEditor = (() => {
  function serialize(field) {
    const convert = el => {
      if (el.nodeType === 3) return el.nodeValue.replace(/\u00a0/g, ' ');
      if (el.nodeType !== 1) return '';
      const content = () => [...el.childNodes].map(convert).join('');
      const emphasize = mark => {
        const text = content();
        return text.trim() ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1' + mark + '$2' + mark + '$3') : text;
      };
      switch (el.tagName) {
        case 'B': case 'STRONG': return emphasize('**');
        case 'I': case 'EM': return emphasize('_');
        case 'CODE': return '`' + el.textContent + '`';
        case 'SUP': case 'SUB': {
          const tag = el.tagName.toLowerCase();
          return '<' + tag + '>' + el.textContent + '</' + tag + '>';
        }
        case 'A': {
          const href = el.getAttribute('href');
          if (el.classList.contains('dxa-cite') && /^\[\d+\]$/.test(el.textContent)) return el.textContent;
          return /^(https?:|mailto:)[^\s)]+$/i.test(href || '') && !/[\]\n]/.test(el.textContent)
            ? '[' + el.textContent + '](' + href + ')' : content();
        }
        case 'BR': return '\n';
        case 'H1': case 'H2': case 'H3': case 'H4': return '\n' + '#'.repeat(Number(el.tagName[1])) + ' ' + content().trim() + '\n';
        case 'UL': case 'OL':
          return '\n' + [...el.children].map((item, index) =>
            (el.tagName === 'OL' ? (index + 1) + '. ' : '- ') + convert(item).trim()).join('\n') + '\n';
        case 'P': case 'DIV': return '\n' + content() + '\n';
        default: return content();
      }
    };
    return [...field.childNodes].map(convert).join('').replace(/\n{3,}/g, '\n\n').trim();
  }

  function make({ root, toolbar, save, cancel, format, status, write, rerender, controls }) {
    let active = false, busy = false, fields = [], savedRange = null;
    const doc = root.ownerDocument;
    const read = field => field.rich ? serialize(field.el) : field.el.textContent.replace(/\s+/g, ' ').trim();
    const containing = node => fields.find(field => field.el.contains(node));
    const formatField = range => {
      if (!range || range.collapsed) return null;
      const field = containing(range.startContainer);
      if (!field?.rich || field !== containing(range.endContainer)) return null;
      if ([...field.el.querySelectorAll('a,code,sup,sub')].some(el => range.intersectsNode(el))) return null;
      return field;
    };
    const refreshCommands = () => {
      const field = formatField(savedRange);
      for (const b of format) {
        b.disabled = busy || !field;
        b.setAttribute('aria-pressed', !b.disabled && doc.queryCommandState(b.dataset.format) ? 'true' : 'false');
      }
    };
    doc.defaultView.addEventListener('beforeunload', event => {
      if (active && (busy || changed().length)) {
        event.preventDefault();
        event.returnValue = true;
      }
    });
    doc.addEventListener('selectionchange', () => {
      if (!active) return;
      const sel = doc.getSelection();
      if (sel?.rangeCount && containing(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
      refreshCommands();
    });
    function changed() {
      return fields.filter(field => read(field) !== field.initial).map(field => ({
        group:field.group, index:field.index, field:field.key, before:field.before, value:read(field),
      }));
    }
    function stop() {
      active = false; fields = []; savedRange = null;
      toolbar.hidden = true;
      controls(false);
      rerender();
      root.classList.remove('report-is-editing');
    }
    function start(artifact) {
      if (active || !artifact) return;
      active = true;
      rerender(); // clears annotation/reading adornments before taking a snapshot
      fields = [...root.querySelectorAll('[data-report-edit]')].flatMap(el => {
        const [group, raw, key, mode] = el.dataset.reportEdit.split(':');
        const index = Number(raw);
        const rich = mode === 'rich';
        // These constructs contain data the Markdown renderer has already
        // projected (e.g. TeX or a language-tagged code block). Keep them read-only.
        if (rich && el.querySelector('table,pre,img,hr,.md-math,.md-math-block')) return [];
        const source = group === 'report' ? artifact : artifact[group]?.[index];
        if (!source || typeof source[key] !== 'string') return [];
        const field = {el, group, index, key, rich, before:source[key]};
        field.initial = read(field);
        el.setAttribute('contenteditable', rich ? 'true' : 'plaintext-only');
        el.setAttribute('spellcheck', 'true');
        el.addEventListener('beforeinput', event => {
          if (busy || event.inputType === 'insertFromDrop' ||
              (!rich && /insertParagraph|insertLineBreak/.test(event.inputType)) ||
              (/^format(Bold|Italic)$/.test(event.inputType) && !formatField(doc.getSelection()?.rangeCount ? doc.getSelection().getRangeAt(0) : null))) event.preventDefault();
        });
        el.addEventListener('paste', event => {
          event.preventDefault();
          if (!busy) {
            let text = event.clipboardData?.getData('text/plain') || '';
            if (!rich) text = text.replace(/\s+/g, ' ');
            doc.execCommand('insertText', false, text);
          }
        });
        el.addEventListener('drop', event => event.preventDefault());
        el.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); }, true);
        return [field];
      });
      if (!fields.length) {
        stop();
        status('This report has no text that can be edited in the preview.');
        return;
      }
      toolbar.hidden = false;
      controls(true);
      root.classList.add('report-is-editing');
      refreshCommands();
      fields[0].el.focus({preventScroll:true});
    }
    for (const b of format) {
      b.addEventListener('mousedown', event => event.preventDefault());
      b.addEventListener('click', () => {
        if (!active || busy || !savedRange || b.disabled) return;
        const field = formatField(savedRange);
        if (!field) return;
        field.el.focus({preventScroll:true});
        const sel = doc.getSelection();
        sel.removeAllRanges(); sel.addRange(savedRange);
        doc.execCommand(b.dataset.format, false, null);
        refreshCommands();
      });
    }
    save.addEventListener('click', async () => {
      if (!active || busy) return;
      const changes = changed();
      if (!changes.length) { stop(); status('No changes to save.'); return; }
      busy = true; save.disabled = cancel.disabled = true;
      for (const f of fields) f.el.setAttribute('contenteditable', 'false');
      refreshCommands();
      try {
        const result = await write(changes);
        if (!result?.ok) throw Error(result?.error || 'Could not save the report.');
        stop();
        status(result.warnings?.[0] || 'Report saved.');
      } catch (e) {
        status(e.message || 'Could not save the report.');
        for (const f of fields) f.el.setAttribute('contenteditable', f.rich ? 'true' : 'plaintext-only');
      } finally { busy = false; save.disabled = cancel.disabled = false; refreshCommands(); }
    });
    cancel.addEventListener('click', () => { if (active && !busy) { stop(); status('Changes discarded.'); } });
    return { start, get active(){ return active; } };
  }
  return { make };
})();
