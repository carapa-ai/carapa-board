import { z } from 'zod';
import type { ToolDefinition } from '../tools/types.js';
import { ProposalValidationError } from './actions.js';
import {
  createProposals,
  MAX_PROPOSALS_PER_CALL,
  proposalInputSchema,
} from './service.js';

export const proposeChangesTool: ToolDefinition = {
  name: 'propose_changes',
  description:
    'Propose rule, skill or project prompt changes for the user to approve or deny; nothing changes until approved. ' +
    'Cards go to the current chat when the user started this turn, else to a new pending conversation. ' +
    'approve_action: write_item (files = the COMPLETE skill folder or rule file; rules keep frontmatter), delete_item, mark_local or none. ' +
    'Layers "platform", "group_template" and "objective_template" need write_item and deny_action none (committed to the source repo on approval). ' +
    'kind "prompt": name "system", "worker" or "stage-<stage_id>" (dots become dashes), target_layer "project", approve_action set_prompt {target_project, expected_revision from get_project_setup, prompt_type, stage_id for stage, content}, deny_action none; a prompt changed since then goes stale. ' +
    'Returns conversation_id and proposal_ids.',
  inputSchema: {
    title: z
      .string()
      .min(1)
      .max(120)
      .describe('Heading of the proposals message or new conversation'),
    objective_id: z
      .string()
      .optional()
      .describe(
        'Objective of this project the proposals belong to; required for target_layer "objective"',
      ),
    proposals: z
      .array(proposalInputSchema)
      .min(1)
      .max(MAX_PROPOSALS_PER_CALL)
      .describe('One entry per rule, skill or prompt change'),
  },
  requiredPermissions: ['chat:write'],
  handler: async (
    args,
    _deps,
    {
      group_folder,
      run_id,
      task_id,
      conversation_id,
      trigger_source,
      permissions,
    },
  ) => {
    try {
      const result = await createProposals({
        project_id: group_folder,
        objective_id: args.objective_id,
        title: args.title,
        proposals: args.proposals,
        created_by_run: run_id ?? null,
        permissions,
        run: { conversation_id, task_id, run_id, trigger_source },
      });
      return {
        conversation_id: result.conversation_id,
        proposal_ids: result.proposal_ids,
      };
    } catch (err) {
      if (err instanceof ProposalValidationError) {
        throw new Error(`propose_changes rejected: ${err.message}`);
      }
      throw err;
    }
  },
};
