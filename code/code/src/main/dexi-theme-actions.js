'use strict';

// The caller accepts only a fresh, trusted sidebar submission. Do not infer
// an instruction from quoted text, a URL, a question or a compound request.
function parseTheme(text) {
  if (typeof text !== 'string' || text.length > 100 || /[\r\n]/.test(text)) return null;
  const match = /^(?:(?:switch|change|set) (?:(?:(?:the |my )?(?:browser|dexerion|theme|appearance)(?: theme| settings)?) )?to |(?:use|enable|activate|turn on) |set (?:the |my )?(?:browser |dexerion )?theme )(light|dark)(?: (?:mode|theme))?$/i.exec(text.trim());
  return match ? match[1].toLowerCase() + '_theme' : null;
}

function applyTheme(st, action, {settings, saveSettingsPatch, publishTheme}) {
  const theme = action === 'light_theme' ? 'light' : action === 'dark_theme' ? 'dark' : null;
  if (!theme || !st || st.private || st.preview) return {ok:false,error:'This theme change is unavailable here.'};
  if (settings.theme === theme) return {ok:true,model:'dexi-local',text:'Dexerion is already in ' + theme + ' mode.'};
  if (!saveSettingsPatch({theme})) return {ok:false,error:'Could not save the theme. No change was applied.'};
  publishTheme();
  return {ok:true,model:'dexi-local',text:'Switched all Dexerion windows to ' + theme + ' mode.'};
}

module.exports = {parseTheme, applyTheme};
