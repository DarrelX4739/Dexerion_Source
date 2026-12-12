'use strict';

// Resolve conflicts only when the requested object appears at the start of a
// direct turn. Mentioning "website" or "report" inside a native request is not
// enough. These predicates grant no authority; the existing handlers still
// validate, ask for consent where required, and perform the actual work.
const prefix=/^(?:(?:hey dexi|dexi|ok(?:ay)?|alright|please|(?:can|could|would) you|(?:i(?:['’]d| would) like|i (?:want|need)) you to|help me)[,:]? +){1,5}/i;
const separator=/[\p{Cc}\u2028\u2029]/u;
const head=text=>typeof text==='string' && !separator.test(text) ? text.trim().replace(prefix,'') : '';

const artifactLead='^(?:write|draft|compose|make|create|build|design|develop|code|produce|generate|prepare|craft|put together|set up) +' +
  '(?:(?:me|us) +)?(?:(?:an?|the|another) +)?' +
  '(?:(?:new|fresh|simple|small|brief|short|long|detailed|responsive|interactive|static|sample|example|full|complete|one-page) +){0,4}';
const siteObject=new RegExp(artifactLead+String.raw`(?:web ?(?:site|page|app(?:lication)?)|site|landing page|one[- ]pager|home ?page|html (?:page|site|file)|portfolio|storefront|blog)\b`,'i');
const reportObject=new RegExp(artifactLead+String.raw`(?:report|brief|document|write[- ]?up|analysis|study(?= +(?:of|about|on)\b))\b`,'i');
const workspaceHead=/^(?:make|create|add|set up|start) +(?:(?:me|us) +)?(?:(?:a|the|another) +)?(?:(?:new|blank|empty|separate|dedicated|study|school|work|personal|test|coding|browser|dexerion) +){0,4}workspace\b/i;
const siteTarget=/\b(?:to|in|on|for) (?:an?|my|the|this|that|our) (?:existing )?(?:web ?(?:site|page|app)|site|report|html page|document)\b/i;
const readingSave=/^(?:add|save|put|store|stash)\b.{1,150}\bread(?:ing)? list\b/i;
const readingWrite=/^(?:add|save|put|store|stash|move|keep|mark|remove|delete|clear|empty)\b.{1,150}\bread(?:ing)? list\b/i;

function explicitArtifact(text) {
  const request=head(text);
  if (siteObject.test(request)) return 'site';
  if (reportObject.test(request)) return 'report';
  return null;
}

// Only suppress a competing artifact fallback when the requested object
// unmistakably is a native item; this does not choose or run a tool.
function nativeObjectBeforeArtifact(text) {
  return !targetsArtifact(text) && /^(?:make|create|add|schedule|save|jot down|write|set up) +(?:(?:me|us) +)?(?:(?:an?|the|another|my) +)?(?:new +)?(?:task|to[ -]?do|reminder|bookmark|quick note|note|timer|pomodoro)\b/i.test(head(text));
}

function workspaceCreation(text) {
  const request=head(text);
  // "Create a workspace in this website" belongs to the artifact authoring
  // path, not the browser's workspace manager.
  return workspaceHead.test(request) && !siteTarget.test(request);
}

function targetsArtifact(text) { return siteTarget.test(head(text)); }
function readingListMutation(text) {
  // Block a competing site revision/Reading List view even when the person
  // uses passive wording. The model still has to select the current-page save.
  return (readingWrite.test(head(text)) || require('./dexi-reading-tool').conversationalSave(text)) &&
    !targetsArtifact(text);
}

function readingListSave(text) { return readingSave.test(head(text)) && !targetsArtifact(text); }

module.exports={explicitArtifact,nativeObjectBeforeArtifact,workspaceCreation,readingListMutation,readingListSave,targetsArtifact};
