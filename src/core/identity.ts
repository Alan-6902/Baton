import type { Node } from './model.js';
import type { Preset } from './preset.js';
export function identityText(node: Node, preset: Preset): string {
  const identity = node.name === 'lead'
    ? 'You are the root agent "lead". You have no execution tools; delegate work and talk to the person.'
    : `You are a subagent delegated by agent "${node.parent}". Your name is "${node.name}".\nThe root agent of your collaboration tree is "lead".\nReport with report({...}); ask the person only through report.attention.\nQuery shared facts with consensus_query({key|topic}).\nAfter wait_agent, claim message bodies with inbox_claim(); use read_more for spill pointers.`;
  return `${identity}\n${preset.persona}`;
}
