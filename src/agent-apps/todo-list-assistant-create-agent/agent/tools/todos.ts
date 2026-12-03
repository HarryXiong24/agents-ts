/** Expose local todo persistence through save, delete, and list tools. */

import { tool } from "@langchain/core/tools";
import { z } from "zod";

import { InputValueError } from "../errors.js";
import type { TodoStore } from "../memory.js";
import { isCalendarDate } from "../schemas.js";

/** Bind the todo store once; tools read and write it on every call. */
export function createTodoTools(store: TodoStore) {
  const saveTodo = tool(
    ({ project, minutes, date }) => {
      // z.int() rejects true, "30" and 30.5 before storage validation runs.
      // Report success only after the write has committed.
      const todo = store.saveTodo(project, minutes, date);
      const result = `Saved todo: ${todo.project}, estimated ${todo.minutes} minutes, scheduled for ${todo.date}.`;
      console.log(`Tool: ${result}`);
      return result;
    },
    {
      name: "save_todo",
      description: `Add or update a todo across restarts when the user explicitly requests it.

project is the todo name, minutes is its estimated duration from 1 to 1440,
and date is the scheduled date in YYYY-MM-DD format. All fields are required.
minutes must be an actual integer, not a boolean, numeric string, or float.
Example: project="Clean room", minutes=30, date="2026-11-04".
Ask for missing fields. Resolve relative dates with the time tool and convert hours to minutes.
The same name and date updates duration; a different name or date adds a todo.
This tool does not rename, reschedule, or mark todos complete.`,
      schema: z.object({ project: z.string(), minutes: z.int(), date: z.string() }),
    },
  );

  const deleteTodo = tool(
    ({ project, date }) => {
      const deleted = store.deleteTodo(project, date);
      const result = deleted
        ? `Deleted todo: ${project.trim()}, ${date}.`
        : `Todo not found: ${project.trim()}, ${date}. No todos were deleted.`;
      console.log(`Tool: ${result}`);
      return result;
    },
    {
      name: "delete_todo",
      description: `Delete a todo by name and scheduled date only when explicitly requested.

project is the todo name; date must use YYYY-MM-DD. Duration is not required.
Example: project="Clean room", date="2026-11-04".
Ask if the name or date is unclear; resolve relative dates with the time tool.
By default, the graph pauses for separate human approval before execution.
Delete only the matching todo. If missing, report that and preserve other todos.
Saying a todo is done does not authorize deletion; there is no completion field.`,
      schema: z.object({ project: z.string(), date: z.string() }),
    },
  );

  const listTodos = tool(
    ({ project, date }) => {
      let name = project ?? undefined;
      if (name !== undefined) {
        name = name.trim();
        if (!name) {
          throw new InputValueError("The todo name filter must not be blank.");
        }
      }
      if (date != null) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          throw new InputValueError("The date filter must use YYYY-MM-DD format.");
        }
        if (!isCalendarDate(date)) {
          throw new InputValueError("The date filter must be a valid YYYY-MM-DD date.");
        }
      }
      const todos = store
        .loadTodos()
        .filter(
          (todo) =>
            (name === undefined || todo.project === name) && (date == null || todo.date === date),
        );
      return JSON.stringify(todos);
    },
    {
      name: "list_todos",
      description: `Read saved todos for display, optionally matching an exact name and/or date.

Use whenever the user asks to show or list saved todos. With no arguments,
return all saved todos. project is the exact name; date is YYYY-MM-DD.
Resolve relative dates with the time tool before supplying a date filter.
Each returned record has only project, minutes, and date; an empty list means
no matches. This read-only tool never saves, deletes, or generates records.
Use these returned records to answer the user's query; never invent saved rows.`,
      schema: z.object({
        project: z.string().nullish(),
        date: z.string().nullish(),
      }),
    },
  );

  return { saveTodo, deleteTodo, listTodos };
}
