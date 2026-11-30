'use strict';

const {webLink}=require('./library-web-link');
const ID='save_to_reading_list';
const definition={id:ID,name:'Save to Reading List',tier:2,availability:'ready',executor:'native_browser',
  description:'Save the currently open web article, tab or page to the current profile’s Reading List. Does not accept a URL, open anything, edit or delete an entry.',
  params:{}};
const directLead=/^(?:(?:hey dexi|dexi|ok(?:ay)?|please|(?:can|could|would) you|help me|i(?:['’]d| would) like you to)[,:]? +){0,5}/i;
const save=/^(?:add|save|put|store|stash) +(?:this|(?:the|my) current|the active) +(article|page|tab) +(?:to|in|on|into) +(?:(?:my|the|dexerion['’]s) +)?reading list(?: +please)?[.!?]?$/i;
function topic(text) { return typeof text==='string' && save.test(text.trim().replace(directLead,'')); }
function prepare(text,args,deps) {
  if (!topic(text)||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length) return null;
  const original=deps.current();
  if (!original) return {text:'Open a regular web article before asking Dexi to save it to Reading List.'};
  const url=webLink(original.url,8192);
  if (!url) return {text:'This page has a sign-in or access link. It was not saved to Reading List.'};
  return {action:'save',title:'Save the current page to Reading List?',
    detail:'Save the page on '+new URL(url.url).hostname+' to Reading List in this browser profile. The page address and title stay on this device.',
    run:()=>{
      const current=deps.current();
      if (!current||current.tab!==original.tab||current.wc!==original.wc||current.url!==original.url||current.epoch!==original.epoch) {
        return {ok:false,error:'The current page changed. Nothing was saved.'};
      }
      return deps.save(current);
    }};
}
module.exports={ID,definition,topic,prepare};
