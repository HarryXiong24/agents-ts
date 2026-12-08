/** Save, delete and list todos in this application's SQLite database. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { TodoInputError, deleteTodo, isCalendarDate, loadTodos, saveTodo } from "../memory.js";
import { formatTodos } from "../prompts.js";
import { textResult } from "./result.js";

/**
 * Report the change, then the whole list as it is now. Claude Code's system
 * prompt is fixed for the session, so the tool result is how the next model
 * request within the same input sees the updated todos.
 */
function withCurrentTodos(database: string, message: string): string {
  return `${message}\n\n${formatTodos(loadTodos(database))}`;
}

/**
 * Run a synchronous action as a tool handler. Input and database errors are
 * thrown on: the tool wrapper (tools/index.ts) turns an input error into a
 * failed result for the model and stops the turn on a database error.
 */
function run(action: () => string) {
  return new Promise<ReturnType<typeof textResult>>((resolve) => resolve(textResult(action())));
}

/** The tools read and write `database`, the SQLite file chosen by the configuration. */
export function createTodoTools(database: string) {
  const saveTodoTool = tool(
    "save_todo",
    `Add or update a todo across restarts when the user explicitly requests it.

project is the todo name, minutes is its estimated duration from 1 to 1440,
and date is the scheduled date in YYYY-MM-DD format. All fields are required.
minutes must be an actual integer, not a boolean, numeric string, or float.
Example: project="Clean room", minutes=30, date="2026-11-04".
Ask for missing fields. Resolve relative dates with the time tool and convert hours to minutes.
The same name and date updates duration; a different name or date adds a todo.
This tool does not rename, reschedule, or mark todos complete.
The result confirms the change and lists all saved todos.`,
    {
      project: z.string(),
      minutes: z.number().int(),
      date: z.string(),
    },
    ({ project, minutes, date }) =>
      run(() => {
        const todo = saveTodo(database, project, minutes, date);
        const message = `Saved todo: ${todo.project}, estimated ${todo.minutes} minutes, scheduled for ${todo.date}.`;
        console.log(`Tool: ${message}`);
        return withCurrentTodos(database, message);
      }),
  );

  const deleteTodoTool = tool(
    "delete_todo",
    `Delete a todo by name and scheduled date only when the user explicitly asks.

project is the todo name; date must use YYYY-MM-DD. Duration is not required.
Example: project="Clean room", date="2026-11-04".
Ask if the name or date is unclear; resolve relative dates with the time tool.
By default, the application pauses for separate human approval before execution.
Delete only the matching todo. If none matches, nothing is deleted.
Saying a todo is done does not authorize deletion; there is no completion field.
The result reports what happened and lists all saved todos.`,
    {
      project: z.string(),
      date: z.string(),
    },
    ({ project, date }) =>
      run(() => {
        const message = deleteTodo(database, project, date)
          ? `Deleted todo: ${project.trim()}, ${date}.`
          : `Todo not found: ${project.trim()}, ${date}. No todos were deleted.`;
        console.log(`Tool: ${message}`);
        return withCurrentTodos(database, message);
      }),
  );

  const listTodosTool = tool(
    "list_todos",
    `Read saved todos for display, optionally matching an exact name and/or date.

Use whenever the user asks to show or list saved todos. With no arguments,
return all saved todos. project is the exact name; date is YYYY-MM-DD.
Resolve relative dates with the time tool before supplying a date filter.
Each returned record has only project, minutes, and date; an empty list means
no matches. This read-only tool never saves, deletes, or generates records.
Use these returned records to answer the user's query; never invent saved rows.`,
    {
      project: z.string().optional(),
      date: z.string().optional(),
    },
    ({ project, date }) =>
      run(() => {
        const name = project?.trim();
        if (name === "") {
          throw new TodoInputError("The todo name filter must not be blank.");
        }
        if (date !== undefined && !isCalendarDate(date)) {
          throw new TodoInputError("The date filter must be a valid YYYY-MM-DD date.");
        }
        const todos = loadTodos(database).filter(
          (todo) =>
            (name === undefined || todo.project === name) &&
            (date === undefined || todo.date === date),
        );
        return JSON.stringify(todos);
      }),
  );

  return [saveTodoTool, deleteTodoTool, listTodosTool] as const;
}
