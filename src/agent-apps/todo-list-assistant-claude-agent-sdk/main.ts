/**
 * Choose a conversation, then compose the Groq bridge, the local tools, the
 * Claude Code session and the console.
 */

import { ActiveSkills } from "./agent/active-skills.js";
import { lastTurnFinished, listConversations } from "./agent/conversations.js";
import { claudeDraftGenerator } from "./agent/draft.js";
import { TodoDrafts } from "./agent/drafts.js";
import { ExternalCalls, McpStartupError } from "./agent/mcp.js";
import { startModelBridge } from "./agent/model/index.js";
import { ClaudeSession, buildOptions, draftOptions } from "./agent/runtime.js";
import { loadSkills, writeSkillPlugin } from "./agent/skills.js";
import { Summarizer } from "./agent/summaries.js";
import { ToolBatches, batchRules } from "./agent/tool-batches.js";
import { ToolHistory } from "./agent/tool-history.js";
import { createToolServer } from "./agent/tools/index.js";
import { TurnControl } from "./agent/turn-control.js";
import {
  activeSkillsDatabase,
  loadConfig,
  loadPaths,
  prepareDirectories,
  SKILLS_DIR,
  skillsPlugin,
  todoDraftsDatabase,
  todosDatabase,
  toolHistoryDatabase,
  TURN_LIMITS,
  workspace,
} from "./config/index.js";
import { ApprovalPrompt, chat, selectConversation } from "./console.js";
import { InputClosedError, ReadlineTerminal } from "./terminal.js";

async function main(): Promise<void> {
  const terminal = new ReadlineTerminal();
  try {
    await run(terminal);
  } catch (error) {
    if (!(error instanceof InputClosedError)) {
      throw error;
    }
    console.log();
  } finally {
    terminal.close();
    console.log("Assistant: Goodbye!");
  }
}

async function run(terminal: ReadlineTerminal): Promise<void> {
  const paths = loadPaths();
  prepareDirectories(paths);

  // Browsing the menu and exiting read only transcript files: no model, no key.
  const conversations = await listConversations(workspace(paths));
  const selection = await selectConversation(conversations, terminal);
  if (!selection) {
    return;
  }

  let settings;
  let skills;
  try {
    settings = loadConfig();
    // A malformed skill is a SkillLoadError and stops here, as in Python.
    skills = loadSkills(SKILLS_DIR);
  } catch (error) {
    console.error(`Startup failed: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }
  const unfinished = selection.saved && !(await lastTurnFinished(selection.id, workspace(paths)));

  // The bridge must be listening before Claude Code sends its first request.
  // It records each reply's tool calls, so a batch is known before any of it runs.
  const batches = new ToolBatches();
  const bridge = await startModelBridge(settings.model, batches.record);
  // The hooks write and get_tool_history reads the same conversation's records.
  const history = new ToolHistory(toolHistoryDatabase(settings), selection.id);
  // generate_todo_draft writes and every input reads the same conversation's draft.
  const drafts = new TodoDrafts(todoDraftsDatabase(settings), selection.id);
  // Each input's tool-call allowance, judged per batch from the bridge's record.
  const turn = new TurnControl(batches, TURN_LIMITS.maxToolCalls);
  // Claude Code loads the checked skills from a plugin rewritten at each start;
  // the Skill tool's hook writes and read_skill_file reads the active ones.
  const activeSkills = new ActiveSkills(activeSkillsDatabase(settings), selection.id);
  const plugin = writeSkillPlugin(skills, skillsPlugin(settings));
  const toolServer = createToolServer({
    todosDatabase: todosDatabase(settings),
    history,
    drafts,
    generateDraft: claudeDraftGenerator(draftOptions(settings, bridge)),
    turn,
    skills: { skills, active: activeSkills },
  });
  // The tool-call limit and a draft request alone in its batch, before approval.
  const rules = batchRules(batches, drafts, history, turn);
  // Protected tool calls ask on this terminal while Claude Code waits.
  const approvals = new ApprovalPrompt(terminal);
  const session = new ClaudeSession(
    buildOptions(settings, bridge, selection, {
      toolServer,
      history,
      askHuman: approvals.ask,
      drafts,
      rules,
      external: new ExternalCalls(settings.mcp),
      skills: { plugin, active: activeSkills },
    }),
    turn,
  );
  try {
    // Claude Code connects the MCP servers of mcp.json itself; wait for them
    // before the first input and stop if one fails.
    let mcpTools: string[];
    try {
      mcpTools = await session.startMcpServers(settings);
    } catch (error) {
      if (!(error instanceof McpStartupError)) {
        throw error;
      }
      console.error(`Startup failed: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    if (mcpTools.length > 0) {
      console.log(`MCP tools: ${mcpTools.join(", ")}`);
    }
    // Summaries are checked against this conversation's saved transcript.
    const summarizer = new Summarizer(settings.summary, selection.id, workspace(paths));
    await chat(session, terminal, { title: selection.title, unfinished, summarizer, approvals });
  } finally {
    // Closing lets Claude Code exit normally after writing the transcript.
    await session.close();
    await bridge.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
